import { clustersEnabled } from "../../public/features";
import { Skeleton } from "../../public/skeleton";
import { data, Link, useSearchParams } from "react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { FlowHost } from "../../public/flow-host";
import { catalogue, forClient, interactions, publicRequest, uuid } from "../../public/data.server";
import { catalogueIndex, resolveSlug } from "../../public/catalogue-index.server";
import { preloadProductionText, readAuthorizedText } from "../../public/production.server";
import { breadcrumbs, learningResource, siteOrigin, summarize } from "../../public/seo.server";
import { seoMeta } from "../../public/seo";
import { Cards, Composer, Empty, Social, TextBlocks } from "../../public/ui";
import { artwork } from "../../public/links";
import type { Route } from "./+types/journey";
import { PublicErrorPage } from "../../public/error-page";

const loadPlayer = () => import("../../public/player");
const Player = lazy(loadPlayer);
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const session = publicRequest(request, context);
  if (!session) throw new Response("Journey unavailable", { status: 404 });
  const { supabase, viewer, headers } = session;
  // The featured episode's text is rendered: load the parser while the catalogue is read.
  preloadProductionText();
  // Readable slug URLs are canonical; identifier URLs keep working.
  const legacyId = uuid.safeParse(params.id).success;
  const id = legacyId ? params.id
    : (await resolveSlug(supabase, "journey", params.id))?.id;
  if (!id) throw new Response("Journey unavailable", { status: 404 });
  const [journeys, items] = await Promise.all([
    catalogue(supabase, ["journey"], { entry: id }),
    catalogue(supabase, ["journey-item"], { parent: id, limit: 100 }),
  ]);
  const journey = journeys[0];
  if (!journey) throw new Response("Journey unavailable", { status: 404 });
  const subject = "subject" in journey.metadata ? journey.metadata.subject : null;
  const topic = "topic" in journey.metadata ? journey.metadata.topic : null;
  const relatedRequest = subject || topic
    ? catalogue(supabase, ["flow"], { subject: subject ?? undefined, topic: topic ?? undefined, limit: 4 })
    : [];
  const query = new URL(request.url).searchParams;
  // Crawlers and shared links see the requested (or first) episode, not a
  // visitor's personal resume point, so the canonical content is stable.
  const featured = items.find(item => item.id === query.get("episode")) ?? items[0];
  const featuredRevision = featured && "production" in featured.metadata ? featured.metadata.production?.revisionId : null;
  // Independent of the visitor's history and reactions, so read alongside them.
  const textRequest = featured && featuredRevision
    ? readAuthorizedText(supabase, featured.id, featuredRevision).catch(() => null) : null;
  const [history, reactions, related] = await Promise.all([
    viewer.then(user => user && items.length ? supabase.from("wisnip_history").select("entry_id,revision_id,seconds")
      .in("entry_id", items.map(item => item.id)).order("updated_at", { ascending: false }).limit(100) : null),
    viewer.then(user => user ? interactions(supabase, [journey.id]) : []),
    relatedRequest,
  ]);
  const episode = items.find(item => item.id === query.get("episode")) ?? items.find(item => item.id === history?.data?.[0]?.entry_id) ?? items[0];
  const playable = episode?.metadata && "production" in episode.metadata ? episode.metadata.production : null;
  const saved = history?.data?.find(row => row.entry_id === episode?.id && row.revision_id === playable?.revisionId);
  const seconds = Number(query.get("t"));
  const start = seconds > 0 && seconds <= 86400 ? seconds : Number(saved?.seconds ?? 0);
  const episodePage = featured && featured !== items[0] ? featured : undefined;
  const text = await textRequest;
  const origin = siteOrigin(request);
  const base = "/journeys/" + journey.slug;
  const path = episodePage ? base + "?episode=" + episodePage.id : base;
  const description = summarize((episodePage ? episodePage.metadata.description : journey.metadata.description || featured?.metadata.description) ||
    text?.transcript.join(" ") || text?.text.join(" ") ||
    (episodePage ? `${episodePage.metadata.title}, an episode of ${journey.metadata.title}.` : `${journey.metadata.title}, a Wisnip Journey.`));
  const image = (episodePage && artwork(episodePage)) || artwork(journey, "banner") || artwork(journey);
  // Slug resolution already populated this index. Legacy IDs keep their existing request path.
  const index = !legacyId && (subject || topic) ? await catalogueIndex(supabase) : null;
  const about = [subject, topic].flatMap(id => {
    const heading = id ? index?.byId.get(id)?.title : undefined;
    return heading ? [heading] : [];
  });
  const seo = {
    title: episodePage ? episodePage.metadata.title + " · " + journey.metadata.title : journey.metadata.title,
    description, url: origin + path, type: "article" as const, image: image ? new URL(image, origin).href : undefined,
    jsonLd: [
      learningResource(origin, {
        name: episodePage?.metadata.title ?? journey.metadata.title, description, path,
        type: !episodePage && items.length > 1 ? "Series" : "Video lesson",
        about, interactivity: "expositive", seconds: episodePage || items.length === 1 ? text?.durationSeconds : undefined,
        image: image ? new URL(image, origin).href : undefined,
        parts: !episodePage && items.length > 1 ? items.slice(1).map(item => ({ name: item.metadata.title, path: base + "?episode=" + item.id })) : undefined,
      }),
      breadcrumbs(origin, [{ name: "Journeys", path: "/journeys" }, { name: journey.metadata.title, path: base }]),
    ],
  };
  return data({ journey: forClient(journey), items: items.map(forClient), episode, playable, start, reactions, related: related.map(forClient),
    seo, transcript: { episode: featured?.metadata.title ?? null, lines: text?.transcript ?? [], notes: text?.text.slice(0, 60) ?? [] } }, { headers });
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);

export default function Journey({ loaderData }: Route.ComponentProps) {
  const { journey, items, episode, playable, start, reactions, related, transcript } = loaderData;
  const [params] = useSearchParams();
  const [watching, setWatching] = useState<string | null>(null);
  const base = "/journeys/" + journey.slug;
  const image = artwork(journey, "banner") || artwork(journey);
  const playbackKey = episode && playable?.revisionId ? episode.id + playable.revisionId : null;
  const active = !!playbackKey && (watching === playbackKey || params.has("t"));
  const [host] = useState(() => new FlowHost());
  useEffect(() => {
    if (!playbackKey) return;
    void loadPlayer().catch(() => {});
    host.warm();
  }, [host, playbackKey]);
  useEffect(() => () => host.dispose(), [host]);
  function watch() {
    if (!playbackKey) return;
    setWatching(playbackKey);
    requestAnimationFrame(() => document.getElementById("watch")?.scrollIntoView({ block: "start" }));
  }
  return <article className="wp-wrap wp-journey-detail">
    <Link className="wp-journey-back" to="/journeys">← Journeys</Link>
    <div className="wp-hero wp-cinematic wp-journey-hero">
      {image && <img className="wp-cover" src={image} alt="" fetchPriority="high"/>}
      <div className="wp-hero-copy"><span className="wp-kicker">Wisnip Journeys</span><h1>{journey.metadata.title}</h1>
        <p>{journey.metadata.description}</p>
        <div className="wp-journey-cta">{playbackKey && <button className="wp-primary" onClick={watch}>{start > 0 ? "Resume watching" : "Watch now"}</button>}
          <Social id={journey.id} reactions={reactions} url={base} discussion={clustersEnabled ? "/clusters?content=" + journey.id : undefined}/></div>
      </div>
    </div>
    {items.length > 1 && <section className="wp-journeys-shelf"><h2>Episodes</h2><nav aria-label="Episodes" className="wp-journey-episodes">{items.map((item, index) => <Link to={base + "?episode=" + item.id + "#watch"}
      key={item.id} onClick={() => setWatching(null)} aria-current={episode?.id === item.id ? "page" : undefined}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item.metadata.title}</strong></Link>)}</nav></section>}
    <section id="watch" className="wp-journey-watch">
      {episode && <h2>{episode.metadata.title}</h2>}
      {episode && playable?.revisionId ? active ? <Suspense fallback={<Skeleton variant="video" label="Loading Journey"/>}>
        <Player host={host} key={episode.id + playable.revisionId} entry={episode.id} revision={playable.revisionId} active mode="journey" start={start}/>
      </Suspense> : <button className="wp-journey-watch-cover" onClick={watch}>{image && <img src={image} alt=""/>}<span>▶ {start > 0 ? "Resume watching" : "Play Journey"}</span></button> : <Empty>There is no playable release yet.</Empty>}
    </section>
    {transcript.lines.length > 0 && <details className="wp-flow-notes wp-journey-transcript">
      <summary>Transcript{transcript.episode && items.length > 1 ? " · " + transcript.episode : ""}</summary>
      <div className="wp-flow-notes-body">{transcript.lines.map((line, index) => <p key={index}>{line}</p>)}</div>
    </details>}
    {transcript.notes.length > 0 && <details className="wp-flow-notes wp-journey-transcript">
      <summary>Read as text{transcript.episode && items.length > 1 ? " · " + transcript.episode : ""}</summary>
      <div className="wp-flow-notes-body"><TextBlocks blocks={transcript.notes} level={2}/></div>
    </details>}
    {clustersEnabled && episode && <section className="wp-journey-discussion"><h2>Discuss {episode.metadata.title}</h2>
      <Composer key={episode.id} content={episode.id} timestamp/>
      <Link to={"/clusters?content=" + episode.id}>View episode discussions</Link></section>}
    {related.length > 0 && <section className="wp-journeys-shelf"><h2>Related Flows</h2><Cards entries={related}/></section>}
  </article>;
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
