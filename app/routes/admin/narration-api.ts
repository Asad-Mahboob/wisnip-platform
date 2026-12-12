import { validatedMutationOrigin } from "../../lib/request-origin.server";
import type { Route } from "./+types/narration-api";
import { requireAdmin } from "../../lib/admin.server";
import { narrationSettingsSchema } from "../../runtime/audio/narration/prepared";
import { isVoiceCompatible } from "../../runtime/audio/narration/voices";
import { readBoundedUpload } from "../../resources/media.server";
import { lookupPreparedNarration, narrationEncoder, storePreparedNarration } from "../../runtime/audio/narration/store.server";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const key = new URL(request.url).searchParams.get("key") ?? "";
  if (!/^[0-9a-f]{64}$/.test(key))
    return Response.json({ error: "Invalid narration identity." }, { status: 400, headers });
  try {
    return Response.json({ resource: await lookupPreparedNarration(supabase, key) }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500, headers });
  }
}

export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (!validatedMutationOrigin(request))
    return Response.json({ error: "Invalid origin." }, { status: 403, headers });
  try {
    if (request.method !== "POST") throw new Error("Invalid narration operation.");
    narrationEncoder();
    const size = Number(request.headers.get("x-narration-settings-size"));
    if (!Number.isSafeInteger(size) || size < 2 || size > 100_000) throw new Error("Invalid narration settings.");
    const body = await readBoundedUpload(request, 20_100_000);
    const settings = narrationSettingsSchema.parse(JSON.parse(body.subarray(0, size).toString("utf8")));
    if (!isVoiceCompatible(settings.voice, settings.language)) throw new Error("Choose a supported narration voice.");
    const { resource } = await storePreparedNarration(supabase, settings, body.subarray(size), request.signal,
      { regenerate: new URL(request.url).searchParams.has("regenerate") });
    return Response.json({ resource }, { headers });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 400, headers });
  }
}
