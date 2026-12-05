import { validatedMutationOrigin } from "../lib/request-origin.server";
import { redirect } from "react-router";
import { serialize } from "cookie";
import { publicConfig, serverSupabase } from "../lib/supabase.server";
import { returnPath } from "../public/return-path";

export async function loader({ request }: { request: Request }) {
  return redirect("/sign-in?" + new URLSearchParams({ next: returnPath(new URL(request.url).searchParams.get("next")) }));
}

export async function action({ request }: { request: Request }) {
  const origin = validatedMutationOrigin(request);
  if (!origin) throw new Response("Invalid request origin.", { status: 403 });
  const next = returnPath((await request.formData()).get("next"));
  const errorPage = "/sign-in?" + new URLSearchParams({ next, authError: "login" });
  if (!publicConfig().configured) return redirect(errorPage);
  const { supabase, headers } = serverSupabase(request);
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: new URL("/auth/callback", origin).href, skipBrowserRedirect: true },
  });
  if (error || !data.url) return redirect(errorPage, { headers });
  headers.append("Set-Cookie", serialize("wisnip-auth-return", next, {
    path: "/auth/callback", maxAge: 900, httpOnly: true, sameSite: "lax", secure: new URL(origin).protocol === "https:",
  }));
  return redirect(data.url, { headers });
}
