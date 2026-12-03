import { useEffect } from "react";
import { pageSize } from "../../public/pagination";
import { data } from "react-router";
import { catalogue, filters, publicSession } from "../../public/data.server";
import { Cards, Empty, Filters, Heading } from "../../public/ui";
import { Link, useSearchParams } from "react-router";
import type { Route } from "./+types/library";

export async function loader({ request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  const url = new URL(request.url);
  const filter = filters(url);
  const page = Math.min(500, Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0));
  const filtered = !!(filter.query || filter.subject || filter.topic);
  if (!session) return { entries: [], featured: [], taxonomy: [], filter, page, filtered };
  const [entries, taxonomy, featured] = await Promise.all([
    catalogue(session.supabase, ["library"], { ...filter, latest: true, limit: pageSize + 1, offset: page * pageSize }),
    catalogue(session.supabase, ["subject", "topic"], { limit: 100 }),
    page === 0 && !filtered ? catalogue(session.supabase, ["library"], { limit: 3 }) : [],
  ]);
  return data({ entries, featured, taxonomy, filter, page, filtered }, { headers: session.headers });
}
export default function Library({ loaderData }: Route.ComponentProps) {
  const { entries, featured, taxonomy, filter, page, filtered } = loaderData;
  const [search] = useSearchParams();
  const focusSearch = search.has("search");
  useEffect(() => {
    if (focusSearch) document.querySelector<HTMLInputElement>(".wp-filters input[type=search]")?.focus();
  }, [focusSearch]);
  function pageLink(number: number) {
    const params = new URLSearchParams(search);
    params.set("page", String(number));
    return "?" + params;
  }
  return <section className="wp-wrap">
    <Heading label="Knowledge repository" title="Library"/>
    <Filters key={filter.query + filter.subject + filter.topic} taxonomy={taxonomy} {...filter} search/>
    {featured.length > 0 && <section><h2>Featured knowledge</h2><Cards entries={featured}/></section>}
    <h2>{filtered ? "Search results" : "Recently added"}</h2>
    {entries.length ? <Cards entries={entries.slice(0, pageSize)}/> : <Empty>No Library entries match these filters.</Empty>}
    <div className="wp-actions">{page > 0 && <Link to={pageLink(page - 1)}>Previous page</Link>}{entries.length > pageSize && <Link to={pageLink(page + 1)}>Next page</Link>}</div>
  </section>;
}
