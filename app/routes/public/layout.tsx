import logo from "../../public/wisnip-logo.webp";
import { PublicPageSkeleton, Skeleton } from "../../public/skeleton";
import { editionPreview } from "../../public/preview.server";
import {
  data,
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigation,
  useRouteError,
} from "react-router";
import type { ShouldRevalidateFunctionArgs } from "react-router";
import {
  CircleUserRound,
  Clapperboard,
  House,
  LibraryBig,
  MessagesSquare,
  Search,
  Settings,
  Waves,
} from "lucide-react";
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Route } from "./+types/layout";
import { publicRequest } from "../../public/data.server";
import { activeEdition } from "../../public/library-theme.server";
import { editionStyle } from "../../public/theme";
import type { Publication } from "../../catalogue/published.server";
import "@fontsource-variable/inter";
import "../../public/platform.css";

import { BrowserFlowHistory } from "../../public/flow-history.browser";

const LibraryDetail = lazy(() => import("../../public/library-detail"));

export function links() {
  return [{ rel: "icon", type: "image/webp", href: logo }];
}
export function meta() {
  return [{ title: "Wisnip" }];
}
export function headers({ loaderHeaders }: { loaderHeaders: Headers }) {
  const headers = new Headers(loaderHeaders);
  headers.set("Cache-Control", "private, no-store");
  return headers;
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const session = publicRequest(request, context);
  if (!session)
    return {
      edition: null,
      user: null,
      preferences: null,
      previewTheme: undefined,
      preview: false,
    };
  const params = new URL(request.url).searchParams;
  const preview = params.get("editionPreview");
  const previewTheme =
    preview && params.get("previewTheme") === "dark"
      ? "dark"
      : preview
        ? "light"
        : undefined;
  const [edition, viewer] = await Promise.all([
    preview
      ? editionPreview(request, preview)
      : activeEdition(session.supabase),
    session.viewer.then(async (user) => ({
      user,
      profile: user
        ? await session.supabase
            .from("wisnip_profiles")
            .select("settings")
            .eq("user_id", user.id)
            .maybeSingle()
        : null,
    })),
  ]);
  const { user, profile } = viewer;
  return data(
    {
      edition,
      previewTheme,
      preview: !!preview,
      user: user
        ? {
            id: user.id,
            name: user.user_metadata.full_name || user.email || "Account",
          }
        : null,
      preferences: profile?.data?.settings ?? null,
    },
    { headers: session.headers },
  );
}

export function shouldRevalidate({
  currentUrl,
  nextUrl,
  formMethod,
  defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
  const flowFilterChange =
    !formMethod &&
    currentUrl.pathname === "/flow" &&
    nextUrl.pathname === "/flow" &&
    currentUrl.search !== nextUrl.search;
  if (
    flowFilterChange &&
    ["editionPreview", "previewTheme", "oauth-return"].every(
      (key) =>
        currentUrl.searchParams.get(key) === nextUrl.searchParams.get(key),
    )
  )
    return false;
  return defaultShouldRevalidate;
}

type Overlay =
  | { type: "auth"; reason: string }
  | { type: "library"; id: string }
  | { type: "panel"; title: string; body: ReactNode };
type Platform = {
  edition: Publication | null;
  user: { id: string; name: string } | null;
  preferences: {
    appearance?: string;
    audio?: boolean;
    narration?: string;
    subtitles?: string;
    subtitleVisibility?: boolean;
  } | null;
  flowHistory: BrowserFlowHistory;
  preview: boolean;
  blocked: boolean;
  open: (value: Overlay) => void;
  muted: boolean;
  setMuted: (value: boolean) => void;
};
const Context = createContext<Platform | null>(null);
export function usePlatform() {
  return useContext(Context)!;
}

const sections = [
  ["/", "Home", House],
  ["/flow", "Flow", Waves],
  ["/journeys", "Journeys", Clapperboard],
  ["/clusters", "Clusters", MessagesSquare],
  ["/library", "Library", LibraryBig],
] as const;

export function Modal({
  title,
  children,
  close,
  sheet = false,
  library = false,
  visible = true,
  variant = "default",
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  sheet?: boolean;
  library?: boolean;
  visible?: boolean;
  variant?: "default" | "auth" | "confirm";
}) {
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
  return (
    <dialog
      className={
        sheet
          ? "wp-modal wp-explore-sheet wp-flow-scrollbar"
          : library
            ? "wp-modal wp-library-modal"
            : `wp-modal wp-modal-${variant}`
      }
      ref={ref}
      aria-labelledby={heading}
      data-wisnip-theme-surface={library ? "" : undefined}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className="wp-modal-body"
        data-wisnip-theme-surface={sheet ? "" : undefined}
      >
        <header>
          <h2 id={heading}>{title}</h2>
          <button aria-label="Close dialog" onClick={close}>
            ×
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

function browserPreference(key: string, value?: string) {
  try {
    if (value !== undefined) localStorage.setItem(key, value);
    else return localStorage.getItem(key);
  } catch {
    // Playback and theme still work when the browser blocks storage.
  }
  return null;
}

export default function PlatformLayout({ loaderData }: Route.ComponentProps) {
  const { edition, user, preferences, preview, previewTheme } = loaderData;
  const flowHistory = useMemo(
    () => new BrowserFlowHistory(user?.id),
    [user?.id],
  );
  useEffect(
    () => (preview ? undefined : flowHistory.start()),
    [flowHistory, preview],
  );
  const location = useLocation();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [muted, setMuted] = useState(preferences?.audio === false);
  useEffect(() => {
    const saved = browserPreference("wisnip-muted");
    setMuted(
      preferences?.audio === undefined ? saved === "true" : !preferences.audio,
    );
  }, [preferences?.audio, user?.id]);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const appearance =
        preferences?.appearance ?? browserPreference("wisnip-theme");
      document.documentElement.dataset.theme =
        appearance === "light" || appearance === "dark"
          ? appearance
          : media.matches
            ? "dark"
            : "light";
      if (preferences?.appearance)
        browserPreference("wisnip-theme", preferences.appearance);
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [preferences?.appearance]);
  useEffect(() => {
    setOverlay(null);
  }, [location.pathname]);
  useEffect(() => {
    if (user && new URLSearchParams(location.search).has("oauth-return")) {
      const key = "wisnip-return-" + location.pathname;
      const saved = sessionStorage.getItem(key);
      if (saved) {
        window.scrollTo(0, Number(saved));
        sessionStorage.removeItem(key);
      }
    }
  }, [location.pathname, location.search, user]);
  const navigation = useNavigation();
  const pendingLocation = navigation.location;
  const changingPage =
    pendingLocation &&
    (pendingLocation.pathname !== location.pathname ||
      (pendingLocation.search !== location.search &&
        /^\/(journeys|clusters)(\/|$)/.test(location.pathname)));
  const destination =
    navigation.state === "loading" &&
    (!navigation.formMethod || navigation.formMethod === "GET") &&
    changingPage
      ? pendingLocation
      : undefined;
  const requestedLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (navigation.state !== "idle") return;
    requestedLink.current?.removeAttribute("data-requested");
    requestedLink.current = null;
  }, [navigation.state, location.key]);
  function showNavigationIntent(event: MouseEvent<HTMLAnchorElement>) {
    const link = event.currentTarget;
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      link.pathname === location.pathname
    )
      return;
    requestedLink.current?.removeAttribute("data-requested");
    requestedLink.current = link;
    link.setAttribute("data-requested", "");
  }
  const next = location.pathname + location.search;
  return (
    <div
      className="wp-platform"
      data-preview-theme={previewTheme}
      aria-busy={navigation.state === "loading"}
      style={editionStyle(
        edition && "accent" in edition.metadata ? edition.metadata : undefined,
      )}
    >
      <Context.Provider
        value={{
          edition,
          user,
          preferences,
          preview,
          flowHistory,
          blocked: !!overlay || !!destination,
          open: setOverlay,
          muted,
          setMuted: (value) => {
            setMuted(value);
            browserPreference("wisnip-muted", String(value));
          },
        }}
      >
        <a className="wp-skip" href="#main">
          Skip to content
        </a>
        <header className="wp-top">
          <div className="wp-nav-inner">
            <Link to="/" className="wp-brand">
              <img src={logo} alt="" width={44} height={44} />
              <span>Wisnip</span>
            </Link>
            <nav aria-label="Primary" className="wp-desktop">
              {sections.map(([url, label]) => (
                <NavLink
                  onClick={showNavigationIntent}
                  prefetch={url === "/flow" ? "none" : "intent"}
                  to={url}
                  key={url}
                  end={url === "/"}
                >
                  {label}
                </NavLink>
              ))}
            </nav>
            <div className="wp-account">
              <Link
                to="/library?search=1"
                prefetch="intent"
                aria-label="Search"
              >
                <Search size={21} strokeWidth={1.75} />
              </Link>
              {user ? (
                <details className="wp-account-menu">
                  <summary aria-label="Account">
                    <CircleUserRound size={23} strokeWidth={1.75} />
                  </summary>
                  <div
                    onClick={(event) => {
                      if ((event.target as HTMLElement).closest("a"))
                        event.currentTarget.parentElement?.removeAttribute(
                          "open",
                        );
                    }}
                  >
                    <Link to="/profile" prefetch="intent">
                      <CircleUserRound size={18} strokeWidth={1.75} />
                      Profile
                    </Link>
                    <Link to="/settings" prefetch="intent">
                      <Settings size={18} strokeWidth={1.75} />
                      Settings
                    </Link>
                  </div>
                </details>
              ) : (
                <button
                  type="button"
                  className="wp-guest-account"
                  onClick={() =>
                    setOverlay({
                      type: "auth",
                      reason:
                        "Sign in to access your profile, save discoveries and join the conversation.",
                    })
                  }
                  aria-label="Sign in to your profile"
                >
                  <CircleUserRound size={23} strokeWidth={1.75} />
                  <span className="wp-signin-label">Sign in</span>
                </button>
              )}
            </div>
          </div>
        </header>
        <main id="main" aria-busy={!!destination}>
          <div hidden={!!destination}>
            <Outlet />
          </div>
          {destination && (
            <PublicPageSkeleton
              pathname={destination.pathname}
              search={destination.search}
            />
          )}
        </main>
        <nav aria-label="Mobile primary" className="wp-bottom">
          {sections.map(([url, label, Icon]) => (
            <NavLink
              onClick={showNavigationIntent}
              prefetch={url === "/flow" ? "none" : "intent"}
              to={url}
              key={url}
              end={url === "/"}
            >
              <Icon size={20} strokeWidth={1.75} />
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        {overlay && (
          <Modal
            key={overlay.type}
            title={
              overlay.type === "auth"
                ? "Sign in to Wisnip"
                : overlay.type === "library"
                  ? "Library"
                  : overlay.title
            }
            variant={overlay.type === "auth" ? "auth" : "default"}
            library={overlay.type === "library"}
            close={() => setOverlay(null)}
          >
            {overlay.type === "library" && (
              <Suspense
                fallback={
                  <Skeleton variant="text" label="Loading Library entry" />
                }
              >
                <LibraryDetail
                  key={overlay.id}
                  id={overlay.id}
                  close={() => setOverlay(null)}
                />
              </Suspense>
            )}
            {overlay.type === "panel" && overlay.body}
            {overlay.type === "auth" && (
              <>
                <p className="wp-auth-reason">{overlay.reason}</p>
                <div className="wp-dialog-actions">
                  <Link
                    className="wp-button wp-primary"
                    to={"/sign-in?" + new URLSearchParams({ next })}
                    onClick={() =>
                      sessionStorage.setItem(
                        "wisnip-return-" + location.pathname,
                        String(window.scrollY),
                      )
                    }
                  >
                    Sign in
                  </Link>
                  <button type="button" onClick={() => setOverlay(null)}>
                    Keep browsing
                  </button>
                </div>
              </>
            )}
          </Modal>
        )}
      </Context.Provider>
    </div>
  );
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status =
    typeof error === "object" && error && "status" in error
      ? error.status
      : 500;
  return (
    <main className="wp-platform wp-wrap">
      <h1>
        {status === 404 ? "Page unavailable" : "Wisnip couldn’t load this page"}
      </h1>
      <Link to="/">Return home</Link>
    </main>
  );
}
