import { redirect } from "react-router";
import { parse, serialize } from "cookie";
import { publicConfig, serverSupabase } from "../lib/supabase.server";
import { returnPath } from "../public/return-path";

export async function loader({ request }: { request: Request }) {
  const code = new URL(request.url).searchParams.get("code");
  const next = returnPath(parse(request.headers.get("Cookie") ?? "")["wisnip-auth-return"]);
  const errorPage = "/sign-in?" + new URLSearchParams({ next, authError: "callback" });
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
