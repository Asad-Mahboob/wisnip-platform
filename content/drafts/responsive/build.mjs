// Builds the responsive draft copies of two published Flow Summaries.
//
//   node content/drafts/responsive/build.mjs <nature-of-matter.json> <weight-of-light.json>
//
// Inputs are the published production documents (GET /public-production/<entry>/<revision>).
// Outputs are new, unpublished productions with fresh ids beside this script; the
// originals are never modified. Open one in Unified Studio by creating a new
// production and replacing its Production scope JSON with the file's contents.
import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const [natureFile, weightFile] = process.argv.slice(2);
if (!natureFile || !weightFile) throw new Error("Usage: build.mjs <nature-of-matter.json> <weight-of-light.json>");
/** Flow's supported aspect range (docs/flow-playback/authoring.md). */
const responsive = { minAspect: 0.45, maxAspect: 1.8 };

function replaceOnce(source, from, to, label) {
  const at = source.indexOf(from);
  if (at < 0 || source.indexOf(from, at + 1) >= 0) throw new Error("Patch anchor not unique: " + label);
  return source.slice(0, at) + to + source.slice(at + from.length);
}

function draftOf(production, title) {
  const draft = structuredClone(production);
  draft.id = randomUUID();
  draft.title = title;
  draft.settings.responsive = responsive;
  draft.properties = { ...draft.properties, responsiveDraftOf: production.id };
  for (const scene of draft.scenes) if (scene.code) delete scene.code.compiled;
  return draft;
}

/* ---- Nature of Matter: the six scenes share paint/backdrop/finish/Scene helpers. ---- */
const natureHelpers = `
/* ---- Responsive stage (draft) ------------------------------------------------
   The canvas is the stage (ctx.viewport), not a fixed square. The backdrop,
   vignette and grain bleed to every edge; the chapter mark and scale bar anchor
   to the overlay safe area; the composition is framed by a camera that fits its
   subject region (the central 1180 x 1180) inside the safe area. */
let CUR = null;
const DESIGN = 1350, FOCUS = 1180;
function stageView(viewport, width, height) {
    if (viewport && viewport.width > 0) return viewport;
    return { width: width || DESIGN, height: height || DESIGN, displayScale: 1, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } };
}
function inStage(ctx, s, fn) {
    const V = s.view, saved = [W, H, CX, CY];
    ctx.save();
    ctx.setTransform(s.pw / V.width, 0, 0, s.ph / V.height, 0, 0);
    W = V.width; H = V.height; CX = W / 2; CY = H / 2;
    try { fn(); } finally { W = saved[0]; H = saved[1]; CX = saved[2]; CY = saved[3]; ctx.restore(); }
}
`;

const naturePaint = `function paint(s, draw) {
    CUR = s;
    const ctx = s.ctx, V = s.view, sa = V.safeArea;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = PAL.bg;
    ctx.fillRect(0, 0, s.pw, s.ph);
    const u = s.pw / V.width;
    const cw = Math.max(1, V.width - sa.left - sa.right), ch = Math.max(1, V.height - sa.top - sa.bottom);
    /* Fit the subject region; on the reference canvas with no overlays this is exactly 1. */
    const k = Math.min(cw / FOCUS, ch / FOCUS, Math.max(cw, ch) / DESIGN);
    s.k = k;
    const cx = sa.left + cw / 2, cy = sa.top + ch / 2;
    ctx.setTransform(k * u, 0, 0, k * u, (cx - CX * k) * u, (cy - CY * k) * u);
    draw(ctx);
}`;

const natureFinish = `function finish(ctx, s, t, gt, f, D, chapter, mpp, hudA) {
    const sa = s.view.safeArea;
    inStage(ctx, s, () => {
        ctx.globalCompositeOperation = "source-over";
        ctx.drawImage(s.cache.vig, 0, 0, W, H);
        /* HUD in stage units, inside the safe area, never under 12 CSS px. */
        const m = Math.max(1, 12 / Math.max(0.05, s.view.displayScale || 1) / 22);
        const L = sa.left + 64, T = sa.top, R = W - sa.right - 64;
        const ca = ss(0.4, 1.4, t) * (1 - ss(4.8, 6.0, t));
        txt(ctx, chapter[0], L, T + 108, "500 " + 26 * m + "px " + MONO, PAL.ember, ca * 0.9, "left", 5);
        txt(ctx, chapter[1], L, T + 108 + 48 * m, "italic 400 " + 44 * m + "px " + SERIF, PAL.text, ca, "left", 1);
        if (mpp > 0 && hudA > 0.003) {
            const len = 160 * (s.k || 1), x1 = R, x0 = x1 - len, y = T + 124;
            ctx.globalAlpha = hudA * 0.8;
            ctx.strokeStyle = PAL.ivory;
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(x0, y - 9);
            ctx.lineTo(x0, y);
            ctx.lineTo(x1, y);
            ctx.lineTo(x1, y - 9);
            ctx.stroke();
            txt(ctx, "SCALE", x1, y - 22, "500 " + 22 * m + "px " + MONO, PAL.ember, hudA * 0.85, "right", 4);
            txt(ctx, fmtLen(mpp * 160), x1, y + 42 * m, "400 " + 32 * m + "px " + MONO, PAL.text, hudA, "right", 0);
        }
        if (!s.pat)
            s.pat = ctx.createPattern(s.cache.grain, "repeat");
        ctx.save();
        const ox = (f * 73) % 256, oy = (f * 151) % 256;
        ctx.translate(-ox, -oy);
        ctx.globalAlpha = 0.045;
        ctx.globalCompositeOperation = "overlay";
        ctx.fillStyle = s.pat;
        ctx.fillRect(0, 0, W + 256, H + 256);
        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = "source-over";
    });
}`;

function natureScene(source) {
  let out = replaceOnce(source, "const W = 1350, H = 1350, CX = 675, CY = 675", "let W = 1350, H = 1350, CX = 675, CY = 675", "constants");
  out = replaceOnce(out, "function mk(w, h)", natureHelpers + "function mk(w, h)", "helpers");
  const paintAt = out.indexOf("function paint(s, draw) {");
  const paintEnd = out.indexOf("\n}", paintAt) + 2;
  out = out.slice(0, paintAt) + naturePaint + out.slice(paintEnd);
  const finishAt = out.indexOf("function finish(ctx, s, t, gt, f, D, chapter, mpp, hudA) {");
  const finishEnd = out.indexOf("\n}", finishAt) + 2;
  out = out.slice(0, finishAt) + natureFinish + out.slice(finishEnd);
  out = replaceOnce(out, "function backdrop(ctx, warm, cool) {", "function backdrop(ctx, warm, cool) {\n    inStage(ctx, CUR, () => backdropDesign(ctx, warm, cool));\n}\nfunction backdropDesign(ctx, warm, cool) {", "backdrop");
  out = replaceOnce(out, "function Scene({ frame, fps, globalTime, width, height, quality, children }) {",
    "function Scene({ frame, fps, globalTime, width, height, quality, children, viewport }) {", "scene props");
  out = replaceOnce(out, "        paint(s, ctx => drawScene(ctx, s, t, gt, f));\n    }, [frame, fps, globalTime, width, height, quality, canvasRef, stateRef]);",
    "        s.view = stageView(viewport, width, height);\n        paint(s, ctx => drawScene(ctx, s, t, gt, f));\n    }, [frame, fps, globalTime, width, height, quality, canvasRef, stateRef, viewport]);", "scene effect");
  return out;
}

const nature = draftOf(JSON.parse(readFileSync(natureFile, "utf8")), "The Nature of Matter — All the Way Down (responsive draft)");
for (const scene of nature.scenes) scene.code.source = natureScene(scene.code.source);
writeFileSync(resolve(here, "nature-of-matter.responsive.json"), JSON.stringify(nature, null, 1) + "\n");

/* ---- The Weight of Light: one responsive scene module, each scene its chapter. ---- */
const weight = draftOf(JSON.parse(readFileSync(weightFile, "utf8")), "The Weight of Light (responsive draft)");
weight.settings.width = 1080;
weight.settings.height = 1350;
const weightSource = readFileSync(resolve(here, "src/weight-of-light-scene.js"), "utf8");
weight.scenes.forEach((scene, index) => {
  scene.code = { language: "javascript", source: weightSource };
  scene.properties = { ...scene.properties, chapter: index };
});
writeFileSync(resolve(here, "the-weight-of-the-light.responsive.json"), JSON.stringify(weight, null, 1) + "\n");
console.log("Wrote", nature.id, weight.id);
