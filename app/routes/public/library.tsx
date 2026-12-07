import { useEffect, useRef } from "react";
import { data, Form, Link, useNavigation, useSearchParams } from "react-router";
import { ArrowLeft, ArrowRight, ChevronRight, Search } from "lucide-react";
import { catalogue, filters, publicRequest } from "../../public/data.server";
import { pageSize } from "../../public/pagination";
import { Empty, Heading } from "../../public/ui";
import { LibraryRowsSkeleton } from "../../public/skeleton";
import { usePlatform } from "./layout";
import type { Route } from "./+types/library";

const editionParams = ["editionPreview", "previewTheme"];

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = publicRequest(request, context);
  const url = new URL(request.url);
  const { query } = filters(url);
  const page = Math.min(500, Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0));
  if (!session) return { entries: [], query, page, more: false };
  const entries = await catalogue(session.supabase, ["library"], {
    query, latest: true, limit: pageSize + 1, offset: page * pageSize,
  });
  const summaries = entries.slice(0, pageSize).flatMap(({ id, metadata }) => {
    if (!("definition" in metadata)) return [];
    const description = metadata.description || metadata.definition;
    return [{ id, title: metadata.title, type: metadata.entryType,
      description: description.length > 180 ? description.slice(0, 177).trimEnd() + "…" : description }];
  });
  return data({ entries: summaries, query, page, more: entries.length > pageSize }, { headers: session.headers });
}

function LibrarySearch({ query, search }: {
  query: Route.ComponentProps["loaderData"]["query"]; search: URLSearchParams;
}) {
  const input = useRef<HTMLInputElement>(null);
  const focusSearch = search.has("search");
  useEffect(() => { if (focusSearch) input.current?.focus(); }, [focusSearch]);
  return <Form method="get" role="search" className="wp-library-search">
    {editionParams.map(key => search.has(key) && <input key={key} type="hidden" name={key} value={search.get(key) ?? ""}/>)}
    <div className="wp-library-search-field">
      <Search size={22} aria-hidden="true"/>
      <input ref={input} type="search" name="q" aria-label="Search the Library" placeholder="Search concepts, laws and formulas" defaultValue={query}/>
    </div>
    <button className="wp-primary" type="submit">Search</button>
  </Form>;
}

export default function Library({ loaderData }: Route.ComponentProps) {
  const { entries, query, page, more } = loaderData;
  const { open } = usePlatform();
  const navigation = useNavigation();
  const searching = navigation.state !== "idle" && navigation.location?.pathname === "/library";
  const [search] = useSearchParams();
  const home = new URLSearchParams();
  for (const key of editionParams) {
    const value = search.get(key);
    if (value) home.set(key, value);
  }
  function pageLink(number: number) {
    const params = new URLSearchParams(home);
    if (query) params.set("q", query);
    if (number) params.set("page", String(number));
    return "?" + params;
  }

  return <section className="wp-wrap wp-library wp-refined-library">
    <header className="wp-library-intro">
      <Heading title="Library"/>
      <p>Explore definitions, concepts and laws through interactive entries.</p>
      <LibrarySearch key={query} query={query} search={search}/>
    </header>
    <section aria-busy={searching} aria-labelledby="library-results">
      <div className="wp-library-results-heading">
        <h2 id="library-results">{query ? "Results for “" + query + "”" : page === 0 ? "Recently added" : "Library entries"}</h2>
        {query && <Link to={"/library?" + home}>Clear search</Link>}
      </div>
      {searching ? <LibraryRowsSkeleton/> : entries.length ? <ul className="wp-library-list">
        {entries.map(entry => <li key={entry.id}>
          <button type="button" className="wp-library-entry" onClick={() => open({ type: "library", id: entry.id })}>
            <span className="wp-library-entry-copy"><strong>{entry.title}</strong>
              {entry.description && <span className="wp-library-description">{entry.description}</span>}
              <span className="wp-library-meta">{entry.type}</span>
            </span><ChevronRight size={18} aria-hidden="true"/>
          </button>
        </li>)}
      </ul> : <Empty>{query ? "No entries match your search. Try another term." : "No entries on this page."}</Empty>}
    </section>
    {(page > 0 || more) && <nav className="wp-library-pages" aria-label="Library pages">
      <span>Page {page + 1}</span>
      <div>
        {page > 0 && <Link className="wp-button" to={pageLink(page - 1)}><ArrowLeft size={16} aria-hidden="true"/> Previous</Link>}
        {more && <Link className="wp-button" to={pageLink(page + 1)}>Next <ArrowRight size={16} aria-hidden="true"/></Link>}
      </div>
    </nav>}
  </section>;
}
