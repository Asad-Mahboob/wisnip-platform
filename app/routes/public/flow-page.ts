import { z } from "zod";
import type { Route } from "./+types/flow-page";
import { loadFlow } from "../../public/flow.server";
import { discoveryHints } from "../../public/flow-discovery";
import { readBoundedUpload } from "../../resources/media.server";
import { validatedMutationOrigin } from "../../lib/request-origin.server";

const localDiscovery = z.object({ owner: z.uuid().nullable(), hints: discoveryHints });

export async function loader({ request }: Route.LoaderArgs) {
  const page = await loadFlow(request);
  return Response.json(page.data, page.init ?? undefined);
}

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!validatedMutationOrigin(request)) return new Response(null, { status: 403 });
  let local: z.infer<typeof localDiscovery>;
  try {
    local = localDiscovery.parse(JSON.parse(new TextDecoder().decode(await readBoundedUpload(request, 1_260_000))));
  } catch {
    return new Response(null, { status: 400 });
  }
  const page = await loadFlow(request, false, undefined, local);
  return Response.json(page.data, page.init ?? undefined);
}
