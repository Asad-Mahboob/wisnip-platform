import { describe, expect, it } from "vitest";
import { extractShaderPrograms } from "../app/runtime/visual/shader-warmup";

const vertex = "attribute vec2 pos;void main(){gl_Position=vec4(pos,0.,1.);}";
const fragment = "precision highp float;uniform float t;void main(){gl_FragColor=vec4(t);}";

describe("extractShaderPrograms", () => {
  it("pairs literal vertex and fragment shaders of raw WebGL modules", () => {
    const source = `const gl = canvas.getContext("webgl"); const vs = ${JSON.stringify(vertex)}; const fs = \`${fragment}\`;`;
    expect(extractShaderPrograms(source)).toEqual([{ version: 1, vertex, fragment }]);
  });
  it("ignores modules that do not create a WebGL context themselves", () => {
    expect(extractShaderPrograms(`const fs = ${JSON.stringify(fragment)}; new THREE.WebGLRenderer();`)).toEqual([]);
  });
  it("skips interpolated template literals", () => {
    expect(extractShaderPrograms('canvas.getContext("webgl"); const v = `void main(){gl_Position=vec4(${x});}`;')).toEqual([]);
  });
});
