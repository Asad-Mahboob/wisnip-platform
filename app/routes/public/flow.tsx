import { FlowHost } from "../../public/flow-host";
import { productionUrl } from "../../public/links";
import { Skeleton } from "../../public/skeleton";
import { emptyHints, type DiscoveryHints } from "../../public/flow-history.browser";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation, useNavigation } from "react-router";
import { ChevronDown, ChevronUp, Compass } from "lucide-react";
import type { Route } from "./+types/flow";
import { loadFlow, type FlowAbout } from "../../public/flow.server";
import type { Publication } from "../../catalogue/published.server";
import { Empty, Social, SubjectAvatar, TextBlocks } from "../../public/ui";
import { Modal, usePlatform } from "./layout";
import { seoMeta } from "../../public/seo";
import { PublicErrorPage } from "../../public/error-page";

export function loader({ request, context, params }: Route.LoaderArgs) {
  return loadFlow(request, true, context, undefined, (params as { slug?: string }).slug);
}
export const meta: Route.MetaFunction = ({ data }) => seoMeta(data?.seo);
const loadPlayer = () => import("../../public/player");
const Player = lazy(loadPlayer);
// Start fetching the player (which in turn starts the visual runtime chunks)
// as soon as the Flow route module loads, in parallel with the route's data,
// instead of after the feed has rendered.
if (typeof window !== "undefined") void loadPlayer().catch(() => {});

/** Summary frame ratios already learned in this document, so a revisited Flow keeps its shape. */
const summaryFormats = new Map<string, number>();

function frameRatio(width: number, height: number) {
  return Math.round(Math.min(2.5, Math.max(0.4, width / height)) * 1e4) / 1e4;
}

function subjectFor(topic?: Publication) {
  return topic && "subject" in topic.metadata ? topic.metadata.subject : null;
}

export default function Flow(props: Route.ComponentProps) {
  const location = useLocation();
  const { subject, topic, query } = props.loaderData.filter;
  const { user } = usePlatform();
  const search = new URLSearchParams(location.search);
  return <Feed key={JSON.stringify([user?.id, subject, topic, query, props.loaderData.pinned, search.get("t")])} {...props}/>;
}

function Feed({ loaderData }: Route.ComponentProps) {

  const { flowHistory, user, preview } = usePlatform();
  const [host] = useState(() => new FlowHost());
  useEffect(() => { if (loaderData.entries.length) host.warm(); }, [host]);
  useEffect(() => () => host.dispose(), [host]);
  const [initial] = useState(loaderData);
  const [pages, setPages] = useState(initial.needsLocal ? [] : [initial]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState<string | undefined>(initial.entries[0]?.id);
  const [exploring, setExploring] = useState<Publication | null>(null);
  const [lastExploration, setLastExploration] = useState<string>();
  const [desktop, setDesktop] = useState(false);
  const [desktopExploring, setDesktopExploring] = useState<string>();
  const [leftOpening, setLeftOpening] = useState(false);
  const [lastFocused, setLastFocused] = useState(active);
  const request = useRef<AbortController | null>(null);
  const hints = useRef<Promise<DiscoveryHints> | undefined>(undefined);
  const list = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const navigation = useNavigation();
  const [filterAt, setFilterAt] = useState<{ anchor: HTMLElement; x: number; y: number } | null>(null);
  const filterPanel = useRef<HTMLDivElement>(null);
  const wrap = useRef<HTMLElement>(null);
  const next = pages.at(-1);
  const first = pages[0];
  const entries = pages.flatMap(page => page.entries);
  const reactions = pages.flatMap(page => page.reactions);
  const { taxonomy, filter, about, pinned } = initial;

  function loadNext() {
    if (request.current || (next && !next.cursor)) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    const params = new URLSearchParams(location.search);
    params.delete("after");
    if (next?.cursor) params.set("after", JSON.stringify(next.cursor));
    void (async () => {
      const local = initial.needsLocal || initial.localHints
        ? await (hints.current ??= preview ? Promise.resolve(emptyHints) : flowHistory.hints())
        : emptyHints;
      const response = await fetch("/flow-page?" + params, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
        body: JSON.stringify({ owner: user?.id ?? null, hints: local }),
      });
      if (!response.ok) throw new Error("Flow page unavailable");
      const page: typeof initial = await response.json();
      if (!controller.signal.aborted) {
        setPages(current => {
          const seen = new Set(current.flatMap(previous => previous.entries.map(entry => entry.id)));
          return [...current, { ...page, entries: page.entries.filter(entry => !seen.has(entry.id)) }];
        });
        if (!next && page.entries.length) {
          setActive(page.entries[0].id);
          setLastFocused(page.entries[0].id);
        }
      }
    })().catch(() => {
      if (!controller.signal.aborted) setFailed(true);
    }).finally(() => {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    });
  }

  useEffect(() => {
    if (initial.needsLocal) loadNext();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);
  const { subjects, topics, taxonomyById } = useMemo(() => ({
    subjects: taxonomy.filter(record => record.kind === "subject"),
    topics: taxonomy.filter(record => record.kind === "topic"),
    taxonomyById: new Map(taxonomy.map(record => [record.id, record])),
  }), [taxonomy]);
  const selectedSubject = filter.subject ?? (filter.topic ? subjectFor(taxonomyById.get(filter.topic)) : null);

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

  const anchorIndex = entries.findIndex(entry => entry.id === (active ?? lastFocused));
  const [settled, setSettled] = useState<string>();
  const [ratios, setRatios] = useState<Record<string, number>>(() => {
    if (initial.format) summaryFormats.set(initial.format.key, frameRatio(initial.format.width, initial.format.height));
    return Object.fromEntries(summaryFormats);
  });
  const recordFormat = useCallback((key: string, width: number, height: number) => {
    if (!(width > 0 && height > 0)) return;
    const ratio = frameRatio(width, height);
    summaryFormats.set(key, ratio);
    setRatios(current => current[key] === ratio ? current : { ...current, [key]: ratio });
  }, []);
  const markSettled = useCallback((id: string, ready: boolean) => {
    setSettled(previous => ready ? id : previous === id ? undefined : previous);
  }, []);
  const upcoming = entries[anchorIndex + 1];
  const revision = upcoming && "summary" in upcoming.metadata ? upcoming.metadata.summary?.revisionId : null;
  const upcomingUrl = revision ? productionUrl(upcoming.id, revision) : undefined;
  useEffect(() => {
    if (!active || active !== settled || !upcomingUrl || exploring || preview) return;
    const device = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean; effectiveType?: string } };
    if (device.connection?.saveData || /2g|3g/.test(device.connection?.effectiveType ?? "") ||
        (device.deviceMemory ?? 8) < 4 || device.hardwareConcurrency < 4) return;
    // Wait for a quiet interval after the opening frame and narration startup.
    let idle: number | undefined;
    const prepare = () => {
      if (document.hidden) return;
      host.prepare(upcomingUrl);
      if (matchMedia("(pointer: fine)").matches && device.hardwareConcurrency >= 8 && (device.deviceMemory ?? 4) >= 8) host.warm();
    };
    const timer = setTimeout(() => {
      if (window.requestIdleCallback) idle = window.requestIdleCallback(prepare);
      else prepare();
    }, 1200);
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
    };
  }, [active, settled, upcomingUrl, exploring, preview, host]);

  function advance(delta: number) {
    const root = list.current;
    if (!root || exploring) return;
    const row = root.querySelectorAll<HTMLElement>(".wp-flow-row")[anchorIndex + delta];
    row?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }
  useEffect(() => {
    const navigate = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          document.querySelector("dialog[open]") ||
          (event.target instanceof Element && event.target.closest("input,button,textarea,select,summary,a,[contenteditable],.wp-exploration"))) return;
      const delta = ["ArrowDown", "PageDown"].includes(event.key) ? 1 : ["ArrowUp", "PageUp"].includes(event.key) ? -1 : 0;
      if (delta) { event.preventDefault(); advance(delta); }
    };
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [anchorIndex, exploring]);

  const entryIds = entries.map(entry => entry.id).join(",");
  useEffect(() => {
    const visible = new Map<string, IntersectionObserverEntry>();
    const observer = new IntersectionObserver(changes => {
      changes.forEach(change => visible.set((change.target as HTMLElement).dataset.flowRow!, change));
      let best: string | undefined;
      let ratio = 0;
      for (const [id, entry] of visible) {
        if (entry.intersectionRatio < .51 || entry.intersectionRatio <= ratio) continue;
        best = id;
        ratio = entry.intersectionRatio;
      }
      setActive(best);
      if (best) {
        setLastFocused(best);
        if (best !== entries[0]?.id) setLeftOpening(true);
        setDesktopExploring(previous => previous === best ? previous : undefined);
      }
    }, { root: list.current, threshold: [0, .35, .51, .65, .8, 1] });
    list.current?.querySelectorAll("[data-flow-row]").forEach(node => observer.observe(node));
    return () => observer.disconnect();
  }, [entryIds, desktop]);

  useEffect(() => {
    if (!next?.cursor || loading || failed || !sentinel.current) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      loadNext();
    }, { root: list.current, rootMargin: "0px 0px 125%" });
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [next, loading, failed, location.search]);

  function filterUrl(subject?: string | null, topic?: string | null) {
    const params = new URLSearchParams(location.search);
    for (const key of ["subject", "topic", "entry", "offset"]) params.delete(key);
    if (subject) params.set("subject", subject);
    if (topic) params.set("topic", topic);
    const search = params.toString();
    return "/flow" + (search ? "?" + search : "");
  }

  function exploration(entry?: Publication, playbackActive = false) {
    const revision = entry && "exploration" in entry.metadata ? entry.metadata.exploration?.revisionId : null;
    if (!entry || !revision) return <p className="wp-flow-explore-empty">No exploration is available for this Flow.</p>;
    return <Suspense fallback={<Skeleton variant="exploration" label="Loading exploration"/>}>
      <Player runtimeSource={host.runtimeSource} key={entry.id + revision} entry={entry.id} revision={revision} mode="exploration" fitExploration inheritTheme active={playbackActive}
        playbackEnabled={!desktop || desktopExploring === entry.id}
        onPlayIntent={desktop ? play => setDesktopExploring(current => play ? entry.id : current === entry.id ? undefined : current) : undefined}/>
    </Suspense>;
  }

  function openExploration(entry: Publication) {
    setLastExploration(entry.id);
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
  const shownSubject = pendingSubject ? taxonomyById.get(pendingSubject) : undefined;
  const shownTopic = pending ? topics.find(topic => topic.id === pending.get("topic")) : currentTopic;
  const filterLabel = shownSubject?.metadata.title ?? "All subjects";

  function toggleFilter(anchor: HTMLElement) {
    if (filterAt) { setFilterAt(null); return; }
    const bounds = wrap.current?.getBoundingClientRect();
    const button = anchor.getBoundingClientRect();
    if (bounds) setFilterAt({ anchor, x: button.left - bounds.left, y: button.bottom - bounds.top + 6 });
  }
  // The selector is non-modal: it closes on Escape (returning focus), on a press outside it, and when the active Flow changes.
  useEffect(() => {
    if (!filterAt) return;
    filterPanel.current?.querySelector<HTMLElement>('[aria-current="true"]')?.focus({ preventScroll: true });
    function press(event: PointerEvent) {
      const target = event.target as Node;
      if (!filterPanel.current?.contains(target) && !filterAt?.anchor.contains(target)) setFilterAt(null);
    }
    function key(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setFilterAt(null);
      filterAt?.anchor.focus();
    }
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", key);
    };
  }, [filterAt]);
  useEffect(() => { setFilterAt(null); }, [active]);

  function filterButton(enabled = true) {
    return <button type="button" className="wp-flow-filter" aria-haspopup="dialog" aria-expanded={enabled && !!filterAt}
      tabIndex={enabled ? undefined : -1} onClick={event => toggleFilter(event.currentTarget)}
      aria-label={"Choose subject and topic. Showing " + filterLabel + (shownTopic ? ", " + shownTopic.metadata.title : "")}>
      <SubjectAvatar subject={shownSubject} all={!shownSubject}/>
      <span>{filterLabel}</span>
      {shownTopic && <small>{shownTopic.metadata.title}</small>}
      <ChevronDown size={14} strokeWidth={2} aria-hidden="true"/>
    </button>;
  }

  return (
    <section ref={wrap} className="wp-wrap wp-flow" aria-label="Flow">
      <h1 className="sr-only">{(pinned && entries.find(entry => entry.id === pinned)?.metadata.title) || "Flow"}</h1>
      {filterAt && <div ref={filterPanel} className="wp-flow-filter-panel" role="dialog" aria-label="Choose subject and topic"
        style={{ "--wp-filter-x": filterAt.x + "px", "--wp-filter-y": filterAt.y + "px" } as CSSProperties}>
        <nav className="wp-flow-filter-subjects" aria-label="Filter by subject">
          <Link to={filterUrl()} className="wp-subject-option" preventScrollReset
            aria-current={pendingSubject == null ? "true" : undefined} onClick={() => setFilterAt(null)}>
            <SubjectAvatar all />
            <span>All</span>
          </Link>
          {subjects.map(subject => (
            <Link key={subject.id} className="wp-subject-option" to={filterUrl(subject.id)} preventScrollReset
              aria-current={pendingSubject === subject.id ? "true" : undefined} onClick={() => setFilterAt(null)}>
              <SubjectAvatar subject={subject} />
              <span>{subject.metadata.title}</span>
            </Link>
          ))}
        </nav>
        {availableTopics.length > 0 && (
          <nav className="wp-flow-filter-topics" aria-label="Filter by topic">
            <Link to={filterUrl(selectedSubject)} preventScrollReset aria-current={!filter.topic ? "true" : undefined}
              onClick={() => setFilterAt(null)}>
              <SubjectAvatar all />
              All topics
            </Link>
            {availableTopics.map(topic => (
              <Link key={topic.id} to={filterUrl(selectedSubject, topic.id)} preventScrollReset
                aria-current={filter.topic === topic.id ? "true" : undefined} onClick={() => setFilterAt(null)}>
                <SubjectAvatar subject={topic} />
                {topic.metadata.title}
              </Link>
            ))}
          </nav>
        )}
      </div>}
      {changingFeed && <div className="wp-flow-list"><Skeleton variant="flow-card" label="Loading filtered Flows"/></div>}
      <div hidden={changingFeed}>
      {!first && !failed && <Skeleton variant="flow-card" label="Loading Flows"/>}
      {!first && failed && <button onClick={loadNext}>Retry loading Flows</button>}
      {first && !entries.length && (
        <div className="wp-flow-empty">
          {filterButton()}
          <Empty>No Flows are available for these filters.</Empty>
        </div>
      )}
      {entries.length > 0 && (
        <div ref={list} className="wp-flow-list">
          {entries.map((entry, index) => {
            if (!("summary" in entry.metadata)) return null;
            const {
              summary,
              subject: subjectId,
              topic: topicId,
              exploration: associatedExploration,
            } = entry.metadata;
            const subject = subjectId ? taxonomyById.get(subjectId) : undefined;
            const topic = topicId ? taxonomyById.get(topicId) : undefined;
            const isExploring = exploring?.id === entry.id;
            const isActive = active === entry.id;
            const mounted = index === anchorIndex;
            const explorationReady = settled === entry.id || !summary?.revisionId;
            const format = summary?.revisionId ? ratios[entry.id + ":" + summary.revisionId] : undefined;
            const subjectLabel = subject?.metadata.title ?? "Uncategorized";
            return (
              <article data-flow-row={entry.id} className="wp-flow-row" key={entry.id}
                style={format ? { "--wp-flow-ar": format } as CSSProperties : undefined}>
                <div className="wp-flow-stage"><div className="wp-flow-pages">
                  <div className="wp-flow-frame" data-flow-player={entry.id}>
                    {filterButton(isActive)}
                    {!summary?.revisionId && <p className="wp-player-status">Playback is unavailable.</p>}
                    {mounted && summary?.revisionId && (
                      <div className="wp-flow-player-slot" inert={!isActive}>
                      <Suspense
                        fallback={
                          <Skeleton variant="flow" label="Loading Flow" />
                        }
                      >
                        <Player host={host}
                          entry={entry.id}
                          revision={summary.revisionId}
                          opening={first?.opening?.entry === entry.id &&
                            first.opening.revision === summary.revisionId ? first.opening.snapshot : undefined}
                          start={!leftOpening && entry === entries[0] ? first?.start ?? 0 : 0}
                          mode="flow"
                          onPreparedChange={ready => markSettled(entry.id, ready)}
                          onFormat={(width, height) => recordFormat(entry.id + ":" + summary.revisionId, width, height)}
                          active={isActive && !changingFeed && !exploring && desktopExploring !== entry.id}
                        />
                      </Suspense>
                      </div>
                    )}
                  </div>
                  <div className="wp-flow-right-page" data-wisnip-theme-surface="">
                    <div
                      className="wp-exploration wp-flow-scrollbar"
                      role="region"
                      aria-label={"Exploration for " + entry.metadata.title}
                      tabIndex={0}
                    >
                      {desktop &&
                        ((mounted && explorationReady) || !associatedExploration ? (
                          <div inert={!isActive && !!associatedExploration}>
                            {exploration(entry, isActive && !changingFeed)}
                          </div>
                        ) : mounted ? <Skeleton variant="exploration" label="Loading exploration"/> : null)}
                    </div>
                  </div>
                </div></div>
                <footer className="wp-flow-caption">
                  <div className="wp-flow-byline">
                    <SubjectAvatar subject={subject} />
                    <div className="wp-flow-heading">
                      <h2><Link className="wp-flow-title-link" to={"/flow/" + entry.slug}>{entry.metadata.title}</Link></h2>
                      {subject ? (
                        <Link className="wp-flow-identity" to={filterUrl(subject.id)}>
                          <strong>{subjectLabel}</strong>{topic && <small>{topic.metadata.title}</small>}
                        </Link>
                      ) : (
                        <span className="wp-flow-identity"><strong>{subjectLabel}</strong>{topic && <small>{topic.metadata.title}</small>}</span>
                      )}
                    </div>
                  </div>
                  <div className="wp-flow-actions">
                    <Social
                      id={entry.id}
                      reactions={reactions}
                      url={"/flow/" + entry.slug}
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
                  {about?.id === entry.id && <FlowNotes about={about}/>}
                </footer>
                {index < entries.length - 1 && <button className="wp-flow-advance" aria-label="Next Flow" onClick={event => { event.currentTarget.blur(); advance(1); }}><ChevronUp size={16}/></button>}
                {!desktop && (isExploring || mounted && lastExploration === entry.id) && (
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
          {next?.cursor && (
            <div ref={sentinel} className="wp-flow-next">
              {!loading ? (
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

/**
 * Text equivalent of the narrated Summary and the explorable model, rendered
 * on the server so the explanation is accessible without audio or WebGL and
 * discoverable by search engines. It is collapsed by default to keep the
 * content-first layout.
 */
function FlowNotes({ about }: { about: FlowAbout }) {
  if (!about.transcript.length && !about.notes.length && !about.concepts.length) return null;
  return <details className="wp-flow-notes">
    <summary>Transcript<span className="sr-only"> and key ideas</span></summary>
    <div className="wp-flow-notes-body">
      {about.transcript.length > 0 && <section aria-label="Narration transcript">
        <h3>Narration</h3>
        {about.transcript.map((line, index) => <p key={index}>{line}</p>)}
      </section>}
      {about.notes.length > 0 && <section aria-label="Exploration notes">
        <h3>Explore further</h3>
        <TextBlocks blocks={about.notes}/>
      </section>}
      {about.concepts.length > 0 && <nav aria-label="Key concepts">
        <h3>Key concepts</h3>
        <ul className="wp-concept-links">{about.concepts.map(concept =>
          <li key={concept.slug}><Link to={"/library/" + concept.slug}>{concept.title}</Link></li>)}</ul>
      </nav>}
    </div>
  </details>;
}

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
