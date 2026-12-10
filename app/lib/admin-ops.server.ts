// Helpers for administration workspaces backed by the Intelligent Admin migrations.
import type { PostgrestError } from "@supabase/supabase-js";

export const MIGRATION_NOTICE = "Apply the Intelligent Admin migrations (supabase/migrations/20261209*) to enable this workspace.";

export function schemaMissing(error: { code?: string } | null | undefined) {
  return !!error && ["PGRST202", "PGRST205", "42P01", "42883"].includes(error.code ?? "");
}

/** Converts a Postgres permission or validation error into a message safe to show an administrator. */
export function adminError(error: PostgrestError | null | undefined, fallback: string) {
  if (!error) return fallback;
  if (schemaMissing(error)) return MIGRATION_NOTICE;
  if (error.code === "42501") return error.message || "You are not allowed to do that.";
  if (["P0001", "P0002", "22023", "23505", "40001"].includes(error.code ?? "")) return error.message;
  return fallback;
}
