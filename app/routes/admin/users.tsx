import { Form, data, useNavigation, useSearchParams } from "react-router";
import { z } from "zod";
import type { Route } from "./+types/users";
import { requireAdmin } from "../../lib/admin.server";
import { adminError, MIGRATION_NOTICE, schemaMissing } from "../../lib/admin-ops.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { formatDate } from "../../lib/format";
import { teamRoles } from "../../lib/team-permissions";
import { adminButton, adminInput, adminPage, adminSurface, Notice, PageHeading, Status } from "../../components/admin/management-ui";

// Capabilities that can be delegated. AI, configuration, user, audit and cleanup authority stays with
// super administrators regardless of grants (enforced by wisnip_has_capability in Postgres).
const DELEGABLE = ["content.publish", "resources.manage", "database.inspect"] as const;

type UserRow = { id: string; email: string | null; created_at: string; last_sign_in_at: string | null; super_admin: boolean;
  team_roles: string[]; capabilities: string[]; total: number };

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, user } = await requireAdmin(request, context);
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").slice(0, 160);
  const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
  const { data: rows, error } = await supabase.rpc("admin_list_users", { p_query: query, p_offset: offset });
  if (error) return data({ users: [] as UserRow[], total: 0, error: schemaMissing(error) ? MIGRATION_NOTICE : "Unable to load accounts.", self: user.id, offset }, { headers });
  const users = (rows ?? []) as UserRow[];
  return data({ users, total: Number(users[0]?.total ?? 0), error: null, self: user.id, offset }, { headers });
}

const schema = z.discriminatedUnion("intent", [
  z.object({ intent: z.literal("super-admin"), user: z.uuid(), grant: z.enum(["true", "false"]), confirmation: z.string().max(320) }),
  z.object({ intent: z.literal("capability"), user: z.uuid(), capability: z.enum(DELEGABLE), grant: z.enum(["true", "false"]) }),
  z.object({ intent: z.literal("team"), user: z.uuid(), role: z.enum(teamRoles), grant: z.enum(["true", "false"]) }),
]);

export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  if (!validatedMutationOrigin(request)) throw new Response("Invalid origin", { status: 403, headers });
  const parsed = schema.safeParse(Object.fromEntries(await request.formData()));
  if (!parsed.success) return data({ error: "Invalid request.", ok: null }, { status: 400, headers });
  const input = parsed.data;
  const grant = input.grant === "true";
  if (input.intent === "super-admin") {
    const { error } = await supabase.rpc("admin_set_super_admin", { p_user: input.user, p_grant: grant, p_confirmation: input.confirmation.trim() });
    if (error) return data({ error: adminError(error, "Unable to change super administrator access."), ok: null }, { status: 400, headers });
    return data({ error: null, ok: grant ? "Super administrator access granted." : "Super administrator access removed." }, { headers });
  }
  if (input.intent === "capability") {
    const { error } = await supabase.rpc("admin_set_capability", { p_user: input.user, p_capability: input.capability, p_grant: grant });
    if (error) return data({ error: adminError(error, "Unable to change the capability."), ok: null }, { status: 400, headers });
    return data({ error: null, ok: "Capability updated." }, { headers });
  }
  const { error } = grant
    ? await supabase.from("wisnip_team_roles").insert({ user_id: input.user, role: input.role })
    : await supabase.from("wisnip_team_roles").delete().eq("user_id", input.user).eq("role", input.role);
  if (error && !(grant && error.code === "23505")) return data({ error: adminError(error, "Unable to change the team role."), ok: null }, { status: 400, headers });
  return data({ error: null, ok: "Team role updated." }, { headers });
}

function SuperAdminControl({ user, self }: { user: UserRow; self: string }) {
  return <details className="text-sm">
    <summary className="cursor-pointer text-xs text-muted">{user.super_admin ? "Remove super administrator" : "Make super administrator"}</summary>
    <Form method="post" className="mt-2 grid gap-2 rounded-md border border-red-500/40 p-3">
      <input type="hidden" name="intent" value="super-admin" />
      <input type="hidden" name="user" value={user.id} />
      <input type="hidden" name="grant" value={String(!user.super_admin)} />
      <p className="text-xs">{user.super_admin
        ? (user.id === self ? "You are removing your own access. " : "") + "The last super administrator can never be removed."
        : "Super administrators have full authority, including AI administration, database cleanup, users and configuration."}</p>
      <label className="grid gap-1 text-xs">Type <strong>{user.email}</strong> to confirm
        <input className={adminInput} name="confirmation" autoComplete="off" required /></label>
      <button className={adminButton}>{user.super_admin ? "Remove access" : "Grant access"}</button>
    </Form>
  </details>;
}

export default function Users({ loaderData, actionData }: Route.ComponentProps) {
  const [params] = useSearchParams();
  const navigation = useNavigation();
  const { users, total, error, self, offset } = loaderData;
  return <section className={adminPage}>
    <PageHeading title="Users and permissions" description="Accounts, super administrators, production team roles and delegated capabilities. Every change is audited." />
    <Form method="get" className="mb-4 flex max-w-xl gap-2" role="search">
      <input className={adminInput} name="q" defaultValue={params.get("q") ?? ""} placeholder="Search by e-mail or account ID" aria-label="Search accounts" />
      <button className={adminButton}>Search</button>
    </Form>
    {error && <Notice>{error}</Notice>}
    {actionData?.error && <Notice>{actionData.error}</Notice>}
    {actionData?.ok && <p role="status" className="mb-3 text-sm text-accent">{actionData.ok}</p>}
    <p className="mb-2 text-xs text-muted">{total} account(s){navigation.state !== "idle" ? " · updating…" : ""}</p>
    <ul className="space-y-3">
      {users.map((user) => <li key={user.id} className={adminSurface + " grid gap-3 p-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)]"}>
        <div className="min-w-0">
          <p className="truncate font-medium">{user.email ?? "No e-mail"} {user.id === self && <span className="text-xs text-muted">(you)</span>}</p>
          <p className="truncate font-mono text-xs text-muted">{user.id}</p>
          <p className="mt-1 text-xs text-muted">Joined {formatDate(user.created_at)} · last sign-in {formatDate(user.last_sign_in_at)}</p>
          <div className="mt-2 flex flex-wrap gap-1">{user.super_admin && <Status tone="positive">Super administrator</Status>}</div>
          <div className="mt-2"><SuperAdminControl user={user} self={self} /></div>
        </div>
        <fieldset className="min-w-0"><legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Team roles</legend>
          <div className="flex flex-wrap gap-1.5">{teamRoles.map((role) => { const has = user.team_roles.includes(role);
            return <Form method="post" key={role}><input type="hidden" name="intent" value="team" /><input type="hidden" name="user" value={user.id} />
              <input type="hidden" name="role" value={role} /><input type="hidden" name="grant" value={String(!has)} />
              <button className={`${adminButton} min-h-7 px-2 text-xs ${has ? "border-accent/50 bg-accent/15" : ""}`} aria-pressed={has}
                aria-label={(has ? "Remove " : "Grant ") + role + " for " + (user.email ?? user.id)}>{role}</button></Form>; })}</div>
        </fieldset>
        <fieldset className="min-w-0"><legend className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">Delegated capabilities</legend>
          <div className="flex flex-wrap gap-1.5">{DELEGABLE.map((capability) => { const has = user.capabilities.includes(capability);
            return <Form method="post" key={capability}><input type="hidden" name="intent" value="capability" /><input type="hidden" name="user" value={user.id} />
              <input type="hidden" name="capability" value={capability} /><input type="hidden" name="grant" value={String(!has)} />
              <button className={`${adminButton} min-h-7 px-2 text-xs ${has ? "border-accent/50 bg-accent/15" : ""}`} aria-pressed={has}
                aria-label={(has ? "Revoke " : "Grant ") + capability + " for " + (user.email ?? user.id)}>{capability}</button></Form>; })}</div>
          <p className="mt-2 text-xs text-muted">AI, configuration, users, audit and cleanup remain exclusive to super administrators.</p>
        </fieldset>
      </li>)}
    </ul>
    {total > 50 && <nav className="mt-4 flex gap-2" aria-label="Pages">
      {offset > 0 && <a className={adminButton} href={`?q=${encodeURIComponent(params.get("q") ?? "")}&offset=${Math.max(0, offset - 50)}`}>Previous</a>}
      {offset + 50 < total && <a className={adminButton} href={`?q=${encodeURIComponent(params.get("q") ?? "")}&offset=${offset + 50}`}>Next</a>}
    </nav>}
  </section>;
}
