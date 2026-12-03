import type { Publication } from "../catalogue/published.server";

export function artwork(entry: Publication, field: "artwork" | "banner" = "artwork") {
  const metadata = entry.metadata as { artwork?: string; banner?: string };
  const value = metadata[field];
  if (value?.startsWith("storage:")) return `/public-artwork/${entry.id}/${field}`;
  return value && /^https:\/\//i.test(value) ? value : undefined;
}

export const productionUrl = (entry: string, revision: string) => `/public-production/${entry}/${revision}`;
