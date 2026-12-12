// Host side of the `@wisnip/interaction` sandbox bridge. Production code runs in an opaque-origin
// sandbox with no network; it can already post messages to its parent. This module narrows what such a
// message can ask for: a fixed set of typed actions, validated here and applied through the runtime's
// own checks (variable types, ranges, checkpoint/region permission, declared sounds). Nothing else of
// the host, the database, storage or the network is reachable through it.
import { z } from "zod";
import type { ProductionRuntime } from "../production-runtime";

const values = z.record(z.string().max(40), z.union([z.string().max(200), z.number().finite(), z.boolean()])).refine((v) => Object.keys(v).length <= 32);

export const interactionRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ type: z.literal("wisnip:interaction-request"), id: z.int().nonnegative(), action: z.literal("set"), values }),
  z.strictObject({ type: z.literal("wisnip:interaction-request"), id: z.int().nonnegative(), action: z.literal("submit"), values: values.optional(), skip: z.boolean().optional() }),
  z.strictObject({ type: z.literal("wisnip:interaction-request"), id: z.int().nonnegative(), action: z.literal("pause") }),
  z.strictObject({ type: z.literal("wisnip:interaction-request"), id: z.int().nonnegative(), action: z.literal("play") }),
  z.strictObject({ type: z.literal("wisnip:interaction-request"), id: z.int().nonnegative(), action: z.literal("sound"), sound: z.string().min(1).max(100) }),
]);

export type InteractionRequest = z.infer<typeof interactionRequestSchema>;
export type InteractionReply = { type: "wisnip:interaction-result"; id: number; ok: boolean; error?: string };

/** At most `limit` requests per second per sandbox. */
export function requestLimiter(limit = 60) {
  let windowStart = 0;
  let count = 0;
  return (now: number) => {
    if (now - windowStart >= 1000) { windowStart = now; count = 0; }
    return ++count <= limit;
  };
}

/**
 * Applies one sandbox request. `allowPlayback` is false where production code must not drive the
 * transport (e.g. a suspended or off-screen player).
 */
export function handleInteractionRequest(runtime: ProductionRuntime, raw: unknown, options: { allowPlayback: boolean }): InteractionReply | null {
  const parsed = interactionRequestSchema.safeParse(raw);
  const id = typeof (raw as { id?: unknown })?.id === "number" ? (raw as { id: number }).id : -1;
  if (!parsed.success) return id >= 0 ? { type: "wisnip:interaction-result", id, ok: false, error: "Invalid interaction request." } : null;
  const request = parsed.data;
  const reply = (ok: boolean, error?: string): InteractionReply => ({ type: "wisnip:interaction-result", id: request.id, ok, ...(error ? { error } : {}) });
  if (!runtime.interaction) return reply(false, "This production is not an Interactive Timeline.");
  switch (request.action) {
    case "set": {
      const result = runtime.setInteractionValues(request.values, "viewer");
      return result.ok ? reply(true) : reply(false, result.error);
    }
    case "submit": {
      const result = runtime.completeCheckpoint(request.values, { skip: request.skip });
      return result.ok ? reply(true) : reply(false, result.error);
    }
    case "pause":
      if (!options.allowPlayback) return reply(false, "Playback control is unavailable.");
      runtime.pause();
      return reply(true);
    case "play":
      if (!options.allowPlayback) return reply(false, "Playback control is unavailable.");
      if (runtime.isBlocked()) return reply(false, "Complete the interaction to continue.");
      if (runtime.getLifecycle().status !== "ready") return reply(false, "The production is not ready.");
      void runtime.play({ silent: true }).catch(() => {});
      return reply(true);
    case "sound": {
      const sound = runtime.interaction.definition.sounds.find((item) => item.id === request.sound);
      if (!sound) return reply(false, `Unknown interaction sound "${request.sound}".`);
      const stop = runtime.getAudioRuntime()?.playInteractionSound(sound.audioElementId, { loop: false });
      return stop ? reply(true) : reply(false, "The sound could not be played now.");
    }
  }
}
