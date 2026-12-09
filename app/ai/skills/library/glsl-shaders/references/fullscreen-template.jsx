// Verified full-screen GLSL scene: a time-driven atmospheric field. Float literals only.
import React, { useLayoutEffect, useRef } from "react";
import * as THREE from "three";

const vertexShader = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const fragmentShader = /* glsl */ `
uniform float uTime;
uniform vec2 uResolution;
uniform vec3 uDeep;
uniform vec3 uGlow;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) {
  float value = 0.0, amplitude = 0.5;
  for (int i = 0; i < 5; i++) { value += amplitude * noise(p); p *= 2.02; amplitude *= 0.5; }
  return value;
}
void main() {
  vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
  float field = fbm(p * 3.0 + vec2(uTime * 0.08, -uTime * 0.05));
  float ring = smoothstep(0.42, 0.0, abs(length(p) - 0.28 - 0.04 * sin(uTime * 0.9)));
  vec3 color = mix(uDeep, uGlow, field * 0.7 + ring * 0.6);
  color *= 1.0 - 0.45 * dot(p, p);
  gl_FragColor = vec4(color, 1.0);
}`;

export default function Field({ time, width, height }) {
  const host = useRef(null);
  const state = useRef(null);
  useLayoutEffect(() => {
    const renderer = new THREE.WebGLRenderer({ antialias: false });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(width, height, false);
    renderer.domElement.style.cssText = "width:100%;height:100%;display:block";
    host.current.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const material = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: {
      uTime: { value: 0 }, uResolution: { value: new THREE.Vector2(width, height) },
      uDeep: { value: new THREE.Color("#06121f") }, uGlow: { value: new THREE.Color("#4fd1c5") } } });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    scene.add(quad);
    state.current = { renderer, scene, camera, material };
    return () => { quad.geometry.dispose(); material.dispose(); renderer.dispose(); renderer.domElement.remove(); state.current = null; };
  }, [width, height]);
  useLayoutEffect(() => {
    const s = state.current;
    if (!s) return;
    s.material.uniforms.uTime.value = time;
    s.renderer.render(s.scene, s.camera);
  }, [time, width, height]);
  return <div ref={host} style={{ position: "absolute", inset: 0 }} />;
}
