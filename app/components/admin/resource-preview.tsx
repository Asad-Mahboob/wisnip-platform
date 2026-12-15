import { PreviewResolutionSelect, usePreviewResolution } from "./preview-resolution";
import { modelInspectionSchema, type ModelInspection, type ModelOverride } from "../../resources/model-overrides";
import type { ResourceComponent } from "../../resources/authoring";
import { fetchLibraryRevision, resolveLibraryAsset } from "../../studio/resource-library";
import { useEffect, useRef, useState } from "react";
import { createProduction } from "../../production";
import type { Resource } from "../../resources/types";
import type { PreparedResources } from "../../resources";
import { ProductionRuntime } from "../../runtime/production-runtime";
import { VisualPreview } from "../../runtime/visual/visual-preview";
const source = `import React,{useRef,useLayoutEffect} from 'react';
import * as THREE from 'three';
import * as asset from '@wisnip/resource/preview';
import {instantiateModel} from '@wisnip/models';
import {OrbitControls,TransformControls} from '@wisnip/authoring';

export default function Scene({width,height,time,properties,playing}) {
 const host=useRef(null), world=useRef(null);
 useLayoutEffect(()=>{
  const scene=new THREE.Scene();
  scene.background=new THREE.Color('#202733');
  const camera=new THREE.PerspectiveCamera(35,width/height,.01,100);
  const renderer=new THREE.WebGLRenderer({antialias:true});
  renderer.setSize(width,height);
  host.current.appendChild(renderer.domElement);
  const character=properties.model ? instantiateModel('preview') : asset[properties.entry]?.(properties.parameters);
  if(!character?.root?.isObject3D)throw new Error('Preview requires a factory returning {root: THREE.Object3D}');
  scene.add(character.root);
  scene.add(new THREE.HemisphereLight('#ffffff','#657080',2));
  const light=new THREE.DirectionalLight('#ffffff',3);
  light.position.set(4,5,6);
  scene.add(light);
  const bounds=new THREE.Box3().setFromObject(character.root);
  const center=bounds.getCenter(new THREE.Vector3());
  const size=bounds.getSize(new THREE.Vector3());
  const radius=Math.max(size.x,size.y,size.z,.1);
  const angle=properties.angle*Math.PI/180;
  const distance=radius*2.8/properties.zoom;
  camera.position.set(center.x+Math.sin(angle)*distance,center.y+properties.elevation*radius,center.z+Math.cos(angle)*distance);
  camera.lookAt(center);
  const orbit=new OrbitControls(camera,renderer.domElement);
  orbit.target.copy(center);
  orbit.update();

  const children=character.nodes ?? new Map();
  const selected=children.get(properties.selected);
  if(selected && properties.focus){
   const focus=new THREE.Box3().setFromObject(selected).getCenter(new THREE.Vector3());
   const delta=focus.clone().sub(orbit.target);
   orbit.target.copy(focus);
   camera.position.add(delta);
   orbit.update();
  }
  const outline=selected ? new THREE.BoxHelper(selected,0xf9cc68) : null;
  if(outline)scene.add(outline);
  const skeleton=properties.skeleton ? new THREE.SkeletonHelper(character.root) : null;
  if(skeleton)scene.add(skeleton);
  const grid=properties.grid ? new THREE.GridHelper(Math.max(radius*4,2),20) : null;
  const axes=grid ? new THREE.AxesHelper(Math.max(radius,.5)) : null;
  if(grid)scene.add(grid,axes);
  function draw(){outline?.update();renderer.render(scene,camera);}
  orbit.addEventListener('change',draw);
  let transform;
  const publish=(record)=>window.parent.postMessage({type:'wisnip:resource-authoring',...record},'*');
  if(properties.model){
   const nodes=[...children].slice(0,1000).filter(([id])=>id.length<=200).map(([id,node])=>{
    const materials=node.isMesh ? (Array.isArray(node.material)?node.material:[node.material]) : [];
    return {id,name:node.name.slice(0,200),kind:node.type.slice(0,80),position:node.position.toArray(),
     rotation:[node.rotation.x,node.rotation.y,node.rotation.z],scale:node.scale.toArray(),visible:node.visible,
     materials:materials.slice(0,32).map(value=>(value.name||value.type).slice(0,200)),
     color:materials[0]?.color?.isColor ? '#'+materials[0].color.getHexString() : null};
   });
   const clips=character.animations.slice(0,100).map(clip=>({name:clip.name.slice(0,200),duration:clip.duration}));
   publish({action:'model',nodes,clips});
  }
  if(selected && properties.editable){
   transform=new TransformControls(camera,renderer.domElement);
   transform.setMode(properties.transform);
   transform.setSpace(properties.space);
   transform.attach(selected);
   scene.add(transform.getHelper());
   transform.addEventListener('change',draw);
   transform.addEventListener('dragging-changed',event=>{orbit.enabled=!event.value;});
   transform.addEventListener('mouseUp',()=>{
    publish({action:'transform',id:properties.selected,position:selected.position.toArray(),
      rotation:[selected.rotation.x,selected.rotation.y,selected.rotation.z],scale:selected.scale.toArray()});
   });
  }
  let down;
  const start=(event)=>{down=event.button===0 && !transform?.axis ? [event.clientX,event.clientY] : null;};
  const pick=(event)=>{
   if(!down || Math.hypot(down[0]-event.clientX,down[1]-event.clientY)>3 || transform?.dragging)return;
   const rect=renderer.domElement.getBoundingClientRect();
   const pointer=new THREE.Vector2((event.clientX-rect.left)/rect.width*2-1,1-(event.clientY-rect.top)/rect.height*2);
   const raycast=new THREE.Raycaster();
   raycast.setFromCamera(pointer,camera);
   const ids=new Map([...children].map(([id,node])=>[node,id]));
   let result=raycast.intersectObject(character.root,true).find(({object})=>object.visible)?.object;
   while(result&&!ids.has(result))result=result.parent;
   if(result && ids.has(result))publish({action:'select',id:ids.get(result)});
  };
  if(properties.editable){
   renderer.domElement.addEventListener('pointerdown',start);
   renderer.domElement.addEventListener('pointerup',pick);
  }
  world.current={scene,camera,renderer,character,draw};
  return()=>{
   renderer.domElement.removeEventListener('pointerdown',start);
   renderer.domElement.removeEventListener('pointerup',pick);
   transform?.dispose();
   orbit.dispose();
   outline?.dispose();
   skeleton?.dispose();
   grid?.dispose();
   axes?.dispose();
   character.dispose?.();
   scene.clear();
   renderer.dispose();
   renderer.forceContextLoss();
   renderer.domElement.remove();
   world.current=null;
  };
 },[width,height]);
 useLayoutEffect(()=>{
  const w=world.current;if(!w)return;
  const clip=w.character.animations?.[0];
  if(clip&&(playing||time>0))w.character.sampleAnimation(clip.name,time);else w.character.update?.(time);
  w.draw();
 },[time,width,height,properties,playing]);
 return <div ref={host}/>;
}`;

type TransformPatch = Pick<ResourceComponent, "position" | "rotation" | "scale">;
function readVector(value: unknown): TransformPatch["position"] | null {
  return Array.isArray(value) && value.length === 3 &&
    value.every((axis) => typeof axis === "number" && Number.isFinite(axis) && Math.abs(axis) <= 1e6)
    ? [value[0], value[1], value[2]] : null;
}
export function ResourcePreview({
  resource,
  revisions,
  selected,
  onSelect,
  onTransform,
  onModelOverride,
}: {
  resource: Resource;
  revisions: Resource[];
  selected?: string | null;
  onSelect?: (id: string) => void;
  onTransform?: (id: string, patch: TransformPatch) => void;
  onModelOverride?: (id: string, patch: ModelOverride | null) => void;
}) {
  const savedRevision = revisions.find((revision) =>
    revision.id === resource.id && revision.revisionId === resource.revisionId &&
    JSON.stringify(revision.source) === JSON.stringify(resource.source),
  );
  const model = resource.source.type === "asset" && resource.source.mimeType === "model/gltf-binary";
  const factory = !!resource.authoring || (["character", "environment", "object"].includes(resource.kind) && resource.source.type === "code");
  const [modelInspection, setModelInspection] = useState<ModelInspection>();
  const [modelSelection, setModelSelection] = useState<string | null>(null);
  const currentModelNode = modelInspection?.nodes.find(({ id }) => id === modelSelection);
  const [transform, setTransform] = useState("translate");
  const [space, setSpace] = useState("local");
  const [grid, setGrid] = useState(false);
  const [skeleton, setSkeleton] = useState(false);
  const [focus, setFocus] = useState(false);
  const [cameraVersion, resetCamera] = useState(0);
  const editable = (!!resource.authoring && !!onTransform) || (model && !!onModelOverride);
  const [angle, setAngle] = useState(0),
    [zoom, setZoom] = useState(1),
    [elevation, setElevation] = useState(0.1),
    [params, setParams] = useState(""),
    [session, setSession] = useState<{
      runtime: ProductionRuntime;
      resources: PreparedResources;
    } | null>(null),
    [error, setError] = useState(""),
    [frame, setFrame] = useState(0),
    [playing, setPlaying] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<ProductionRuntime | null>(null);
  const resolution = usePreviewResolution();
  const key = JSON.stringify(resource);
  const revisionKey = JSON.stringify(revisions);
  useEffect(() => {
    setParams(
      JSON.stringify(
        Object.fromEntries(
          resource.parameters.map((p) => [p.name, p.defaultValue]),
        ),
        null,
        2,
      ),
    );
  }, [key]);
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    let r: ProductionRuntime | undefined;
    let unsub: (() => void) | undefined;
    setSession(null);
    setError("");
    setPlaying(false);
    setFrame(0);
    if (!factory && !(model && savedRevision)) return;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const parameters = JSON.parse(params || "{}");
          if (
            !parameters ||
            typeof parameters !== "object" ||
            Array.isArray(parameters)
          )
            throw new Error("Parameters must be an object");
          const p = createProduction("Resource preview", {
            width: 960,
            height: 540,
            fps: 30,
            mode: "timeline",
          });
          p.resources = [
            {
              id: "preview",
              resourceId: resource.id,
              revisionId: resource.revisionId,
              parameters,
            },
          ];
          p.scenes[0].durationInFrames = 300;
          p.scenes[0].properties = {
            angle,
            model,
            selected: (model ? modelSelection : selected) ?? null,
            editable, transform, space, grid, skeleton, focus,
            zoom,
            elevation,
            parameters,
            entry:
              resource.source.type === "code"
                ? resource.source.entryPoint
                : "default",
          };
          p.scenes[0].code = {
            language: "jsx",
            source: model ? source.replace("import * as asset from '@wisnip/resource/preview';", "const asset = {};") : source,
          };
          r = new ProductionRuntime(p);
          active.current = r;
          r.attachResources({
            provider: async (identity) => {
              const found = [resource, ...revisions].find(
                (x) =>
                  x.id === identity.resourceId &&
                  x.revisionId === identity.revisionId,
              );
              return found ?? fetchLibraryRevision(identity.resourceId, identity.revisionId, controller.signal);
            },
          });
          await r.prepare();
          if (cancelled) return;
          const resources = r.getPreparedResources();
          if (!resources) throw new Error("Resource preparation failed");
          unsub = r.subscribe((s) => {
            setFrame(s.clock.frame);
            setPlaying(s.clock.status === "playing");
          });
          setSession({ runtime: r, resources });
        } catch (e) {
          if (!cancelled) setError(String(e));
          r?.dispose();
        }
      })();
    }, 350);
    return () => {
      cancelled = true;
      controller.abort();
      clearTimeout(timer);
      unsub?.();
      active.current = null;
      r?.dispose();
    };
  }, [key, revisionKey, angle, zoom, elevation, params, selected, editable, transform, space, grid, skeleton, focus, cameraVersion, modelSelection]);
  useEffect(() => {
    setModelInspection(undefined);
    setModelSelection(null);
  }, [resource.id, resource.revisionId, savedRevision?.source]);
  if (resource.source.type === "asset" && (!model || !savedRevision))
    return <StoredAssetPreview resource={resource} saved={!!savedRevision} />;
  if (!factory && !model)
    return <p className="p-4 text-sm text-muted">This resource has no standalone preview. Use it in a production scene.</p>;
  const btn = "rounded border border-border px-3 py-1 text-sm hover:bg-soft";
  return (
    <section className="min-w-0 space-y-2 p-3">
      <h2 className="font-medium">Resource preview</h2>
      <div
        ref={host}
        className="relative w-full min-w-0 overflow-hidden bg-black aspect-video"
      >
        {session ? (
          <VisualPreview previewResolution={resolution.settings}
            runtime={session.runtime}
            resources={session.resources}
            resolveAssetUrl={resolveLibraryAsset}
            onResourceMessage={(message) => {
              if (!message || typeof message !== "object") return;
              const payload = message as Record<string, unknown>;
              if (model && payload.action === "model") {
                const inspection = modelInspectionSchema.safeParse({ nodes: payload.nodes, clips: payload.clips });
                if (inspection.success) setModelInspection(inspection.data);
                return;
              }
              if (!editable) return;
              const id = payload.id;
              if (model && typeof id === "string" && modelInspection?.nodes.some((node) => node.id === id)) {
                if (payload.action === "select") setModelSelection(id);
                if (payload.action === "transform" && id === modelSelection) {
                  const position = readVector(payload.position);
                  const rotation = readVector(payload.rotation);
                  const scale = readVector(payload.scale);
                  if (position && rotation && scale) onModelOverride?.(id, { position, rotation, scale });
                }
                return;
              }
              if (typeof id !== "string" || !resource.authoring?.components.some((node) => node.id === id)) return;
              if (payload.action === "select") onSelect?.(id);
              if (payload.action === "transform" && id === selected) {
                const position = readVector(payload.position);
                const rotation = readVector(payload.rotation);
                const scale = readVector(payload.scale);
                if (position && rotation && scale) onTransform?.(id, { position, rotation, scale });
              }
            }}
          />
        ) : (
          <div className="p-4 text-white">{error || "Preparing preview…"}</div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <PreviewResolutionSelect value={resolution} className={btn} />
        <button
          type="button"
          className={btn}
          disabled={!session}
          onClick={() =>
            void session?.runtime.toggle().catch((e) => setError(String(e)))
          }
        >
          {playing ? "Pause" : "Play turntable"}
        </button>
        <button
          type="button"
          className={btn}
          onClick={() =>
            void host.current
              ?.requestFullscreen()
              .catch((e) => setError(String(e)))
          }
        >
          Fullscreen
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button type="button" className={btn} onClick={() => { setFocus(false); resetCamera((value) => value + 1); }}>Reset camera</button>
        <label><input type="checkbox" checked={grid} onChange={(event) => setGrid(event.target.checked)} /> Grid and axes</label>
        {(selected || modelSelection) && <button type="button" className={btn} onClick={() => {
          setFocus(true);
          resetCamera((value) => value + 1);
        }}>Focus selected</button>}
        {(model || resource.authoring?.components.some((node) => node.kind === "bone")) &&
          <label><input type="checkbox" checked={skeleton} onChange={(event) => setSkeleton(event.target.checked)} /> Skeleton</label>}
        {editable && <>
          <select className={btn} aria-label="Transform tool" value={transform} onChange={(event) => setTransform(event.target.value)}>
            <option value="translate">Translate</option><option value="rotate">Rotate</option><option value="scale">Scale</option>
          </select>
          <select className={btn} aria-label="Transform coordinates" value={space} onChange={(event) => setSpace(event.target.value)}>
            <option value="local">Local axes</option><option value="world">World axes</option>
          </select>
        </>}
      </div>
      <input
        aria-label="Preview frame"
        type="range"
        min={0}
        max={299}
        value={frame}
        onChange={(e) => session?.runtime.seekFrame(Number(e.target.value))}
        className="w-full"
      />
      <div className="grid min-w-0 gap-2 grid-cols-1 xl:grid-cols-3">
        <label>
          Orbit{" "}
          <input
            className="w-full min-w-0"
            type="range"
            min={-180}
            max={180}
            value={angle}
            onChange={(e) => setAngle(+e.target.value)}
          />
        </label>
        <label>
          Zoom{" "}
          <input
            className="w-full min-w-0"
            type="range"
            min={0.5}
            max={3}
            step={0.1}
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
          />
        </label>
        <label>
          Elevation{" "}
          <input
            className="w-full min-w-0"
            type="range"
            min={-0.5}
            max={1}
            step={0.05}
            value={elevation}
            onChange={(e) => setElevation(+e.target.value)}
          />
        </label>
      </div>
      {model && modelInspection && <section className="space-y-2 border-t border-border pt-2 text-xs">
        <h3 className="font-semibold">GLB node hierarchy</h3>
        <ul className="max-h-40 overflow-auto">
          {modelInspection.nodes.map((node) => <li key={node.id} style={{ paddingLeft: Math.min(100, node.id.split("/").length * 10) }}>
            <button type="button" className={btn} aria-pressed={node.id === modelSelection}
              onClick={() => setModelSelection(node.id)}>{node.name || node.id} · {node.kind}</button>
          </li>)}
        </ul>
        <p>Clips {modelInspection.clips.map((clip) => `${clip.name || "Unnamed"} (${clip.duration.toFixed(2)}s)`).join(", ") || "None"}</p>
        {currentModelNode && <div className="space-y-2">
          <p>Materials {currentModelNode.materials.join(", ") || "None"}</p>
          {onModelOverride && <fieldset className="space-y-2">
            {(["position", "rotation", "scale"] as const).map((key) => <div key={key}>
              <span className="capitalize">{key}</span>
              <div className="grid grid-cols-3 gap-1">
                {currentModelNode[key].map((value, index) => <label key={index}>{"XYZ"[index]}
                  <input type="number" aria-label={key + " " + "XYZ"[index]} step="any"
                    className="w-full rounded border border-border bg-page px-2 py-1"
                    key={currentModelNode.id + value} defaultValue={value}
                    onBlur={(event) => {
                      const next = event.target.valueAsNumber;
                      if (!Number.isFinite(next) || next === value) return;
                      const vector = [...currentModelNode[key]] as TransformPatch["position"];
                      vector[index] = next;
                      onModelOverride(currentModelNode.id, { [key]: vector });
                    }} />
                </label>)}
              </div>
            </div>)}
            <label><input type="checkbox" checked={currentModelNode.visible} onChange={(event) =>
              onModelOverride(currentModelNode.id, { visible: event.target.checked })} /> Visible</label>
            {currentModelNode.color && <label className="flex items-center gap-2">Material color
              <input type="color" value={currentModelNode.color} onChange={(event) =>
                onModelOverride(currentModelNode.id, { color: event.target.value })} />
            </label>}
            <button type="button" className={btn} onClick={() => onModelOverride(currentModelNode.id, null)}>Reset node overrides</button>
          </fieldset>}
          <pre className="max-h-32 overflow-auto rounded border border-border p-2">{JSON.stringify(resource.modelOverrides?.[currentModelNode.id] ?? {}, null, 2)}</pre>
        </div>}
      </section>}
      <label className="text-sm">Preview parameters (temporary)</label>
      <textarea
        value={params}
        onChange={(e) => setParams(e.target.value)}
        className="h-28 w-full rounded border border-border bg-page p-2 font-mono text-xs"
      />
      {error && <p className="text-red-500 text-sm">{error}</p>}
    </section>
  );
}

function StoredAssetPreview({ resource, saved }: { resource: Resource; saved: boolean }) {
  const [result, setResult] = useState<{ url?: string; error?: string }>({});
  const [duration, setDuration] = useState<number>();
  const source = resource.source.type === "asset" ? resource.source : null;
  const audio = !!source?.mimeType.startsWith("audio/");
  const image = ["image/png", "image/jpeg", "image/webp"].includes(source?.mimeType ?? "");
  const video = source?.mimeType === "video/mp4";
  useEffect(() => {
    let current = true;
    setResult({});
    setDuration(undefined);
    if (saved && source && (audio || image || video))
      resolveLibraryAsset(source, resource).then(
        (url) => { if (current) setResult({ url }); },
        (error) => { if (current) setResult({ error: String(error) }); },
      );
    return () => { current = false; };
  }, [saved, source?.bucket, source?.path, source?.checksum, resource.id, resource.revisionId, audio, image, video]);

  if (!source) return null;
  const playbackError = () => setResult({ error: "The browser could not load this asset." });
  return (
    <section className="space-y-2 p-4 text-sm">
      <h2 className="font-medium">Stored asset</h2>
      <dl className="break-all">
        <dt>Type</dt><dd className="text-muted">{source.mimeType}</dd>
        <dt>Size</dt><dd className="text-muted">{source.byteSize.toLocaleString()} bytes</dd>
        {source.checksum && <><dt>SHA-256</dt><dd className="text-muted">{source.checksum}</dd></>}
        {duration !== undefined && <><dt>Duration</dt><dd className="text-muted">{duration.toFixed(2)} s</dd></>}
      </dl>
      {!saved && <p>Save the binary reference to preview its stored file.</p>}
      {saved && !audio && !image && !video && <p>This asset type has no standalone browser preview.</p>}
      {saved && (audio || image || video) && !result.url && !result.error && <p>Opening stored asset…</p>}
      {saved && result.url && audio && <audio className="w-full" src={result.url} controls
        onLoadedMetadata={(event) => {
          const seconds = event.currentTarget.duration;
          if (Number.isFinite(seconds)) setDuration(seconds);
        }} onError={playbackError} />}
      {saved && result.url && video && <video className="max-h-96 max-w-full" controls muted
        preload="metadata" src={result.url} onLoadedMetadata={(event) => {
          const seconds = event.currentTarget.duration;
          if (Number.isFinite(seconds)) setDuration(seconds);
        }} onError={playbackError} />}
      {saved && result.url && image && <img className="max-h-96 max-w-full object-contain"
        src={result.url} alt={resource.name} onError={playbackError} />}
      {result.error && <p role="alert" className="text-red-500">{result.error}</p>}
    </section>
  );
}
