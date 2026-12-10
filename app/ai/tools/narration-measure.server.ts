// Measured narration durations. Narration prepared in Studio is stored as an Opus resource whose
// metadata records the duration FFmpeg measured; the resource id derives from the narration's exact
// settings (text, voice, language, speed), so a clip's measurement is found without the browser.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Production } from "../../production";
import { narrationKey, narrationResourceId, narrationSettings } from "../../runtime/audio/narration/prepared";

export async function measuredNarration(db: SupabaseClient, production: Production): Promise<Map<string, number>> {
  const byResource = new Map<string, string[]>();
  const byRevision = new Map<string, string[]>();
  for (const scene of production.scenes) for (const clip of scene.audio) {
    if (clip.category !== "narration" || clip.source.type !== "narration") continue;
    const pinned = clip.source.preparedResourceRefId && production.resources.find((ref) => ref.id === (clip.source as { preparedResourceRefId?: string }).preparedResourceRefId);
    if (pinned) byRevision.set(pinned.revisionId, [...(byRevision.get(pinned.revisionId) ?? []), clip.id]);
    try {
      const id = narrationResourceId(await narrationKey(narrationSettings(clip)));
      byResource.set(id, [...(byResource.get(id) ?? []), clip.id]);
    } catch { /* languages without stored narration support have no measurement */ }
  }
  const measured = new Map<string, number>();
  const read = (document: unknown) => {
    const duration = (document as { metadata?: { duration?: unknown } } | null)?.metadata?.duration;
    return typeof duration === "number" && Number.isFinite(duration) && duration > 0 ? duration : null;
  };
  if (byRevision.size) {
    const { data } = await db.from("resource_revisions").select("id,document").in("id", [...byRevision.keys()]);
    for (const row of data ?? []) { const d = read(row.document); if (d) for (const clip of byRevision.get(row.id) ?? []) measured.set(clip, d); }
  }
  if (byResource.size) {
    const { data } = await db.from("resource_revisions").select("resource_id,document,created_at").in("resource_id", [...byResource.keys()])
      .order("created_at", { ascending: false });
    const seen = new Set<string>();
    for (const row of data ?? []) {
      if (seen.has(row.resource_id)) continue;
      seen.add(row.resource_id);
      const d = read(row.document);
      // The settings-derived resource reflects the clip's current text; it wins over a stale pinned revision.
      if (d) for (const clip of byResource.get(row.resource_id) ?? []) measured.set(clip, d);
    }
  }
  return measured;
}
