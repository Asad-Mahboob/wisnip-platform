import { usePlatform } from "./layout";
import { activateJourneyAudio } from "../../public/playback-context";
import { clustersEnabled } from "../../public/features";
import { Play } from "lucide-react";
import { playbackPositionKey, readSessionValue } from "../../public/playback-session";
import { sceneAtTime } from "../../public/journey-start";
import { data, Link, useSearchParams } from "react-router";
import { lazy, Suspense, useEffect, useState } from "react";
import { FlowHost } from "../../public/flow-host";
import { catalogue, forClient, interactions, publicRequest, uuid } from "../../public/data.server";
import { catalogueIndex, resolveSlug } from "../../public/catalogue-index.server";
import { preloadProductionText, readAuthorizedText } from "../../public/production.server";
import { breadcrumbs, learningResource, siteOrigin, summarize } from "../../public/seo.server";
import { seoMeta } from "../../public/seo";
import { Cards, Composer, Empty, Social, TextBlocks } from "../../public/ui";
import { artwork, landscape, productionUrl } from "../../public/links";
import type { Route } from "./+types/journey";
import { PublicErrorPage } from "../../public/error-page";

const loadPlayer = () => import("../../public/player");
const LazyPlayer = lazy(loadPlayer);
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
    viewer.then(user => user && items.length ? supabase.from("wisnip_history").select("entry_id,revision_id,seconds,completed")
      .in("entry_id", items.map(item => item.id)).order("updated_at", { ascending: false }).limit(100) : null),
    viewer.then(user => user ? interactions(supabase, [journey.id]) : []),
    relatedRequest,
  ]);
  const episode = items.find(item => item.id === query.get("episode")) ?? items.find(item => item.id === history?.data?.[0]?.entry_id) ?? items[0];
  const playable = episode?.metadata && "production" in episode.metadata ? episode.metadata.production : null;
  const saved = history?.data?.find(row => row.entry_id === episode?.id && row.revision_id === playable?.revisionId);
  const seconds = Number(query.get("t"));
  const linked = seconds > 0 && seconds <= 86400;
  const completed = !linked && !!saved?.completed;
  const start = linked ? seconds : completed ? 0 : Number(saved?.seconds ?? 0);
  const episodePage = featured && featured !== items[0] ? featured : undefined;
  const selected = episode && playable?.revisionId && episode.id !== featured?.id
    ? readAuthorizedText(supabase, episode.id, playable.revisionId).catch(() => null) : textRequest;
  const [text, current] = await Promise.all([textRequest, selected]);
  const origin = siteOrigin(request);
  const base = "/journeys/" + journey.slug;
  const path = episodePage ? base + "?episode=" + episodePage.id : base;
  const description = summarize((episodePage ? episodePage.metadata.description : journey.metadata.description || featured?.metadata.description) ||
    text?.transcript.join(" ") || text?.text.join(" ") ||
    (episodePage ? `${episodePage.metadata.title}, an episode of ${journey.metadata.title}.` : `${journey.metadata.title}, a Wisnip Journey.`));
  const image = landscape(episodePage, journey) || artwork(journey);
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
  return data({ journey: forClient(journey), items: items.map(forClient), episode, playable, start, completed, duration: current?.durationSeconds, format: current?.format, reactions, related: related.map(forClient),
    seo, transcript: { episode: episode?.metadata.title ?? null, lines: current?.transcript ?? [], notes: current?.text.slice(0, 60) ?? [] } }, { headers });
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);

export default function Journey({ loaderData }: Route.ComponentProps) {
  const { journey, items, episode, playable, start, completed, duration, format, reactions, related, transcript } = loaderData;
  const [params] = useSearchParams();
  const { flowHistory, user } = usePlatform();
  const [watching, setWatching] = useState<string | null>(null);
  // Resolve on demand without an additional Suspense delay on a warm click.
  const [loaded, setLoaded] = useState<Awaited<ReturnType<typeof loadPlayer>>>();
  const [failed, setFailed] = useState(false);
  const Player = loaded?.default ?? LazyPlayer;
  const [prepared, setPrepared] = useState(false);
  const [local, setLocal] = useState<{ key: string; seconds: number }>();
  const base = "/journeys/" + journey.slug;
  const image = landscape(episode, journey);
  const [failedImage, setFailedImage] = useState<string>();
  const direct = params.get("watch") === "1";
  const playbackKey = episode && playable?.revisionId ? episode.id + playable.revisionId : null;
  const active = !!playbackKey && (direct || watching === playbackKey || (Number(params.get("t")) > 0 && start > 0));
  const saved = start || (local?.key === playbackKey ? local.seconds : 0);
  const ended = completed || (!!duration && saved >= duration);
  const time = ended ? 0 : saved;
  const initialScene = sceneAtTime(format, time);
  const [host] = useState(() => new FlowHost());
  useEffect(() => {
    if (!playbackKey || !episode || !playable?.revisionId || active || start || completed) return;
    const revision = playable.revisionId;
    const seconds = Number(readSessionValue(playbackPositionKey(user ? user.id + "-" : "", episode.id, revision)));
    if (seconds > 0 && Number.isFinite(seconds)) setLocal({ key: playbackKey, seconds });
    if (user) return;
    let cancelled = false;
    void flowHistory.journeyPosition(episode.id, revision).then(row => {
      if (row && !cancelled) setLocal({ key: playbackKey, seconds: row.completed ? duration ?? 0 : row.seconds });
    });
    return () => { cancelled = true; };
  }, [playbackKey, episode, playable, active, start, completed, user, flowHistory, duration]);

  function watch() {
    if (!episode || !playable?.revisionId || !playbackKey) return;
    // Start all three downloads on intent. A passive reader needs none of
    // the player, the sandbox realm or the production manifest.
    host.prepare(productionUrl(episode.id, playable.revisionId) + "?manifest=" + initialScene, "high");
    host.warm();
    void loadPlayer().then(setLoaded).catch(() => setFailed(true));
    activateJourneyAudio();
    setWatching(playbackKey);
  }
  useEffect(() => () => host.dispose(), [host]);
  const description = episode?.metadata.description || journey.metadata.description;
  const title = items.length > 1 && episode ? episode.metadata.title : journey.metadata.title;
  return <article className="wp-wrap wp-journey-detail">
    <Link className="wp-journey-back" to="/journeys">← Journeys</Link>
    <section id="watch" className="wp-film" aria-label={title}
      style={{ maxWidth: format ? "calc((100svh - 10rem) * " + format.width / format.height + ")" : undefined, aspectRatio: format ? format.width + " / " + format.height : "16 / 9" }}>
      {active && (loaded || failed || !watching) && episode && playable?.revisionId && <Suspense fallback={null}>
        <Player host={host} key={playbackKey + ":" + time} entry={episode.id} revision={playable.revisionId}
          active mode="journey" start={time} initialScene={initialScene} audioOnly={format?.audioOnly} playOnMount={direct || watching === playbackKey}
          onPreparedChange={setPrepared}/>
      </Suspense>}
      {(!active || !prepared) && <div className="wp-film-poster">
        {image && failedImage !== image && <img key={image} src={image} alt="" fetchPriority="high"
          onError={() => setFailedImage(image)}
          ref={node => { if (node?.complete && !node.naturalWidth) setFailedImage(image); }}/>}
        <div className="wp-film-caption">
          <div>{items.length > 1 ? journey.metadata.title : "Journey"}{duration ? "   ·   " + Math.floor(duration / 60) + ":" + String(Math.floor(duration % 60)).padStart(2, "0") : ""}</div>
          <h1>{title}</h1>
          <div className="wp-journey-cta">{!playbackKey ? <Empty>There is no playable release yet.</Empty> :
            active ? <span role="status">Preparing playback…</span> :
            <button className="wp-primary" onClick={watch}>
              <Play size={17} fill="currentColor"/>{ended ? "Watch again" : time > 0 ? "Resume" : "Watch now"}
            </button>}</div>
        </div>
      </div>}
    </section>
    <div className="wp-film-info">
      <div>{active && prepared && <h1 className="sr-only">{title}</h1>}{description && <p>{description}</p>}</div>
      <Social id={journey.id} reactions={reactions} url={base} discussion={clustersEnabled ? "/clusters?content=" + journey.id : undefined}/>
    </div>
    {items.length > 1 && <section className="wp-journeys-shelf"><h2>Episodes</h2><nav aria-label="Episodes" className="wp-journey-episodes">{items.map((item, index) => <Link to={base + "?episode=" + item.id + "#watch"}
      key={item.id} onClick={() => setWatching(null)} aria-current={episode?.id === item.id ? "page" : undefined}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item.metadata.title}</strong></Link>)}</nav></section>}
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
