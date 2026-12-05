import { useEffect } from "react";
import { pageSize } from "../../public/pagination";
import { data } from "react-router";
import { catalogue, filters, publicRequest } from "../../public/data.server";
import { Empty, Filters, Heading } from "../../public/ui";
import { Link, useNavigation, useSearchParams } from "react-router";
import { ChevronRight } from "lucide-react";
import { usePlatform } from "./layout";
import { LibraryRowsSkeleton } from "../../public/skeleton";
import type { Route } from "./+types/library";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = publicRequest(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const page = Math.min(500, Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0));
  const filtered = !!(filter.query || filter.subject || filter.topic);
  if (!session) return { entries: [], taxonomy: [], filter, page, filtered, more: false };
  const [entries, taxonomy] = await Promise.all([
    catalogue(session.supabase, ["library"], { ...filter, latest: true, limit: pageSize + 1, offset: page * pageSize }),
    catalogue(session.supabase, ["subject", "topic"], { limit: 100 }),
  ]);
  const summaries = entries.slice(0, pageSize).flatMap(({ id, metadata }) => {
    if (!("body" in metadata)) return [];
    const description = metadata.description.trim() || metadata.body.trim();
    return [{ id, title: metadata.title, type: metadata.entryType, subject: metadata.subject,
      description: description.length > 180 ? description.slice(0, 177).trimEnd() + "…" : description }];
  });
  return data({ entries: summaries, taxonomy, filter, page, filtered, more: entries.length > pageSize }, { headers: session.headers });
}
export default function Library({ loaderData }: Route.ComponentProps) {
  const { entries, taxonomy, filter, page, filtered, more } = loaderData;
  const { open } = usePlatform();
  const navigation = useNavigation();
  const searching = navigation.state === "loading" && navigation.location?.pathname === "/library";
  const subjectTitles = new Map(taxonomy.filter(entry => entry.kind === "subject").map(entry => [entry.id, entry.metadata.title]));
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
  return <section className="wp-wrap wp-library">
    <Heading title="Library"/>
    <Filters key={filter.query + filter.subject + filter.topic} taxonomy={taxonomy} {...filter} search/>
    <section aria-busy={searching}>
      <h2>{filtered ? "Search results" : "Recently added"}</h2>
      {searching ? <LibraryRowsSkeleton /> : entries.length ? <ul className="wp-library-list">{entries.map(entry => (
        <li key={entry.id}><button type="button" className="wp-library-entry"
          onClick={() => open({ type: "library", id: entry.id })}>
          <span><span className="wp-library-meta">{entry.type}{entry.subject && subjectTitles.has(entry.subject) && <> · {subjectTitles.get(entry.subject)}</>}</span>
            <strong>{entry.title}</strong>{entry.description && <span className="wp-library-description">{entry.description}</span>}
          </span><ChevronRight size={18} aria-hidden="true"/>
        </button></li>
      ))}</ul> : <Empty>{filtered ? <>No matching entries. <Link to="/library">Clear filters</Link></> :
        "Published definitions, formulas and concepts will appear here."}</Empty>}
    </section>
    <div className="wp-actions">{page > 0 && <Link to={pageLink(page - 1)}>Previous page</Link>}{more && <Link to={pageLink(page + 1)}>Next page</Link>}</div>
  </section>;
}
