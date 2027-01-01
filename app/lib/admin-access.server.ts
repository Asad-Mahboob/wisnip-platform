// Universal admin-panel gate. When WISNIP_ADMIN_PASSWORD and WISNIP_ADMIN_EMAIL are set, a
// visitor without a permitted Wisnip session is sent to /admin-access instead of an error page;
// entering the universal password signs them in as the configured admin account, so every admin
// RPC sees a real super-admin session. Google-signed-in administrators are never redirected —
// they pass the normal session check and enter directly, without seeing the password page.
// With the variables unset, access is exactly as before (Google admin accounts only).
import { createHash, timingSafeEqual } from "node:crypto";
import { returnPath } from "../public/return-path";
import { serverSupabase } from "./supabase.server";

export function adminAccessConfig() {
  const password = process.env.WISNIP_ADMIN_PASSWORD?.trim() ?? "";
  const email = process.env.WISNIP_ADMIN_EMAIL?.trim() ?? "";
  return password && email ? { password, email } : null;
}

/** The gate's login page for this request (with a safe return path), or null when unconfigured. */
export function adminAccessTarget(request: Request): string | null {
  if (!adminAccessConfig()) return null;
  const url = new URL(request.url);
  return "/admin-access?next=" + encodeURIComponent(safeNext(returnPath(url.pathname + url.search)));
}

/** The gate page must never redirect to itself. */
export function safeNext(next: string): string {
  return next.startsWith("/admin-access") ? "/admin" : next;
}

/** Constant-time comparison; hashing first keeps password lengths from leaking. */
export function universalPasswordMatches(candidate: string): boolean {
  const config = adminAccessConfig();
  if (!config) return false;
  const a = createHash("sha256").update(candidate).digest();
  const b = createHash("sha256").update(config.password).digest();
  return timingSafeEqual(a, b);
}

// Best-effort brute-force limit. Each serverless instance keeps its own counters, so this is a
// speed bump rather than the only defence — keep the password long and rotate it if in doubt.
const attempts = new Map<string, { count: number; resetAt: number }>();
const MAX_ATTEMPTS = 10;
const WINDOW_MS = 10 * 60_000;

function clientKey(request: Request): string {
  return (request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local").slice(0, 120);
}

export function adminAccessRateLimited(request: Request): boolean {
  const entry = attempts.get(clientKey(request));
  return !!entry && entry.resetAt > Date.now() && entry.count >= MAX_ATTEMPTS;
}

export function registerAdminAccessFailure(request: Request): void {
  const key = clientKey(request);
  const now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + WINDOW_MS });
    if (attempts.size > 10_000) for (const [other, value] of attempts) if (value.resetAt <= now) attempts.delete(other);
    return;
  }
  entry.count++;
}

/** True when the visitor already holds a super-admin Supabase session — they skip the form. */
export async function hasSuperAdminSession(request: Request): Promise<boolean> {
  const { supabase } = serverSupabase(request);
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return false;
  const { data } = await supabase.from("admin_roles").select("role")
    .eq("user_id", user.id).eq("role", "super_admin").limit(1).maybeSingle();
  return !!data;
}