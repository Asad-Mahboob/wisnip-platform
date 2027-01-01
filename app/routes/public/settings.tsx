import { useEffect, useState } from "react";
import { data, Form, useFetcher } from "react-router";
import { Bell, ExternalLink, LogOut, Monitor, Moon, Palette, PlayCircle, ShieldCheck, Sun, UserRound } from "lucide-react";
import { privatePage, publicSession } from "../../public/data.server";
import { usePlatform, useSignOut } from "./layout";
import { privateSeo, seoMeta } from "../../public/seo";
import type { Route } from "./+types/settings";
import { PublicErrorPage } from "../../public/error-page";
import { notificationStore } from "../../public/notifications";

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = await publicSession(request, context);
  if (!session?.user) return privatePage(request);
  return data({ email: session.user.email ?? "" }, { headers: session.headers });
}

const notificationCategories = [
  ["notifyReplies", "Replies", "When someone replies to your Snip or response."],
  ["notifyReactions", "Likes", "When someone likes your Snip or response. Several likes are grouped together."],
  ["notifyReleases", "New Journeys and releases", "When a new Journey or major content release arrives."],
  ["notifyAnnouncements", "Wisnip announcements", "Important news and updates from the Wisnip team."],
] as const;

const themes = [
  ["light", "Light", Sun], ["dark", "Dark", Moon], ["system", "System", Monitor],
] as const;

const settingsNav = [
  ["account", "Account and security", UserRound],
  ["appearance", "Appearance", Palette],
  ["playback", "Playback", PlayCircle],
  ["notifications", "Notifications", Bell],
  ["privacy", "Privacy", ShieldCheck],
] as const;

export default function Settings({ loaderData }: Route.ComponentProps) {
  const { preferences } = usePlatform();
  const save = useFetcher<{ error?: string; ok?: boolean }>();
  const pending = save.state !== "idle";
  const appearance = save.formData?.get("appearance") ?? preferences?.appearance ?? "system";
  const audio = save.formData?.has("audio") ? save.formData.get("audio") === "on" : preferences?.audio !== false;
  const subtitles = save.formData?.has("subtitles") ? save.formData.get("subtitles") === "on"
    : preferences?.subtitleVisibility ?? (preferences?.subtitles !== undefined && preferences.subtitles !== "off");
  const notify = (key: (typeof notificationCategories)[number][0]) =>
    save.formData?.has(key) ? save.formData.get(key) === "on" : preferences?.[key] !== false;
  const saved = save.state === "idle" && save.data?.ok;
  // Category changes alter what counts as unread.
  useEffect(() => {
    if (saved) void notificationStore.refresh();
  }, [saved, save.data]);
  const [section, setSection] = useState<"playback" | "notifications">("playback");
  const feedback = <div className="wp-save-feedback">
    <span role="status">{pending ? "Saving preferences…" : save.data?.ok ? "Preferences saved." : ""}</span>
    {save.data?.error && !pending && <span role="alert">{save.data.error}</span>}
  </div>;
  function change(field: string, value: string) {
    setSection(field.startsWith("notify") ? "notifications" : "playback");
    save.submit({ intent: "preference", [field]: value }, { method: "post", action: "/public-action" });
  }

  return <section className="wp-wrap wp-personal wp-settings-page">
    <header className="wp-settings-header">
      <p className="wp-kicker">Your account</p>
      <h1>Settings</h1>
      <p>Manage how Wisnip looks, plays and keeps you posted.</p>
    </header>
    <div className="wp-settings-layout">
      <nav className="wp-settings-nav" aria-label="Settings sections">
        {settingsNav.map(([id, label, Icon]) => <a key={id} href={`#${id}`}>
          <Icon size={17} strokeWidth={1.75} aria-hidden="true"/><span>{label}</span>
        </a>)}
      </nav>
      <div className="wp-settings-content">
        <section className="wp-settings-section" id="account" aria-labelledby="account-heading">
          <header className="wp-settings-head">
            <span className="wp-settings-icon" aria-hidden="true"><UserRound size={19} strokeWidth={1.75}/></span>
            <div><h2 id="account-heading">Account and security</h2><p>Your sign-in email and session.</p></div>
          </header>
          <div className="wp-setting-row">
            <div><h3>Email address</h3><p>{loaderData.email || "No email address on file"}</p></div>
            <a className="wp-button" href="https://myaccount.google.com/security" target="_blank" rel="noreferrer">
              Google Account security <ExternalLink size={15} aria-hidden="true"/>
            </a>
          </div>
          <div className="wp-setting-row">
            <div><h3>Sign out</h3><p>End your session on this device.</p></div>
            <SignOutButton/>
          </div>
        </section>
        <section className="wp-settings-section" id="appearance" aria-labelledby="appearance-heading">
          <header className="wp-settings-head">
            <span className="wp-settings-icon" aria-hidden="true"><Palette size={19} strokeWidth={1.75}/></span>
            <div><h2 id="appearance-heading">Appearance</h2><p>Choose how Wisnip looks on this device.</p></div>
          </header>
          <div className="wp-setting-row">
            <div><h3 id="theme-label">Theme</h3><p>System follows your device setting.</p></div>
            <div className="wp-segmented" role="group" aria-labelledby="theme-label">
              {themes.map(([value, label, Icon]) => <button type="button" key={value} disabled={pending}
                aria-pressed={appearance === value} onClick={() => change("appearance", value)}>
                <Icon size={16} aria-hidden="true"/> {label}
              </button>)}
            </div>
          </div>
        </section>
        <section className="wp-settings-section" id="playback" aria-labelledby="playback-heading">
          <header className="wp-settings-head">
            <span className="wp-settings-icon" aria-hidden="true"><PlayCircle size={19} strokeWidth={1.75}/></span>
            <div><h2 id="playback-heading">Playback</h2><p>Defaults for audio and subtitles when you watch.</p></div>
          </header>
          <div className="wp-setting-row">
            <div><h3 id="audio-label">Audio enabled by default</h3><p id="audio-description">Start playback with sound.</p></div>
            <button type="button" role="switch" className="wp-setting-switch" aria-checked={audio}
              aria-labelledby="audio-label" aria-describedby="audio-description" disabled={pending}
              onClick={() => change("audio", audio ? "off" : "on")}/>
          </div>
          <div className="wp-setting-row">
            <div><h3 id="subtitles-label">Subtitles</h3><p id="subtitles-description">Show subtitles when a track is available.</p></div>
            <button type="button" role="switch" className="wp-setting-switch" aria-checked={subtitles}
              aria-labelledby="subtitles-label" aria-describedby="subtitles-description" disabled={pending}
              onClick={() => change("subtitles", subtitles ? "off" : "on")}/>
          </div>
          {section === "playback" && feedback}
        </section>
        <section className="wp-settings-section" id="notifications" aria-labelledby="notifications-heading">
          <header className="wp-settings-head">
            <span className="wp-settings-icon" aria-hidden="true"><Bell size={19} strokeWidth={1.75}/></span>
            <div><h2 id="notifications-heading">Notifications</h2><p>Choose what appears in your Wisnip notifications.</p></div>
          </header>
          {notificationCategories.map(([key, title, description]) => <div className="wp-setting-row" key={key}>
            <div><h3 id={key + "-label"}>{title}</h3><p id={key + "-description"}>{description}</p></div>
            <button type="button" role="switch" className="wp-setting-switch" aria-checked={notify(key)}
              aria-labelledby={key + "-label"} aria-describedby={key + "-description"} disabled={pending}
              onClick={() => change(key, notify(key) ? "off" : "on")}/>
          </div>)}
          <p className="wp-setting-note">Notifications appear in Wisnip only. We don't send email or push notifications.</p>
          {section === "notifications" && feedback}
        </section>
        <section className="wp-settings-section" id="privacy" aria-labelledby="privacy-heading">
          <header className="wp-settings-head">
            <span className="wp-settings-icon" aria-hidden="true"><ShieldCheck size={19} strokeWidth={1.75}/></span>
            <div><h2 id="privacy-heading">Privacy</h2><p>What stays private and what other members can see.</p></div>
          </header>
          <div className="wp-setting-row"><div><h3>Private to you</h3><p>Your email, watch history, saved items and preferences.</p></div></div>
          <div className="wp-setting-row"><div><h3>Visible to others</h3><p>Your Cluster posts and replies, along with your display name and avatar.</p></div></div>
        </section>
      </div>
    </div>
  </section>;
}

function SignOutButton() {
  const signOut = useSignOut();
  // Without JavaScript the form still signs out directly.
  return <Form method="post" action="/auth/logout" onSubmit={event => { event.preventDefault(); signOut(); }}>
    <button type="submit"><LogOut size={16} aria-hidden="true"/> Sign out</button>
  </Form>;
}

// Account pages are never indexed.
export const meta: Route.MetaFunction = () => seoMeta(privateSeo("Settings"));

// Errors render inside the public layout, keeping navigation available.
export const ErrorBoundary = PublicErrorPage;
