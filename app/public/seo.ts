import type { MetaDescriptor } from "react-router";

/** Metadata computed by a loader from published content (absolute URLs). */
export type Seo = {
  title: string;
  documentTitle?: string;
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
export const instagramUrl = "https://www.instagram.com/wisnip.in/";
export const brandDefinition = "Wisnip is a knowledge exploration platform designed to transform information into understanding.";

/**
 * Renders a page's metadata. React Router applies it during SSR and updates
 * it on client-side navigation, so every route that defines `seo` keeps the
 * document head consistent without client-only code.
 */
export function seoMeta(seo: Seo | null | undefined): MetaDescriptor[] {
  if (!seo) return [{ title: siteName }];
  const title = seo.documentTitle ?? (seo.title === siteName ? siteName : `${seo.title} · ${siteName}`);
  if (!seo.url) return [{ title }, ...(seo.robots ? [{ name: "robots", content: seo.robots }] : [])];
  const image = seo.image ?? new URL("/wisnip-social.jpg", seo.url).href;
  const socialTitle = seo.documentTitle ?? seo.title;
  const tags: MetaDescriptor[] = [
    { title },
    { tagName: "link", rel: "canonical", href: seo.url },
    { property: "og:site_name", content: siteName },
    { property: "og:title", content: socialTitle },
    { property: "og:type", content: seo.type ?? "website" },
    { property: "og:url", content: seo.url },
    { property: "og:image", content: image },
    { name: "twitter:card", content: "summary_large_image" },
    { name: "twitter:title", content: socialTitle },
    { name: "twitter:image", content: image },
  ];
  if (!seo.image) tags.push(
    { property: "og:image:type", content: "image/jpeg" },
    { property: "og:image:width", content: "1200" },
    { property: "og:image:height", content: "630" },
    { property: "og:image:alt", content: siteName },
    { name: "twitter:image:alt", content: siteName },
  );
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
