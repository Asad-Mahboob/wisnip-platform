import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Link } from "react-router";
import { Bell, Check, CheckCheck, Compass, Heart, Megaphone, MessageCircle, Settings, Sparkles, X } from "lucide-react";
import {
  fetchNotificationPage,
  notificationStore,
  type NotificationItem,
} from "./notifications";
import "./notifications.css";

/**
 * The notification list, used by the header popover and the /notifications
 * page. Loaded on demand; nothing here runs until a member opens it.
 */
type State =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; items: NotificationItem[]; next: string | null; more: "idle" | "loading" | "error" };

export default function NotificationCenter({ variant, onNavigate, onClose, headingId }: {
  variant: "popover" | "page";
  onNavigate?: () => void;
  onClose?: () => void;
  headingId?: string;
}) {
  useSyncExternalStore(notificationStore.subscribe, notificationStore.getVersion, notificationStore.getVersion);
  const generation = notificationStore.getGeneration();
  const unread = notificationStore.getUnread() ?? 0;
  const [state, setState] = useState<State>({ status: "loading" });
  const [markingAll, setMarkingAll] = useState<"idle" | "pending" | "error">("idle");
  const request = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (variant === "popover") heading.current?.focus({ preventScroll: true });
  }, [variant]);

  const load = useCallback(async (quiet: boolean) => {
    const id = ++request.current;
    if (!quiet) setState({ status: "loading" });
    try {
      const page = await fetchNotificationPage(null);
      if (id === request.current) setState({ status: "ready", items: page.items, next: page.next, more: "idle" });
    } catch {
      // A quiet reload keeps what is on screen; without content, show the error.
      if (id === request.current) setState(current => quiet && current.status === "ready" ? current : { status: "error" });
    }
  }, []);

  // First page on open; quiet reloads when new notifications arrive while open.
  const loaded = useRef(false);
  useEffect(() => {
    void load(loaded.current);
    loaded.current = true;
  }, [generation, load]);

  async function loadMore() {
    if (state.status !== "ready" || !state.next || state.more === "loading") return;
    const id = request.current;
    setState({ ...state, more: "loading" });
    try {
      const page = await fetchNotificationPage(state.next);
      if (id !== request.current) return;
      setState(current => {
        if (current.status !== "ready") return current;
        // Grouped notifications can move between pages; keep the first copy.
        const seen = new Set(current.items.map(item => item.id));
        return { status: "ready", items: [...current.items, ...page.items.filter(item => !seen.has(item.id))],
          next: page.next, more: "idle" };
      });
    } catch {
      if (id === request.current) setState(current => current.status === "ready" ? { ...current, more: "error" } : current);
    }
  }

  async function markAll() {
    setMarkingAll("pending");
    setMarkingAll(await notificationStore.markAllRead() ? "idle" : "error");
  }

  const items = state.status === "ready" ? state.items : [];
  const anyUnread = unread > 0 || items.some(item => !notificationStore.isRead(item));

  return <section className={"wp-notifications wp-notifications-" + variant} aria-labelledby={headingId ?? "wp-notifications-title"}>
    <header className="wp-notifications-header">
      {variant === "popover"
        ? <h2 id={headingId ?? "wp-notifications-title"} tabIndex={-1} ref={heading}>Notifications</h2>
        : <h2 id={headingId ?? "wp-notifications-title"} className="wp-notifications-summary">
          {state.status !== "ready" ? "" : unread ? (unread > 99 ? "99+" : unread) + " unread" : "All caught up"}
        </h2>}
      <div className="wp-notifications-tools">
        <button type="button" className="wp-notifications-action" onClick={() => void markAll()}
          disabled={!anyUnread || markingAll === "pending"} aria-busy={markingAll === "pending"}
          aria-label="Mark all as read" title="Mark all as read">
          <CheckCheck size={16} aria-hidden="true"/>
          <span className="wp-notifications-action-label">Mark all as read</span>
        </button>
        <Link to="/settings#notifications" className="wp-notifications-icon" aria-label="Notification settings"
          title="Notification settings" onClick={onNavigate}>
          <Settings size={17} aria-hidden="true"/>
        </Link>
        {onClose && <button type="button" className="wp-notifications-icon" aria-label="Close notifications"
          title="Close" onClick={onClose}>
          <X size={17} aria-hidden="true"/>
        </button>}
      </div>
    </header>
    {markingAll === "error" && <p className="wp-notifications-alert" role="alert">Couldn’t mark everything as read. Try again.</p>}
    <div className="wp-notifications-body">
      {state.status === "loading" && <NotificationSkeleton/>}
      {state.status === "error" && <div className="wp-notifications-state" role="alert">
        <p><strong>Notifications didn’t load.</strong> Check your connection and try again.</p>
        <button type="button" className="wp-button" onClick={() => void load(false)}>Try again</button>
      </div>}
      {state.status === "ready" && !items.length && <div className="wp-notifications-state">
        <span className="wp-notifications-empty-icon" aria-hidden="true"><Bell size={22} strokeWidth={1.6}/></span>
        <p><strong>You’re all caught up.</strong> Replies, likes and new Journeys will appear here.</p>
      </div>}
      {items.length > 0 && <ul className="wp-notification-list">
        {items.map(item => <NotificationRow key={item.id} item={item} onNavigate={onNavigate}/>)}
      </ul>}
      {state.status === "ready" && state.next && <div className="wp-notifications-more">
        <button type="button" className="wp-button" onClick={() => void loadMore()} disabled={state.more === "loading"}
          aria-busy={state.more === "loading"}>
          {state.more === "loading" ? "Loading…" : state.more === "error" ? "Couldn’t load more. Try again" : "Show earlier notifications"}
        </button>
      </div>}
    </div>
  </section>;
}

function NotificationRow({ item, onNavigate }: { item: NotificationItem; onNavigate?: () => void }) {
  const read = notificationStore.isRead(item);
  const { icon, kicker, message } = describe(item);
  const time = <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>{relativeTime(item.at)}</time>;
  const content = <>
    <span className={"wp-notification-icon wp-notification-icon-" + item.kind} aria-hidden="true">{icon}</span>
    <span className="wp-notification-copy">
      {kicker && <span className="wp-notification-kicker">{kicker}</span>}
      <span className="wp-notification-message">{message}</span>
      {item.excerpt && <span className="wp-notification-excerpt">{item.excerpt}</span>}
      <span className="wp-notification-meta">{time}{!item.href && " · No longer available"}</span>
    </span>
  </>;
  const open = () => {
    void notificationStore.markRead([item]);
    onNavigate?.();
  };
  return <li className={"wp-notification" + (read ? "" : " wp-notification-unread")}>
    {item.href
      ? <Link to={item.href} className="wp-notification-main" onClick={open}>
        {content}{!read && <span className="sr-only"> (unread)</span>}
      </Link>
      : <div className="wp-notification-main">{content}</div>}
    {!read
      ? <button type="button" className="wp-notification-read" onClick={() => void notificationStore.markRead([item])}
        aria-label="Mark as read" title="Mark as read">
        <span className="wp-notification-dot" aria-hidden="true"/><Check size={15} aria-hidden="true"/>
      </button>
      : <span className="wp-notification-read-spacer" aria-hidden="true"/>}
  </li>;
}

function people(item: NotificationItem): ReactNode {
  const actor = item.actor ?? "A Wisnip member";
  const others = item.actorCount - 1;
  if (others <= 0) return <strong>{actor}</strong>;
  return <><strong>{actor}</strong> and {others === 1 ? "1 other" : others + " others"}</>;
}

function describe(item: NotificationItem): { icon: ReactNode; kicker?: string; message: ReactNode } {
  const subject = item.subject === "response" ? "response" : "Snip";
  switch (item.kind) {
    case "reply":
      return { icon: <MessageCircle size={17}/>, message: <>{people(item)} replied to your {subject}</> };
    case "like":
      return { icon: <Heart size={17}/>, message: <>{people(item)} liked your {subject}</> };
    case "journey":
      return { icon: <Compass size={17}/>, kicker: "New Journey", message: <strong>{item.title}</strong> };
    case "release":
      return { icon: <Sparkles size={17}/>, kicker: "New on Wisnip", message: <strong>{item.title}</strong> };
    default:
      return { icon: <Megaphone size={17}/>, kicker: "From Wisnip", message: <strong>{item.title}</strong> };
  }
}

const dateFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });
const yearFormat = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric" });

export function relativeTime(value: string, now = Date.now()) {
  const seconds = Math.max(0, Math.round((now - Date.parse(value)) / 1000));
  if (seconds < 60) return "Just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + " min ago";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);
  if (days === 1) return "Yesterday";
  if (days < 7) return days + " days ago";
  const date = new Date(value);
  return (date.getFullYear() === new Date(now).getFullYear() ? dateFormat : yearFormat).format(date);
}

function NotificationSkeleton() {
  return <div role="status" className="wp-notification-skeleton">
    <span className="sr-only">Loading notifications</span>
    {[0, 1, 2, 3].map(index => <div key={index} aria-hidden="true">
      <i className="wp-skeleton-block"/><span><i className="wp-skeleton-block"/><i className="wp-skeleton-block"/></span>
    </div>)}
  </div>;
}
