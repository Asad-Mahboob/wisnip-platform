import { createProduction, createScene, createAudio } from "../../production";

import { midiToFrequency } from "./synthesis";

import type { CompositionNote } from "./composition";

export function createAudioTestProduction() {
  const production = createProduction("Audiovisual Runtime Test", {
    width: 1280,
    height: 720,
    fps: 30,
    mode: "timeline",
  });

  const scene = createScene("Cinematic Orbit", 900);

  scene.code = {
    language: "jsx",

    source: `
import React from "react";

export default function Scene({
  time,
  width,
  height
}) {
  const angle = time * 0.45;

  const x = 640 + Math.cos(angle) * 290;
  const y = 360 + Math.sin(angle) * 140;

  const pulse =
    1 + Math.sin(time * Math.PI) * 0.08;

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 1280 720"
    >
      <defs>
        <radialGradient id="background">
          <stop stopColor="#14283f" />
          <stop offset="1" stopColor="#030711" />
        </radialGradient>

        <radialGradient id="planet">
          <stop stopColor="#c8e9ff" />
          <stop offset=".5" stopColor="#467fb9" />
          <stop offset="1" stopColor="#10263d" />
        </radialGradient>

        <filter id="glow">
          <feGaussianBlur stdDeviation="10" />
        </filter>
      </defs>

      <rect
        width="1280"
        height="720"
        fill="url(#background)"
      />

      {Array.from({length: 180}, (_, i) => (
        <circle
          key={i}
          cx={(i * 137.51) % 1280}
          cy={(i * 79.13) % 720}
          r={0.5 + (i % 3) * 0.4}
          fill="white"
          opacity={
            0.2 + 0.5 *
            Math.abs(Math.sin(i + time * 0.3))
          }
        />
      ))}

      <ellipse
        cx="640"
        cy="360"
        rx="290"
        ry="140"
        stroke="#6488ac"
        strokeOpacity=".35"
        fill="none"
      />

      <circle
        cx="640"
        cy="360"
        r={100 * pulse}
        fill="#467fb9"
        opacity=".25"
        filter="url(#glow)"
      />

      <circle
        cx="640"
        cy="360"
        r="100"
        fill="url(#planet)"
      />

      <circle
        cx={x}
        cy={y}
        r="15"
        fill="#c9e8ff"
      />

      <text
        x="640"
        y="90"
        textAnchor="middle"
        fill="#ffffff"
        fontSize="30"
        letterSpacing="10"
        fontFamily="sans-serif"
      >
        ORBIT
      </text>

      <text
        x="640"
        y="650"
        textAnchor="middle"
        fill="#9ab4cb"
        fontSize="18"
        fontFamily="monospace"
      >
        AUDIOVISUAL TEST — {time.toFixed(2)}s
      </text>
    </svg>
  );
}
`,
  };

  const notes: CompositionNote[] = [];

  const chords = [
    [45, 52, 57, 60],
    [41, 48, 53, 57],
    [48, 55, 60, 64],
    [43, 50, 55, 59],
    [45, 52, 57, 60],
  ];

  chords.forEach((chord, index) => {
    chord.forEach((note, voice) => {
      notes.push({
        frequency: midiToFrequency(note),

        startTime: index * 6,

        duration: 5,

        waveform: voice === 0 ? "sine" : "triangle",

        volume: voice === 0 ? 0.15 : 0.045,

        pan: (voice - 1.5) * 0.25,

        envelope: {
          attack: 1.5,
          decay: 1,
          sustain: 0.75,
          release: 1,
        },
      });
    });
  });

  const score = createAudio(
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

    "Atmospheric score",
    "score",
    900,
  );

  score.volume = 0.8;
  score.fadeInFrames = 30;
  score.fadeOutFrames = 60;

  scene.audio.push(score);

  for (let i = 0; i < 5; i++) {
    const effect = createAudio(
      {
        type: "code",

        code: {
          language: "javascript",

          source: JSON.stringify({
            notes: [
              {
                frequency: 880,

                startTime: 0,
                duration: 0.2,

                waveform: "sine",
                volume: 0.2,

                envelope: {
                  attack: 0.005,
                  decay: 0.1,
                  sustain: 0.1,
                  release: 0.2,
                },
              },
            ],
          }),
        },
      },

      `Orbital signal ${i + 1}`,
      "effect",
      30,
    );

    effect.startFrame = i * 180 + 60;

    scene.audio.push(effect);
  }

  production.scenes = [scene];

  return production;
}
