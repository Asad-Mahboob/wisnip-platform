import { createResource, createResourceParameter } from "../../resources";
import { createProduction } from "../../production";

const character = createResource("Articulated Humanoid", "character", {
  type: "code",
  entryPoint: "default",
  code: {
    language: "jsx",
    source: `
import * as THREE from "three";
export function createCharacter(color = "#638bd8") {
  const root = new THREE.Group(), geometries = [];
  const body = new THREE.MeshStandardMaterial({color, roughness:.65});
  const skin = new THREE.MeshStandardMaterial({color:"#e6b995"});
  const dark = new THREE.MeshStandardMaterial({color:"#252b38"});
  function joint(parent,x,y,z) { const g=new THREE.Group(); g.position.set(x,y,z); parent.add(g); return g; }
  function mesh(geometry,material,parent,x,y,z) { geometries.push(geometry); const m=new THREE.Mesh(geometry,material); m.position.set(x,y,z); parent.add(m); }
  const hips=joint(root,0,1.05,0), torso=joint(hips,0,0,0), neck=joint(torso,0,.68,0), head=joint(neck,0,.06,0);
  mesh(new THREE.BoxGeometry(.48,.62,.28),body,torso,0,.31,0);
  mesh(new THREE.SphereGeometry(.19,24,16),skin,head,0,.16,0);
  const joints={hips,torso,neck,head};
  for(const [name,side] of [["left",-1],["right",1]]) {
    mesh(new THREE.SphereGeometry(.024,12,8),dark,head,side*.065,.19,.174);
    const shoulder=joint(torso,side*.32,.53,0), elbow=joint(shoulder,0,-.34,0), wrist=joint(elbow,0,-.30,0);
    mesh(new THREE.CapsuleGeometry(.075,.22,4,12),body,shoulder,0,-.17,0);
    mesh(new THREE.CapsuleGeometry(.065,.19,4,12),skin,elbow,0,-.15,0);
    mesh(new THREE.SphereGeometry(.075,16,12),skin,wrist,0,-.04,0);
    const hip=joint(hips,side*.13,0,0), knee=joint(hip,0,-.47,0), ankle=joint(knee,0,-.45,0);
    mesh(new THREE.CapsuleGeometry(.09,.28,4,12),dark,hip,0,-.23,0);
    mesh(new THREE.CapsuleGeometry(.075,.27,4,12),dark,knee,0,-.22,0);
    mesh(new THREE.BoxGeometry(.16,.12,.28),dark,ankle,0,-.06,.06);
    Object.assign(joints,{[name+"Shoulder"]:shoulder,[name+"Elbow"]:elbow,[name+"Wrist"]:wrist,[name+"Hip"]:hip,[name+"Knee"]:knee,[name+"Ankle"]:ankle});
  }
  return {root,joints,setPose(pose={}) { for(const [name,g] of Object.entries(joints)) g.rotation.set(...(pose[name]||[0,0,0])); },dispose(){root.removeFromParent();geometries.forEach(g=>g.dispose());[body,skin,dark].forEach(m=>m.dispose());root.clear();}};
}
export default createCharacter;
`,
  },
});
character.parameters = [createResourceParameter("color", "color", "#638bd8")];
export async function createResourceTest() {
  const production = createProduction("Character Resource Verification", {
    width: 1280,
    height: 720,
    fps: 30,
    mode: "timeline",
  });
  production.resources = [
    {
      id: "humanoid",
      resourceId: character.id,
      revisionId: character.revisionId,
      parameters: {},
    },
  ];
  const scene = production.scenes[0];
  scene.name = "Independent Character Control";
  scene.durationInFrames = 900;
  scene.code = {
    language: "jsx",
    source: `
import React,{useRef,useLayoutEffect} from "react";
import * as THREE from "three";
import {createCharacter} from "@wisnip/resource/humanoid";
const PI=Math.PI;
const smooth=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
function locomotion(t,f,a){const s=Math.sin(t*f*2*PI);return {leftHip:[s*a,0,0],rightHip:[-s*a,0,0],leftKnee:[Math.max(0,-s)*a,0,0],rightKnee:[Math.max(0,s)*a,0,0],leftShoulder:[-s*a*.8,0,-.08],rightShoulder:[s*a*.8,0,.08],leftElbow:[-a*.4,0,0],rightElbow:[-a*.4,0,0]};}
function animateAri(c,t){c.root.position.set(-2,0,0);c.root.rotation.set(0,0,0);c.joints.hips.position.y=1.05;
 if(t<12){const run=t>=6;c.root.position.x=-2.4+Math.sin((run?t-6:t)*(run?1.4:.7))*(run?.8:.6);c.joints.hips.position.y+=Math.abs(Math.sin(t*PI*(run?4:2)))*(run?.1:.035);c.setPose({...locomotion(t,run?2.2:1.1,run?.95:.5),torso:[run?.22:0,0,0]});}
 else if(t<18){const l=t-12;c.root.rotation.y=smooth(l/2)*2*PI;c.setPose({rightShoulder:[0,0,smooth(l)*2.4],rightElbow:[-.5,0,Math.sin(l*5)*.35],head:[0,Math.sin(l)*.25,0]});}
 else if(t<24){const l=t-18,s=smooth(l/1.5)*(1-smooth((l-4)/1.5));c.joints.hips.position.y=1.05-.45*s;c.setPose({leftHip:[-1.45*s,0,0],rightHip:[-1.45*s,0,0],leftKnee:[1.45*s,0,0],rightKnee:[1.45*s,0,0],torso:[.15*s,0,0],leftShoulder:[-.7*s,0,0],rightShoulder:[-.7*s,0,0]});}
 else {const l=t-24;c.setPose({head:[Math.sin(l*2)*.15,Math.sin(l)*.6,0],torso:[0,Math.sin(l)*.3,0],leftShoulder:[Math.sin(l*2)*.6,0,-1.1],rightShoulder:[Math.cos(l*2)*.6,0,1.1],leftElbow:[-.8,0,0],rightElbow:[-.8,0,0]});}}
function animateSecond(c,t){c.root.position.set(2+Math.sin(t*.45)*.5,0,0);c.root.rotation.y=Math.sin(t*.6)*.5;c.setPose({head:[0,Math.sin(t)*.35,0],leftShoulder:[0,0,-2.3],leftElbow:[-.4,0,Math.sin(t*4)*.5],rightShoulder:[Math.sin(t*2)*.4,0,.12],torso:[0,0,Math.sin(t*1.5)*.06]});}
export default function Scene({time,width,height}){const host=useRef(null),world=useRef(null);
 useLayoutEffect(()=>{const scene=new THREE.Scene();scene.background=new THREE.Color("#10151f");const camera=new THREE.PerspectiveCamera(38,width/height,.1,100);camera.position.set(0,3.4,9.5);camera.lookAt(0,1.1,0);const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setPixelRatio(1);renderer.setSize(width,height);host.current.appendChild(renderer.domElement);scene.add(new THREE.HemisphereLight("#dce8ff","#41414c",2));const light=new THREE.DirectionalLight("#ffffff",3);light.position.set(4,7,5);scene.add(light);const rim=new THREE.DirectionalLight("#729bff",2);rim.position.set(-4,3,-5);scene.add(rim);const grid=new THREE.GridHelper(20,40,"#465267","#252e3e");scene.add(grid);const ari=createCharacter("#638bd8"),second=createCharacter("#d09a59");scene.add(ari.root,second.root);world.current={scene,camera,renderer,ari,second};return()=>{ari.dispose();second.dispose();grid.geometry.dispose();(Array.isArray(grid.material)?grid.material:[grid.material]).forEach(m=>m.dispose());scene.clear();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();world.current=null;};},[width,height]);
 useLayoutEffect(()=>{const w=world.current;if(w){animateAri(w.ari,time);animateSecond(w.second,time);w.renderer.render(w.scene,w.camera);}},[time,width,height]);
 return <div style={{position:"relative",width,height,color:"white",fontFamily:"system-ui"}}><div ref={host}/><div style={{position:"absolute",top:36,left:44}}><div style={{fontSize:14,letterSpacing:3,color:"#91a5c7"}}>WISNIP RESOURCE SYSTEM</div><div style={{fontSize:36,fontWeight:600}}>{["Walking","Running","Turning and waving","Sitting and standing","Independent joint control"][Math.min(4,Math.floor(time/6))]}</div></div><div style={{position:"absolute",bottom:42,left:0,right:0,display:"flex",justifyContent:"space-evenly"}}><span>INSTANCE A</span><span>INSTANCE B</span></div><div style={{position:"absolute",top:40,right:44}}>{time.toFixed(2)}s / 30s</div></div>;
}
`,
  };
  return {
    production,
    provider: async (identity: { resourceId: string; revisionId: string }) => {
      if (
        identity.resourceId !== character.id ||
        identity.revisionId !== character.revisionId
      )
        throw new Error("Resource not found.");
      return character;
    },
  };
}
