// One-time rollout for legacy releases. Read current public metadata only.
// Bundle with the repository's esbuild as described in docs/home-publication.md.
import { createClient } from "@supabase/supabase-js";
import { artworkFields, artworkPath } from "../app/catalogue/artwork";
import { prepareArtwork } from "../app/catalogue/variants.server";

const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, WISNIP_ADMIN_ACCESS_TOKEN } = process.env;
if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) throw new Error("Missing Supabase configuration.");
const apply = process.argv.includes("--apply");
if (apply && !WISNIP_ADMIN_ACCESS_TOKEN) throw new Error("Supply a short-lived administrator session.");
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: apply ? { headers: { Authorization: "Bearer " + WISNIP_ADMIN_ACCESS_TOKEN } } : undefined,
});
if (apply) {
  const { data } = await db.rpc("wisnip_current_admin_role").throwOnError();
  if (data !== "super_admin") throw new Error("A super administrator is required.");
}
const sources = new Set<string>();
for (let offset = 0; ; offset += 100) {
  const { data } = await db
    .rpc("public_catalogue", {
      p_kinds: ["journey", "journey-item", "flow", "edition"],
      p_offset: offset,
      p_limit: 100,
      p_entry: null,
      p_parent: null,
      p_query: "",
      p_subject: null,
      p_topic: null,
      p_presentation: null,
      p_latest: false,
    })
    .throwOnError();
  for (const row of data) {
    for (const field of artworkFields) {
      const value = row.metadata[field];
      if (value?.startsWith("storage:") && artworkPath.test(value.slice(8))) sources.add(value);
    }
  }
  if (data.length < 100) break;
}
console.log(
  new URL(SUPABASE_URL).origin,
  sources.size,
  "unique published originals",
  apply ? "preparing" : "dry run",
);
if (apply) {
  for (const artwork of sources) await prepareArtwork(db, { artwork });
  console.log("Artwork preparation complete.");
}
