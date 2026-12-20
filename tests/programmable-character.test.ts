import { readFileSync } from "node:fs";
import * as T from "three";
import { expect, it, vi } from "vitest";
import { validateCharacterDocument, semanticResourceIssues, createCharacterDocument } from "../app/character/document";
import { createCharacter, geometryCacheDiagnostics, type GeometryFactory } from "../app/runtime/character/extension";
import { PreparedResources, type Resource } from "../app/resources";
import { compileVisualResources } from "../app/runtime/visual/resource-compiler";

const read = (name: string) => JSON.parse(readFileSync(new URL("../content/characters/" + name + ".resource.json", import.meta.url), "utf8"));
const custom = read("haru-custom");
const doc = custom.source.data;

it("keeps existing characters procedural and rejects unpinned or malformed geometry", () => {
  for (const name of ["haru", "mirei-hoshikawa"]) {
    const resource = read(name);
    expect(semanticResourceIssues(resource)).toEqual([]);
    const actor = createCharacter(resource.source.data);
    expect(actor.diagnostics().triangles).toBeGreaterThan(1000);
    actor.dispose();
  }
  expect(semanticResourceIssues(custom)).toEqual([]);
  expect(semanticResourceIssues({...custom, dependencies:[]})).toHaveLength(1);
  expect(validateCharacterDocument({...doc,geometry:{dependency:"sculpt",source:"throw 0"}}).success).toBe(false);
  expect(validateCharacterDocument({...doc,bindings:{switch:"geometry.dependency"}}).success).toBe(false);
  expect(validateCharacterDocument({...doc,geometry:{dependency:"../other"}}).success).toBe(false);
  expect(()=>createCharacter(doc)).toThrow(/Missing geometry/);
  const resolved = {resource:custom as Resource,dependencies:{sculpt:{resource:read("haru"),dependencies:{}}}};
  expect(()=>compileVisualResources(new PreparedResources([{resolved,parameters:{},
    reference:{id:"test",resourceId:custom.id,revisionId:custom.revisionId,parameters:{}}}]))).toThrow(/executable geometry/);
});

it("uses native motion, parameter bindings, named morphs and independent per-instance ownership", () => {
  const cache = geometryCacheDiagnostics();
  const definition = {...doc,geometry:{dependency:"sculpt",chains:[
    {name:"strand",kind:"hair",parent:"head",points:[[0,1.6,0],[0,1.5,.03],[0,1.4,.05]]},
  ]}};
  expect(validateCharacterDocument(definition).success).toBe(true);
  const meshes:T.Mesh[]=[];
  const disposals = vi.fn();
  const geometry:GeometryFactory = ({index,position,add,document,parameters,quality,own})=>{
    expect(document.hair.color).toBe(parameters.hairColor);
    expect(quality).toBe("low");
    expect(index("strand:0")).toBeGreaterThan(index("head"));
    expect(position("head").y).toBeGreaterThan(1);
    const map=own(new T.Texture());
    const material=new T.ShaderMaterial({uniforms:{map:{value:map}}});
    const g=new T.BoxGeometry();
    const target=g.attributes.position.clone();
    target.name="smile";
    g.morphAttributes.position=[target];
    for(const item of [map,material,g]) item.addEventListener("dispose",disposals);
    const mesh=new T.Mesh(g,material);
    meshes.push(mesh);
    add(mesh,"strand:0");
    return {update:({time})=>{mesh.position.x=time;}};
  };
  const make=()=>createCharacter(definition,{geometry,parameters:{hairColor:"#123456"},quality:"low"});
  const a=make(), b=make();
  expect(geometryCacheDiagnostics()).toEqual(cache);
  a.setPerformance({base:"walk"}).setExpression("friendly").update(.4);
  const matrix=meshes[0].matrixWorld.clone();
  a.update(2).update(.4);
  expect(meshes[0].matrixWorld.equals(matrix)).toBe(true);
  expect(meshes[0].morphTargetInfluences?.[0]).toBeCloseTo(.6);
  expect(meshes[1].morphTargetInfluences?.[0]).toBe(0);
  expect(a.diagnostics().springChains).toBe(1);
  a.dispose(); a.dispose();
  expect(disposals).toHaveBeenCalledTimes(3);
  b.dispose();
  expect(disposals).toHaveBeenCalledTimes(6);
});

it("fails closed on invalid weights and cleans up even when a factory fails",()=>{
  const dispose=vi.fn();
  const base={...createCharacterDocument(),geometry:{dependency:"test"}};
  for(const [bone,weight] of [[999,1],[0,NaN],[0,.2]]) {
    expect(()=>createCharacter(base,{geometry:({add,own})=>{
      own({dispose});
      const g=new T.BufferGeometry();
      g.setAttribute("position",new T.Float32BufferAttribute([0,0,0],3));
      g.setAttribute("skinIndex",new T.Uint16BufferAttribute([bone,0,0,0],4));
      g.setAttribute("skinWeight",new T.Float32BufferAttribute([weight,0,0,0],4));
      add(new T.SkinnedMesh(g,new T.MeshBasicMaterial()));
    }})).toThrow(/skin/i);
  }
  expect(dispose).toHaveBeenCalledTimes(3);
});

it("fits author-defined pivots without changing the hierarchy or letting previous poses bias gaze",()=>{
  const actor=createCharacter(doc,{geometry:({add})=>add(new T.Mesh(new T.BoxGeometry(),new T.MeshBasicMaterial()),"head")});
  expect(actor.getJointWorldPosition("leftHand").toArray()).toEqual(doc.geometry.joints.leftHand);
  expect(actor.headRadius).toBeCloseTo(doc.geometry.head.radius);
  expect(actor.capabilities().unsupported.map(u=>u.capability)).toContain("face:blush");
  actor.setPerformance({base:"look-around"}).setGaze([.5,1.5,2]).update(.8);
  const head=actor.getBone("head").matrixWorld.clone();
  actor.update(2).update(.8);
  expect(actor.getBone("head").matrixWorld.equals(head)).toBe(true);
  actor.dispose();
});

it("validates the pinned code resource before saving without executing it",async()=>{
  const {saveResource}=await import("../app/resources/service.server");
  const pin=custom.dependencies[0];
  const module={...custom,id:pin.resourceId,revisionId:pin.revisionId,kind:"module",dependencies:[],parameters:[],
    source:{type:"code",entryPoint:"default",code:{language:"javascript",source:"throw new Error('no host execution')"}}};
  const rpc=vi.fn().mockResolvedValue({data:{resourceId:custom.id,revisionId:custom.revisionId},error:null});
  const query={select:()=>query,eq:()=>query,maybeSingle:async()=>({data:{document:module},error:null})};
  const db={from:()=>query,rpc} as never;
  await saveResource(db,custom,true);
  expect(rpc).toHaveBeenCalledTimes(1);
  module.kind="character";
  await expect(saveResource(db,custom,true)).rejects.toThrow(/visual code module/);
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("keeps the supplied sculpt topology at High and binds every skinned piece to one native skeleton",async()=>{
  const {default:geometry}=await import("../content/characters/haru-sculpt.js");
  const totals=[];
  for(const quality of ["low","medium","high"] as const){
    const actor=createCharacter(doc,{geometry,quality,parameters:{eyeColor:"#007799"}});
    try {
      actor.sampleAnimation("wave",1).update(1);
      const skeletons=new Set<T.Skeleton>();
      const colors=new Set<string>();
      actor.root.traverse(node=>{
        if(node instanceof T.SkinnedMesh) skeletons.add(node.skeleton);
        if(node instanceof T.Mesh && node.material instanceof T.MeshToonMaterial) colors.add(node.material.color.getHexString());
      });
      expect(colors.has("007799")).toBe(true);
      expect(skeletons.size).toBe(1);
      expect([...skeletons][0].bones).toContain(actor.getBone("leftHand"));
      expect(actor.diagnostics().drawCalls).toBeLessThan(40);
      totals.push(actor.diagnostics().triangles);
    } finally { actor.dispose(); }
  }
  expect(totals).toEqual([12100,43140,102888]);
});
