import type { Publication } from "../catalogue/published.server";

export function artwork(entry: Publication, field: "artwork" | "banner" = "artwork") {
  const metadata = entry.metadata as { artwork?: string; banner?: string };
  const value = metadata[field];
  if (value?.startsWith("storage:")) return `/public-artwork/${entry.id}/${field}`;
  return value && /^https:\/\//i.test(value) ? value : undefined;
}

export const productionUrl = (entry: string, revision: string) => `/public-production/${entry}/${revision}`;

export function contentHref(entry: Publication, seconds = 0) {
  const query = new URLSearchParams();
  if (entry.kind === "flow") query.set("entry", entry.id);
  if (entry.kind === "journey-item") query.set("episode", entry.id);
  if (seconds > 0) query.set("t", String(seconds));
  // Flows and Journeys link to their readable canonical URLs. Episodes keep
  // the parent identifier, which the Journey route also accepts.
  if (entry.kind === "flow") query.delete("entry");
  const path = entry.kind === "flow" ? "/flow/" + entry.slug
    : entry.kind === "journey" ? "/journeys/" + entry.slug : "/journeys/" + (entry.parentId ?? entry.id);
  return path + (query.size ? "?" + query : "") + (entry.kind === "journey-item" ? "#watch" : "");
}
