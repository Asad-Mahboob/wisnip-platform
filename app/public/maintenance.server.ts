// Public maintenance status, cached briefly per process so it costs at most one RPC every 30 s.
import type { SupabaseClient } from "@supabase/supabase-js";

export type PlatformStatus = { maintenance: boolean; message: string };
let cached: { value: PlatformStatus; expires: number } | null = null;
let pending: Promise<PlatformStatus> | null = null;

export async function platformStatus(db: SupabaseClient, ttlMs = 30_000): Promise<PlatformStatus> {
  if (cached && cached.expires > Date.now()) return cached.value;
  pending ??= (async () => {
    try {
      const { data, error } = await db.rpc("public_platform_status");
      // Before the migration is applied (or on error) the site stays live.
      const value: PlatformStatus = error || !data ? { maintenance: false, message: "" }
        : { maintenance: !!(data as PlatformStatus).maintenance, message: String((data as PlatformStatus).message ?? "").slice(0, 500) };
      cached = { value, expires: Date.now() + (error ? 5_000 : ttlMs) };
      return value;
    } finally { pending = null; }
  })();
  return pending;
}

export function resetPlatformStatusCache() { cached = null; }
