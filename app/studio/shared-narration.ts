import { NarrationGenerator, type NarrationSnapshot } from "../runtime/audio/narration/generator";
import { createNarrationRenderer } from "../runtime/audio/narration/renderer";
import type { NarrationBackend } from "../runtime/audio/narration/types";

type Request = Parameters<ReturnType<typeof createNarrationRenderer>>[0];
type Listener = (snapshot: NarrationSnapshot) => void;
type Task = { result: Promise<AudioBuffer>; listeners: Set<Listener>; snapshot?: NarrationSnapshot };
let generator: { backend: NarrationBackend; instance: NarrationGenerator } | undefined;
let queue: Promise<unknown> = Promise.resolve();
const cache = new Map<string, AudioBuffer>();
const pending = new Map<string, Task>();
const limit = 64 * 1024 * 1024;

export async function sharedNarration(request: Request, {
  backend = "auto", regenerate = false, onSnapshot, signal,
}: {
  backend?: NarrationBackend;
  regenerate?: boolean;
  onSnapshot?: Listener;
  signal?: AbortSignal;
} = {}): Promise<AudioBuffer> {
  const { element, context } = request;
  if (element.source.type !== "narration") throw new Error("Expected narration");
  signal?.throwIfAborted();
  const key = JSON.stringify([backend, element.source.text, element.source.voice, element.source.language, element.properties.speed ?? 1]);
  let result = regenerate ? undefined : cache.get(key);
  if (result) {
    cache.delete(key);
    cache.set(key, result);
  } else {
    const taskKey = JSON.stringify([key, regenerate]);
    let task = pending.get(taskKey);
    if (!task) {
      const created: Task = { listeners: new Set(), result: queue.then(async () => {
        if (!generator || generator.backend !== backend) {
          generator?.instance.dispose();
          generator = { backend, instance: new NarrationGenerator(backend) };
        }
        const instance = generator.instance;
        const unsubscribe = instance.subscribe((snapshot) => {
          created.snapshot = snapshot;
          for (const listener of created.listeners) listener(snapshot);
        });
        try {
          const buffer = await createNarrationRenderer(instance)(request);
          cache.delete(key);
          cache.set(key, buffer);
          let bytes = Array.from(cache.values()).reduce((total, item) => total + item.length * item.numberOfChannels * 4, 0);
          while (bytes > limit && cache.size) {
            const oldest = cache.keys().next().value!;
            const item = cache.get(oldest)!;
            cache.delete(oldest);
            bytes -= item.length * item.numberOfChannels * 4;
          }
          return buffer;
        } finally {
          unsubscribe();
        }
      }) };
      pending.set(taskKey, created);
      queue = created.result.catch(() => {});
      void queue.then(() => pending.delete(taskKey));
      task = created;
    }
    const active = task;
    if (onSnapshot) {
      active.listeners.add(onSnapshot);
      if (active.snapshot) onSnapshot(active.snapshot);
    }
    try {
      result = await new Promise<AudioBuffer>((resolve, reject) => {
        const abort = () => reject(signal?.reason);
        signal?.addEventListener("abort", abort, { once: true });
        void active.result.then(resolve, reject).finally(() => signal?.removeEventListener("abort", abort));
      });
    } finally {
      if (onSnapshot) active.listeners.delete(onSnapshot);
    }
  }
  signal?.throwIfAborted();
  const copy = context.createBuffer(result.numberOfChannels, result.length, result.sampleRate);
  for (let i = 0; i < result.numberOfChannels; i++) copy.getChannelData(i).set(result.getChannelData(i));
  return copy;
}
