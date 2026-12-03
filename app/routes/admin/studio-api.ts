import type { Route } from "./+types/studio-api";
import { requireAdmin } from "../../lib/admin.server";
import { validateProduction } from "../../production/validation";
export async function loader({ request }: Route.LoaderArgs) {
  const { headers, supabase } = await requireAdmin(request);
  const url = new URL(request.url);
  const { data: archive, error } = await supabase.rpc("studio_load", {
    p_id: url.searchParams.get("id") || null,
  });
  return Response.json(error ? { error: error.message } : { archive }, {
    headers,
    status: error ? 500 : 200,
  });
}
export async function action({ request }: Route.ActionArgs) {
  const { headers, supabase } = await requireAdmin(request);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({ error: "Invalid origin" }, { headers, status: 403 });
  try {
    const body = await request.json();
    const result = validateProduction(body.production);
    if (
      !result.success ||
      !Number.isSafeInteger(body.expected) ||
      body.expected < 0 ||
      (body.label !== null && typeof body.label !== "string")
    )
      return Response.json(
        { error: "Invalid save request" },
        { headers, status: 400 },
      );
    const { data: version, error } = await supabase.rpc("studio_save", {
      p_document: result.production,
      p_expected: body.expected,
      p_label: body.label,
    });
    return Response.json(error ? { error: error.message } : { version }, {
      headers,
      status: error ? 409 : 200,
    });
  } catch {
    return Response.json(
      { error: "Invalid request" },
      { headers, status: 400 },
    );
  }
}
