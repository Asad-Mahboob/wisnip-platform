import { createElement, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { SaxesParser } from "saxes";
import type { LibraryDraft } from "../catalogue/model";
import type { Publication } from "../catalogue/published.server";
import { Skeleton } from "./skeleton";

type Connection = { id: string; kind: string; title: string };
type LibraryEntry = Publication & { connections?: Connection[] };
const mathElements = new Set(
  "math mrow mi mn mo mtext mfrac msqrt mroot msup msub msubsup munderover munder mover mtable mtr mtd mspace".split(" "),
);
const mathAttributes = new Set("display displaystyle mathvariant stretchy fence separator accent accentunder width".split(" "));

function math(source: string, key: number): ReactNode {
  const parser = new SaxesParser();
  const stack: { name: string; props: Record<string, string | number>; children: ReactNode[] }[] = [];
  let result: ReactNode;
  parser.on("opentag", ({ name, attributes }) => {
    if (!mathElements.has(name) || stack.length >= 32) throw new Error("Unsupported MathML");
    const props = Object.fromEntries(Object.entries(attributes).filter(([attr]) => mathAttributes.has(attr)));
    stack.push({ name, props, children: [] });
  });
  parser.on("text", value => stack.at(-1)?.children.push(value));
  parser.on("closetag", () => {
    const { name, props, children } = stack.pop()!;
    const parent = stack.at(-1);
    const element = createElement(name, { ...props, key: parent ? parent.children.length : key }, ...children);
    if (parent) parent.children.push(element);
    else result = element;
  });
  try {
    parser.write(source).close();
    return result ?? source;
  } catch {
    return source;
  }
}

function LibraryText({ text }: { text: string }) {
  return <div className="wp-prose wp-library-text">
    {text.split(/(<math(?:\s[^>]*)?>[\s\S]*?<\/math>)/g)
      .map((part, index) => index % 2 ? math(part, index) : part)}
  </div>;
}

function LibrarySections({ metadata, connections, open, close }: {
  metadata: LibraryDraft; connections: Connection[]; open: (id: string) => void; close: () => void;
}) {
  const [selected, select] = useState("definition");
  const prefix = useId();
  const { content } = metadata;
  const related = connections.filter(item => item.kind === "library");
  const appearances = connections.filter(item => item.kind === "flow" || item.kind === "journey");
  const sections: { id: string; label: string; render: () => ReactNode }[] = [
    { id: "definition", label: "Definition", render: () => <LibraryText text={metadata.body}/> },
  ];
  const { explanation, derivations, visualizations } = content ?? {};
  if (explanation) sections.push({ id: "explanation", label: "Detailed explanation",
    render: () => <LibraryText text={explanation}/> });
  for (const [id, label] of [["examples", "Examples"], ["formulas", "Formulas"]] as const) {
    const items = content?.[id];
    if (items?.length) sections.push({ id, label, render: () => <ul className="wp-library-content-list">
      {items.map((text, index) => <li key={index}><LibraryText text={text}/></li>)}
    </ul> });
  }
  if (derivations?.length) sections.push({ id: "derivations", label: "Derivations", render: () =>
    <div className="wp-library-content-list">{derivations.map((steps, index) =>
      <ol key={index}>{steps.map((step, position) => <li key={position}><LibraryText text={step}/></li>)}</ol>
    )}</div> });
  if (visualizations?.length) sections.push({ id: "visualizations", label: "Visualizations", render: () =>
    <div className="wp-library-content-list">{visualizations.map(({ url, description }, index) =>
      <figure key={index}>
        <img src={url} alt={description} loading="lazy" decoding="async" referrerPolicy="no-referrer"/>
      </figure>)}</div> });
  if (related.length) sections.push({ id: "related", label: "Related concepts", render: () =>
    <div className="wp-library-connections"><ul>{related.map(item => <li key={item.id}>
      <button type="button" onClick={() => open(item.id)}>{item.title}</button>
    </li>)}</ul></div> });
  const active = sections.find(section => section.id === selected) ?? sections[0];
  return <>
    {sections.length > 1 ? <>
      <div className="wp-library-tabs" role="tablist" aria-label="Library sections"
        onKeyDown={event => {
          const index = sections.indexOf(active);
          const end = sections.length - 1;
          const next = event.key === "Home" ? 0 : event.key === "End" ? end
            : event.key === "ArrowRight" ? (index + 1) % sections.length
            : event.key === "ArrowLeft" ? (index + end) % sections.length : null;
          if (next === null) return;
          event.preventDefault();
          select(sections[next].id);
          event.currentTarget.querySelectorAll("button")[next]?.focus();
        }}>
        {sections.map(({ id, label }) => <button key={id} type="button" role="tab"
          id={prefix + id} aria-selected={active.id === id} tabIndex={active.id === id ? 0 : -1}
          aria-controls={prefix + id + "-panel"} onClick={() => select(id)}>{label}</button>)}
      </div>
      {sections.map(section => <div key={section.id} id={prefix + section.id + "-panel"} role="tabpanel"
        tabIndex={0} aria-labelledby={prefix + section.id} hidden={section !== active}>
        {section === active && section.render()}
      </div>)}
    </> : active.render()}
    {appearances.length > 0 && <section className="wp-library-connections">
      <h4>Appears in</h4>
      <ul>{appearances.map(item => <li key={item.id}>
        <Link to={(item.kind === "flow" ? "/flow?entry=" : "/journeys/") + item.id} onClick={close}>
          {item.title} <small>{item.kind === "flow" ? "Flow" : "Journey"}</small>
        </Link>
      </li>)}</ul>
    </section>}
  </>;
}

export default function LibraryDetail({ id, close }: { id: string; close: () => void }) {
  const [history, setHistory] = useState([id]);
  const current = history.at(-1)!;
  const [cache, setCache] = useState(() => new Map<string, LibraryEntry>());
  const [failed, setFailed] = useState<string>();
  const title = useRef<HTMLHeadingElement>(null);
  const entry = cache.get(current);
  useEffect(() => {
    if (entry) return;
    const abort = new AbortController();
    fetch("/public-definition/" + encodeURIComponent(current), { signal: abort.signal })
      .then(response => { if (!response.ok) throw Error(); return response.json(); })
      .then((entry: LibraryEntry) => {
        if (abort.signal.aborted) return;
        setCache(previous => new Map(previous).set(current, entry));
      })
      .catch(() => { if (!abort.signal.aborted) setFailed(current); });
    return () => abort.abort();
  }, [current, entry]);
  useEffect(() => {
    if (title.current) {
      title.current.closest("dialog")?.scrollTo(0, 0);
      title.current.focus({ preventScroll: true });
    }
  }, [entry]);
  return <article className="wp-library-detail">
    {history.length > 1 && <button type="button" onClick={() => setHistory(history.slice(0, -1))}>← Back</button>}
    {entry && "body" in entry.metadata ? <>
      <header>
        <span className="wp-kicker">{entry.metadata.entryType}</span>
        <h3 ref={title} tabIndex={-1}>{entry.metadata.title}</h3>
      </header>
      <LibrarySections key={current} metadata={entry.metadata} connections={entry.connections ?? []} close={close}
        open={next => setHistory(previous => {
          const index = previous.indexOf(next);
          return index < 0 ? [...previous, next] : previous.slice(0, index + 1);
        })}/>
    </> : failed === current ? <p role="alert">This Library entry is unavailable.</p>
      : <Skeleton variant="text" label="Loading Library entry"/>}
  </article>;
}
