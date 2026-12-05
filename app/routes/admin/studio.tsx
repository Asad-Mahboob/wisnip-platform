import type { Route } from "./+types/studio";
import { data, useLocation } from "react-router";
import { requireProductionStaff } from "../../lib/admin.server";
import { canStaff } from "../../lib/team-permissions";
import { StudioWorkspace } from "../../studio/workspace";
export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, roles, superAdmin } = await requireProductionStaff(request, context);
  const id = new URL(request.url).searchParams.get("id");
  const opening = Promise.resolve(supabase.rpc("studio_load_working", { p_id: id || null }).abortSignal(request.signal))
    .then(({ data: archive, error }) => ({ archive, error: error?.message ?? null }))
    .catch(() => ({ archive: null, error: "Unable to load the Studio production." }));
  const canEdit = superAdmin || (canStaff(roles, "edit") &&
    (!id || (await supabase.rpc("wisnip_can_edit_draft", { p_id: id })).data === true));
  return data({ opening, canEdit, canPublish: canStaff(roles, "publish") }, { headers });
}
export default function StudioRoute({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  return <StudioWorkspace key={location.search} opening={loaderData.opening} canEdit={loaderData.canEdit} canPublish={loaderData.canPublish} />;
}
