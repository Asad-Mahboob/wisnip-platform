import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createAudio, createProduction, createScene } from "../app/production";
import { createComponent, type ResourceComponent } from "../app/resources/authoring";
import { createResource, parseResource, type Resource } from "../app/resources";
import { createSkinnedModelFixture } from "../app/runtime/visual/model-fixture";

const directory = "build/stage8-demo";
const flags = process.argv.slice(2);
await mkdir(directory, { recursive: true });

function node(id: string, name: string, kind: ResourceComponent["kind"], parentId: string | null,
  position: [number, number, number]) {
  return { ...createComponent(kind, parentId), id, name, position };
}
function mesh(id: string, name: string, parentId: string | null, position: [number, number, number],
  geometry: Extract<ResourceComponent, { kind: "mesh" }>["geometry"], color: string): ResourceComponent {
  const defaults = createComponent("mesh", parentId) as Extract<ResourceComponent, { kind: "mesh" }>;
  return { ...defaults, id, name, position, geometry, material: { ...defaults.material, color } };
}
const box = (width: number, height: number, depth: number) => ({ kind: "box" as const, width, height, depth });
const sphere = (radius: number) => ({ kind: "sphere" as const, radius });

const character = createResource("Orbit field guide", "character", { type: "data", data: {} });
character.authoring = { version: 1, components: [
  node("root", "Body", "group", null, [0, 0, 0]),
  mesh("torso", "Torso", "root", [0, 1.15, 0], box(0.65, 0.75, 0.36), "#456cc0"),
  node("neck", "Neck joint", "bone", "root", [0, 1.64, 0]),
  mesh("head", "Head", "neck", [0, 0.2, 0], sphere(0.26), "#e6bd93"),
  mesh("eye-left", "Left eye", "head", [-0.09, 0.035, 0.24], sphere(0.035), "#18263e"),
  mesh("eye-right", "Right eye", "head", [0.09, 0.035, 0.24], sphere(0.035), "#18263e"),
  node("arm-left", "Left shoulder", "bone", "root", [-0.43, 1.38, 0]),
  mesh("left-sleeve", "Left sleeve", "arm-left", [0, -0.24, 0], box(0.18, 0.48, 0.18), "#456cc0"),
  node("arm-right", "Right shoulder", "bone", "root", [0.43, 1.38, 0]),
  mesh("right-sleeve", "Right sleeve", "arm-right", [0, -0.24, 0], box(0.18, 0.48, 0.18), "#456cc0"),
  node("leg-left", "Left hip", "bone", "root", [-0.17, 0.82, 0]),
  mesh("leg-left-mesh", "Left boot", "leg-left", [0, -0.39, 0], box(0.22, 0.78, 0.23), "#253b69"),
  node("leg-right", "Right hip", "bone", "root", [0.17, 0.82, 0]),
  mesh("leg-right-mesh", "Right boot", "leg-right", [0, -0.39, 0], box(0.22, 0.78, 0.23), "#253b69"),
] };
const environment = createResource("Orbit observatory", "environment", { type: "data", data: {} });
environment.authoring = { version: 1, components: [
  node("terrain", "Terrain", "group", null, [0, 0, 0]),
  mesh("ground", "Ground", "terrain", [0, -0.15, 0], box(24, 0.3, 18), "#46664e"),
  node("trees", "Vegetation", "group", null, [0, 0, -2.5]),
  ...Array.from({ length: 7 }, (_, index) => {
    const x = (index - 3) * 2.2;
    const y = 1.1 + 0.2 * Math.sin(index);
    return mesh("tree-" + index, "Canopy " + (index + 1), "trees",
      [x, y, Math.cos(index * 1.6)], { kind: "cylinder", radius: 0.54, height: 1.8 }, "#255b49");
  }),
  node("apparatus", "Orbit apparatus", "group", null, [2.2, 1.3, 0]),
  mesh("planet", "Planet", "apparatus", [0, 0, 0], sphere(0.45), "#458cc8"),
  mesh("moon", "Moon", "apparatus", [1.1, 0, 0], sphere(0.14), "#d5d4c7"),
] };

async function readSaved(path: string): Promise<Resource> {
  const parsed = parseResource(await readFile(path, "utf8"));
  if (!parsed.success) throw new Error(`Invalid saved resource: ${path}`);
  return parsed.resource;
}

if (flags.length === 0) {
  await writeFile(join(directory, "character.json"), JSON.stringify(character, null, 2));
  await writeFile(join(directory, "environment.json"), JSON.stringify(environment, null, 2));
  await writeFile(join(directory, "articulated.glb"), new Uint8Array(createSkinnedModelFixture()));
  console.log("Generated character.json, environment.json, and articulated.glb in " + directory);
} else {
  if (flags.length !== 2) throw new Error("Pass the saved character and environment resource JSON files.");
  const savedCharacter = await readSaved(flags[0]);
  const savedEnvironment = await readSaved(flags[1]);
  if (savedCharacter.kind !== "character" || savedEnvironment.kind !== "environment" ||
      !savedCharacter.authoring || !savedEnvironment.authoring)
    throw new Error("Save the structured demo character and environment first.");
  const production = createProduction("Gravity at the observatory", { width: 1280, height: 720, fps: 30, mode: "timeline" });
  production.resources = [
    { id: "guide", resourceId: savedCharacter.id, revisionId: savedCharacter.revisionId, parameters: {} },
    { id: "observatory", resourceId: savedEnvironment.id, revisionId: savedEnvironment.revisionId, parameters: {} },
  ];
  const sceneSource = `
import React,{useRef,useLayoutEffect} from "react";
import * as THREE from "three";
import {createResourceInstance as guide} from "@wisnip/resource/guide";
import {createResourceInstance as observatory} from "@wisnip/resource/observatory";
export default function Scene({time,width,height,properties,quality}){
 const host=useRef(null),world=useRef(null);
 useLayoutEffect(()=>{
  const scene=new THREE.Scene();
  scene.background=new THREE.Color("#b0cbdf");
  const camera=new THREE.PerspectiveCamera(40,width/height,.1,70);
  const renderer=new THREE.WebGLRenderer({antialias:true});
  renderer.shadowMap.enabled=true;
  renderer.setPixelRatio(quality?.renderScale??1);
  renderer.setSize(width,height);
  host.current.appendChild(renderer.domElement);
  const first=guide(),second=guide(),setting=observatory();
  scene.add(first.root,second.root,setting.root);
  scene.add(new THREE.HemisphereLight("#e5f4ff","#607962",2.4));
  const sun=new THREE.DirectionalLight("#fff4df",3);
  sun.position.set(4,9,5);sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);
  scene.add(sun);
  world.current={scene,camera,renderer,first,second,setting,sun};
  return()=>{first.dispose();second.dispose();setting.dispose();sun.shadow.dispose();
   renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();world.current=null;};
 },[width,height,quality?.renderScale]);
 useLayoutEffect(()=>{
  const w=world.current;if(!w)return;
  const t=time;const phase=properties.phase;
  const x=-2.6+Math.min(t,4)*.65;
  w.first.root.position.set(x,0,1);
  const stride=Math.sin(t*7)*.38*(t<4?1:0);
  w.first.nodes.get("leg-left").rotation.x=stride;
  w.first.nodes.get("leg-right").rotation.x=-stride;
  w.first.nodes.get("arm-right").rotation.z=-.2-Math.sin(t*2)*.22;
  w.first.nodes.get("neck").rotation.y=Math.sin(t)*.18;
  w.second.root.position.set(-1.7,0,-.75);
  w.second.nodes.get("arm-left").rotation.z=.8+Math.sin(t*2.5)*.35;
  w.setting.nodes.get("apparatus").rotation.y=t*(phase===1?.55:1.3);
  for(let i=0;i<7;i++)w.setting.nodes.get("tree-"+i).rotation.z=Math.sin(t*1.8+i)*.06;
  w.camera.position.set(1.4+Math.sin(t*.3),3.4,7.8-.18*t);
  w.camera.lookAt(x*.22+.45,1.12,0);
  w.renderer.render(w.scene,w.camera);
 },[time,width,height,properties.phase,quality?.renderScale]);
 return <div ref={host}/>;
}`;
  const lessons = [
    { name: "A falling moon", narration: "Gravity pulls the moon toward the planet. Its sideways motion keeps it in orbit.",
      hindi: "Gravity moon ko planet ki taraf kheenchti hai. Sideways motion use orbit mein rakhta hai." },
    { name: "Changing the orbit", narration: "When the motion changes, the orbit changes too. Gravity is still acting throughout the motion.",
      hindi: "Motion badalta hai, toh orbit bhi badalta hai. Gravity poore motion ke dauran kaam karti hai." },
  ];
  production.scenes = lessons.map(({ name, narration, hindi }, index) => {
    const scene = createScene(name, 270);
    scene.code = { language: "jsx", source: sceneSource };
    scene.properties = { phase: index + 1 };
    scene.audio = [
      createAudio({ type: "narration", text: narration, voice: "af_heart", language: "en" }, "Guide narration", "narration", 235),
      createAudio({ type: "code", code: { language: "javascript", source: JSON.stringify({
        volume: 0.26, notes: [0, 2, 4].map((startTime) => ({ startTime, duration: 0.55, frequency: 300 + 60 * startTime, waveform: "sine" })),
      }) } }, "Observatory tones", "score", 220),
    ];
    scene.subtitles = [
      { id: "en-" + index, language: "en", label: "English", style: { color: "#ffffff", background: "#142338" },
        cues: [{ id: "cue-en-" + index, text: narration, startFrame: 0, durationInFrames: 220 }] },
      { id: "hi-" + index, language: "hiLatn", label: "Hinglish", style: { color: "#ffffff", background: "#142338" },
        cues: [{ id: "cue-hi-" + index, text: hindi, startFrame: 0, durationInFrames: 220 }] },
    ];
    return scene;
  });
  await writeFile(join(directory, "production.json"), JSON.stringify(production, null, 2));
  console.log("Generated production.json with the exact saved resource revisions in " + directory);
}
