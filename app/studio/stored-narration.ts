import { calculateChecksum, readAssetResponse } from "../resources/asset-loader";
import type { AudioElement, ResourceReference } from "../production";
import type { Resource } from "../resources";
import { resolveLibraryAsset } from "./resource-library";
import { encodeWav } from "../runtime/audio/narration/wav";
import { narrationKey, narrationSettings } from "../runtime/audio/narration/prepared";
import type { NarrationBackend } from "../runtime/audio/narration/types";
import type { NarrationSnapshot } from "../runtime/audio/narration/generator";

export async function readLibraryAudio(resource: Resource, context: BaseAudioContext, signal: AbortSignal): Promise<AudioBuffer> {
  if (resource.source.type !== "asset" || !resource.source.mimeType.startsWith("audio/"))
    throw new Error("Choose a saved audio asset.");
  const url = await resolveLibraryAsset(resource.source, resource);
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("Unable to read the stored audio.");
  const data = await readAssetResponse(response, resource.source.byteSize, 64 * 1024 * 1024, () => signal.throwIfAborted());
  if (resource.source.checksum && await calculateChecksum(data) !== resource.source.checksum.toLowerCase())
    throw new Error("The saved audio asset failed checksum verification.");
  return context.decodeAudioData(data);
}

async function readPreparedResource(response: Response): Promise<Resource | null> {
  if (!response.headers.get("content-type")?.includes("application/json"))
    throw new Error("Sign in again before preparing narration.");
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "Narration request failed.");
  return body.resource;
}

export function checkNarrationDuration(element: AudioElement, fps: number, duration: number) {
  const required = Math.max(0, duration - element.offsetInSeconds);
  if (element.durationInFrames / fps + 1 / fps < required)
    throw new Error(`Narration is ${required.toFixed(2)}s after its offset. Extend the clip to at least ${Math.ceil(required * fps)} frames and prepare it again.`);
}

export async function prepareStoredNarration({
  element, context, fps, signal, regenerate, progress, backend, onSnapshot,
}: {
  element: AudioElement; context: BaseAudioContext; fps: number; signal: AbortSignal;
  backend: NarrationBackend; onSnapshot: (snapshot: NarrationSnapshot) => void;
  regenerate: boolean; progress: (message: string) => void;
}): Promise<{ buffer: AudioBuffer; resource: Resource; key: string }> {
  const settings = narrationSettings(element);
  const key = await narrationKey(settings);
  const endpoint = "/admin/narration-api";
  signal.throwIfAborted();
  progress("Checking prepared narration…");
  let resource = regenerate ? null : await readPreparedResource(await fetch(endpoint + "?key=" + key, { signal }));
  if (resource) {
    const buffer = await readLibraryAudio(resource, context, signal);
    checkNarrationDuration(element, fps, buffer.duration);
    return { buffer, resource, key };
  }
  progress("Generating narration…");
  const speech = element.source.type === "narration"
    ? { ...element, source: { ...element.source, text: settings.text } } : element;
  const { sharedNarration } = await import("./shared-narration");
  const buffer = await sharedNarration({ element: speech, fps, context }, { backend, regenerate, onSnapshot, signal });
  signal.throwIfAborted();
  checkNarrationDuration(element, fps, buffer.duration);
  progress("Encoding and storing Opus narration…");
  const descriptor = new TextEncoder().encode(JSON.stringify(settings));
  const wav = encodeWav(buffer.getChannelData(0), buffer.sampleRate);
  resource = await readPreparedResource(await fetch(endpoint + (regenerate ? "?regenerate=1" : ""), {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream", "X-Narration-Settings-Size": String(descriptor.byteLength) },
    body: new Blob([descriptor, wav]),
    signal,
  }));
  if (!resource) throw new Error("The server did not return a prepared narration revision.");
  const stored = await readLibraryAudio(resource, context, signal);
  checkNarrationDuration(element, fps, stored.duration);
  return { buffer: stored, resource, key };
}

export async function previewResourceAudio(reference: ResourceReference, context: BaseAudioContext, signal: AbortSignal) {
  const query = new URLSearchParams({ resource: reference.resourceId, revision: reference.revisionId });
  const resource = await readPreparedResource(await fetch("/admin/studio-api?" + query, { signal }));
  if (!resource) throw new Error("The saved audio revision is missing.");
  return readLibraryAudio(resource, context, signal);
}
