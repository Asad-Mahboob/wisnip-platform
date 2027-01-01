import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { Bell } from "lucide-react";
import { useUnreadNotifications } from "./notifications";
import "./notification-bell.css";

const loadCenter = () => import("./notification-center");
const NotificationCenter = lazy(loadCenter);

const narrowQuery = () =>
  typeof matchMedia === "function" && matchMedia("(max-width: 759px)").matches;

/**
 * Header bell. Opens the notification centre as a popover on wide screens
 * (playback keeps running underneath) and as a right-side drawer on phones —
 * there is no dedicated notifications page. The drawer portals into the
 * platform root (not the body) so it keeps the Edition theme tokens while its
 * fixed layer still stacks above the sticky header and the mobile nav. The
 * centre's code loads on first hover, focus or open.
 */
export function NotificationBell() {
  const unread = useUnreadNotifications();
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(narrowQuery);
  const location = useLocation();
  const root = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const panel = useId();

  useEffect(() => setOpen(false), [location.pathname, location.search]);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const media = matchMedia("(max-width: 759px)");
    const change = () => setNarrow(media.matches);
    media.addEventListener("change", change);
    return () => media.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !layer.current?.contains(target))
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const count = unread ? (unread > 99 ? "99+" : String(unread)) : "";
  const centre =
    <div id={panel} className="wp-bell-popover" role="dialog" aria-label="Notifications">
      <Suspense fallback={<div role="status" style={{ minHeight: "12rem" }}><span className="sr-only">Loading notifications</span></div>}>
        <NotificationCenter variant="popover" onNavigate={() => setOpen(false)} onClose={() => setOpen(false)}/>
      </Suspense>
    </div>;
  return <div className="wp-bell" ref={root}>
    <Link
      ref={trigger}
      to="/notifications"
      className="wp-bell-button"
      aria-label={count ? `Notifications, ${unread! > 99 ? "more than 99" : count} unread` : "Notifications"}
      aria-expanded={open}
      aria-controls={open ? panel : undefined}
      onPointerEnter={() => void loadCenter()}
      onFocus={() => void loadCenter()}
      onClick={event => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        setOpen(value => !value);
      }}
    >
      <Bell size={21} strokeWidth={1.75} aria-hidden="true"/>
      {count && <span className="wp-bell-badge" aria-hidden="true">{count}</span>}
    </Link>
    {open && (narrow
      ? createPortal(
        <div className="wp-bell-layer" ref={layer}>
          <div className="wp-bell-scrim" onClick={() => setOpen(false)} aria-hidden="true"/>
          {centre}
        </div>,
        // Only reachable after a client-side open, so `document` exists here.
        // Staying inside .wp-platform keeps the Edition theme tokens
        // (--wp-surface, --wp-text, ...) and platform-scoped notification
        // styles; a portal to document.body sits outside the platform and
        // loses all of them.
        root.current?.closest<HTMLElement>(".wp-platform") ?? document.body)
      : centre)}
  </div>;
}
