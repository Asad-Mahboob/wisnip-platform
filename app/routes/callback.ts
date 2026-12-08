import { redirect } from "react-router";
import { parse, serialize } from "cookie";
import { publicConfig, serverSupabase } from "../lib/supabase.server";
import { returnPath, withAuthError } from "../public/return-path";

export async function loader({ request }: { request: Request }) {
  const params = new URL(request.url).searchParams;
  const code = params.get("code");
  const next = returnPath(parse(request.headers.get("Cookie") ?? "")["wisnip-auth-return"]);
  // Return to the page the visitor started from; the sign-in modal reopens
  // there with an explanation instead of a separate error page.
  const errorPage = withAuthError(next, params.get("error") === "access_denied" ? "cancelled" : "callback");
  if (!publicConfig().configured) return redirect(errorPage);
  const { supabase, headers } = serverSupabase(request);
  headers.append("Set-Cookie", serialize("wisnip-auth-return", "", { path: "/auth/callback", maxAge: 0 }));
  if (!code) return redirect(errorPage, { headers });
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  if (error) return redirect(errorPage, { headers });
  const target = new URL(next, "https://wisnip.invalid");
  target.searchParams.set("oauth-return", "1");
  return redirect(target.pathname + target.search + target.hash, { headers });
}
