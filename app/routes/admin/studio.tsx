import type { Route } from "./+types/studio";
import { data, useLocation } from "react-router";
import { requireAdmin } from "../../lib/admin.server";
import { StudioWorkspace } from "../../studio/workspace";
export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const id = new URL(request.url).searchParams.get("id");
  const opening = Promise.resolve(supabase.rpc("studio_load_working", { p_id: id || null }).abortSignal(request.signal))
    .then(({ data: archive, error }) => ({ archive, error: error?.message ?? null }))
    .catch(() => ({ archive: null, error: "Unable to load the Studio production." }));
  return data({ opening }, { headers });
}
export default function StudioRoute({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  return <StudioWorkspace key={location.search} opening={loaderData.opening} />;
}
