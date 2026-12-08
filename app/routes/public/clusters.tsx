import { data, Link, useSearchParams } from "react-router";
import {
  catalogue,
  filters,
  interactions,
  publicSession,
  uuid,
} from "../../public/data.server";
import { Composer, Empty, Filters, Heading } from "../../public/ui";
import { ClusterPost, type Discussion } from "../../public/cluster-post";
import type { Route } from "./+types/clusters";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const content = uuid.safeParse(url.searchParams.get("content")).data;
  const page = Math.min(
    500,
    Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0),
  );
  const id = uuid.safeParse(params.id).data;
  if (params.id && !id) throw new Response(null, { status: 404 });
  if (!session)
    return {
      root: null as Discussion | null,
      posts: [] as Discussion[],
      taxonomy: [],
      reactions: [],
      references: [],
      content,
      filter,
      page,
    };
  const { supabase, headers, user } = session;
  const query = (post: string | null, parent: string | null) =>
    supabase.rpc("wisnip_discussions", {
      p_filter: null,
      p_id: post,
      p_parent: parent,
      p_content: content ?? null,
      p_subject: filter.subject ?? null,
      p_topic: filter.topic ?? null,
      p_offset: post ? 0 : page * 24,
    });
  const [rootResult, feed, taxonomy] = await Promise.all([
    id ? query(id, null) : null,
    query(null, id ?? null),
    catalogue(supabase, ["subject", "topic"], { limit: 100 }),
  ]);
  if (rootResult?.error || feed.error)
    throw new Response("Discussions unavailable", { status: 503, headers });
  const rawRoot = (rootResult?.data?.[0] ?? null) as Discussion | null;
  const root = rawRoot;
  if (id && !root) throw new Response(null, { status: 404 });
  const posts = (feed.data ?? []) as Discussion[];
  const displayed = root ? [root, ...posts] : posts;
  const reactions = user
    ? await interactions(
        supabase,
        displayed.map((post) => post.id),
      )
    : [];
  const references = Promise.all(
    [
      ...new Set(
        [content, ...displayed.map((post) => post.content_id)].filter(
          (entry): entry is string => !!entry,
        ),
      ),
    ].map((entry) =>
      catalogue(supabase, ["flow", "journey", "journey-item"], {
        entry,
        limit: 1,
      }),
    ),
  ).then((pages) => pages.flat());
  return data(
    { root, posts, taxonomy, reactions, references, content, filter, page },
    { headers },
  );
}

export default function Clusters({ loaderData }: Route.ComponentProps) {
  const {
    root,
    posts,
    taxonomy,
    reactions,
    references,
    content,
    filter,
    page,
  } = loaderData;
  const [search] = useSearchParams();
  const href = (key: string, value: string) => {
    const params = new URLSearchParams(search);
    params.delete("view");
    params.set(key, value);
    return "?" + params;
  };
  function postCard(post: Discussion) {
    return (
      <ClusterPost
        key={post.id}
        post={post}
        reactions={reactions}
        references={references}
      />
    );
  }
  return (
    <section className="wp-wrap wp-discussions">
      <Heading title={root ? "Discussion" : "Clusters"} />
      {root ? (
        <>
          <Link to="/clusters">All discussions</Link>
          {postCard(root)}
        </>
      ) : (
        <>
          <Filters
            key={filter.subject + "/" + filter.topic}
            taxonomy={taxonomy}
            {...filter}
            extra={
              <>
                {content && (
                  <input type="hidden" name="content" value={content} />
                )}
              </>
            }
          />
        </>
      )}
      <Composer
        key={root?.id ?? content}
        parent={root?.id}
        content={content}
        taxonomy={taxonomy}
        timestamp={!!content}
      />
      {posts.length ? (
        posts.map(postCard)
      ) : (
        <Empty>{root ? "No replies yet." : "No discussions yet."}</Empty>
      )}
      <div className="wp-actions">
        {page > 0 && (
          <Link to={href("page", String(page - 1))}>Previous page</Link>
        )}
        {posts.length === 24 && (
          <Link to={href("page", String(page + 1))}>Next page</Link>
        )}
      </div>
    </section>
  );
}
