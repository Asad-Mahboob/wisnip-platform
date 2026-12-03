import { z } from "zod";
import type { AudioElement } from "../../../production";

export const NARRATION_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const narrationSettingsSchema = z.strictObject({
  text: z.string().trim().min(1).max(20_000),
  voice: z.string().min(1).max(80),
  language: z.literal("en"),
  speed: z.number().min(0.25).max(4),
});
export type NarrationSettings = z.infer<typeof narrationSettingsSchema>;

export function narrationSettings(element: AudioElement): NarrationSettings {
  if (element.source.type !== "narration") throw new Error("Select a narration clip.");
  const { text, voice, language } = element.source;
  return narrationSettingsSchema.parse({
    text, voice, language, speed: typeof element.properties.speed === "number" ? element.properties.speed : 1,
  });
}

export async function narrationKey(settings: NarrationSettings): Promise<string> {
  const descriptor = JSON.stringify([
    NARRATION_MODEL_ID, "kokoro-js@1.2.1", "opus-64k-v1",
    settings.text.trim(), settings.voice, settings.language, settings.speed,
  ]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(descriptor));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function narrationResourceId(key: string): string {
  return [key.slice(0, 8), key.slice(8, 12), "5" + key.slice(13, 16),
    "8" + key.slice(17, 20), key.slice(20, 32)].join("-");
}
