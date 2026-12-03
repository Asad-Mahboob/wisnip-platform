import { createProduction, createVisual, createAudio } from "../production";

import type { Production, AudioElement } from "../production";

const BLACK_HOLE_VISUAL = `
import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";

export default function BlackHole({
  frame = 0,
  fps = 30,
  width = 1280,
  height = 720,
  quality,
}) {
  const host = useRef(null);
  const world = useRef(null);

  useLayoutEffect(() => {
    if (!host.current) return;

    const scene = new THREE.Scene();

    scene.background = new THREE.Color("#020308");

    const camera = new THREE.PerspectiveCamera(
      42,
      width / height,
      0.1,
      1000
    );

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
    });

    renderer.setPixelRatio(1);
    renderer.setSize(width, height);

    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";

    host.current.appendChild(renderer.domElement);

    const blackHole = new THREE.Mesh(
      new THREE.SphereGeometry(2, 64, 64),
      new THREE.MeshBasicMaterial({
        color: 0x000000,
      })
    );

    scene.add(blackHole);

    const disk = new THREE.Group();

    for (let i = 0; i < 48; i++) {
      const radius = 2.5 + i * 0.075;

      const color = new THREE.Color().setHSL(
        0.025 + (1 - i / 48) * 0.09,
        1,
        0.65 - i * 0.008
      );

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(
          radius,
          0.025 + (i % 4) * 0.008,
          8,
          128
        ),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.65 - i * 0.009,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );

      ring.rotation.x = Math.PI / 2;

      disk.add(ring);
    }

    scene.add(disk);

    const particleCount = 4500;

    const positions = new Float32Array(
      particleCount * 3
    );

    const colors = new Float32Array(
      particleCount * 3
    );

    const particles = [];

    let seed = 731;

    function random() {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    }

    for (let i = 0; i < particleCount; i++) {
      const radius = 2.6 + random() * 3.8;
      const angle = random() * Math.PI * 2;

      particles.push({
        radius,
        angle,
        height: (random() - 0.5) * 0.16,
      });

      const color = new THREE.Color().setHSL(
        0.025 + random() * 0.12,
        0.9,
        0.35 + random() * 0.45
      );

      colors[i * 3] = color.r;
      colors[i * 3 + 1] = color.g;
      colors[i * 3 + 2] = color.b;
    }

    const particleGeometry =
      new THREE.BufferGeometry();

    particleGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(positions, 3)
    );

    particleGeometry.setAttribute(
      "color",
      new THREE.BufferAttribute(colors, 3)
    );

    const particleCloud = new THREE.Points(
      particleGeometry,
      new THREE.PointsMaterial({
        size: 0.045,
        vertexColors: true,
        transparent: true,
        opacity: 0.85,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );

    scene.add(particleCloud);

    const starPositions = new Float32Array(2400 * 3);

    for (let i = 0; i < starPositions.length; i++) {
      starPositions[i] = (random() - 0.5) * 240;
    }

    const starGeometry = new THREE.BufferGeometry();

    starGeometry.setAttribute(
      "position",
      new THREE.BufferAttribute(starPositions, 3)
    );

    const stars = new THREE.Points(
      starGeometry,
      new THREE.PointsMaterial({
        color: 0xb9d5ff,
        size: 0.14,
        transparent: true,
        opacity: 0.8,
      })
    );

    scene.add(stars);

    world.current = {
      scene,
      camera,
      renderer,
      disk,
      particles,
      positions,
      particleGeometry,
      starGeometry,
      renderScale: 1,
    };

    return () => {
      world.current = null;

      scene.traverse((object) => {
        object.geometry?.dispose();

        if (Array.isArray(object.material)) {
          object.material.forEach((m) => m.dispose());
        } else {
          object.material?.dispose();
        }
      });

      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
    };
  }, [width, height]);

  useLayoutEffect(() => {
    const w = world.current;

    if (!w) return;

    const t = frame / fps;

    const progress = Math.min(1, t / 30);

    const distance = 19 - progress * 7;

    const angle = 0.3 + t * 0.055;

    w.camera.position.set(
      Math.sin(angle) * distance,
      5.2 - progress * 2.6,
      Math.cos(angle) * distance
    );

    w.camera.lookAt(0, 0, 0);

    w.disk.rotation.y = t * 0.12;

    const scale = quality?.renderScale ?? 1;
    if (w.renderScale !== scale) {
      w.renderer.setPixelRatio(scale);
      w.renderScale = scale;
    }
    const density = quality?.particleScale ?? 1;
    const count = Math.max(1, Math.floor(w.particles.length * density));
    w.particleGeometry.setDrawRange(0, count);
    w.starGeometry.setDrawRange(0, Math.floor(2400 * density));
    for (let i = 0; i < count; i++) {
      const p = w.particles[i];

      const a =
        p.angle + t * 3.2 / Math.pow(p.radius, 1.5);

      w.positions[i * 3] = Math.cos(a) * p.radius;

      w.positions[i * 3 + 1] = p.height;

      w.positions[i * 3 + 2] = Math.sin(a) * p.radius;
    }

    const position = w.particleGeometry.attributes.position;
    position.clearUpdateRanges();
    position.addUpdateRange(0, count * 3);
    position.needsUpdate = true;

    w.renderer.render(w.scene, w.camera);
  }, [frame, fps, width, height, quality?.renderScale, quality?.particleScale]);

  const t = frame / fps;

  const titleOpacity = Math.max(
    0,
    Math.min(1, t / 1.5, (6 - t) / 1.5)
  );

  const endingOpacity = Math.max(
    0,
    Math.min(1, (t - 25) / 2)
  );

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        overflow: "hidden",
        background: "#020308",
        color: "white",
        fontFamily: "Arial, sans-serif",
      }}
    >
      <div
        ref={host}
        style={{
          position: "absolute",
          inset: 0,
        }}
      />

      <div
        style={{
          position: "absolute",
          inset: 0,
          background:
            "radial-gradient(ellipse, transparent 30%, rgba(0,0,0,.65) 100%)",
          pointerEvents: "none",
        }}
      />

      <div
        style={{
          position: "absolute",
          top: 44,
          left: 48,
          fontSize: 15,
          letterSpacing: 7,
          opacity: 0.65,
        }}
      >
        WISNIP / PHYSICS
      </div>

      <div
        style={{
          position: "absolute",
          top: "17%",
          width: "100%",
          textAlign: "center",
          opacity: titleOpacity,
        }}
      >
        <div
          style={{
            fontSize: 17,
            letterSpacing: 9,
            color: "#efb989",
          }}
        >
          A JOURNEY INTO GRAVITY
        </div>

        <div
          style={{
            fontSize: 58,
            fontWeight: 300,
            letterSpacing: 5,
            marginTop: 16,
          }}
        >
          BEYOND THE EVENT HORIZON
        </div>
      </div>

      <div
        style={{
          position: "absolute",
          bottom: "22%",
          width: "100%",
          textAlign: "center",
          opacity: endingOpacity,
        }}
      >
        <div
          style={{
            fontSize: 36,
            letterSpacing: 6,
          }}
        >
          THE POINT OF NO RETURN
        </div>
      </div>
    </div>
  );
}
`;

function createNarration(
  text: string,
  name: string,
  startFrame: number,
  durationInFrames: number,
): AudioElement {
  return {
    ...createAudio(
      {
        type: "narration",
        text,
        language: "en",
        voice: "am_onyx",
      },
      name,
      "narration",
      durationInFrames,
    ),

    startFrame,

    volume: 1,

    properties: {
      speed: 1,
    },
  };
}

export function createProductionTest(): Production {
  const production = createProduction("Beyond the Event Horizon", {
    width: 1280,
    height: 720,
    fps: 30,
    mode: "timeline",
  });

  production.description =
    "Integrated visual, audio and narration runtime test.";

  const scene = production.scenes[0];

  scene.name = "Approaching the Black Hole";

  scene.durationInFrames = 900;

  scene.visuals = [
    {
      ...createVisual("Black Hole Environment", 900),

      code: {
        language: "jsx",
        source: BLACK_HOLE_VISUAL,
      },
    },
  ];

  const lines = [
    {
      text: "Somewhere in the universe, gravity has created something extraordinary.",
      startFrame: 45,
      durationInFrames: 240,
    },
    {
      text: "Matter spirals inward, heating up and releasing enormous amounts of energy.",
      startFrame: 330,
      durationInFrames: 240,
    },
    {
      text: "Beyond the event horizon, even light cannot escape.",
      startFrame: 630,
      durationInFrames: 240,
    },
  ];

  const narration = lines.map((line, index) =>
    createNarration(
      line.text,
      `Narration ${index + 1}`,
      line.startFrame,
      line.durationInFrames,
    ),
  );

  const notes = [];

  const chords = [
    [55, 82.41, 110],
    [49, 73.42, 98],
    [43.65, 65.41, 87.31],
    [49, 73.42, 98],
    [55, 82.41, 110],
  ];

  for (let i = 0; i < chords.length; i++) {
    for (const frequency of chords[i]) {
      notes.push({
        startTime: i * 6,
        duration: 6,
        frequency,
        waveform: "sine",
        volume: 0.13,

        envelope: {
          attack: 1.5,
          decay: 0.8,
          sustain: 0.7,
          release: 1.5,
        },
      });
    }
  }

  const score = {
    ...createAudio(
      {
        type: "code",
        code: {
          language: "javascript",
          source: JSON.stringify({
            volume: 0.8,
            notes,
          }),
        },
      },
      "Deep Space Score",
      "score",
      900,
    ),

    volume: 0.65,

    fadeInFrames: 60,
    fadeOutFrames: 90,
  };

  const effect = {
    ...createAudio(
      {
        type: "code",
        code: {
          language: "javascript",
          source: JSON.stringify({
            volume: 0.5,
            notes: [
              {
                startTime: 0,
                duration: 2.8,
                frequency: 42,
                waveform: "sine",
                volume: 0.6,

                envelope: {
                  attack: 0.08,
                  decay: 0.5,
                  sustain: 0.4,
                  release: 1.2,
                },
              },
            ],
          }),
        },
      },
      "Gravitational Impact",
      "effect",
      90,
    ),

    startFrame: 720,

    volume: 0.7,
  };

  scene.audio = [score, ...narration, effect];

  scene.subtitles = [
    {
      id: crypto.randomUUID(),

      language: "en",

      label: "English",

      style: {},

      cues: lines.map((line) => ({
        id: crypto.randomUUID(),
        text: line.text,
        startFrame: line.startFrame,
        durationInFrames: line.durationInFrames,
      })),
    },
  ];

  return production;
}
