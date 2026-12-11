import type { PublicDb } from "./data.server";

export function indexableDiscussion(post: { parent_id: string | null; body: string }) {
  if (post.parent_id !== null) return false;
  const text = post.body.replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  const words = text.match(/\p{L}+/gu) ?? [];
  return text.length >= 140 && new Set(words.map(word => word.toLowerCase())).size >= 12;
}

export async function clusterSitemapPaths(db: PublicDb, limit: number) {
  const paths: string[] = [];
  let after: string | undefined;
  while (paths.length < limit) {
    let query = db.from("wisnip_posts").select("id,parent_id,body")
      .is("parent_id", null).is("hidden_at", null).order("id").limit(500);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    for (const post of data) {
      if (indexableDiscussion(post)) paths.push("/clusters/" + post.id);
      if (paths.length === limit) return paths;
    }
    if (data.length < 500) break;
    after = data.at(-1)!.id;
  }
  return paths;
}
