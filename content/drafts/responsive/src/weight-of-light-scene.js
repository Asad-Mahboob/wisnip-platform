"use strict";
/* The Weight of Light: responsive scene (draft).
   Reference canvas 1080 x 1350. The stage follows the viewport (ctx.viewport):
   - the sky, stars and vignette bleed to every edge of the stage;
   - the sun stays anchored to the stage's left edge, whatever its width;
   - the sail, beams and diagrams are framed by a camera that fits the design's
     subject region into the overlay safe area;
   - text is anchored to the safe area's top and bottom bands, with a minimum
     on-screen size, so it is never hidden under platform controls. */
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = Scene;
const jsx_runtime_1 = require("react/jsx-runtime");
const react_1 = require("react");
const DW = 1080, DH = 1350, TAU = Math.PI * 2;
/* The part of the design that must stay visible: the beams, the sail and the diagrams. */
const SUBJECT = { x: 60, y: 250, w: 960, h: 880 };
const clamp = x => Math.max(0, Math.min(1, x));
const smooth = x => { x = clamp(x); return x * x * (3 - 2 * x); };
const mix = (a, b, t) => a + (b - a) * t;
const rnd = i => { let x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };

/** Camera and anchors for one stage. All values are stage units. */
function layout(view) {
  const w = view.width, h = view.height, sa = view.safeArea;
  const left = sa.left, right = w - sa.right, top = sa.top, bottom = h - sa.bottom;
  const cw = Math.max(1, right - left), ch = Math.max(1, bottom - top);
  // Fit the subject region inside the safe area; never magnify past 1.25x.
  const s = Math.min(cw / SUBJECT.w, ch / (SUBJECT.h + 140), 1.25);
  const cx = left + cw / 2, cy = top + ch / 2;
  const ox = cx - (SUBJECT.x + SUBJECT.w / 2) * s, oy = cy - (SUBJECT.y + SUBJECT.h / 2) * s;
  // At least 12 CSS px for any label, whatever the display scale.
  const minText = 12 / Math.max(0.05, view.displayScale || 1);
  return { w, h, s, ox, oy, left, right, top, bottom, cw, ch, minText,
    X: x => ox + x * s, Y: y => oy + y * s };
}

function draw(c, L, t, g, k, d) {
  const q = clamp(t / d), { w, h, s, X, Y } = L;
  c.clearRect(0, 0, w, h);
  // Sky: centred on the stage, sized by its longer side, so every ratio is covered.
  const R = Math.max(w, h);
  let bg = c.createRadialGradient(w * 0.37, h * 0.33, 20, w / 2, h / 2, R * 0.75);
  bg.addColorStop(0, '#17243b');
  bg.addColorStop(1, '#03060d');
  c.fillStyle = bg;
  c.fillRect(0, 0, w, h);
  function line(x, y, x2, y2, col, lw = 2) { c.strokeStyle = col; c.lineWidth = lw * s; c.beginPath(); c.moveTo(x, y); c.lineTo(x2, y2); c.stroke(); }
  function dot(x, y, r, col) { c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); }
  function glow(x, y, r, col) { let a = c.createRadialGradient(x, y, 0, x, y, r); a.addColorStop(0, col); a.addColorStop(1, 'transparent'); c.fillStyle = a; c.fillRect(x - r, y - r, r * 2, r * 2); }
  function arrow(x, y, x2, y2, col) { line(x, y, x2, y2, col, 4); let a = Math.atan2(y2 - y, x2 - x), l = 18 * s; line(x2, y2, x2 - l * Math.cos(a - .5), y2 - l * Math.sin(a - .5), col, 4); line(x2, y2, x2 - l * Math.cos(a + .5), y2 - l * Math.sin(a + .5), col, 4); }
  /* Text bands: "top" sits under the safe top edge, "bottom" above the safe bottom edge;
     "subject" follows the camera. Sizes scale with the camera but never fall below minText. */
  function text(str, band, dy, size, col = '#e6edf7', font = 'Georgia') {
    const px = Math.max(size * s, L.minText);
    const y = band === 'top' ? L.top + dy * s + px : band === 'bottom' ? L.bottom - dy * s : Y(dy);
    c.fillStyle = col; c.font = `${px}px ${font}`; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillText(str, L.left + L.cw / 2, y, L.cw - 24 * s);
  }
  // Stars spread over the whole stage (area-preserving stage: the count needs no change).
  for (let i = 0; i < 170; i++) dot(rnd(i * 3) * w, rnd(i * 3 + 1) * h, (.6 + 2 * rnd(i * 3 + 2)) * Math.max(s, .6), `rgba(205,225,255,${.15 + .5 * rnd(i + 800)})`);
  function sail(x, y, sc, open) {
    c.save(); c.translate(x, y); c.scale(sc * s, sc * s); c.rotate(-.18 + .025 * Math.sin(g * .4));
    let a = 220 * open, b = 300;
    for (let j = 0; j < 4; j++) {
      let pts = [[0, -b], [a, 0], [0, b], [-a, 0]], A = pts[j], B = pts[(j + 1) % 4];
      let gr = c.createLinearGradient(A[0], A[1], B[0], B[1]);
      gr.addColorStop(0, '#e8f3ff'); gr.addColorStop(.4, j % 2 ? '#536e91' : '#a8bdd4'); gr.addColorStop(.52, '#f7fbff'); gr.addColorStop(1, '#30425f');
      c.fillStyle = gr; c.beginPath(); c.moveTo(0, 0); c.lineTo(...A); c.lineTo(...B); c.closePath(); c.fill();
      c.strokeStyle = '#aabed7'; c.lineWidth = 1; c.stroke();
      for (let n = 1; n < 12; n++) { let f = n / 12; c.strokeStyle = 'rgba(255,255,255,.12)'; c.beginPath(); c.moveTo(A[0] * f, A[1] * f); c.lineTo(B[0] * f, B[1] * f); c.stroke(); }
    }
    c.fillStyle = '#c7a875'; c.fillRect(-24, -24, 48, 48); c.fillStyle = '#344b67'; c.fillRect(-15, -15, 30, 30); c.restore();
  }
  // The sun is anchored to the stage's left edge (not the camera), at the beams' height.
  const sunX = -80 * s, sunY = Y(570);
  function sun() {
    glow(sunX, sunY, 650 * s, 'rgba(255,172,65,.38)'); glow(sunX, sunY, 350 * s, 'rgba(255,224,147,.8)'); dot(sunX, sunY, 230 * s, '#ffdf9b');
    for (let i = 0; i < 50; i++) { let a = rnd(i + 30) * TAU, r = (210 + rnd(i + 100) * 22) * s; dot(sunX + Math.cos(a) * r, sunY + Math.sin(a) * r, (5 + rnd(i) * 12) * s, 'rgba(255,150,60,.18)'); }
  }
  function beam(y, x0, x1, reverse = false) {
    line(x0, y, x1, y, 'rgba(255,211,139,.12)', 2);
    for (let i = 0; i < 5; i++) { let f = ((g * .65 + i / 5) % 1); if (reverse) f = 1 - f; let x = mix(x0, x1, f); glow(x, y, 22 * s, 'rgba(255,205,120,.35)'); dot(x, y, 4 * s, '#ffe4b4'); }
  }
  text('S I L V E R   /   S I L E N C E', 'top', 30, 23, '#a7b9d0', 'monospace');
  if (k === 0 || k === 4) {
    sun();
    // The sail keeps its place in the composition; beams run from the sun's limb to it.
    let x = X(k === 0 ? mix(630, 700, smooth(q)) : mix(700, 850, smooth(q))), y = Y(630);
    const beamStart = Math.max(sunX + 230 * s + 20 * s, X(150));
    for (let i = 0; i < 11; i++) beam(Y(320 + i * 60), beamStart, x - 100 * s);
    sail(x, y, k === 4 ? mix(1, .48, smooth(q)) : 1, smooth(t / 6) * .94 + .06);
    if (t > 8) { arrow(x + 50 * s, Y(960), x + 180 * s, Y(960), '#ffda9a'); text('Momentum transfer', 'bottom', 40, 32, '#ffd99b'); }
    if (k === 4 && q > .7) { text('THE WEIGHT OF LIGHT', 'top', 110, 62); text('A silent engine', 'top', 190, 35, '#b4c5da'); }
  }
  if (k === 1) {
    let mirror = smooth((t - 9) / 2);
    c.fillStyle = mirror > .5 ? '#b8cce2' : '#283243'; c.fillRect(X(690), Y(280), 42 * s, 650 * s);
    for (let i = 0; i < 7; i++) { let y = Y(360 + i * 75); beam(y, Math.min(X(100), sunX + 260 * s), X(690)); if (mirror > .5) beam(y + 25 * s, X(100), X(690), true); glow(X(690), y, 45 * s, 'rgba(255,192,99,.25)'); }
    arrow(X(740), Y(605), X(740 + 100 + 100 * mirror), Y(605), '#ffda9a');
    text(mirror > .5 ? 'Reflection' : 'Absorption', 'top', 90, 60);
    text(mirror > .5 ? 'Δp = 2E/c' : 'Δp = E/c', 'bottom', 40, 68, '#ffda9a');
  }
  if (k === 2) {
    // The wave spans the full stage width, so wide screens show more of it.
    let y = Y(600);
    line(0, y, w, y, '#33455f');
    c.beginPath();
    for (let px = 0; px <= w; px += 3) {
      const x = (px - L.ox) / s;
      let yy = y + 100 * s * Math.sin(x * .023 - g * 4) * Math.exp(-Math.pow((x - 540) / 290, 2));
      if (px === 0) c.moveTo(px, yy); else c.lineTo(px, yy);
    }
    c.strokeStyle = '#a9d7ff'; c.lineWidth = 5 * s; c.stroke();
    glow(X(540), y, 220 * s, 'rgba(115,170,255,.16)');
    arrow(X(260), Y(820), X(820), Y(820), '#ffda9a');
    text(t < 10 ? 'Momentum is not just mv' : 'p = E / c', 'top', 90, t < 10 ? 49 : 92);
    text(t < 20 ? 'Energy travels with the wave' : 'Rest mass = 0   •   Momentum ≠ 0', 'bottom', 40, 39, '#ffda9a');
  }
  if (k === 3) {
    let count = Math.floor(mix(1, 26, smooth(t / 10)));
    for (let i = 0; i < count; i++) beam(Y(300 + i * 600 / 26), Math.min(X(100), 40 * s), X(740));
    c.fillStyle = '#b6c9de'; c.fillRect(X(740), Y(270), 35 * s, 690 * s);
    for (let i = 0; i < 5; i++) arrow(X(790), Y(370 + i * 120), X(900), Y(370 + i * 120), '#ffda9a');
    text('Radiation pressure', 'top', 90, 60);
    text(t < 9 ? 'Many tiny transfers' : '≈ 9.1 μN / m²', 'bottom', 90, 62, '#ffda9a');
    text('Perfect mirror • sunlight at 1 AU', 'bottom', 40, 29, '#b4c5da');
  }
  // Vignette over the whole stage.
  let vig = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * .3, w / 2, h / 2, R * .68);
  vig.addColorStop(0, 'transparent'); vig.addColorStop(1, 'rgba(0,0,0,.55)');
  c.fillStyle = vig; c.fillRect(0, 0, w, h);
}

function stageOf(width, height, viewport) {
  if (viewport && viewport.width > 0) return viewport;
  // Older players and exports: the reference canvas, no overlays.
  return { width: width || DW, height: height || DH, displayScale: 1, safeArea: { top: 0, right: 0, bottom: 0, left: 0 } };
}

function Scene({ frame = 0, globalTime = 0, fps = 30, durationInFrames = 900, quality, width, height, viewport, properties }) {
  const ref = (0, react_1.useRef)(null);
  const view = stageOf(width, height, viewport);
  (0, react_1.useLayoutEffect)(() => {
    const a = ref.current;
    if (!a) return;
    // Buffer: device pixels for the displayed size, scaled by quality, capped at ~2.8 MP.
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const rs = Math.max(.4, Math.min(1, quality?.renderScale || 1));
    let px = Math.max(.5, Math.min(1.5, (view.displayScale || 1) * dpr)) * rs;
    if (view.width * view.height * px * px > 1500 * 1875) px = Math.sqrt(1500 * 1875 / (view.width * view.height));
    const bw = Math.round(view.width * px), bh = Math.round(view.height * px);
    if (a.width !== bw || a.height !== bh) { a.width = bw; a.height = bh; }
    const c = a.getContext('2d');
    c.setTransform(bw / view.width, 0, 0, bh / view.height, 0, 0);
    const k = typeof properties?.chapter === 'number' ? properties.chapter : 0;
    draw(c, layout(view), frame / fps, globalTime, k, durationInFrames / fps);
  }, [frame, globalTime, fps, durationInFrames, quality?.renderScale, view.width, view.height, view.displayScale,
    view.safeArea.top, view.safeArea.right, view.safeArea.bottom, view.safeArea.left, properties?.chapter]);
  return (0, jsx_runtime_1.jsx)("canvas", { ref, style: { width: '100%', height: '100%', display: 'block' } });
}
