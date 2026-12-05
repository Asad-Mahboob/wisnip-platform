import { useEffect, useState } from "react";
import { data, Outlet, useLocation, useNavigation } from "react-router";
import { AdminPlaceholder } from "../../components/admin/admin-loading";

import type { Route } from "./+types/layout";

import { requireProductionStaff } from "../../lib/admin.server";

import {
  AdminSidebar,
  adminNavigation,
} from "../../components/admin/admin-sidebar";

import { AdminHeader } from "../../components/admin/admin-header";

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
    </div>
  );
}
