import { data, Form, Link, useFetcher } from "react-router";
import { useEffect, useRef } from "react";
import { privatePage, publicSession } from "../../public/data.server";
import { Heading } from "../../public/ui";
import type { Route } from "./+types/settings";
import { usePlatform } from "./layout";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session?.user) return privatePage(request);
  const { supabase, user, headers } = session;
  const { data: profile, error } = await supabase.from("wisnip_profiles").select("settings").eq("user_id", user.id).maybeSingle();
  if (error) throw new Response("Settings unavailable", { status: 503, headers });
  return data({ settings: profile?.settings ?? {}, email: user.email ?? "" }, { headers });
}
const languages = [["", "Production default"], ["en", "English"], ["hi", "Hindi"], ["hi-Latn", "Roman Hindi / Hinglish"]];
export default function Settings({ loaderData }: Route.ComponentProps) {
  const { settings, email } = loaderData;
  const save = useFetcher<{ error?: string; ok?: boolean }>();
  const { muted, setMuted } = usePlatform();
  const pendingAudio = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    if (save.state === "idle" && save.data && pendingAudio.current !== undefined) {
      if (save.data.ok) setMuted(!pendingAudio.current);
      pendingAudio.current = undefined;
    }
  }, [save.state, save.data, setMuted]);
  const appearance = settings.appearance ?? "system";
  useEffect(() => {
    const query = matchMedia("(prefers-color-scheme: dark)");
    const update = () => { document.documentElement.dataset.theme = appearance === "system" ?
      (query.matches ? "dark" : "light") : appearance; };
    localStorage.setItem("wisnip-theme", appearance);
    update(); query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [appearance]);
  return <section className="wp-wrap wp-personal">
    <Heading title="Settings"><Link to="/profile">Profile</Link></Heading>
    <h2>Account and security</h2><p>{email}</p><p>Manage Google sign-in and account security in your Google account.</p>
    <a href="https://myaccount.google.com/security" target="_blank" rel="noreferrer">Google Account security</a>
    <save.Form method="post" action="/public-action" className="wp-form" onSubmit={event => {
      pendingAudio.current = new FormData(event.currentTarget).has("audio");
    }}>
      <input type="hidden" name="intent" value="settings"/>
      <h2>Appearance</h2>
      <label>Theme<select name="appearance" defaultValue={appearance}>
        <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
      </select></label>
      <h2>Playback</h2>
      <label className="wp-check"><input name="audio" type="checkbox" defaultChecked={!muted}/> Enable audio by default</label>
      <label>Narration language<select name="narration" defaultValue={settings.narration ?? ""}>{languages.map(([code, label]) =>
        <option key={code} value={code}>{label}</option>)}</select></label>
      <label>Subtitle language<select name="subtitles" defaultValue={settings.subtitles ?? "off"}><option value="off">Off</option>
        {languages.map(([code, label]) => <option key={code} value={code}>{label}</option>)}</select></label>
      <h2>Notifications</h2><label className="wp-check"><input name="notifications" type="checkbox" defaultChecked={settings.notifications === true}/> Store a preference for release notifications</label>
      <h2>Privacy</h2><p>Your watch history and saved content are visible only to you. Cluster posts are public.</p>
      <input type="hidden" name="privateActivity" value="on"/>
      <button type="submit" className="wp-primary" disabled={save.state !== "idle"}>Save settings</button>
      {save.data?.error && <p role="alert">{save.data.error}</p>}{save.data?.ok && <p role="status">Settings saved.</p>}
    </save.Form>
    <Form method="post" action="/auth/logout"><button type="submit">Sign out</button></Form>
  </section>;
}
