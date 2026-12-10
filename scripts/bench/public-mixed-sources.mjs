// A six-scene production mixing rendering technologies, used to verify public
// scene handovers: SVG, three.js (asynchronous first draw), raw WebGL (with
// engine-managed resolution), a self-driven requestAnimationFrame canvas, a
// composite scene whose layers appear and disappear mid-scene, and three.js
// again. Backgrounds are mid-tone so an exposed black or white host surface is
// distinguishable from authored content.
const svg = `export default ({frame}) => <svg viewBox="0 0 640 360" width="100%" height="100%">
  <rect width="640" height="360" fill="#3a5f8a"/>
  {Array.from({length: 24}, (_, i) => <circle key={i} cx={(i * 47 + frame * 3) % 680 - 20} cy={40 + (i * 61) % 280} r={8 + i % 5 * 3} fill="#f2c14e" opacity="0.8"/>)}
  <text x="24" y="40" fill="white" fontSize="22">SVG scene</text></svg>`;

const three = (color, material) => `import React, {useRef, useLayoutEffect} from "react"; import * as THREE from "three";
export default function Scene({frame, width, height}) {
  const host = useRef(null), state = useRef(null);
  useLayoutEffect(() => { const renderer = new THREE.WebGLRenderer({antialias: true}); renderer.setSize(width, height, false);
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block"; host.current.appendChild(renderer.domElement);
    const scene = new THREE.Scene(); scene.background = new THREE.Color("${color}");
    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 50); camera.position.z = 5;
    const group = new THREE.Group();
    for (let i = 0; i < 12; i++) { const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.35, 3), new THREE.${material}({color: new THREE.Color().setHSL(i / 12, 0.6, 0.55), roughness: 0.3, metalness: 0.2}));
      mesh.position.set(Math.cos(i / 12 * 6.283) * 1.8, Math.sin(i / 12 * 6.283) * 1.1, 0); group.add(mesh); }
    scene.add(group, new THREE.AmbientLight(0xffffff, 0.5)); const light = new THREE.DirectionalLight(0xffffff, 2.2); light.position.set(2, 3, 4); scene.add(light);
    state.current = {renderer, scene, camera, group};
    return () => { group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); renderer.dispose(); renderer.domElement.remove(); state.current = null; }; }, [width, height]);
  useLayoutEffect(() => { const s = state.current; if (!s) return; s.group.rotation.z = frame * 0.01; s.group.children.forEach((m, i) => m.rotation.set(frame * 0.02 + i, frame * 0.03, 0));
    s.renderer.render(s.scene, s.camera); }, [frame]);
  return <div ref={host} style={{position: "absolute", inset: 0}}/>; }`;

const raw = `import React, {useRef, useLayoutEffect} from "react";
const fragment = "precision mediump float;uniform vec2 res;uniform float t;void main(){vec2 p=gl_FragCoord.xy/res;float v=sin(p.x*12.0+t)+sin(p.y*9.0-t*1.3)+sin((p.x+p.y)*7.0+t*0.7);gl_FragColor=vec4(0.35+0.2*sin(v),0.4+0.2*cos(v),0.55,1.0);}";
export default function Scene({frame, width, height, resolution}) {
  const ref = useRef(null), state = useRef(null); const w = resolution?.width ?? width, h = resolution?.height ?? height;
  useLayoutEffect(() => { const gl = ref.current.getContext("webgl", {alpha: false, antialias: false});
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, "attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}"));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fragment)); gl.linkProgram(p); gl.useProgram(p);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(p, "pos"); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    state.current = {gl, res: gl.getUniformLocation(p, "res"), t: gl.getUniformLocation(p, "t")};
    return () => { gl.deleteProgram(p); gl.deleteBuffer(b); state.current = null; }; }, []);
  useLayoutEffect(() => { const s = state.current; if (!s) return; s.gl.viewport(0, 0, w, h); s.gl.uniform2f(s.res, w, h);
    s.gl.uniform1f(s.t, frame / 30); s.gl.drawArrays(s.gl.TRIANGLES, 0, 3); }, [frame, w, h]);
  return <canvas ref={ref} width={w} height={h} style={{width: "100%", height: "100%", display: "block"}}/>; }`;

// Draws only from its own animation loop, as many hand-written canvas
// sketches do; its first draw happens a frame after mounting.
const selfDriven = `import React, {useRef, useEffect} from "react";
export default function Scene({width, height}) {
  const ref = useRef(null);
  useEffect(() => { const g = ref.current.getContext("2d"); let id = 0, t = 0;
    const draw = () => { t++; g.fillStyle = "#5b3f6e"; g.fillRect(0, 0, width, height);
      for (let k = 0; k < 30; k++) { g.fillStyle = "hsl(" + (k * 12 + t) % 360 + ",70%,65%)"; g.fillRect((k * 41 + t * 2) % width, 40 + (k * 29) % 260, 22, 22); }
      g.fillStyle = "white"; g.font = "22px sans-serif"; g.fillText("Self-driven canvas", 24, 40); id = requestAnimationFrame(draw); };
    id = requestAnimationFrame(draw); return () => cancelAnimationFrame(id); }, [width, height]);
  return <canvas ref={ref} width={width} height={height} style={{width: "100%", height: "100%", display: "block"}}/>; }`;

// Composite: SVG background throughout; a three.js layer appears at 2 s and a
// Canvas 2D layer disappears at 4 s.
const composite = `import React, {useRef, useLayoutEffect} from "react"; import * as THREE from "three";
function Orb({frame, width, height}) {
  const host = useRef(null), state = useRef(null);
  useLayoutEffect(() => { const renderer = new THREE.WebGLRenderer({alpha: true, antialias: true}); renderer.setSize(width, height, false);
    renderer.domElement.style.cssText = "position:absolute;inset:0;width:100%;height:100%"; host.current.appendChild(renderer.domElement);
    const scene = new THREE.Scene(); const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 50); camera.position.z = 4;
    const mesh = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.3, 32, 96), new THREE.MeshStandardMaterial({color: "#ff8a5b", roughness: 0.35}));
    scene.add(mesh, new THREE.AmbientLight(0xffffff, 0.5)); const light = new THREE.PointLight(0xffffff, 30); light.position.set(2, 2, 3); scene.add(light);
    state.current = {renderer, scene, camera, mesh};
    return () => { mesh.geometry.dispose(); mesh.material.dispose(); renderer.dispose(); renderer.domElement.remove(); }; }, [width, height]);
  useLayoutEffect(() => { const s = state.current; s.mesh.rotation.set(frame * 0.03, frame * 0.02, 0); s.renderer.render(s.scene, s.camera); }, [frame]);
  return <div ref={host} style={{position: "absolute", inset: 0}}/>; }
function Bars({frame, width, height}) {
  const ref = useRef(null);
  useLayoutEffect(() => { const g = ref.current.getContext("2d"); g.clearRect(0, 0, width, height);
    for (let k = 0; k < 16; k++) { g.fillStyle = "rgba(255,255,255,0.55)"; g.fillRect(20 + k * 38, height - 30 - (Math.sin(frame / 10 + k) + 1) * 50, 24, 200); } }, [frame, width, height]);
  return <canvas ref={ref} width={width} height={height} style={{position: "absolute", inset: 0, width: "100%", height: "100%"}}/>; }
export default function Scene({frame, width, height}) {
  return <div style={{position: "absolute", inset: 0}}>
    <svg viewBox="0 0 640 360" width="100%" height="100%" style={{position: "absolute", inset: 0}}><rect width="640" height="360" fill="#2f6b5e"/>
      <text x="24" y="40" fill="white" fontSize="22">Composite scene</text></svg>
    {frame >= 60 && <Orb frame={frame} width={width} height={height}/>}
    {frame < 120 && <Bars frame={frame} width={width} height={height}/>}
  </div>; }`;

export const mixedScenes = [
  ["SVG", svg],
  ["Three.js physical", three("#4a3b6b", "MeshPhysicalMaterial")],
  ["Raw WebGL", raw],
  ["Self-driven canvas", selfDriven],
  ["Composite layers", composite],
  ["Three.js standard", three("#6b4a3b", "MeshStandardMaterial")],
];
