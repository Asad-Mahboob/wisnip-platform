import { editionPreview } from "../public/preview.server";
import { lazy, Suspense } from "react";
import { data, Link } from "react-router";
import { catalogue, publicSession } from "../public/data.server";
import { artwork } from "../public/links";
import { Cards, Empty } from "../public/ui";
import { usePlatform } from "./public/layout";
import type { Route } from "./+types/home";

const Player = lazy(() => import("../public/player"));
export async function loader({ request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session) return { journeys: [], flows: [], library: [], watching: [], featured: null };
  const { supabase, user, headers } = session;
  const [journeys, flows, library, history, editions] = await Promise.all([
    catalogue(supabase, ["journey"], { limit: 5 }),
    catalogue(supabase, ["flow"], { limit: 4 }),
    catalogue(supabase, ["library"], { limit: 4, latest: true }),
    user ? supabase.from("wisnip_history").select("entry_id").eq("completed", false).order("updated_at", { ascending: false }).limit(8) : null,
    catalogue(supabase, ["edition"], { limit: 1 }),
  ]);
  const draft = new URL(request.url).searchParams.get("editionPreview");
  const edition = draft ? (await editionPreview(request, draft)).metadata : editions[0]?.metadata;
  const [watching, featured] = await Promise.all([
    Promise.all([...new Set((history?.data ?? []).map(row => row.entry_id))]
      .map(entry => catalogue(supabase, ["flow", "journey-item"], { entry }))),
    edition && "journey" in edition ? catalogue(supabase, ["journey"], { entry: edition.journey }) : [],
  ]);
  return data({ journeys, flows, library, watching: watching.flat(), featured: featured[0] ?? journeys[0] ?? null }, { headers });
}
export default function Home({ loaderData }: Route.ComponentProps) {
  const { edition, preview } = usePlatform();
  const { featured, flows, journeys, library, watching } = loaderData;
  const art = edition && "artwork" in edition.metadata ? edition.metadata.artwork : "";
  const image = (preview && art.startsWith("storage:") ? "/admin/catalogue-artwork?path=" + encodeURIComponent(art.slice(8)) : edition && artwork(edition)) || (featured && (artwork(featured, "banner") || artwork(featured)));
  const environment = edition && "environment" in edition.metadata ? edition.metadata.environment?.revisionId : null;
  return <div className="wp-editorial">
    <div className="wp-environment" aria-hidden="true">
      {edition && environment && <Suspense><Player entry={edition.id} revision={environment} mode="background" active/></Suspense>}
    </div>
    <div className="wp-wrap">
      <section className="wp-hero">
        {image && <img src={image} alt="" className="wp-cover"/>}
        <div className="wp-hero-copy">
          {(edition || featured) && <span className="wp-kicker">{edition?.metadata.title ?? "Featured Journey"}</span>}
          <h1>{featured?.metadata.title ?? "A world worth exploring."}</h1>
          <p>{edition?.metadata.description || featured?.metadata.description || "Discover science through interactive stories, cinematic journeys, and conversations."}</p>
          <Link className="wp-button wp-primary" to={featured ? "/journeys/" + featured.id : "/library"}>
            {featured ? "Explore Journey" : "Explore the Library"}</Link>
        </div>
      </section>
      {watching.length > 0 && <section className="wp-shelf"><h2>Continue watching</h2><Cards entries={watching}/></section>}
      {[[flows, "Featured Flows", "/flow"], [journeys, "Journeys", "/journeys"], [library, "From the Library", "/library"]].map(([entries, label, path]) =>
        <section className="wp-shelf" key={String(path)}><header><h2>{String(label)}</h2><Link to={String(path)}>Browse</Link></header>
          {Array.isArray(entries) && entries.length ? <Cards entries={entries}/> : <Empty>No published entries yet.</Empty>}
        </section>)}
    </div>
  </div>;
}
