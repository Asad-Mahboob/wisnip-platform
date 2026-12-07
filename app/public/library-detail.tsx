import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import type { Publication } from "../catalogue/published.server";
import Player from "./player";
import { Skeleton } from "./skeleton";

type Connection = { id: string; kind: string; title: string };
type LibraryEntry = Publication & { connections?: Connection[] };

export default function LibraryDetail({ id, close }: { id: string; close: () => void }) {
  const [history, setHistory] = useState([id]);
  const current = history.at(-1)!;
  const [cache, setCache] = useState(() => new Map<string, LibraryEntry>());
  const [failed, setFailed] = useState<string>();
  const title = useRef<HTMLHeadingElement>(null);
  const entry = cache.get(current);
  const open = useCallback((next: string) => setHistory(previous => {
    const index = previous.indexOf(next);
    return index < 0 ? [...previous, next] : previous.slice(0, index + 1);
  }), []);

  useEffect(() => {
    if (entry) return;
    const abort = new AbortController();
    fetch("/public-definition/" + encodeURIComponent(current), { signal: abort.signal })
      .then(response => {
        if (!response.ok) throw new Error("Library entry unavailable");
        return response.json();
      })
      .then((value: LibraryEntry) => {
        if (!abort.signal.aborted) {
          setCache(previous => new Map(previous).set(current, value));
          setFailed(previous => previous === current ? undefined : previous);
        }
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(current); });
    return () => abort.abort();
  }, [current, entry]);
  useEffect(() => {
    title.current?.closest("dialog")?.scrollTo(0, 0);
    title.current?.focus({ preventScroll: true });
  }, [entry]);

  const metadata = entry && "libraryProduction" in entry.metadata ? entry.metadata : null;
  const revision = metadata?.libraryProduction?.revisionId;
  const related = entry?.connections?.filter(item => item.kind === "library") ?? [];
  const appearances = entry?.connections?.filter(item => item.kind === "flow" || item.kind === "journey") ?? [];

  return <article className="wp-library-detail">
    {history.length > 1 && <button type="button" onClick={() => setHistory(previous => previous.slice(0, -1))}>← Back</button>}
    {metadata ? <>
      <header>
        <span className="wp-kicker">{metadata.entryType}</span>
        <h3 ref={title} tabIndex={-1}>{metadata.title}</h3>
      </header>
      {revision
        ? <Player key={current + "-" + revision} entry={current} revision={revision} active mode="exploration" fitExploration onLibrary={open}/>
        : <p role="status">The Library production is unavailable.</p>}
      {related.length > 0 && <section className="wp-library-connections">
        <h4>Related entries</h4>
        <ul>{related.map(item => <li key={item.id}>
          <button type="button" onClick={() => open(item.id)}>{item.title}</button>
        </li>)}</ul>
      </section>}
      {appearances.length > 0 && <section className="wp-library-connections">
        <h4>Appears in</h4>
        <ul>{appearances.map(item => <li key={item.id}>
          <Link to={(item.kind === "flow" ? "/flow?entry=" : "/journeys/") + item.id} onClick={close}>
            {item.title} <small>{item.kind === "flow" ? "Flow" : "Journey"}</small>
          </Link>
        </li>)}</ul>
      </section>}
    </> : failed === current ? <p role="alert">This Library entry is unavailable.</p>
      : <Skeleton variant="text" label="Loading Library entry"/>}
  </article>;
}
