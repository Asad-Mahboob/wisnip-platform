import { clustersEnabled } from "../../public/features";
import { useEffect, useState, type ReactNode } from "react";
import { data, Link, useFetcher } from "react-router";
import { ArrowRight, Bookmark, History, MessagesSquare, Pencil, PlayCircle, Settings, Upload } from "lucide-react";
import { catalogueByIds, interactions, privatePage, publicSession } from "../../public/data.server";
import { Avatar, Cards, type PlaybackProgress } from "../../public/ui";
import { ClusterPost, type Discussion } from "../../public/cluster-post";
import { InformationLinks, InstagramLink } from "../../public/information";
import { avatarUrl } from "../../public/avatar-media";
import { Modal } from "./layout";
import { privateSeo, seoMeta } from "../../public/seo";
import type { Route } from "./+types/profile";
import { PublicErrorPage } from "../../public/error-page";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session?.user) return privatePage(request);
  const { user, supabase, headers } = session;
  const [profile, saves, history, posts] = await Promise.all([
    supabase.from("wisnip_profiles").select("display_name,username,bio,avatar").eq("user_id", user.id).maybeSingle(),
    supabase.from("wisnip_reactions").select("target").eq("user_id", user.id).eq("action", "save")
      .order("target").limit(100),
    supabase.from("wisnip_watch_history").select("entry_id,revision_id,seconds,completed,updated_at").eq("user_id", user.id)
      .order("updated_at", { ascending: false }).limit(24),
    supabase.from("wisnip_posts").select("id").eq("user_id", user.id).order("created_at", { ascending: false }).limit(16),
  ]);
  if ([profile, saves, history, posts].some(result => result.error)) throw new Response("Profile unavailable", { status: 503, headers });

  const savedIds = (saves.data ?? []).map(item => item.target);
  const historyRows = (history.data ?? []) as (PlaybackProgress & { entry_id: string })[];
  const historyIds = [...new Set(historyRows.map(item => item.entry_id))];
  const postIds = (posts.data ?? []).map(item => item.id);
  const displayOrder = [...new Set([...historyIds, ...savedIds])];
  const [content, discussions] = await Promise.all([
    catalogueByIds(supabase, displayOrder, ["flow", "journey", "journey-item"]),
    postIds.length || savedIds.length ? supabase.rpc("wisnip_discussions_by_id", { p_ids: [...new Set([...postIds, ...savedIds])] }) : null,
  ]);
  if (discussions?.error) throw new Response("Cluster activity unavailable", { status: 503, headers });
  const discussionRows = ((discussions?.data ?? []) as Discussion[]).map(post => ({
    ...post, avatar: avatarUrl(supabase, post.avatar) ?? null,
  }));
  const taxonomyIds = [...new Set(content.flatMap(({ metadata }) =>
    "summary" in metadata ? [metadata.subject, metadata.topic].filter((id): id is string => !!id) : []))];
  const referenceIds = [...new Set(discussionRows.flatMap(row => row.content_id ? [row.content_id] : []))];
  const [taxonomy, references, reactions] = await Promise.all([
    catalogueByIds(supabase, taxonomyIds, ["subject", "topic"]),
    catalogueByIds(supabase, referenceIds, ["flow", "journey", "journey-item"]),
    interactions(supabase, discussionRows.map(post => post.id)),
  ]);
  const entries = new Map(content.map(item => [item.id, item]));
  const discussionsById = new Map(discussionRows.map(item => [item.id, item]));
  const ordered = <T,>(ids: string[], records: Map<string, T>) => ids.flatMap(id => records.has(id) ? [records.get(id)!] : []);
  const watched = ordered(historyIds, entries);
  const progress: Record<string, PlaybackProgress> = {};
  for (const row of historyRows) {
    const entry = entries.get(row.entry_id);
    const revision = entry && ("summary" in entry.metadata ? entry.metadata.summary?.revisionId
      : "production" in entry.metadata ? entry.metadata.production?.revisionId : undefined);
    if (!progress[row.entry_id] && row.revision_id === revision) progress[row.entry_id] = row;
  }
  headers.set("Cache-Control", "private, no-store");
  const details = profile.data && { ...profile.data, avatar: avatarUrl(supabase, profile.data.avatar) };
  return data({ profile: details, name: String(user.user_metadata.full_name ?? user.user_metadata.name ?? ""),
    avatar: String(user.user_metadata.avatar_url ?? user.user_metadata.picture ?? ""), watched, progress, taxonomy, references, reactions,
    saved: ordered(savedIds, entries), activity: ordered(postIds, discussionsById), discussions: ordered(savedIds, discussionsById) }, { headers });
}

function EditProfile({ profile, name, image, close, onSaved }: {
  profile: Route.ComponentProps["loaderData"]["profile"]; name: string; image: string;
  close: () => void; onSaved: () => void;
}) {
  const form = useFetcher<{ error?: string; ok?: boolean }>();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<string>();
  useEffect(() => {
    if (!file) { setPreview(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    if (form.state === "idle" && form.data?.ok) onSaved();
  }, [form.state, form.data, onSaved]);
  return <Modal title="Edit profile" sheet close={() => { if (form.state === "idle") close(); }}>
    <form.Form action="/public-action" method="post" encType="multipart/form-data" className="wp-form wp-edit-profile">
      <input type="hidden" name="intent" value="profile"/>
      <div className="wp-avatar-upload">
        {preview ? <span className="wp-avatar"><img src={preview} alt="Selected profile photo"/></span> : <Avatar name={name} image={image}/>}
        <label><span><Upload size={16} aria-hidden="true"/> Profile photo</span>
          <input name="file" type="file" accept="image/png,image/jpeg,image/webp"
            onChange={event => setFile(event.currentTarget.files?.[0])}/>
          <small>PNG, JPEG or WebP, up to 5 MB.</small>
        </label>
      </div>
      <label>Name<input name="name" defaultValue={profile?.display_name || name} maxLength={100} autoComplete="name"/></label>
      <label>Username<input name="username" pattern="[a-z0-9_]{3,30}" maxLength={30}
        defaultValue={profile?.username ?? ""} autoComplete="username"/>
        <small>3–30 lowercase letters, numbers or underscores.</small>
      </label>
      <label>Bio<textarea name="bio" maxLength={500} rows={3} defaultValue={profile?.bio ?? ""}/></label>
      {form.data?.error && <p role="alert">{form.data.error}</p>}
      <div className="wp-actions">
        <button type="button" onClick={close} disabled={form.state !== "idle"}>Cancel</button>
        <button className="wp-primary" type="submit" disabled={form.state !== "idle"}>
          {form.state === "idle" ? "Save profile" : "Saving…"}
        </button>
      </div>
    </form.Form>
  </Modal>;
}

const tabs = ([["history", "History", History], ["saved", "Saved", Bookmark], ["cluster", "Cluster activity", MessagesSquare]] as const)
  .filter(([id]) => clustersEnabled || id !== "cluster");
const savedTabs = ([["flow", "Flows"], ["journey", "Journeys"], ["discussions", "Discussions"]] as const)
  .filter(([id]) => clustersEnabled || id !== "discussions");

function ProfileTabs<T extends string>({ label, group, items, selected, select }: {
  label: string; group: string;
  items: readonly (readonly [T, string, (typeof tabs)[number][2]?])[];
  selected: T; select: (value: T) => void;
}) {
  return <div className="wp-segmented wp-profile-tabs" role="tablist" aria-label={label}>
    {items.map(([id, title, Icon], index) => <button key={id} id={group + "-" + id} type="button" role="tab"
      aria-selected={selected === id} aria-controls={group + "-panel"} tabIndex={selected === id ? 0 : -1}
      onClick={() => select(id)} onKeyDown={event => {
        const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : delta ? (index + delta + items.length) % items.length : index;
        if (next === index) return;
        event.preventDefault();
        const nextId = items[next][0];
        select(nextId);
        document.getElementById(group + "-" + nextId)?.focus();
      }}>{Icon && <Icon size={17} aria-hidden="true"/>} {title}</button>)}
  </div>;
}

function ProfileEmpty({ icon: Icon, children }: { icon: typeof Bookmark; children: ReactNode }) {
  return <div className="wp-profile-empty">
    <span className="wp-profile-empty-icon" aria-hidden="true"><Icon size={22} strokeWidth={1.6}/></span>
    <p>{children}</p>
  </div>;
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  const { profile, name, avatar, watched, progress, taxonomy, saved, activity, discussions, references, reactions } = loaderData;
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const [tab, setTab] = useState<(typeof tabs)[number][0]>("history");
  const [savedTab, setSavedTab] = useState<(typeof savedTabs)[number][0]>("flow");
  const displayName = profile?.display_name || name || "Wisnip member";
  const image = profile?.avatar || avatar;
  const last = watched[0];
  const savedEntries = saved.filter(item => item.kind === savedTab || (savedTab === "journey" && item.kind === "journey-item"));
  const posts = tab === "cluster" ? activity : discussions;

  return <section className="wp-wrap wp-personal wp-profile-page">
    <header className="wp-profile-header">
      <div className="wp-profile-banner" aria-hidden="true"/>
      <div className="wp-profile-main">
        <Avatar name={displayName} image={image}/>
        <div className="wp-profile-copy">
          <h1>{displayName}</h1>
          {profile?.username && <p className="wp-profile-handle">@{profile.username}</p>}
          {profile?.bio && <p className="wp-prose wp-profile-bio">{profile.bio}</p>}
        </div>
        <div className="wp-profile-actions">
          <button type="button" onClick={() => { setMessage(""); setEditing(true); }}><Pencil size={16} aria-hidden="true"/> Edit profile</button>
          <Link to="/settings" className="wp-button"><Settings size={16} aria-hidden="true"/> Settings</Link>
        </div>
      </div>
      <dl className="wp-profile-stats">
        <div><dt>Watched</dt><dd>{watched.length}</dd></div>
        <div><dt>Saved</dt><dd>{saved.length}</dd></div>
        {clustersEnabled && <div><dt>Posts</dt><dd>{activity.length}</dd></div>}
      </dl>
    </header>
    {message && <p className="wp-profile-message" role="status">{message}</p>}
    {editing && <EditProfile profile={profile} name={displayName} image={image}
      close={() => setEditing(false)} onSaved={() => { setEditing(false); setMessage("Profile saved."); }}/>}
    <section className="wp-learning" aria-labelledby="learning-heading">
      <span className="wp-learning-icon" aria-hidden="true"><PlayCircle size={22} strokeWidth={1.75}/></span>
      <div className="wp-learning-copy">
        <h2 id="learning-heading">Learning activity</h2>
        <p>{last ? <>Last watched <strong>{last.metadata.title}</strong></> : "Your recent playback will appear here."}</p>
      </div>
      {watched.length > 0 && <button type="button" className="wp-learning-action" onClick={() => setTab("history")}>View history <ArrowRight size={15} aria-hidden="true"/></button>}
    </section>
    <ProfileTabs label="Profile content" group="profile" items={tabs} selected={tab} select={setTab}/>
    <section className="wp-profile-content" role="tabpanel" id="profile-panel" aria-labelledby={"profile-" + tab}>
      {tab === "history" && (watched.length ? <Cards entries={watched} taxonomy={taxonomy} progress={progress}/>
        : <ProfileEmpty icon={History}>Your watch history will appear here. <Link className="wp-button" to="/flow">Explore Flows</Link></ProfileEmpty>)}
      {tab === "saved" && <>
        <ProfileTabs label="Saved content" group="saved" items={savedTabs} selected={savedTab} select={setSavedTab}/>
        <div className="wp-profile-saved" role="tabpanel" id="saved-panel" aria-labelledby={"saved-" + savedTab}>
          {savedTab === "discussions" ? (posts.length
            ? posts.map(post => <ClusterPost key={post.id} post={post} reactions={reactions} references={references} showType/>)
            : <ProfileEmpty icon={MessagesSquare}>No saved discussions yet. <Link className="wp-button" to="/clusters">Explore Clusters</Link></ProfileEmpty>)
            : savedEntries.length ? <Cards entries={savedEntries} taxonomy={taxonomy} progress={progress}/>
            : <ProfileEmpty icon={Bookmark}>You haven't saved any {savedTab === "flow" ? "Flows" : "Journeys"} yet. <Link className="wp-button" to={savedTab === "flow" ? "/flow" : "/journeys"}>Browse {savedTab === "flow" ? "Flows" : "Journeys"}</Link></ProfileEmpty>}
        </div>
      </>}
      {tab === "cluster" && (posts.length
        ? posts.map(post => <ClusterPost key={post.id} post={post} reactions={reactions} references={references} showType/>)
        : <ProfileEmpty icon={MessagesSquare}>Your Cluster posts and replies will appear here. <Link className="wp-button" to="/clusters">Explore Clusters</Link></ProfileEmpty>)}
    </section>
    <div className="wp-profile-information">
      <InformationLinks />
      <InstagramLink />
    </div>
  </section>;
}

// Account pages are never indexed.
export const meta: Route.MetaFunction = () => seoMeta(privateSeo("Profile"));

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
