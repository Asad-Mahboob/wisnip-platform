// A single still image (exactly one frame) in three.js, verified on the export renderer.
// Composition: low horizon on the lower third, Moon on the upper-right third, five mountain ridges
// fading with atmospheric perspective, mist between ridges, a seeded star field.
// Why it never renders black: every visible surface uses MeshBasicMaterial (unaffected by lights),
// the sky is a gradient backdrop, colours are set in sRGB, and render() runs on the first commit.
import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";

function mulberry32(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// A ridge silhouette: sum of a few seeded sine octaves, closed down to the bottom of the frame.
function ridge(rand, { y, amplitude, roughness, color, z }) {
  const shape = new THREE.Shape();
  const phases = [0, 1, 2, 3].map(() => rand() * Math.PI * 2);
  shape.moveTo(-20, -8);
  for (let i = 0; i <= 240; i++) {
    const x = -20 + (40 * i) / 240;
    const h = Math.sin(x * 0.35 + phases[0]) * 0.6 + Math.sin(x * 0.9 + phases[1]) * 0.3 * roughness
      + Math.sin(x * 2.3 + phases[2]) * 0.12 * roughness + Math.abs(Math.sin(x * 4.1 + phases[3])) * 0.06 * roughness;
    shape.lineTo(x, y + h * amplitude);
  }
  shape.lineTo(20, -8);
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color }));
  mesh.position.z = z;
  return mesh;
}

// Mist: a band whose alpha fades to zero at top and bottom, so it has no visible edges.
function mistTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 4; canvas.height = 128;
  const g = canvas.getContext("2d");
  const gradient = g.createLinearGradient(0, 0, 0, 128);
  gradient.addColorStop(0, "rgba(160,180,230,0)"); gradient.addColorStop(0.55, "rgba(160,180,230,1)"); gradient.addColorStop(1, "rgba(160,180,230,0)");
  g.fillStyle = gradient; g.fillRect(0, 0, 4, 128);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function glowTexture(inner, outer) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const g = canvas.getContext("2d");
  const gradient = g.createRadialGradient(128, 128, 0, 128, 128, 128);
  gradient.addColorStop(0, inner); gradient.addColorStop(0.25, outer); gradient.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = gradient; g.fillRect(0, 0, 256, 256);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export default function MoonlitLandscape({ width, height, frame }) {
  const host = useRef(null);
  const world = useRef(null);

  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.current.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    camera.position.set(0, 0, 14);
    camera.lookAt(0, 0, 0);
    const rand = mulberry32(7);

    // Sky: a vertical gradient on a large backdrop (deep indigo to a cool horizon glow).
    const sky = new THREE.Mesh(new THREE.PlaneGeometry(60, 34), new THREE.ShaderMaterial({ depthWrite: false,
      uniforms: { top: { value: new THREE.Color("#070b1f") }, horizon: { value: new THREE.Color("#2b3d6b") } },
      vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      // #include must start its own line; colorspace_fragment converts the linear result to the output colour space.
      fragmentShader: "uniform vec3 top;\nuniform vec3 horizon;\nvarying vec2 vUv;\nvoid main() {\n  float t = smoothstep(0.25, 0.75, vUv.y);\n" +
        "  gl_FragColor = vec4(mix(horizon, top, t), 1.0);\n#include <colorspace_fragment>\n}" }));
    sky.position.z = -20;
    scene.add(sky);

    // Stars: seeded, denser and brighter toward the zenith.
    const count = 900, positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      positions[i * 3] = (rand() - 0.5) * 40; positions[i * 3 + 1] = Math.pow(rand(), 0.6) * 11 - 1; positions[i * 3 + 2] = -18;
    }
    const starGeometry = new THREE.BufferGeometry();
    starGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    scene.add(new THREE.Points(starGeometry, new THREE.PointsMaterial({ color: "#dfe7ff", size: 0.06, sizeAttenuation: true, transparent: true, opacity: 0.85 })));

    // Moon with a soft halo: the focal point, on the upper-right third.
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture("rgba(235,240,255,0.55)", "rgba(140,165,230,0.18)"), depthWrite: false }));
    halo.position.set(3.6, 2.6, -6); halo.scale.set(6, 6, 1);
    const moon = new THREE.Mesh(new THREE.CircleGeometry(0.75, 64), new THREE.MeshBasicMaterial({ color: "#f4f1e6" }));
    moon.position.set(3.6, 2.6, -5.9);
    scene.add(halo, moon);

    // Ridges, far to near: lighter and bluer with distance (atmospheric perspective), mist between them.
    const ridges = [
      { y: -0.6, amplitude: 1.1, roughness: 0.6, color: "#33456f", z: -5 },
      { y: -1.2, amplitude: 1.4, roughness: 0.8, color: "#26335b", z: -4 },
      { y: -1.8, amplitude: 1.4, roughness: 1.0, color: "#1c2749", z: -3 },
      { y: -2.6, amplitude: 1.2, roughness: 1.2, color: "#121a33", z: -2 },
      { y: -3.4, amplitude: 0.9, roughness: 1.4, color: "#0a0f20", z: -1 },
    ];
    const mistMap = mistTexture();
    ridges.forEach((spec, i) => {
      scene.add(ridge(rand, spec));
      if (i < ridges.length - 1) {
        const mist = new THREE.Mesh(new THREE.PlaneGeometry(44, 2.2), new THREE.MeshBasicMaterial({ map: mistMap, transparent: true, opacity: 0.22 - i * 0.04, depthWrite: false }));
        mist.position.set(0, spec.y - 0.5, spec.z + 0.5);
        scene.add(mist);
      }
    });

    world.current = { renderer, scene, camera };
    return () => {
      scene.traverse((object) => {
        object.geometry?.dispose();
        const material = object.material;
        if (material) { material.map?.dispose(); material.dispose(); }
      });
      renderer.dispose();
      renderer.domElement.remove();
      world.current = null;
    };
  }, [width, height]);

  // Render on every commit, including the first: a still has only frame 0.
  useLayoutEffect(() => {
    const w = world.current;
    if (w) w.renderer.render(w.scene, w.camera);
  }, [frame, width, height]);

  return <div ref={host} style={{ position: "absolute", inset: 0, background: "#070b1f" }} />;
}
