import type { MetaDescriptor } from "react-router";
import shareImage from "./wisnip-logo.png";

/** Metadata computed by a loader from published content (absolute URLs). */
export type Seo = {
  title: string;
  description?: string;
  /** Absolute canonical URL. */
  url: string;
  image?: string;
  type?: "website" | "article";
  /** For example "noindex, follow". Omitted for indexable pages. */
  robots?: string;
  jsonLd?: Record<string, unknown>[];
};

export const siteName = "Wisnip";

/**
 * Renders a page's metadata. React Router applies it during SSR and updates
 * it on client-side navigation, so every route that defines `seo` keeps the
 * document head consistent without client-only code.
 */
export function seoMeta(seo: Seo | null | undefined): MetaDescriptor[] {
  if (!seo) return [{ title: siteName }];
  const title = seo.title === siteName ? siteName : `${seo.title} · ${siteName}`;
  if (!seo.url) return [{ title }, ...(seo.robots ? [{ name: "robots", content: seo.robots }] : [])];
  const image = seo.image ?? new URL(shareImage, seo.url).href;
  const tags: MetaDescriptor[] = [
    { title },
    { tagName: "link", rel: "canonical", href: seo.url },
    { property: "og:site_name", content: siteName },
    { property: "og:title", content: seo.title },
    { property: "og:type", content: seo.type ?? "website" },
    { property: "og:url", content: seo.url },
    { property: "og:image", content: image },
    { name: "twitter:card", content: seo.image ? "summary_large_image" : "summary" },
    { name: "twitter:title", content: seo.title },
  ];
  if (seo.description) {
    tags.push(
      { name: "description", content: seo.description },
      { property: "og:description", content: seo.description },
      { name: "twitter:description", content: seo.description },
    );
  }
  if (seo.robots) tags.push({ name: "robots", content: seo.robots });
  for (const item of seo.jsonLd ?? []) tags.push({ "script:ld+json": item });
  return tags;
}

/** Private, account and utility pages. */
export function privateSeo(title: string): Seo {
  return { title, url: "", robots: "noindex, nofollow" };
}
