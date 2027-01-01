import { pageSize } from "../../public/pagination";
import { Suspense, useEffect, useRef, useState } from "react";
import { Await, data, Link, useSearchParams } from "react-router";
import { catalogue, catalogueByIds, filters, forClient, publicSession, taxonomyLabel } from "../../public/data.server";
import { Cards, Filters } from "../../public/ui";
import { artwork } from "../../public/links";
import { ShelfSkeleton } from "../../public/skeleton";
import type { Route } from "./+types/journeys";
import { siteOrigin } from "../../public/seo.server";
import { seoMeta } from "../../public/seo";
import { PublicErrorPage } from "../../public/error-page";

const tabs = [
  ["featured", "Featured"],
  ["movies", "Movies"],
  ["series", "Series"],
  ["latest", "Latest Releases"],
];
export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const tab = url.searchParams.get("view") ?? "featured";
  const page = Math.min(
    500,
    Math.max(0, Number.parseInt(url.searchParams.get("page") ?? "", 10) || 0),
  );
  if (!session)
    return {
      entries: [],
      taxonomy: [],
      tab,
      filter,
      page,
      featured: { saved: [], watching: [], parents: [] },
    };
  const { supabase, user, headers } = session;
  const featured =
    user && tab === "featured"
      ? Promise.all([
          supabase
            .from("wisnip_reactions")
            .select("target")
            .eq("action", "save")
            .limit(40),
          supabase
            .from("wisnip_history")
            .select("entry_id")
            .eq("completed", false)
            .order("updated_at", { ascending: false })
            .limit(12),
        ]).then(async ([savedRows, history]) => {
          // One batched catalogue read per list instead of one RPC per row.
          const savedIds = (savedRows.data ?? []).map((row) => row.target);
          const watchingIds = [...new Set((history.data ?? []).map((row) => row.entry_id))];
          const [savedEntries, watchingEntries] = await Promise.all([
            catalogueByIds(supabase, savedIds, ["journey"]),
            catalogueByIds(supabase, watchingIds, ["journey-item"]),
          ]);
          const order = <T extends { id: string }>(ids: string[], rows: T[]) => {
            const byId = new Map(rows.map((row) => [row.id, row]));
            return ids.flatMap((id) => byId.get(id) ?? []);
          };
          const saved = order(savedIds, savedEntries);
          const watching = order(watchingIds, watchingEntries);
          const missing = watching.flatMap(entry => entry.parentId && !artwork(entry) &&
            !saved.some(parent => parent.id === entry.parentId) ? [entry.parentId] : []);
          const parents = await catalogueByIds(supabase, [...new Set(missing)], ["journey"]);
          return { saved, watching, parents: parents.map(forClient) };
        })
      : { saved: [], watching: [], parents: [] };
  if (featured instanceof Promise) void featured.catch(() => {});
  const [entries, taxonomy] = await Promise.all([
    catalogue(supabase, ["journey"], {
      ...filter,
      latest: tab === "latest",
      limit: pageSize + 1,
      offset: page * pageSize,
      presentation:
        tab === "movies" ? "movie" : tab === "series" ? "series" : undefined,
    }),
    catalogue(supabase, ["subject", "topic"], { limit: 100 }),
  ]);
  const origin = siteOrigin(request);
  const seo = {
    title: "Journeys", url: origin + "/journeys" + (page > 0 ? "?page=" + page : ""),
    description: "Longer guided series and films that build understanding step by step, with narration and interactive scenes.",
    robots: tab !== "featured" || filter.subject || filter.topic || filter.query ? "noindex, follow" : undefined,
  };
  return data({ entries: entries.map(forClient), taxonomy: taxonomy.map(taxonomyLabel), tab, filter, page, featured, seo }, { headers });
}

export const meta: Route.MetaFunction = ({ data }) => seoMeta(data && "seo" in data ? data.seo : null);

export default function Journeys({ loaderData }: Route.ComponentProps) {
  const { entries, taxonomy, tab, filter, page } = loaderData;
  const [params] = useSearchParams();
  const filterMenu = useRef<HTMLDetailsElement>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  useEffect(() => {
    if (!filterOpen) return;
    const press = (event: PointerEvent) => {
      if (!filterMenu.current?.contains(event.target as Node))
        filterMenu.current?.removeAttribute("open");
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      filterMenu.current?.removeAttribute("open");
      filterMenu.current?.querySelector("summary")?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", press);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("keydown", key);
    };
  }, [filterOpen]);
  function href(key: string, value: string) {
    const query = new URLSearchParams(params);
    query.set(key, value);
    if (key === "view") query.delete("page");
    return "?" + query;
  }
  const featured = tab === "featured" && page === 0 && entries[0];
  const image = featured
    ? artwork(featured, "banner")
    : undefined;
  return (
    <section className="wp-wrap wp-journeys">
      <header className="wp-journeys-header">
        <h1>Journeys</h1>
      </header>
      <div className="wp-journeys-toolbar">
        <nav className="wp-tabs" aria-label="Journey categories">
          {tabs.map(([id, title]) => (
            <Link
              key={id}
              aria-current={tab === id ? "page" : undefined}
              to={href("view", id)}
            >
              {title}
            </Link>
          ))}
        </nav>
        <details
          className="wp-journeys-filters"
          key={filter.subject + "/" + filter.topic}
          ref={filterMenu}
          onToggle={(event) =>
            setFilterOpen((event.target as HTMLDetailsElement).open)
          }
        >
          <summary>
            Filters{filter.subject || filter.topic ? " • Active" : ""}
          </summary>
          <Filters
            taxonomy={taxonomy}
            {...filter}
            extra={<input type="hidden" name="view" value={tab} />}
          />
        </details>
      </div>
      {featured && (
        <div className="wp-hero wp-cinematic wp-journeys-feature">
          {image && (
            <img className="wp-cover" src={image} alt="" fetchPriority="high" />
          )}
          <div className="wp-hero-copy">
            <span className="wp-kicker">Featured Journey</span>
            <h2>{featured.metadata.title}</h2>
            {featured.metadata.description && <p>{featured.metadata.description}</p>}
            <Link
              className="wp-button wp-primary"
              to={"/journeys/" + featured.id}
            >
              View Journey
            </Link>
          </div>
        </div>
      )}
      {tab === "featured" && (
        <Suspense fallback={<ShelfSkeleton label="Loading saved Journeys"/>}>
          <Await
            resolve={loaderData.featured}
            errorElement={<p role="status">Saved Journeys are unavailable.</p>}
          >
            {({ saved, watching, parents }) => (
              <>
                {watching.length > 0 && (
                  <section className="wp-journeys-shelf">
                    <h2>Continue watching</h2>
                    <Cards entries={watching} parents={[...saved, ...parents]} />
                  </section>
                )}
                {saved.length > 0 && (
                  <section className="wp-journeys-shelf">
                    <h2>Saved Journeys</h2>
                    <Cards entries={saved} posters />
                  </section>
                )}
              </>
            )}
          </Await>
        </Suspense>
      )}
      <section className="wp-journeys-shelf">
        <h2>
          {tab === "featured"
            ? "Explore Journeys"
            : (tabs.find(([id]) => id === tab)?.[1] ?? "Journeys")}
        </h2>
        {entries.length > 0 ? (
          <Cards entries={entries.slice(0, pageSize)} posters />
        ) : (
          <div className="wp-journeys-empty">
            <h3>
              {filter.subject || filter.topic
                ? "No matching Journeys"
                : "Nothing to watch yet"}
            </h3>
            <p>
              {filter.subject || filter.topic
                ? "Try changing your filters."
                : "Journeys are longer guided series that build understanding step by step. None are published yet, so explore short Flows in the meantime."}
            </p>
            <Link to="/flow">Explore Flows</Link>
          </div>
        )}
      </section>
      <div className="wp-actions">
        {page > 0 && (
          <Link to={href("page", String(page - 1))}>Previous page</Link>
        )}
        {entries.length > pageSize && (
          <Link to={href("page", String(page + 1))}>Next page</Link>
        )}
      </div>
    </section>
  );
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
