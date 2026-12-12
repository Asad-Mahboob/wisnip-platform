// A small Interactive Timeline production used by the browser verification (public Journey player and
// headless execution). Five SVG/HTML scenes at 30 fps:
//   intro (4 s)      falling ball; region: the viewer may change gravity g while it plays
//   experiment (6 s) checkpoint at 2.5 s: set g and drop the ball (requires a drop)
//   heavy (3 s)      only when the experiment recorded regime "heavy" (g > 15)
//   light (3 s)      only when the regime is "light"
//   ending (3 s)     carries g and the regime across scenes
export const INTRO = `import { useInteraction } from "@wisnip/interaction";
export default function Intro({ frame, fps, width, height }) {
  const ix = useInteraction();
  const g = Number(ix.state.g ?? 9.8);
  const t = (frame / fps) % 1.4;
  const y = 70 + Math.min(300, 0.5 * g * t * t * 30);
  return <div style={{ position: "relative", width, height, background: "#0d1b2a", color: "#e0e6f0", fontFamily: "system-ui" }}>
    <svg width={width} height={height} style={{ position: "absolute", inset: 0 }}>
      <line x1="0" x2={width} y1="420" y2="420" stroke="#415a77" strokeWidth="2"/>
      <circle cx={width / 2} cy={y} r="18" fill="#ffd166"/>
    </svg>
    <p style={{ position: "absolute", left: 40, top: 20, margin: 0, fontSize: 28 }}>Falling under g = <b data-testid="g">{g.toFixed(1)}</b> m/s²</p>
    <label style={{ position: "absolute", left: 40, bottom: 40, fontSize: 18 }}>Gravity
      <input data-testid="g-slider" type="range" min="1" max="30" step="0.1" value={g} disabled={!ix.canSet("g")}
        onChange={(e) => ix.set({ g: Number(e.target.value) })} style={{ width: 320, marginLeft: 12 }}/></label>
  </div>;
}`;

export const EXPERIMENT = `import { useEffect, useState } from "react";
import { useInteraction } from "@wisnip/interaction";
export default function Experiment({ width, height }) {
  const ix = useInteraction();
  const g = Number(ix.state.g ?? 9.8);
  const [dropAt, setDropAt] = useState(null);
  const [now, setNow] = useState(0);
  useEffect(() => {
    if (dropAt === null) return;
    let id = 0;
    const tick = () => { setNow(performance.now()); id = requestAnimationFrame(tick); };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [dropAt]);
  const t = dropAt === null ? 0 : Math.max(0, (now - dropAt) / 1000);
  const fallen = Math.min(10, 0.5 * g * t * t);
  const y = 80 + fallen * 32;
  return <div style={{ position: "relative", width, height, background: "#10223a", color: "#e0e6f0", fontFamily: "system-ui" }}>
    <svg width={width} height={height} style={{ position: "absolute", inset: 0 }}>
      <rect x={width / 2 - 2} y="80" width="4" height="320" fill="#1b3a5c"/>
      <circle cx={width / 2} cy={y} r="18" fill="#ffd166"/>
    </svg>
    <p style={{ position: "absolute", left: 40, top: 20, margin: 0, fontSize: 26 }}>Experiment: drop from 10 m</p>
    <p style={{ position: "absolute", left: 40, top: 60, margin: 0, fontSize: 20 }}>Fallen <b data-testid="fallen">{fallen.toFixed(2)}</b> m · predicted time {Math.sqrt(20 / g).toFixed(2)} s</p>
    <div style={{ position: "absolute", left: 40, bottom: 36, display: "flex", gap: 16, alignItems: "center", fontSize: 18 }}>
      <label>g <input data-testid="g-slider" type="range" min="1" max="30" step="0.1" value={g} disabled={!ix.canSet("g")}
        onChange={(e) => ix.set({ g: Number(e.target.value) })} style={{ width: 260 }}/> <b>{g.toFixed(1)}</b></label>
      <button data-testid="drop" disabled={!ix.checkpoint} style={{ fontSize: 18, padding: "8px 18px" }}
        onClick={() => { setDropAt(performance.now()); ix.set({ dropped: true }); }}>Drop the ball</button>
    </div>
  </div>;
}`;

const branch = (label, color) => `import { useInteraction } from "@wisnip/interaction";
export default function Branch({ frame, width, height }) {
  const ix = useInteraction();
  return <div style={{ position: "relative", width, height, background: "${color}", color: "white", fontFamily: "system-ui" }}>
    <p data-testid="branch" style={{ position: "absolute", left: 40, top: 40, margin: 0, fontSize: 44, fontWeight: 700 }}>${label}</p>
    <p style={{ position: "absolute", left: 40, top: 110, margin: 0, fontSize: 22 }}>g = {Number(ix.state.g).toFixed(1)} m/s² · frame {frame}</p>
  </div>;
}`;

export const ENDING = `import { useInteraction } from "@wisnip/interaction";
export default function Ending({ width, height }) {
  const ix = useInteraction();
  return <div style={{ position: "relative", width, height, background: "#0d1b2a", color: "#e0e6f0", fontFamily: "system-ui" }}>
    <p data-testid="ending" style={{ position: "absolute", left: 40, top: 40, margin: 0, fontSize: 30 }}>You explored g = {Number(ix.state.g).toFixed(1)} m/s² ({String(ix.state.regime)})</p>
  </div>;
}`;

export function gravityProduction(helpers) {
  const production = helpers.createProduction("Interactive gravity", { width: 960, height: 540, fps: 30, mode: "hybrid" });
  const make = (id, seconds, source) => Object.assign(helpers.createScene(id, seconds * 30), { id, code: { language: "jsx", source } });
  production.scenes = [
    make("intro", 4, INTRO), make("experiment", 6, EXPERIMENT),
    make("heavy", 3, branch("HEAVY WORLD", "#5a1e2c")), make("light", 3, branch("LIGHT WORLD", "#1e4a5a")), make("ending", 3, ENDING),
  ];
  production.interaction = {
    version: 1,
    variables: [
      { key: "g", label: "Gravity (m/s²)", type: "number", default: 9.8, min: 1, max: 30, step: 0.1, viewer: true },
      { key: "dropped", label: "Ball dropped", type: "boolean", default: false, viewer: true },
      { key: "regime", label: "Regime", type: "choice", options: ["unknown", "heavy", "light"], default: "unknown", viewer: false },
    ],
    checkpoints: [{ id: "drop", label: "Drop the ball", sceneId: "experiment", frame: 75,
      prompt: "Choose a gravity and drop the ball, then continue.", require: { key: "dropped", op: "eq", value: true },
      requireMessage: "Drop the ball first.",
      outcomes: [
        { id: "heavy", label: "Strong gravity", when: { key: "g", op: "gt", value: 15 }, set: { regime: "heavy" } },
        { id: "light", label: "Weak gravity", set: { regime: "light" } },
      ] }],
    regions: [{ id: "tune", label: "Change gravity while it falls", sceneId: "intro", startFrame: 0, durationInFrames: 120, keys: ["g"],
      hint: "Drag the gravity slider while the ball falls" }],
    routes: [
      { sceneId: "heavy", when: { key: "regime", op: "eq", value: "heavy" } },
      { sceneId: "light", when: { key: "regime", op: "eq", value: "light" } },
    ],
    sounds: [],
  };
  return production;
}
