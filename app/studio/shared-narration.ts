import { NarrationGenerator } from '../runtime/audio/narration/generator';
import { createNarrationRenderer } from '../runtime/audio/narration/renderer';
type Request = Parameters<ReturnType<typeof createNarrationRenderer>>[0];
let generator: NarrationGenerator | undefined;
let queue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, AudioBuffer>();
const pending = new Map<string, Promise<AudioBuffer>>();
const limit = 64 * 1024 * 1024;
export async function sharedNarration(request: Request): Promise<AudioBuffer> {
 const {element,context}=request;
 if(element.source.type!=='narration') throw new Error('Expected narration');
 const key=JSON.stringify([element.source.text,element.source.voice,element.source.language,element.properties.speed??1]);
 let result=cache.get(key);
 if(result){cache.delete(key);cache.set(key,result);}
 else {
  let task=pending.get(key);
  if(!task){
   task=queue.then(async()=>{
    const g=generator??(generator=new NarrationGenerator('auto'));
    const b=await createNarrationRenderer(g)(request);
    cache.set(key,b);
    let bytes=Array.from(cache.values()).reduce((n,v)=>n+v.length*v.numberOfChannels*4,0);
    while(bytes>limit&&cache.size){const oldest=cache.keys().next().value!;const v=cache.get(oldest)!;cache.delete(oldest);bytes-=v.length*v.numberOfChannels*4;}
    return b;
   });
   pending.set(key,task);queue=task.catch(()=>{});
   void task.then(()=>pending.delete(key),()=>pending.delete(key));
  }
  result=await task;
 }
 const copy=context.createBuffer(result.numberOfChannels,result.length,result.sampleRate);
 for(let i=0;i<result.numberOfChannels;i++)copy.getChannelData(i).set(result.getChannelData(i));
 return copy;
}
