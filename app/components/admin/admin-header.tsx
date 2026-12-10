import { useEffect, useRef, useState } from "react";
import { Form, Link } from "react-router";
import {
  PanelLeft,
  Menu,
  ChevronDown,
  LogOut,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import { ThemeSwitch } from "../theme-switch";

type AdminHeaderProps = {
  title: string;
  management?: boolean;
  email?: string;
  role: string;
  onToggleSidebar: () => void;
  onOpenMobileSidebar: () => void;
  aiOpen?: boolean;
  onToggleAi?: () => void;
};

export function AdminHeader({
  title,
  management,
  email,
  role,
  onToggleSidebar,
  onOpenMobileSidebar,
  aiOpen,
  onToggleAi,
}: AdminHeaderProps) {
  const [accountOpen, setAccountOpen] = useState(false);

  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutsideClick(event: PointerEvent) {
      if (
        accountRef.current &&
        event.target instanceof Node &&
        !accountRef.current.contains(event.target)
      ) {
        setAccountOpen(false);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setAccountOpen(false);
      }
    }

    document.addEventListener("pointerdown", handleOutsideClick);

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handleOutsideClick);

      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const initial = email?.charAt(0).toUpperCase() || "A";

  return (
    <header
      className={`
        relative z-20 flex ${management ? "h-14" : "h-16"} shrink-0
        items-center justify-between
        gap-3 border-b border-border
        bg-surface px-4 sm:px-6
      `}
    >
      {/* Left section */}
      <div className="flex min-w-0 items-center gap-3">
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label="Toggle sidebar"
          className="
            hidden rounded-lg p-2
            text-muted hover:bg-soft
            hover:text-text md:flex
          "
        >
          <PanelLeft size={20} strokeWidth={1.8} />
        </button>

        <button
          type="button"
          onClick={onOpenMobileSidebar}
          aria-label="Open navigation"
          className="
            rounded-lg p-2 text-muted
            hover:bg-soft hover:text-text md:hidden
          "
        >
          <Menu size={21} strokeWidth={1.8} />
        </button>

        <div className="hidden h-5 w-px bg-border sm:block" />

        {management && <nav aria-label="Breadcrumb" className="hidden shrink-0 items-center gap-3 text-sm text-muted sm:flex">
          <Link to="/admin" className="hover:text-text">Administration</Link><span aria-hidden>/</span>
        </nav>}
        <span className="truncate text-sm font-semibold">{title}</span>
      </div>

      {/* Right section */}
      <div className="flex shrink-0 items-center gap-3">
        {onToggleAi && <button type="button" onClick={onToggleAi} aria-pressed={!!aiOpen} aria-label={aiOpen ? "Close AI assistant" : "Open AI assistant"}
          title="AI assistant (Ctrl+I)" className={`flex items-center gap-1.5 rounded-lg px-2 py-1.5 text-sm font-medium ${aiOpen ? "bg-accent/15 text-text" : "text-muted hover:bg-soft hover:text-text"}`}>
          <Sparkles size={17} strokeWidth={1.8} /><span className="hidden lg:inline">Assistant</span></button>}
        <ThemeSwitch />

        <div className="h-6 w-px bg-border" />

        {/* Account */}
        <div ref={accountRef} className="relative">
          <button
            type="button"
            aria-label="Account options"
            aria-expanded={accountOpen}
            onClick={() => setAccountOpen((current) => !current)}
            className="
              flex items-center gap-2
              rounded-lg p-1.5 hover:bg-soft
            "
          >
            <div
              className="
                flex h-8 w-8 items-center
                justify-center rounded-full
                bg-accent/15 text-sm
                font-semibold text-accent
              "
            >
              {initial}
            </div>

            <ChevronDown size={15} className="hidden text-muted sm:block" />
          </button>

          {accountOpen && (
            <div
              className="
                absolute right-0 top-full mt-3
                w-64 max-w-[calc(100vw-2rem)]
                rounded-xl border border-border
                bg-surface p-2 shadow-lg
              "
            >
              <div className="px-3 py-3">
                <p className="text-sm font-semibold">Administrator</p>

                <p className="mt-1 break-all text-xs text-muted">{email}</p>

                <div className="mt-3 flex items-center gap-2 text-xs text-accent">
                  <ShieldCheck size={15} />

                  <span>{role === "super_admin" ? "Super Admin" : role}</span>
                </div>
              </div>

              <div className="my-1 h-px bg-border" />

              <Form method="post" action="/auth/logout">
                <button
                  type="submit"
                  className="
                    flex w-full items-center gap-3
                    rounded-lg px-3 py-2.5
                    text-left text-sm text-muted
                    hover:bg-soft hover:text-text
                  "
                >
                  <LogOut size={17} />
                  Sign out
                </button>
              </Form>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
