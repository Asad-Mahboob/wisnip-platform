import { useEffect, useRef, useState } from "react";
import { pageSize } from "../../public/pagination";
import { data } from "react-router";
import { catalogue, filters, publicRequest } from "../../public/data.server";
import { loadTaxonomy } from "../../public/flow.server";
import { Empty, Heading, SubjectAvatar } from "../../public/ui";
import { Form, Link, useNavigation, useSearchParams } from "react-router";
import { ArrowLeft, ArrowRight, ChevronDown, ChevronRight, Search } from "lucide-react";
import { usePlatform } from "./layout";
import { LibraryRowsSkeleton } from "../../public/skeleton";
import type { Publication } from "../../catalogue/published.server";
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
    loadTaxonomy(session.supabase),
  ]);
  const summaries = entries.slice(0, pageSize).flatMap(({ id, metadata }) => {
    if (!("body" in metadata)) return [];
    const description = metadata.description.trim() || metadata.body.trim();
    return [{ id, title: metadata.title, type: metadata.entryType, subject: metadata.subject, topic: metadata.topic,
      description: description.length > 180 ? description.slice(0, 177).trimEnd() + "…" : description }];
  });
  return data({ entries: summaries, taxonomy, filter, page, filtered, more: entries.length > pageSize }, { headers: session.headers });
}
function LibraryFilter({ label, name, options, value, setValue }: {
  label: string; name: string; options: Publication[]; value: string; setValue: (value: string) => void;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const dismiss = (event: Event) => {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, []);
  function close(restoreFocus = false) {
    if (menu.current) menu.current.open = false;
    if (restoreFocus) summary.current?.focus();
  }
  return <details ref={menu} className="wp-library-filter"
    onKeyDown={event => { if (event.key === "Escape" && menu.current?.open) { event.preventDefault(); close(true); } }}>
    <summary ref={node => { summary.current = node; }} aria-label={label + ": " + (options.find(item => item.id === value)?.metadata.title ?? "All")}>
      {options.find(item => item.id === value)?.metadata.title ?? "All " + label.toLowerCase() + "s"}<ChevronDown size={16} aria-hidden="true"/>
    </summary>
    <input type="hidden" name={name} value={value}/>
    <div className="wp-library-options" role="group" aria-label={label}>
      <button type="button" aria-pressed={!value} onClick={() => { setValue(""); close(true); }}>All {label.toLowerCase()}s</button>
      {options.map(item => <button key={item.id} type="button" aria-pressed={value === item.id}
        onClick={() => { setValue(item.id); close(true); }}>{item.metadata.title}</button>)}
    </div>
  </details>;
}

function LibrarySearch({ taxonomy, filter, search }: {
  taxonomy: Publication[]; filter: Route.ComponentProps["loaderData"]["filter"]; search: URLSearchParams;
}) {
  const [subject, setSubject] = useState(filter.subject ?? "");
  const [topic, setTopic] = useState(filter.topic ?? "");
  const input = useRef<HTMLInputElement>(null);
  const focusSearch = search.has("search");
  useEffect(() => { if (focusSearch) input.current?.focus(); }, [focusSearch]);
  const subjects = taxonomy.filter(item => item.kind === "subject");
  const topics = taxonomy.filter(item => item.kind === "topic" &&
    (!subject || ("subject" in item.metadata && item.metadata.subject === subject)));
  return <Form method="get" role="search" className="wp-library-search">
    {["editionPreview", "previewTheme"].map(key => search.has(key) && <input key={key} type="hidden" name={key} value={search.get(key) ?? ""}/>)}
    <div className="wp-library-search-field">
      <Search size={22} aria-hidden="true"/>
      <input ref={input} type="search" name="q" aria-label="Search the Library" placeholder="Search concepts, laws and formulas" defaultValue={filter.query}/>
    </div>
    <div className="wp-library-controls">
      <LibraryFilter label="Subject" name="subject" options={subjects} value={subject} setValue={value => {
        setSubject(value);
        if (value !== subject) setTopic("");
      }}/>
      <LibraryFilter label="Topic" name="topic" options={topics} value={topic} setValue={setTopic}/>
      <button className="wp-primary" type="submit">Search</button>
    </div>
  </Form>;
}

export default function Library({ loaderData }: Route.ComponentProps) {
  const { entries, taxonomy, filter, page, filtered, more } = loaderData;
  const { open } = usePlatform();
  const navigation = useNavigation();
  const searching = navigation.state !== "idle" && navigation.location?.pathname === "/library";
  const [search] = useSearchParams();
  const titles = new Map(taxonomy.map(item => [item.id, item.metadata.title]));
  const subjects = taxonomy.filter(item => item.kind === "subject");
  const home = new URLSearchParams();
  for (const key of ["editionPreview", "previewTheme"]) {
    const value = search.get(key);
    if (value) home.set(key, value);
  }
  function pageLink(number: number) {
    const params = new URLSearchParams(search);
    params.delete("search");
    if (number) params.set("page", String(number));
    else params.delete("page");
    return "?" + params;
  }
  const recent = !filtered && page === 0;
  const title = filter.query ? `Results for “${filter.query}”` : filtered ? "Matching entries" : recent ? "Recently added" : "Library entries";
  function rows(items: typeof entries) {
    return <ul className="wp-library-list">{items.map(entry => {
      const metadata = [entry.type, titles.get(entry.subject ?? ""), titles.get(entry.topic ?? "")].filter(Boolean);
      return <li key={entry.id}><button type="button" className="wp-library-entry"
        onClick={() => open({ type: "library", id: entry.id })}>
        <span className="wp-library-entry-copy"><strong>{entry.title}</strong>
          {entry.description && <span className="wp-library-description">{entry.description}</span>}
          <span className="wp-library-meta">{metadata.join(" · ")}</span>
        </span><ChevronRight size={18} aria-hidden="true"/>
      </button></li>;
    })}</ul>;
  }
  return <section className="wp-wrap wp-library wp-refined-library">
    <header className="wp-library-intro">
      <Heading title="Library"/>
      <p>Explore the definitions, concepts and laws behind Wisnip’s Flows and Journeys.</p>
      <LibrarySearch key={JSON.stringify(filter)} taxonomy={taxonomy} filter={filter} search={search}/>
    </header>
    {subjects.length > 0 && <section className="wp-library-discovery" aria-labelledby="library-subjects">
      <h2 id="library-subjects">Browse by subject</h2>
      <div className="wp-library-subjects">{subjects.map(subject => {
        const params = new URLSearchParams(home);
        params.set("subject", subject.id);
        return <Link key={subject.id} to={"?" + params} aria-current={filter.subject === subject.id ? "true" : undefined}>
          <SubjectAvatar subject={subject}/><span>{subject.metadata.title}</span><ChevronRight size={16} aria-hidden="true"/>
        </Link>;
      })}</div>
    </section>}
    <section aria-busy={searching} aria-labelledby="library-results">
      <div className="wp-library-results-heading">
        <h2 id="library-results">{title}</h2>
        {filtered && <Link to={"/library?" + home}>Clear filters</Link>}
      </div>
      {searching ? <LibraryRowsSkeleton/> : entries.length ? <>
        {rows(recent ? entries.slice(0, 3) : entries)}
        {recent && entries.length > 3 && <><h2 className="wp-library-more-heading">More entries</h2>{rows(entries.slice(3))}</>}
      </> : <Empty>{filtered ? "No entries match your search. Try another term or clear the filters." : "No entries on this page."}</Empty>}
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
