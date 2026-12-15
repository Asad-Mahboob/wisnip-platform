import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { AiPageContext } from "../../ai/types";
import { data, Outlet, useLocation, useNavigation } from "react-router";
import { AdminPlaceholder } from "../../components/admin/admin-loading";

import type { Route } from "./+types/layout";

import { requireProductionStaff } from "../../lib/admin.server";

import {
  AdminSidebar,
  adminNavigation,
} from "../../components/admin/admin-sidebar";

import { AdminHeader } from "../../components/admin/admin-header";

// Loaded only when a super administrator first opens the assistant.
const AiPanel = lazy(() => import("../../components/ai/ai-panel"));

const AI_MIN = 320;
const AI_MAX = 760;

function pageContext(pathname: string, search: string, title: string): AiPageContext {
  const params = new URLSearchParams(search);
  // The resource workspace identifies the open resource with ?resource= (and its revision).
  const id = params.get("id") ?? params.get("item") ?? (pathname === "/admin/resources" ? params.get("resource") : null);
  const revision = pathname === "/admin/resources" ? params.get("revision") : null;
  const review = /^\/admin\/production-review\/([A-Za-z0-9-]{1,64})$/.exec(pathname);
  const entity = review ? { type: "production", id: review[1] }
    : id && pathname === "/admin/studio" ? { type: "production", id }
    : id && pathname === "/admin/resources" ? { type: "resource", id }
    : id && /^\/admin\/(flow|journeys|library|subjects|topics|editions)$/.test(pathname) ? { type: "catalogue", id }
    : undefined;
  const kept = [...params].filter(([key]) => ["id", "item", "section", "resource", "revision"].includes(key));
  const selection = entity?.type === "resource" && revision ? [{ type: "resource-revision", id: revision }] : undefined;
  return { path: pathname + (kept.length ? "?" + new URLSearchParams(kept) : ""), title, entity, selection };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { user, roles, superAdmin, headers } = await requireProductionStaff(request, context);

  return data(
    {
      email: user.email,
      role: roles.join(", "),
      superAdmin,
    },
    { headers },
  );
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  const location = useLocation();
  const navigation = useNavigation();
  const destination = navigation.state === "loading" && !navigation.formMethod ? navigation.location : undefined;
  const changingPage = !!destination && destination.pathname !== location.pathname;
  const [showPending, setShowPending] = useState(false);
  useEffect(() => {
    setShowPending(false);
    if (!changingPage) return;
    const timer = setTimeout(() => setShowPending(true), 150);
    return () => clearTimeout(timer);
  }, [changingPage, destination?.pathname]);

  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [preferencesReady, setPreferencesReady] = useState(false);

  // Restore sidebar preference.
  useEffect(() => {
    try {
      const saved = localStorage.getItem("wisnip-admin-sidebar");

      setCollapsed(saved === "collapsed");
    } catch {
      // Storage may be unavailable.
    }

    setPreferencesReady(true);
  }, []);

  // Persist sidebar preference.
  useEffect(() => {
    if (!preferencesReady) return;

    try {
      localStorage.setItem(
        "wisnip-admin-sidebar",
        collapsed ? "collapsed" : "expanded",
      );
    } catch {
      // Storage may be unavailable.
    }
  }, [collapsed, preferencesReady]);

  // AI assistant panel: open state, width and expansion persist per browser.
  const [aiOpen, setAiOpen] = useState(false);
  const [aiLoaded, setAiLoaded] = useState(false);
  const [aiWidth, setAiWidth] = useState(400);
  const [aiExpanded, setAiExpanded] = useState(false);
  const resizing = useRef<{ startX: number; startWidth: number } | null>(null);
  useEffect(() => {
    if (!loaderData.superAdmin) return;
    try {
      const width = Number(localStorage.getItem("wisnip-ai:width"));
      if (width >= AI_MIN && width <= AI_MAX) setAiWidth(width);
      if (localStorage.getItem("wisnip-ai:open") === "1" && window.matchMedia("(min-width: 768px)").matches) { setAiOpen(true); setAiLoaded(true); }
    } catch { /* storage unavailable */ }
  }, [loaderData.superAdmin]);
  const toggleAi = useCallback(() => setAiOpen((open) => {
    const next = !open;
    if (next) setAiLoaded(true);
    try { localStorage.setItem("wisnip-ai:open", next ? "1" : "0"); } catch { /* storage unavailable */ }
    return next;
  }), []);
  useEffect(() => {
    if (!loaderData.superAdmin) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "i" && !event.shiftKey && !event.altKey) { event.preventDefault(); toggleAi(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [loaderData.superAdmin, toggleAi]);
  const startResize = (event: React.PointerEvent) => {
    resizing.current = { startX: event.clientX, startWidth: aiWidth };
    (event.target as HTMLElement).setPointerCapture(event.pointerId);
  };
  const moveResize = (event: React.PointerEvent) => {
    if (!resizing.current) return;
    setAiWidth(Math.min(AI_MAX, Math.max(AI_MIN, resizing.current.startWidth + resizing.current.startX - event.clientX)));
  };
  const endResize = () => {
    if (!resizing.current) return;
    resizing.current = null;
    try { localStorage.setItem("wisnip-ai:width", String(aiWidth)); } catch { /* storage unavailable */ }
  };
  const resizeByKey = (event: React.KeyboardEvent) => {
    const delta = event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
    if (!delta) return;
    event.preventDefault();
    setAiWidth((width) => {
      const next = Math.min(AI_MAX, Math.max(AI_MIN, width + delta));
      try { localStorage.setItem("wisnip-ai:width", String(next)); } catch { /* storage unavailable */ }
      return next;
    });
  };

  // Close mobile navigation after route changes.
  useEffect(() => {
    setMobileOpen(false);
  }, [location.pathname]);

  // Close mobile navigation using Escape.
  useEffect(() => {
    if (!mobileOpen) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMobileOpen(false);
      }
    }

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [mobileOpen]);

  const currentPage = adminNavigation
    .flatMap((group) => group.items)
    .find((item) =>
      item.to === "/admin"
        ? location.pathname === "/admin"
        : location.pathname === item.to ||
          location.pathname.startsWith(`${item.to}/`),
    );

  const management = currentPage !== undefined;
  const title = currentPage?.label || "Administration";
  const pendingPath = destination?.pathname;
  const pendingTitle = adminNavigation.flatMap(group => group.items).find(item => item.to === pendingPath)?.label;
  const variant = pendingPath === "/admin" ? "dashboard" : pendingPath === "/admin/studio" ? "studio" :
    pendingPath === "/admin/resources" ? "resources" : ["/admin/flow", "/admin/journeys", "/admin/editions", "/admin/subjects"].includes(pendingPath ?? "")
      ? "cards" : "list";

  return (
    <div
      className="
        flex h-dvh w-full overflow-hidden
        bg-page text-text
      "
    >
      {/* Desktop sidebar */}
      <div className="hidden h-full shrink-0 md:block">
        <AdminSidebar productionOnly={!loaderData.superAdmin} collapsed={collapsed} management={management} />
      </div>

      {/* Mobile sidebar */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => setMobileOpen(false)}
            className="absolute inset-0 bg-black/50"
          />

          <div className="relative h-full w-fit shadow-xl">
            <AdminSidebar
              productionOnly={!loaderData.superAdmin}
              collapsed={false}
              management={management}
              onClose={() => setMobileOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <AdminHeader
          title={changingPage ? pendingTitle ?? title : title}
          management={management}
          email={loaderData.email}
          role={loaderData.role}
          onToggleSidebar={() => setCollapsed((current) => !current)}
          onOpenMobileSidebar={() => setMobileOpen(true)}
          aiOpen={aiOpen}
          onToggleAi={loaderData.superAdmin ? toggleAi : undefined}
        />

        <main
          id="admin-workspace"
          className="relative min-h-0 min-w-0 flex-1 overflow-auto"
          aria-busy={changingPage}
        >
          <div className={showPending && changingPage ? "invisible absolute inset-0" : "h-full"} inert={showPending && changingPage}>
            <Outlet />
          </div>
          {showPending && changingPage && <AdminPlaceholder variant={variant} label={"Loading " + (pendingTitle ?? "administration")} />}
        </main>
      </div>

      {/* AI assistant: right-hand panel on desktop, full screen on mobile. Independent of the Studio inspector. */}
      {loaderData.superAdmin && aiLoaded && (
        <aside
          className={aiOpen
            ? "fixed inset-0 z-50 flex border-border bg-surface md:relative md:inset-auto md:z-auto md:h-full md:shrink-0 md:border-l"
            : "hidden"}
          style={aiOpen ? { width: undefined, ["--ai-width" as string]: aiExpanded ? "min(60vw, 1100px)" : aiWidth + "px" } : undefined}
          aria-label="AI assistant panel"
        >
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize AI assistant"
            aria-valuemin={AI_MIN}
            aria-valuemax={AI_MAX}
            aria-valuenow={aiWidth}
            tabIndex={0}
            onPointerDown={startResize}
            onPointerMove={moveResize}
            onPointerUp={endResize}
            onPointerCancel={endResize}
            onKeyDown={resizeByKey}
            className="hidden w-1.5 shrink-0 cursor-col-resize hover:bg-accent/30 focus-visible:bg-accent/40 focus-visible:outline-none md:block"
          />
          <div className="h-full min-w-0 flex-1 md:w-[var(--ai-width)] md:flex-none">
            <Suspense fallback={<p className="p-4 text-sm text-muted">Loading assistant…</p>}>
              <AiPanel
                context={pageContext(location.pathname, location.search, title)}
                expanded={aiExpanded}
                onToggleExpand={() => setAiExpanded((value) => !value)}
                onClose={toggleAi}
              />
            </Suspense>
          </div>
        </aside>
      )}
    </div>
  );
}
