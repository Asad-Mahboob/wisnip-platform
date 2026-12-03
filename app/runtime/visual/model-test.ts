import { createProduction, createVisual } from "../../production";
import { createResource } from "../../resources";
import type { ResourceProvider, AssetUrlResolver } from "../../resources";
import { createSkinnedModelFixture } from "./model-fixture";

export function createModelTest() {
  const buffer = createSkinnedModelFixture();
  const resource = createResource("Skinned Character", "model", {
    type: "asset",
    bucket: "test",
    path: "character.glb",
    mimeType: "model/gltf-binary",
    byteSize: buffer.byteLength,
    checksum: null,
  });
  const production = createProduction("Skinned Model Runtime Test", {
    width: 1280,
    height: 720,
    fps: 30,
    mode: "timeline",
  });
  production.resources.push({
    id: "character",
    resourceId: resource.id,
    revisionId: resource.revisionId,
    parameters: {},
  });
  const scene = production.scenes[0];
  scene.name = "Independent Skeletal Animation";
  scene.durationInFrames = 900;
  const visual = createVisual("Character Demonstration", 900);
  visual.code = {
    language: "jsx",
    source: `
import React,{useRef,useLayoutEffect} from "react";
import * as THREE from "three";
import {instantiateModel} from "@wisnip/models";
export default function ModelTest({frame,fps,width,height,quality}) {
 const container=useRef(null),world=useRef(null);
 const time=frame/fps;
 useLayoutEffect(()=>{
  const host=container.current;
  const scene=new THREE.Scene();
  scene.background=new THREE.Color("#090d16");
  scene.fog=new THREE.Fog("#090d16",12,30);
  const camera=new THREE.PerspectiveCamera(38,width/height,.1,100);
  camera.position.set(4,3,9);camera.lookAt(0,1,0);
  const renderer=new THREE.WebGLRenderer({antialias:true});
  renderer.setPixelRatio(1);renderer.setSize(width,height);
  renderer.outputColorSpace=THREE.SRGBColorSpace;renderer.toneMapping=THREE.ACESFilmicToneMapping;
  host.appendChild(renderer.domElement);
  scene.add(new THREE.HemisphereLight("#c7dcff","#303040",2));
  const key=new THREE.DirectionalLight("#ffffff",3);key.position.set(4,6,5);scene.add(key);
  const rim=new THREE.DirectionalLight("#658bff",2);rim.position.set(-4,3,-4);scene.add(rim);
  const grid=new THREE.GridHelper(30,30,"#344158","#1a2333");scene.add(grid);
  const first=instantiateModel("character"),second=instantiateModel("character");
  const groupA=new THREE.Group(),groupB=new THREE.Group();groupA.position.x=-1.5;groupB.position.x=1.5;
  groupA.add(first.root);groupB.add(second.root);scene.add(groupA,groupB);
  const helperA=new THREE.SkeletonHelper(first.root),helperB=new THREE.SkeletonHelper(second.root);scene.add(helperA,helperB);
  world.current={scene,camera,renderer,first,second,groupA,groupB,helperA,helperB,renderScale:1};
  return ()=>{first.dispose();second.dispose();helperA.dispose();helperB.dispose();grid.geometry.dispose();
   if(Array.isArray(grid.material))grid.material.forEach(m=>m.dispose());else grid.material.dispose();
   scene.clear();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();world.current=null;};
 },[width,height]);
 useLayoutEffect(()=>{
  const w=world.current;if(!w)return;
  const scale=quality?.renderScale??1;
  if(w.renderScale!==scale){w.renderer.setPixelRatio(scale);w.renderScale=scale;}
  const t=frame/fps;w.first.sampleAnimation("Bend",t*1.2);w.second.resetPose();w.second.setBoneRotation("UpperBone",0,0,Math.sin(t*2)*.95);
  w.groupA.rotation.y=Math.sin(t*.6)*.25;w.groupB.rotation.y=Math.cos(t*.8)*.25;
  w.groupA.position.y=Math.max(0,Math.sin(t*2))*.15;w.groupB.position.y=Math.max(0,Math.cos(t*3))*.25;
  w.scene.updateMatrixWorld(true);w.renderer.render(w.scene,w.camera);
 },[frame,fps,width,height,quality?.renderScale]);
 return <div style={{position:"absolute",inset:0,color:"white",fontFamily:"system-ui"}}>
 <div ref={container}/><div style={{position:"absolute",top:36,left:42}}><div style={{fontSize:14,letterSpacing:4,color:"#8ea5ca"}}>WISNIP VISUAL RUNTIME</div><div style={{fontSize:36,fontWeight:600,marginTop:10}}>Independent skeletons</div><div style={{fontSize:17,color:"#9caec7",marginTop:8}}>One GLB resource. Two instances.</div></div>
 <div style={{position:"absolute",bottom:60,left:0,width:"100%",display:"flex"}}>{[["INSTANCE A","Embedded animation"],["INSTANCE B","Procedural bone control"]].map(([label,text])=><div key={label} style={{width:"50%",textAlign:"center"}}><div style={{fontSize:13,letterSpacing:3,color:"#8ea5ca"}}>{label}</div><div style={{fontSize:24,marginTop:8}}>{text}</div></div>)}</div>
 <div style={{position:"absolute",right:30,top:36,fontSize:16,color:"#9caec7",fontVariantNumeric:"tabular-nums"}}>{time.toFixed(2)}s · Frame {frame} · {quality?.level??"high"}</div></div>;
}
`,
  };
  scene.visuals.push(visual);
  const provider: ResourceProvider = async (identity) => {
    if (
      identity.resourceId !== resource.id ||
      identity.revisionId !== resource.revisionId
    )
      throw new Error("Unknown test resource.");
    return structuredClone(resource);
  };
  let objectUrl: string | null = null;
  const resolveAssetUrl: AssetUrlResolver = async (
    source,
    requestedResource,
  ) => {
    if (
      requestedResource.id !== resource.id ||
      requestedResource.revisionId !== resource.revisionId ||
      source.path !== "character.glb"
    )
      throw new Error("Unknown model asset.");
    if (!objectUrl)
      objectUrl = URL.createObjectURL(
        new Blob([buffer], { type: "model/gltf-binary" }),
      );
    return objectUrl;
  };
  function dispose() {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
  }
  return { production, provider, resolveAssetUrl, dispose };
}
