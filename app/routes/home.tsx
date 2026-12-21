import { editionPreview } from "../public/preview.server";
import { useEffect, useState } from "react";
import { data, Link } from "react-router";
import { catalogue, catalogueByIds, forClient, publicSession } from "../public/data.server";
import { siteOrigin, websiteJsonLd } from "../public/seo.server";
import { seoMeta } from "../public/seo";
import { Play, ChevronRight } from "lucide-react";
import lengths from "../public/home-durations.json";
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
  const [journeys, history, editionRecord, featuredFlows, books, episodes] = await Promise.all([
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
    catalogue(supabase, ["journey-item"], { limit: 24 }),
  ]);
  const edition = editionRecord?.metadata;
  const known = [...featuredFlows, ...episodes];
  const rows = history?.data ?? [];
  const missing = rows.map((row) => row.entry_id).filter((id) => !known.some((entry) => entry.id === id));
  const entries = [
    ...known,
    ...(await catalogueByIds(supabase, [...new Set(missing)], ["flow", "journey-item"])),
  ];
  const selected = edition && "journey" in edition ? edition.journey : null;
  const ids = new Set([
    selected,
    ...featuredFlows.flatMap(({ metadata }) =>
      "summary" in metadata ? [metadata.subject, metadata.topic] : [],
    ),
    ...entries.filter((item) => rows.some((row) => row.entry_id === item.id)).map((item) => item.parentId),
  ]);

  const extra = await catalogueByIds(
    supabase,
    [...ids].filter((id): id is string => !!id && !journeys.some((item) => item.id === id)),
    ["subject", "topic", "journey"],
  );
  const parents = [...journeys, ...extra.filter((item) => item.kind === "journey")];
  const featured = parents.find((item) => item.id === selected) ?? journeys[0];
  return data(
    {
      seo,
      verification,
      guest: !user,
      journeys: journeys.filter((item) => item !== featured).map(forClient),
      featured: featured ? forClient(featured) : null,
      flows: featuredFlows.map(forClient),
      library: books,
      taxonomy: extra.filter((item) => item.kind !== "journey").map(forClient),
      entries: [
        ...entries.filter(
          (item) =>
            missing.includes(item.id) ||
            (item.kind === "journey-item" && parents.some((parent) => parent.id === item.parentId)),
        ),
        ...extra.filter((item) => item.kind === "journey" && item !== featured),
      ].map(forClient),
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

function duration(item?: Publication) {
  return (lengths as Record<string, number>)[revision(item) ?? ""];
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
  if (globalThis.indexedDB) {
    for (const row of await flowHistory.records()) {
      if (row.completed || !records.has(row.entry)) records.set(row.entry, row);
    }
  }
  return [...records.values()]
    .filter((row) => !row.completed && row.seconds > 0 && row.seconds <= 86400)
    .slice(0, 8);
}

function Cover({ src, hero = false }: { src?: string; hero?: boolean }) {
  const [failed, setFailed] = useState("");
  if (!src || failed === src) return null;
  const local = src.startsWith("/public-artwork/");
  return (
    <img
      alt=""
      src={local ? src + "&w=" + (hero ? 1280 : 480) : src}
      srcSet={
        local ? [480, 800, 1280, 1920].map((w) => src + "&w=" + w + " " + w + "w").join(", ") : undefined
      }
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
  const [local, setLocal] = useState<{ rows: FlowRecord[]; extra: Publication[] }>();
  useEffect(() => {
    if (!guest) return;
    const controller = new AbortController();
    void guestHistory(flowHistory)
      .then(async (rows) => {
        const query = new URLSearchParams();
        for (const row of rows) {
          if (![...flows, ...entries].some((item) => item.id === row.entry)) query.append("id", row.entry);
        }
        if (!rows.length) return;
        let extra: Publication[] = [];
        if (query.size) {
          try {
            const result = await fetch("/home-history?" + query, { signal: controller.signal });
            if (result.ok) extra = await result.json();
          } catch {
            /* Keep the entries already supplied by the loader. */
          }
        }
        if (!controller.signal.aborted) setLocal({ rows, extra });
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
  const length = first && duration(first);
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
                const time = duration(movie(item));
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
