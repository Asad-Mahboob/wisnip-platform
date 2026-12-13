import { publicRequest } from "../../public/data.server";
import { catalogueIndex } from "../../public/catalogue-index.server";
import { siteOrigin } from "../../public/seo.server";
import { informationPages } from "../../public/information";
import { clustersEnabled } from "../../public/features";
import { clusterSitemapPaths } from "../../public/cluster-seo.server";

const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Lists every published, visible Flow, Journey, Library entry and taxonomy
 * hub at its canonical URL. Drafts, archived and unreleased entries are never
 * in the index (it reads only published catalogue data). <lastmod> is the real
 * publication time when the index RPC provides it and is omitted otherwise.
 */
export async function loader({ request }: { request: Request }) {
  // Use anonymous RLS even if the visitor making this request is signed in.
  const session = publicRequest(new Request(request.url));
  if (!session) return new Response(null, { status: 503 });
  const origin = siteOrigin(request);
  const urls: { path: string; lastmod?: string | null }[] = [
    { path: "/" }, { path: "/flow" }, { path: "/journeys" }, { path: "/library" }, ...clustersEnabled ? [{ path: "/clusters" }] : [],
    ...informationPages.map(({ path }) => ({ path })),
  ];
  const { entries } = await catalogueIndex(session.supabase);
  const prefix: Record<string, string> = { flow: "/flow/", journey: "/journeys/", library: "/library/", subject: "/subjects/", topic: "/topics/" };
  // Hubs without published Flows or Journeys are noindex, so they are not listed.
  const populated = new Set(entries.filter(entry => entry.kind === "flow" || entry.kind === "journey")
    .flatMap(entry => [entry.subject, entry.topic]).filter((id): id is string => !!id));
  for (const entry of entries) {
    if (!prefix[entry.kind]) continue;
    if ((entry.kind === "subject" || entry.kind === "topic") && !populated.has(entry.id)) continue;
    urls.push({ path: prefix[entry.kind] + entry.slug, lastmod: entry.publishedAt });
  }
  if (clustersEnabled) try {
    const discussions = await clusterSitemapPaths(session.supabase, 50_000 - urls.length);
    urls.push(...discussions.map(path => ({ path })));
  } catch (error) {
    console.error("Cluster sitemap unavailable", error);
    return new Response("Sitemap temporarily unavailable", { status: 503 });
  }
  // The protocol allows 50,000 URLs per file; split into an index before then.
  const body = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.slice(0, 50_000).map(url => "  <url><loc>" + escape(origin + url.path) + "</loc>" +
      (url.lastmod ? "<lastmod>" + new Date(url.lastmod).toISOString() + "</lastmod>" : "") + "</url>").join("\n") +
    "\n</urlset>\n";
  // Public, shared-cacheable data only: no session headers (Set-Cookie) here.
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8",
    "Cache-Control": "public, max-age=900, s-maxage=900" } });
}
