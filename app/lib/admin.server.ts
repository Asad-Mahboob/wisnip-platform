import { redirect } from "react-router";
import { serverSupabase } from "./supabase.server";

export async function requireAdmin(request: Request) {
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
