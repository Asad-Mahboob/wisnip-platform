import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { Form, data } from "react-router";
import { z } from "zod";
import { requireAdmin } from "../../lib/admin.server";
import { teamRoles } from "../../lib/team-permissions";
import { adminButton, adminInput, adminPage, PageHeading } from "../../components/admin/management-ui";
import type { Route } from "./+types/team";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const { data: members, error } = await supabase.from("wisnip_team_roles")
    .select("user_id,role").order("user_id").order("role");
  if (error) throw new Response("Unable to load the team.", { status: 503, headers });
  return data({ members: members ?? [] }, { headers });
}

export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (!validatedMutationOrigin(request))
    throw new Response("Invalid origin", { status: 403, headers });
  const form = await request.formData();
  const input = z.object({ user: z.uuid(), role: z.enum(teamRoles), intent: z.enum(["grant", "revoke"]) })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return data({ error: "Choose a user ID and team role." }, { status: 400, headers });
  const { user, role, intent } = input.data;
  const { error } = intent === "grant"
    ? await supabase.from("wisnip_team_roles").insert({ user_id: user, role })
    : await supabase.from("wisnip_team_roles").delete().eq("user_id", user).eq("role", role);
  if (error && !(intent === "grant" && error.code === "23505"))
    return data({ error: "Unable to change this team role." }, { status: 400, headers });
  return data({ error: null }, { headers });
}

export default function Team({ loaderData, actionData }: Route.ComponentProps) {
  return <section className={adminPage}>
    <PageHeading title="Team" />
    <Form method="post" className="flex flex-wrap items-end gap-3">
      <label className="grid gap-1">Account ID<input className={adminInput} name="user" required /></label>
      <label className="grid gap-1">Production role<select className={adminInput} name="role">
        {teamRoles.map(role => <option key={role}>{role}</option>)}
      </select></label>
      <button className={adminButton} name="intent" value="grant">Grant role</button>
    </Form>
    {actionData?.error && <p role="alert">{actionData.error}</p>}
    <ul className="divide-y divide-border">
      {loaderData.members.map(member => <li key={member.user_id + ":" + member.role} className="py-2">
        <Form method="post" className="flex flex-wrap items-center gap-3">
          <code>{member.user_id}</code><span>{member.role}</span>
          <input type="hidden" name="user" value={member.user_id} />
          <input type="hidden" name="role" value={member.role} />
          <button className={adminButton} name="intent" value="revoke"
            aria-label={"Revoke " + member.role + " from " + member.user_id}>Revoke</button>
        </Form>
      </li>)}
    </ul>
  </section>;
}
