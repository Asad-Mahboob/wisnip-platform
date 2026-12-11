import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { Bell } from "lucide-react";
import { useUnreadNotifications } from "./notifications";
import "./notification-bell.css";

const loadCenter = () => import("./notification-center");
const NotificationCenter = lazy(loadCenter);
const wide = () => matchMedia("(min-width: 760px)").matches;

/**
 * Header bell. On wide screens it opens the notification centre as a popover
 * (playback keeps running underneath); on phones it links to /notifications.
 * The centre's code loads on first hover, focus or open.
 */
export function NotificationBell() {
  const unread = useUnreadNotifications();
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLAnchorElement>(null);
  const panel = useId();

  useEffect(() => setOpen(false), [location.pathname, location.search]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    const narrow = () => !wide() && setOpen(false);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    window.addEventListener("resize", narrow);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
      window.removeEventListener("resize", narrow);
    };
  }, [open]);

  const count = unread ? (unread > 99 ? "99+" : String(unread)) : "";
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
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !wide()) return;
        event.preventDefault();
        setOpen(value => !value);
      }}
    >
      <Bell size={21} strokeWidth={1.75} aria-hidden="true"/>
      {count && <span className="wp-bell-badge" aria-hidden="true">{count}</span>}
    </Link>
    {open && <div id={panel} className="wp-bell-popover" role="dialog" aria-label="Notifications">
      <Suspense fallback={<div role="status" style={{ minHeight: "12rem" }}><span className="sr-only">Loading notifications</span></div>}>
        <NotificationCenter variant="popover" onNavigate={() => setOpen(false)}/>
      </Suspense>
    </div>}
  </div>;
}
