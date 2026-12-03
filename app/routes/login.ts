import { redirect } from "react-router";
import { serverSupabase } from "../lib/supabase.server";

export async function loader({ request }: { request: Request }) {
  const { supabase, headers } = serverSupabase(request);

  const origin = process.env.APP_ORIGIN ?? "http://localhost:5173";

  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: new URL("/auth/callback", origin).href,
      skipBrowserRedirect: true,
    },
  });

  if (error || !data.url) {
    return redirect("/?authError=login", { headers });
  }

  return redirect(data.url, { headers });
}

export const action = loader;
