import type { Publication } from "../catalogue/published.server";

export function artwork(entry: Publication, field: "artwork" | "banner" = "artwork") {
  const metadata = entry.metadata as { artwork?: string; banner?: string };
  const value = metadata[field];
  if (value?.startsWith("storage:")) return `/public-artwork/${entry.id}/${field}?v=${value.slice(8, 24)}`;
  return value && /^https:\/\//i.test(value) ? value : undefined;
}

export const productionUrl = (entry: string, revision: string) => `/public-production/${entry}/${revision}`;

export function contentHref(entry: Publication, seconds = 0, watch = false) {
  const query = new URLSearchParams();
  if (entry.kind === "flow") query.set("entry", entry.id);
  if (entry.kind === "journey-item") query.set("episode", entry.id);
  if (seconds > 0) query.set("t", String(seconds));
  if (watch) query.set("watch", "1");
  // Flows and Journeys link to their readable canonical URLs. Episodes keep
  // the parent identifier, which the Journey route also accepts.
  if (entry.kind === "flow") query.delete("entry");
  const path = entry.kind === "flow" ? "/flow/" + entry.slug
    : entry.kind === "journey" ? "/journeys/" + entry.slug : "/journeys/" + (entry.parentId ?? entry.id);
  return path + (query.size ? "?" + query : "") + (watch || entry.kind === "journey-item" ? "#watch" : "");
}

// Public stills are keyed to immutable releases so edits cannot inherit a stale frame.
const posters = import.meta.glob<string>("./journey-posters/*.webp", {
  eager: true, import: "default", query: "?url",
});
export function landscape(episode?: Publication, parent?: Publication) {
  const revision = episode && "production" in episode.metadata && episode.metadata.production?.revisionId;
  return (episode && artwork(episode)) || (parent && artwork(parent, "banner"))
    || (revision ? posters["./journey-posters/" + revision + ".webp"] : undefined);
}
