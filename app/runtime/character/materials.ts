import * as THREE from "three";

// Art-directed anime shading. Every material is a small skinned ShaderMaterial driven by
// explicit uniforms (key-light direction, band count, softness, authored shadow colour,
// rim), so lighting is a design decision rather than a physically based result, and no
// full-screen post-processing is needed: outlines are inverted hulls drawn in one call.

export type ShadingSettings = {
  bands: number; softness: number; shadowStrength: number; rim: number; rimColor: string;
  lightDirection: [number, number, number]; hairShine: number;
};

/** Lighting shared by all materials of one character; a stage can art-direct it per shot. */
export type LightingUniforms = {
  uLightDir: { value: THREE.Vector3 };
  uKey: { value: THREE.Color };
  uAmbient: { value: THREE.Color };
  uRimColor: { value: THREE.Color };
  uRim: { value: number };
  uBands: { value: number };
  uSoftness: { value: number };
  uShadowStrength: { value: number };
};

export function createLighting(settings: ShadingSettings): LightingUniforms {
  return {
    uLightDir: { value: new THREE.Vector3(...settings.lightDirection).normalize() },
    uKey: { value: new THREE.Color(1, 1, 1) },
    uAmbient: { value: new THREE.Color(0, 0, 0) },
    uRimColor: { value: new THREE.Color(settings.rimColor) },
    uRim: { value: settings.rim },
    uBands: { value: settings.bands },
    uSoftness: { value: settings.softness },
    uShadowStrength: { value: settings.shadowStrength },
  };
}

export function updateLighting(lighting: LightingUniforms, settings: ShadingSettings) {
  lighting.uLightDir.value.set(...settings.lightDirection).normalize();
  lighting.uRimColor.value.set(settings.rimColor);
  lighting.uRim.value = settings.rim;
  lighting.uBands.value = settings.bands;
  lighting.uSoftness.value = settings.softness;
  lighting.uShadowStrength.value = settings.shadowStrength;
}

const VERTEX = /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
varying vec3 vNormalW;
varying vec3 vViewDir;
varying vec2 vUv;
varying vec3 vBind;
void main() {
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vNormalW = normalize(mat3(modelMatrix) * objectNormal);
  vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
  vViewDir = normalize(cameraPosition - worldPosition.xyz);
  vUv = uv;
  vBind = position;
}`;

const TOON = /* glsl */ `
uniform vec3 uLightDir;
uniform vec3 uKey;
uniform vec3 uAmbient;
uniform vec3 uRimColor;
uniform float uRim;
uniform float uBands;
uniform float uSoftness;
uniform float uShadowStrength;
varying vec3 vNormalW;
varying vec3 vViewDir;
varying vec2 vUv;
varying vec3 vBind;

// Lit fraction in [0, 1], quantised into authored bands with soft edges.
float toonShade(vec3 n) {
  float x = dot(n, normalize(uLightDir)) * 0.5 + 0.5;
  float s = 0.0;
  float steps = max(1.0, uBands - 1.0);
  for (int i = 1; i < 4; i++) {
    if (float(i) > steps) break;
    float threshold = 0.38 + 0.26 * (float(i) - 1.0) / max(1.0, steps - 1.0) * step(1.5, steps);
    s += smoothstep(threshold - uSoftness - 0.004, threshold + uSoftness + 0.004, x) / steps;
  }
  return s;
}

vec3 toonColor(vec3 base, vec3 shadow, vec3 n) {
  float s = toonShade(n);
  vec3 dark = mix(base, shadow, uShadowStrength);
  vec3 color = mix(dark, base, s) * uKey + uAmbient * base;
  float facing = max(dot(n, normalize(vViewDir)), 0.0);
  float rim = smoothstep(0.62, 0.78, pow(1.0 - facing, 2.0)) * uRim * (0.35 + 0.65 * s);
  return color + uRimColor * rim * 0.5;
}
`;

const OUTPUT = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

function shader(fragment: string, uniforms: Record<string, THREE.IUniform>, lighting: LightingUniforms, side: THREE.Side = THREE.FrontSide) {
  return new THREE.ShaderMaterial({
    uniforms: { ...lighting, ...uniforms },
    vertexShader: VERTEX,
    fragmentShader: TOON + fragment,
    side,
  });
}

export function toonMaterial(color: string, shadow: string, lighting: LightingUniforms, side: THREE.Side = THREE.FrontSide) {
  return shader(/* glsl */ `
uniform vec3 uColor;
uniform vec3 uShadow;
void main() {
  vec3 n = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  gl_FragColor = vec4(toonColor(uColor, uShadow, n), 1.0);
  ${OUTPUT}
}`, { uColor: { value: new THREE.Color(color) }, uShadow: { value: new THREE.Color(shadow) } }, lighting, side);
}

/** Hair: toon bands plus an "angel ring" highlight that follows each clump (uv.y runs root→tip). */
export function hairMaterial(color: string, shadow: string, highlight: string, shine: number, lighting: LightingUniforms) {
  return shader(/* glsl */ `
uniform vec3 uColor;
uniform vec3 uShadow;
uniform vec3 uHighlight;
uniform float uShine;
void main() {
  vec3 n = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 color = toonColor(uColor, uShadow, n);
  float lit = toonShade(n);
  float centre = 0.2 + 0.035 * sin(vUv.x * 37.0) + 0.02 * sin(vUv.x * 91.0);
  float band = 1.0 - smoothstep(0.018, 0.034, abs(vUv.y - centre));
  float facing = smoothstep(0.15, 0.55, dot(n, normalize(vViewDir)));
  color = mix(color, uHighlight, band * facing * lit * uShine);
  // Tips darken slightly toward the shadow colour for depth.
  color = mix(color, uShadow * uKey, smoothstep(0.75, 1.0, vUv.y) * 0.25);
  gl_FragColor = vec4(color, 1.0);
  ${OUTPUT}
}`, { uColor: { value: new THREE.Color(color) }, uShadow: { value: new THREE.Color(shadow) },
    uHighlight: { value: new THREE.Color(highlight) }, uShine: { value: shine } }, lighting, THREE.DoubleSide);
}

export type FaceUniforms = {
  uHead: { value: THREE.Vector4 };
  uEyes: { value: THREE.Vector4 };    // blinkLeft, blinkRight, wide, squint
  uEyes2: { value: THREE.Vector4 };   // happy, gazeX, gazeY, highlight
  uBrows: { value: THREE.Vector4 };   // up, down, innerUp, angry
  uMouth: { value: THREE.Vector4 };   // open, wide, round, pout
  uMouth2: { value: THREE.Vector4 };  // smile, frown, blush, mouthSize
  uShape: { value: THREE.Vector4 };   // eyeSize, spacing, height, tilt
  uShape2: { value: THREE.Vector4 };  // pupil, browThickness, unused, unused
  uIris: { value: THREE.Color }; uIrisDark: { value: THREE.Color }; uLash: { value: THREE.Color };
  uBrow: { value: THREE.Color }; uBlush: { value: THREE.Color };
  uColor: { value: THREE.Color }; uShadow: { value: THREE.Color }; uHairShadow: { value: THREE.Color };
};

/**
 * The procedural anime face: eyes, lashes, irises, highlights, brows, mouth, blush and the
 * fringe's shadow are drawn analytically (signed distances in face space) on the head's skin,
 * so expressions, blinks, gaze and visemes are continuous uniforms rather than texture swaps
 * or morph targets, and stay sharp at any shot size.
 */
export function faceMaterial(lighting: LightingUniforms, uniforms: FaceUniforms) {
  return shader(/* glsl */ `
uniform vec4 uHead;
uniform vec4 uEyes;
uniform vec4 uEyes2;
uniform vec4 uBrows;
uniform vec4 uMouth;
uniform vec4 uMouth2;
uniform vec4 uShape;
uniform vec4 uShape2;
uniform vec3 uIris;
uniform vec3 uIrisDark;
uniform vec3 uLash;
uniform vec3 uBrow;
uniform vec3 uBlush;
uniform vec3 uColor;
uniform vec3 uShadow;
uniform vec3 uHairShadow;

float fill(float d) { float w = fwidth(d) * 0.75 + 1e-5; return 1.0 - smoothstep(-w, w, d); }
float ellipse(vec2 p, vec2 r) { return (length(p / r) - 1.0) * min(r.x, r.y); }

// Paints one eye. x runs outward from the face centre for both eyes.
vec3 eye(vec3 color, vec2 q, float blink, float side) {
  float size = uShape.x;
  float wide = uEyes.z, squint = uEyes.w, happy = uEyes2.x;
  q /= size;
  q.y -= q.x * uShape.w * 0.25;
  float w = 0.165, h = 0.2 * (1.0 + 0.12 * wide);
  float xn = clamp(q.x / w, -1.2, 1.2);
  float ax = min(abs(xn), 1.0);
  // Almond outline: a flat upper lid that drops to both corners, a rounder lower edge.
  float top = h * (0.84 * pow(max(0.0, 1.0 - pow(ax, 2.6)), 0.42) - 0.06) + 0.02 * xn;
  float bottom = -h * 0.88 * pow(max(0.0, 1.0 - pow(ax, 2.2)), 0.55) + squint * 0.05 * (1.0 - xn * xn) - 0.03 * h;
  float open = clamp((1.0 - blink) * (1.0 - happy) * (1.0 - 0.3 * squint), 0.0, 1.0);
  float lid = mix(bottom + 0.01, top, open);
  float inside = fill(max(abs(q.x) - w, max(q.y - lid, bottom - q.y))) * (1.0 - smoothstep(0.4, 0.8, happy));
  if (inside > 0.0) {
    vec3 sclera = mix(vec3(0.99, 0.99, 1.0), vec3(0.78, 0.8, 0.9), smoothstep(lid - 0.07, lid, q.y));
    vec2 c = vec2(-0.01 + uEyes2.y * 0.06 * side, -0.01 + uEyes2.z * 0.05);
    vec2 r = vec2(0.112, 0.152) * (1.0 - 0.15 * squint);
    float irisD = ellipse(q - c, r);
    float t = clamp((q.y - c.y) / r.y, -1.0, 1.0);
    vec3 iris = mix(uIris * 1.15, uIrisDark, smoothstep(-0.7, 0.75, t));
    float ring = smoothstep(0.55, 1.0, length((q - c) / r));
    iris = mix(iris, uIrisDark * 0.6, ring * 0.7);
    iris = mix(iris, uIris * 1.6, smoothstep(0.2, 0.9, -t) * (1.0 - ring) * 0.45);
    float pupil = fill(ellipse(q - c - vec2(0.0, 0.01), vec2(0.045, 0.07) * uShape2.x * 1.6));
    iris = mix(iris, uIrisDark * 0.25, pupil);
    vec3 inner = mix(sclera, iris, fill(irisD));
    inner = mix(inner, inner * 0.72, smoothstep(lid - 0.05, lid, q.y) * 0.8);
    float hl = uEyes2.w * open;
    inner = mix(inner, vec3(1.0), fill(ellipse(q - c - vec2(-0.045 * side, 0.06), vec2(0.036, 0.042))) * hl);
    inner = mix(inner, vec3(1.0), fill(ellipse(q - c - vec2(0.04 * side, -0.07), vec2(0.018, 0.016))) * hl * 0.9);
    color = mix(color, inner, inside);
  }
  // Upper lash line follows the lid and flicks out at the outer corner.
  float thick = 0.028 + 0.022 * smoothstep(0.1, 1.0, xn);
  float wing = smoothstep(0.75, 1.15, q.x / w);
  float lashY = lid + 0.006 - wing * 0.02;
  float lash = fill(max(abs(q.y - lashY - thick * 0.5) - thick * 0.5, abs(q.x) - w * (1.08 + 0.1 * wing)));
  float happyMix = smoothstep(0.4, 0.8, happy);
  color = mix(color, uLash, lash * smoothstep(-1.02, -0.78, xn) * (1.0 - happyMix));
  // Lower lash: a short line at the outer lower edge.
  float lower = fill(max(abs(q.y - bottom + 0.004) - 0.006 * open, max(0.3 * w - q.x, q.x - w * 0.8)));
  color = mix(color, uLash * 1.4, lower * open);
  // Happy eyes: an arch (^) replaces the open eye.
  float arch = fill(abs(q.y - (0.03 + h * 0.55 * (1.0 - xn * xn * 0.9) - h * 0.45)) - 0.016) * step(abs(q.x), w);
  color = mix(color, uLash, arch * happyMix);
  return color;
}

vec3 brow(vec3 color, vec2 q) {
  float w = 0.15 * uShape.x;
  float xn = clamp(q.x / w, -1.0, 1.0);
  float inner = 1.0 - (xn + 1.0) * 0.5;
  float y = 0.015 * (1.0 - xn * xn) + uBrows.z * 0.07 * inner - uBrows.w * 0.08 * inner + 0.01 * xn;
  float thick = 0.016 * uShape2.y * (1.0 - 0.45 * (xn + 1.0) * 0.5);
  float d = max(abs(q.y - y) - thick, abs(q.x) - w);
  return mix(color, uBrow, fill(d));
}

vec3 mouth(vec3 color, vec2 p) {
  float open = uMouth.x, wide = uMouth.y, round = uMouth.z, pout = uMouth.w;
  float smile = uMouth2.x, frown = uMouth2.y;
  float size = uMouth2.w;
  float mw = 0.07 * size * (1.0 + 0.45 * wide - 0.4 * round + 0.25 * smile - 0.35 * pout);
  float curve = (smile - frown * 0.9) * 0.55;
  vec2 q = p - vec2(0.0, -0.5);
  float yc = curve * (q.x * q.x) / (mw * mw) * 0.035 - curve * 0.018;
  float lineD = max(abs(q.y - yc) - 0.0075, abs(q.x) - mw);
  float ry = max(0.004, open * 0.062 * (1.0 + 0.25 * round));
  float rx = mw * (1.0 - 0.35 * round) * (0.8 + 0.2 * (1.0 - open));
  vec2 m = q - vec2(0.0, yc - ry * 0.8);
  float shape = ellipse(m, vec2(rx, ry));
  float inside = fill(shape) * smoothstep(0.02, 0.12, open);
  vec3 cavity = vec3(0.36, 0.1, 0.14);
  cavity = mix(cavity, vec3(0.86, 0.45, 0.5), smoothstep(-0.2, -0.75, m.y / ry) * 0.85);
  cavity = mix(cavity, vec3(0.98), fill(max(abs(m.y - ry * 0.78) - ry * 0.2, abs(m.x) - rx * 0.75)) * smoothstep(0.3, 0.5, open));
  color = mix(color, uLash * 1.3, fill(lineD) * (1.0 - smoothstep(0.05, 0.15, open)));
  color = mix(color, uLash * 1.2, fill(abs(shape) - 0.006) * smoothstep(0.02, 0.12, open));
  return mix(color, cavity, inside);
}

void main() {
  vec3 n = normalize(vNormalW) * (gl_FrontFacing ? 1.0 : -1.0);
  vec3 color = toonColor(uColor, uShadow, n);
  vec3 p = (vBind - uHead.xyz) / uHead.w;
  float front = smoothstep(0.25, 0.5, p.z);
  if (front > 0.0) {
    vec3 painted = color;
    // Fringe shadow across the forehead (anime hair shadow), jagged like the bangs above it.
    float fringe = 0.3 + 0.035 * sin(p.x * 21.0) + 0.02 * sin(p.x * 47.0);
    painted = mix(painted, mix(uShadow, uHairShadow, 0.25) * uKey, fill(fringe - p.y) * 0.85);
    // Blush.
    float blush = uMouth2.z;
    vec2 b = vec2(abs(p.x) - 0.44, p.y + 0.33);
    painted = mix(painted, uBlush, (1.0 - smoothstep(0.0, 1.0, length(b / vec2(0.12, 0.05)))) * blush * 0.55);
    float hatch = fill(abs(fract((b.x * 0.9 + b.y) * 22.0) - 0.5) * 0.04 - 0.006) * fill(ellipse(b, vec2(0.085, 0.035)));
    painted = mix(painted, uBlush * 0.8, hatch * smoothstep(0.55, 0.9, blush));
    // Nose: a small shadow stroke.
    painted = mix(painted, uShadow * 0.92, fill(max(abs(p.x - 0.012 + (p.y + 0.28) * 0.2) - 0.006, abs(p.y + 0.28) - 0.018)));
    float ey = -0.08 + uShape.z * 0.1;
    float ex = 0.355 * uShape.y;
    float side = p.x < 0.0 ? -1.0 : 1.0;
    float blink = p.x < 0.0 ? uEyes.y : uEyes.x;
    painted = eye(painted, vec2(abs(p.x) - ex, p.y - ey), blink, side);
    painted = brow(painted, vec2(abs(p.x) - ex - 0.01, p.y - ey - 0.27 - uBrows.x * 0.05 + uBrows.y * 0.035));
    painted = mouth(painted, p.xy);
    color = mix(color, painted, front);
  }
  gl_FragColor = vec4(color, 1.0);
  ${OUTPUT}
}`, uniforms as unknown as Record<string, THREE.IUniform>, lighting);
}

/**
 * One inverted-hull outline for the whole character (a single draw call): back faces pushed out
 * along the skinned normal. Colour and width come from per-region uniforms, so the outline
 * geometry itself is shared by every instance.
 */
export function outlineMaterial(width: number, tints: THREE.Color[], widths: number[]) {
  return new THREE.ShaderMaterial({
    uniforms: { uWidth: { value: width }, uTints: { value: tints }, uWidths: { value: widths } },
    vertexShader: /* glsl */ `
#include <common>
#include <skinning_pars_vertex>
attribute float region;
uniform float uWidth;
uniform vec3 uTints[9];
uniform float uWidths[9];
varying vec3 vTint;
void main() {
  #include <beginnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <begin_vertex>
  #include <skinning_vertex>
  int r = int(region + 0.5);
  vec4 mv = modelViewMatrix * vec4(transformed, 1.0);
  vec3 n = normalize(normalMatrix * objectNormal);
  float distance = -mv.z;
  mv.xyz += n * uWidth * uWidths[r] * clamp(distance * 0.45, 0.45, 3.0);
  gl_Position = projectionMatrix * mv;
  vTint = uTints[r];
}`,
    fragmentShader: /* glsl */ `
varying vec3 vTint;
void main() {
  gl_FragColor = vec4(vTint, 1.0);
  ${OUTPUT}
}`,
    side: THREE.BackSide,
  });
}
