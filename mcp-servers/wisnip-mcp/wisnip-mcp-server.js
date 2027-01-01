#!/usr/bin/env node

/**
 * Wisnip MCP server
 *
 * Exposes Wisnip content-creation operations over MCP (stdio) so AI clients
 * (Claude Desktop, Claude Code, mobile assistants, …) can author directly in
 * the Wisnip database using exactly the persistence paths the app uses:
 *
 *   - productions and scenes are saved through the studio_save / studio_save_v2
 *     RPCs with validated `wisnip-production` documents,
 *   - resources are saved through studio_save_resource / _v2 as validated
 *     `wisnip-resource` documents,
 *   - scene and layer code (choreography) is linted with the application's own
 *     static checks (wisnip-lint.js, ported from app/ai/tools/scene-code.server.ts)
 *     before it is saved,
 *   - binary assets are stored content-addressed (sha256) in the private
 *     `wisnip-stage8-media` bucket, respecting the storage policy.
 *
 * Tool definitions and handlers live in wisnip-tools.js; authoring guidance for
 * AI clients lives in wisnip-guide.js.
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
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  ASSET_FORMATS,
  MEDIA_BUCKET,
  MAX_ASSET_BYTES,
  detectAssetFormat,
  inspectAssetBytes,
  isAuthError,
  isMissingFunction,
  parseSessionCookieValue,
  validateProductionDocument,
} from "./wisnip-core.js";
import { lintProductionCode } from "./wisnip-lint.js";
import { handlers, tools } from "./wisnip-tools.js";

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
        // Attach the persisted session to the client — getUser/rpc calls need it
        // in memory (the client was created with persistSession: false).
        const { data, error } = await client.auth.setSession({
          access_token: persisted.access_token,
          refresh_token: persisted.refresh_token,
        });
        if (error || !data.session) {
          // The access token may already be expired; try refreshing with the refresh token.
          const refreshed = await client.auth.refreshSession({ refresh_token: persisted.refresh_token });
          if (refreshed.error || !refreshed.data.session)
            throw new Error(`The persisted session could not be restored: ${error?.message ?? refreshed.error?.message ?? "unknown error"}. ` +
              "Sign in to the app again and copy a fresh cookie (see README).");
          session = refreshed.data.session;
          persistSession(session);
        } else {
          session = data.session;
        }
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

  /**
   * Loads, mutates, validates and saves the working draft (mirrors
   * mutateProduction). With `lintCode`, every scene and layer code module is
   * also linted with the application's static checks before saving.
   */
  async mutateProduction(id, mutate, options = {}) {
    const working = await this.loadWorkingProduction(id);
    const next = structuredClone(working.production);
    const problem = await mutate(next, working);
    if (typeof problem === "string") throw new Error(problem);
    const issues = validateProductionDocument(next);
    if (issues.length)
      throw new Error(`Invalid production: ${issues.slice(0, 8).join("; ")}`);
    if (options.lintCode) {
      const problems = lintProductionCode(next);
      if (problems.length)
        throw new Error(`Scene code problems:\n${problems.slice(0, 10).join("\n")}`);
    }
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
// MCP server wiring
// ---------------------------------------------------------------------------

export function createMcpServer(service) {
  const server = new Server(
    { name: "wisnip-mcp", version: "2.1.0" },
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

// Only start when run directly; tests import createMcpServer or the other modules.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    log(`Fatal: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}