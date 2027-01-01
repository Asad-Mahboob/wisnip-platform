import { redirect } from "react-router";
import { serverSupabase } from "./supabase.server";
import { canStaff, teamRoles, type StaffRole } from "./team-permissions";
import { adminAccessTarget } from "./admin-access.server";

const adminRequests = new WeakMap<object, ReturnType<typeof authenticate>>();
const teamRequests = new WeakMap<object, ReturnType<typeof authorizeTeam>>();

function authenticateRequest(request: Request, context?: object) {
  const key = context ?? request;
  const existing = adminRequests.get(key);
  if (existing) return existing;
  const session = authenticate(request);
  adminRequests.set(key, session);
  return session;
}

function denied(headers: Headers): never {
  throw new Response("Access denied.", { status: 403, headers });
}

export async function requireAdmin(request: Request, context?: object) {
  const session = await authenticateRequest(request, context);
  if (!session.superAdmin) denied(session.headers);
  return { ...session, role: "super_admin" as const };
}

export async function requireProductionStaff(request: Request, context?: object) {
  const key = context ?? request;
  const existing = teamRequests.get(key);
  if (existing) return existing;
  const session = authorizeTeam(request, context);
  teamRequests.set(key, session);
  return session;
}

export function requireStaffCapability(
  session: Awaited<ReturnType<typeof requireProductionStaff>>,
  capability: Parameters<typeof canStaff>[1],
) {
  if (!canStaff(session.roles, capability)) denied(session.headers);
}

async function authenticate(request: Request) {
  const { supabase, headers } = serverSupabase(request);
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user)
    // With the universal admin gate configured, session-less visitors reach the password page
    // instead of being bounced to the public home page; Google-signed-in admins never get here.
    throw redirect(adminAccessTarget(request) ?? "/", { headers });
  const { data, error } = await supabase.from("admin_roles").select("role")
    .eq("user_id", user.id).eq("role", "super_admin").limit(1).maybeSingle();
  if (error) throw new Response("Unable to verify admin access.", { status: 500, headers });
  return { supabase, user, headers, superAdmin: !!data };
}

async function authorizeTeam(request: Request, context?: object) {
  const session = await authenticateRequest(request, context);
  if (session.superAdmin) {
    return { ...session, roles: ["super_admin"] as StaffRole[] };
  }
  if (session.user.is_anonymous) denied(session.headers);
  const { data, error } = await session.supabase.from("wisnip_team_roles")
    .select("role").eq("user_id", session.user.id);
  if (error) throw new Response("Unable to verify team access.", { status: 500, headers: session.headers });
  const roles = teamRoles.filter(role => data?.some(row => row.role === role));
  if (!roles.length) {
    // Signed in, but not a permitted person: offer the universal-password gate when configured.
    const gate = adminAccessTarget(request);
    if (gate) throw redirect(gate, { headers: session.headers });
    denied(session.headers);
  }
  return { ...session, roles };
}
