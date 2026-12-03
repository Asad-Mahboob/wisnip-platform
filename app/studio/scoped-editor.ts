import type { Production, VisualElement } from '../production/types';
import { validateProduction } from '../production/validation';
export type Scope = {kind:'production'} | {kind:'scene'|'visual'|'audio'|'subtitle';sceneId:string;id:string};
function findVisual(list:VisualElement[],id:string):VisualElement|undefined {for(const v of list){if(v.id===id)return v;const child=findVisual(v.children,id);if(child)return child;}}
function target(p:Production,s:Scope){if(s.kind==='production')return p;const scene=p.scenes.find(x=>x.id===s.sceneId);if(!scene)throw new Error('Scene no longer exists');const value=s.kind==='scene'?scene:s.kind==='visual'?findVisual(scene.visuals,s.id):s.kind==='audio'?scene.audio.find(x=>x.id===s.id):scene.subtitles.find(x=>x.id===s.id);if(!value)throw new Error('Element no longer exists');return value;}
// Structural collections are managed by hierarchy commands, not positional JSON matching.
const protectedKeys=['id','format','version','scenes','resources','visuals','audio','subtitles','children','cues','resourceRefId'];
export function scopedText(p:Production,s:Scope){const value=target(p,s);return JSON.stringify(Object.fromEntries(Object.entries(value).filter(([k])=>!protectedKeys.includes(k))),null,2);}
export function applyScope(p:Production,s:Scope,text:string){const value=JSON.parse(text);if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Expected a JSON object');const t=target(p,s);for(const k of Object.keys(value)){if(protectedKeys.includes(k)||['__proto__','constructor','prototype'].includes(k))throw new Error(`Protected field: ${k}`);}
// Replace editable fields, preserve internal identity and structural children.
for(const k of Object.keys(t))if(!protectedKeys.includes(k))delete (t as unknown as Record<string,unknown>)[k];Object.assign(t,value);const result=validateProduction(p);if(!result.success)throw new Error(result.issues.map(i=>`${i.path}: ${i.message}`).join('\n'));}
