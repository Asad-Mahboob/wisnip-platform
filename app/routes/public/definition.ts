import { createHash } from "node:crypto";
import { catalogue, publicRequest, uuid } from "../../public/data.server";
import type { Route } from "./+types/definition";

export async function loader({ params, request }: Route.LoaderArgs) {
  const session = publicRequest(request);
  if (!session || !uuid.safeParse(params.id).success) throw new Response(null, { status: 404 });
  const [entry] = await catalogue(session.supabase, ["library"], { entry: params.id });
  if (!entry) throw new Response(null, { status: 404 });
  const body = JSON.stringify(entry);
  const tag = '"' + createHash("sha256").update(body).digest("base64url") + '"';
  const headers = session.headers;
  headers.set("ETag", tag);
  headers.set("Cache-Control", "private, no-cache");
  if (request.headers.get("If-None-Match")?.split(",").some(value => value.trim().replace(/^W\//, "") === tag))
    return new Response(null, { status: 304, headers });
  headers.set("Content-Type", "application/json");
  return new Response(body, { headers });
}
