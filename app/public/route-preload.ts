import { matchRoutes, type RouteObject } from "react-router";

/**
 * Warms a destination's route code (JavaScript and CSS chunks) when a
 * navigation link shows intent: hover, keyboard focus or the start of a touch.
 *
 * `<Link prefetch="intent">` also prefetches the destination's loader data,
 * but public loader responses are `Cache-Control: no-cache`, so the click
 * fetched the data again: every hover-then-click ran the loader (and its
 * Supabase queries) twice without making the navigation faster. Route code is
 * immutable and cacheable, which is what a first visit actually waits for, so
 * only that is preloaded. This costs no server or database work.
 */
type ManifestRoute = { module: string; imports?: string[]; css?: string[] };
type RouterWindow = Window & {
  __reactRouterManifest?: { routes: Record<string, ManifestRoute | undefined> };
  __reactRouterDataRouter?: { routes: RouteObject[] };
};

const requested = new Set<string>();

function hint(href: string, rel: "modulepreload" | "preload") {
  if (requested.has(href)) return;
  requested.add(href);
  const link = document.createElement("link");
  link.rel = rel;
  link.href = href;
  if (rel === "preload") link.as = "style";
  document.head.append(link);
}

export function preloadRoute(pathname: string) {
  if (typeof window === "undefined") return;
  const { __reactRouterManifest: manifest, __reactRouterDataRouter: router } = window as RouterWindow;
  if (!manifest || !router) return;
  for (const { route } of matchRoutes(router.routes, pathname) ?? []) {
    const entry = route.id ? manifest.routes[route.id] : undefined;
    if (!entry) continue;
    for (const href of [entry.module, ...(entry.imports ?? [])]) hint(href, "modulepreload");
    for (const href of entry.css ?? []) hint(href, "preload");
  }
}

/** Props for a navigation link that preloads its route code on intent. */
export function routeIntent(pathname: string) {
  const warm = () => preloadRoute(pathname);
  return { onMouseEnter: warm, onFocus: warm, onTouchStart: warm };
}
