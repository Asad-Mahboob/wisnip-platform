import { registerVisualAssets, getAssetUrl, disposeVisualAssets } from "./binary-api";
import { presentationTokens } from "./presentation-theme";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import React, { useLayoutEffect } from "react";

import * as JSXRuntime from "react/jsx-runtime";
import * as JSXDevRuntime from "react/jsx-dev-runtime";

import { createRoot } from "react-dom/client";

import * as THREE from "three";

import {
  registerModels,
  instantiateModel,
  hasModel,
  getModelDiagnostics,
  disposeModels,
} from "./model-api";

import type {
  RegisteredVisual,
  VisualContext,
  VisualRuntimeMessage,
  VisualRuntimeResponse,
  VisualModuleRegistration,
} from "./types";

const allowedModules: Record<string, unknown> = {
  react: React,
  "react/jsx-runtime": JSXRuntime,
  "react/jsx-dev-runtime": JSXDevRuntime,
  three: THREE,
  "@wisnip/assets": Object.freeze({ getAssetUrl }),
  "@wisnip/authoring": Object.freeze({ OrbitControls, TransformControls }),

  "@wisnip/models": Object.freeze({
    instantiateModel,
    hasModel,
    getModelDiagnostics,
  }),
};

type VisualProps = VisualContext & {
  children?: React.ReactNode;
};

type VisualComponent = React.ComponentType<VisualProps>;

const registeredModules = new Map<string, VisualModuleRegistration>();

const moduleCache = new Map<string, unknown>();

const loadingModules = new Set<string>();

function loadModule(moduleId: string): unknown {
  if (moduleCache.has(moduleId)) {
    return moduleCache.get(moduleId);
  }

  if (loadingModules.has(moduleId)) {
    throw new Error(`Circular executable dependency: ${moduleId}`);
  }

  const definition = registeredModules.get(moduleId);

  if (!definition) {
    throw new Error(`Unknown visual module: ${moduleId}`);
  }

  const module: {
    exports: unknown;
  } = {
    exports: {},
  };

  function runtimeRequire(name: string): unknown {
    if (Object.prototype.hasOwnProperty.call(allowedModules, name)) {
      return allowedModules[name];
    }

    const imports = definition?.imports ?? {};

    if (Object.prototype.hasOwnProperty.call(imports, name)) {
      return loadModule(imports[name]);
    }

    throw new Error(`Unsupported runtime import: ${name}`);
  }

  loadingModules.add(moduleId);

  try {
    const execute = new Function(
      "require",
      "module",
      "exports",
      `"use strict";\n${definition.code}`,
    );

    execute(runtimeRequire, module, module.exports);

    moduleCache.set(moduleId, module.exports);

    return module.exports;
  } finally {
    loadingModules.delete(moduleId);
  }
}

function loadVisual(moduleId: string, entryPoint = "default"): VisualComponent {
  const exports = loadModule(moduleId);

  const namespace = exports as Record<string, unknown> | null | undefined;

  const exported =
    entryPoint === "default"
      ? (namespace?.default ?? exports)
      : namespace?.[entryPoint];

  const valid =
    typeof exported === "function" ||
    (typeof exported === "object" &&
      exported !== null &&
      "$$typeof" in exported);

  if (!valid) {
    throw new Error(
      `Module "${moduleId}" does not export a React component named "${entryPoint}".`,
    );
  }

  return exported as VisualComponent;
}

function send(message: VisualRuntimeResponse): void {
  window.parent.postMessage(message, "*");
}

class VisualErrorBoundary extends React.Component<
  {
    children: React.ReactNode;
  },
  {
    error: string | null;
  }
> {
  state = {
    error: null as string | null,
  };

  static getDerivedStateFromError(error: Error) {
    return {
      error: error.message,
    };
  }

  componentDidCatch(error: Error) {
    send({
      type: "wisnip:error",
      message: error.message,
    });
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            padding: 24,
            color: "#fca5a5",
            background: "#181818",
            fontFamily: "monospace",
            whiteSpace: "pre-wrap",
          }}
        >
          {this.state.error}
        </div>
      );
    }

    return this.props.children;
  }
}

const studioSelection = document.body.hasAttribute("data-wisnip-studio-selection");
let selectedVisual: string | undefined;

function VisualNode({ visual }: { visual: RegisteredVisual }) {
  const children = visual.children.map((child) => (
    <VisualNode key={child.id} visual={child} />
  ));

  const Component = visual.moduleId ? loadVisual(visual.moduleId, visual.entryPoint) : null;
  const content = Component ? <Component {...visual.context}>{children}</Component> : <>{children}</>;
  return studioSelection ? <div style={{ display: "contents" }} data-wisnip-visual-id={visual.id}
    data-wisnip-visual-selected={visual.id === selectedVisual ? "" : undefined}>{content}</div> : content;
}

function RenderAcknowledgement({
  sequence,
  startedAt,
}: {
  sequence: number;
  startedAt: number;
}) {
  useLayoutEffect(() => {
    send({
      type: "wisnip:rendered",
      sequence,
      renderTimeMs: performance.now() - startedAt,
    });
  }, [sequence, startedAt]);

  return null;
}

function getVisualSignature(visuals: RegisteredVisual[]): unknown[] {
  return visuals.map((visual) => [
    visual.id,
    visual.moduleId,
    visual.entryPoint,
    getVisualSignature(visual.children),
  ]);
}

function collectModule(moduleId: string, active: Set<string>): void {
  if (active.has(moduleId)) return;

  active.add(moduleId);

  const module = registeredModules.get(moduleId);

  if (!module) return;

  for (const dependency of Object.values(module.imports ?? {})) {
    collectModule(dependency, active);
  }
}

function collectActiveModules(
  visuals: RegisteredVisual[],
  active: Set<string>,
): void {
  for (const visual of visuals) {
    if (visual.moduleId) {
      collectModule(visual.moduleId, active);
    }

    collectActiveModules(visual.children, active);
  }
}

const container = document.getElementById("root");

if (!container) {
  throw new Error("Visual runtime root is missing.");
}

const root = createRoot(container);
const fitWidth = document.body.hasAttribute("data-wisnip-fit-width");

if (fitWidth) {
  const canvasRoot = container;
  let frame = 0;
  let lastHeight = 0;
  let canvas: Element | null = null;
  let measuredChildren = new Set<Element>();
  const resize = new ResizeObserver(scheduleMeasurement);

  function scheduleMeasurement() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const current = canvasRoot.firstElementChild;
      if (!(current instanceof HTMLElement)) return;
      if (current !== canvas) {
        resize.disconnect();
        resize.observe(current);
        canvas = current;
        measuredChildren = new Set();
      }
      const children = new Set(current.children);
      for (const child of measuredChildren) if (!children.has(child)) resize.unobserve(child);
      for (const child of children) if (!measuredChildren.has(child)) resize.observe(child);
      measuredChildren = children;
      const height = current.scrollHeight;
      if (height > 0 && height !== lastHeight) {
        lastHeight = height;
        window.parent.postMessage({ type: "wisnip:content-height", height }, "*");
      }
    });
  }

  const mutations = new MutationObserver(scheduleMeasurement);
  mutations.observe(container, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener("pagehide", () => {
    mutations.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
  }, { once: true });
}

let disposed = false;
const themeRoot = document.documentElement.hasAttribute("data-wisnip-inherited-theme") ? document.documentElement : null;

let modelStatus: "idle" | "loading" | "ready" | "error" = "idle";

function handleMessage(event: MessageEvent<VisualRuntimeMessage>): void {
  if (event.source !== window.parent || disposed) {
    return;
  }

  const message = event.data;

  if (message?.type === "wisnip:presentation-theme" && themeRoot) {
    const { scheme, surface, tokens } = message.theme;
    themeRoot.style.setProperty("--wisnip-runtime-scheme", scheme === "dark" ? "dark" : "light");
    if (CSS.supports("color", surface)) themeRoot.style.setProperty("--wisnip-runtime-surface", surface);
    for (const token of presentationTokens) {
      const value = tokens[token];
      if (CSS.supports("color", value)) themeRoot.style.setProperty(token, value);
    }
    return;
  }

  if (message?.type === "wisnip:studio-selection" && studioSelection) {
    selectedVisual = message.id;
    document.getElementById("root")?.querySelectorAll<HTMLElement>("[data-wisnip-visual-id]").forEach(node =>
      node.toggleAttribute("data-wisnip-visual-selected", node.dataset.wisnipVisualId === selectedVisual));
    return;
  }

  if (message?.type === "wisnip:dispose") {
    disposed = true;

    try {
      root.unmount();
    } finally {
      disposeModels();
      disposeVisualAssets();

      registeredModules.clear();
      moduleCache.clear();
      loadingModules.clear();

      window.removeEventListener("message", handleMessage);
    }

    return;
  }

  if (message?.type === "wisnip:register-models") {
    if (modelStatus !== "idle") {
      send({
        type: "wisnip:models-error",
        message: "Models have already been registered.",
      });

      return;
    }

    modelStatus = "loading";

    void registerModels(message.payload)
      .then(() => {
        if (!disposed) registerVisualAssets(message.payload.assets ?? [], message.payload.aliases);
        if (disposed) return;

        modelStatus = "ready";

        send({
          type: "wisnip:models-ready",
          diagnostics: getModelDiagnostics(),
        });
      })
      .catch((error: unknown) => {
        if (disposed) return;

        modelStatus = "error";

        disposeModels();
      disposeVisualAssets();

        send({
          type: "wisnip:models-error",
          message: error instanceof Error ? error.message : String(error),
        });
      });

    return;
  }

  if (message?.type === "wisnip:register") {
    for (const module of message.modules) {
      registeredModules.set(module.id, module);
    }

    return;
  }

  if (message?.type !== "wisnip:render") {
    return;
  }

  const startedAt = performance.now();

  const { sequence, width, height, visuals } = message.payload;

  try {
    if (modelStatus === "loading" || modelStatus === "error") {
      throw new Error("Visual models are not ready.");
    }

    const active = new Set<string>();

    collectActiveModules(visuals, active);

    for (const moduleId of moduleCache.keys()) {
      if (!active.has(moduleId)) {
        moduleCache.delete(moduleId);
      }
    }

    const boundaryKey = JSON.stringify(getVisualSignature(visuals));

    root.render(
      <div
        style={{
          position: "relative",
          width,
          height,
          overflow: fitWidth ? "visible" : "hidden",
          background: "transparent",
        }}
      >
        <VisualErrorBoundary key={boundaryKey}>
          {visuals.map((visual) => (
            <VisualNode key={visual.id} visual={visual} />
          ))}
        </VisualErrorBoundary>

        <RenderAcknowledgement sequence={sequence} startedAt={startedAt} />
      </div>,
    );
  } catch (error) {
    send({
      type: "wisnip:error",
      message: error instanceof Error ? error.message : String(error),
    });

    send({
      type: "wisnip:rendered",
      sequence,
      renderTimeMs: performance.now() - startedAt,
    });
  }
}

window.addEventListener("message", handleMessage);
if (studioSelection) {
  document.addEventListener("click", event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const id = event.target.closest<HTMLElement>("[data-wisnip-visual-id]")?.dataset.wisnipVisualId;
    if (id) send({ type: "wisnip:studio-select", id });
  }, { capture: true });
}

window.addEventListener("error", (event) => {
  send({
    type: "wisnip:error",
    message: event.message || "Visual execution failed.",
  });
});

window.addEventListener("unhandledrejection", (event) => {
  send({
    type: "wisnip:error",
    message: String(event.reason),
  });
});

send({
  type: "wisnip:ready",
});

window.addEventListener("click", (event) => {
  if (!document.body.hasAttribute("data-wisnip-public-interactions")) return;
  if (event.isTrusted) window.parent.postMessage({ type: "wisnip:exploration-gesture" }, "*");
  const target = event.target instanceof Element ? event.target : null;
  const term = target?.closest("[data-library-id]");
  const libraryId = term?.getAttribute("data-library-id");
  if (libraryId && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(libraryId)) {
    event.preventDefault();
    window.parent.postMessage({ type: "wisnip:library", id: libraryId }, "*");
    return;
  }
  if (!target || event.defaultPrevented || target.closest(
    'button,a,input,textarea,select,label,summary,[contenteditable],[role="button"],[role="slider"],[data-wisnip-interactive]'
  )) return;
  window.parent.postMessage({ type: "wisnip:surface-tap", canvas: !!target.closest("canvas") }, "*");
});
