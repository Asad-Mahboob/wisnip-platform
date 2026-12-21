import type { ClockDriver } from "../runtime/clock";
import { visualRuntimeUrl } from "../runtime/visual/runtime-url";
import {
  createSandboxDocument,
  type InlineRuntime,
} from "../runtime/visual/sandbox-document";
import { playbackDiagnostic } from "./playback-diagnostics";
import { rawJson, readText, type RawJson } from "./playback-request";

type Movable = HTMLElement & {
  moveBefore(node: Node, reference: Node | null): void;
};

declare const __WISNIP_VISUAL_RUNTIME_HASH__: string;

function createFrame(source: Promise<InlineRuntime | undefined>) {
  const frame = document.createElement("iframe");
  frame.title = "Wisnip production preview";
  frame.setAttribute("sandbox", "allow-scripts");
  void source.then((runtime) => {
    if (frame.isConnected)
      frame.srcdoc = createSandboxDocument(location.origin, runtime, true);
  });
  frame.style.cssText = "display:block;border:0;width:100%;height:100%";
  return frame;
}

/** One active clock and one clean standby realm. Never recycle an authored Window. */
export class FlowHost {
  // The feed measures the same full-bleed slot for its overlay insets.
  // Seed the first preview render without a synchronous layout during mount.
  initialBox?: { width: number; height: number };

  private download?: AbortController;
  private source?: Promise<InlineRuntime | undefined>;
  private verified?: InlineRuntime;

  // Opaque srcdoc frames can have separate network cache partitions. Only
  // trust the exact emitted build bytes, never text supplied by a publication.
  private bootstrap() {
    if (this.source) return this.source;
    const sha256 =
      typeof __WISNIP_VISUAL_RUNTIME_HASH__ === "string"
        ? __WISNIP_VISUAL_RUNTIME_HASH__
        : "";
    if (!sha256) return Promise.resolve(undefined);
    const download = (this.download = new AbortController());
    return (this.source = fetch(visualRuntimeUrl, {
      priority: "high",
      integrity: "sha256-" + sha256,
      signal: AbortSignal.any([download.signal, AbortSignal.timeout(8000)]),
    })
      .then((response) => (response.ok ? response.text() : ""))
      .then((source) => {
        if (!source || download.signal.aborted || /<\/script|\r/i.test(source))
          return;
        return (this.verified = { source, sha256 });
      })
      .catch(() => undefined));
  }

  get runtimeSource() {
    return this.verified;
  }

  private standby?: {
    frame: HTMLIFrameElement;
    ready?: MessageEvent;
    stop(): void;
  };
  private current?: HTMLIFrameElement;
  private upcoming?: {
    url: string;
    controller: AbortController;
    /** The definition unparsed; the validation worker parses it. */
    result: Promise<RawJson | null>;
  };
  private tick?: number;
  private generation = 0;
  private warming?: ReturnType<typeof setTimeout>;

  activate(): ClockDriver {
    this.stopClock();
    const generation = this.generation;
    return {
      now: () => performance.now(),
      request: (callback) => {
        if (generation !== this.generation) return -1;
        return (this.tick = requestAnimationFrame((time) => {
          if (generation === this.generation) callback(time);
        }));
      },
      cancel: (handle) => {
        if (generation === this.generation) cancelAnimationFrame(handle);
      },
    };
  }

  private stopClock() {
    this.generation++;
    if (this.tick !== undefined) cancelAnimationFrame(this.tick);
    this.tick = undefined;
  }

  warm() {
    const source = this.bootstrap();
    if (
      this.standby ||
      this.warming !== undefined ||
      !("moveBefore" in document.body) ||
      document.hidden
    )
      return;
    // Inserting a frame initializes a window synchronously. Callers run inside
    // React's effect flush, so give that work a task of its own.
    this.warming = setTimeout(() => {
      this.warming = undefined;
      if (!this.standby && !document.hidden) this.createStandby(source);
    }, 0);
  }

  private createStandby(source: Promise<InlineRuntime | undefined>) {
    const frame = createFrame(source);
    frame.hidden = true;
    frame.style.display = "none";
    const stop = () => window.removeEventListener("message", capture);
    const capture = (event: MessageEvent) => {
      if (
        event.origin !== "null" ||
        event.source !== frame.contentWindow ||
        this.standby?.frame !== frame
      )
        return;
      if (event.data?.type === "wisnip:ready") {
        this.standby.ready = event;
        stop();
      }
    };
    this.standby = { frame, stop };
    window.addEventListener("message", capture);
    document.body.append(frame);
  }

  attach(target: HTMLElement, width: number, height: number) {
    clearTimeout(this.warming);
    this.warming = undefined;
    this.current?.remove();
    const spare = this.standby;
    this.standby = undefined;
    spare?.stop();
    const frame = (this.current =
      spare?.frame ?? createFrame(this.bootstrap()));
    frame.width = String(width);
    frame.height = String(height);
    if (spare) (target as Movable).moveBefore(frame, null);
    else target.append(frame);
    frame.hidden = false;
    frame.style.display = "block";
    playbackDiagnostic("sandbox-attached", {
      warm: !!spare?.ready,
      generation: this.generation,
    });
    return {
      frame,
      ready: spare?.ready,
      release: () => {
        frame.remove();
        if (this.current === frame) this.current = undefined;
      },
    };
  }

  prepare(url: string, priority: RequestPriority = "low") {
    if (this.upcoming?.url === url) return;
    this.cancelPreparation();
    const controller = new AbortController();
    const result = readText(url, controller.signal, priority).then(rawJson,
      () => null,
    );
    this.upcoming = { url, controller, result };
  }

  cancelPreparation() {
    this.upcoming?.controller.abort();
    this.upcoming = undefined;
  }

  take(url: string, signal: AbortSignal) {
    const pending = this.upcoming;
    if (pending?.url !== url) {
      this.cancelPreparation();
      return;
    }
    this.upcoming = undefined;
    const abort = () => pending.controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    return pending.result.finally(() =>
      signal.removeEventListener("abort", abort),
    );
  }

  dispose() {
    clearTimeout(this.warming);
    this.warming = undefined;
    this.download?.abort();
    this.source = this.verified = undefined;
    this.stopClock();
    this.cancelPreparation();
    this.standby?.stop();
    this.standby?.frame.remove();
    this.standby = undefined;
    this.current?.remove();
    this.current = undefined;
  }
}
