import { lazy, Suspense } from "react";
import { data, Link, redirect, useNavigate } from "react-router";
import { ChevronLeft } from "lucide-react";
import type { Route } from "./+types/library-entry";
import { catalogue, publicRequest, uuid } from "../../public/data.server";
import { catalogueIndex, resolveSlug } from "../../public/catalogue-index.server";
import { preloadProductionText, readAuthorizedText } from "../../public/production.server";
import { breadcrumbs, definedTerm, definitionLead, siteOrigin, summarize } from "../../public/seo.server";
import { seoMeta } from "../../public/seo";
import { Skeleton } from "../../public/skeleton";
import { LibraryLink, TextBlocks } from "../../public/ui";
import { PublicErrorPage } from "../../public/error-page";

const Player = lazy(() => import("../../public/player"));

type Connection = { id: string; kind: string; title: string };

export async function loader({ request, params }: Route.LoaderArgs) {
  const session = publicRequest(request);
  if (!session) throw new Response(null, { status: 404 });
  const { supabase, headers } = session;
  // The entry's production text is rendered: load the parser while the catalogue is read.
  preloadProductionText();
  let id: string;
  if (uuid.safeParse(params.slug).success) {
    // Identifier links (from productions and older shares) move permanently
    // to the readable URL.
    const entry = (await catalogueIndex(supabase)).byId.get(params.slug.toLowerCase());
    if (!entry || entry.kind !== "library") throw new Response(null, { status: 404, headers });
    throw redirect("/library/" + entry.slug, { status: 301, headers });
  } else {
    const entry = await resolveSlug(supabase, "library", params.slug);
    if (!entry) throw new Response(null, { status: 404, headers });
    id = entry.id;
  }
  const [[entry], relations, index] = await Promise.all([
    catalogue(supabase, ["library"], { entry: id }),
    supabase.rpc("wisnip_library_relations", { p_id: id }),
    catalogueIndex(supabase),
  ]);
  if (!entry || !("libraryProduction" in entry.metadata)) throw new Response(null, { status: 404, headers });
  const metadata = entry.metadata;
  const revision = metadata.libraryProduction?.revisionId ?? null;
  const text = revision ? await readAuthorizedText(supabase, entry.id, revision).catch(() => null) : null;
  const prose = text?.text ?? [];
  const definition = metadata.definition || definitionLead(metadata.title, prose);
  const lead = metadata.description || definition;
  const connections = ((relations.data ?? []) as Connection[]).flatMap(item => {
    const indexed = index.byId.get(item.id);
    if (!indexed) return [];
    const path = item.kind === "library" ? "/library/" + indexed.slug : item.kind === "flow" ? "/flow/" + indexed.slug
      : item.kind === "journey" ? "/journeys/" + indexed.slug : null;
    return path ? [{ ...item, slug: indexed.slug, path }] : [];
  });
  const origin = siteOrigin(request);
  const path = "/library/" + entry.slug;
  const description = summarize(lead || `${metadata.title}: an interactive ${metadata.entryType} in the Wisnip Library.`);
  headers.set("Cache-Control", "private, no-cache");
  return data({
    id: entry.id, slug: entry.slug, title: metadata.title, type: metadata.entryType, aliases: metadata.aliases,
    lead, definition, prose, revision, connections,
    seo: {
      title: metadata.title, description, url: origin + path, type: "article" as const,
      jsonLd: [
        definedTerm(origin, { name: metadata.title, description: lead ? summarize(definition || lead, 500) : undefined, path, aliases: metadata.aliases }),
        breadcrumbs(origin, [{ name: "Library", path: "/library" }, { name: metadata.title, path }]),
      ],
    },
  }, { headers });
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);

export default function LibraryEntry({ loaderData }: Route.ComponentProps) {
  const { id, title, type, aliases, lead, definition, prose, revision, connections } = loaderData;
  const navigate = useNavigate();
  const related = connections.filter(item => item.kind === "library");
  const appearances = connections.filter(item => item.kind !== "library");
  return <article className="wp-wrap wp-library-page" data-wisnip-theme-surface="">
    <header className="wp-library-page-header">
      <Link to="/library"><ChevronLeft size={16} aria-hidden="true"/> Library</Link>
      <span aria-hidden="true">/</span>
      <h1>{title}</h1>
      <span className="wp-library-type">{type}</span>
      {aliases.length > 0 && <span>Also known as {aliases.join(", ")}</span>}
    </header>
    {prose.length === 0 && (definition || lead) && <p className="wp-prose">{definition || lead}</p>}
    {revision
      ? <div className="wp-library-page-production">
        <Suspense fallback={<div className="wp-player wp-player-exploration"><Skeleton variant="exploration" label={"Loading " + title}/></div>}>
          <Player key={id + revision} entry={id} revision={revision} active mode="exploration" fitExploration inheritTheme
            onLibrary={next => navigate("/library/" + next)}/>
        </Suspense>
      </div>
      : <p role="status">The interactive entry is unavailable.</p>}
    {prose.length > 0 && <details className="wp-flow-notes wp-library-text">
      <summary>Read as text</summary>
      <div className="wp-flow-notes-body"><TextBlocks blocks={prose} level={2}/></div>
    </details>}
    {related.length > 0 && <section className="wp-library-connections" aria-labelledby="related-heading">
      <h2 id="related-heading">Related entries</h2>
      <ul>{related.map(item => <li key={item.id}><LibraryLink id={item.id} slug={item.slug}>{item.title}</LibraryLink></li>)}</ul>
    </section>}
    {appearances.length > 0 && <section className="wp-library-connections" aria-labelledby="appears-heading">
      <h2 id="appears-heading">Appears in</h2>
      <ul>{appearances.map(item => <li key={item.id}>
        <Link to={item.path}>{item.title} <small>{item.kind === "flow" ? "Flow" : "Journey"}</small></Link>
      </li>)}</ul>
    </section>}
  </article>;
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
