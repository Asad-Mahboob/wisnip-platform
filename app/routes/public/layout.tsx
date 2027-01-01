import { clustersEnabled } from "../../public/features";
import logo from "../../public/wisnip-logo.webp";
import interLatin from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import {
  PublicPageSkeleton,
  Skeleton,
  useDelayedFlag,
} from "../../public/skeleton";
import { routeIntent } from "../../public/route-preload";
import { editionPreview } from "../../public/preview.server";
import {
  data,
  Link,
  NavLink,
  Outlet,
  useLocation,
  useNavigate,
  useNavigation,
  useRouteError,
  useRevalidator,
} from "react-router";
import type { ShouldRevalidateFunctionArgs } from "react-router";
import {
  CircleUserRound,
  Clapperboard,
  House,
  LibraryBig,
  LogOut,
  X,
  MessagesSquare,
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
  memo,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { Route } from "./+types/layout";
import { publicRequest } from "../../public/data.server";
import { platformStatus } from "../../public/maintenance.server";
import { editionStyle } from "../../public/theme";
import type { Publication } from "../../catalogue/published.server";
import "@fontsource-variable/inter";
import "../../public/platform.css";

import { BrowserFlowHistory } from "../../public/flow-history.browser";
import {
  interactionStore,
  type InteractionAction,
} from "../../public/interactions";
import { notificationStore } from "../../public/notifications";
import { NotificationBell } from "../../public/notification-bell";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { Analytics } from "@vercel/analytics/react";

const LibraryDetail = lazy(() => import("../../public/library-detail"));

export function links() {
  return [
    // The Latin subset covers almost all content; preloading it lets text
    // render in the final face without a late swap that re-wraps lines.
    {
      rel: "preload",
      href: interLatin,
      as: "font",
      type: "font/woff2",
      crossOrigin: "anonymous",
    },
  ];
}
export function meta() {
  return [{ title: "Wisnip" }];
}
export function headers({ loaderHeaders }: { loaderHeaders: Headers }) {
  const headers = new Headers(loaderHeaders);
  // Signed-in pages are personal and never stored. Anonymous pages are still
  // never shared-cached, but may be kept by the browser and revalidated, which
  // makes them eligible for the back/forward cache on mobile.
  const anonymous = headers.get("X-Wisnip-Viewer") === "anonymous";
  headers.delete("X-Wisnip-Viewer");
  headers.set(
    "Cache-Control",
    anonymous ? "private, no-cache" : "private, no-store",
  );
  headers.append("Vary", "Cookie");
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
      maintenance: null,
    };
  const params = new URL(request.url).searchParams;
  const preview = params.get("editionPreview");
  const previewTheme =
    preview && params.get("previewTheme") === "dark"
      ? "dark"
      : preview
        ? "light"
        : undefined;
  const [edition, viewer, status] = await Promise.all([
    preview ? editionPreview(request, preview) : session.readEdition(),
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
    platformStatus(session.supabase),
  ]);
  const { user, profile } = viewer;
  if (!user && !session.headers.has("Set-Cookie"))
    session.headers.set("X-Wisnip-Viewer", "anonymous");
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
      maintenance: status.maintenance ? status : null,
    },
    { headers: session.headers },
  );
}

/** How long a navigation may take before its destination placeholder appears. */
const placeholderDelay = 280;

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

export type AuthIntent = { action: InteractionAction; target: string };
type Overlay =
  | { type: "auth"; reason: string; intent?: AuthIntent; error?: string }
  | { type: "sign-out" }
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
    notifyReplies?: boolean;
    notifyReactions?: boolean;
    notifyReleases?: boolean;
    notifyAnnouncements?: boolean;
  } | null;
  flowHistory: BrowserFlowHistory;
  preview: boolean;
  blocked: boolean;
  open: (value: Overlay) => void;
  signOut: () => void;
  muted: boolean;
  setMuted: (value: boolean) => void;
};
const Context = createContext<Platform | null>(null);
export function usePlatform() {
  return useContext(Context)!;
}

const sections = (
  [
    ["/", "Home", House],
    ["/flow", "Flow", Waves],
    ["/journeys", "Journeys", Clapperboard],
    ["/clusters", "Clusters", MessagesSquare],
    ["/library", "Library", LibraryBig],
  ] as const
).filter(([url]) => clustersEnabled || url !== "/clusters");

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
      // A press on the backdrop targets the dialog itself (its children fill
      // the box). Close on pointerdown as well as click so touch browsers that
      // do not synthesise a backdrop click still dismiss the dialog.
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) close();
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
          <button
            type="button"
            className="wp-dialog-close"
            aria-label="Close dialog"
            onClick={close}
          >
            <X size={20} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function GoogleMark() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

const authIntentKey = "wisnip-auth-intent";

/** Starts Google OAuth directly from the modal (no intermediate page). */
function AuthDialog({
  reason,
  error,
  intent,
  next,
  close,
}: {
  reason: string;
  error?: string;
  intent?: AuthIntent;
  next: string;
  close: () => void;
}) {
  const [connecting, setConnecting] = useState(false);
  useEffect(() => {
    // Returning with the back button from Google restores this page from the
    // back/forward cache; the button must not stay in its loading state.
    const reset = () => setConnecting(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  return (
    <form
      method="post"
      action="/auth/login"
      className="wp-auth-form"
      onSubmit={() => {
        setConnecting(true);
        try {
          sessionStorage.setItem(
            "wisnip-return-" + new URL(next, location.origin).pathname,
            String(window.scrollY),
          );
          if (intent)
            sessionStorage.setItem(authIntentKey, JSON.stringify(intent));
          else sessionStorage.removeItem(authIntentKey);
        } catch {
          // The return still works without storage; only scroll and intent are lost.
        }
      }}
    >
      <p className="wp-auth-reason">{reason}</p>
      {error && (
        <p className="wp-auth-error" role="alert">
          {error}
        </p>
      )}
      <input type="hidden" name="next" value={next} />
      <div className="wp-dialog-actions">
        <button
          type="submit"
          className="wp-google-button"
          disabled={connecting}
          aria-busy={connecting}
        >
          {connecting ? (
            <span className="wp-spinner" aria-hidden="true" />
          ) : (
            <GoogleMark />
          )}
          <span>
            {connecting ? "Connecting to Google…" : "Continue with Google"}
          </span>
        </button>
        <button type="button" onClick={close}>
          Keep browsing
        </button>
      </div>
    </form>
  );
}

function SignOutDialog({
  userId,
  close,
}: {
  userId: string;
  close: () => void;
}) {
  const [state, setState] = useState<"idle" | "pending" | "error">("idle");
  const location = useLocation();
  async function signOut() {
    setState("pending");
    // Deliver likes and saves that are still syncing before the session ends.
    await interactionStore.flushAll();
    try {
      const response = await fetch("/auth/logout", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) throw new Error("Sign-out failed.");
      interactionStore.clear(userId);
      try {
        for (const key of Object.keys(sessionStorage)) {
          if (
            key.startsWith("wisnip-position-" + userId) ||
            key === authIntentKey
          )
            sessionStorage.removeItem(key);
        }
      } catch {
        // Storage may be unavailable.
      }
      // A full load discards every account-specific client cache.
      const privatePage = /^\/(profile|settings|notifications)(\/|$)/.test(
        location.pathname,
      );
      window.location.replace(
        privatePage ? "/" : location.pathname + location.search,
      );
    } catch {
      setState("error");
    }
  }
  return (
    <>
      <p>
        You’ll stay on Wisnip and can keep exploring. Your saved items and
        history stay with your account.
      </p>
      {state === "error" && (
        <p className="wp-auth-error" role="alert">
          Sign-out didn’t complete. Check your connection and try again.
        </p>
      )}
      <div className="wp-dialog-actions">
        <button
          type="button"
          className="wp-danger"
          onClick={() => void signOut()}
          disabled={state === "pending"}
          aria-busy={state === "pending"}
        >
          {state === "pending" ? "Signing out…" : "Sign out"}
        </button>
        <button type="button" onClick={close} disabled={state === "pending"}>
          Cancel
        </button>
      </div>
    </>
  );
}

export function useSignOut() {
  return usePlatform().signOut;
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

/**
 * The account dropdown. A native <details> stays open until its summary is
 * clicked again, so outside presses and Escape close it explicitly — the
 * bell popover and every dialog already behave this way; the menu now matches.
 */
function AccountMenu({
  openOverlay,
}: {
  openOverlay: (value: Overlay) => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const summary = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const press = (event: PointerEvent) => {
      if (!details.current?.contains(event.target as Node))
        details.current?.removeAttribute("open");
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      details.current?.removeAttribute("open");
      summary.current?.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", press);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return (
    <details
      className="wp-account-menu"
      ref={details}
      onToggle={(event) =>
        setOpen((event.target as HTMLDetailsElement).open)
      }
    >
      <summary ref={summary} aria-label="Account">
        <CircleUserRound size={23} strokeWidth={1.75} />
      </summary>
      <div
        onClick={(event) => {
          if ((event.target as HTMLElement).closest("a"))
            event.currentTarget.parentElement?.removeAttribute("open");
        }}
      >
        <Link to="/profile" {...routeIntent("/profile")}>
          <CircleUserRound size={18} strokeWidth={1.75} />
          Profile
        </Link>
        <Link to="/settings" {...routeIntent("/settings")}>
          <Settings size={18} strokeWidth={1.75} />
          Settings
        </Link>
        <button
          type="button"
          onClick={(event) => {
            event.currentTarget
              .closest("details")
              ?.removeAttribute("open");
            openOverlay({ type: "sign-out" });
          }}
        >
          <LogOut size={18} strokeWidth={1.75} />
          Sign out
        </button>
      </div>
    </details>
  );
}

// Navigation does not depend on dialogs; memoising it keeps opening a dialog
// from re-rendering every navigation link (interaction latency).
const SiteHeader = memo(function SiteHeader({
  user,
  onNavigate,
  openOverlay,
}: {
  user: Platform["user"];
  onNavigate: (event: MouseEvent<HTMLAnchorElement>) => void;
  openOverlay: (value: Overlay) => void;
}) {
  const showNavigationIntent = onNavigate;
  return (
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
              {...routeIntent(url)}
              to={url}
              key={url}
              end={url === "/"}
            >
              {label}
            </NavLink>
          ))}
        </nav>
        <div className="wp-account">
          {user && <NotificationBell />}
          {user ? (
            <AccountMenu openOverlay={openOverlay} />
          ) : (
            <button
              type="button"
              className="wp-guest-account"
              onClick={() =>
                openOverlay({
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
  );
});

const MobileNav = memo(function MobileNav({
  onNavigate,
}: {
  onNavigate: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const showNavigationIntent = onNavigate;
  return (
    <nav aria-label="Mobile primary" className="wp-bottom">
      {sections.map(([url, label, Icon]) => (
        <NavLink
          onClick={showNavigationIntent}
          {...routeIntent(url)}
          to={url}
          key={url}
          end={url === "/"}
        >
          <Icon size={20} strokeWidth={1.75} />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
});

export default function PlatformLayout({ loaderData }: Route.ComponentProps) {
  const { edition, user, preferences, preview, previewTheme } = loaderData;
  const { revalidate } = useRevalidator();
  const flowHistory = useMemo(
    () => new BrowserFlowHistory(user?.id),
    [user?.id],
  );
  useEffect(
    () => (preview ? undefined : flowHistory.start(() => { if (window.location.pathname === "/") void revalidate(); })),
    [flowHistory, preview],
  );
  const location = useLocation();
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    // Authentication outcomes return to the original page; reopen the modal
    // there with an explanation and remove the marker from the address.
    const params = new URLSearchParams(location.search);
    const outcome = params.get("authError");
    if (!outcome) return;
    params.delete("authError");
    const search = params.toString();
    navigate(
      {
        pathname: location.pathname,
        search: search ? "?" + search : "",
        hash: location.hash,
      },
      { replace: true, preventScrollReset: true },
    );
    if (outcome === "logout") return;
    if (!user)
      setOverlay({
        type: "auth",
        reason:
          "Sign in to save discoveries, pick up where you left off and join the conversation.",
        error:
          outcome === "cancelled"
            ? "Google sign-in was cancelled."
            : "Sign-in didn’t finish. Please try again.",
      });
  }, [location.search]);
  useEffect(() => {
    interactionStore.setOwner(user?.id ?? null);
    notificationStore.setOwner(user?.id ?? null);
    interactionStore.setAuthHandler(() =>
      setOverlay({
        type: "auth",
        reason:
          "Your session ended. Sign in again to keep your likes and saves.",
      }),
    );
    return () => interactionStore.setAuthHandler(null);
  }, [user?.id]);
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
      try {
        const key = "wisnip-return-" + location.pathname;
        const saved = sessionStorage.getItem(key);
        if (saved) {
          window.scrollTo(0, Number(saved));
          sessionStorage.removeItem(key);
        }
        // Complete the like or save that prompted sign-in.
        const intent = JSON.parse(
          sessionStorage.getItem(authIntentKey) ?? "null",
        ) as AuthIntent | null;
        sessionStorage.removeItem(authIntentKey);
        if (
          intent &&
          (intent.action === "like" || intent.action === "save") &&
          /^[0-9a-f-]{36}$/i.test(intent.target)
        ) {
          interactionStore.ensure(intent.target, intent.action, true);
        }
      } catch {
        // Storage can be unavailable; signing in still succeeded.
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
  // The current page stays in place while the next one loads; the
  // destination's placeholder replaces it only when loading is slow enough to
  // notice. Most navigations finish first and swap directly, without a
  // placeholder flash. Nothing waits on this: content renders as soon as its
  // data arrives.
  const showPlaceholder = useDelayedFlag(
    destination ? destination.pathname + destination.search : null,
    placeholderDelay,
  );
  const requestedLink = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (navigation.state !== "idle") return;
    requestedLink.current?.removeAttribute("data-requested");
    requestedLink.current = null;
  }, [navigation.state, location.key]);
  const pathnameRef = useRef(location.pathname);
  pathnameRef.current = location.pathname;
  const showNavigationIntent = useCallback(
    (event: MouseEvent<HTMLAnchorElement>) => {
      const link = event.currentTarget;
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        link.pathname === pathnameRef.current
      )
        return;
      requestedLink.current?.removeAttribute("data-requested");
      requestedLink.current = link;
      link.setAttribute("data-requested", "");
    },
    [],
  );
  const nextParams = new URLSearchParams(location.search);
  nextParams.delete("oauth-return");
  nextParams.delete("authError");
  const next = location.pathname + (nextParams.size ? "?" + nextParams : "");
  // Opening a dialog must paint immediately (INP). Players react to
  // `blocked` by pausing, which re-renders every mounted player; that update
  // follows the dialog at lower priority instead of delaying its first paint.
  const deferredOverlay = useDeferredValue(overlay);
  const blocked = !!deferredOverlay || !!destination;
  const signOut = useCallback(() => setOverlay({ type: "sign-out" }), []);
  const changeMuted = useCallback((value: boolean) => {
    setMuted(value);
    browserPreference("wisnip-muted", String(value));
  }, []);
  const platform = useMemo<Platform>(
    () => ({
      edition,
      user,
      preferences,
      preview,
      flowHistory,
      blocked,
      open: setOverlay,
      signOut,
      muted,
      setMuted: changeMuted,
    }),
    [
      edition,
      user,
      preferences,
      preview,
      flowHistory,
      blocked,
      signOut,
      muted,
      changeMuted,
    ],
  );
  return (
    <div
      className="wp-platform"
      data-preview-theme={previewTheme}
      aria-busy={navigation.state === "loading"}
      style={editionStyle(
        edition && "accent" in edition.metadata ? edition.metadata : undefined,
      )}
    >
      <Context.Provider value={platform}>
        <a className="wp-skip" href="#main">
          Skip to content
        </a>
        <SiteHeader
          user={user}
          onNavigate={showNavigationIntent}
          openOverlay={setOverlay}
        />
        <main id="main" aria-busy={!!destination}>
          <div hidden={!!destination && showPlaceholder}>
            {loaderData.maintenance && location.pathname !== "/sign-in" ? (
              <section
                className="wp-maintenance"
                role="status"
                style={{
                  maxWidth: "36rem",
                  margin: "15vh auto",
                  padding: "0 1.5rem",
                  textAlign: "center",
                }}
              >
                <h1 style={{ fontSize: "1.75rem", fontWeight: 600 }}>
                  We'll be right back
                </h1>
                <p style={{ marginTop: "0.75rem", opacity: 0.75 }}>
                  {loaderData.maintenance.message ||
                    "Wisnip is undergoing scheduled maintenance. Please check back soon."}
                </p>
              </section>
            ) : (
              <Outlet />
            )}
          </div>
          {destination && showPlaceholder && (
            <PublicPageSkeleton
              pathname={destination.pathname}
              search={destination.search}
            />
          )}
        </main>
        <MobileNav onNavigate={showNavigationIntent} />
        {overlay && (
          <Modal
            key={overlay.type}
            title={
              overlay.type === "auth"
                ? "Sign in to Wisnip"
                : overlay.type === "sign-out"
                  ? "Sign out of Wisnip?"
                  : overlay.type === "library"
                    ? "Library"
                    : overlay.title
            }
            variant={
              overlay.type === "auth"
                ? "auth"
                : overlay.type === "sign-out"
                  ? "confirm"
                  : "default"
            }
            library={overlay.type === "library"}
            close={() => setOverlay(null)}
          >
            {overlay.type === "library" && (
              <Suspense
                fallback={
                  <div className="wp-library-detail">
                    <div className="wp-player wp-player-exploration">
                      <Skeleton
                        variant="exploration"
                        label="Loading Library entry"
                      />
                    </div>
                  </div>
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
              <AuthDialog
                reason={overlay.reason}
                error={overlay.error}
                intent={overlay.intent}
                next={next}
                close={() => setOverlay(null)}
              />
            )}
            {overlay.type === "sign-out" && user && (
              <SignOutDialog userId={user.id} close={() => setOverlay(null)} />
            )}
          </Modal>
        )}
      </Context.Provider>
      {!preview && (
        <>
          <SpeedInsights />
          <Analytics />
        </>
      )}
    </div>
  );
}

export function ErrorBoundary() {
  // Only reached when the shell itself cannot load; route errors render
  // inside the layout through PublicErrorPage.
  const error = useRouteError();
  const status =
    typeof error === "object" && error && "status" in error
      ? error.status
      : 500;
  return (
    <div className="wp-platform">
      <header className="wp-top">
        <div className="wp-nav-inner">
          <a href="/" className="wp-brand">
            <img src={logo} alt="" width={44} height={44} />
            <span>Wisnip</span>
          </a>
        </div>
      </header>
      <main id="main" className="wp-wrap wp-error-page">
        <p className="wp-kicker">
          {status === 404 ? "Not found" : "Something went wrong"}
        </p>
        <h1>
          {status === 404
            ? "This page isn’t here"
            : "Wisnip couldn’t load this page"}
        </h1>
        <p className="wp-error-copy">
          Reload the page, or return home to keep exploring.
        </p>
        <div className="wp-error-actions">
          <a className="wp-button wp-primary" href="/">
            Return home
          </a>
        </div>
      </main>
    </div>
  );
}
