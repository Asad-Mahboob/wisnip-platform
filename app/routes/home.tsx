import { editionPreview } from "../public/preview.server";
import { lazy, Suspense } from "react";
import { Await, data, Link } from "react-router";
import { catalogue, catalogueByIds, forClient, publicSession } from "../public/data.server";
import { siteOrigin, websiteJsonLd } from "../public/seo.server";
import { seoMeta } from "../public/seo";
import { loadTaxonomy } from "../public/flow.server";
import { artwork } from "../public/links";
import { Cards, Empty, LibraryLink, type PlaybackProgress } from "../public/ui";
import { usePlatform } from "./public/layout";
import { CardsSkeleton } from "../public/skeleton";
import type { Publication } from "../catalogue/published.server";
import type { Route } from "./+types/home";
import { PublicErrorPage } from "../public/error-page";
import { InformationLinks, InstagramLink } from "../public/information";

const Player = lazy(() => import("../public/player"));
const homeDescription = "Explore knowledge through immersive visual storytelling, interactive experiences and meaningful exploration. Discover Flows, Journeys and the Library on Wisnip.";

export const meta: Route.MetaFunction = ({ data }) => [
  ...seoMeta(data?.seo),
  ...(data?.verification ? [{ name: "google-site-verification", content: data.verification }] : []),
];

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  const origin = siteOrigin(request);
  const seo = { title: "Wisnip", documentTitle: "Wisnip — Explore Knowledge", description: homeDescription, url: origin + "/",
    jsonLd: [websiteJsonLd(origin, homeDescription)] };
  const verification = process.env.GOOGLE_SITE_VERIFICATION?.trim();
  if (!session)
    return {
      seo,
      verification,
      journeys: [],
      flows: [],
      library: [],
      watching: [],
      featured: null,
      taxonomy: [],
      progress: {} as Record<string, PlaybackProgress>,
    };
  const { supabase, user, headers } = session;
  const flows = catalogue(supabase, ["flow"], { limit: 4 });
  const library = catalogue(supabase, ["library"], {
    limit: 4,
    latest: true,
  }).then((entries) =>
    entries.flatMap(({ id, slug, metadata }) => {
      if (!("definition" in metadata)) return [];
      const description = metadata.description || metadata.definition;
      return [
        {
          id,
          slug,
          title: metadata.title,
          type: metadata.entryType,
          description:
            description.length > 140
              ? description.slice(0, 137).trimEnd() + "…"
              : description,
        },
      ];
    }),
  );
  void flows.catch(() => {});
  void library.catch(() => {});
  const [journeys, history, editions] = await Promise.all([
    catalogue(supabase, ["journey"], { limit: 5 }),
    user
      ? supabase
          .from("wisnip_watch_history")
          .select("entry_id,revision_id,seconds,completed,updated_at")
          .eq("user_id", user.id)
          .eq("completed", false)
          .order("updated_at", { ascending: false })
          .limit(8)
      : null,
    catalogue(supabase, ["edition"], { limit: 1 }),
  ]);
  const draft = new URL(request.url).searchParams.get("editionPreview");
  const edition = draft
    ? (await editionPreview(request, draft)).metadata
    : editions[0]?.metadata;
  const watchingIds = [...new Set((history?.data ?? []).map((row) => row.entry_id))];
  const [watching, featured] = await Promise.all([
    // One batched read instead of one catalogue call per history row.
    catalogueByIds(supabase, watchingIds, ["flow", "journey-item"]).then((rows) => {
      const byId = new Map(rows.map((row) => [row.id, row]));
      return watchingIds.flatMap((id) => byId.get(id) ?? []);
    }),
    edition && "journey" in edition
      ? catalogue(supabase, ["journey"], { entry: edition.journey })
      : [],
  ]);
  const watched = watching;
  const taxonomy = flows.then(async (featuredFlows) => {
    const ids = new Set(
      [...featuredFlows, ...watched].flatMap(({ metadata }) =>
        "summary" in metadata ? [metadata.subject, metadata.topic] : [],
      ),
    );
    ids.delete(null);
    return ids.size
      ? (await loadTaxonomy(supabase)).filter((item) => ids.has(item.id))
      : [];
  });
  void taxonomy.catch(() => {});
  const progress: Record<string, PlaybackProgress> = {};
  for (const row of history?.data ?? []) {
    const entry = watched.find((item) => item.id === row.entry_id);
    const revision =
      entry &&
      ("summary" in entry.metadata
        ? entry.metadata.summary?.revisionId
        : "production" in entry.metadata
          ? entry.metadata.production?.revisionId
          : undefined);
    if (!progress[row.entry_id] && revision === row.revision_id)
      progress[row.entry_id] = row;
  }
  return data(
    {
      seo,
      verification,
      journeys: journeys.map(forClient),
      flows,
      library,
      watching: watched.map(forClient),
      featured: featured[0] ?? journeys[0] ?? null,
      taxonomy,
      progress,
    },
    { headers },
  );
}
export default function Home({ loaderData }: Route.ComponentProps) {
  const { edition, preview, open } = usePlatform();
  const { featured, flows, journeys, library, watching, taxonomy, progress } =
    loaderData;
  const art =
    edition && "artwork" in edition.metadata ? edition.metadata.artwork : "";
  const image =
    (preview && art.startsWith("storage:")
      ? "/admin/catalogue-artwork?path=" + encodeURIComponent(art.slice(8))
      : edition && artwork(edition)) ||
    (featured && (artwork(featured, "banner") || artwork(featured)));
  const environment =
    edition && "environment" in edition.metadata
      ? edition.metadata.environment?.revisionId
      : null;
  return (
    <div className="wp-editorial">
      <div className="wp-environment" aria-hidden="true">
        {edition && environment && (
          <Suspense>
            <Player
              entry={edition.id}
              revision={environment}
              mode="background"
              active
            />
          </Suspense>
        )}
      </div>
      <div className="wp-wrap">
        <section className="wp-hero">
          {image && <img src={image} alt="" className="wp-cover" />}
          <div className="wp-hero-copy">
            {(edition || featured) && (
              <span className="wp-kicker">
                {edition?.metadata.title ?? "Featured Journey"}
              </span>
            )}
            <h1>{featured?.metadata.title ?? "A world worth exploring."}</h1>
            <p>
              {edition?.metadata.description ||
                featured?.metadata.description ||
                "Explore ideas through interactive stories, cinematic journeys and conversations."}
            </p>
            <div className="wp-hero-actions">
              <Link
                className="wp-button wp-primary"
                to={featured ? "/journeys/" + featured.slug : "/flow"}
              >
                {featured ? "Explore Journey" : "Start exploring"}
              </Link>
              <Link className="wp-hero-secondary" to={featured ? "/flow" : "/library"}>
                {featured ? "Watch a Flow" : "Browse the Library"}
              </Link>
            </div>
          </div>
        </section>
        {watching.length > 0 && (
          <section className="wp-shelf">
            <h2>Continue watching</h2>
            <Suspense
              fallback={<CardsSkeleton label="Loading watch history" />}
            >
              <Await
                resolve={taxonomy}
                errorElement={<Cards entries={watching} progress={progress} />}
              >
                {(items) => (
                  <Cards
                    entries={watching}
                    taxonomy={items}
                    progress={progress}
                  />
                )}
              </Await>
            </Suspense>
          </section>
        )}
        {(
          [
            [flows, "Featured Flows", "/flow"],
            // Journeys are resolved during server rendering, so an empty shelf
            // is omitted rather than announcing that nothing exists yet.
            ...(journeys.length ? [[journeys, "Journeys", "/journeys"] as const] : []),
          ] as const
        ).map(([entries, label, path]) => (
          <section className="wp-shelf" key={path}>
            <header>
              <h2>{label}</h2>
              <Link to={path}>Browse</Link>
            </header>
            <Suspense fallback={<CardsSkeleton label={"Loading " + label} />}>
              <Await
                resolve={entries}
                errorElement={<p role="alert">This shelf is unavailable.</p>}
              >
                {(items: Publication[]) =>
                  items.length ? (
                    path === "/flow" ? (
                      <Await
                        resolve={taxonomy}
                        errorElement={<Cards entries={items} />}
                      >
                        {(records) => (
                          <Cards entries={items} taxonomy={records} />
                        )}
                      </Await>
                    ) : (
                      <Cards entries={items} />
                    )
                  ) : (
                    <Empty>No published entries yet.</Empty>
                  )
                }
              </Await>
            </Suspense>
          </section>
        ))}
        <section className="wp-shelf">
          <header>
            <h2>From the Library</h2>
            <Link to="/library">Browse</Link>
          </header>
          <Suspense
            fallback={
              <ul className="wp-home-library-grid" role="status" aria-label="Loading Library">
                {[0, 1, 2, 3].map((item) => (
                  <li key={item} className="wp-home-library-card wp-home-library-placeholder" aria-hidden="true">
                    <i className="wp-skeleton-block" />
                    <i className="wp-skeleton-block" />
                  </li>
                ))}
              </ul>
            }
          >
            <Await
              resolve={library}
              errorElement={<p role="alert">The Library is unavailable.</p>}
            >
              {(items) =>
                items.length ? (
                  <ul className="wp-home-library-grid">
                    {items.map((entry) => (
                      <li key={entry.id}>
                        <LibraryLink
                          className="wp-home-library-card"
                          id={entry.id}
                          slug={entry.slug}
                        >
                          <span className="wp-home-library-type">
                            {entry.type}
                          </span>
                          <span className="wp-home-library-title">
                            {entry.title}
                            <span aria-hidden="true">↗</span>
                          </span>
                          {entry.description && (
                            <span className="wp-home-library-description">
                              {entry.description}
                            </span>
                          )}
                        </LibraryLink>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty>No published entries yet.</Empty>
                )
              }
            </Await>
          </Suspense>
        </section>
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
