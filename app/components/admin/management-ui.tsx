import { Link } from "react-router";
import type { ReactNode } from "react";

export const adminInput = "min-w-0 w-full rounded-md border border-border bg-page px-3 py-2 text-sm text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
export const adminButton = "inline-flex min-h-9 items-center justify-center gap-2 rounded-md border border-border bg-surface px-3 py-1.5 text-sm font-medium text-text hover:bg-soft focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50";
export const adminPrimary = adminButton.replace("border-border bg-surface", "border-accent/50 bg-accent/15").replace("hover:bg-soft", "hover:bg-accent/25");
export const adminSurface = "rounded-lg border border-border bg-surface";
export const adminPage = "mx-auto max-w-[1440px] px-5 py-6 sm:px-8";

export function PageHeading({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
    <div><h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
      {description && <p className="mt-1 text-sm text-muted">{description}</p>}
    </div>
    {actions}
  </header>;
}

export function Status({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "positive" | "warning" }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium ${tone === "positive" ? "bg-accent/15 text-text" : tone === "warning" ? "bg-amber-500/15 text-text" : "bg-soft text-muted"}`}>
    <span aria-hidden className={`size-1.5 rounded-full ${tone === "positive" ? "bg-accent" : tone === "warning" ? "bg-amber-500" : "bg-muted"}`} />{children}
  </span>;
}

export function Notice({ children }: { children: ReactNode }) {
  return <p role="alert" className="rounded-md border border-red-500/40 bg-red-500/10 p-3 text-sm text-text whitespace-pre-wrap">{children}</p>;
}

export function EmptyState({ title, children, to, action }: { title: string; children?: ReactNode; to?: string; action?: string }) {
  return <div className={adminSurface + " p-6"}>
    <h2 className="font-semibold">{title}</h2>
    {children && <p className="mt-1 text-sm text-muted">{children}</p>}
    {to && <Link className={adminPrimary + " mt-4"} to={to}>{action}</Link>}
  </div>;
}
