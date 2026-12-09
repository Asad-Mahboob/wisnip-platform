// Verified Wisnip timeline scene: renderer created once per size, rendered per frame, disposed.
// A seeded crystal lattice that assembles over the scene, lit for real-time PBR, with a DOM title.
import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

export default function Scene({ time, width, height, durationInFrames, fps, quality }) {
  const host = useRef(null);
  const state = useRef(null);

  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block";
    host.current.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#0b1020");
    scene.fog = new THREE.FogExp2("#0b1020", 0.06);
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    scene.add(new THREE.HemisphereLight("#bcd7ff", "#1a1020", 0.6));
    const key = new THREE.DirectionalLight("#ffffff", 2.2);
    key.position.set(4, 6, 5);
    scene.add(key);
    const rim = new THREE.PointLight("#5ee7ff", 60, 30, 2);
    rim.position.set(-4, 2, -3);
    scene.add(rim);

    const n = 5, count = n * n * n;
    const sodium = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 24, 16),
      new THREE.MeshStandardMaterial({ color: "#b18cff", roughness: 0.35, metalness: 0.1 }), count);
    const chloride = new THREE.InstancedMesh(new THREE.SphereGeometry(0.26, 24, 16),
      new THREE.MeshStandardMaterial({ color: "#5be37d", roughness: 0.4 }), count);
    scene.add(sodium, chloride);
    const random = mulberry32(7);
    const atoms = [];
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) for (let z = 0; z < n; z++) {
      const target = new THREE.Vector3(x - 2, y - 2, z - 2).multiplyScalar(0.62);
      const start = new THREE.Vector3((random() - 0.5) * 10, (random() - 0.5) * 6, (random() - 0.5) * 10);
      atoms.push({ target, start, delay: random() * 0.35, ion: (x + y + z) % 2 });
    }
    state.current = { renderer, scene, camera, sodium, chloride, atoms, dummy: new THREE.Object3D() };
    return () => {
      scene.traverse((object) => {
        object.geometry?.dispose();
        (Array.isArray(object.material) ? object.material : [object.material]).forEach((m) => m?.dispose());
      });
      renderer.dispose();
      renderer.domElement.remove();
      state.current = null;
    };
  }, [width, height]);

  useLayoutEffect(() => {
    const s = state.current;
    if (!s) return;
    const duration = durationInFrames / fps;
    const progress = time / duration;
    const counters = [0, 0];
    for (const atom of s.atoms) {
      const k = smooth(atom.delay, atom.delay + 0.55, progress);
      s.dummy.position.lerpVectors(atom.start, atom.target, k);
      s.dummy.updateMatrix();
      const mesh = atom.ion ? s.chloride : s.sodium;
      mesh.setMatrixAt(counters[atom.ion]++, s.dummy.matrix);
    }
    s.sodium.count = counters[0];
    s.chloride.count = counters[1];
    s.sodium.instanceMatrix.needsUpdate = true;
    s.chloride.instanceMatrix.needsUpdate = true;
    const angle = 0.6 + time * 0.25;
    s.camera.position.set(Math.cos(angle) * 7.5, 2.4 + Math.sin(time * 0.3) * 0.4, Math.sin(angle) * 7.5);
    s.camera.lookAt(0, 0, 0);
    s.renderer.render(s.scene, s.camera);
  }, [time, width, height, durationInFrames, fps, quality]);

  const titleOpacity = smooth(0.2, 0.8, time) * (1 - smooth(durationInFrames / fps - 0.8, durationInFrames / fps, time));
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden" }}>
      <div ref={host} style={{ position: "absolute", inset: 0 }} />
      <h1 style={{ position: "absolute", left: "6%", top: "8%", margin: 0, color: "#f4f1ea", opacity: titleOpacity,
        font: `600 ${Math.round(height * 0.055)}px system-ui, sans-serif`, letterSpacing: "0.01em" }}>
        Order from motion
      </h1>
    </div>
  );
}
