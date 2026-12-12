import type { Production, ProductionScene, VisualElement, AudioElement } from '../production/types';
import { createScene, createId } from '../production/create';
export type StudioCommand = (draft: Production) => void;
function scene(p: Production,id:string): ProductionScene { const s=p.scenes.find(s=>s.id===id); if(!s) throw new Error('Unknown scene'); return s; }
function visual(list:VisualElement[],id:string):VisualElement|undefined { for(const v of list){if(v.id===id)return v; const child=visual(v.children,id);if(child)return child;} }
function removeVisualFrom(list:VisualElement[],id:string):boolean {const i=list.findIndex(v=>v.id===id);if(i>=0){list.splice(i,1);return true;}return list.some(v=>removeVisualFrom(v.children,id));}
export const renameProduction=(title:string):StudioCommand=>p=>{p.title=title;};
export const addScene=(name:string,duration:number):StudioCommand=>p=>{p.scenes.push(createScene(name,duration));};
export const removeScene=(id:string):StudioCommand=>p=>{scene(p,id);if(p.scenes.length===1)throw new Error('At least one scene is required');p.scenes=p.scenes.filter(s=>s.id!==id);pruneInteraction(p);};
export const moveScene=(id:string,index:number):StudioCommand=>p=>{const s=scene(p,id);if(!Number.isInteger(index)||index<0||index>=p.scenes.length)throw new Error('Invalid scene index');p.scenes.splice(p.scenes.indexOf(s),1);p.scenes.splice(index,0,s);};
export const duplicateScene=(id:string):StudioCommand=>p=>{const s=scene(p,id);const copy=structuredClone(s);copy.id=createId();delete copy.prerender;copy.name+=' copy';function renew(v:VisualElement){v.id=createId();v.children.forEach(renew);}copy.visuals.forEach(renew);copy.audio.forEach(a=>a.id=createId());copy.subtitles.forEach(t=>{t.id=createId();t.cues.forEach(c=>c.id=createId());});p.scenes.splice(p.scenes.indexOf(s)+1,0,copy);};
export const updateScene=(id:string,patch:Partial<Pick<ProductionScene,'name'|'durationInFrames'|'code'|'properties'|'prerender'>>):StudioCommand=>p=>{Object.assign(scene(p,id),structuredClone(patch));};
export const addVisual=(sceneId:string,element:VisualElement,parentId?:string):StudioCommand=>p=>{const s=scene(p,sceneId);const parent=parentId===undefined?undefined:visual(s.visuals,parentId);if(parentId!==undefined&&!parent)throw new Error('Unknown parent visual');(parent?parent.children:s.visuals).push(structuredClone(element));};
export const updateVisual=(sceneId:string,id:string,patch:Partial<Omit<VisualElement,'id'|'children'>>):StudioCommand=>p=>{const v=visual(scene(p,sceneId).visuals,id);if(!v)throw new Error('Unknown visual');Object.assign(v,structuredClone(patch));};
export const removeVisual=(sceneId:string,id:string):StudioCommand=>p=>{if(!removeVisualFrom(scene(p,sceneId).visuals,id))throw new Error('Unknown visual');};
export const addAudio=(sceneId:string,element:AudioElement):StudioCommand=>p=>{scene(p,sceneId).audio.push(structuredClone(element));};
export const updateAudio=(sceneId:string,id:string,patch:Partial<Omit<AudioElement,'id'>>):StudioCommand=>p=>{const a=scene(p,sceneId).audio.find(a=>a.id===id);if(!a)throw new Error('Unknown audio');Object.assign(a,structuredClone(patch));};
export const removeAudio=(sceneId:string,id:string):StudioCommand=>p=>{const s=scene(p,sceneId);if(!s.audio.some(a=>a.id===id))throw new Error('Unknown audio');s.audio=s.audio.filter(a=>a.id!==id);pruneInteraction(p);};

/** Removes Interactive Timeline references to scenes and audio that no longer exist (after a removal). */
export function pruneInteraction(p: Production): void {
  const interaction = p.interaction;
  if (!interaction) return;
  const scenes = new Set(p.scenes.map(s => s.id));
  const audio = new Set(p.scenes.flatMap(s => s.audio.map(a => a.id)));
  interaction.sounds = interaction.sounds.filter(sound => audio.has(sound.audioElementId));
  const sounds = new Set(interaction.sounds.map(sound => sound.id));
  interaction.checkpoints = interaction.checkpoints.filter(c => scenes.has(c.sceneId));
  for (const checkpoint of interaction.checkpoints) {
    if (checkpoint.ambience && !sounds.has(checkpoint.ambience)) delete checkpoint.ambience;
    for (const outcome of checkpoint.outcomes) if (outcome.goto && !scenes.has(outcome.goto)) delete outcome.goto;
  }
  interaction.regions = interaction.regions.filter(r => scenes.has(r.sceneId));
  interaction.routes = interaction.routes.filter(r => scenes.has(r.sceneId));
}
