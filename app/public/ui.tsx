import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Form, Link, useFetcher } from "react-router";
import { Bookmark, Heart, MessageCircle, Share2 } from "lucide-react";
import type { Publication } from "../catalogue/published.server";
import { usePlatform } from "../routes/public/layout";
import { artwork } from "./links";

export function Heading({ label, title, children }: { label?: string; title: string; children?: ReactNode }) {
  return <header className="wp-heading">{label && <span className="wp-kicker">{label}</span>}<h1>{title}</h1>{children}</header>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="wp-empty">{children}</p>; }

export function Cards({ entries, posters = false }: { entries: Publication[]; posters?: boolean }) {
  const { open } = usePlatform();
  return <div className={posters ? "wp-grid wp-posters" : "wp-grid"}>{entries.map(entry => {
    const image = artwork(entry);
    const body = <>{image ? <img src={image} alt="" loading="lazy"/> : <div className="wp-art-placeholder" aria-hidden="true"/>}
      <div className="wp-card-caption"><span className="wp-kicker">{entry.kind === "library" && "entryType" in entry.metadata ?
        entry.metadata.entryType : entry.kind}</span><h3>{entry.metadata.title}</h3></div></>;
    return entry.kind === "library"
      ? <button className="wp-card" key={entry.id} onClick={() => open({ type: "library", id: entry.id })}>{body}</button>
      : <Link className="wp-card" key={entry.id} to={entry.kind === "flow" ? "/flow?entry=" + entry.id :
        "/journeys/" + (entry.parentId ?? entry.id) + (entry.parentId ? "?episode=" + entry.id : "")}>{body}</Link>;
  })}</div>;
}

export function Filters({ taxonomy, query, subject, topic, search = false, extra }: {
  taxonomy: Publication[]; query?: string; subject?: string; topic?: string; search?: boolean; extra?: ReactNode;
}) {
  return <Form className="wp-filters" method="get">
    {extra}
    {search && <input type="search" name="q" aria-label="Search Library" placeholder="Search concepts, terms and topics" defaultValue={query}/>}
    <select name="subject" aria-label="Subject" defaultValue={subject ?? ""}>
      <option value="">All subjects</option>{taxonomy.filter(entry => entry.kind === "subject").map(entry =>
        <option value={entry.id} key={entry.id}>{entry.metadata.title}</option>)}
    </select>
    <select name="topic" aria-label="Topic" defaultValue={topic ?? ""}>
      <option value="">All topics</option>{taxonomy.filter(entry => entry.kind === "topic").map(entry =>
        <option value={entry.id} key={entry.id}>{entry.metadata.title}</option>)}
    </select>
    <button type="submit">{search ? "Search" : "Apply filters"}</button>
  </Form>;
}

export type Reaction = { target: string; action: "like" | "save" };
export function Social({ id, reactions, url, discussion, likes }: {
  id: string; reactions: Reaction[]; url: string; discussion?: string; likes?: number;
}) {
  const { user, open } = usePlatform();
  const submit = useFetcher<{ error?: string }>();
  const [share, setShare] = useState("");
  const active = (action: Reaction["action"]) => reactions.some(item => item.target === id && item.action === action);
  function change(intent: Reaction["action"]) {
    if (!user) return open({ type: "auth", reason: intent === "like" ? "Sign in to like this content." : "Sign in to save this to your profile." });
    submit.submit({ intent, target: id, remove: active(intent) ? "on" : "" }, { method: "post", action: "/public-action" });
  }
  async function shareLink() {
    const link = new URL(url, window.location.origin).href;
    try {
      if (navigator.share) await navigator.share({ url: link });
      else { await navigator.clipboard.writeText(link); setShare("Link copied"); }
    } catch (error) {
      if ((error as Error).name !== "AbortError") open({ type: "panel", title: "Share", body: <input aria-label="Share link" readOnly value={link} onFocus={event => event.target.select()}/> });
    }
  }
  return <div className="wp-social">
    <button type="button" aria-pressed={active("like")} onClick={() => change("like")} disabled={submit.state !== "idle"} aria-label="Like"><Heart size={18} strokeWidth={1.75}/>{likes !== undefined && <span>{likes}</span>}</button>
    <button type="button" aria-pressed={active("save")} onClick={() => change("save")} disabled={submit.state !== "idle"} aria-label="Save"><Bookmark size={18} strokeWidth={1.75}/></button>
    {discussion && <Link aria-label="Discuss" to={discussion}><MessageCircle size={18} strokeWidth={1.75}/></Link>}
    <button type="button" aria-label="Share" onClick={() => void shareLink()}><Share2 size={18} strokeWidth={1.75}/></button>
    {share && <span role="status">{share}</span>}{submit.data?.error && <span role="alert">{submit.data.error}</span>}
  </div>;
}

export function Composer({ parent, content, taxonomy = [], timestamp = false }: {
  parent?: string; content?: string; taxonomy?: Publication[]; timestamp?: boolean;
}) {
  const { user, open } = usePlatform();
  const submit = useFetcher<{ ok?: boolean; error?: string }>();
  const [body, setBody] = useState("");
  const [image, setImage] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const draftKey = "wisnip-composer-" + (parent ?? content ?? "clusters");
  useEffect(() => {
    const saved = sessionStorage.getItem(draftKey);
    if (saved) {
      const { body, image } = JSON.parse(saved) as { body: string; image: string };
      setBody(body);
      setImage(image);
    }
  }, [draftKey]);
  useEffect(() => {
    if (!submit.data?.ok) return;
    setBody(""); setImage("");
    if (fileInput.current) fileInput.current.value = "";
    sessionStorage.removeItem(draftKey);
  }, [draftKey, submit.data]);
  function send(event: FormEvent<HTMLFormElement>) {
    if (!user) {
      event.preventDefault();
      sessionStorage.setItem(draftKey, JSON.stringify({ body, image }));
      open({ type: "auth", reason: "Sign in to join the discussion." });
    }
  }
  return <submit.Form method="post" action="/public-action" encType="multipart/form-data" onSubmit={send} className="wp-composer">
    <input type="hidden" name="intent" value="post"/><input type="hidden" name="parent" value={parent ?? ""}/>
    <input type="hidden" name="content" value={content ?? ""}/>
    <textarea name="body" aria-label={parent ? "Reply" : "Post"} placeholder={parent ? "Write a reply" : "What are you curious about?"}
      required maxLength={3000} value={body} onChange={event => setBody(event.target.value)}/>
    <details><summary>Add details</summary><div className="wp-actions">
      <label>Image attachment <input ref={fileInput} name="file" type="file" accept="image/png,image/jpeg,image/webp"/></label>
      <input name="image" type="url" placeholder="https://…" aria-label="Image URL" maxLength={2048} value={image} onChange={event => setImage(event.target.value)}/>
      {timestamp && <input name="seconds" type="number" min={0} max={86400} placeholder="Time in seconds" aria-label="Time in seconds"/>}
      {(["subject", "topic"] as const).map(kind => taxonomy.some(entry => entry.kind === kind) && <select key={kind} name={kind} aria-label={kind}>
        <option value="">No {kind}</option>{taxonomy.filter(entry => entry.kind === kind).map(entry => <option key={entry.id} value={entry.id}>{entry.metadata.title}</option>)}
      </select>)}
    </div></details>
    {submit.data?.error && <p role="alert">{submit.data.error}</p>}
    <button className="wp-primary" type="submit" disabled={submit.state !== "idle"}>{parent ? "Reply" : "Post"}</button>
  </submit.Form>;
}
