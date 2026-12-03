import { pageSize } from "../../public/pagination";
import { data, Link, useSearchParams } from "react-router";
import { catalogue, filters, publicSession } from "../../public/data.server";
import { Cards, Empty, Filters, Heading } from "../../public/ui";
import { artwork } from "../../public/links";
import type { Route } from "./+types/journeys";

const tabs = [["featured", "Featured"], ["movies", "Movies"], ["series", "Series"], ["latest", "Latest Releases"]];
export async function loader({ request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  const url = new URL(request.url);
  const filter = filters(url);
  const tab = url.searchParams.get("view") ?? "featured";
  const page = Math.min(500, Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0));
  if (!session) return { entries: [], taxonomy: [], tab, filter, page, saved: [], watching: [] };
  const { supabase, user, headers } = session;
  const [entries, taxonomy, savedRows, history] = await Promise.all([
    catalogue(supabase, ["journey"], { ...filter, latest: tab === "latest", limit: pageSize + 1, offset: page * pageSize,
      presentation: tab === "movies" ? "movie" : tab === "series" ? "series" : undefined }),
    catalogue(supabase, ["subject", "topic"], { limit: 100 }),
    user ? supabase.from("wisnip_reactions").select("target").eq("action", "save").limit(40) : null,
    user ? supabase.from("wisnip_history").select("entry_id").eq("completed", false).order("updated_at", { ascending: false }).limit(12) : null,
  ]);
  const [saved, watching] = await Promise.all([
    Promise.all((savedRows?.data ?? []).map(row => catalogue(supabase, ["journey"], { entry: row.target }))),
    Promise.all([...new Set((history?.data ?? []).map(row => row.entry_id))].map(entry => catalogue(supabase, ["journey-item"], { entry }))),
  ]);
  return data({ entries, taxonomy, tab, filter, page, saved: saved.flat(), watching: watching.flat() }, { headers });
}

export default function Journeys({ loaderData }: Route.ComponentProps) {
  const { entries, taxonomy, tab, filter, page, saved, watching } = loaderData;
  const [params] = useSearchParams();
  function href(key: string, value: string) { const query = new URLSearchParams(params); query.set(key, value);
    if (key === "view") query.delete("page"); return "?" + query; }
  const featured = tab === "featured" && page === 0 && entries[0];
  const image = featured ? artwork(featured, "banner") || artwork(featured) : undefined;
  return <section className="wp-wrap">
    {featured ? <div className="wp-hero wp-cinematic">
      {image && <img className="wp-cover" src={image} alt=""/>}
      <div className="wp-hero-copy"><span className="wp-kicker">Featured Journey</span><h1>{featured.metadata.title}</h1>
        <p>{featured.metadata.description}</p><Link className="wp-button wp-primary" to={"/journeys/" + featured.id}>View Journey</Link></div>
    </div> : <Heading title="Journeys"/>}
    <nav className="wp-tabs" aria-label="Journey categories">{tabs.map(([id, title]) =>
      <Link key={id} aria-current={tab === id ? "page" : undefined} to={href("view", id)}>{title}</Link>)}</nav>
    <Filters key={filter.subject + "/" + filter.topic} taxonomy={taxonomy} {...filter} extra={<input type="hidden" name="view" value={tab}/>}/>
    {watching.length > 0 && tab === "featured" && <section><h2>Continue watching</h2><Cards entries={watching}/></section>}
    {saved.length > 0 && tab === "featured" && <section><h2>Saved Journeys</h2><Cards entries={saved} posters/></section>}
    <section><h2>{tabs.find(([id]) => id === tab)?.[1] ?? "Journeys"}</h2>
      {entries.length > 0 ? <Cards entries={entries.slice(0, pageSize)} posters/> : <Empty>No Journeys match these filters.</Empty>}</section>
    <div className="wp-actions">{page > 0 && <Link to={href("page", String(page - 1))}>Previous page</Link>}
      {entries.length > pageSize && <Link to={href("page", String(page + 1))}>Next page</Link>}</div>
  </section>;
}
