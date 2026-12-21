// Optional offline refresh. Only immutable revision lengths are shipped.
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import { writeFileSync } from "node:fs";

const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_PUBLISHABLE_KEY);
const durations = {};
for (let offset = 0; ;) {
  const rows = (
    await db
      .rpc("public_catalogue", {
        p_kinds: ["journey-item", "flow"],
        p_offset: offset,
        p_limit: 50,
        p_entry: null,
        p_parent: null,
        p_query: "",
        p_topic: null,
        p_subject: null,
        p_presentation: null,
        p_latest: false,
      })
      .throwOnError()
  ).data;
  if (!rows?.length) break;
  offset += rows.length;
  for (const { id, metadata } of rows) {
    const revision = (metadata.summary ?? metadata.production)?.revisionId;
    if (!revision || durations[revision]) continue;
    const { data } = await db
      .rpc("public_production", {
        p_entry: id,
        p_revision: revision,
      })
      .throwOnError();
    if (data)
      durations[revision] =
        data.scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0) / data.settings.fps;
  }
}
writeFileSync(
  "app/public/home-durations.json",
  JSON.stringify(durations, Object.keys(durations).sort(), 2) + "\n",
);
