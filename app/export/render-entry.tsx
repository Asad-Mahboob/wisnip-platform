import { renderOfflineAudio } from "./offline-audio";
import { PreparedResources, type AssetUrlResolver } from "../resources";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useState } from "react";
import type { Production } from "../production";
import { ProductionRuntime } from "../runtime/production-runtime";
import { VisualPreview } from "../runtime/visual/visual-preview";
import { subtitleStyle } from "../studio/subtitle-designer";
import type { Resource } from "../resources/types";
import type { InteractionPolicy, InteractionView } from "../runtime/interaction/controller";

/** Host-side Interactive Timeline commands for bounded AI execution (never exposed to production code). */
export type RendererInteractionCommand =
  | { op: "policy"; value: InteractionPolicy }
  | { op: "set"; values: Record<string, unknown> }
  | { op: "complete"; skip?: boolean }
  | { op: "advance"; seconds: number }
  | { op: "reset" }
  | { op: "view" };
export type RendererInteractionResult = { ok: boolean; error?: string; frame: number; blocked: boolean; sceneId: string | null; view: InteractionView | null };

export type RenderInput = {
  production: Production;
  resources: Resource[];
  assetUrls: Record<string, string>;
  subtitles: string | null;
  inlineRuntime: { source: string; sha256: string };
  extensionSources?: Record<string, string>;
};

declare global {
  interface Window {
    wisnipRenderer?: {
      open(input: RenderInput): Promise<void>;
      frame(frame: number): Promise<void>;
      audio(start: number, duration: number): Promise<void>;
      interaction(command: RendererInteractionCommand): Promise<RendererInteractionResult>;
      /** Waits until the current clock frame (and interaction state) has been rendered and painted. */
      settle(): Promise<number>;
    };
  }
}

let runtime: ProductionRuntime;
let input: RenderInput;
let root: ReturnType<typeof createRoot>;
let rendered = -1;
let waiter: { frame: number; resolve: () => void; reject: (error: Error) => void } | undefined;
let failure: Error | undefined;
const paint = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

const resolveAsset: AssetUrlResolver = async (_source, resource) => {
  const url = input.assetUrls[resource.revisionId];
  if (!url) throw new Error("The exported asset revision is unavailable.");
  return url;
};

function View({ resources, language }: {
  resources: PreparedResources | null;
  language: string | null;
}) {
  const [frame, setFrame] = useState(-1);
  const snapshot = runtime.getSnapshot();
  return <>
    <VisualPreview runtime={runtime} resources={resources ?? undefined} fixedQuality inlineRuntime={input.inlineRuntime} extensionSources={input.extensionSources}
      resolveAssetUrl={resolveAsset}
      onFrameRendered={(value) => {
        flushSync(() => setFrame(value));
        rendered = value;
        if (waiter?.frame === value) {
          waiter.resolve();
          waiter = undefined;
        }
      }} />
    {frame === snapshot.clock.frame && language && snapshot.subtitles.filter((cue) => cue.language === language)
      .map(({ cue, trackId }) => {
        const style = snapshot.scene?.scene.subtitles.find((track) => track.id === trackId)?.style ?? {};
        return <div key={trackId + ":" + cue.id} style={{
          position: "absolute", left: 0, right: 0, textAlign: "center",
          bottom: `${Math.max(0, Math.min(90, Number(style.bottom ?? 7)))}%`,
        }}><span style={subtitleStyle(style)}>{cue.text}</span></div>;
      })}
  </>;
}

window.wisnipRenderer = {
  async open({ production, resources, assetUrls, subtitles, inlineRuntime, extensionSources }) {
    input = { production, resources, assetUrls, subtitles, inlineRuntime, extensionSources };
    const visualProduction = structuredClone(production);
    for (const scene of visualProduction.scenes) scene.audio = [];
    // Frame capture and export address the document's linear frames, so the author policy (every scene
    // eligible, no blocking) is the default; bounded AI execution switches to viewer or canonical.
    runtime = new ProductionRuntime(visualProduction, undefined, { requireVisual: true, interactionPolicy: "author" });
    runtime.quality.setMode("ultra");
    runtime.attachResources({ provider: async ({ resourceId, revisionId }) =>
      resources.find(({ id, revisionId: revision }) => id === resourceId && revision === revisionId) });
    runtime.subscribeLifecycle(({ status, error }) => {
      if (status === "error") {
        failure = new Error(error ?? "Visual rendering failed.");
        waiter?.reject(failure);
        waiter = undefined;
      }
    });
    await runtime.prepare();
    root = createRoot(document.getElementById("root")!);
    root.render(<View resources={runtime.getPreparedResources()} language={subtitles} />);
  },
  async audio(start, duration) {
    await renderOfflineAudio(input.production, runtime.getPreparedResources() ?? new PreparedResources([]), input.assetUrls, start, duration);
  },
  async interaction(command) {
    const result = (ok: boolean, error?: string): RendererInteractionResult => {
      const snapshot = runtime.getSnapshot();
      return { ok, ...(error && { error }), frame: snapshot.clock.frame, blocked: runtime.isBlocked(),
        sceneId: snapshot.scene?.scene.id ?? null, view: snapshot.interaction };
    };
    // Observing and simulated playback work for every production; only state and checkpoint commands need a definition.
    if (command.op === "view") return result(true);
    if (command.op === "advance") { runtime.advance(Math.max(0, Math.min(600, command.seconds))); return result(true); }
    if (!runtime.interaction) return result(false, "This production has no Interactive Timeline (set one with set_interaction first).");
    switch (command.op) {
      case "policy": runtime.setInteractionPolicy(command.value); return result(true);
      case "set": { const outcome = runtime.setInteractionValues(command.values, "author"); return result(outcome.ok, outcome.ok ? undefined : outcome.error); }
      case "complete": { const outcome = runtime.completeCheckpoint(undefined, { skip: command.skip }); return result(outcome.ok, outcome.ok ? undefined : outcome.error); }
      case "reset": runtime.interaction.reset(); runtime.seekFrame(0); return result(true);
      default: return result(true);
    }
  },
  async settle() {
    if (failure) throw failure;
    const frame = runtime.getSnapshot().clock.frame;
    if (frame !== rendered) {
      await new Promise<void>((resolve, reject) => {
        waiter = { frame, resolve, reject };
        setTimeout(() => { if (waiter?.frame === frame && rendered !== frame) runtime.seekFrame(frame); }, 50);
      });
    }
    await paint();
    await paint();
    if (failure) throw failure;
    return runtime.getSnapshot().clock.frame;
  },
  async frame(frame) {
    if (failure) throw failure;
    if (frame !== rendered) {
      await new Promise<void>((resolve, reject) => {
        waiter = { frame, resolve, reject };
        runtime.seekFrame(frame);
        // Under the viewer policy a seek can be clamped to a waiting checkpoint or redirected past a
        // skipped branch: wait for the frame the runtime actually landed on.
        const actual = runtime.getSnapshot().clock.frame;
        if (actual !== frame) {
          if (actual === rendered) { waiter = undefined; resolve(); }
          else waiter.frame = actual;
        }
      });
    }
    await paint();
    if (failure) throw failure;
  },
};
