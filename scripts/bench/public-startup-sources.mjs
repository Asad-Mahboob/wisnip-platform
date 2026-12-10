// Small, efficiently authored productions for each rendering technology.
// Raw WebGL and Canvas 2D opt into engine-managed resolution.
export const sources = {
  svg: i => `export default ({frame}) => <svg width="640" height="360"><rect width="640" height="360" fill="#152745"/>
    <circle cx={20 + frame % 560} cy="160" r="18" fill="#6deacc"/><text x="24" y="40" fill="white">Flow ${i}</text></svg>`,
  canvas: i => `import React, {useRef, useLayoutEffect} from "react";
    export default function Scene({frame, width, height, resolution}) {
      const ref = useRef(null); const w = resolution?.width ?? width, h = resolution?.height ?? height;
      useLayoutEffect(() => { const g = ref.current.getContext("2d"); const s = w / width;
        g.setTransform(s, 0, 0, s, 0, 0); g.fillStyle = "#1b1530"; g.fillRect(0, 0, width, height);
        for (let k = 0; k < 40; k++) { g.fillStyle = "hsl(" + (k * 9 + frame) % 360 + ",70%,60%)";
          g.beginPath(); g.arc((k * 53 + frame * 2) % width, 60 + (k * 37) % 240, 10, 0, 6.283); g.fill(); }
        g.fillStyle = "white"; g.fillText("Flow ${i}", 24, 40); }, [frame, w, h]);
      return <canvas ref={ref} width={w} height={h} style={{width: "100%", height: "100%", display: "block"}}/>; }`,
  raw: i => `import React, {useRef, useLayoutEffect} from "react";
    const fragment = "precision mediump float;uniform vec2 res;uniform float t;void main(){vec2 p=gl_FragCoord.xy/res;gl_FragColor=vec4(0.5+0.5*sin(t+p.x*6.0),p.y,0.6,1.0);}";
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
        s.gl.uniform1f(s.t, frame / 30 + ${i}); s.gl.drawArrays(s.gl.TRIANGLES, 0, 3); }, [frame, w, h]);
      return <canvas ref={ref} width={w} height={h} style={{width: "100%", height: "100%", display: "block"}}/>; }`,
  three: i => `import React, {useRef, useLayoutEffect} from "react"; import * as THREE from "three";
    export default function Scene({frame, width, height}) {
      const host = useRef(null), state = useRef(null);
      useLayoutEffect(() => { const renderer = new THREE.WebGLRenderer({antialias: true}); renderer.setSize(width, height, false);
        renderer.domElement.style.cssText = "width:100%;height:100%;display:block"; host.current.appendChild(renderer.domElement);
        const scene = new THREE.Scene(); scene.background = new THREE.Color("#101826");
        const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 50); camera.position.z = 4;
        const mesh = new THREE.Mesh(new THREE.TorusKnotGeometry(0.8, 0.28, 128, 16), new THREE.MeshStandardMaterial({color: "#6deacc", roughness: 0.4}));
        scene.add(mesh, new THREE.AmbientLight(0xffffff, 0.4)); const light = new THREE.DirectionalLight(0xffffff, 2); light.position.set(2, 3, 4); scene.add(light);
        state.current = {renderer, scene, camera, mesh};
        return () => { mesh.geometry.dispose(); mesh.material.dispose(); renderer.dispose(); renderer.domElement.remove(); state.current = null; }; }, [width, height]);
      useLayoutEffect(() => { const s = state.current; if (!s) return; s.mesh.rotation.set(frame * 0.02, frame * 0.03 + ${i}, 0);
        s.renderer.render(s.scene, s.camera); }, [frame]);
      return <div ref={host} style={{position: "absolute", inset: 0}}/>; }`,
};
