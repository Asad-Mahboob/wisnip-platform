// Delegated credentials for background AI work. A job acts as the super administrator who started
// it, through RLS, using that user's current access token. Tokens are held only in this process's
// memory, refreshed whenever the user contacts the server, and never stored or logged.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { publicConfig } from "../../lib/supabase.server";

type Credential = { token: string; expiresAt: number };

const state = globalThis as typeof globalThis & { __wisnipAiCredentials?: Map<string, Credential> };
const credentials = state.__wisnipAiCredentials ??= new Map();

export class CredentialsUnavailable extends Error {
  constructor() { super("The job is waiting for its owner to reconnect so it can continue with fresh credentials."); this.name = "CredentialsUnavailable"; }
}

/** Records the caller's current access token. `expiresAt` is in seconds since the epoch. */
export function rememberCredential(userId: string, token: string, expiresAt: number | undefined) {
  if (!token) return;
  const expiry = (expiresAt ?? decodeExpiry(token) ?? 0) * 1000;
  const existing = credentials.get(userId);
  if (!existing || expiry >= existing.expiresAt) credentials.set(userId, { token, expiresAt: expiry });
}

export function forgetCredential(userId: string) { credentials.delete(userId); }

export function hasCredential(userId: string, marginMs = 60_000) {
  const credential = credentials.get(userId);
  return !!credential && credential.expiresAt - marginMs > Date.now();
}

function currentToken(userId: string): string {
  const credential = credentials.get(userId);
  if (!credential || credential.expiresAt - 15_000 < Date.now()) throw new CredentialsUnavailable();
  return credential.token;
}

function decodeExpiry(token: string): number | null {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch { return null; }
}

/**
 * A Supabase client whose every request carries the user's latest access token. When the token
 * has expired and no fresh one has arrived, requests fail with CredentialsUnavailable and the job
 * pauses at its last checkpoint.
 */
export function delegatedClient(userId: string): SupabaseClient {
  const { url, key, configured } = publicConfig();
  if (!configured) throw new Error("Supabase is not configured.");
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.set("Authorization", "Bearer " + currentToken(userId));
        return fetch(input, { ...init, headers });
      },
    },
  });
}
