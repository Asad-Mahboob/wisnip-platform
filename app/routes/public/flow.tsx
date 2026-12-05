import { Skeleton } from "../../public/skeleton";
import { pageSize } from "../../public/pagination";
import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties } from "react";
import { Link, useFetcher, useLocation, useNavigation } from "react-router";
import { ChevronDown, Compass, Grid2X2, Shapes } from "lucide-react";
import type { Route } from "./+types/flow";
import { loadFlow } from "../../public/flow.server";
import type { Publication } from "../../catalogue/published.server";
import { Empty, Social } from "../../public/ui";
import { artwork } from "../../public/links";
import { Modal } from "./layout";
import type { loader as feedLoader } from "./flow-page";

export function loader({ request, context }: Route.LoaderArgs) { return loadFlow(request, true, context); }
const loadPlayer = () => import("../../public/player");
const Player = lazy(loadPlayer);

function trackReadiness(previous: ReadonlySet<string>, id: string, ready: boolean) {
  if (previous.has(id) === ready) return previous;
  const next = new Set(previous);
  if (ready) next.add(id);
  else next.delete(id);
  return next;
}

function subjectFor(topic?: Publication) {
  return topic && "subject" in topic.metadata ? topic.metadata.subject : null;
}

export default function Flow(props: Route.ComponentProps) {
  const location = useLocation();
  const { subject, topic, query } = props.loaderData.filter;
  return <Feed key={JSON.stringify([subject, topic, query, new URLSearchParams(location.search).get("entry")])} {...props}/>;
}

function Feed({ loaderData }: Route.ComponentProps) {
  const fetcher = useFetcher<typeof feedLoader>();
  const [extra, setExtra] = useState<Map<number, NonNullable<typeof fetcher.data>>>(new Map());
  const [last, setLast] = useState<typeof fetcher.data>();
  const [active, setActive] = useState<string | undefined>(loaderData.entries[0]?.id);
  const [exploring, setExploring] = useState<Publication | null>(null);
  const [desktop, setDesktop] = useState(false);
  const [desktopExploring, setDesktopExploring] = useState<string>();
  const [summaryReady, setSummaryReady] = useState<ReadonlySet<string>>(() => new Set());
  const [explorationReady, setExplorationReady] = useState<ReadonlySet<string>>(() => new Set());
  const [preparingFrom, setPreparingFrom] = useState<string>();
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigation = useNavigation();
  const topicMenu = useRef<HTMLDetailsElement>(null);
  const pages = [...extra.values()];
  const next = pages.at(-1) ?? loaderData;
  const entries = [...new Map([loaderData, ...pages].flatMap(page => page.entries).map(entry => [entry.id, entry])).values()];
  if (fetcher.data && fetcher.data !== last) {
    setLast(fetcher.data);
    setExtra(new Map(extra).set(fetcher.data.offset, fetcher.data));
  }
  const reactions = [...loaderData.reactions, ...pages.flatMap(page => page.reactions)];
  const { taxonomy, filter } = loaderData;
  const subjects = taxonomy.filter(record => record.kind === "subject");
  const topics = taxonomy.filter(record => record.kind === "topic");
  const selectedSubject = filter.subject ?? (filter.topic ? subjectFor(topics.find(topic => topic.id === filter.topic)) : null);

  useEffect(() => {
    const query = matchMedia("(min-width: 760px)");
    const change = () => { setDesktop(query.matches); if (query.matches) setExploring(null); else setDesktopExploring(undefined); };
    change();
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);

  useEffect(() => {
    if (entries.length) void loadPlayer().catch(() => {});
  }, [entries.length]);

  const anchor = active ?? preparingFrom;
  const anchorIndex = entries.findIndex(entry => entry.id === anchor);
  const upcoming = anchorIndex >= 0 ? entries[anchorIndex + 1]?.id : undefined;
  const prepareNext = !!anchor && preparingFrom === anchor;
  const currentReady = !!active && summaryReady.has(active);
  useEffect(() => {
    if (!active || !currentReady || matchMedia("(prefers-reduced-data: reduce)").matches) return;
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    if (connection?.saveData || connection?.effectiveType?.endsWith("2g")) return;
    const timer = setTimeout(() => setPreparingFrom(active), 400);
    return () => clearTimeout(timer);
  }, [active, currentReady]);

  const entryIds = entries.map(entry => entry.id).join(",");
  useEffect(() => {
    const visible = new Map<string, IntersectionObserverEntry>();
    const observer = new IntersectionObserver(changes => {
      changes.forEach(change => visible.set((change.target as HTMLElement).dataset.flowPlayer!, change));
      const best = [...visible].filter(([, entry]) => entry.intersectionRatio >= .51)
        .sort(([, a], [, b]) => b.intersectionRatio - a.intersectionRatio)[0]?.[0];
      setActive(best);
      setDesktopExploring(current => current === best ? current : undefined);

    }, { rootMargin: desktop ? "-64px 0px 0px" : "-64px 0px -64px", threshold: [0, .35, .51, .65, .8, 1] });
    list.current?.querySelectorAll("[data-flow-player]").forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [entryIds, desktop]);

  useEffect(() => {
    if (!next.more || fetcher.state !== "idle" || !sentinel.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      loadNext();
    }, { rootMargin: "0px 0px 650px" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [next.more, extra.size, fetcher.state, location.search]);

  function loadNext() {
    const params = new URLSearchParams(location.search);
    params.set("offset", String((extra.size + 1) * pageSize));
    void fetcher.load("/flow-page?" + params);
  }

  function filterUrl(subject?: string | null, topic?: string | null) {
    const params = new URLSearchParams(location.search);
    for (const key of ["subject", "topic", "entry", "offset"]) params.delete(key);
    if (subject) params.set("subject", subject);
    if (topic) params.set("topic", topic);
    const search = params.toString();
    return "/flow" + (search ? "?" + search : "");
  }

  function exploration(entry?: Publication, playbackActive = false, reveal = true) {
    const revision = entry && "exploration" in entry.metadata ? entry.metadata.exploration?.revisionId : null;
    if (!entry || !revision) return <p className="wp-flow-explore-empty">No exploration is available for this Flow.</p>;
    return <Suspense fallback={<Skeleton variant="exploration" label="Loading exploration"/>}>
      <Player key={entry.id + revision} entry={entry.id} revision={revision} mode="exploration" fitExploration active={playbackActive}
        onPlayIntent={desktop ? play => setDesktopExploring(current => play ? entry.id : current === entry.id ? undefined : current) : undefined}
        reveal={reveal} onPreparedChange={ready => setExplorationReady(current => trackReadiness(current, entry.id, ready))}/>
    </Suspense>;
  }

  function openExploration(entry: Publication) {
    setExploring(entry);
  }

  const availableTopics = topics.filter(topic => !selectedSubject || subjectFor(topic) === selectedSubject);
  const currentTopic = topics.find(topic => topic.id === filter.topic);
  const pending = navigation.location?.pathname === "/flow" ? new URLSearchParams(navigation.location.search) : null;
  const changingFeed = navigation.state === "loading" && !!pending &&
    navigation.location?.search !== location.search;
  const pendingSubject = pending
    ? pending.get("subject") ?? subjectFor(topics.find(topic => topic.id === pending.get("topic")))
    : selectedSubject;
  const carousel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = carousel.current;
    if (!strip) return;
    function wheel(event: WheelEvent) {
      if (!strip || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
      const atStart = strip.scrollLeft <= 0;
      const atEnd = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
      if ((event.deltaY < 0 && atStart) || (event.deltaY > 0 && atEnd)) return;
      event.preventDefault();
      strip.scrollLeft += event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1);
    }
    strip.addEventListener("wheel", wheel, { passive: false });
    return () => strip.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const strip = carousel.current;
    const selected = strip?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!strip || !selected) return;
    const bounds = strip.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.left < bounds.left) strip.scrollLeft += item.left - bounds.left - 4;
    if (item.right > bounds.right) strip.scrollLeft += item.right - bounds.right + 4;
  }, [pendingSubject]);

  return (
    <section className="wp-wrap wp-flow" aria-label="Flow">
      <header className="wp-flow-discovery">
        <nav
          className="wp-flow-subjects wp-flow-scrollbar"
          aria-label="Filter by subject"
          ref={carousel}
        >
          <Link
            to={filterUrl()}
            className="wp-subject-option"
            preventScrollReset
            aria-current={pendingSubject == null ? "true" : undefined}
          >
            <SubjectAvatar all />
            <span>All</span>
          </Link>
          {subjects.map((subject) => (
            <Link
              key={subject.id}
              className="wp-subject-option"
              to={filterUrl(subject.id)}
              preventScrollReset
              aria-current={pendingSubject === subject.id ? "true" : undefined}
            >
              <SubjectAvatar subject={subject} />
              <span>{subject.metadata.title}</span>
            </Link>
          ))}
        </nav>
        {availableTopics.length > 0 && (
          <details className="wp-flow-topics" ref={topicMenu}>
            <summary>
              <span>{currentTopic?.metadata.title ?? "Topics"}</span>
              <ChevronDown size={15} aria-hidden="true" />
            </summary>
            <nav
              className="wp-flow-topic-list wp-flow-scrollbar"
              aria-label="Filter by topic"
            >
              <Link
                to={filterUrl(selectedSubject)}
                aria-current={!filter.topic ? "true" : undefined}
                preventScrollReset
                onClick={() => {
                  if (topicMenu.current) topicMenu.current.open = false;
                }}
              >
                All topics
              </Link>
              {availableTopics.map((topic) => (
                <Link
                  key={topic.id}
                  to={filterUrl(selectedSubject, topic.id)}
                  preventScrollReset
                  aria-current={filter.topic === topic.id ? "true" : undefined}
                  onClick={() => {
                    if (topicMenu.current) topicMenu.current.open = false;
                  }}
                >
                  {topic.metadata.title}
                </Link>
              ))}
            </nav>
          </details>
        )}
      </header>
      {changingFeed && <div className="wp-flow-list"><Skeleton variant="flow-card" label="Loading filtered Flows"/></div>}
      <div hidden={changingFeed}>
      {!entries.length && (
        <Empty>No Flows are available for these filters.</Empty>
      )}
      {entries.length > 0 && (
        <div ref={list} className="wp-flow-list">
          {entries.map((entry) => {
            if (!("summary" in entry.metadata)) return null;
            const {
              summary,
              subject: subjectId,
              topic: topicId,
              exploration: associatedExploration,
            } = entry.metadata;
            const subject = subjects.find((record) => record.id === subjectId);
            const topic = topics.find((record) => record.id === topicId);
            const identity = (
              <>
                <SubjectAvatar subject={subject} />
                <span className="wp-flow-identity-text">
                  <strong>{subject?.metadata.title ?? "Uncategorized"}</strong>
                  {topic && <small>{topic.metadata.title}</small>}
                </span>
              </>
            );
            const image = artwork(entry);
            const isExploring = exploring?.id === entry.id;
            const isActive = active === entry.id;
            const isPreparing = prepareNext && upcoming === entry.id;
            const mounted = isActive || isPreparing || (active === undefined && anchor === entry.id);
            const reveal = !desktop || !summary?.revisionId || !associatedExploration?.revisionId ||
              (summaryReady.has(entry.id) && explorationReady.has(entry.id));
            return (
              <article className="wp-flow-row" key={entry.id}>
                <header className="wp-flow-book-header">
                  {subject ? (
                    <Link
                      className="wp-flow-identity"
                      to={filterUrl(subject.id)}
                    >
                      {identity}
                    </Link>
                  ) : (
                    <div className="wp-flow-identity">{identity}</div>
                  )}
                </header>
                <div className="wp-flow-pages">
                  <div className="wp-flow-frame" data-flow-player={entry.id}>
                    {image && <img alt="" src={image} loading={entry === entries[0] ? "eager" : "lazy"}
                      fetchPriority={entry === entries[0] ? "high" : undefined} />}
                    {!summary?.revisionId && !image && <p className="wp-player-status">Playback is unavailable.</p>}
                    {summary?.revisionId && !isActive && !image && <Skeleton variant="flow" label="Loading Flow"/>}
                    {mounted && summary?.revisionId && (
                      <div className="wp-flow-player-slot" style={{ visibility: isActive ? undefined : "hidden" }} inert={!isActive}>
                      <Suspense
                        fallback={
                          <Skeleton variant="flow" label="Loading Flow" />
                        }
                      >
                        <Player
                          entry={entry.id}
                          revision={summary.revisionId}
                          opening={loaderData.opening?.entry === entry.id &&
                            loaderData.opening.revision === summary.revisionId ? loaderData.opening.snapshot : undefined}
                          mode="flow"
                          active={isActive && !changingFeed && !exploring && desktopExploring !== entry.id && reveal}
                          reveal={reveal}
                          onPreparedChange={ready => setSummaryReady(current => trackReadiness(current, entry.id, ready))}
                        />
                      </Suspense>
                      </div>
                    )}
                  </div>
                  <div className="wp-flow-right-page">
                    <div
                      className="wp-exploration wp-flow-scrollbar"
                      role="region"
                      aria-label={"Exploration for " + entry.metadata.title}
                      tabIndex={0}
                    >
                      {desktop &&
                        (mounted || !associatedExploration ? (
                          <div style={{ visibility: isActive || !associatedExploration ? undefined : "hidden" }} inert={!isActive && !!associatedExploration}>
                            {exploration(entry, isActive && !changingFeed && reveal, reveal)}
                          </div>
                        ) : (
                          <Skeleton
                            variant="exploration"
                            label="Loading exploration"
                          />
                        ))}
                    </div>
                  </div>
                </div>
                <footer className="wp-flow-caption">
                  <h2>{entry.metadata.title}</h2>
                  <div className="wp-flow-actions">
                    <Social
                      id={entry.id}
                      reactions={reactions}
                      url={"/flow?entry=" + entry.id}
                      discussion={"/clusters?content=" + entry.id}
                    />
                    {associatedExploration && (
                      <button
                        className="wp-mobile"
                        onClick={() => openExploration(entry)}
                      >
                        <Compass size={18} strokeWidth={1.75} />
                        Explore
                      </button>
                    )}
                  </div>
                </footer>
                {!desktop && isExploring && (
                  <Modal
                    title={entry.metadata.title}
                    sheet
                    visible={isExploring}
                    close={() => setExploring(null)}
                  >
                    {exploration(entry, isExploring)}
                  </Modal>
                )}
              </article>
            );
          })}
          {next.more && (
            <div ref={sentinel} className="wp-flow-next">
              {fetcher.state === "idle" ? (
                <button onClick={loadNext}>Load more</button>
              ) : (
                <Skeleton variant="flow-card" label="Loading more Flows" />
              )}
            </div>
          )}
        </div>
      )}
      </div>
    </section>
  );
}

function SubjectAvatar({ subject, all = false }: { subject?: Publication; all?: boolean }) {
  const avatar = subject && "avatar" in subject.metadata ? subject.metadata.avatar : undefined;
  // Existing subject records carry their identity palette in their published SVG.
  const colour = avatar?.match(/(?:fill|stroke|stop-color)="(#[\da-f]{6}|#[\da-f]{3})"/i)?.[1];
  const style = colour ? { "--wp-subject-colour": colour } as CSSProperties : undefined;
  return <span className="wp-flow-avatar" aria-hidden="true" style={style}>
    {avatar ? <img src={"data:image/svg+xml," + encodeURIComponent(avatar)} alt=""/>
      : all ? <Grid2X2 size={18} strokeWidth={1.75}/> : <Shapes size={18} strokeWidth={1.75}/>}
  </span>;
}
