import { redirect } from "react-router";
import { serverSupabase } from "./supabase.server";

const adminRequests = new WeakMap<object, ReturnType<typeof authorizeAdmin>>();

export function requireAdmin(request: Request, context?: object) {
  const key = context ?? request;
  const existing = adminRequests.get(key);
  if (existing) return existing;
  const session = authorizeAdmin(request);
  adminRequests.set(key, session);
  return session;
}

async function authorizeAdmin(request: Request) {
  const { supabase, headers } = serverSupabase(request);

  // Verify the authenticated user.
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    throw redirect("/", { headers });
  }

  // Verify administrative privileges.
  const { data, error } = await supabase
    .from("admin_roles")
    .select("role")
    .eq("user_id", user.id)
    .eq("role", "super_admin")
    .limit(1)
    .maybeSingle();

  if (error) {
    console.error("Admin authorization failed:", error.message);

    throw new Response("Unable to verify admin access.", {
      status: 500,
      headers,
    });
  }

  if (!data) {
    throw new Response("Access denied.", {
      status: 403,
      headers,
    });
  }

  return {
    supabase,
    user,
    role: data.role,
    headers,
  };
}
