import { useEffect, useRef, useState } from "react";
import type { Production, ProductionScene } from "../production";
import { sceneFingerprint } from "../production/prerender";
import type { RuntimeSnapshot } from "../runtime/production-runtime";
import { fetchLibraryRevision, resolveLibraryAsset } from "./resource-library";

export function PrerenderedVideo({ production, snapshot, onActive, fetchRevision = fetchLibraryRevision,
  resolveAsset = resolveLibraryAsset }: {
  production: Production;
  snapshot: RuntimeSnapshot | null;
  onActive: (active: boolean) => void;
  fetchRevision?: typeof fetchLibraryRevision;
  resolveAsset?: typeof resolveLibraryAsset;
}) {
  const scene = snapshot?.scene?.scene;
  const association = scene?.prerender;
  const video = useRef<HTMLVideoElement>(null);
  const [asset, setAsset] = useState<{ url: string; sceneId: string; revisionId: string } | null>(null);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState("");
  const matches = asset && scene?.id === asset.sceneId && association?.revisionId === asset.revisionId &&
    association.mode === "video";
  const active = !!matches && ready;
  useEffect(() => {
    onActive(active);
    return () => onActive(false);
  }, [active, onActive]);

  useEffect(() => {
    const controller = new AbortController();
    setAsset(null);
    setReady(false);
    setMessage("");
    if (!scene || !association || association.mode !== "video") return;
    const target = scene;
    void (async () => {
      try {
        if (await sceneFingerprint(production, target) !== association.fingerprint)
          throw new Error("Prerendered video is outdated. Showing coded scene.");
        const resource = await fetchRevision(association.resourceId, association.revisionId, controller.signal);
        if (resource.source.type !== "asset" || resource.source.mimeType !== "video/mp4" ||
          resource.metadata.sceneFingerprint !== association.fingerprint)
          throw new Error("Prerendered video does not match this scene.");
        const url = await resolveAsset(resource.source, resource);
        if (!controller.signal.aborted) setAsset({ url, sceneId: target.id, revisionId: association.revisionId });
      } catch (error) {
        if (!controller.signal.aborted) setMessage(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => controller.abort();
  }, [production, scene?.id, association?.resourceId, association?.revisionId, association?.fingerprint, association?.mode, fetchRevision, resolveAsset]);

  const time = snapshot?.scene?.localTime ?? 0;
  const playing = snapshot?.clock.status === "playing";
  const rate = snapshot?.clock.playbackRate ?? 1;
  useEffect(() => {
    const player = video.current;
    if (!player || !matches || player.readyState < 1) return;
    player.playbackRate = rate;
    const threshold = playing ? Math.max(0.12, 2 / production.settings.fps) : 0.001;
    if (Math.abs(player.currentTime - time) > threshold)
      player.currentTime = Math.max(0, Math.min(time, player.duration - 0.001));
    if (playing && ready && player.paused) void player.play().catch(() => {
      setReady(false);
      setMessage("Video playback failed. Showing coded scene.");
    });
    else if (!playing && !player.paused) player.pause();
  }, [matches, ready, time, playing, rate, production.settings.fps]);

  function validateDuration(player: HTMLVideoElement, target: ProductionScene) {
    const expected = target.durationInFrames / production.settings.fps;
    if (!Number.isFinite(player.duration) || Math.abs(player.duration - expected) > 0.1) {
      setReady(false);
      setMessage("Prerendered duration does not match the scene. Showing coded scene.");
      return;
    }
    player.currentTime = Math.min(time, player.duration - 0.001);
  }

  return <>
    {matches && scene && <video key={asset.url} ref={video} src={asset.url} playsInline muted preload="auto"
      aria-label="Prerendered scene"
      className={"pointer-events-none absolute inset-0 h-full w-full bg-black object-contain " + (active ? "" : "invisible")}
      onLoadedMetadata={(event) => validateDuration(event.currentTarget, scene)}
      onLoadedData={(event) => {
        const expected = scene.durationInFrames / production.settings.fps;
        if (Math.abs(event.currentTarget.duration - expected) <= 0.1 && !event.currentTarget.seeking) setReady(true);
      }}
      onSeeked={(event) => {
        if (Math.abs(event.currentTarget.duration - scene.durationInFrames / production.settings.fps) <= 0.1)
          setReady(true);
      }}
      onError={() => { setReady(false); setMessage("Prerendered video is unavailable. Showing coded scene."); }} />}
    {message && <div role="status" className="pointer-events-none absolute left-2 top-2 rounded bg-black/80 p-2 text-xs text-white">{message}</div>}
  </>;
}
