import type { Resource } from "../resources";
import { read } from "./playback-request";

type Identity = Pick<Resource, "revisionId"> & { resourceId: string };
type Result = { value?: unknown; status?: number; signedUrl?: string };
const batchLimit = 16;

export function playbackResources(url: string, signal: AbortSignal) {
  const signed = new Map<string, { value: string; expires: number }>();
  const opening = new Set<string>();
  const rememberUrl = (key: string, value: string) => {
    if (signed.size >= 64) signed.delete(signed.keys().next().value!);
    signed.set(key, { value, expires: Date.now() + 120_000 });
  };

  function queue<T>(asset: boolean) {
    type Job = { resolve: (value: T) => void; reject: (reason: unknown) => void };
    const jobs = new Map<string, Promise<T>>();
    let pending = new Map<string, Job>();
    let scheduled = false;

    function flush() {
      scheduled = false;
      const batch = pending;
      pending = new Map();
      const ids = [...batch.keys()];
      for (let offset = 0; offset < ids.length; offset += batchLimit) {
        const keys = ids.slice(offset, offset + batchLimit);
        const params = new URLSearchParams({ resolve: keys.join(",") });
        if (asset) params.set("asset", "");
        else {
          const sign = keys.filter(key => opening.delete(key));
          if (sign.length) params.set("sign", sign.join(","));
        }
        void read<Record<string, Result>>(url + "?" + params, signal).then(results => {
          for (const key of keys) {
            const job = batch.get(key)!;
            const result = results[key];
            if (result?.signedUrl) rememberUrl(key, result.signedUrl);
            if (result?.value !== undefined) job.resolve(result.value as T);
            else job.reject(new Error("Playback resource unavailable (HTTP " + (results[key]?.status ?? 503) + ")."));
          }
        }).catch(error => {
          for (const key of keys) batch.get(key)!.reject(error);
        });
      }
    }

    return (key: string) => {
      if (signal.aborted) return Promise.reject(signal.reason);
      const existing = jobs.get(key);
      if (existing) return existing;
      const task = new Promise<T>((resolve, reject) => pending.set(key, { resolve, reject }))
        .finally(() => jobs.delete(key));
      jobs.set(key, task);
      if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
      }
      return task;
    };
  }

  const documents = queue<Resource>(false);
  const urls = queue<string>(true);
  const primed = new Map<string, Promise<Resource>>();
  return {
    prime(references: readonly Identity[], openingAudio: readonly Identity[] = []) {
      for (const { resourceId, revisionId } of openingAudio) opening.add(resourceId + ":" + revisionId);
      for (const { resourceId, revisionId } of references.slice(0, batchLimit)) {
        const key = resourceId + ":" + revisionId;
        const request = documents(key);
        const pending = opening.has(key) ? request.catch(() => documents(key)) : request;
        primed.set(key, pending);
        void pending.catch(() => {});
      }
    },
    document: ({ resourceId, revisionId }: Identity) => {
      const key = resourceId + ":" + revisionId;
      const pending = primed.get(key);
      primed.delete(key);
      return pending ?? documents(key);
    },
    asset: async (resource: Resource) => {
      const key = resource.id + ":" + resource.revisionId;
      const cached = signed.get(key);
      if (cached && cached.expires > Date.now()) return cached.value;
      const value = await urls(key);
      rememberUrl(key, value);
      return value;
    },
  };
}
