import { editionPreview } from "../public/preview.server";
import { useEffect, useState } from "react";
import { data, Link } from "react-router";
import { catalogue, catalogueByIds, forClient, publicSession } from "../public/data.server";
import { siteOrigin, websiteJsonLd } from "../public/seo.server";
import { seoMeta } from "../public/seo";
import { Play, ChevronRight } from "lucide-react";
import { widths } from "../catalogue/artwork-sizes";
import { homeDetails } from "../public/home-details.server";
import type { FlowRecord } from "../public/flow-history";
import { artwork, landscape, contentHref } from "../public/links";
import { SubjectAvatar, LibraryLink } from "../public/ui";
import type { BrowserFlowHistory } from "../public/flow-history.browser";
import { usePlatform } from "./public/layout";

import type { Publication } from "../catalogue/published.server";
import type { Route } from "./+types/home";
import { PublicErrorPage } from "../public/error-page";
import { InformationLinks, InstagramLink } from "../public/information";

const homeDescription =
  "Explore knowledge through immersive visual storytelling, interactive experiences and meaningful exploration. Discover Flows, Journeys and the Library on Wisnip.";

export const meta: Route.MetaFunction = ({ data }) => [
  ...seoMeta(data?.seo),
  ...(data?.verification ? [{ name: "google-site-verification", content: data.verification }] : []),
];

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  const origin = siteOrigin(request);
  const seo = {
    title: "Wisnip",
    documentTitle: "Wisnip — Explore Knowledge",
    description: homeDescription,
    url: origin + "/",
    jsonLd: [websiteJsonLd(origin, homeDescription)],
  };
  const verification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  if (!session)
    return {
      seo,
      verification,
      journeys: [],
      flows: [],
      library: [],
      entries: [],
      guest: false,
      durations: {} as Record<string, number>,
      featured: null,
      taxonomy: [],
      history: [] as FlowRecord[],
    };
  const { supabase, user, headers } = session;
  const flows = catalogue(supabase, ["flow"], { limit: 8 });
  const library = catalogue(supabase, ["library"], {
    limit: 4,
    latest: true,
  }).then((entries) =>
    entries.flatMap(({ id, slug, metadata }) => {
      if (!("definition" in metadata)) return [];
      const description = metadata.description.trim() || metadata.definition.trim();
      return [
        {
          id,
          slug,
          title: metadata.title,
          type: metadata.entryType,
          description: description.length > 140 ? description.slice(0, 137).trimEnd() + "…" : description,
        },
      ];
    }),
  );
  const draft = new URL(request.url).searchParams.get("editionPreview");
  const [journeys, history, editionRecord, featuredFlows, books] = await Promise.all([
    catalogue(supabase, ["journey"], { limit: 12 }),
    user
      ? supabase
          .from("wisnip_watch_history")
          .select("entry_id,revision_id,seconds,completed,updated_at")
          .eq("user_id", user.id)
          .eq("completed", false)
          .order("updated_at", { ascending: false })
          .limit(8)
      : null,
    draft ? editionPreview(request, draft) : session.readEdition(),
    flows,
    library,
  ]);
  const edition = editionRecord?.metadata;
  const rows = history?.data ?? [];
  const selected = edition && "journey" in edition ? edition.journey : null;
  const missing = rows
    .map((row) => row.entry_id)
    .filter((id) => !featuredFlows.some((entry) => entry.id === id));
  const ids = new Set([
    selected,
    ...missing,
    ...featuredFlows.flatMap(({ metadata }) =>
      "summary" in metadata ? [metadata.subject, metadata.topic] : [],
    ),
  ]);
  const [details, related] = await Promise.all([
    homeDetails(supabase, [
      ...journeys.map((item) => item.id),
      ...featuredFlows.map((item) => item.id),
      ...missing,
      ...(selected ? [selected] : []),
    ]),
    catalogueByIds(
      supabase,
      [...ids].filter((id): id is string => !!id && !journeys.some((item) => item.id === id)),
      ["subject", "topic", "journey", "flow", "journey-item"],
    ),
  ]);
  const watched = related.filter((item) => item.kind === "flow" || item.kind === "journey-item");
  const entries = [...new Map([...details.episodes, ...watched].map((item) => [item.id, item])).values()];
  const extra = related.filter((item) => item.kind === "journey");
  const missingParents = watched.flatMap((item) =>
    item.parentId && ![...journeys, ...extra].some((parent) => parent.id === item.parentId)
      ? [item.parentId]
      : [],
  );
  extra.push(...(await catalogueByIds(supabase, [...new Set(missingParents)], ["journey"])));
  const parents = [...journeys, ...extra];
  const featured = parents.find((item) => item.id === selected) ?? journeys[0];
  return data(
    {
      seo,
      verification,
      guest: !user,
      durations: details.durations,
      journeys: journeys.filter((item) => item !== featured).map(forClient),
      featured: featured ? forClient(featured) : null,
      flows: featuredFlows.map(forClient),
      library: books,
      taxonomy: related.filter((item) => item.kind === "subject" || item.kind === "topic").map(forClient),
      entries: [...entries, ...extra.filter((item) => item !== featured)].map(forClient),
      history: rows.map((row) => ({
        entry: row.entry_id,
        revision: row.revision_id,
        seconds: Number(row.seconds),
        completed: row.completed,
      })),
    },
    { headers },
  );
}

function revision(item?: Publication) {
  const meta = item?.metadata;
  return (
    meta && ("production" in meta ? meta.production : "summary" in meta ? meta.summary : null)?.revisionId
  );
}

function clock(seconds: number) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

async function guestHistory(flowHistory: BrowserFlowHistory) {
  const records = new Map<string, FlowRecord>();
  try {
    for (const key of Object.keys(sessionStorage).reverse()) {
      const match = /^wisnip-position-(?:guest-)?([\da-f-]{36})-([\da-f-]{36})$/i.exec(key);
      if (!match) continue;
      const [, entry, revision] = match;
      records.set(entry, { entry, revision, seconds: Number(sessionStorage.getItem(key)), completed: false });
    }
  } catch {
    /* Session storage is optional. */
  }
  for (const row of await flowHistory.records()) {
    if (row.journey || row.completed || !records.has(row.entry)) records.set(row.entry, row);
  }
  return [...records.values()]
    .filter((row) => !row.completed && row.seconds > 0 && row.seconds <= 86400)
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

function Cover({ src, hero = false }: { src?: string; hero?: boolean }) {
  const [failed, setFailed] = useState("");
  if (!src || failed === src) return null;
  const local = src.startsWith("/public-artwork/");
  return (
    <img
      alt=""
      src={local ? src + "&w=" + (hero ? 1280 : 480) : src}
      srcSet={local ? widths.map((w) => src + "&w=" + w + " " + w + "w").join(", ") : undefined}
      sizes={hero ? "(max-width: 680px) 500px, (max-width: 1565px) 92vw, 1440px" : "310px"}
      loading={hero ? "eager" : "lazy"}
      fetchPriority={hero ? "high" : "auto"}
      onError={() => setFailed(src)}
    />
  );
}

function watchHref(item: Publication, seconds = 0) {
  return contentHref(item, seconds, item.kind !== "flow");
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { featured, flows, journeys, library, entries, taxonomy, guest, history } = loaderData;
  const { flowHistory, edition, preview } = usePlatform();
  const [local, setLocal] = useState<{
    rows: FlowRecord[];
    extra: Publication[];
    durations: Record<string, number>;
  }>();
  useEffect(() => {
    if (!guest) {
      setLocal(undefined);
      return;
    }
    const controller = new AbortController();
    void guestHistory(flowHistory)
      .then(async (rows) => {
        const query = new URLSearchParams();
        const known = new Map([...flows, ...entries].map((item) => [item.id, revision(item)]));
        rows = rows
          .filter((row) => !known.has(row.entry) || known.get(row.entry) === row.revision)
          .slice(0, 8);
        for (const row of rows) {
          if (!known.has(row.entry)) query.append("id", row.entry);
        }
        if (!rows.length || controller.signal.aborted) return;
        let extra: Publication[] = [];
        let durations: Record<string, number> = {};
        if (query.size) {
          try {
            const result = await fetch("/home-history?" + query, { signal: controller.signal });
            if (result.ok) ({ extra, durations } = await result.json());
          } catch {
            /* Keep the entries already supplied by the loader. */
          }
        }
        if (!controller.signal.aborted) setLocal({ rows, extra, durations });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [guest, entries, flows, flowHistory]);
  const all = [
    ...flows,
    ...journeys,
    ...entries,
    ...taxonomy,
    ...(featured ? [featured] : []),
    ...(guest && local ? local.extra : []),
  ];
  const find = (id?: string | null) => all.find((item) => item.id === id);
  function duration(item: Publication) {
    const key = item.kind === "journey" ? item.id : revision(item);
    return key ? (loaderData.durations[key] ?? local?.durations[key]) : undefined;
  }
  const watching = (guest ? (local?.rows ?? []) : history).flatMap((row) => {
    const item = find(row.entry);
    if (
      !item ||
      row.seconds <= 0 ||
      row.completed ||
      revision(item) !== row.revision ||
      row.seconds >= (duration(item) || Infinity)
    )
      return [];
    return [{ item, seconds: row.seconds, parent: find(item.parentId) }];
  });
  const resume = watching.find((row) => row.parent?.id === featured?.id);
  const movie = (item: Publication) =>
    "presentation" in item.metadata && item.metadata.presentation === "movie"
      ? entries.find((entry) => entry.parentId === item.id)
      : undefined;
  const first = featured ? movie(featured) : undefined;
  const length = featured && duration(featured);
  const description = featured?.metadata.description.trim();
  const editionArt = edition && "artwork" in edition.metadata ? edition.metadata.artwork : "";
  const fallback =
    preview && editionArt.startsWith("storage:")
      ? "/admin/catalogue-artwork?path=" + encodeURIComponent(editionArt.slice(8))
      : edition && artwork(edition);
  const image = featured && (artwork(featured, "banner") || landscape(first) || fallback);
  return (
    <div className="wp-editorial wp-discovery">
      <div className="wp-wrap">
        {featured ? (
          <section className="wp-premiere">
            <Cover hero src={image || undefined} />
            <div>
              <span className="wp-kicker">Featured Journey{length ? "  ·  " + clock(length) : ""}</span>
              <h1>{featured.metadata.title}</h1>
              {description && <p>{description}</p>}
              <div className="wp-premiere-actions">
                <Link
                  className="wp-button wp-primary"
                  to={resume ? watchHref(resume.item, resume.seconds) : watchHref(featured)}
                >
                  <Play size={16} fill="currentColor" aria-hidden />
                  {resume ? "Resume Watching" : "Watch Journey"}
                </Link>
                <Link to={contentHref(featured)}>
                  More Details
                  <ChevronRight size={16} aria-hidden />
                </Link>
              </div>
            </div>
          </section>
        ) : (
          <h1>Explore Wisnip</h1>
        )}
        {!!watching.length && (
          <section className="wp-shelf">
            <header>
              <h2>Continue Watching</h2>
            </header>
            <div className="wp-rail">
              {watching.map(({ item, seconds, parent }) => {
                const total = duration(item);
                const title = item.metadata.title;
                return (
                  <Link key={item.id} to={watchHref(item, seconds)}>
                    <div className="wp-thumb">
                      <Cover src={landscape(item, parent)} />
                      {item.kind === "flow" && !artwork(item) && "summary" in item.metadata && (
                        <SubjectAvatar subject={find(item.metadata.subject)} />
                      )}
                      <Play size={18} fill="currentColor" aria-hidden />
                      {total && <progress aria-label="Playback progress" value={seconds} max={total} />}
                    </div>
                    <strong>{title}</strong>
                    <small>
                      {parent && parent.metadata.title !== title ? parent.metadata.title + " · " : ""}Resume
                      at {clock(seconds)}
                    </small>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
        {!!flows.length && (
          <section className="wp-shelf">
            <header>
              <h2>Featured Flows</h2>
              <Link to="/flow">Browse</Link>
            </header>
            <div className="wp-rail">
              {flows.map((item) => {
                const meta = item.metadata;
                if (!("summary" in meta)) return null;
                const subject = find(meta.subject);
                const time = duration(item);
                return (
                  <Link key={item.id} className="wp-discovery-flow" to={contentHref(item)}>
                    <SubjectAvatar subject={subject} />
                    <span>
                      <small>
                        {[subject?.metadata.title, time && clock(time)].filter(Boolean).join(" · ")}
                      </small>
                      <strong>{meta.title}</strong>
                      <small>{find(meta.topic)?.metadata.title}</small>
                    </span>
                    {artwork(item) && <Cover src={artwork(item)} />}
                  </Link>
                );
              })}
            </div>
          </section>
        )}
        {!!journeys.length && (
          <section className="wp-shelf">
            <header>
              <h2>Journeys</h2>
              <Link to="/journeys">Browse</Link>
            </header>
            <div className="wp-rail wp-portrait">
              {journeys.map((item) => {
                const time = duration(item);
                return (
                  <Link key={item.id} to={contentHref(item)}>
                    <div className="wp-thumb">
                      <Cover src={artwork(item)} />
                    </div>
                    <strong>{item.metadata.title}</strong>
                    <small>
                      {["presentation" in item.metadata && item.metadata.presentation, time && clock(time)]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </Link>
                );
              })}
            </div>
          </section>
        )}
        {!!library.length && (
          <section className="wp-shelf">
            <header>
              <h2>From the Library</h2>
              <Link to="/library">Browse</Link>
            </header>
            <ul className="wp-home-library-grid">
              {library.map((entry) => (
                <li key={entry.id}>
                  <LibraryLink className="wp-home-library-card" id={entry.id} slug={entry.slug}>
                    <span className="wp-home-library-type">{entry.type}</span>
                    <span className="wp-home-library-title">
                      {entry.title}
                      <span aria-hidden>↗</span>
                    </span>
                    {entry.description && (
                      <span className="wp-home-library-description">{entry.description}</span>
                    )}
                  </LibraryLink>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <footer className="wp-wrap wp-home-information">
        <div className="wp-home-identity">
          <p>© {new Date().getUTCFullYear()} Wisnip</p>
          <InstagramLink />
        </div>
        <InformationLinks />
      </footer>
    </div>
  );
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
