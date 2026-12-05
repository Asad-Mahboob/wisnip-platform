import { useEffect, useState } from "react";

import { data } from "react-router";

import { Play, Pause, RotateCcw } from "lucide-react";

import type { Route } from "./+types/visual-test";

import { requireAdmin } from "../../lib/admin.server";

import { createProduction, createScene } from "../../production";

import { ProductionRuntime } from "../../runtime";

import type { RuntimeSnapshot } from "../../runtime";

import { VisualPreview } from "../../runtime/visual/visual-preview";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { headers } = await requireAdmin(request, context);

  return data(null, { headers });
}

const svgCode = `
import React from "react";

export default function Orbit({
  time,
  width,
  height
}) {
  const cx = width / 2;
  const cy = height / 2;

  const angle = time * 0.8;

  const rx = width * 0.27;
  const ry = height * 0.22;

  const x =
    cx + Math.cos(angle) * rx;

  const y =
    cy + Math.sin(angle) * ry;

  return (
    <svg
      width={width}
      height={height}
      viewBox={
        "0 0 " + width + " " + height
      }
    >
      <defs>
        <radialGradient id="space">
          <stop
            offset="0%"
            stopColor="#142d46"
          />
          <stop
            offset="100%"
            stopColor="#03070e"
          />
        </radialGradient>

        <radialGradient id="star">
          <stop
            offset="0%"
            stopColor="#ffffff"
          />
          <stop
            offset="50%"
            stopColor="#ffd88b"
          />
          <stop
            offset="100%"
            stopColor="#f18a34"
          />
        </radialGradient>
      </defs>

      <rect
        width={width}
        height={height}
        fill="url(#space)"
      />

      {Array.from(
        { length: 100 },
        (_, i) => (
          <circle
            key={i}
            cx={(i * 173.73) % width}
            cy={(i * 93.37) % height}
            r={1 + (i % 3) * 0.4}
            fill="white"
            opacity={0.2 + (i % 5) * 0.1}
          />
        )
      )}

      <ellipse
        cx={cx}
        cy={cy}
        rx={rx}
        ry={ry}
        fill="none"
        stroke="#80b7e8"
        strokeWidth="2"
        opacity=".4"
      />

      <circle
        cx={cx}
        cy={cy}
        r={height * 0.09}
        fill="url(#star)"
      />

      <circle
        cx={x}
        cy={y}
        r={height * 0.025}
        fill="#79c9ef"
      />

      <text
        x={cx}
        y={height * 0.13}
        textAnchor="middle"
        fontSize={height * 0.045}
        fill="white"
        fontWeight="600"
      >
        Orbital Motion
      </text>

      <text
        x={cx}
        y={height * 0.88}
        textAnchor="middle"
        fontSize={height * 0.025}
        fill="#91b2d0"
      >
        React + SVG
      </text>
    </svg>
  );
}
`;

const canvasCode = `
import React, {
  useRef,
  useLayoutEffect
} from "react";

export default function Particles({
  time,
  width,
  height
}) {
  const ref = useRef(null);

  useLayoutEffect(() => {
    const canvas = ref.current;

    if (!canvas) return;

    const ctx =
      canvas.getContext("2d");

    if (!ctx) return;

    ctx.fillStyle = "#050810";

    ctx.fillRect(
      0, 0, width, height
    );

    const cx = width / 2;
    const cy = height / 2;

    for (let i = 0; i < 700; i++) {
      const angle =
        i * 2.399963 +
        time * (0.2 + i % 7 * 0.04);

      const radius =
        Math.sqrt(i / 700) *
        height * 0.39;

      const wave =
        Math.sin(
          time * 2 + i * 0.1
        ) * 15;

      const x =
        cx +
        Math.cos(angle) *
        (radius + wave);

      const y =
        cy +
        Math.sin(angle) *
        (radius + wave);

      ctx.fillStyle =
        "hsla(" +
        (175 + i % 70) +
        ", 85%, 65%, 0.8)";

      ctx.beginPath();

      ctx.arc(
        x,
        y,
        1.5 + i % 3,
        0,
        Math.PI * 2
      );

      ctx.fill();
    }

    ctx.fillStyle = "#ffffff";

    ctx.textAlign = "center";

    ctx.font =
      "600 " +
      height * 0.045 +
      "px system-ui";

    ctx.fillText(
      "Particle Dynamics",
      cx,
      height * 0.1
    );
  }, [time, width, height]);

  return (
    <canvas
      ref={ref}
      width={width}
      height={height}
    />
  );
}
`;

const threeCode = `
import React, {
  useRef,
  useLayoutEffect
} from "react";

import * as THREE from "three";

export default function Geometry({
  time,
  width,
  height
}) {
  const host = useRef(null);
  const state = useRef(null);

  useLayoutEffect(() => {
    if (!host.current) return;

    const scene = new THREE.Scene();

    scene.background =
      new THREE.Color("#080d17");

    const camera =
      new THREE.PerspectiveCamera(
        42,
        width / height,
        0.1,
        100
      );

    camera.position.set(
      0, 0, 6
    );

    const renderer =
      new THREE.WebGLRenderer({
        antialias: true
      });

    renderer.setPixelRatio(1);

    renderer.setSize(
      width,
      height
    );

    host.current.appendChild(
      renderer.domElement
    );

    const geometry =
      new THREE.TorusKnotGeometry(
        1,
        0.32,
        160,
        24
      );

    const material =
      new THREE.MeshStandardMaterial({
        color: "#45c8c0",
        metalness: 0.55,
        roughness: 0.28
      });

    const mesh =
      new THREE.Mesh(
        geometry,
        material
      );

    scene.add(mesh);

    scene.add(
      new THREE.AmbientLight(
        0xffffff,
        1.2
      )
    );

    const key =
      new THREE.DirectionalLight(
        0x8cdfff,
        4
      );

    key.position.set(
      3, 4, 5
    );

    scene.add(key);

    const rim =
      new THREE.DirectionalLight(
        0x9b65ff,
        3
      );

    rim.position.set(
      -4, 1, -3
    );

    scene.add(rim);

    state.current = {
      scene,
      camera,
      renderer,
      mesh
    };

    return () => {
      state.current = null;

      geometry.dispose();

      material.dispose();

      renderer.dispose();

      renderer.forceContextLoss();

      renderer.domElement.remove();
    };
  }, [width, height]);

  useLayoutEffect(() => {
    const current = state.current;

    if (!current) return;

    current.mesh.rotation.x =
      time * 0.35;

    current.mesh.rotation.y =
      time * 0.65;

    current.renderer.render(
      current.scene,
      current.camera
    );
  }, [time, width, height]);

  return (
    <div
      style={{
        position: "relative",
        width,
        height
      }}
    >
      <div ref={host} />

      <div
        style={{
          position: "absolute",
          top: "6%",
          width: "100%",
          textAlign: "center",
          color: "white",
          fontSize: height * 0.045,
          fontWeight: 600
        }}
      >
        Three-dimensional Geometry
      </div>
    </div>
  );
}
`;

function createTestProduction() {
  const production = createProduction("Visual Runtime Test", {
    width: 1280,
    height: 720,
    fps: 30,
    mode: "timeline",
  });

  const svgScene = createScene("SVG Orbit", 300);

  svgScene.code = {
    language: "jsx",
    source: svgCode,
  };

  const canvasScene = createScene("Canvas Particles", 300);

  canvasScene.code = {
    language: "jsx",
    source: canvasCode,
  };

  const threeScene = createScene("Three.js Geometry", 300);

  threeScene.code = {
    language: "jsx",
    source: threeCode,
  };

  production.scenes = [svgScene, canvasScene, threeScene];

  return production;
}

export default function VisualTest() {
  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);

  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);

  useEffect(() => {
    const instance = new ProductionRuntime(createTestProduction());

    setRuntime(instance);

    setSnapshot(instance.getSnapshot());

    const unsubscribe = instance.subscribe(setSnapshot);

    return () => {
      unsubscribe();

      instance.dispose();
    };
  }, []);

  if (!runtime || !snapshot) {
    return <div className="p-8 text-muted">Preparing visual test...</div>;
  }

  const clock = snapshot.clock;

  const playing = clock.status === "playing";

  const production = runtime.getProduction();

  return (
    <div
      className="
        mx-auto flex max-w-6xl
        flex-col gap-5 p-5 sm:p-8
      "
    >
      <div>
        <h1 className="text-2xl font-semibold">Visual Runtime Test</h1>

        <p className="mt-1 text-sm text-muted">
          React, SVG, Canvas and Three.js
        </p>
      </div>

      {/* Scene navigation */}
      <div className="flex flex-wrap gap-2">
        {production.scenes.map((scene) => (
          <button
            key={scene.id}
            type="button"
            onClick={() => runtime.seekScene(scene.id)}
            className={`
                rounded-lg border
                border-border px-4 py-2
                text-sm
                ${
                  snapshot.scene?.scene.id === scene.id
                    ? "bg-accent/10 text-accent"
                    : "bg-surface text-muted"
                }
              `}
          >
            {scene.name}
          </button>
        ))}
      </div>

      {/* Preview */}
      <div
        className="
          aspect-video w-full
          overflow-hidden rounded-xl
          border border-border
        "
      >
        <VisualPreview runtime={runtime} />
      </div>

      {/* Master timeline */}
      <div
        className="
          space-y-4 rounded-xl
          border border-border
          bg-surface p-4
        "
      >
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label={playing ? "Pause" : "Play"}
            onClick={() => runtime.clock.toggle()}
            className="
              flex h-10 w-10
              items-center justify-center
              rounded-lg bg-accent
              text-white
            "
          >
            {playing ? <Pause size={18} /> : <Play size={18} />}
          </button>

          <button
            type="button"
            aria-label="Reset"
            onClick={() => runtime.clock.stop()}
            className="
              rounded-lg p-2
              hover:bg-soft
            "
          >
            <RotateCcw size={18} />
          </button>

          <span
            className="
              text-sm tabular-nums
              text-muted
            "
          >
            {clock.time.toFixed(2)}s{" / "}
            {clock.durationInSeconds}s
          </span>

          <select
            aria-label="Playback speed"
            value={clock.playbackRate}
            onChange={(event) =>
              runtime.clock.setPlaybackRate(Number(event.target.value))
            }
            className="
              ml-auto rounded-lg border
              border-border bg-page
              px-3 py-2 text-sm
            "
          >
            <option value={0.25}>0.25x</option>

            <option value={0.5}>0.5x</option>

            <option value={1}>1x</option>

            <option value={1.5}>1.5x</option>

            <option value={2}>2x</option>
          </select>
        </div>

        <input
          type="range"
          aria-label="Production timeline"
          min={0}
          max={clock.durationInFrames - 1}
          step={1}
          value={clock.frame}
          onChange={(event) =>
            runtime.clock.seekFrame(Number(event.target.value))
          }
          className="
            w-full cursor-pointer
            accent-accent
          "
        />

        <div
          className="
            grid grid-cols-2 gap-3
            text-sm sm:grid-cols-4
          "
        >
          <div>
            <p className="text-muted">Global frame</p>

            <p className="font-mono">{clock.frame}</p>
          </div>

          <div>
            <p className="text-muted">Scene frame</p>

            <p className="font-mono">{snapshot.scene?.localFrame}</p>
          </div>

          <div>
            <p className="text-muted">Target FPS</p>

            <p className="font-mono">{clock.fps}</p>
          </div>

          <div>
            <p className="text-muted">Status</p>

            <p className="font-mono">{clock.status}</p>
          </div>
        </div>
      </div>
    </div>
  );
}
