#!/usr/bin/env node

/**
 * Wisnip MCP server
 *
 * Exposes Wisnip content-creation operations over MCP (stdio) so AI clients
 * (Claude Desktop, Claude Code, mobile assistants, …) can author directly in
 * the Wisnip database using exactly the persistence paths the app uses:
 *
 *   - productions and scenes are saved through the studio_save / studio_save_v2
 *     RPCs with validated `wisnip-production` documents (title, scenes with
 *     properties, visual layers pinned through resource references),
 *   - resources are saved through studio_save_resource / _v2 as validated
 *     `wisnip-resource` documents,
 *   - binary assets are stored content-addressed (sha256) in the private
 *     `wisnip-stage8-media` bucket, respecting the storage policy.
 *
 * Authentication: every write goes through RPCs that enforce the app's own
 * permissions, so the server must act as a signed-in user with a super-admin
 * or team role — never with the publishable key alone. Provide credentials
 * through the environment (see README.md), in this order of precedence:
 *
 *   1. SUPABASE_REFRESH_TOKEN  (long-lived; refreshed automatically)
 *   2. SUPABASE_EMAIL + SUPABASE_PASSWORD
 *   3. SUPABASE_SESSION_COOKIE (the sb-<ref>-auth-token cookie value)
 *   4. SUPABASE_ACCESS_TOKEN   (short-lived; no auto-refresh)
 *   5. a previously persisted .session.json next to this file
 *
 * SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or SUPABASE_KEY) are always
 * required. A `.env` file next to this server is loaded when present.
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { createClient } from "@supabase/supabase-js";
import { readFileSync, existsSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ASSET_FORMATS,
  DEFAULT_NARRATION_VOICE,
  MEDIA_BUCKET,
  MAX_ASSET_BYTES,
  NARRATION_LANGUAGES,
  NARRATION_VOICES,
  RESOURCE_KINDS,
  buildNarrationClip,
  buildProductionDocument,
  buildResourceDocument,
  buildScene,
  buildVisualElement,
  createId,
  detectAssetFormat,
  inspectAssetBytes,
  isAuthError,
  isMissingFunction,
  parseSessionCookieValue,
  validateModelOverrides,
  validateProductionDocument,
  validateResourceDocument,
  voiceLanguage,
} from "./wisnip-core.js";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const SESSION_FILE = join(SERVER_DIR, ".session.json");

const log = (...args) => console.error("[wisnip-mcp]", ...args);

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

/** Minimal .env loader: fills only variables that are not already set. */
function loadEnvFile(path) {
  if (!existsSync(path)) return;
  try {
    for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
      const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (!match) continue;
      const [, key, rawValue] = match;
      if (process.env[key] !== undefined) continue;
      let value = rawValue.trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
        value = value.slice(1, -1);
      process.env[key] = value;
    }
  } catch (error) {
    log(`Could not read env file ${path}: ${error.message}`);
  }
}

loadEnvFile(join(SERVER_DIR, ".env"));
if (process.env.WISNIP_MCP_ENV_FILE) loadEnvFile(process.env.WISNIP_MCP_ENV_FILE);

function env(...names) {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Supabase session management
// ---------------------------------------------------------------------------

function readPersistedSession() {
  try {
    const session = JSON.parse(readFileSync(SESSION_FILE, "utf8"));
    if (session && typeof session.access_token === "string" && typeof session.refresh_token === "string")
      return session;
  } catch {
    /* no or broken persisted session */
  }
  return null;
}

function persistSession(session) {
  try {
    writeFileSync(SESSION_FILE, JSON.stringify(
      { access_token: session.access_token, refresh_token: session.refresh_token,
        expires_at: session.expires_at ?? null, saved_at: new Date().toISOString() }, null, 2),
      { mode: 0o600 });
  } catch (error) {
    log(`Could not persist the session to ${SESSION_FILE}: ${error.message}`);
  }
}

const SESSION_EXPIRY_MARGIN_SECONDS = 120;

const baseAuthOptions = { auth: { persistSession: false, autoRefreshToken: false } };

class SupabaseAuth {
  #state = null;
  #pending = null;

  /** Resolves to { client, user, roles } once, caching a successful result. */
  ensure() {
    if (this.#state) return Promise.resolve(this.#state);
    if (this.#pending) return this.#pending;
    this.#pending = this.#authenticate().then(
      (state) => { this.#state = state; this.#pending = null; return state; },
      (error) => { this.#pending = null; throw error; },
    );
    return this.#pending;
  }

  /**
   * Runs a Supabase operation, refreshing the session once when it fails with
   * an auth error. Operations receive the client and return its response.
   */
  async runWithRetry(operation) {
    const state = await this.#refreshIfStale();
    try {
      return await operation(state.client);
    } catch (error) {
      if (!isAuthError(error)) throw error;
      await this.refresh();
      const fresh = await this.ensure();
      return await operation(fresh.client);
    }
  }

  /** Runs a Supabase call that resolves to { data, error } and unwraps it,
   *  retrying once after a session refresh when the error is an auth error. */
  async call(operation) {
    const state = await this.#refreshIfStale();
    let result = await operation(state.client);
    if (isAuthError(result?.error)) {
      await this.refresh();
      const fresh = await this.ensure();
      result = await operation(fresh.client);
    }
    if (result?.error) throw result.error;
    return result.data;
  }

  rpc(name, args) {
    return this.call((client) => client.rpc(name, args));
  }

  /** Refreshes the access token when it is close to expiring. */
  async #refreshIfStale() {
    const state = await this.ensure();
    if (state.session?.refresh_token && typeof state.session.expires_at === "number" &&
        state.session.expires_at - Date.now() / 1000 < SESSION_EXPIRY_MARGIN_SECONDS)
      return this.refresh();
    return state;
  }

  /** Forces a token refresh using the stored refresh token. */
  async refresh() {
    const state = await this.ensure();
    if (!state.session?.refresh_token) {
      throw new Error("The Supabase access token expired and no refresh token is available. " +
        "Provide a fresh SUPABASE_REFRESH_TOKEN or SUPABASE_ACCESS_TOKEN and restart the server.");
    }
    const { data, error } = await state.client.auth.refreshSession({ refresh_token: state.session.refresh_token });
    if (error || !data.session)
      throw new Error(`Supabase session refresh failed: ${error?.message ?? "unknown error"}. ` +
        "Provide fresh credentials (SUPABASE_REFRESH_TOKEN or a new session cookie) and restart the server.");
    state.session = data.session; // the client holds the new session internally from here on
    persistSession(data.session);
    log("Supabase session refreshed.");
    return state;
  }

  async #authenticate() {
    const url = env("SUPABASE_URL");
    const key = env("SUPABASE_PUBLISHABLE_KEY", "SUPABASE_KEY", "SUPABASE_ANON_KEY");
    if (!url || !key)
      throw new Error("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or SUPABASE_KEY) are required. " +
        "Set them in the server environment or in mcp-servers/wisnip-mcp/.env.");

    const client = createClient(url, key, baseAuthOptions);
    let session = null;

    const accessToken = env("SUPABASE_ACCESS_TOKEN");
    const refreshToken = env("SUPABASE_REFRESH_TOKEN");
    const email = env("SUPABASE_EMAIL");
    const password = env("SUPABASE_PASSWORD");
    const cookie = env("SUPABASE_SESSION_COOKIE");

    if (refreshToken) {
      const { data, error } = await client.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data.session)
        throw new Error(`SUPABASE_REFRESH_TOKEN is not usable: ${error?.message ?? "unknown error"}. ` +
          "Copy a fresh session cookie from a signed-in browser (see README) or sign in with email/password.");
      session = data.session;
      persistSession(session);
      log(`Signed in with refresh token as ${session.user?.email ?? session.user?.id ?? "user"}.`);
    } else if (email && password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error || !data.session)
        throw new Error(`SUPABASE_EMAIL/SUPABASE_PASSWORD sign-in failed: ${error?.message ?? "unknown error"}. ` +
          "Email/password sign-in must be enabled in the Supabase project, or use a session cookie instead.");
      session = data.session;
      persistSession(session);
      log(`Signed in as ${session.user?.email ?? session.user?.id}.`);
    } else if (cookie) {
      const parsed = parseSessionCookieValue(cookie);
      if (!parsed)
        throw new Error("SUPABASE_SESSION_COOKIE does not contain a usable Supabase session. " +
          "Copy the full value of the sb-<project-ref>-auth-token cookie from a signed-in browser (see README).");
      const { data, error } = await client.auth.setSession({
        access_token: parsed.access_token, refresh_token: parsed.refresh_token,
      });
      if (error || !data.session) {
        // The access token may already be expired; try refreshing with the cookie's refresh token.
        const refreshed = await client.auth.refreshSession({ refresh_token: parsed.refresh_token });
        if (refreshed.error || !refreshed.data.session)
          throw new Error(`The session cookie is not usable: ${error?.message ?? refreshed.error?.message ?? "unknown error"}. ` +
            "Sign in to the app again and copy a fresh cookie.");
        session = refreshed.data.session;
      } else {
        session = data.session;
      }
      persistSession(session);
      log(`Signed in with session cookie as ${session.user?.email ?? session.user?.id}.`);
    } else if (accessToken) {
      const tokenClient = createClient(url, key, { ...baseAuthOptions, accessToken: async () => accessToken });
      const { data, error } = await tokenClient.auth.getUser();
      if (error || !data.user)
        throw new Error(`SUPABASE_ACCESS_TOKEN is not usable: ${error?.message ?? "unknown error"}. ` +
          "Access tokens expire about an hour after issue; prefer SUPABASE_REFRESH_TOKEN or a session cookie.");
      log(`Using access token for ${data.user.email ?? data.user.id} (no auto-refresh).`);
      return this.#finish(tokenClient, { access_token: accessToken, refresh_token: null, expires_at: null }, url, key);
    } else {
      const persisted = readPersistedSession();
      if (!persisted)
        throw new Error("No Supabase credentials found. Provide one of: SUPABASE_REFRESH_TOKEN, " +
          "SUPABASE_EMAIL + SUPABASE_PASSWORD, SUPABASE_SESSION_COOKIE, SUPABASE_ACCESS_TOKEN, " +
          "or a persisted .session.json (see README.md).");
      if (typeof persisted.expires_at === "number" &&
          persisted.expires_at - Date.now() / 1000 < SESSION_EXPIRY_MARGIN_SECONDS) {
        const { data, error } = await client.auth.refreshSession({ refresh_token: persisted.refresh_token });
        if (error || !data.session)
          throw new Error("The persisted session expired and could not be refreshed. " +
            "Sign in to the app again and provide a fresh SUPABASE_REFRESH_TOKEN or session cookie.");
        session = data.session;
        persistSession(session);
      } else {
        session = persisted;
      }
      log(`Using persisted session for ${session.user?.email ?? "user"}.`);
    }

    return this.#finish(client, session, url, key);
  }

  /** Verifies the signed-in user and their Wisnip roles. */
  async #finish(client, session, url, key) {
    const { data: userData, error: userError } = await client.auth.getUser();
    if (userError || !userData.user)
      throw new Error(`Supabase authentication failed: ${userError?.message ?? "no user returned"}.`);
    const user = userData.user;

    // Wisnip writes require a super-admin or team role (enforced by the RPCs).
    const [admin, team] = await Promise.all([
      client.from("admin_roles").select("role").eq("user_id", user.id).eq("role", "super_admin").limit(1).maybeSingle(),
      client.from("wisnip_team_roles").select("role").eq("user_id", user.id),
    ]);
    const roles = [
      ...(admin.data ? ["super_admin"] : []),
      ...(team.data ?? []).map((row) => row.role),
    ];
    if (!roles.length)
      throw new Error(`Signed in as ${user.email ?? user.id}, but that account has no Wisnip admin or team role. ` +
        "Grant a role in the app's admin area (Users/Team) and restart the server.");
    log(`Authenticated as ${user.email ?? user.id} with role(s): ${roles.join(", ")}.`);
    return { client, user, roles, session, url, key };
  }
}

// ---------------------------------------------------------------------------
// Wisnip data service — mirrors app/production/service.server.ts and
// app/resources/service.server.ts (same RPCs, same fallbacks).
// ---------------------------------------------------------------------------

class WisnipService {
  constructor(auth) {
    this.auth = auth;
  }

  async loadWorkingProduction(id) {
    const data = await this.auth.rpc("studio_load_working", { p_id: id });
    if (!data) throw new Error(`Production ${id} not found or not editable.`);
    const issues = validateProductionDocument(data.production);
    if (issues.length)
      throw new Error(`The stored production is invalid: ${issues.slice(0, 6).join("; ")}`);
    return { production: data.production, version: Number(data.version), publishedRevision: data.publishedRevision ?? null };
  }

  /** Saves a production document; falls back to studio_save when _v2 is absent. */
  async saveProduction(production, expected, label = null) {
    try {
      const saved = await this.auth.rpc("studio_save_v2", {
        p_document: production, p_expected: expected, p_label: label, p_kind: "ai", p_description: "",
      });
      return { version: Number(saved.version), revision: saved.revision ?? null,
        deduplicated: !!saved.deduplicated, unchanged: !!saved.unchanged };
    } catch (error) {
      if (!isMissingFunction(error)) throw error;
    }
    const version = await this.auth.rpc("studio_save", {
      p_document: production, p_expected: expected, p_label: label,
    });
    return { version: Number(version), revision: null, deduplicated: false, unchanged: false };
  }

  /** Loads, mutates, validates and saves the working draft (mirrors mutateProduction). */
  async mutateProduction(id, mutate) {
    const working = await this.loadWorkingProduction(id);
    const next = structuredClone(working.production);
    const problem = await mutate(next, working);
    if (typeof problem === "string") throw new Error(problem);
    const issues = validateProductionDocument(next);
    if (issues.length)
      throw new Error(`Invalid production: ${issues.slice(0, 8).join("; ")}`);
    const saved = await this.saveProduction(next, working.version);
    return { production: next, version: saved.version };
  }

  /** Saves a resource document; falls back to studio_save_resource when _v2 is absent. */
  async saveResource(document, isNew) {
    try {
      const saved = await this.auth.rpc("studio_save_resource_v2", { p_document: document, p_new: isNew });
      return { resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: !!saved.deduplicated };
    } catch (error) {
      if (!isMissingFunction(error)) throw error;
    }
    await this.auth.rpc("studio_save_resource", { p_document: document, p_new: isNew });
    return { resourceId: document.id, revisionId: document.revisionId, deduplicated: false };
  }

  async loadResourceDocument(resourceId, revisionId) {
    const data = await this.auth.call((client) => client.from("resource_revisions").select("document")
      .eq("resource_id", resourceId).eq("id", revisionId).maybeSingle());
    if (!data) throw new Error(`Missing resource ${resourceId}, revision ${revisionId}.`);
    return data.document;
  }

  /** Latest revision of a resource via admin_resource_revisions (super admin). */
  async latestResourceRevision(resourceId) {
    const rows = await this.auth.rpc("admin_resource_revisions", { p_resource: resourceId });
    const row = rows?.[0];
    if (!row) throw new Error(`Resource ${resourceId} not found.`);
    if (row.archived) throw new Error(`Resource ${resourceId} is archived.`);
    return { resourceId: row.id, revisionId: row.revision_id, name: row.name, kind: row.kind,
      mimeType: row.mime_type, sourceType: row.source_type };
  }

  async listResources(kind = null) {
    const rows = await this.auth.rpc("admin_resource_revisions", { p_resource: null });
    return (rows ?? [])
      .filter((row) => !row.archived && (!kind || row.kind === kind))
      .map((row) => ({ resourceId: row.id, revisionId: row.revision_id, name: row.name,
        kind: row.kind, target: row.target, sourceType: row.source_type, mimeType: row.mime_type,
        createdAt: row.created_at }));
  }

  async listProductions({ query = null, archived = false } = {}) {
    return this.auth.rpc("admin_production_list", {
      p_archived: archived, p_mode: null, p_query: query, p_offset: 0,
    });
  }

  /**
   * Uploads bytes to the private media bucket content-addressed by sha256,
   * mirroring app/routes/admin/media-api.ts. Returns the asset source fields.
   */
  async uploadAsset(bytes, filename) {
    const format = detectAssetFormat(filename);
    if (!format)
      throw new Error(`Unsupported file extension. Supported: ${Object.keys(ASSET_FORMATS).join(", ")}.`);
    if (!bytes.length || bytes.length > MAX_ASSET_BYTES)
      throw new Error(`File must be between 1 byte and ${MAX_ASSET_BYTES / (1024 * 1024)} MiB.`);
    if (!inspectAssetBytes(format, bytes))
      throw new Error("File contents do not match the supported binary format for its extension.");
    const mimeType = ASSET_FORMATS[format];
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const path = `${checksum}.${format}`;
    await this.auth.runWithRetry(async (client) => {
      const storage = client.storage.from(MEDIA_BUCKET);
      const upload = await storage.upload(path, bytes, { upsert: false, contentType: mimeType });
      if (!upload.error) return;
      // Content-addressed: the object may already exist from an identical upload.
      const exists = await storage.exists(path);
      if (exists.data) return;
      if (isAuthError(upload.error)) throw upload.error; // refresh the session and retry once
      throw new Error(`Upload failed: ${upload.error.message}. ` +
        "Storage uploads require a super-admin session and the private media bucket.");
    });
    return { type: "asset", bucket: MEDIA_BUCKET, path, mimeType, byteSize: bytes.length, checksum };
  }
}

// ---------------------------------------------------------------------------
// Tool definitions and handlers
// ---------------------------------------------------------------------------

const uuid = (value) => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

const vector3 = (value) => Array.isArray(value) && value.length === 3 &&
  value.every((item) => typeof item === "number" && Number.isFinite(item));

function requireArgs(args, ...names) {
  for (const name of names)
    if (args[name] === undefined || args[name] === null || args[name] === "")
      throw new Error(`Missing required argument: ${name}`);
}

function summarizeProduction(production, version) {
  return {
    id: production.id, title: production.title, description: production.description, version,
    settings: production.settings,
    resources: production.resources.map((ref) => ({ alias: ref.id, resourceId: ref.resourceId, revisionId: ref.revisionId })),
    scenes: production.scenes.map((scene, index) => ({
      index, id: scene.id, name: scene.name, durationInFrames: scene.durationInFrames,
      visuals: scene.visuals.map((visual) => ({ id: visual.id, name: visual.name,
        resourceRefId: visual.resourceRefId ?? null, children: visual.children.length })),
      audio: scene.audio.map((clip) => ({ id: clip.id, name: clip.name, category: clip.category,
        source: clip.source.type, startFrame: clip.startFrame, durationInFrames: clip.durationInFrames })),
      subtitles: scene.subtitles.map((track) => ({ language: track.language, cues: track.cues.length })),
    })),
  };
}

const tools = [
  {
    name: "wisnip_upload_resource",
    title: "Upload a Wisnip resource",
    description: "Upload a local binary asset (GLB character/model, image, audio, font, video, texture) " +
      "as a new Wisnip resource. The file is stored content-addressed (sha256) in the private media " +
      "bucket and registered through the same RPC the Studio uses. Returns the new resourceId and revisionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Absolute path to the local file (glb, png, jpg, jpeg, webp, ktx2, wav, mp3, ogg, woff2, ttf or mp4)." },
        kind: { type: "string", enum: RESOURCE_KINDS, description: "Resource kind." },
        name: { type: "string", description: "Resource name. Defaults to the file name." },
        description: { type: "string", description: "Optional description." },
        tags: { type: "array", items: { type: "string" }, description: "Optional tags." },
      },
      required: ["filePath", "kind"],
    },
  },
  {
    name: "wisnip_list_resources",
    title: "List Wisnip resources",
    description: "List resources with their latest revision (id, name, kind, target, source type, MIME type). " +
      "Requires a super-admin session. Optionally filter by kind.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: RESOURCE_KINDS, description: "Only list resources of this kind." },
      },
    },
  },
  {
    name: "wisnip_create_production",
    title: "Create a production",
    description: "Create a new Wisnip production (working draft v1) with the given title and optional " +
      "settings. Starts with one 10-second scene, or with the provided scene list. Returns the productionId.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Production title (1-180 characters)." },
        description: { type: "string", description: "Optional description (up to 4000 characters)." },
        fps: { type: "number", description: "Frames per second (1-120, default 30)." },
        width: { type: "number", description: "Canvas width in pixels (64-4096, default 1920)." },
        height: { type: "number", description: "Canvas height in pixels (64-4096, default 1080)." },
        mode: { type: "string", enum: ["timeline", "interactive", "hybrid"], description: "Production mode (default timeline)." },
        scenes: {
          type: "array",
          description: "Optional scenes replacing the default first scene.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              durationSeconds: { type: "number" },
            },
            required: ["name"],
          },
        },
      },
      required: ["title"],
    },
  },
  {
    name: "wisnip_list_productions",
    title: "List productions",
    description: "List productions (id, title, mode, scene count, version, published state). " +
      "Requires a super-admin session. Supports a text query and archived productions.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional text matched against title and description." },
        archived: { type: "boolean", description: "List archived productions instead (default false)." },
      },
    },
  },
  {
    name: "wisnip_get_production",
    title: "Get a production",
    description: "Load a production's working draft and return a structured summary: settings, pinned " +
      "resource references, scenes with layers, audio clips and subtitle tracks.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
      },
      required: ["productionId"],
    },
  },
  {
    name: "wisnip_add_scene",
    title: "Add a scene",
    description: "Append a scene to a production's working draft. Saves through the studio RPC with " +
      "optimistic concurrency (the save fails if the draft changed since it was loaded).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        name: { type: "string", description: "Scene name (1-120 characters)." },
        durationSeconds: { type: "number", description: "Scene length in seconds (default 10, max 1800)." },
      },
      required: ["productionId", "name"],
    },
  },
  {
    name: "wisnip_use_resource_in_scene",
    title: "Place a resource in a scene",
    description: "Add a visual layer for a resource (typically a character or model GLB) to a scene. " +
      "Pins the resource's latest revision as a production resource reference and attaches a layer " +
      "whose resourceRefId points at it. Optionally set position, rotation and scale in the layer properties.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        resourceId: { type: "string", description: "Resource UUID (from wisnip_upload_resource or wisnip_list_resources)." },
        name: { type: "string", description: "Layer name. Defaults to the resource name." },
        position: { type: "array", items: { type: "number" }, description: "Position [x, y, z] stored in layer properties." },
        rotation: { type: "array", items: { type: "number" }, description: "Rotation [x, y, z] in radians." },
        scale: { type: "array", items: { type: "number" }, description: "Scale [x, y, z]." },
      },
      required: ["productionId", "sceneId", "resourceId"],
    },
  },
  {
    name: "wisnip_set_resource_model_overrides",
    title: "Set GLB node overrides",
    description: "Set per-node overrides (position, rotation, scale, visible, color) on a GLB resource " +
      "by saving a new resource revision. Keys are node paths like \"0\", \"0/1\", \"0/1/2\". " +
      "Overrides apply wherever the resource revision is used.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        resourceId: { type: "string", description: "Resource UUID of a GLB asset." },
        overrides: {
          type: "object",
          description: "Node path -> { position?, rotation?, scale?, visible?, color? }. Node paths look like \"0\", \"0/1\".",
          additionalProperties: {
            type: "object",
            properties: {
              position: { type: "array", items: { type: "number" } },
              rotation: { type: "array", items: { type: "number" } },
              scale: { type: "array", items: { type: "number" } },
              visible: { type: "boolean" },
              color: { type: "string", description: "Hex color, e.g. #ff0000." },
            },
          },
        },
      },
      required: ["resourceId", "overrides"],
    },
  },
  {
    name: "wisnip_add_narration",
    title: "Add a narration clip",
    description: "Add a narration audio clip to a scene. The clip stores the text, voice and language; " +
      "the audio is synthesized and prepared in Studio (or by the app's AI pipeline), which pins the " +
      "prepared resource. Voices: af_*/am_*/bf_*/bm_* (English), hf_*/hm_* (Hindi).",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {
        productionId: { type: "string", description: "Production UUID." },
        sceneId: { type: "string", description: "Scene id or name." },
        text: { type: "string", description: "Narration text (1-20000 characters)." },
        voice: { type: "string", enum: NARRATION_VOICES, description: `Voice id (default ${DEFAULT_NARRATION_VOICE}).` },
        language: { type: "string", enum: NARRATION_LANGUAGES, description: "Voice language (default en; must match the voice)." },
        startFrame: { type: "number", description: "Frame the narration starts at within the scene (default 0)." },
        durationSeconds: { type: "number", description: "Clip length in seconds. Defaults to the rest of the scene." },
        speed: { type: "number", description: "Speech speed 0.25-4 (default 1)." },
      },
      required: ["productionId", "sceneId", "text"],
    },
  },
];

function findScene(production, idOrName) {
  const scene = production.scenes.find((item) => item.id === idOrName || item.name === idOrName);
  if (!scene)
    throw new Error(`Scene "${idOrName}" does not exist. Scenes: ${
      production.scenes.map((item, index) => `${index + 1}. ${item.name} (${item.id})`).join(", ")}`);
  return scene;
}

async function uploadResource(service, args) {
  requireArgs(args, "filePath", "kind");
  const { filePath, kind, name, description, tags } = args;
  if (!RESOURCE_KINDS.includes(kind))
    throw new Error(`kind must be one of: ${RESOURCE_KINDS.join(", ")}.`);
  let stat;
  try {
    stat = statSync(filePath);
  } catch {
    throw new Error(`File not found: ${filePath}`);
  }
  if (!stat.isFile()) throw new Error(`Not a file: ${filePath}`);
  if (stat.size > MAX_ASSET_BYTES)
    throw new Error(`File exceeds the ${MAX_ASSET_BYTES / (1024 * 1024)} MiB storage limit.`);
  const bytes = readFileSync(filePath);
  const source = await service.uploadAsset(bytes, filePath);
  const document = buildResourceDocument({
    name: (name?.trim() || basename(filePath)).slice(0, 200),
    kind,
    description: (description ?? "").slice(0, 4000),
    tags: (tags ?? []).slice(0, 32).map((tag) => String(tag).slice(0, 60)),
    source,
  });
  const issues = validateResourceDocument(document);
  if (issues.length) throw new Error(`Invalid resource: ${issues.slice(0, 6).join("; ")}`);
  const saved = await service.saveResource(document, true);
  return {
    resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: saved.deduplicated,
    name: document.name, kind: document.kind, path: source.path, mimeType: source.mimeType,
    byteSize: source.byteSize, checksum: source.checksum,
  };
}

async function listResources(service, args) {
  const resources = await service.listResources(args.kind ?? null);
  return { count: resources.length, resources };
}

async function createProduction(service, args) {
  requireArgs(args, "title");
  const title = String(args.title).trim();
  if (!title || title.length > 180) throw new Error("title must be 1-180 characters.");
  const description = String(args.description ?? "").slice(0, 4000);
  const fps = args.fps ?? 30;
  const width = args.width ?? 1920;
  const height = args.height ?? 1080;
  const mode = args.mode ?? "timeline";
  if (!Number.isInteger(fps) || fps < 1 || fps > 120) throw new Error("fps must be an integer between 1 and 120.");
  if (!Number.isInteger(width) || width < 64 || width > 4096) throw new Error("width must be an integer between 64 and 4096.");
  if (!Number.isInteger(height) || height < 64 || height > 4096) throw new Error("height must be an integer between 64 and 4096.");
  if (!["timeline", "interactive", "hybrid"].includes(mode)) throw new Error("mode must be timeline, interactive or hybrid.");
  let scenes = null;
  if (args.scenes !== undefined) {
    if (!Array.isArray(args.scenes) || args.scenes.length === 0 || args.scenes.length > 200)
      throw new Error("scenes must be a non-empty array of at most 200 scenes.");
    scenes = args.scenes.map((spec, index) => {
      const name = String(spec?.name ?? "").trim();
      if (!name || name.length > 120) throw new Error(`scenes.${index}.name must be 1-120 characters.`);
      const seconds = spec?.durationSeconds ?? 10;
      if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 1800)
        throw new Error(`scenes.${index}.durationSeconds must be between 0 and 1800 seconds.`);
      return buildScene(name, Math.max(1, Math.round(seconds * fps)));
    });
  }
  const document = buildProductionDocument({ title, description, fps, width, height, mode, scenes });
  const issues = validateProductionDocument(document);
  if (issues.length) throw new Error(`Invalid production: ${issues.slice(0, 6).join("; ")}`);
  const saved = await service.saveProduction(document, 0);
  return { productionId: document.id, title: document.title, version: saved.version,
    sceneCount: document.scenes.length, fps, width, height, mode };
}

async function listProductions(service, args) {
  const rows = await service.listProductions({
    query: args.query ? String(args.query).slice(0, 160) : null,
    archived: args.archived === true,
  });
  return {
    count: rows?.length ?? 0,
    productions: (rows ?? []).map((row) => ({
      id: row.id, title: row.title, description: row.description, version: Number(row.version),
      mode: row.settings?.mode ?? null, sceneCount: Number(row.scene_count), frames: Number(row.frames),
      updatedAt: row.updated_at, archivedAt: row.archived_at,
      published: !!row.published_revision_id,
    })),
  };
}

async function getProduction(service, args) {
  requireArgs(args, "productionId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const working = await service.loadWorkingProduction(args.productionId);
  return summarizeProduction(working.production, working.version);
}

async function addScene(service, args) {
  requireArgs(args, "productionId", "name");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const name = String(args.name).trim();
  if (!name || name.length > 120) throw new Error("name must be 1-120 characters.");
  const seconds = args.durationSeconds ?? 10;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0 || seconds > 1800)
    throw new Error("durationSeconds must be between 0 and 1800 seconds.");
  let sceneId = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = buildScene(name, Math.max(1, Math.round(seconds * production.settings.fps)));
    sceneId = scene.id;
    production.scenes.push(scene);
  });
  return { productionId: args.productionId, sceneId, name, durationSeconds: seconds, version };
}

async function useResourceInScene(service, args) {
  requireArgs(args, "productionId", "sceneId", "resourceId");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  if (!uuid(args.resourceId)) throw new Error("resourceId must be a UUID.");
  for (const [field, value] of [["position", args.position], ["rotation", args.rotation], ["scale", args.scale]])
    if (value !== undefined && !vector3(value)) throw new Error(`${field} must be an array of three numbers.`);
  const latest = await service.latestResourceRevision(args.resourceId);
  let layerId = null;
  let alias = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    // Reuse an existing pin of the same revision, otherwise add one.
    let reference = production.resources.find((item) => item.resourceId === latest.resourceId &&
      item.revisionId === latest.revisionId);
    if (!reference) {
      reference = { id: createId(), resourceId: latest.resourceId, revisionId: latest.revisionId, parameters: {} };
      production.resources.push(reference);
    }
    alias = reference.id;
    const properties = {};
    if (args.position) properties.position = args.position;
    if (args.rotation) properties.rotation = args.rotation;
    if (args.scale) properties.scale = args.scale;
    const layer = buildVisualElement({
      name: (args.name?.trim() || latest.name || "Resource").slice(0, 120),
      durationInFrames: Math.max(1, scene.durationInFrames),
      resourceRefId: reference.id,
      properties,
    });
    layerId = layer.id;
    scene.visuals.push(layer);
  });
  return { productionId: args.productionId, sceneId: args.sceneId, layerId, resourceAlias: alias,
    resourceId: latest.resourceId, revisionId: latest.revisionId, version };
}

async function setResourceModelOverrides(service, args) {
  requireArgs(args, "resourceId", "overrides");
  if (!uuid(args.resourceId)) throw new Error("resourceId must be a UUID.");
  const issues = validateModelOverrides(args.overrides);
  if (issues.length) throw new Error(`Invalid overrides: ${issues.slice(0, 8).join("; ")}`);
  const latest = await service.latestResourceRevision(args.resourceId);
  const document = await service.loadResourceDocument(latest.resourceId, latest.revisionId);
  const resourceIssues = validateResourceDocument(document);
  if (resourceIssues.length)
    throw new Error(`The stored resource is invalid: ${resourceIssues.slice(0, 6).join("; ")}`);
  if (document.source?.type !== "asset" || document.source.mimeType !== "model/gltf-binary")
    throw new Error("Node overrides require a GLB asset resource.");
  const next = {
    ...structuredClone(document),
    revisionId: createId(),
    modelOverrides: args.overrides,
    createdAt: new Date().toISOString(),
  };
  const nextIssues = validateResourceDocument(next);
  if (nextIssues.length) throw new Error(`Invalid resource: ${nextIssues.slice(0, 6).join("; ")}`);
  const saved = await service.saveResource(next, false);
  return { resourceId: saved.resourceId, revisionId: saved.revisionId, deduplicated: saved.deduplicated,
    overrideCount: Object.keys(args.overrides).length };
}

async function addNarration(service, args) {
  requireArgs(args, "productionId", "sceneId", "text");
  if (!uuid(args.productionId)) throw new Error("productionId must be a UUID.");
  const text = String(args.text).trim();
  if (!text || text.length > 20_000) throw new Error("text must be 1-20000 characters.");
  const voice = args.voice ?? DEFAULT_NARRATION_VOICE;
  if (!NARRATION_VOICES.includes(voice))
    throw new Error(`voice must be one of the supported Kokoro voices (e.g. ${DEFAULT_NARRATION_VOICE}, af_heart).`);
  const language = args.language ?? voiceLanguage(voice) ?? "en";
  if (!NARRATION_LANGUAGES.includes(language)) throw new Error("language must be en or hi.");
  if (voiceLanguage(voice) !== language)
    throw new Error(`Voice ${voice} belongs to language ${voiceLanguage(voice)}, not ${language}.`);
  const speed = args.speed ?? 1;
  if (typeof speed !== "number" || !Number.isFinite(speed) || speed < 0.25 || speed > 4)
    throw new Error("speed must be between 0.25 and 4.");
  let clipId = null;
  const { version } = await service.mutateProduction(args.productionId, (production) => {
    const scene = findScene(production, args.sceneId);
    const startFrame = args.startFrame ?? 0;
    if (!Number.isInteger(startFrame) || startFrame < 0 || startFrame >= scene.durationInFrames)
      return `startFrame must be an integer within the scene (0-${scene.durationInFrames - 1}).`;
    const durationInFrames = args.durationSeconds !== undefined
      ? Math.max(1, Math.round(args.durationSeconds * production.settings.fps))
      : scene.durationInFrames - startFrame;
    const clip = buildNarrationClip({
      text, voice, language, startFrame,
      durationInFrames: Math.min(durationInFrames, scene.durationInFrames - startFrame),
      speed: speed === 1 ? undefined : speed,
    });
    clipId = clip.id;
    scene.audio.push(clip);
  });
  return { productionId: args.productionId, sceneId: args.sceneId, clipId, voice, language, version,
    note: "The narration audio is synthesized when the clip is prepared in Studio or by the app's AI pipeline." };
}

const handlers = {
  wisnip_upload_resource: uploadResource,
  wisnip_list_resources: listResources,
  wisnip_create_production: createProduction,
  wisnip_list_productions: listProductions,
  wisnip_get_production: getProduction,
  wisnip_add_scene: addScene,
  wisnip_use_resource_in_scene: useResourceInScene,
  wisnip_set_resource_model_overrides: setResourceModelOverrides,
  wisnip_add_narration: addNarration,
};

// ---------------------------------------------------------------------------
// MCP server wiring
// ---------------------------------------------------------------------------

export function createMcpServer(service) {
  const server = new Server(
    { name: "wisnip-mcp", version: "2.0.0" },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const handler = handlers[name];
    if (!handler)
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    try {
      const result = await handler(service, args);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { content: [{ type: "text", text: `Error: ${message}` }], isError: true };
    }
  });

  return server;
}

async function main() {
  const auth = new SupabaseAuth();
  const service = new WisnipService(auth);

  // Start authentication early for fast feedback, but never block the protocol:
  // tool calls report the auth error if it fails.
  auth.ensure().catch((error) => log(`Authentication failed: ${error.message}`));

  const server = createMcpServer(service);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log("Wisnip MCP server running on stdio.");

  const shutdown = () => process.exit(0);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

// Only start when run directly; tests import createMcpServer or the core module.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    log(`Fatal: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}