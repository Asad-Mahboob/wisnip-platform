import { z } from "zod";

export const artworkPath = /^[a-f0-9]{64}\.(png|jpe?g|webp)$/;
export const artworkSchema = z.string().max(2048).refine((value) =>
  !value || /^https:\/\//i.test(value) || (value.startsWith("storage:") && artworkPath.test(value.slice(8))),
  "Choose uploaded artwork or enter an HTTPS URL.");
export const artworkFields = ["artwork", "banner"] as const;

export function artworkUrl(value: string) {
  return value.startsWith("storage:") && artworkPath.test(value.slice(8))
    ? "/admin/catalogue-artwork?path=" + encodeURIComponent(value.slice(8))
    : /^https:\/\//i.test(value) ? value : "";
}
export function slugify(value: string) {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100).replace(/-$/, "");
}
