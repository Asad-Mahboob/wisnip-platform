import { siteOrigin } from "../../public/seo.server";

/** Keeps crawlers on public content; private, account and API routes are excluded. */
export function loader({ request }: { request: Request }) {
  const origin = siteOrigin(request);
  const body = [
    "User-agent: *",
    "Allow: /",
    "Disallow: /admin",
    "Disallow: /auth/",
    "Disallow: /profile",
    "Disallow: /settings",
    "Disallow: /sign-in",
    "Disallow: /public-action",
    "Disallow: /public-production/",
    "Disallow: /public-definition/",
    "Disallow: /flow-page",
    "Disallow: /flow-history",
    "Disallow: /*?*editionPreview=",
    "",
    "Sitemap: " + origin + "/sitemap.xml",
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
}
