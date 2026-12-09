// Objective image measurements for rendered frames. Decodes the 8-bit, non-interlaced PNG files
// Chromium produces (no dependency) and reports statistics that catch blank, empty, washed-out or
// error-overlay frames independently of any model's opinion.
import { inflateSync } from "node:zlib";

export type DecodedImage = { width: number; height: number; channels: 3 | 4; pixels: Uint8Array };

export function decodePng(png: Uint8Array): DecodedImage {
  const data = Buffer.from(png);
  if (data.readUInt32BE(0) !== 0x89504e47) throw new Error("Not a PNG image.");
  let offset = 8, width = 0, height = 0, colorType = 0, bitDepth = 0, interlace = 0;
  const chunks: Buffer[] = [];
  while (offset < data.length) {
    const length = data.readUInt32BE(offset);
    const type = data.toString("latin1", offset + 4, offset + 8);
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      bitDepth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === "IDAT") chunks.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6))
    throw new Error(`Unsupported PNG (depth ${bitDepth}, colour type ${colorType}, interlace ${interlace}).`);
  const channels = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(chunks));
  const pixels = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride, prev = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? pixels[out + x - channels] : 0;
      const b = y > 0 ? pixels[prev + x] : 0;
      const c = y > 0 && x >= channels ? pixels[prev + x - channels] : 0;
      let value = line[x];
      if (filter === 1) value += a;
      else if (filter === 2) value += b;
      else if (filter === 3) value += (a + b) >> 1;
      else if (filter === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); value += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      pixels[out + x] = value & 0xff;
    }
  }
  return { width, height, channels, pixels };
}

export type FrameStats = {
  meanLuminance: number;      // 0–255
  luminanceStdDev: number;    // contrast proxy
  distinctColors: number;     // 4-bit-per-channel buckets present in ≥ 0.05 % of samples
  dominantShare: number;      // share of the most common bucket
  edgeDensity: number;        // share of samples with a strong local gradient
  transparentShare: number;   // share of fully transparent pixels (RGBA only)
  verdict: "ok" | "blank" | "near-empty" | "dark" | "washed-out";
  reason?: string;
};

/** Samples at most ~40k pixels, so analysis stays cheap at any resolution. */
export function analyzeImage(image: DecodedImage): FrameStats {
  const { width, height, channels, pixels } = image;
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 40_000)));
  const buckets = new Map<number, number>();
  let n = 0, sum = 0, sumSq = 0, edges = 0, transparent = 0;
  const lum = (i: number) => 0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * channels;
      if (channels === 4 && pixels[i + 3] === 0) { transparent++; }
      const l = lum(i);
      sum += l; sumSq += l * l; n++;
      const key = (pixels[i] >> 4) << 8 | (pixels[i + 1] >> 4) << 4 | (pixels[i + 2] >> 4);
      buckets.set(key, (buckets.get(key) ?? 0) + 1);
      if (x + step < width && y + step < height) {
        const right = lum(i + step * channels), down = lum(i + step * width * channels);
        if (Math.abs(right - l) + Math.abs(down - l) > 48) edges++;
      }
    }
  }
  const mean = sum / n;
  const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
  const counts = [...buckets.values()];
  const distinct = counts.filter((count) => count / n >= 0.0005).length;
  const dominant = Math.max(...counts) / n;
  const stats = { meanLuminance: round(mean), luminanceStdDev: round(std), distinctColors: distinct, dominantShare: round(dominant, 4),
    edgeDensity: round(edges / n, 4), transparentShare: round(transparent / n, 4) };
  let verdict: FrameStats["verdict"] = "ok", reason: string | undefined;
  if (dominant > 0.995 || (std < 1.5 && distinct <= 2)) { verdict = "blank"; reason = "The frame is a single flat colour."; }
  else if (dominant > 0.97 && stats.edgeDensity < 0.002) { verdict = "near-empty"; reason = "Almost the whole frame is one colour with no visible structure."; }
  else if (mean < 6 && std < 6) { verdict = "dark"; reason = "The frame is almost entirely black; lighting or exposure is likely missing."; }
  else if (mean > 248 && std < 6) { verdict = "washed-out"; reason = "The frame is almost entirely white."; }
  return { ...stats, verdict, ...(reason ? { reason } : {}) };
}

const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;

export function analyzePng(png: Uint8Array): FrameStats {
  return analyzeImage(decodePng(png));
}

/** Mean absolute pixel difference (0–255) between two same-size PNGs; detects frozen animation and before/after change. */
export function pngDifference(a: Uint8Array, b: Uint8Array): number {
  const x = decodePng(a), y = decodePng(b);
  if (x.width !== y.width || x.height !== y.height) return 255;
  const step = Math.max(1, Math.floor(Math.sqrt((x.width * x.height) / 40_000)));
  let total = 0, n = 0;
  for (let row = 0; row < x.height; row += step) for (let col = 0; col < x.width; col += step) {
    const i = (row * x.width + col) * x.channels, j = (row * y.width + col) * y.channels;
    total += (Math.abs(x.pixels[i] - y.pixels[j]) + Math.abs(x.pixels[i + 1] - y.pixels[j + 1]) + Math.abs(x.pixels[i + 2] - y.pixels[j + 2])) / 3;
    n++;
  }
  return round(total / n);
}
