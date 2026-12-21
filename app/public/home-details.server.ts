import { parsePublication, type Publication } from "../catalogue/published.server";
import type { PublicDb } from "./data.server";

export async function homeDetails(db: PublicDb, ids: string[]) {
  const empty = { durations: {} as Record<string, number>, episodes: [] as Publication[] };
  if (!ids.length) return empty;
  const { data, error } = await db.rpc("wisnip_home_details", { p_ids: [...new Set(ids)] });
  // An older database can still serve discovery during a rolling upgrade.
  if (error || !data?.durations) return empty;
  return {
    durations: data.durations as Record<string, number>,
    episodes: (data.episodes as unknown[]).map(parsePublication),
  };
}
