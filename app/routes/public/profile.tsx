import { data, Link, useFetcher } from "react-router";
import { catalogue, privatePage, publicSession } from "../../public/data.server";
import { Cards, Empty, Heading } from "../../public/ui";
import type { Route } from "./+types/profile";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session?.user) return privatePage(request);
  const { user, supabase, headers } = session;
  const [profile, saves, history, activity] = await Promise.all([
    supabase.from("wisnip_profiles").select("*").eq("user_id", user.id).maybeSingle(),
    supabase.from("wisnip_reactions").select("target").eq("action", "save").limit(100),
    supabase.from("wisnip_history").select("entry_id,seconds,updated_at").order("updated_at", { ascending: false }).limit(24),
    supabase.from("wisnip_posts").select("id,body,created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(16),
  ]);
  if ([profile, saves, history, activity].some(result => result.error)) throw new Response("Profile unavailable", { status: 503, headers });
  const ids = (saves.data ?? []).map(item => item.target);
  const historyIds = [...new Set((history.data ?? []).map(item => item.entry_id))];
  const [saved, watched, savedDiscussions] = await Promise.all([
    Promise.all(ids.map(entry => catalogue(supabase, ["flow", "journey"], { entry }))),
    Promise.all(historyIds.map(entry => catalogue(supabase, ["flow", "journey-item"], { entry }))),
    ids.length ? supabase.from("wisnip_posts").select("id,body").in("id", ids) : null,
  ]);
  return data({ profile: profile.data, name: String(user.user_metadata.full_name ?? ""), avatar: String(user.user_metadata.avatar_url ?? ""),
    saved: saved.flat(), watched: watched.flat(), activity: activity.data ?? [], discussions: savedDiscussions?.data ?? [] }, { headers });
}

export default function Profile({ loaderData }: Route.ComponentProps) {
  const { profile, name, avatar, saved, watched, activity, discussions } = loaderData;
  const form = useFetcher<{ error?: string; ok?: boolean }>();
  const image = profile?.avatar || avatar;
  return <section className="wp-wrap wp-personal">
    <Heading title="Profile"><Link to="/settings">Settings</Link></Heading>
    <div className="wp-profile">
      {/^https:\/\//.test(image) && <img className="wp-avatar" src={image} alt=""/>}
      <div><h2>{profile?.display_name || name || "Wisnip member"}</h2>
        {profile?.username && <p>@{profile.username}</p>}{profile?.bio && <p className="wp-prose">{profile.bio}</p>}</div>
    </div>
    <details className="wp-panel"><summary>Edit profile</summary>
      <form.Form action="/public-action" method="post" className="wp-form">
        <input type="hidden" name="intent" value="profile"/>
        <label>Name<input name="name" defaultValue={profile?.display_name || name} maxLength={100}/></label>
        <label>Username<input name="username" pattern="[a-z0-9_]{3,30}" defaultValue={profile?.username || ""}/></label>
        <label>Bio<textarea name="bio" maxLength={500} defaultValue={profile?.bio || ""}/></label>
        <label>Avatar URL<input name="avatar" type="url" defaultValue={profile?.avatar || ""}/></label>
        <button className="wp-primary" type="submit" disabled={form.state !== "idle"}>Save profile</button>
        {form.data?.error && <p role="alert">{form.data.error}</p>}{form.data?.ok && <p role="status">Profile saved.</p>}
      </form.Form>
    </details>
    <h2>Learning activity</h2><p>{watched.length} recently watched · {saved.length + discussions.length} saved · {activity.length} recent posts and replies</p>
    <h2>Watch history</h2>{watched.length ? <Cards entries={watched}/> : <Empty>Your watch history will appear here.</Empty>}
    <h2>Saved Flows and Journeys</h2>{saved.length ? <Cards entries={saved}/> : <Empty>You haven’t saved any Flows or Journeys.</Empty>}
    <h2>Saved discussions</h2>{discussions.length ? <ul>{discussions.map(post =>
      <li key={post.id}><Link to={"/clusters/" + post.id}>{post.body.slice(0, 100)}</Link></li>)}</ul> : <Empty>No saved discussions.</Empty>}
    <h2>Cluster activity</h2>{activity.length ? <ul>{activity.map(post =>
      <li key={post.id}><Link to={"/clusters/" + post.id}>{post.body.slice(0, 100)}</Link></li>)}</ul> : <Empty>No discussions or replies yet.</Empty>}
  </section>;
}
