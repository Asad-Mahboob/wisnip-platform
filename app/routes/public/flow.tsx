import { FlowHost } from "../../public/flow-host";
import { productionUrl } from "../../public/links";
import { Skeleton } from "../../public/skeleton";
import { emptyHints, type DiscoveryHints } from "../../public/flow-history.browser";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link, useLocation, useNavigation } from "react-router";
import { Compass, ScrollText, SlidersHorizontal } from "lucide-react";
import type { Route } from "./+types/flow";
import { loadFlow, type FlowAbout } from "../../public/flow.server";
import type { Publication } from "../../catalogue/published.server";
import { Empty, Social, SubjectAvatar, TextBlocks } from "../../public/ui";
import { Modal, usePlatform } from "./layout";
import { seoMeta } from "../../public/seo";
import { PublicErrorPage } from "../../public/error-page";
import type { SafeArea } from "../../runtime/visual/viewport";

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
      if (!document.hidden) host.prepare(upcomingUrl);
    };
    const timer = setTimeout(() => {
      if (window.requestIdleCallback) idle = window.requestIdleCallback(prepare);
      else prepare();
    }, 1200);
    // A standby sandbox evaluates the whole visual runtime in a new realm. On capable desktops it
    // is created when the viewer starts to move through the feed (wheel, touch, keys or scroll),
    // not while they watch: during passive viewing it would only compete with the playing Flow
    // and its Exploration.
    const root = list.current;
    const capable = matchMedia("(pointer: fine)").matches && device.hardwareConcurrency >= 8 && (device.deviceMemory ?? 4) >= 8;
    const intent = () => {
      stopIntent();
      if (!document.hidden) host.warm();
    };
    const keyIntent = (event: KeyboardEvent) => {
      if (["ArrowDown", "ArrowUp", "PageDown", "PageUp", " ", "End", "Home"].includes(event.key)) intent();
    };
    const stopIntent = () => {
      root?.removeEventListener("wheel", intent);
      root?.removeEventListener("touchstart", intent);
      root?.removeEventListener("scroll", intent);
      window.removeEventListener("keydown", keyIntent);
    };
    if (capable && root) {
      root.addEventListener("wheel", intent, { passive: true });
      root.addEventListener("touchstart", intent, { passive: true });
      root.addEventListener("scroll", intent, { passive: true });
      window.addEventListener("keydown", keyIntent);
    }
    return () => {
      clearTimeout(timer);
      if (idle !== undefined) window.cancelIdleCallback(idle);
      stopIntent();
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
  // The overlays' footprint on the Summary, passed to responsive productions as their safe area.
  // Every row shares the same overlay geometry, so the first row is measured.
  const [safeArea, setSafeArea] = useState<SafeArea>();
  useEffect(() => {
    const root = list.current;
    if (!root) return;
    const measure = () => {
      const row = root.querySelector(".wp-flow-row");
      const frame = row?.querySelector(".wp-flow-frame")?.getBoundingClientRect();
      const meta = row?.querySelector(".wp-flow-meta")?.getBoundingClientRect();
      const caption = row?.querySelector(".wp-flow-caption")?.getBoundingClientRect();
      if (!frame || !meta || !caption || !frame.height) return;
      if (frame.width > 0) host.initialBox = { width: frame.width, height: frame.height };
      // The caption reserves its tallest state (two title lines on phones), so these insets are
      // the same for every Flow. The phone actions column is documented, not inset: it covers
      // only the right edge above the caption (docs/flow-playback/authoring.md).
      const next = { top: Math.max(0, Math.round(meta.bottom - frame.top)), right: 0,
        bottom: Math.max(0, Math.round(frame.bottom - caption.top)), left: 0 };
      setSafeArea(previous => previous && previous.top === next.top && previous.bottom === next.bottom ? previous : next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => observer.disconnect();
  }, [entryIds.length > 0, desktop, host]);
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
    if (bounds) setFilterAt({ anchor, x: button.right - bounds.left, y: button.bottom - bounds.top + 6 });
  }
  // The selector is non-modal: it closes on Escape (returning focus), on a press outside it, and when the active Flow changes.
  useEffect(() => {
    if (!filterAt) return;
    const selected = filterPanel.current?.querySelector<HTMLElement>('[aria-current="true"]');
    selected?.focus({ preventScroll: true });
    // Bring the selected subject into its row without scrolling anything else (the feed must not move).
    const row = selected?.parentElement;
    if (selected && row?.classList.contains("wp-flow-filter-subjects") && row.scrollWidth > row.clientWidth)
      row.scrollLeft = selected.offsetLeft - (row.clientWidth - selected.offsetWidth) / 2;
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
    const label = filterLabel + (shownTopic ? ", " + shownTopic.metadata.title : "");
    return <button type="button" className="wp-flow-filter" aria-haspopup="dialog" aria-expanded={enabled && !!filterAt}
      data-filtered={shownSubject || shownTopic ? "" : undefined} title={"Filter Flows · " + label}
      tabIndex={enabled ? undefined : -1} onClick={event => toggleFilter(event.currentTarget)}
      aria-label={"Choose subject and topic. Showing " + label}>
      <SlidersHorizontal size={18} strokeWidth={1.75} aria-hidden="true"/>
    </button>;
  }

  return (
    <section ref={wrap} className="wp-wrap wp-flow" aria-label="Flow">
      <h1 className="sr-only">{(pinned && entries.find(entry => entry.id === pinned)?.metadata.title) || "Flow"}</h1>
      {filterAt && <div ref={filterPanel} className="wp-flow-filter-panel" role="dialog" aria-label="Choose subject and topic"
        style={{ "--wp-filter-x": filterAt.x + "px", "--wp-filter-y": filterAt.y + "px" } as CSSProperties}>
        <div className="wp-flow-filter-section">
        <p className="wp-flow-filter-label" aria-hidden="true">Subject</p>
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
        </div>
        {availableTopics.length > 0 && (
          <div className="wp-flow-filter-section">
          <p className="wp-flow-filter-label" aria-hidden="true">{shownSubject ? shownSubject.metadata.title + " topics" : "Topics"}</p>
          <nav className="wp-flow-filter-topics" aria-label="Filter by topic">
            <Link to={filterUrl(selectedSubject)} preventScrollReset aria-current={!filter.topic ? "true" : undefined}
              onClick={() => setFilterAt(null)}>
              <SubjectAvatar all />
              <span>All topics</span>
            </Link>
            {availableTopics.map(topic => (
              <Link key={topic.id} to={filterUrl(selectedSubject, topic.id)} preventScrollReset
                aria-current={filter.topic === topic.id ? "true" : undefined} onClick={() => setFilterAt(null)}>
                <SubjectAvatar subject={topic} />
                <span>{topic.metadata.title}</span>
              </Link>
            ))}
          </nav>
          </div>
        )}
      </div>}
      {changingFeed && <div className="wp-flow-list"><Skeleton variant="flow-card" label="Loading filtered Flows"/></div>}
      <div hidden={changingFeed}>
      {!first && !failed && <Skeleton variant="flow-card" label="Loading Flows"/>}
      {!first && failed && <button onClick={loadNext}>Retry loading Flows</button>}
      {first && !entries.length && (
        <div className="wp-flow-empty">
          <div className="wp-flow-meta">
            <span className="wp-flow-identity"><SubjectAvatar subject={shownSubject} all={!shownSubject}/>
              <strong>{filterLabel}</strong>{shownTopic && <small>{shownTopic.metadata.title}</small>}</span>
            {filterButton()}
          </div>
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
            const subjectLabel = subject?.metadata.title ?? "Uncategorized";
            return (
              <article data-flow-row={entry.id} className="wp-flow-row" key={entry.id}
                // Marks a row with an Exploration (styling hook; the Explore button is phones-only).
                data-explore={associatedExploration ? "" : undefined}>
                <div className="wp-flow-stage"><div className="wp-flow-pages">
                  <div className="wp-flow-frame" data-flow-player={entry.id}>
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
                          safeArea={safeArea}
                          onPreparedChange={ready => markSettled(entry.id, ready)}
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
                  {/* Metadata overlays the surface; only its controls take input, so the visual and the
                      Exploration beneath stay interactive. */}
                  <header className="wp-flow-meta">
                    {subject ? (
                      <Link className="wp-flow-identity" to={filterUrl(subject.id)} tabIndex={isActive ? undefined : -1}>
                        <SubjectAvatar subject={subject} />
                        <span><strong>{subjectLabel}</strong>{topic && <small>{topic.metadata.title}</small>}</span>
                      </Link>
                    ) : (
                      <span className="wp-flow-identity"><SubjectAvatar subject={subject} />
                        <span><strong>{subjectLabel}</strong>{topic && <small>{topic.metadata.title}</small>}</span></span>
                    )}
                    {filterButton(isActive)}
                  </header>
                  <footer className="wp-flow-caption">
                    <h2 className="wp-flow-title"><Link className="wp-flow-title-link" to={"/flow/" + entry.slug}
                      tabIndex={isActive ? undefined : -1}>{entry.metadata.title}</Link></h2>
                    <div className="wp-flow-actions">
                      <Social
                        id={entry.id}
                        reactions={reactions}
                        url={"/flow/" + entry.slug}
                      />
                      {about?.id === entry.id && <FlowNotes about={about}/>}
                    </div>
                    {associatedExploration && (
                      <button
                        className="wp-mobile wp-flow-explore"
                        onClick={() => openExploration(entry)}
                      >
                        <Compass size={17} strokeWidth={1.75} />
                        Explore
                      </button>
                    )}
                  </footer>
                </div></div>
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
    <summary aria-label="Transcript and key ideas" title="Transcript"><ScrollText size={18} strokeWidth={1.75} aria-hidden="true"/></summary>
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
