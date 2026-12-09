import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, open, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright-core";
import type { Production } from "../production";
import type { Resource } from "../resources";
import { planVideoExport, type ExportOptions } from "./settings";
import { analyzePng, type FrameStats } from "./image-analysis.server";

const renderOrigin = "https://wisnip-render.invalid";
const hostDocument = (background: string) => '<!doctype html><meta charset="utf-8"><style>html,body,#root,#root>div:first-child{margin:0;width:100%;height:100%;overflow:hidden;background:' + background + '}#root{position:relative;container-type:size;font-family:system-ui,sans-serif}#root>div:first-child{display:flex;align-items:center;justify-content:center;position:relative}</style><div id="root"></div><script src="/runtime/export-renderer.js"></script>';
const host = hostDocument("#000");
export type ExportProgress = { phase: "preparing" | "audio" | "rendering" | "encoding"; rendered: number; total: number };
export type ExportArtifact = { path: string; dispose: () => Promise<void> };

function encoder(args: string[], signal: AbortSignal) {
  const executable = process.env.WISNIP_EXPORT_FFMPEG;
  if (!executable) throw new Error("Set WISNIP_EXPORT_FFMPEG to an FFmpeg executable to enable export.");
  const child = spawn(executable, ["-hide_banner", "-loglevel", "error", ...args], {
    windowsHide: true, stdio: ["pipe", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk).slice(-4000); });
  child.stdin.on("error", () => {});
  const abort = () => child.kill();
  signal.addEventListener("abort", abort, { once: true });
  const done = once(child, "close").then(([code]) => {
    signal.throwIfAborted();
    if (code !== 0) throw new Error("FFmpeg failed: " + (stderr.trim() || "exit " + code));
  }).finally(() => signal.removeEventListener("abort", abort));
  void done.catch(() => {});
  return { child, done };
}

async function deadline<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([task, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(message)), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

type RenderSession = {
  page: import("playwright-core").Page;
  diagnostics: string[];
  close: () => Promise<void>;
};

/**
 * Opens the exact sandboxed export runtime in headless Chromium. Network access is limited to a
 * synthetic origin that serves the runtime, signed resource assets and (optionally) an audio sink;
 * every other request and WebSocket is refused.
 */
async function openRenderSession(production: Production, viewport: { width: number; height: number },
  resources: Resource[], signedAssets: Record<string, string>, signal: AbortSignal,
  options: { subtitles: string | null; audioSink?: (bytes: Buffer) => Promise<boolean>; transparent?: boolean;
    colorScheme?: "light" | "dark"; deviceScaleFactor?: number }): Promise<RenderSession> {
  const executablePath = process.env.WISNIP_EXPORT_CHROMIUM;
  if (!executablePath) throw new Error("Configure WISNIP_EXPORT_CHROMIUM on the render server.");
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  const closeBrowser = () => { void browser?.close().catch(() => {}); };
  signal.addEventListener("abort", closeBrowser, { once: true });
  const close = async () => {
    signal.removeEventListener("abort", closeBrowser);
    await browser?.close().catch(() => {});
  };
  try {
    const loadRuntimeScript = (filename: string) =>
      readFile(resolve("public/runtime", filename)).catch(() => readFile(resolve("build/client/runtime", filename)));
    const [hostScript, sandboxScript] = await Promise.all([
      loadRuntimeScript("export-renderer.js"),
      loadRuntimeScript("visual-runtime.js"),
    ]);
    const source = sandboxScript.toString("utf8").replace(/<\/script/gi, "<\\/script");
    const inlineRuntime = { source, sha256: createHash("sha256").update(source).digest("base64") };
    browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"], timeout: 20_000 });
    signal.throwIfAborted();
    const context = await browser.newContext({ viewport, serviceWorkers: "block", acceptDownloads: false,
      ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}), deviceScaleFactor: options.deviceScaleFactor ?? 1 });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    const page = await context.newPage();
    const diagnostics: string[] = [];
    page.on("console", (entry) => {
      if (entry.type() === "error" && diagnostics.length < 12) diagnostics.push(entry.text());
    });
    page.on("pageerror", (error) => {
      if (diagnostics.length < 12) diagnostics.push(error.message);
    });
    page.on("requestfailed", (request) => {
      if (diagnostics.length < 12 && request.url().startsWith(renderOrigin))
        diagnostics.push(new URL(request.url()).pathname + ": " + request.failure()?.errorText);
    });
    const assetUrls: Record<string, string> = Object.create(null);
    const assets = new Map<string, { url: string; source: Extract<Resource["source"], { type: "asset" }> }>();
    for (const resource of resources) {
      if (resource.source.type !== "asset" || !signedAssets[resource.revisionId]) continue;
      const path = "/asset/" + encodeURIComponent(resource.revisionId);
      assets.set(path, { url: signedAssets[resource.revisionId], source: resource.source });
      assetUrls[resource.revisionId] = renderOrigin + path;
    }

    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== renderOrigin) return route.abort();
      const main = request.frame() === page.mainFrame();
      if (main && request.method() === "GET" && url.pathname === "/")
        return route.fulfill({ contentType: "text/html", body: options.transparent ? hostDocument("transparent") : host });
      if (main && request.method() === "GET" && url.pathname === "/runtime/export-renderer.js")
        return route.fulfill({ contentType: "text/javascript", body: hostScript });
      if (main && request.method() === "POST" && url.pathname === "/audio-pcm" && options.audioSink) {
        const bytes = request.postDataBuffer();
        if (!bytes || !(await options.audioSink(bytes))) return route.fulfill({ status: 400 });
        return route.fulfill({ status: 204 });
      }
      const asset = assets.get(url.pathname);
      if (main && request.method() === "GET" && asset) {
        if (asset.source.byteSize > 64 * 1024 * 1024) return route.fulfill({ status: 413 });
        try {
          const response = await fetch(asset.url, { redirect: "error", signal });
          const reader = response.body?.getReader();
          if (!response.ok || !reader) return route.fulfill({ status: 502 });
          const buffer = Buffer.allocUnsafe(asset.source.byteSize);
          let received = 0;
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (received + value.byteLength > buffer.length) return route.fulfill({ status: 422 });
              buffer.set(value, received);
              received += value.byteLength;
            }
          } finally {
            await reader.cancel().catch(() => {});
          }
          if (received !== buffer.length) return route.fulfill({ status: 422 });
          return route.fulfill({ contentType: asset.source.mimeType, body: buffer });
        } catch {
          return route.fulfill({ status: 502 });
        }
      }
      return route.abort();
    });

    await page.goto(renderOrigin);
    const snapshot = structuredClone(production);
    snapshot.settings.width = viewport.width;
    snapshot.settings.height = viewport.height;
    await deadline(page.evaluate(async (input) => {
      if (!window.wisnipRenderer) throw new Error("Unable to initialize the export renderer.");
      await window.wisnipRenderer.open(JSON.parse(input));
    }, JSON.stringify({ production: snapshot, resources, assetUrls, subtitles: options.subtitles, inlineRuntime })),
    90_000, "Export renderer preparation timed out.").catch((error) => {
      throw diagnostics.length ? new Error(String(error instanceof Error ? error.message : error) + "\n" + diagnostics.join("\n")) : error;
    });
    return { page, diagnostics, close };
  } catch (error) {
    await close();
    throw error;
  }
}


export type CaptureAction =
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; value: string }
  | { type: "press"; selector: string; key: string }
  | { type: "wait"; ms: number };

export type CaptureOptions = {
  /** Image format of the returned frames. WebP is encoded by Chromium from a lossless PNG capture. */
  format?: "png" | "jpeg" | "webp";
  quality?: number;
  frameTimeoutMs?: number;
  /** Measure every frame (blank, near-empty, dark, washed-out) from a lossless capture. */
  analyze?: boolean;
  transparent?: boolean;
  colorScheme?: "light" | "dark";
  /** Subtitle language to burn in, or null. */
  subtitles?: string | null;
  deviceScaleFactor?: number;
  /** Interaction steps run inside the sandbox before capturing (interactive productions). */
  actions?: CaptureAction[];
  /** Also return one labelled contact sheet of every captured frame. */
  contactSheet?: { columns?: number; width?: number; labels?: string[] } | false;
  maxFrames?: number;
};

export type CapturedFrame = { frame: number; image: Buffer; mimeType: string; renderMs: number; stats?: FrameStats };

const SHEET_PAGE = "<!doctype html><meta charset=utf-8><style>body{margin:0;background:#111;font:12px system-ui;color:#ddd}" +
  "#g{display:grid;gap:6px;padding:6px}figure{margin:0}img{width:100%;display:block}figcaption{padding:2px 0}</style><div id=g></div>";

/**
 * Renders selected frames deterministically and returns images, objective measurements, console
 * diagnostics and timing. Shared by AI visual inspection and administrator image export, so both
 * see exactly what playback and MP4 export produce.
 */
export async function captureFrames(production: Production, frames: number[], viewport: { width: number; height: number },
  resources: Resource[], signedAssets: Record<string, string>, signal: AbortSignal, options: CaptureOptions = {}) {
  const total = production.scenes.reduce((sum, scene) => sum + scene.durationInFrames, 0);
  const selected = [...new Set(frames.map((frame) => Math.max(0, Math.min(total - 1, Math.round(frame)))))].slice(0, options.maxFrames ?? 12);
  const format = options.format ?? "jpeg";
  const started = Date.now();
  const session = await openRenderSession(production, viewport, resources, signedAssets, signal, { subtitles: options.subtitles ?? null,
    transparent: options.transparent, colorScheme: options.colorScheme, deviceScaleFactor: options.deviceScaleFactor });
  const openMs = Date.now() - started;
  const captured: CapturedFrame[] = [];
  const errors: string[] = [];
  let contactSheet: Buffer | null = null;
  try {
    for (const frame of selected) {
      signal.throwIfAborted();
      const begin = Date.now();
      try {
        await deadline(session.page.evaluate((value) => window.wisnipRenderer!.frame(value), frame),
          options.frameTimeoutMs ?? 20_000, `Frame ${frame} timed out.`);
        if (options.actions?.length) await runActions(session.page, options.actions, signal);
        const png = format === "png" || format === "webp" || options.analyze
          ? await session.page.screenshot({ type: "png", omitBackground: !!options.transparent, timeout: 20_000 }) : null;
        const image = format === "png" ? png!
          : format === "webp" ? await encodeWebp(session.page, png!, options.quality ?? 90)
          : await session.page.screenshot({ type: "jpeg", quality: options.quality ?? 72, timeout: 20_000 });
        captured.push({ frame, image, mimeType: "image/" + format, renderMs: Date.now() - begin,
          ...(png && options.analyze ? { stats: analyzePng(png) } : {}) });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        if (/timed out|Target closed|crashed/i.test(String(error))) break;
      }
    }
    if (options.contactSheet && captured.length > 1) {
      contactSheet = await buildContactSheet(session.page, captured, options.contactSheet, viewport);
    }
  } finally {
    await session.close();
  }
  return { frames: captured, contactSheet, errors: [...new Set([...session.diagnostics, ...errors])].slice(0, 20),
    metrics: { openMs, totalMs: Date.now() - started, averageFrameMs: captured.length ? Math.round(captured.reduce((a, f) => a + f.renderMs, 0) / captured.length) : 0 } };
}

/** Runs interaction steps inside the sandboxed production frame. Selectors address authored content only. */
async function runActions(page: import("playwright-core").Page, actions: CaptureAction[], signal: AbortSignal) {
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!frame) throw new Error("The production frame is not available for interaction.");
  for (const action of actions.slice(0, 20)) {
    signal.throwIfAborted();
    if (action.type === "wait") { await page.waitForTimeout(Math.min(5000, Math.max(0, action.ms))); continue; }
    const target = frame.locator(action.selector).first();
    if (action.type === "click") await target.click({ timeout: 5000 });
    else if (action.type === "fill") {
      // Range inputs cannot be typed into; set the value and dispatch the events React listens for.
      const kind = await target.evaluate((element) => (element as HTMLInputElement).type, undefined, { timeout: 5000 });
      if (kind === "range") await target.evaluate((element, value) => {
        const input = element as HTMLInputElement;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
      }, action.value);
      else await target.fill(action.value, { timeout: 5000 });
    } else await target.press(action.key, { timeout: 5000 });
  }
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function encodeWebp(page: import("playwright-core").Page, png: Buffer, quality: number): Promise<Buffer> {
  const base64 = await page.evaluate(async ({ data, q }) => {
    const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/webp", quality: q / 100 });
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { type: blob.type, data: btoa(text) };
  }, { data: png.toString("base64"), q: Math.max(1, Math.min(100, quality)) });
  if (base64.type !== "image/webp") throw new Error("This Chromium build cannot encode WebP.");
  return Buffer.from(base64.data, "base64");
}

/** Lays captured frames out in a labelled grid inside a separate blank page of the same browser. */
async function buildContactSheet(page: import("playwright-core").Page, frames: CapturedFrame[],
  options: { columns?: number; width?: number; labels?: string[] }, viewport: { width: number; height: number }) {
  const columns = Math.max(1, Math.min(6, options.columns ?? Math.ceil(Math.sqrt(frames.length))));
  const width = Math.max(320, Math.min(2400, options.width ?? 1280));
  const cell = (width - 6 * (columns + 1)) / columns;
  const rows = Math.ceil(frames.length / columns);
  const height = Math.ceil(rows * (cell * viewport.height / viewport.width + 22) + 6 * (rows + 1));
  const sheet = await page.context().newPage();
  try {
    await sheet.setViewportSize({ width, height: Math.min(8000, height) });
    await sheet.setContent(SHEET_PAGE);
    await sheet.evaluate(({ items, columns }) => {
      const grid = document.getElementById("g")!;
      grid.style.gridTemplateColumns = `repeat(${columns}, 1fr)`;
      for (const item of items) {
        const figure = document.createElement("figure");
        const image = document.createElement("img");
        image.src = item.src;
        const caption = document.createElement("figcaption");
        caption.textContent = item.label;
        figure.append(image, caption);
        grid.append(figure);
      }
      return Promise.all([...document.images].map((image) => image.decode()));
    }, { columns, items: frames.map((frame, index) => ({ src: `data:${frame.mimeType};base64,${frame.image.toString("base64")}`,
      label: options.labels?.[index] ?? `frame ${frame.frame}` })) });
    return await sheet.screenshot({ type: "jpeg", quality: 80, fullPage: true });
  } finally {
    await sheet.close();
  }
}

export async function renderMp4(production: Production, options: ExportOptions,
  resources: Resource[], signedAssets: Record<string, string>, signal: AbortSignal,
  progress: (value: ExportProgress) => void): Promise<ExportArtifact> {
  const plan = planVideoExport(production, options);
  if (!process.env.WISNIP_EXPORT_CHROMIUM || !process.env.WISNIP_EXPORT_FFMPEG)
    throw new Error("Configure WISNIP_EXPORT_CHROMIUM and WISNIP_EXPORT_FFMPEG on the export server.");
  const directory = await mkdtemp(join(tmpdir(), "wisnip-export-"));
  const dispose = () => rm(directory, { recursive: true, force: true });
  let session: RenderSession | undefined;
  let audioFile: Awaited<ReturnType<typeof open>> | undefined;
  let video: ReturnType<typeof encoder> | undefined;
  try {
    signal.throwIfAborted();
    progress({ phase: "preparing", rendered: 0, total: plan.frames });
    const pcm = join(directory, "audio.f32");
    const hasAudio = options.audio && production.scenes.some((scene) => scene.audio.some((item) => item.enabled));
    const maximumPcmBytes = Math.round(plan.duration * 48_000) * 8;
    let pcmBytes = 0;
    if (hasAudio) audioFile = await open(pcm, "wx");
    session = await openRenderSession(production, { width: plan.width, height: plan.height }, resources, signedAssets, signal, {
      subtitles: options.subtitles,
      audioSink: hasAudio ? async (bytes) => {
        if (!audioFile || bytes.length > 384_000 || pcmBytes + bytes.length > maximumPcmBytes) return false;
        pcmBytes += bytes.length;
        await audioFile.writeFile(bytes);
        return true;
      } : undefined,
    });
    const { page, diagnostics } = session;

    if (hasAudio) {
      progress({ phase: "audio", rendered: 0, total: plan.frames });
      await deadline(page.evaluate(({ start, duration }) => window.wisnipRenderer!.audio(start, duration), {
        start: options.start / production.settings.fps, duration: plan.duration,
      }), 180_000, "Offline audio preparation timed out.");
      await audioFile!.close();
      audioFile = undefined;
      if (pcmBytes !== maximumPcmBytes) throw new Error("Offline audio has an unexpected length.");
    }

    const path = join(directory, "production.mp4");
    const sizeLimit = 1024 ** 3;
    const audioArgs = hasAudio
      ? ["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", pcm, "-c:a", "aac", "-b:a", "192k"]
      : ["-an"];
    video = encoder(["-f", "image2pipe", "-framerate", String(options.fps), "-vcodec", "png", "-i", "pipe:0",
      ...audioArgs, "-c:v", "libx264", "-preset", "fast", "-crf", String(options.crf),
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-fs", String(sizeLimit), path], signal);
    for (let frame = 0; frame < plan.frames; frame++) {
      signal.throwIfAborted();
      await deadline(page.evaluate((source) => window.wisnipRenderer!.frame(source), plan.sourceFrame(frame)),
        30_000, `Waiting for frame ${frame + 1} timed out.`).catch((error) => {
        if (!diagnostics.length) throw error;
        throw new Error(String(error) + "\n" + diagnostics.join("\n"));
      });
      const png = await page.screenshot({ type: "png", timeout: 30_000 });
      await new Promise<void>((resolve, reject) => video!.child.stdin.write(png, (error) =>
        error ? reject(error) : resolve()));
      progress({ phase: "rendering", rendered: frame + 1, total: plan.frames });
    }
    video.child.stdin.end();
    progress({ phase: "encoding", rendered: plan.frames, total: plan.frames });
    await deadline(video.done, 120_000, "MP4 finalization timed out.");
    const size = (await stat(path)).size;
    if (size === 0 || size >= sizeLimit - 1024 ** 2)
      throw new Error("The export exceeded its output size limit. Select a smaller range or resolution.");
    return { path, dispose };
  } catch (error) {
    video?.child.kill();
    await video?.done.catch(() => {});
    await audioFile?.close().catch(() => {});
    await dispose();
    throw error;
  } finally {
    await session?.close();
  }
}
