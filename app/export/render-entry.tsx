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

export type RenderInput = {
  production: Production;
  resources: Resource[];
  assetUrls: Record<string, string>;
  subtitles: string | null;
  inlineRuntime: { source: string; sha256: string };
};

declare global {
  interface Window {
    wisnipRenderer?: {
      open(input: RenderInput): Promise<void>;
      frame(frame: number): Promise<void>;
      audio(start: number, duration: number): Promise<void>;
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
    <VisualPreview runtime={runtime} resources={resources ?? undefined} fixedQuality inlineRuntime={input.inlineRuntime}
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
  async open({ production, resources, assetUrls, subtitles, inlineRuntime }) {
    input = { production, resources, assetUrls, subtitles, inlineRuntime };
    const visualProduction = structuredClone(production);
    for (const scene of visualProduction.scenes) scene.audio = [];
    runtime = new ProductionRuntime(visualProduction, undefined, { requireVisual: true });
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
  async frame(frame) {
    if (failure) throw failure;
    if (frame !== rendered) {
      await new Promise<void>((resolve, reject) => {
        waiter = { frame, resolve, reject };
        runtime.seekFrame(frame);
      });
    }
    await paint();
    if (failure) throw failure;
  },
};
