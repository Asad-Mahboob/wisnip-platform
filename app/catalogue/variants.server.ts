import type { PublicDb } from "../public/data.server";
import { MEDIA_BUCKET } from "../resources/media.server";
import { artworkFields, artworkPath } from "./artwork";
import { widths, variantPath } from "./artwork-sizes";

async function convertArtwork(bytes: ArrayBuffer, width: number) {
  const { default: sharp } = await import("sharp");
  const image = await sharp(bytes, { limitInputPixels: 32000000 })
    .resize({ width, height: width * 2, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer();
  return new Uint8Array(image);
}

// Prepare before advancing the catalogue pointer. Reusing an immutable
// original, retrying a failed publish or racing another publisher is safe.
export async function prepareArtwork(db: PublicDb, metadata: object) {
  const paths = new Set(
    artworkFields.flatMap((field) => {
      const value = (metadata as Record<string, unknown>)[field];
      return typeof value === "string" && value.startsWith("storage:") && artworkPath.test(value.slice(8))
        ? [value.slice(8)]
        : [];
    }),
  );
  for (const path of paths) {
    const bucket = db.storage.from(MEDIA_BUCKET);
    const listing = await bucket.list("home-v1/" + path);
    if (listing.error) throw listing.error;
    const missing = widths.filter((width) => !listing.data.some((file) => file.name === width + ".webp"));
    if (!missing.length) continue;
    const file = await bucket.download(path);
    if (!file.data) throw new Error("Could not read the original artwork.");
    const original = await file.data.arrayBuffer();
    for (const width of missing) {
      const name = variantPath(path, width);
      const bytes = await convertArtwork(original, width);
      const { error } = await bucket.upload(name, bytes, { contentType: "image/webp", upsert: false });
      if (error && !(await bucket.exists(name)).data) throw error;
    }
  }
}
