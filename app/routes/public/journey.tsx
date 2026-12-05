import { Skeleton } from "../../public/skeleton";
import { data, Link, useSearchParams } from "react-router";
import { lazy, Suspense, useState } from "react";
import { catalogue, interactions, publicRequest, uuid } from "../../public/data.server";
import { Cards, Composer, Empty, Social } from "../../public/ui";
import { artwork } from "../../public/links";
import type { Route } from "./+types/journey";

const Player = lazy(() => import("../../public/player"));
export async function loader({ request, params, context }: Route.LoaderArgs) {
  const session = publicRequest(request, context);
  if (!session || !uuid.safeParse(params.id).success) throw new Response("Journey unavailable", { status: 404 });
  const { supabase, viewer, headers } = session;
  const [journeys, items] = await Promise.all([
    catalogue(supabase, ["journey"], { entry: params.id }),
    catalogue(supabase, ["journey-item"], { parent: params.id, limit: 100 }),
  ]);
  const journey = journeys[0];
  if (!journey) throw new Response("Journey unavailable", { status: 404 });
  const subject = "subject" in journey.metadata ? journey.metadata.subject : null;
  const topic = "topic" in journey.metadata ? journey.metadata.topic : null;
  const relatedRequest = subject || topic
    ? catalogue(supabase, ["flow"], { subject: subject ?? undefined, topic: topic ?? undefined, limit: 4 })
    : [];
  const query = new URL(request.url).searchParams;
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
  return data({ journey, items, episode, playable, start, reactions, related }, { headers });
}

export default function Journey({ loaderData }: Route.ComponentProps) {
  const { journey, items, episode, playable, start, reactions, related } = loaderData;
  const [params] = useSearchParams();
  const [watching, setWatching] = useState<string | null>(null);
  const base = "/journeys/" + journey.id;
  const image = artwork(journey, "banner") || artwork(journey);
  const playbackKey = episode && playable?.revisionId ? episode.id + playable.revisionId : null;
  const active = !!playbackKey && (watching === playbackKey || params.has("t"));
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
          <Social id={journey.id} reactions={reactions} url={base} discussion={"/clusters?content=" + journey.id}/></div>
      </div>
    </div>
    {items.length > 1 && <section className="wp-journeys-shelf"><h2>Episodes</h2><nav aria-label="Episodes" className="wp-journey-episodes">{items.map((item, index) => <Link to={base + "?episode=" + item.id + "#watch"}
      key={item.id} onClick={() => setWatching(null)} aria-current={episode?.id === item.id ? "page" : undefined}><span>{String(index + 1).padStart(2, "0")}</span><strong>{item.metadata.title}</strong></Link>)}</nav></section>}
    <section id="watch" className="wp-journey-watch">
      {episode && <h2>{episode.metadata.title}</h2>}
      {episode && playable?.revisionId ? active ? <Suspense fallback={<Skeleton variant="video" label="Loading Journey"/>}>
        <Player key={episode.id + playable.revisionId} entry={episode.id} revision={playable.revisionId} active mode="journey" start={start}/>
      </Suspense> : <button className="wp-journey-watch-cover" onClick={watch}>{image && <img src={image} alt=""/>}<span>▶ {start > 0 ? "Resume watching" : "Play Journey"}</span></button> : <Empty>There is no playable release yet.</Empty>}
    </section>
    {episode && <section className="wp-journey-discussion"><h2>Discuss {episode.metadata.title}</h2>
      <Composer key={episode.id} content={episode.id} timestamp/>
      <Link to={"/clusters?content=" + episode.id}>View episode discussions</Link></section>}
    {related.length > 0 && <section className="wp-journeys-shelf"><h2>Related Flows</h2><Cards entries={related}/></section>}
  </article>;
}
