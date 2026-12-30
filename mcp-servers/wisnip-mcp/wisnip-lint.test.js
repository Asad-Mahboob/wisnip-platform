// Tests for the scene/layer code lint (run with: npm test in this folder).
// The valid samples must pass; each broken sample must be rejected with a
// message naming the problem, matching the application's static checks.

import { test } from "node:test";
import assert from "node:assert/strict";

import { checkSceneCodeModule, lintSceneModule, lintProductionCode, SANDBOX_MODULES, MAX_SCENE_CODE } from "./wisnip-lint.js";
import { buildModelLayerCode, uniqueAlias } from "./wisnip-core.js";

const jsx = (source) => ({ language: "jsx", source });

/** A minimal valid animated scene (the shape the guide teaches). */
const VALID_SCENE = `
import React, { useRef, useLayoutEffect } from "react";
import * as THREE from "three";

export default function SpinScene({ frame, fps, width, height }) {
  const container = useRef(null);
  const world = useRef(null);
  const time = frame / fps;
  useLayoutEffect(() => {
    const host = container.current;
    if (!host) return undefined;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#101014");
    const camera = new THREE.PerspectiveCamera(50, width / height, 0.1, 100);
    camera.position.set(0, 1, 4);
    camera.lookAt(0, 0.5, 0);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(1);
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);
    scene.add(new THREE.AmbientLight("#ffffff", 1));
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: "#4ecdc4" }));
    mesh.position.y = 0.5;
    scene.add(mesh);
    world.current = { scene, camera, renderer, mesh };
    return () => {
      mesh.geometry.dispose();
      mesh.material.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      world.current = null;
      return undefined;
    };
  }, [width, height]);
  useLayoutEffect(() => {
    const w = world.current;
    if (!w) return;
    w.mesh.rotation.y = time;
    w.renderer.render(w.scene, w.camera);
  }, [frame, fps, width, height]);
  return <div style={{ position: "absolute", inset: 0 }} ref={container} />;
}
`;

test("the valid sample scene passes with no problems", () => {
  assert.deepEqual(lintSceneModule(jsx(VALID_SCENE), { aliases: [], mode: "timeline" }), []);
});

test("the generated GLB model layer template passes the lint", () => {
  const source = buildModelLayerCode("anime-hero");
  assert.deepEqual(lintSceneModule(jsx(source), { aliases: ["anime-hero"], mode: "timeline" }), []);
  const withTransform = buildModelLayerCode("hero", { position: [1, 0, 0], scale: [2, 2, 2] });
  assert.deepEqual(lintSceneModule(jsx(withTransform), { aliases: ["hero"] }), []);
  assert.match(withTransform, /group\.position\.set\(1, 0, 0\);/);
});

test("syntax errors are reported with location", () => {
  const problems = lintSceneModule(jsx("export default function S({ frame }) { const x = ; }"));
  assert.ok(problems.length > 0);
  assert.match(problems.join(" "), /Expected|expected/i);
});

test("disallowed imports are rejected, sandbox modules and aliases are not", () => {
  const addons = lintSceneModule(jsx('import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";\nexport default function S() { return <div />; }'));
  assert.ok(addons.some((problem) => problem.includes("three/addons") && problem.includes("not available in the sandbox")));

  const aliasBare = lintSceneModule(jsx('import hero from "hero";\nexport default function S() { return <div />; }'), { aliases: ["hero"] });
  assert.deepEqual(aliasBare, []);

  const aliasPrefixed = lintSceneModule(jsx('import hero from "@wisnip/resource/hero";\nexport default function S() { return <div />; }'), { aliases: ["hero"] });
  assert.deepEqual(aliasPrefixed, []);

  const unknown = lintSceneModule(jsx('import x from "lodash";\nexport default function S() { return <div />; }'), { aliases: ["hero"] });
  assert.ok(unknown.some((problem) => problem.includes("lodash")));

  for (const name of SANDBOX_MODULES)
    // hybrid mode so the timeline-only @wisnip/interaction rule does not fire for its own module
    assert.deepEqual(lintSceneModule(jsx(`import * as m from "${name}";\nexport default function S() { return <div />; }`), { mode: "hybrid" }), []);
});

test("dynamic import() and missing default export are rejected", () => {
  const dynamic = lintSceneModule(jsx('export default async function S() { const m = await import("three"); return <div />; }'));
  assert.ok(dynamic.some((problem) => problem.includes("Dynamic import()")));

  const noDefault = lintSceneModule(jsx('export function S() { return <div />; }'));
  assert.ok(noDefault.some((problem) => problem.includes("default export")));

  const namedDefault = lintSceneModule(jsx('function S() { return <div />; }\nexport { S as default };'));
  assert.deepEqual(namedDefault, []);
});

test("network, eval and wall-clock APIs are rejected", () => {
  for (const [source, fragment] of [
    ['export default function S() { fetch("/x"); return <div />; }', "Network access"],
    ['export default function S() { const x = eval("1"); return <div />; }', "Dynamic code evaluation"],
    ['export default function S() { const x = Date.now(); return <div />; }', "wall-clock"],
    ['export default function S() { const x = performance.now(); return <div />; }', "wall-clock"],
  ]) {
    const problems = lintSceneModule(jsx(source));
    assert.ok(problems.some((problem) => problem.includes(fragment)), `${source} -> ${problems.join("; ")}`);
  }
});

test("invented three.js classes and methods are rejected against the real r187 exports", () => {
  const invented = lintSceneModule(jsx(`
import * as THREE from "three";
export default function S() {
  const material = new THREE.PointsBasicMaterial({ size: 2 });
  return <div />;
}
`));
  assert.ok(invented.some((problem) => problem.includes("THREE.PointsBasicMaterial") && problem.includes("r187")));

  const wrongMethod = lintSceneModule(jsx(`
import * as THREE from "three";
export default function S() {
  const shape = new THREE.Shape();
  shape.close();
  return <div />;
}
`));
  assert.ok(wrongMethod.some((problem) => problem.includes("close()") && problem.includes("closePath()")));

  const realMethod = lintSceneModule(jsx(`
import * as THREE from "three";
export default function S() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  shape.closePath();
  return <div />;
}
`));
  assert.deepEqual(realMethod, []);
});

test("JSX string styles, React elements inside .add() and THREE.Geometry are rejected", () => {
  const stringStyle = lintSceneModule(jsx('export default function S() { return <div style="opacity: 0.5" />; }'));
  assert.ok(stringStyle.some((problem) => problem.includes("style must be an object")));

  const reactInAdd = lintSceneModule(jsx(`
import React from "react";
import * as THREE from "three";
export default function S() {
  const scene = new THREE.Scene();
  scene.add(<mesh />);
  return <div />;
}
`));
  assert.ok(reactInAdd.some((problem) => problem.includes("never React elements")));

  const oldGeometry = lintSceneModule(jsx(`
import * as THREE from "three";
export default function S() {
  const geometry = new THREE.Geometry();
  return <div />;
}
`));
  assert.ok(oldGeometry.some((problem) => problem.includes("THREE.Geometry was removed")));
});

test("a WebGLRenderer created in a per-frame effect is rejected", () => {
  const perFrame = lintSceneModule(jsx(`
import React, { useLayoutEffect } from "react";
import * as THREE from "three";
export default function S({ frame, width, height }) {
  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer();
    renderer.setSize(width, height);
    return () => renderer.dispose();
  }, [frame, width, height]);
  return <div />;
}
`));
  assert.ok(perFrame.some((problem) => problem.includes("WebGLRenderer is created in an effect that re-runs every frame")));

  const once = lintSceneModule(jsx(`
import React, { useLayoutEffect } from "react";
import * as THREE from "three";
export default function S({ width, height }) {
  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer();
    renderer.setSize(width, height);
    return () => renderer.dispose();
  }, [width, height]);
  return <div />;
}
`));
  assert.deepEqual(once, []);
});

test("timeline determinism rules apply only to timeline mode", () => {
  const clock = jsx(`
import * as THREE from "three";
export default function S() {
  const clock = new THREE.Clock();
  const t = clock.getElapsedTime();
  return <div>{String(t)}</div>;
}
`);
  assert.ok(lintSceneModule(clock, { mode: "timeline" }).some((problem) => problem.includes("THREE.Clock")));
  assert.deepEqual(lintSceneModule(clock, { mode: "hybrid" }), []);

  const raf = jsx("export default function S() { requestAnimationFrame(() => {}); return <div />; }");
  assert.ok(lintSceneModule(raf, { mode: "timeline" }).some((problem) => problem.includes("requestAnimationFrame")));
  assert.deepEqual(lintSceneModule(raf, { mode: "hybrid" }), []);

  const timers = jsx("export default function S() { setTimeout(() => {}, 10); return <div />; }");
  assert.ok(lintSceneModule(timers, { mode: "timeline" }).some((problem) => problem.includes("timers")));
});

test("@wisnip/interaction is timeline-only", () => {
  const source = jsx(`
import { useInteraction } from "@wisnip/interaction";
export default function S() {
  const ix = useInteraction();
  ix.set({ key: 1 });
  return <div />;
}
`);
  assert.ok(lintSceneModule(source, { mode: "timeline" }).some((problem) => problem.includes("only in Interactive Timelines")));
  assert.deepEqual(lintSceneModule(source, { mode: "hybrid" }), []);
});

test("GLSL rules reject hex literals and built-in redeclarations", () => {
  const hex = jsx(`
import * as THREE from "three";
export default function S() {
  const shader = \`void main() { gl_FragColor = vec4(0x00ff00, 1.0); }\`;
  const material = new THREE.ShaderMaterial({ fragmentShader: shader });
  return <div />;
}
`);
  assert.ok(lintSceneModule(hex).some((problem) => problem.includes("hex literals")));

  const redeclare = jsx(`
import * as THREE from "three";
export default function S() {
  const shader = \`uniform mat4 projectionMatrix; void main() { gl_Position = projectionMatrix * vec4(position, 1.0); }\`;
  const material = new THREE.ShaderMaterial({ vertexShader: shader });
  return <div />;
}
`);
  assert.ok(lintSceneModule(redeclare).some((problem) => problem.includes("built-ins")));
});

test("oversized modules are rejected", () => {
  const source = "export default function S() { return <div />; }\n// " + "x".repeat(MAX_SCENE_CODE);
  const problems = checkSceneCodeModule(jsx(source), []);
  assert.ok(problems.some((problem) => problem.includes("400 KB")));
});

test("lintProductionCode lints scenes and nested layers with attribution", () => {
  const production = {
    settings: { mode: "timeline" },
    resources: [{ id: "hero" }],
    scenes: [{
      name: "Opening",
      code: jsx(`
import * as THREE from "three";
export default function S() {
  const material = new THREE.PointsBasicMaterial();
  return <div />;
}
`),
      visuals: [{
        name: "Model",
        id: "layer-1",
        code: jsx('import x from "not-allowed";\nexport default function L() { return <div />; }'),
        children: [{ name: "Child", id: "layer-2", children: [] }],
      }],
    }],
  };
  const problems = lintProductionCode(production);
  assert.ok(problems.some((problem) => problem.includes('Scene 1 "Opening"') && problem.includes("THREE.PointsBasicMaterial")));
  assert.ok(problems.some((problem) => problem.includes('layer "Model" (layer-1)') && problem.includes("not-allowed")));
});

test("lintProductionCode passes a clean production and tolerates missing fields", () => {
  assert.deepEqual(lintProductionCode({ settings: { mode: "timeline" }, resources: [], scenes: [] }), []);
  assert.deepEqual(lintProductionCode({}), []);
});

test("uniqueAlias produces readable, import-safe, unique aliases", () => {
  assert.equal(uniqueAlias("Anime Hero"), "anime-hero");
  assert.equal(uniqueAlias("Hero!!"), "hero");
  assert.equal(uniqueAlias("  "), "resource");
  assert.equal(uniqueAlias("Hero", ["hero"]), "hero-2");
  assert.equal(uniqueAlias("Hero", ["hero", "hero-2"]), "hero-3");
  assert.equal(uniqueAlias("A".repeat(100)).length, 40);
});