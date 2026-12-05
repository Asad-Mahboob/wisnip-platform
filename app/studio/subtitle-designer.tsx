import type { CSSProperties } from 'react';
import type { SubtitleTrack, JsonObject } from '../production/types';
const field='block w-full rounded border border-border bg-page p-2';
export function subtitleStyle(style:JsonObject):CSSProperties {
 const n=(key:string,fallback:number,min:number,max:number)=>typeof style[key]==='number'?Math.max(min,Math.min(max,style[key] as number)):fallback;
 const s=(key:string,fallback:string)=>typeof style[key]==='string'?style[key] as string:fallback;
 return {fontFamily:s('fontFamily','sans-serif'),fontSize: style.fontSize === undefined ? 'clamp(0.75rem, 2.4cqw, 1.5rem)' : `${n('fontSize',32,12,100)/7.2}cqh`,color:s('color','#ffffff'),backgroundColor:s('background','rgba(15, 15, 18, 0.78)'),opacity:n('opacity',1,0,1),fontWeight:n('fontWeight',500,100,900),display:'inline-block',lineHeight:1.35,padding:'0.24em 0.64em',borderRadius:'0.35em',whiteSpace:'pre-wrap',maxWidth:'100%',overflowWrap:'anywhere'};
}
export function SubtitleLibraryHelp() {
 return <p className="px-3 pt-3 text-xs text-muted">In the Scoped Code Editor, add <code>libraryReferences</code> to a cue. Use objects with
  <code> entryId</code>, <code>start</code> and <code>end</code>. Copy the published Library ID from its editor and use
  zero-based text offsets with the end excluded.</p>;
}
export function SubtitleDesigner({track,locked,dirty,onPatch,onSave,onDiscard}:{track:SubtitleTrack;locked:boolean;dirty:boolean;onPatch:(patch:Partial<SubtitleTrack>)=>void;onSave:()=>void;onDiscard:()=>void}){
 const style=track.style;
 const set=(key:string,value:string|number)=>onPatch({style:{...style,[key]:value}});
 return <div className="space-y-3 p-3 text-xs"><h3 className="font-semibold">Subtitle Designer</h3><fieldset disabled={locked} className="space-y-2"><label>Language<select className={field} value={track.language} onChange={e=>onPatch({language:e.target.value})}>{Array.from(new Set(['en','hiLatn',track.language])).map(v=><option key={v} value={v}>{v==='en'?'English':v==='hiLatn'?'Hinglish':v}</option>)}</select></label><label>Font<select className={field} value={String(style.fontFamily??'sans-serif')} onChange={e=>set('fontFamily',e.target.value)}>{Array.from(new Set(['sans-serif','serif','monospace',String(style.fontFamily??'sans-serif')])).map(v=><option key={v}>{v}</option>)}</select></label>{([['fontSize','Size',32,12,100,1],['fontWeight','Weight',500,100,900,100],['bottom','Bottom (%)',7,0,90,1],['opacity','Opacity',1,0,1,.05]] as const).map(([k,label,d,min,max,step])=><label key={k}>{label}<input className={field} type="range" min={min} max={max} step={step} value={Number(style[k]??d)} onChange={e=>set(k,Number(e.target.value))}/><span>{String(style[k]??d)}</span></label>)}{(['color','background'] as const).map(k=><label key={k}>{k}<input className={field} type="color" value={/^#[0-9a-f]{6}$/i.test(String(style[k]))?String(style[k]):k==='color'?'#ffffff':'#000000'} onChange={e=>set(k,e.target.value)}/></label>)}</fieldset><div className="relative aspect-video bg-neutral-800" style={{containerType:'size'}}><div className="absolute inset-x-[8%] text-center" style={{bottom:`${Number(style.bottom??7)}%`}}><span style={subtitleStyle(style)}>{track.cues[0]?.text??'Subtitle preview'}</span></div></div><div className="flex gap-2"><button disabled={!dirty} onClick={onSave}>Save subtitle edits</button><button disabled={!dirty} onClick={onDiscard}>Discard</button></div><p className="text-muted">Edit cue text and timing in the Scoped Code Editor.</p></div>;
}
