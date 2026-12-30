import { validatedMutationOrigin } from "../../lib/request-origin.server";
import type { Route } from "./+types/narration-generate";
import { requireAdmin } from "../../lib/admin.server";
import { narrationSettingsSchema } from "../../runtime/audio/narration/prepared";
import { synthesizeNarration, narrationSynthesisAvailable } from "../../runtime/audio/narration/kokoro.server";
import { storePreparedNarration } from "../../runtime/audio/narration/store.server";

/**
 * Server-side narration generation endpoint.
 * 
 * This allows the admin panel to generate narration audio on the server
 * instead of requiring the browser-based Kokoro worker. This is essential
 * for mobile content creation and remote admin access.
 */
export async function action({ request, context }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  
  if (!validatedMutationOrigin(request)) {
    return Response.json(
      { error: "Invalid origin." },
      { status: 403, headers }
    );
  }

  if (!narrationSynthesisAvailable()) {
    return Response.json(
      { error: "Server-side narration synthesis is disabled." },
      { status: 503, headers }
    );
  }

  try {
    if (request.method !== "POST") {
      throw new Error("Invalid narration generation request.");
    }

    // Parse narration settings from request body
    const body = await request.json();
    const settings = narrationSettingsSchema.parse(body);

    // Generate narration on the server
    const { wav, seconds, sampleRate, synthesisMs } = await synthesizeNarration(
      settings,
      request.signal
    );

    // Store the narration (encodes to Opus and saves as resource)
    const { resource, key, duration, reused } = await storePreparedNarration(
      supabase,
      settings,
      wav,
      request.signal,
      { regenerate: false }
    );

    return Response.json(
      {
        resource,
        key,
        duration,
        reused,
        synthesisMs,
        sampleRate,
      },
      { headers }
    );
  } catch (error) {
    console.error("Narration generation failed:", error);
    return Response.json(
      {
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 400, headers }
    );
  }
}