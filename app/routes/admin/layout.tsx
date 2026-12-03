import { useEffect, useState } from "react";
import { data, Outlet, useLocation } from "react-router";

import type { Route } from "./+types/layout";

import { requireAdmin } from "../../lib/admin.server";

import {
  AdminSidebar,
  adminNavigation,
} from "../../components/admin/admin-sidebar";

import { AdminHeader } from "../../components/admin/admin-header";

export async function loader({ request }: Route.LoaderArgs) {
  const { user, role, headers } = await requireAdmin(request);

  return data(
    {
      email: user.email,
      role,
    },
    { headers },
  );
}

export default function AdminLayout({ loaderData }: Route.ComponentProps) {
  const location = useLocation();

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

  return (
    <div
      className="
        flex h-dvh w-full overflow-hidden
        bg-page text-text
      "
    >
      {/* Desktop sidebar */}
      <div className="hidden h-full shrink-0 md:block">
        <AdminSidebar collapsed={collapsed} management={management} />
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
          title={title}
          management={management}
          email={loaderData.email}
          role={loaderData.role}
          onToggleSidebar={() => setCollapsed((current) => !current)}
          onOpenMobileSidebar={() => setMobileOpen(true)}
        />

        <main
          id="admin-workspace"
          className="min-h-0 min-w-0 flex-1 overflow-auto"
        >
          <Outlet />
        </main>
      </div>
    </div>
  );
}
