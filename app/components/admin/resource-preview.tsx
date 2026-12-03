import { resolveLibraryAsset } from "../../studio/resource-library";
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
export default function Scene({width,height,time,properties}) {
 const host=useRef(null), world=useRef(null);
 useLayoutEffect(()=>{
 const scene=new THREE.Scene();scene.background=new THREE.Color('#202733');
 const camera=new THREE.PerspectiveCamera(35,width/height,.01,100);
 const renderer=new THREE.WebGLRenderer({antialias:true});renderer.setSize(width,height);host.current.appendChild(renderer.domElement);
 const character=properties.model ? instantiateModel('preview') : asset[properties.entry]?.(properties.parameters);
 if(!character?.root?.isObject3D)throw new Error('Preview requires a factory returning {root: THREE.Object3D}');
 scene.add(character.root);scene.add(new THREE.HemisphereLight('#ffffff','#657080',2));const light=new THREE.DirectionalLight('#ffffff',3);light.position.set(4,5,6);scene.add(light);const rim=new THREE.DirectionalLight('#a5c9ff',2);rim.position.set(-3,3,-4);scene.add(rim);
 const selected=character.nodes?.get(properties.selected);
 const outline=selected ? new THREE.BoxHelper(selected,0xf9cc68) : null;
 if(outline)scene.add(outline);
 const bounds=new THREE.Box3().setFromObject(character.root),center=bounds.getCenter(new THREE.Vector3()),size=bounds.getSize(new THREE.Vector3());const radius=Math.max(size.x,size.y,size.z,.1);
 world.current={scene,camera,renderer,character,center,radius};
 return()=>{outline?.dispose();character.dispose?.();scene.clear();renderer.dispose();renderer.domElement.remove();world.current=null;};
 },[width,height]);
 useLayoutEffect(()=>{const w=world.current;if(!w)return;const a=properties.angle*Math.PI/180+time*.35,d=w.radius*2.8/properties.zoom;w.camera.position.set(w.center.x+Math.sin(a)*d,w.center.y+properties.elevation*w.radius,w.center.z+Math.cos(a)*d);w.camera.lookAt(w.center);const clip=w.character.animations?.[0];if(clip)w.character.sampleAnimation(clip.name,time);else w.character.update?.(time);w.renderer.render(w.scene,w.camera);},[time,width,height,properties]);
 return <div ref={host}/>;
}`;
export function ResourcePreview({
  resource,
  revisions,
  selected,
}: {
  resource: Resource;
  revisions: Resource[];
  selected?: string | null;
}) {
  const savedRevision = revisions.find((revision) =>
    revision.id === resource.id && revision.revisionId === resource.revisionId &&
    JSON.stringify(revision.source) === JSON.stringify(resource.source),
  );
  const model = resource.source.type === "asset" && resource.source.mimeType === "model/gltf-binary";
  const factory = !!resource.authoring || (["character", "environment", "object"].includes(resource.kind) && resource.source.type === "code");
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
            selected: selected ?? null,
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
              if (!found) throw new Error("Missing resource dependency");
              return found;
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
      clearTimeout(timer);
      unsub?.();
      active.current = null;
      r?.dispose();
    };
  }, [key, revisionKey, angle, zoom, elevation, params, selected]);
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
          <VisualPreview
            runtime={session.runtime}
            resources={session.resources}
            resolveAssetUrl={resolveLibraryAsset}
          />
        ) : (
          <div className="p-4 text-white">{error || "Preparing previewâ€¦"}</div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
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
  useEffect(() => {
    let current = true;
    setResult({});
    setDuration(undefined);
    if (saved && source && (audio || image))
      resolveLibraryAsset(source, resource).then(
        (url) => { if (current) setResult({ url }); },
        (error) => { if (current) setResult({ error: String(error) }); },
      );
    return () => { current = false; };
  }, [saved, source?.bucket, source?.path, source?.checksum, resource.id, resource.revisionId, audio, image]);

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
      {saved && !audio && !image && <p>This asset type has no standalone browser preview.</p>}
      {saved && (audio || image) && !result.url && !result.error && <p>Opening stored asset…</p>}
      {saved && result.url && audio && <audio className="w-full" src={result.url} controls
        onLoadedMetadata={(event) => {
          const seconds = event.currentTarget.duration;
          if (Number.isFinite(seconds)) setDuration(seconds);
        }} onError={playbackError} />}
      {saved && result.url && image && <img className="max-h-96 max-w-full object-contain"
        src={result.url} alt={resource.name} onError={playbackError} />}
      {result.error && <p role="alert" className="text-red-500">{result.error}</p>}
    </section>
  );
}
