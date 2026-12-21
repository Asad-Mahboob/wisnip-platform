import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Form, Link, useFetcher } from "react-router";
import { Bookmark, ChevronRight, Grid2X2, Heart, MessageCircle, Play, Shapes, Share2 } from "lucide-react";
import type { Publication } from "../catalogue/published.server";
import { usePlatform } from "../routes/public/layout";
import { artwork, landscape, contentHref } from "./links";
import { useInteraction } from "./interactions";

export function Heading({ label, title, children }: { label?: string; title: string; children?: ReactNode }) {
  return <header className="wp-heading">{label && <span className="wp-kicker">{label}</span>}<h1>{title}</h1>{children}</header>;
}
export function Empty({ children }: { children: ReactNode }) { return <p className="wp-empty">{children}</p>; }

export function SubjectAvatar({ subject, all = false }: { subject?: Publication; all?: boolean }) {
  const avatar = subject && "avatar" in subject.metadata ? subject.metadata.avatar : undefined;
  const colour = avatar?.match(/(?:fill|stroke|stop-color)="(#[\da-f]{6}|#[\da-f]{3})"/i)?.[1];
  const style = colour ? { "--wp-subject-colour": colour } as CSSProperties : undefined;
  return <span className="wp-flow-avatar" aria-hidden="true" style={style}>
    {avatar ? <img src={"data:image/svg+xml," + encodeURIComponent(avatar)} alt="" width={44} height={44}
      loading="lazy" decoding="async"/>
      : all ? <Grid2X2 size={18} strokeWidth={1.75}/> : <Shapes size={18} strokeWidth={1.75}/>}
  </span>;
}

export function Avatar({ name, image }: { name: string; image?: string | null }) {
  const [failed, setFailed] = useState<string>();
  const initials = name.trim().split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join("").toUpperCase();
  return <span className="wp-avatar" aria-hidden="true">
    {image && /^(?:https:\/\/|http:\/\/(?:127\.0\.0\.1|localhost):\d+\/storage\/v1\/object\/public\/wisnip-profile-avatars\/)/i.test(image) && failed !== image
      ? <img src={image} alt="" referrerPolicy="no-referrer" onError={() => setFailed(image)}/>
      : initials || "W"}
  </span>;
}

/**
 * A crawlable link to a Library entry's own page. A plain click opens the
 * entry in the Library dialog so the current Flow or Journey keeps its place;
 * modified clicks, new tabs and crawlers follow the URL.
 */
export function LibraryLink({ id, slug, className, children }: { id: string; slug: string; className?: string; children: ReactNode }) {
  const { open } = usePlatform();
  return <Link className={className} to={"/library/" + slug} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    open({ type: "library", id });
  }}>{children}</Link>;
}

export type PlaybackProgress = { revision_id: string; seconds: number; completed: boolean; updated_at: string };

export function Cards({ entries, posters = false, taxonomy = [], parents = [], progress = {} }: {
  entries: Publication[]; posters?: boolean; taxonomy?: Publication[]; parents?: Publication[]; progress?: Record<string, PlaybackProgress>;
}) {
  const { open } = usePlatform();
  const identities = new Map(taxonomy.map(item => [item.id, item]));
  return <div className={posters ? "wp-grid wp-posters" : "wp-grid"}>{entries.map(entry => {
    const watched = progress[entry.id];
    const revision = "summary" in entry.metadata ? entry.metadata.summary?.revisionId
      : "production" in entry.metadata ? entry.metadata.production?.revisionId : undefined;
    const seconds = watched && !watched.completed && watched.revision_id === revision ? Math.floor(watched.seconds) : 0;
    const time = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    if (entry.kind === "flow" && "summary" in entry.metadata) {
      const subject = identities.get(entry.metadata.subject ?? "");
      const topic = identities.get(entry.metadata.topic ?? "");
      return <Link className="wp-flow-entry" key={entry.id} to={contentHref(entry, seconds)}>
        <SubjectAvatar subject={subject}/>
        <span className="wp-flow-entry-copy"><strong>{entry.metadata.title}</strong>
          <small>{[subject?.metadata.title ?? "Flow", topic?.metadata.title].filter(Boolean).join(" · ")}</small>
          {seconds > 0 ? <small className="wp-resume"><Play size={13} aria-hidden="true"/> Resume at {time}</small>
            : watched?.completed && <small>Completed</small>}
        </span><ChevronRight size={17} aria-hidden="true"/>
      </Link>;
    }
    const image = entry.kind === "journey-item"
      ? landscape(entry, parents.find(parent => parent.id === entry.parentId))
      : artwork(entry);
    const body = <>{image ? <img src={image} alt="" loading="lazy"/> : <div className="wp-art-placeholder" aria-hidden="true"/>}
      <div className="wp-card-caption"><span className="wp-kicker">{entry.kind === "library" && "entryType" in entry.metadata ?
        entry.metadata.entryType : entry.kind === "journey-item" ? "Journey episode" : entry.kind}</span><h3>{entry.metadata.title}</h3>
      {seconds > 0 && <small className="wp-resume">Resume at {time}</small>}</div></>;
    return entry.kind === "library"
      ? <button className="wp-card" key={entry.id} onClick={() => open({ type: "library", id: entry.id })}>{body}</button>
      : <Link className="wp-card" key={entry.id} to={contentHref(entry, seconds)}>{body}</Link>;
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
  const [share, setShare] = useState("");
  const server = (action: Reaction["action"]) => !!user && reactions.some(item => item.target === id && item.action === action);
  const like = useInteraction(id, "like", server("like"));
  const save = useInteraction(id, "save", server("save"));
  // Counts from loader data include the viewer's server-side state; adjust
  // them by the difference between optimistic and server state.
  const likeCount = likes === undefined ? undefined
    : Math.max(0, likes + (like.active ? 1 : 0) - (server("like") ? 1 : 0));
  function change(intent: Reaction["action"]) {
    if (!user) return open({ type: "auth", intent: { action: intent, target: id },
      reason: intent === "like" ? "Sign in to like this content." : "Sign in to save this to your profile." });
    (intent === "like" ? like : save).toggle();
  }
  const failure = like.failure ?? save.failure;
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
    <button type="button" aria-pressed={like.active} onClick={() => change("like")} aria-label={like.active ? "Unlike" : "Like"}>
      <Heart size={18} strokeWidth={1.75} fill={like.active ? "currentColor" : "none"}/>{likeCount !== undefined && <span>{likeCount}</span>}</button>
    <button type="button" aria-pressed={save.active} onClick={() => change("save")} aria-label={save.active ? "Remove from saved" : "Save"}>
      <Bookmark size={18} strokeWidth={1.75} fill={save.active ? "currentColor" : "none"}/></button>
    {discussion && <Link aria-label="Discuss" to={discussion}><MessageCircle size={18} strokeWidth={1.75}/></Link>}
    <button type="button" aria-label="Share" onClick={() => void shareLink()}><Share2 size={18} strokeWidth={1.75}/></button>
    {share && <span role="status">{share}</span>}
    {failure && failure !== "auth" && <span role="alert">{failure === "network" ? "Couldn’t sync. Check your connection." : "That change wasn’t saved."}</span>}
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

/**
 * Renders extracted production text as a readable document: short lines
 * without closing punctuation are the production's own section headings.
 */
export function TextBlocks({ blocks, level = 4 }: { blocks: string[]; level?: 2 | 3 | 4 }) {
  const Heading = `h${level}` as const;
  return <>{blocks.map((block, index) => {
    const heading = block.split(/\s+/).length <= 8 && !/[.!:;,]$/.test(block);
    return heading ? <Heading key={index} className="wp-text-heading">{block}</Heading> : <p key={index}>{block}</p>;
  })}</>;
}
