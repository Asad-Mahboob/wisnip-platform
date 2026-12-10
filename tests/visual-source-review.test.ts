import { expect, it } from "vitest";
import { estimateShaderExpansion } from "../app/runtime/performance/visual-source-review";

it("counts calls of looping functions that Direct3D compilers inline and unroll", () => {
  const glsl = `precision highp float;
float n(vec3 p){return fract(sin(dot(p,vec3(1.,2.,3.)))*4.);}
float fb(vec3 p){float v=0.;for(int i=0;i<5;i++){v+=n(p);p*=2.;}return v;}
void main(){float a=fb(vec3(1.));for(int j=0;j<4;j++){a+=fb(vec3(float(j)))+fb(vec3(2.));}gl_FragColor=vec4(a);}`;
  expect(estimateShaderExpansion(glsl)).toEqual({ loops: 2, loopingCalls: 3 });
  expect(estimateShaderExpansion("void main(){gl_FragColor=vec4(1.);}")).toEqual({ loops: 0, loopingCalls: 0 });
});
