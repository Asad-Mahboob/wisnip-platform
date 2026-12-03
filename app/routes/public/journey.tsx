import { Skeleton } from "../../public/skeleton";
import { data, Link } from "react-router";
import { lazy, Suspense } from "react";
import { catalogue, interactions, publicSession, uuid } from "../../public/data.server";
import { Cards, Composer, Empty, Social } from "../../public/ui";
import { artwork } from "../../public/links";
import type { Route } from "./+types/journey";

const Player = lazy(() => import("../../public/player"));
export async function loader({ request, params }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session || !uuid.safeParse(params.id).success) throw new Response("Journey unavailable", { status: 404 });
  const { supabase, user, headers } = session;
  const [journeys, items] = await Promise.all([
    catalogue(supabase, ["journey"], { entry: params.id }),
    catalogue(supabase, ["journey-item"], { parent: params.id, limit: 100 }),
  ]);
  const journey = journeys[0];
  if (!journey) throw new Response("Journey unavailable", { status: 404 });
  const query = new URL(request.url).searchParams;
  const history = user && items.length ? await supabase.from("wisnip_history").select("entry_id,revision_id,seconds")
    .in("entry_id", items.map(item => item.id)).order("updated_at", { ascending: false }).limit(100) : null;
  const episode = items.find(item => item.id === query.get("episode")) ?? items.find(item => item.id === history?.data?.[0]?.entry_id) ?? items[0];
  const playable = episode?.metadata && "production" in episode.metadata ? episode.metadata.production : null;
  const saved = history?.data?.find(row => row.entry_id === episode?.id && row.revision_id === playable?.revisionId);
  const seconds = Number(query.get("t"));
  const start = seconds > 0 && seconds <= 86400 ? seconds : Number(saved?.seconds ?? 0);
  const subject = "subject" in journey.metadata ? journey.metadata.subject : null;
  const topic = "topic" in journey.metadata ? journey.metadata.topic : null;
  const [reactions, related] = await Promise.all([
    user ? interactions(supabase, [journey.id]) : [],
    subject || topic ? catalogue(supabase, ["flow"], { subject: subject ?? undefined, topic: topic ?? undefined, limit: 4 }) : [],
  ]);
  return data({ journey, items, episode, playable, start, reactions, related }, { headers });
}

export default function Journey({ loaderData }: Route.ComponentProps) {
  const { journey, items, episode, playable, start, reactions, related } = loaderData;
  const base = "/journeys/" + journey.id;
  const image = artwork(journey, "banner") || artwork(journey);
  return <article className="wp-wrap">
    <div className="wp-hero wp-cinematic wp-journey-hero">
      {image && <img className="wp-cover" src={image} alt=""/>}
      <div className="wp-hero-copy"><Link to="/journeys">Journeys</Link><h1>{journey.metadata.title}</h1>
        <p>{journey.metadata.description}</p>
        <Social id={journey.id} reactions={reactions} url={base} discussion={"/clusters?content=" + journey.id}/></div>
    </div>
    {items.length > 1 && <nav aria-label="Episodes" className="wp-tabs">{items.map(item => <Link to={base + "?episode=" + item.id + "#watch"}
      key={item.id} aria-current={episode?.id === item.id ? "page" : undefined}>{item.metadata.title}</Link>)}</nav>}
    <section id="watch">
      {episode && <h2>{episode.metadata.title}</h2>}
      {episode && playable?.revisionId ? <Suspense fallback={<Skeleton variant="video" label="Loading Journey"/>}>
        <Player key={episode.id + playable.revisionId} entry={episode.id} revision={playable.revisionId} active mode="journey" start={start}/>
      </Suspense> : <Empty>There is no playable release yet.</Empty>}
    </section>
    {episode && <section><h2>Discuss {episode.metadata.title}</h2>
      <Composer key={episode.id} content={episode.id} timestamp/>
      <Link to={"/clusters?content=" + episode.id}>View episode discussions</Link></section>}
    {related.length > 0 && <section><h2>Related Flows</h2><Cards entries={related}/></section>}
  </article>;
}
