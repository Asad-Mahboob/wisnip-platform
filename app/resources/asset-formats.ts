export const ASSET_FORMATS = {
  mp4: {
    category: "video",
    mimeType: "video/mp4",
  },
  glb: {
    category: "model",
    mimeType: "model/gltf-binary",
  },
  gltf: {
    category: "model",
    mimeType: "model/gltf+json",
  },
  png: {
    category: "image",
    mimeType: "image/png",
  },
  jpg: {
    category: "image",
    mimeType: "image/jpeg",
  },
  jpeg: {
    category: "image",
    mimeType: "image/jpeg",
  },
  webp: {
    category: "image",
    mimeType: "image/webp",
  },
  ktx2: {
    category: "texture",
    mimeType: "image/ktx2",
  },
  hdr: {
    category: "environment",
    mimeType: "image/vnd.radiance",
  },
  exr: {
    category: "environment",
    mimeType: "image/x-exr",
  },
  wav: {
    category: "audio",
    mimeType: "audio/wav",
  },
  mp3: {
    category: "audio",
    mimeType: "audio/mpeg",
  },
  ogg: {
    category: "audio",
    mimeType: "audio/ogg",
  },
  woff2: {
    category: "font",
    mimeType: "font/woff2",
  },
  ttf: {
    category: "font",
    mimeType: "font/ttf",
  },
} as const;

export type AssetFormat = keyof typeof ASSET_FORMATS;

export type AssetCategory = (typeof ASSET_FORMATS)[AssetFormat]["category"];

export function detectAssetFormat(filename: string): AssetFormat | null {
  const name = filename.split(/[?#]/)[0].split("/").pop() ?? "";

  const index = name.lastIndexOf(".");

  if (index <= 0) return null;

  const extension = name.slice(index + 1).toLowerCase();

  return Object.prototype.hasOwnProperty.call(ASSET_FORMATS, extension)
    ? (extension as AssetFormat)
    : null;
}

export function getAssetFormatInfo(filename: string) {
  const format = detectAssetFormat(filename);

  if (!format) return null;

  return {
    format,
    ...ASSET_FORMATS[format],
  };
}
