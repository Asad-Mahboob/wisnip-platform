---
name: svg-canvas-programming
description: "Programming 2D and 2.5D Wisnip scenes with SVG and the Canvas 2D API inside React: deterministic per-frame drawing, crisp scaling to the production size, typography, paths and morphs, layered parallax and when 2D is the better choice than WebGL. Use for diagrams that must be beautiful, kinetic typography, 2D animation, illustrations and canvas particle work."
compatibility: Wisnip Visual Runtime (React 19, Canvas 2D, inline SVG; system fonts only)
metadata:
  version: "1.0.0"
  stages: "program,correct,resources,library"
  triggers: "svg,canvas,2d,2.5d,diagram,illustration,typography,vector,path,chart,graph,poster,thumbnail,kinetic,parallax,ink,line"
  depends: "studio-production-schema"
---

# SVG and Canvas in Wisnip

## Choosing
- **SVG**: typography, labelled diagrams, line art, morphing paths, anything that must stay crisp at every export resolution and remain inspectable. Export as true vector is possible only when the scene is pure SVG/DOM.
- **Canvas 2D**: thousands of moving marks, painterly textures, trails, procedural 2D fields. Raster.
- **WebGL**: depth, lighting, materials, large particle counts. Combine freely: a WebGL layer under an SVG overlay is often the best composition.

## SVG pattern
```jsx
export default function Scene({ time, width, height }) {
  const t = Math.min(1, time / 3);
  return (
    <svg viewBox="0 0 1920 1080" width={width} height={height} style={{ position: "absolute", inset: 0 }}>
      <rect width="1920" height="1080" fill="#0e0f14" />
      <path d="M200 800 C 600 200, 1300 200, 1720 800" fill="none" stroke="#ffd166" strokeWidth="6"
        pathLength="1" strokeDasharray="1" strokeDashoffset={1 - t} />
    </svg>
  );
}
```
Author in a fixed `viewBox` (the production's design size) and let `width`/`height` scale it. Animate attributes from `time`; never use SMIL, CSS keyframes or transitions (they are not frame-deterministic).

## Canvas pattern
Create the canvas once; draw in a layout effect keyed on `[frame, width, height]`:
```jsx
const canvas = useRef(null);
useLayoutEffect(() => {
  const c = canvas.current, dpr = Math.min(2, window.devicePixelRatio || 1);
  if (c.width !== Math.round(width * dpr)) { c.width = Math.round(width * dpr); c.height = Math.round(height * dpr); }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, height);
  // draw everything from `time` — the whole frame, every frame
}, [time, width, height]);
return <canvas ref={canvas} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} />;
```
Trails must be computed from time (e.g. draw the last N positions analytically), not accumulated across frames: seeking must produce the same image.

## Responsive productions
When `settings.responsive` is set (every Flow Summary), `width`/`height` are the *stage*, which follows the screen, and `props.viewport` adds `aspect`, `orientation`, `safeArea` (stage units) and `displayScale`. Fill the stage edge to edge; frame the subject with a uniform camera fitted into the safe area; anchor HUD text to the safe-area edges; extend fields and timelines to the full width instead of letterboxing. An SVG `viewBox` with `preserveAspectRatio="xMidYMid slice"` is acceptable only for pure backgrounds: it crops. See the flow-authoring skill for the canvas and inset values.

## Typography
- Only system fonts load (CSP permits `blob:` fonts from prepared assets only). Use `system-ui, -apple-system, "Segoe UI", sans-serif` or a serif stack, and design with weight, size, tracking and space rather than exotic faces.
- Size text from `height` (titles 5–8 % of height, labels ≥ 3 %), or in responsive productions from the camera scale with a 12 CSS px floor (`12 / viewport.displayScale`). Keep text out of the bottom 18 % in timeline productions (subtitles live there), or out of `viewport.safeArea` when it is given.
- Contrast ≥ 4.5:1 for body text. Prefer sentence case, few words, one idea per moment.

## Quality
2D is not a lesser medium: composition, rhythm, easing (`smoothstep`, custom cubic beziers), negative space and colour carry the work. Avoid default-looking charts; design every mark.
