import { data, Link, useSearchParams } from "react-router";
import { ChevronLeft } from "lucide-react";
import {
  catalogue,
  catalogueByIds,
  filters,
  forClient,
  interactions,
  taxonomyLabel,
  publicSession,
  uuid,
} from "../../public/data.server";
import { breadcrumbs, siteOrigin, summarize } from "../../public/seo.server";
import { seoMeta, type Seo } from "../../public/seo";
import { Composer, Empty, Filters, Heading } from "../../public/ui";
import { ClusterPost, type Discussion } from "../../public/cluster-post";
import type { Route } from "./+types/clusters";
import { requireClusters } from "../../public/features";
import { PublicErrorPage } from "../../public/error-page";
import { indexableDiscussion } from "../../public/cluster-seo.server";

export async function loader({ request, params, context }: Route.LoaderArgs) {
  requireClusters();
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
  // One batched read for every referenced Flow or Journey on the page.
  const references = catalogueByIds(
    supabase,
    [
      ...new Set(
        [content, ...displayed.map((post) => post.content_id)].filter(
          (entry): entry is string => !!entry,
        ),
      ),
    ],
    ["flow", "journey", "journey-item"],
  ).then((entries) => entries.map(forClient));
  const origin = siteOrigin(request);
  let seo: Seo;
  if (root) {
    // Discussions with little substance are reachable but kept out of the
    // index so thin or low-value threads do not dilute search results.
    const substantial = indexableDiscussion(root);
    const path = "/clusters/" + root.id;
    const description = summarize(root.body);
    seo = {
      title: summarize(root.body, 70), description, url: origin + path, type: "article",
      robots: substantial ? undefined : "noindex, follow",
      jsonLd: substantial ? [
        {
          "@context": "https://schema.org", "@type": "DiscussionForumPosting", headline: summarize(root.body, 110),
          text: root.body, url: origin + path, datePublished: root.created_at,
          author: { "@type": "Person", name: root.author },
          interactionStatistic: { "@type": "InteractionCounter", interactionType: "https://schema.org/LikeAction", userInteractionCount: root.likes },
          comment: posts.slice(0, 10).map((reply) => ({ "@type": "Comment", text: reply.body, datePublished: reply.created_at,
            author: { "@type": "Person", name: reply.author } })),
        },
        breadcrumbs(origin, [{ name: "Clusters", path: "/clusters" }, { name: summarize(root.body, 60), path }]),
      ] : undefined,
    };
  } else {
    seo = {
      title: "Clusters", url: origin + "/clusters",
      description: "Questions and discussions about Wisnip Flows and Journeys, organised by subject and topic.",
      robots: content || filter.subject || filter.topic || filter.query || page > 0 ? "noindex, follow" : undefined,
    };
  }
  return data(
    { root, posts, taxonomy: taxonomy.map(taxonomyLabel), reactions, references, content, filter, page, seo },
    { headers },
  );
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data && "seo" in data ? data.seo : null);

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
      {root ? (
        <>
          <nav className="wp-breadcrumbs" aria-label="Breadcrumb">
            <Link to="/clusters"><ChevronLeft size={16} aria-hidden="true" /> All discussions</Link>
          </nav>
          <h1 className="sr-only">Discussion</h1>
          {postCard(root)}
          <h2 className="wp-replies-heading">{posts.length ? posts.length + (posts.length === 1 ? " reply" : " replies") : "Replies"}</h2>
        </>
      ) : (
        <>
          <Heading title="Clusters">
            <p className="wp-heading-lead">Ask questions and talk through ideas from Flows and Journeys with other learners.</p>
          </Heading>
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

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
