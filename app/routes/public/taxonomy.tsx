import { data, Link } from "react-router";
import { ChevronLeft } from "lucide-react";
import type { Route } from "./+types/taxonomy";
import { catalogue, forClient, publicRequest } from "../../public/data.server";
import { resolveSlug } from "../../public/catalogue-index.server";
import { loadTaxonomy } from "../../public/flow.server";
import { breadcrumbs, siteOrigin, summarize } from "../../public/seo.server";
import { seoMeta } from "../../public/seo";
import { Cards, Empty, Heading, SubjectAvatar } from "../../public/ui";
import { PublicErrorPage } from "../../public/error-page";

/**
 * Subject and topic hubs: crawlable entry points that list the published
 * Flows and Journeys for one area of study and link related topics.
 */
export async function loader({ request, params }: Route.LoaderArgs) {
  const session = publicRequest(request);
  if (!session) throw new Response(null, { status: 404 });
  const { supabase, headers } = session;
  const kind = new URL(request.url).pathname.startsWith("/subjects/") ? "subject" : "topic";
  const found = await resolveSlug(supabase, kind, params.slug);
  if (!found) throw new Response(null, { status: 404, headers });
  const filter = kind === "subject" ? { subject: found.id } : { topic: found.id };
  const [[entry], flows, journeys, taxonomy] = await Promise.all([
    catalogue(supabase, [kind], { entry: found.id }),
    catalogue(supabase, ["flow"], { ...filter, limit: 100 }),
    catalogue(supabase, ["journey"], { ...filter, limit: 100 }),
    loadTaxonomy(supabase),
  ]);
  if (!entry) throw new Response(null, { status: 404, headers });
  const subjectId = "subject" in entry.metadata ? entry.metadata.subject : null;
  const parent = kind === "topic" ? taxonomy.find(item => item.id === subjectId) : undefined;
  const topics = kind === "subject" ? taxonomy.filter(item => item.kind === "topic" && "subject" in item.metadata && item.metadata.subject === entry.id) : [];
  const origin = siteOrigin(request);
  const path = (kind === "subject" ? "/subjects/" : "/topics/") + entry.slug;
  const count = flows.length + journeys.length;
  const description = summarize(entry.metadata.description ||
    `${entry.metadata.title} on Wisnip: ${flows.length} interactive Flow${flows.length === 1 ? "" : "s"}` +
    (journeys.length ? ` and ${journeys.length} Journey${journeys.length === 1 ? "" : "s"}.` : "."));
  headers.set("Cache-Control", "private, no-cache");
  return data({
    kind, entry: forClient(entry), parent: parent ? forClient(parent) : null, topics: topics.map(forClient),
    flows: flows.map(forClient), journeys: journeys.map(forClient), taxonomy: taxonomy.map(forClient),
    seo: {
      title: entry.metadata.title, description, url: origin + path,
      // A hub without published content would be a thin page.
      robots: count ? undefined : "noindex, follow",
      jsonLd: [
        {
          "@context": "https://schema.org", "@type": "CollectionPage", name: entry.metadata.title, url: origin + path, description,
          hasPart: [...flows.map(item => ({ "@type": "LearningResource", name: item.metadata.title, url: origin + "/flow/" + item.slug })),
            ...journeys.map(item => ({ "@type": "LearningResource", name: item.metadata.title, url: origin + "/journeys/" + item.slug }))],
        },
        breadcrumbs(origin, [
          ...(parent ? [{ name: parent.metadata.title, path: "/subjects/" + parent.slug }] : []),
          { name: entry.metadata.title, path },
        ]),
      ],
    },
  }, { headers });
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);

export default function TaxonomyHub({ loaderData }: Route.ComponentProps) {
  const { kind, entry, parent, topics, flows, journeys, taxonomy } = loaderData;
  return <section className="wp-wrap wp-hub">
    <nav className="wp-breadcrumbs" aria-label="Breadcrumb">
      <Link to="/flow"><ChevronLeft size={16} aria-hidden="true"/> Flow</Link>
      {parent && <><span aria-hidden="true">/</span><Link to={"/subjects/" + parent.slug}>{parent.metadata.title}</Link></>}
    </nav>
    <header className="wp-hub-header">
      <SubjectAvatar subject={entry}/>
      <Heading label={kind === "subject" ? "Subject" : "Topic"} title={entry.metadata.title}>
        {entry.metadata.description && <p>{entry.metadata.description}</p>}
      </Heading>
    </header>
    {topics.length > 0 && <nav className="wp-hub-topics" aria-label="Topics">
      <h2>Topics</h2>
      <ul>{topics.map(topic => <li key={topic.id}><Link to={"/topics/" + topic.slug}>{topic.metadata.title}</Link></li>)}</ul>
    </nav>}
    <section aria-labelledby="hub-flows">
      <h2 id="hub-flows">Flows</h2>
      {flows.length ? <Cards entries={flows} taxonomy={taxonomy}/> : <Empty>No Flows are published here yet.</Empty>}
    </section>
    {journeys.length > 0 && <section aria-labelledby="hub-journeys">
      <h2 id="hub-journeys">Journeys</h2>
      <Cards entries={journeys} posters/>
    </section>}
  </section>;
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
