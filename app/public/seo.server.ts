import { configuredApplicationOrigin, loopbackHosts } from "../lib/application-origin.mjs";
import { brandDefinition, instagramUrl } from "./seo";

/**
 * Canonical origin for URLs in metadata, sitemaps and structured data.
 * Uses APP_ORIGIN in production so canonical URLs never depend on the host a
 * request arrived through (preview deployments, alternative domains).
 */
export function siteOrigin(request: Request): string {
  const configured = configuredApplicationOrigin();
  if (configured && !loopbackHosts.has(configured.hostname)) return configured.origin;
  return new URL(request.url).origin;
}

export function summarize(text: string, max = 158): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const boundary = cut.lastIndexOf(" ");
  return (boundary > max * 0.6 ? cut.slice(0, boundary) : cut).replace(/[\s,;:–—-]+$/, "") + "…";
}

export type { ProductionText } from "./production-text.server";

/** ISO 8601 duration for structured data, from the production's real length. */
export function isoDuration(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  return "PT" + (minutes ? minutes + "M" : "") + (total % 60 ? (total % 60) + "S" : minutes ? "" : "0S");
}

// ---------------------------------------------------------------------------
// Structured data. Only published facts are used: no ratings, authors or
// durations are invented. Duration comes from the production timeline.
// ---------------------------------------------------------------------------
export function organization(origin: string) {
  return { "@type": "Organization", "@id": origin + "/#organization", name: "Wisnip", url: origin + "/",
    description: brandDefinition, sameAs: [instagramUrl],
    logo: { "@type": "ImageObject", url: origin + "/icon-512.png", width: 512, height: 512 } };
}

export function websiteJsonLd(origin: string, description: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      organization(origin),
      {
        "@type": "WebSite", "@id": origin + "/#website", name: "Wisnip", url: origin + "/", description,
        publisher: { "@id": origin + "/#organization" }, inLanguage: "en",
      },
    ],
  };
}

export function breadcrumbs(origin: string, items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.name, item: origin + item.path })),
  };
}

export function learningResource(origin: string, resource: {
  name: string; description?: string; path: string; type: string; seconds?: number; about?: string[]; image?: string;
  parts?: { name: string; path: string }[]; interactivity?: "mixed" | "expositive";
}) {
  return {
    "@context": "https://schema.org", "@type": "LearningResource",
    name: resource.name, url: origin + resource.path, description: resource.description || undefined,
    learningResourceType: resource.type, inLanguage: "en", isAccessibleForFree: true,
    interactivityType: resource.interactivity ?? "mixed", timeRequired: resource.seconds ? isoDuration(resource.seconds) : undefined,
    image: resource.image, about: resource.about?.length ? resource.about.map(name => ({ "@type": "Thing", name })) : undefined,
    hasPart: resource.parts?.map(part => ({ "@type": "LearningResource", name: part.name, url: origin + part.path })),
    publisher: organization(origin),
  };
}

export function definedTerm(origin: string, term: { name: string; description?: string; path: string; aliases: string[] }) {
  return {
    "@context": "https://schema.org", "@type": "DefinedTerm",
    name: term.name, url: origin + term.path, description: term.description || undefined,
    alternateName: term.aliases.length ? term.aliases : undefined,
    inDefinedTermSet: { "@type": "DefinedTermSet", "@id": origin + "/library#set", name: "Wisnip Library", url: origin + "/library" },
  };
}

/**
 * Picks the sentence that defines a term from an entry's authored prose:
 * first a definitional sentence ("An atom is ..."), then the paragraph that
 * follows the term's own heading, then any substantial sentence about it.
 */
export function definitionLead(title: string, prose: string[]): string {
  const name = title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = (segment: string) => segment.split(/\s+/).length;
  const definitional = new RegExp("^(?:an?|the)?\\s*" + name +
    "(?:s|es)?\\s+(?:is|are|refers|describes|means|states|was|were|can be defined)\\b", "i");
  const found = prose.find(segment => definitional.test(segment));
  if (found) return found;
  const heading = prose.findIndex(segment => segment.toLowerCase() === title.trim().toLowerCase());
  if (heading >= 0) {
    const next = prose.slice(heading + 1).find(segment => words(segment) >= 8);
    if (next) return next;
  }
  return prose.find(segment => words(segment) >= 8 && segment.toLowerCase().includes(title.toLowerCase())) ??
    prose.find(segment => words(segment) >= 8) ?? "";
}
