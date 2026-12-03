import logo from "../../public/wisnip-logo.png";
import { Skeleton } from "../../public/skeleton";
import { editionPreview } from "../../public/preview.server";
import { data, Link, NavLink, Outlet, useLocation, useNavigation, useRouteError } from "react-router";
import { CircleUserRound, Clapperboard, House, LibraryBig, MessagesSquare, Search, Settings, Waves } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Route } from "./+types/layout";
import { catalogue, publicSession } from "../../public/data.server";
import { editionStyle } from "../../public/theme";
import type { Publication } from "../../catalogue/published.server";
import "@fontsource-variable/inter";
import "../../public/platform.css";

export function links() { return [{ rel: "icon", type: "image/png", href: logo }]; }
export function meta() { return [{ title: "Wisnip" }]; }
export function headers({ loaderHeaders }: { loaderHeaders: Headers }) {
  const headers = new Headers(loaderHeaders);
  headers.set("Cache-Control", "private, no-store");
  return headers;
}

export async function loader({ request }: Route.LoaderArgs) {
  const session = await publicSession(request);
  if (!session) return { edition: null, user: null, preferences: null, previewTheme: undefined, preview: false };
  const params = new URL(request.url).searchParams;
  const preview = params.get("editionPreview");
  const previewTheme = preview && params.get("previewTheme") === "dark" ? "dark" : preview ? "light" : undefined;
  const [editions, profile] = await Promise.all([
    catalogue(session.supabase, ["edition"], { limit: 1 }),
    session.user ? session.supabase.from("wisnip_profiles").select("settings").eq("user_id", session.user.id).maybeSingle() : null,
  ]);
  return data({ edition: preview ? await editionPreview(request, preview) : editions[0] ?? null, previewTheme, preview: !!preview,
    user: session.user ? { id: session.user.id, name: session.user.user_metadata.full_name || session.user.email || "Account" } : null,
    preferences: profile?.data?.settings ?? null,
  }, { headers: session.headers });
}

type Overlay = { type: "auth"; reason: string } | { type: "library"; id: string } | { type: "panel"; title: string; body: ReactNode };
type Platform = { edition: Publication | null; user: { id: string; name: string } | null;
  preferences: { appearance?: string; audio?: boolean; narration?: string; subtitles?: string } | null;
  preview: boolean; blocked: boolean; open: (value: Overlay) => void; muted: boolean; setMuted: (value: boolean) => void };
const Context = createContext<Platform | null>(null);
export function usePlatform() { return useContext(Context)!; }

const sections = [
  ["/", "Home", House], ["/flow", "Flow", Waves], ["/journeys", "Journeys", Clapperboard],
  ["/clusters", "Clusters", MessagesSquare], ["/library", "Library", LibraryBig],
] as const;

export function Modal({ title, children, close, sheet = false, visible = true }: { title: string; children: ReactNode; close: () => void; sheet?: boolean; visible?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const scrollTop = useRef(0);
  const heading = useId();
  useEffect(() => {
    if (!visible) return;
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement | null;
    dialog.showModal();
    dialog.scrollTop = scrollTop.current;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      scrollTop.current = dialog.scrollTop;
      dialog.close();
      document.body.style.overflow = overflow;
      previous?.focus({ preventScroll: true });
    };
  }, [visible]);
  return <dialog className={sheet ? "wp-modal wp-explore-sheet wp-flow-scrollbar" : "wp-modal"} ref={ref} aria-labelledby={heading} onCancel={(event) => { event.preventDefault(); close(); }}
    onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
    <div className="wp-modal-body">
      <header><h2 id={heading}>{title}</h2><button aria-label="Close dialog" onClick={close}>×</button></header>
      {children}
    </div>
  </dialog>;
}

function Definition({ id, open }: { id: string; open: Platform["open"] }) {
  const [entry, setEntry] = useState<Publication | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    fetch("/public-definition/" + encodeURIComponent(id), { signal: abort.signal })
      .then(response => { if (!response.ok) throw Error(); return response.json(); })
      .then(setEntry).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [id]);
  if (error) return <p role="alert">This Library entry is unavailable.</p>;
  if (!entry || !("body" in entry.metadata)) return <Skeleton variant="text" label="Loading definition"/>;
  return <article><span className="wp-kicker">{entry.metadata.entryType}</span><h3>{entry.metadata.title}</h3>
    <p className="wp-prose">{entry.metadata.body}</p>
    {entry.metadata.related.length > 0 && <div className="wp-actions">{entry.metadata.related.map((related, index) =>
      <button key={related} onClick={() => open({ type: "library", id: related })}>Related entry {index + 1}</button>)}</div>}
  </article>;
}

export default function PlatformLayout({ loaderData }: Route.ComponentProps) {
  const { edition, user, preferences, preview, previewTheme } = loaderData;
  const location = useLocation();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [muted, setMuted] = useState(true);
  useEffect(() => {
    const saved = localStorage.getItem("wisnip-muted");
    setMuted(preferences?.audio !== undefined ? !preferences.audio : saved !== "false");
  }, [preferences?.audio]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const appearance = preferences?.appearance ?? localStorage.getItem("wisnip-theme");
      document.documentElement.dataset.theme = appearance === "light" || appearance === "dark" ? appearance :
        media.matches ? "dark" : "light";
      if (preferences?.appearance) localStorage.setItem("wisnip-theme", preferences.appearance);
    };
    apply(); media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences?.appearance]);
  useEffect(() => { setOverlay(null); }, [location.pathname]);
  useEffect(() => {
    if (user && new URLSearchParams(location.search).has("oauth-return")) {
      const key = "wisnip-return-" + location.pathname;
      const saved = sessionStorage.getItem(key);
      if (saved) { window.scrollTo(0, Number(saved)); sessionStorage.removeItem(key); }
    }
  }, [location.pathname, location.search, user]);
  const navigation = useNavigation();
  const enteringFlow = navigation.location?.pathname === "/flow" && location.pathname !== "/flow";
  const [showFlowSkeleton, setShowFlowSkeleton] = useState(false);
  useEffect(() => {
    if (!enteringFlow) { setShowFlowSkeleton(false); return; }
    const id = setTimeout(() => setShowFlowSkeleton(true), 180);
    return () => clearTimeout(id);
  }, [enteringFlow]);
  const next = location.pathname + location.search;
  return <div className="wp-platform" data-preview-theme={previewTheme} style={editionStyle(edition && "accent" in edition.metadata ? edition.metadata : undefined)}>
    <Context.Provider value={{ edition, user, preferences, preview, blocked: !!overlay, open: setOverlay, muted,
      setMuted: value => { setMuted(value); localStorage.setItem("wisnip-muted", String(value)); } }}>
      <a className="wp-skip" href="#main">Skip to content</a>
      <header className="wp-top"><div className="wp-nav-inner">
        <Link to="/" className="wp-brand"><img src={logo} alt="" width={44} height={44}/><span>Wisnip</span></Link>
        <nav aria-label="Primary" className="wp-desktop">{sections.map(([url, label]) =>
          <NavLink prefetch="intent" to={url} key={url} end={url === "/"}>{label}</NavLink>)}</nav>
        <div className="wp-account">
          <Link to="/library?search=1" prefetch="intent" aria-label="Search"><Search size={21} strokeWidth={1.75}/></Link>
          {user ? <details className="wp-account-menu"><summary aria-label="Account"><CircleUserRound size={23} strokeWidth={1.75}/></summary>
            <div onClick={event => { if ((event.target as HTMLElement).closest("a")) event.currentTarget.parentElement?.removeAttribute("open"); }}>
              <Link to="/profile" prefetch="intent"><CircleUserRound size={18} strokeWidth={1.75}/>Profile</Link>
              <Link to="/settings" prefetch="intent"><Settings size={18} strokeWidth={1.75}/>Settings</Link>
            </div></details>
            : <Link to={"/sign-in?" + new URLSearchParams({ next })} aria-label="Sign in">
              <CircleUserRound size={23} strokeWidth={1.75}/><span className="wp-signin-label">Sign in</span>
            </Link>}
        </div>
      </div></header>
      <main id="main"><div hidden={enteringFlow && showFlowSkeleton}><Outlet /></div>
        {enteringFlow && showFlowSkeleton && <section className="wp-wrap wp-flow">
          <Skeleton variant="subject-carousel" label="Loading subjects"/>
          <Skeleton variant="flow-card" label="Loading Flows"/>
        </section>}
      </main>
      <nav aria-label="Mobile primary" className="wp-bottom">{sections.map(([url, label, Icon]) =>
        <NavLink prefetch="intent" to={url} key={url} end={url === "/"}><Icon size={20} strokeWidth={1.75}/><span>{label}</span></NavLink>)}</nav>
      {overlay && <Modal key={overlay.type} title={overlay.type === "auth" ? "Sign in to Wisnip" : overlay.type === "library" ? "Library" : overlay.title}
        close={() => setOverlay(null)}>
        {overlay.type === "library" && <Definition key={overlay.id} id={overlay.id} open={setOverlay}/>}
        {overlay.type === "panel" && overlay.body}
        {overlay.type === "auth" && <><p>{overlay.reason}</p>
          <Link className="wp-button wp-primary" to={"/sign-in?" + new URLSearchParams({ next })} onClick={() =>
            sessionStorage.setItem("wisnip-return-" + location.pathname, String(window.scrollY))}>Sign in</Link>
          <button onClick={() => setOverlay(null)}>Keep browsing</button></>}
      </Modal>}
    </Context.Provider>
  </div>;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = typeof error === "object" && error && "status" in error ? error.status : 500;
  return <main className="wp-platform wp-wrap"><h1>{status === 404 ? "Page unavailable" : "Wisnip couldn’t load this page"}</h1>
    <Link to="/">Return home</Link></main>;
}
