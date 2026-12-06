import { data, Link, useFetcher, useSearchParams } from "react-router";
import { catalogue, filters, interactions, publicSession, uuid } from "../../public/data.server";
import { Composer, Empty, Filters, Heading } from "../../public/ui";
import { usePlatform } from "./layout";
import { ClusterPost, type Discussion } from "../../public/cluster-post";
import { avatarUrl } from "../../public/avatar-media";
import type { Route } from "./+types/clusters";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const content = uuid.safeParse(url.searchParams.get("content")).data;
  const tab = ["following", "trending"].includes(url.searchParams.get("view") ?? "") ? url.searchParams.get("view")! : "for-you";
  const page = Math.min(500, Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0));
  const id = uuid.safeParse(params.id).data;
  if (params.id && !id) throw new Response(null, { status: 404 });
  if (!session) return { root: null as Discussion | null, posts: [] as Discussion[], taxonomy: [], reactions: [], following: [] as string[], references: [], content, filter, tab, page };
  const { supabase, headers, user } = session;
  const query = (post: string | null, parent: string | null) => supabase.rpc("wisnip_discussions", {
    p_filter: id ? null : tab, p_id: post, p_parent: parent, p_content: content ?? null, p_subject: filter.subject ?? null,
    p_topic: filter.topic ?? null, p_offset: post ? 0 : page * 24,
  });
  const [rootResult, feed, taxonomy] = await Promise.all([
    id ? query(id, null) : null, query(null, id ?? null),
    catalogue(supabase, ["subject", "topic"], { limit: 100 }),
  ]);
  if (rootResult?.error || feed.error) throw new Response("Discussions unavailable", { status: 503, headers });
  const resolveAvatar = (post: Discussion) => ({ ...post, avatar: avatarUrl(supabase, post.avatar) ?? null });
  const rawRoot = (rootResult?.data?.[0] ?? null) as Discussion | null;
  const root = rawRoot ? resolveAvatar(rawRoot) : null;
  if (id && !root) throw new Response(null, { status: 404 });
  const posts = ((feed.data ?? []) as Discussion[]).map(resolveAvatar);
  const displayed = root ? [root, ...posts] : posts;
  const [reactions, follows] = await Promise.all([
    user ? interactions(supabase, displayed.map(post => post.id)) : [],
    user && displayed.length ? supabase.from("wisnip_follows").select("author_id")
      .in("author_id", [...new Set(displayed.map(post => post.user_id))]) : null,
  ]);
  if (follows?.error) throw new Response("Discussions unavailable", { status: 503, headers });
  const references = Promise.all([...new Set([content, ...displayed.map(post => post.content_id)]
    .filter((entry): entry is string => !!entry))].map(entry =>
      catalogue(supabase, ["flow", "journey", "journey-item"], { entry, limit: 1 }))).then(pages => pages.flat());
  return data({ root, posts, taxonomy, reactions, following: (follows?.data ?? []).map(row => row.author_id),
    references, content, filter, tab, page }, { headers });
}

export default function Clusters({ loaderData }: Route.ComponentProps) {
  const { root, posts, taxonomy, reactions, following, references, content, filter, tab, page } = loaderData;
  const [search] = useSearchParams();
  const { user, open } = usePlatform();
  const follow = useFetcher<{ error?: string }>();
  const href = (key: string, value: string) => { const params = new URLSearchParams(search); params.set(key, value);
    if (key === "view") params.delete("page"); return "?" + params; };
  function postCard(post: Discussion) {
    const followed = following.includes(post.user_id);
    return <ClusterPost key={post.id} post={post} reactions={reactions} references={references}
      authorAction={user?.id !== post.user_id && <button type="button" disabled={follow.state !== "idle"} onClick={() => {
        if (!user) return open({ type: "auth", reason: "Sign in to follow this author." });
        follow.submit({ intent: "follow", target: post.user_id, remove: followed ? "on" : "" }, { method: "post", action: "/public-action" });
      }}>{followed ? "Following" : "Follow"}</button>}/>;
  }
  return <section className="wp-wrap wp-discussions">
    <Heading title={root ? "Discussion" : "Clusters"}/>
    {root ? <><Link to="/clusters">All discussions</Link>{postCard(root)}</> : <>
      <nav className="wp-tabs" aria-label="Discussion categories">{[["for-you", "For You"], ["following", "Following"], ["trending", "Trending"]].map(([id, title]) =>
        <Link key={id} aria-current={tab === id ? "page" : undefined} to={href("view", id)}>{title}</Link>)}</nav>
      <Filters key={filter.subject + "/" + filter.topic} taxonomy={taxonomy} {...filter} extra={<>
        <input type="hidden" name="view" value={tab}/>{content && <input type="hidden" name="content" value={content}/>}</>}/>
    </>}
    <Composer key={root?.id ?? content} parent={root?.id} content={content} taxonomy={taxonomy} timestamp={!!content}/>
    {follow.data?.error && <p role="alert">{follow.data.error}</p>}
    {posts.length ? posts.map(postCard) : <Empty>{root ? "No replies yet." : tab === "following" ? "No discussions from authors you follow yet." : "No discussions yet."}</Empty>}
    <div className="wp-actions">{page > 0 && <Link to={href("page", String(page - 1))}>Previous page</Link>}
      {posts.length === 24 && <Link to={href("page", String(page + 1))}>Next page</Link>}</div>
  </section>;
}
