import { data } from "react-router";
import { catalogue, publicSession, uuid } from "../../public/data.server";
import type { Route } from "./+types/definition";

export async function loader({ params, request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(params.id).success) throw new Response(null, { status: 404 });
  const [entry] = await catalogue(session.supabase, ["library"], { entry: params.id });
  if (!entry) throw new Response(null, { status: 404 });
  return data(entry, { headers: session.headers });
}
