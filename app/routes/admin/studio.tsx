import type { Route } from "./+types/studio";
import { data, useLocation } from "react-router";
import { requireAdmin } from "../../lib/admin.server";
import { StudioWorkspace } from "../../studio/workspace";
export async function loader({ request }: Route.LoaderArgs) {
  const { headers } = await requireAdmin(request);
  return data({}, { headers });
}
export default function StudioRoute() {
  const location = useLocation();
  return <StudioWorkspace key={location.search} />;
}
