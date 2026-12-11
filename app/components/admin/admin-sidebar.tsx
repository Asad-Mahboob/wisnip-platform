import { Link, NavLink } from "react-router";
import {
  LayoutDashboard,
  Network,
  BookOpen,
  CalendarDays,
  Clapperboard,
  Boxes,
  Zap,
  Compass,
  Library,
  Settings,
  ArrowUpRight,
  X,
  MessagesSquare,
  Users,
  UserCog,
  BarChart3,
  Sparkles,
  Database,
  Activity,
  ScrollText,
  SlidersHorizontal,
  Award,
  GraduationCap,
  Megaphone,
} from "lucide-react";

export const adminNavigation = [
  {
    label: "Workspace",
    items: [
      { label: "Overview", to: "/admin", icon: LayoutDashboard, available: true },
      { label: "Productions", to: "/admin/productions", icon: Clapperboard, available: true },
      { label: "Resources", to: "/admin/resources", icon: Boxes, available: true },
    ],
  },
  {
    label: "Learning content",
    items: [
      { label: "Flow", to: "/admin/flow", icon: Zap, available: true },
      { label: "Journeys", to: "/admin/journeys", icon: Compass, available: true },
      { label: "Library", to: "/admin/library", icon: Library, available: true },
      { label: "Subjects", to: "/admin/subjects", icon: BookOpen, available: true },
      { label: "Topics", to: "/admin/topics", icon: Network, available: true },
      { label: "Release editions", to: "/admin/editions", icon: CalendarDays, available: true },
    ],
  },
  {
    label: "Community and people",
    items: [
      { label: "Clusters and moderation", to: "/admin/moderation", icon: MessagesSquare, available: true },
      { label: "Announcements", to: "/admin/announcements", icon: Megaphone, available: true },
      { label: "Users and permissions", to: "/admin/users", icon: Users, available: true },
      { label: "Production team", to: "/admin/team", icon: UserCog, available: true },
    ],
  },
  {
    label: "Insight",
    items: [
      { label: "Analytics", to: "/admin/analytics", icon: BarChart3, available: true },
      { label: "AI administration", to: "/admin/ai", icon: Sparkles, available: true },
      { label: "Agent Skills", to: "/admin/ai-skills", icon: GraduationCap, available: true },
      { label: "Creative Standards", to: "/admin/creative-standards", icon: Award, available: true },
    ],
  },
  {
    label: "Operations",
    items: [
      { label: "Database and storage", to: "/admin/database", icon: Database, available: true },
      { label: "System health", to: "/admin/system", icon: Activity, available: true },
      { label: "Audit log", to: "/admin/audit", icon: ScrollText, available: true },
      { label: "Configuration", to: "/admin/configuration", icon: SlidersHorizontal, available: true },
      { label: "Platform settings", to: "/admin/settings", icon: Settings, available: true },
    ],
  },
];

type AdminSidebarProps = {
  collapsed: boolean;
  management?: boolean;
  productionOnly?: boolean;
  onClose?: () => void;
};

export function AdminSidebar({ collapsed, onClose, management, productionOnly }: AdminSidebarProps) {
  return (
    <aside
      className={`
        flex h-full shrink-0 flex-col
        border-r border-border bg-surface
        transition-[width] duration-200
        ${collapsed ? "w-[72px]" : management ? "w-[220px]" : "w-[248px]"}
      `}
    >
      {/* Branding */}
      <div
        className={`
          flex h-16 shrink-0 items-center
          border-b border-border
          ${collapsed ? "justify-center" : "px-5"}
        `}
      >
        <Link
          to="/admin"
          onClick={onClose}
          aria-label="Wisnip administration"
          className="min-w-0"
        >
          {collapsed ? (
            <span className="text-2xl font-bold tracking-tight text-accent">
              w
            </span>
          ) : (
            <div>
              <div className="text-2xl font-bold leading-none tracking-tight">
                wisnip<span className="text-accent">.</span>
              </div>

              <div className="mt-1 text-[10px] font-medium uppercase tracking-widest text-muted">
                Administration
              </div>
            </div>
          )}
        </Link>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sidebar"
            className="ml-auto rounded-lg p-2 hover:bg-soft"
          >
            <X size={18} />
          </button>
        )}
      </div>

      {/* Navigation */}
      <nav
        aria-label="Administration navigation"
        className={management ? "flex-1 space-y-5 overflow-y-auto px-3 py-4" : "flex-1 space-y-6 overflow-y-auto px-3 py-5"}
      >
        {(productionOnly ? [{ label: "Workspace", items: adminNavigation[0].items.filter(item => item.to === "/admin/productions") }] : adminNavigation).map((group) => (
          <div key={group.label}>
            {!collapsed && (
              <div className="mb-2 px-3 text-[10px] font-semibold uppercase tracking-widest text-muted">
                {group.label}
              </div>
            )}

            <div className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;

                const baseClass = `
                  flex ${management ? "h-9" : "h-10"} items-center gap-3
                  rounded-lg text-sm font-medium
                  transition-colors
                  ${collapsed ? "justify-center" : "px-3"}
                `;

                const content = (
                  <>
                    <Icon size={19} strokeWidth={1.8} className="shrink-0" />

                    {!collapsed && <span>{item.label}</span>}
                  </>
                );

                if (!item.available) {
                  return (
                    <div
                      key={item.to}
                      aria-disabled="true"
                      title={`${item.label} — not implemented yet`}
                      className={`${baseClass} cursor-not-allowed text-muted opacity-50`}
                    >
                      {content}
                    </div>
                  );
                }

                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === "/admin"}
                    onClick={onClose}
                    title={item.label}
                    className={({ isActive, isPending }) =>
                      `${baseClass} ${
                        isActive || isPending
                          ? "bg-accent/10 text-accent"
                          : "text-muted hover:bg-soft hover:text-text active:bg-accent/15 active:text-accent"
                      }`
                    }
                  >
                    {content}
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Website link */}
      <div className="border-t border-border p-3">
        <Link
          to="/"
          title="View website"
          onClick={onClose}
          className={`
            flex h-10 items-center gap-3 rounded-lg
            text-sm text-muted
            hover:bg-soft hover:text-text
            ${collapsed ? "justify-center" : "px-3"}
          `}
        >
          <ArrowUpRight size={19} />

          {!collapsed && <span>View website</span>}
        </Link>
      </div>
    </aside>
  );
}
