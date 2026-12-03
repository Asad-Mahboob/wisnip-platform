import type { Route } from "./+types/flow-page";
import { loadFlow } from "../../public/flow.server";
export function loader({ request }: Route.LoaderArgs) { return loadFlow(request); }
