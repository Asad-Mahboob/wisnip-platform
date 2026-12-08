import { editionPreview } from "../public/preview.server";
import { lazy, Suspense } from "react";
import { Await, data, Link } from "react-router";
import { catalogue, publicSession } from "../public/data.server";
import { loadTaxonomy } from "../public/flow.server";
import { artwork } from "../public/links";
import { Cards, Empty, type PlaybackProgress } from "../public/ui";
import { usePlatform } from "./public/layout";
import { CardsSkeleton } from "../public/skeleton";
import type { Publication } from "../catalogue/published.server";
import type { Route } from "./+types/home";

const Player = lazy(() => import("../public/player"));
export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session)
    return {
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
    entries.flatMap(({ id, metadata }) => {
      if (!("definition" in metadata)) return [];
      const description = metadata.description || metadata.definition;
      return [
        {
          id,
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
  const [watching, featured] = await Promise.all([
    Promise.all(
      [...new Set((history?.data ?? []).map((row) => row.entry_id))].map(
        (entry) => catalogue(supabase, ["flow", "journey-item"], { entry }),
      ),
    ),
    edition && "journey" in edition
      ? catalogue(supabase, ["journey"], { entry: edition.journey })
      : [],
  ]);
  const watched = watching.flat();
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
      journeys,
      flows,
      library,
      watching: watched,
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
                "Discover science through interactive stories, cinematic journeys, and conversations."}
            </p>
            <Link
              className="wp-button wp-primary"
              to={featured ? "/journeys/" + featured.id : "/library"}
            >
              {featured ? "Explore Journey" : "Explore the Library"}
            </Link>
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
            [journeys, "Journeys", "/journeys"],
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
          <Suspense fallback={<p role="status">Loading Library…</p>}>
            <Await
              resolve={library}
              errorElement={<p role="alert">The Library is unavailable.</p>}
            >
              {(items) =>
                items.length ? (
                  <ul className="wp-home-library-grid">
                    {items.map((entry) => (
                      <li key={entry.id}>
                        <button
                          type="button"
                          className="wp-home-library-card"
                          onClick={() =>
                            open({ type: "library", id: entry.id })
                          }
                        >
                          <span className="wp-home-library-type">
                            {entry.type}
                          </span>
                          <span className="wp-home-library-title">
                            {entry.title}
                            <span aria-hidden="true">↗</span>
                          </span>
                          <span className="wp-home-library-description">
                            {entry.description}
                          </span>
                        </button>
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
    </div>
  );
}
