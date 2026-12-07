import type { Route } from "./+types/studio";
import { data, useLocation } from "react-router";
import { requireProductionStaff } from "../../lib/admin.server";
import { canStaff } from "../../lib/team-permissions";
import { StudioWorkspace } from "../../studio/workspace";
import { hasLibraryPreview, previewEditionStyle } from "../../public/library-theme.server";
import type { ProductionPresentation } from "../../public/theme";
export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, roles, superAdmin } = await requireProductionStaff(request, context);
  const params = new URL(request.url).searchParams;
  const id = params.get("id");
  const opening = Promise.resolve(supabase.rpc("studio_load_working", { p_id: id || null }).abortSignal(request.signal))
    .then(({ data: archive, error }) => ({ archive, error: error?.message ?? null }))
    .catch(() => ({ archive: null, error: "Unable to load the Studio production." }));
  const canEdit = superAdmin || (canStaff(roles, "edit") &&
    (!id || (await supabase.rpc("wisnip_can_edit_draft", { p_id: id })).data === true));
  const requested = params.get("presentation");
  const [editionTheme, presentation] = await Promise.all([
    previewEditionStyle(supabase).catch(() => ({})),
    (async (): Promise<ProductionPresentation | undefined> => {
      if (requested === "exploration") return requested;
      if (superAdmin && await hasLibraryPreview(supabase, id ?? (await opening).archive?.production?.id, requested === "library"))
        return "library";
    })(),
  ]);
  return data({ opening, canEdit, canPublish: canStaff(roles, "publish"), editionTheme, presentation }, { headers });
}
export default function StudioRoute({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  return <StudioWorkspace key={location.search} opening={loaderData.opening} canEdit={loaderData.canEdit}
    canPublish={loaderData.canPublish} editionTheme={loaderData.editionTheme} presentation={loaderData.presentation} />;
}
