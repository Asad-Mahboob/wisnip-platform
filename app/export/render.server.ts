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

/**
 * The sandbox runtime as it will be inlined and hashed for the sandbox's CSP. The HTML parser
 * normalizes CRLF and lone CR to LF before the browser hashes an inline script, so the hash must
 * be computed over normalized text: a bundle checked out with CRLF line endings (git autocrlf on
 * Windows) otherwise produces a hash the browser rejects and every capture fails.
 */
export function inlineScriptSource(bundle: string): string {
  return bundle.replace(/\r\n?/g, "\n").replace(/<\/script/gi, "<\\/script");
}
const hostDocument = (background: string) => '<!doctype html><meta charset="utf-8"><style>html,body,#root,#root>div:first-child{margin:0;width:100%;height:100%;overflow:hidden;background:' + background + '}#root{position:relative;container-type:size;font-family:system-ui,sans-serif}#root>div:first-child{display:flex;align-items:center;justify-content:center;position:relative}</style><div id="root"></div><script src="/runtime/export-renderer.js"></script>';
const host = hostDocument("#000");
export type ExportProgress = { phase: "preparing" | "audio" | "rendering" | "encoding"; rendered: number; total: number;
  /** Measured per-stage timings, so slow exports can be diagnosed (ms). */
  metrics?: { openMs?: number; audioMs?: number; averageFrameMs?: number; averageCaptureMs?: number; encodeMs?: number } };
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

const RUNTIME_PROBE = `(() => {
  if (window.__wisnipProbe) return;
  const probe = window.__wisnipProbe = { draws: 0, clears: 0, contexts: [], shaderErrors: [], programErrors: [] };
  const wrap = (proto) => {
    if (!proto || proto.__wisnipWrapped) return;
    proto.__wisnipWrapped = true;
    for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) {
      const original = proto[name]; if (!original) continue;
      proto[name] = function () { probe.draws++; return original.apply(this, arguments); };
    }
    const clear = proto.clear; proto.clear = function () { probe.clears++; return clear.apply(this, arguments); };
    const compile = proto.compileShader;
    proto.compileShader = function (shader) { compile.call(this, shader);
      if (!this.isContextLost() && this.getShaderParameter(shader, this.COMPILE_STATUS) === false && probe.shaderErrors.length < 8)
        probe.shaderErrors.push(String(this.getShaderInfoLog(shader) || "unknown").slice(0, 600)); };
    const link = proto.linkProgram;
    proto.linkProgram = function (program) { link.call(this, program);
      if (!this.isContextLost() && this.getProgramParameter(program, this.LINK_STATUS) === false && probe.programErrors.length < 8)
        probe.programErrors.push(String(this.getProgramInfoLog(program) || "unknown").slice(0, 600)); };
  };
  if (window.WebGLRenderingContext) wrap(WebGLRenderingContext.prototype);
  if (window.WebGL2RenderingContext) wrap(WebGL2RenderingContext.prototype);
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    const ctx = getContext.call(this, type, options);
    if (ctx && probe.contexts.length < 16 && !probe.contexts.some((c) => c.canvas === this)) probe.contexts.push({ canvas: this, type: String(type) });
    return ctx;
  };
})();`;

/** Evidence gathered from the sandbox for the frame just captured; counters reset after reading. */
export type RuntimeEvidence = { drawCalls: number; clears: number; shaderErrors: string[]; programErrors: string[];
  canvases: { type: string; width: number; height: number; cssWidth: number; cssHeight: number; visible: boolean }[]; elements: number; svgElements: number };

async function readRuntimeEvidence(page: import("playwright-core").Page): Promise<RuntimeEvidence | undefined> {
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!frame) return undefined;
  return frame.evaluate(() => {
    const p = (window as unknown as { __wisnipProbe?: { draws: number; clears: number; contexts: { canvas: HTMLCanvasElement; type: string }[]; shaderErrors: string[]; programErrors: string[] } }).__wisnipProbe;
    if (!p) return undefined;
    const result = { drawCalls: p.draws, clears: p.clears, shaderErrors: [...p.shaderErrors], programErrors: [...p.programErrors],
      canvases: p.contexts.filter((c) => c.canvas.isConnected).map((c) => { const box = c.canvas.getBoundingClientRect(); const style = getComputedStyle(c.canvas);
        return { type: c.type, width: c.canvas.width, height: c.canvas.height, cssWidth: Math.round(box.width), cssHeight: Math.round(box.height),
          visible: box.width > 0 && box.height > 0 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0 }; }),
      elements: document.body.querySelectorAll("*").length, svgElements: document.querySelectorAll("svg *").length };
    p.draws = 0; p.clears = 0; p.shaderErrors.length = 0; p.programErrors.length = 0;
    return result;
  }).catch(() => undefined);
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
    colorScheme?: "light" | "dark"; deviceScaleFactor?: number; background?: string }): Promise<RenderSession> {
  if (options.background && !/^#[0-9a-f]{6}$/i.test(options.background)) throw new Error("Background must be a #rrggbb colour.");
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
    const [hostScript, sandboxScript, characterScript] = await Promise.all([
      loadRuntimeScript("export-renderer.js"),
      loadRuntimeScript("visual-runtime.js"),
      JSON.stringify(production).includes("@wisnip/characters") || resources.some((resource) => resource.kind === "character")
        ? loadRuntimeScript("character-runtime.js") : Promise.resolve(null),
    ]);
    const extensionSources = characterScript ? { "@wisnip/characters": characterScript.toString("utf8") } : undefined;
    const source = inlineScriptSource(sandboxScript.toString("utf8"));
    const inlineRuntime = { source, sha256: createHash("sha256").update(source).digest("base64") };
    browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: true,
      args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"], timeout: 20_000 });
    signal.throwIfAborted();
    const context = await browser.newContext({ viewport, serviceWorkers: "block", acceptDownloads: false,
      ...(options.colorScheme ? { colorScheme: options.colorScheme } : {}), deviceScaleFactor: options.deviceScaleFactor ?? 1 });
    await context.routeWebSocket("**/*", (socket) => socket.close());
    // Runtime evidence for every frame of the sandbox: WebGL draw calls, canvases, shader compile and
    // link failures. Read per captured frame (runtimeProbe) so a black frame can be told apart from
    // "nothing was drawn", "drawn off-screen/unlit" or "shader failed".
    await context.addInitScript(RUNTIME_PROBE);
    const page = await context.newPage();
    const diagnostics: string[] = [];
    page.on("console", (entry) => {
      const type = entry.type();
      // three.js reports shader, context and resource problems as warnings, not only errors.
      if ((type === "error" || (type === "warning" && /THREE\.|WebGL|shader|GL_/i.test(entry.text()) && !/GL Driver Message .*Performance|GPU stall/i.test(entry.text()))) && diagnostics.length < 20)
        diagnostics.push((type === "warning" ? "warning: " : "") + entry.text().slice(0, 1500));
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
        return route.fulfill({ contentType: "text/html", body: options.transparent ? hostDocument("transparent")
          : options.background ? hostDocument(options.background) : host });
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
    }, JSON.stringify({ production: snapshot, resources, assetUrls, subtitles: options.subtitles, inlineRuntime, extensionSources })),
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
  /** Host background behind the production (e.g. an edition's page colour); ignored when transparent. */
  background?: string;
  /** Also serialize the frame as SVG when it is pure vector content (one <svg>, no canvas/WebGL/images). */
  svg?: boolean;
  /** Also return one labelled contact sheet of every captured frame. */
  contactSheet?: { columns?: number; width?: number; labels?: string[] } | false;
  maxFrames?: number;
};

export type CapturedFrame = { frame: number; image: Buffer; mimeType: string; renderMs: number; stats?: FrameStats; runtime?: RuntimeEvidence;
  /** Present when svg was requested: the serialized vector frame, or why the frame is not pure vector. */
  svg?: { ok: true; markup: string } | { ok: false; reason: string } };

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
  const open = () => openRenderSession(production, viewport, resources, signedAssets, signal, { subtitles: options.subtitles ?? null,
    transparent: options.transparent, colorScheme: options.colorScheme, deviceScaleFactor: options.deviceScaleFactor, background: options.background });
  let session = await open();
  // A scene that throws leaves the page's runtime in an error state. Scenes after it are captured in a
  // fresh session (the old one is closed first: one browser at a time), so one broken scene does not
  // hide the rest of the production from inspection and evaluation.
  const sceneOf = (frame: number) => { let end = 0; for (const [i, scene] of production.scenes.entries()) { end += scene.durationInFrames; if (frame < end) return i; } return production.scenes.length - 1; };
  let brokenScene = -1, reopens = 0;
  const earlier: string[] = [];
  const openMs = Date.now() - started;
  const captured: CapturedFrame[] = [];
  const errors: string[] = [];
  let contactSheet: Buffer | null = null;
  try {
    for (const frame of selected) {
      signal.throwIfAborted();
      if (brokenScene >= 0 && sceneOf(frame) !== brokenScene) {
        if (reopens >= 4) break;
        earlier.push(...session.diagnostics);
        await session.close();
        session = await open();
        brokenScene = -1; reopens++;
      }
      if (brokenScene >= 0) continue; // same broken scene: its error is already reported once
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
          ...(png && options.analyze ? { stats: analyzePng(png) } : {}),
          ...(options.analyze ? { runtime: await readRuntimeEvidence(session.page) } : {}),
          ...(options.svg ? { svg: await vectorFrame(session.page) } : {}) });
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
        if (/Target closed|crashed/i.test(String(error))) break;
        brokenScene = sceneOf(frame);
      }
    }
    if (options.contactSheet && captured.length > 1) {
      contactSheet = await buildContactSheet(session.page, captured, options.contactSheet, viewport);
    }
  } finally {
    await session.close();
  }
  return { frames: captured, contactSheet, errors: [...new Set([...earlier, ...session.diagnostics, ...errors])].slice(0, 20),
    metrics: { openMs, totalMs: Date.now() - started, averageFrameMs: captured.length ? Math.round(captured.reduce((a, f) => a + f.renderMs, 0) / captured.length) : 0 } };
}

/**
 * Serializes the current frame as SVG only when it is genuinely vector: exactly one top-level <svg>
 * and no canvas, WebGL, video, images or visible HTML text outside it. Anything else would be a
 * raster wrapped in SVG, which is refused.
 */
async function vectorFrame(page: import("playwright-core").Page): Promise<{ ok: true; markup: string } | { ok: false; reason: string }> {
  const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
  if (!frame) return { ok: false, reason: "The production frame is not available." };
  return frame.evaluate(() => {
    const raster = document.querySelectorAll("canvas, video, img, picture, iframe, object, embed").length;
    if (raster) return { ok: false as const, reason: `The frame contains ${raster} raster element(s) (canvas/WebGL, video or images).` };
    const roots = [...document.querySelectorAll("svg")].filter((svg) => !svg.parentElement?.closest("svg"));
    if (roots.length !== 1) return { ok: false as const, reason: roots.length ? `The frame has ${roots.length} separate SVG roots.` : "The frame has no SVG content." };
    const svg = roots[0];
    const outside = [...document.body.querySelectorAll("*")].filter((el) => !svg.contains(el) && !el.contains(svg) &&
      (el.textContent ?? "").trim() && el.children.length === 0 && getComputedStyle(el).visibility !== "hidden" && getComputedStyle(el).display !== "none");
    if (outside.length) return { ok: false as const, reason: "The frame has HTML text outside the SVG." };
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const box = svg.getBoundingClientRect();
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    if (!clone.getAttribute("width")) clone.setAttribute("width", String(Math.round(box.width)));
    if (!clone.getAttribute("height")) clone.setAttribute("height", String(Math.round(box.height)));
    if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${Math.round(box.width)} ${Math.round(box.height)}`);
    // Resolve CSS variables and inherited colours that would otherwise be lost outside the page.
    const source = [svg, ...svg.querySelectorAll("*")], target = [clone, ...clone.querySelectorAll("*")];
    source.forEach((el, i) => {
      const style = getComputedStyle(el);
      const t = target[i] as SVGElement;
      for (const prop of ["fill", "stroke", "stroke-width", "opacity", "fill-opacity", "stroke-opacity", "font-family", "font-size", "font-weight", "color"])
        if (style.getPropertyValue(prop)) t.style.setProperty(prop, style.getPropertyValue(prop));
    });
    // Static, self-contained output: no scripts, event handlers, embedded HTML or external references.
    clone.querySelectorAll("script, foreignObject").forEach((el) => el.remove());
    for (const el of [clone, ...clone.querySelectorAll("*")]) for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) el.removeAttribute(attr.name);
      else if ((name === "href" || name === "xlink:href" || name === "src") && !/^(#|data:image\/(png|jpeg|webp);)/i.test(attr.value)) el.removeAttribute(attr.name);
    }
    return { ok: true as const, markup: '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone) };
  });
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
  const startedAt = Date.now();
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
    const metrics: NonNullable<ExportProgress["metrics"]> = { openMs: Date.now() - startedAt };
    const audioStarted = Date.now();

    if (hasAudio) {
      progress({ phase: "audio", rendered: 0, total: plan.frames });
      await deadline(page.evaluate(({ start, duration }) => window.wisnipRenderer!.audio(start, duration), {
        start: options.start / production.settings.fps, duration: plan.duration,
      }), 180_000, "Offline audio preparation timed out.");
      await audioFile!.close();
      audioFile = undefined;
      if (pcmBytes !== maximumPcmBytes) throw new Error("Offline audio has an unexpected length.");
      metrics.audioMs = Date.now() - audioStarted;
    }

    const path = join(directory, "production.mp4");
    const sizeLimit = 1024 ** 3;
    const audioArgs = hasAudio
      ? ["-f", "f32le", "-ar", "48000", "-ac", "2", "-i", pcm, "-c:a", "aac", "-b:a", "192k"]
      : ["-an"];
    video = encoder(["-f", "image2pipe", "-framerate", String(options.fps), "-vcodec", "png", "-i", "pipe:0",
      ...audioArgs, "-c:v", "libx264", "-preset", "fast", "-crf", String(options.crf),
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-fs", String(sizeLimit), path], signal);
    // Frames are written without waiting for FFmpeg to consume each one (respecting backpressure),
    // so rendering the next frame overlaps encoding the previous one.
    const stdin = video.child.stdin;
    // Lossless capture with Chromium's fast PNG encoder (same pixels, much less compression work);
    // falls back to Playwright's screenshot if the DevTools session is unavailable.
    const cdp = await page.context().newCDPSession(page).catch(() => null);
    const capturePng = async (_frame: number): Promise<Buffer> => {
      if (cdp) {
        const shot = await deadline(cdp.send("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }), 30_000, "Frame capture timed out.");
        return Buffer.from(shot.data, "base64");
      }
      return page.screenshot({ type: "png", timeout: 30_000 });
    };
    let captureTotal = 0, frameTotal = 0;
    for (let frame = 0; frame < plan.frames; frame++) {
      signal.throwIfAborted();
      const begin = Date.now();
      await deadline(page.evaluate((source) => window.wisnipRenderer!.frame(source), plan.sourceFrame(frame)),
        30_000, `Waiting for frame ${frame + 1} timed out.`).catch((error) => {
        if (!diagnostics.length) throw error;
        throw new Error(String(error) + "\n" + diagnostics.join("\n"));
      });
      const captureBegin = Date.now();
      const png = await capturePng(frame);
      captureTotal += Date.now() - captureBegin;
      if (!stdin.write(png)) await deadline(Promise.race([
        new Promise<void>((resolve) => stdin.once("drain", resolve)),
        // If FFmpeg exits, "drain" never fires: surface its error instead of waiting.
        video.done.then(() => { throw new Error("The encoder exited before all frames were written."); }),
      ]), 60_000, "The encoder stopped accepting frames.");
      frameTotal += Date.now() - begin;
      metrics.averageFrameMs = Math.round(frameTotal / (frame + 1));
      metrics.averageCaptureMs = Math.round(captureTotal / (frame + 1));
      progress({ phase: "rendering", rendered: frame + 1, total: plan.frames, metrics });
    }
    stdin.end();
    const encodeStarted = Date.now();
    progress({ phase: "encoding", rendered: plan.frames, total: plan.frames, metrics });
    await deadline(video.done, 120_000, "MP4 finalization timed out.");
    metrics.encodeMs = Date.now() - encodeStarted;
    progress({ phase: "encoding", rendered: plan.frames, total: plan.frames, metrics });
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

// ---------------------------------------------------------------------------
// Bounded execution sessions (AI execution environment)
//
// One fresh browser per call, closed afterwards: no persistent Chromium. A script of at most 40 steps
// drives the production through the same runtime, sandbox and bridge as public playback: seeking,
// simulated playback that honours checkpoints and routes, the viewer's own DOM interaction inside the
// sandbox (which reaches the host only through the validated @wisnip/interaction bridge), host-side
// completion, expectations and captures. Host commands are never exposed to production code.
// ---------------------------------------------------------------------------
export type ExecutionStep =
  | { op: "seek"; frame: number }
  | { op: "advance"; seconds: number }
  | { op: "policy"; value: "viewer" | "canonical" | "author" }
  | { op: "set"; values: Record<string, unknown> }
  | { op: "complete"; skip?: boolean }
  | { op: "reset" }
  | { op: "click"; selector: string }
  | { op: "fill"; selector: string; value: string }
  | { op: "press"; selector: string; key: string }
  | { op: "wait"; ms: number }
  | { op: "capture"; label?: string }
  | { op: "expect"; blocked?: boolean; checkpoint?: string | null; sceneId?: string; state?: Record<string, unknown>;
      frameAtLeast?: number; frameAtMost?: number; text?: { selector: string; contains: string } };

export type ExecutionLogEntry = { index: number; op: string; ok: boolean; frame: number; sceneId: string | null; blocked: boolean;
  checkpoint: string | null; state?: Record<string, unknown>; error?: string; detail?: string };

export async function executeProductionScript(production: Production, viewport: { width: number; height: number },
  resources: Resource[], signedAssets: Record<string, string>, signal: AbortSignal, steps: ExecutionStep[],
  options: { maxCaptures?: number; quality?: number; policy?: "viewer" | "canonical" | "author" } = {}) {
  const started = Date.now();
  const session = await openRenderSession(production, viewport, resources, signedAssets, signal, { subtitles: null });
  const { page } = session;
  const log: ExecutionLogEntry[] = [];
  const captures: { index: number; label: string; frame: number; image: Buffer; mimeType: string; stats: FrameStats }[] = [];
  const errors: string[] = [];
  const hasInteraction = !!production.interaction;
  type Result = { ok: boolean; error?: string; frame: number; blocked: boolean; sceneId: string | null;
    view: { state: Record<string, unknown>; checkpoint: { id: string } | null } | null };
  const command = (value: unknown) => deadline(page.evaluate((c) => window.wisnipRenderer!.interaction(c as never), value) as Promise<Result>, 20_000, "Interaction command timed out.");
  const settle = () => deadline(page.evaluate(() => window.wisnipRenderer!.settle()), 20_000, "The production did not settle.");
  const record = (index: number, op: string, result: Result, extra: Partial<ExecutionLogEntry> = {}) => {
    log.push({ index, op, ok: result.ok, frame: result.frame, sceneId: result.sceneId, blocked: result.blocked,
      checkpoint: result.view?.checkpoint?.id ?? null, ...(result.view ? { state: result.view.state } : {}),
      ...(result.error ? { error: result.error } : {}), ...extra });
  };
  try {
    await deadline(page.evaluate(() => window.wisnipRenderer!.frame(0)), 30_000, "The production did not open.");
    if (hasInteraction) await command({ op: "policy", value: options.policy ?? "viewer" });
    for (const [index, step] of steps.slice(0, 40).entries()) {
      signal.throwIfAborted();
      try {
        if (step.op === "seek") {
          await deadline(page.evaluate((f) => window.wisnipRenderer!.frame(f), Math.max(0, Math.round(step.frame))), 20_000, `Seeking to ${step.frame} timed out.`);
          record(index, step.op, await command({ op: "view" }));
        } else if (step.op === "advance" || step.op === "policy" || step.op === "set" || step.op === "complete" || step.op === "reset") {
          if (!hasInteraction && step.op !== "advance") throw new Error("This production has no Interactive Timeline (set one with set_interaction first).");
          const result = await command(step);
          await settle();
          record(index, step.op, { ...result, ...(await command({ op: "view" })), ok: result.ok, error: result.error });
        } else if (step.op === "click" || step.op === "fill" || step.op === "press" || step.op === "wait") {
          const { op, ...rest } = step;
          await runActions(page, [{ type: op, ...rest } as CaptureAction], signal);
          await page.waitForTimeout(80); // let bridge requests reach the host
          await settle();
          record(index, step.op, await command({ op: "view" }));
        } else if (step.op === "capture") {
          if (captures.length >= (options.maxCaptures ?? 8)) throw new Error("Capture limit reached.");
          await settle();
          const png = await page.screenshot({ type: "png", timeout: 20_000 });
          const image = await page.screenshot({ type: "jpeg", quality: options.quality ?? 72, timeout: 20_000 });
          const view = await command({ op: "view" });
          captures.push({ index, label: step.label ?? `step ${index + 1}`, frame: view.frame, image, mimeType: "image/jpeg", stats: analyzePng(png) });
          record(index, step.op, view, { detail: step.label });
        } else if (step.op === "expect") {
          const view = await command({ op: "view" });
          const failures: string[] = [];
          if (step.blocked !== undefined && view.blocked !== step.blocked) failures.push(`blocked is ${view.blocked}`);
          if (step.checkpoint !== undefined && (view.view?.checkpoint?.id ?? null) !== step.checkpoint) failures.push(`checkpoint is ${view.view?.checkpoint?.id ?? "none"}`);
          if (step.sceneId !== undefined && view.sceneId !== step.sceneId) failures.push(`scene is ${view.sceneId}`);
          if (step.frameAtLeast !== undefined && view.frame < step.frameAtLeast) failures.push(`frame ${view.frame} < ${step.frameAtLeast}`);
          if (step.frameAtMost !== undefined && view.frame > step.frameAtMost) failures.push(`frame ${view.frame} > ${step.frameAtMost}`);
          for (const [key, value] of Object.entries(step.state ?? {}))
            if (JSON.stringify(view.view?.state[key]) !== JSON.stringify(value)) failures.push(`${key} is ${JSON.stringify(view.view?.state[key])}`);
          if (step.text) {
            const frame = page.frames().find((candidate) => candidate !== page.mainFrame());
            const text = await frame?.locator(step.text.selector).first().textContent({ timeout: 3000 }).catch(() => null);
            if (!text?.includes(step.text.contains)) failures.push(`text of ${step.text.selector} is ${JSON.stringify(text?.slice(0, 80) ?? null)}`);
          }
          record(index, step.op, { ...view, ok: failures.length === 0, ...(failures.length ? { error: "Expectation failed: " + failures.join("; ") } : {}) });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
        log.push({ index, op: step.op, ok: false, frame: -1, sceneId: null, blocked: false, checkpoint: null, error: message });
        if (/Target closed|crashed|Visual rendering failed/i.test(message)) break;
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message.split("\n")[0] : String(error));
  } finally {
    await session.close();
  }
  return { log, captures, errors: [...new Set([...session.diagnostics, ...errors])].slice(0, 20), metrics: { totalMs: Date.now() - started } };
}

/**
 * Renders a range of the production's mixed timeline audio offline (48 kHz stereo float), through the
 * same offline mixer as MP4 export. `select` keeps only some clips (e.g. one category) for per-bus
 * measurements.
 */
export async function renderAudioPcm(production: Production, start: number, duration: number, resources: Resource[],
  signedAssets: Record<string, string>, signal: AbortSignal): Promise<Float32Array> {
  const expected = Math.round(duration * 48_000) * 2;
  if (expected <= 0 || duration > 180) throw new Error("Choose an audio range of at most three minutes.");
  const chunks: Buffer[] = [];
  let bytes = 0;
  const session = await openRenderSession(production, { width: 320, height: 180 }, resources, signedAssets, signal, {
    subtitles: null,
    audioSink: async (chunk) => {
      if (chunk.length > 384_000 || bytes + chunk.length > expected * 4) return false;
      chunks.push(Buffer.from(chunk)); bytes += chunk.length;
      return true;
    },
  });
  try {
    await deadline(session.page.evaluate(({ start, duration }) => window.wisnipRenderer!.audio(start, duration), { start, duration }),
      180_000, "Offline audio rendering timed out.");
  } finally {
    await session.close();
  }
  const all = Buffer.concat(chunks);
  return new Float32Array(all.buffer, all.byteOffset, Math.floor(all.length / 4));
}
