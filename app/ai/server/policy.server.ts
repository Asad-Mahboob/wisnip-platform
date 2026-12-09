// AI access policy. Enforced in three places: here (server routes), in every AI RPC and table
// policy (wisnip_has_capability in Postgres) and in the tool registry. Hiding UI is never relied on.
import { requireAdmin } from "../../lib/admin.server";
import { rememberCredential } from "../jobs/credentials.server";
import { AiSchemaMissing } from "../persistence/supabase-store.server";
import { aiRuntime, requestStore } from "./runtime.server";

const lastRecovery = new Map<string, number>();

export async function requireAiAccess(request: Request, context?: object) {
  const session = await requireAdmin(request, context);
  const { data: allowed, error } = await session.supabase.rpc("wisnip_has_capability", { p_capability: "ai.use" });
  if (error) {
    if (["PGRST202", "42883"].includes(error.code ?? "")) throw new Response(new AiSchemaMissing().message, { status: 503, headers: session.headers });
    throw new Response("Unable to verify AI access.", { status: 500, headers: session.headers });
  }
  if (allowed !== true) throw new Response("AI administration is restricted to super administrators.", { status: 403, headers: session.headers });
  // Keep the delegated credential fresh so background jobs can continue as this user.
  const { data: { session: auth } } = await session.supabase.auth.getSession();
  if (auth?.access_token) {
    rememberCredential(session.user.id, auth.access_token, auth.expires_at);
    const now = Date.now();
    if ((lastRecovery.get(session.user.id) ?? 0) + 60_000 < now) {
      lastRecovery.set(session.user.id, now);
      void aiRuntime().runner.recover(session.user.id, requestStore(session.supabase, session.user.id)).catch(() => {});
    }
  }
  return { ...session, store: requestStore(session.supabase, session.user.id) };
}
