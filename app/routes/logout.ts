import { validatedMutationOrigin } from "../lib/request-origin.server";
import { data, redirect } from "react-router";
import { serverSupabase } from "../lib/supabase.server";

export async function action({ request }: { request: Request }) {
  if (!validatedMutationOrigin(request)) throw new Response("Invalid request origin.", { status: 403 });
  const { supabase, headers } = serverSupabase(request);
  const { error } = await supabase.auth.signOut();
  // The confirmation dialog asks for JSON so it can show errors in place;
  // plain form posts keep working without JavaScript.
  if (request.headers.get("Accept")?.includes("application/json")) {
    return data(error ? { ok: false } : { ok: true }, { status: error ? 502 : 200, headers });
  }
  return redirect(error ? "/?authError=logout" : "/", { headers });
}
