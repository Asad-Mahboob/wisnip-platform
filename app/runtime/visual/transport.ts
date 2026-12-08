import type {
  CompiledVisual,
  RegisteredVisual,
  VisualRenderRequest,
  VisualRuntimeMessage,
  VisualModuleRegistration,
} from "./types";

export type TransportMetrics = {
  submittedFrames: number;

  renderedFrames: number;

  replacedFrames: number;

  registeredModules: number;

  lastRenderTimeMs: number;

  lastRoundTripMs: number;

  inFlight: boolean;
};

type SendMessage = (message: VisualRuntimeMessage) => void;

export class VisualTransport {
  private readonly send: SendMessage;

  private modules = new Map<string, string>();

  private resourceModules = new Map<string, string>();

  private nextModuleId = 1;

  private nextSequence = 1;

  private pending: { request: VisualRenderRequest; frame?: number } | null = null;

  private active: {
    sequence: number;

    sentAt: number;
    frame?: number;
  } | null = null;

  private disposed = false;

  private metrics: TransportMetrics = {
    submittedFrames: 0,

    renderedFrames: 0,

    replacedFrames: 0,

    registeredModules: 0,

    lastRenderTimeMs: 0,

    lastRoundTripMs: 0,

    inFlight: false,
  };

  constructor(send: SendMessage) {
    this.send = send;
  }

  private registerResources(
    modules: VisualModuleRegistration[],

    registrations: VisualModuleRegistration[],
    additions: string[],
  ): void {
    for (const module of modules) {
      const signature = JSON.stringify([module.code, module.imports ?? {}]);

      const existing = this.resourceModules.get(module.id);

      if (existing !== undefined) {
        if (existing !== signature) {
          throw new Error(
            `Resource module "${module.id}" changed without a new revision.`,
          );
        }

        continue;
      }

      this.resourceModules.set(
        module.id,

        signature,
      );

      additions.push(module.id);
      registrations.push(module);

      this.metrics.registeredModules++;
    }
  }

  private resolveVisual(
    visual: CompiledVisual,

    registrations: VisualModuleRegistration[],

    imports: Record<string, string>,
    importSignature: string,
    additions: string[],
  ): RegisteredVisual {
    let moduleId: string | null = null;

    if (visual.resourceModuleId) {
      if (!this.resourceModules.has(visual.resourceModuleId)) {
        throw new Error(
          `Unregistered resource module: ${visual.resourceModuleId}`,
        );
      }

      moduleId = visual.resourceModuleId;
    } else if (visual.code) {
      const signature = importSignature + "\0" + visual.code;

      const existing = this.modules.get(signature);

      if (existing) {
        moduleId = existing;
      } else {
        moduleId = `module-${this.nextModuleId++}`;

        this.modules.set(
          signature,

          moduleId,
        );

        additions.push(signature);
        registrations.push({
          id: moduleId,

          code: visual.code,

          imports,
        });

        this.metrics.registeredModules++;
      }
    }

    return {
      id: visual.id,

      moduleId,

      entryPoint: visual.entryPoint,

      context: visual.context,

      children: visual.children.map((child) =>
        this.resolveVisual(
          child,

          registrations,

          imports,
          importSignature,
          additions,
        ),
      ),
    };
  }

  submit(request: VisualRenderRequest, frame?: number): void {
    if (this.disposed) return;

    this.metrics.submittedFrames++;

    if (this.pending) {
      this.metrics.replacedFrames++;
    }

    this.pending = { request, frame };

    this.flush();
  }

  private flush(): void {
    if (this.disposed || this.active || !this.pending) {
      return;
    }

    const { request, frame } = this.pending;

    this.pending = null;

    const registrations: VisualModuleRegistration[] = [];

    const addedModules: string[] = [];
    const addedResources: string[] = [];
    const imports = request.imports ?? {};
    const importSignature = JSON.stringify(imports);

    const previousCount = this.metrics.registeredModules;

    let visuals: RegisteredVisual[];

    try {
      this.registerResources(
        request.modules ?? [],
        registrations,
        addedResources,
      );

      visuals = request.visuals.map((visual) =>
        this.resolveVisual(
          visual,

          registrations,

          imports,
          importSignature,
          addedModules,
        ),
      );

      if (registrations.length > 0) {
        this.send({
          type: "wisnip:register",

          modules: registrations,
        });
      }
    } catch (error) {
      for (const id of addedModules) this.modules.delete(id);
      for (const id of addedResources) this.resourceModules.delete(id);

      this.metrics.registeredModules = previousCount;

      throw error;
    }

    const sequence = this.nextSequence++;

    this.active = {
      sequence,

      sentAt: performance.now(),
      frame,
    };

    this.metrics.inFlight = true;

    try {
      this.send({
        type: "wisnip:render",

        payload: {
          sequence,

          width: request.width,

          height: request.height,

          visuals,

          displayScale: request.displayScale,
        },
      });
    } catch (error) {
      this.active = null;

      this.metrics.inFlight = false;

      throw error;
    }
  }

  getFrameForSequence(sequence: number): number | undefined {
    return this.active?.sequence === sequence ? this.active.frame : undefined;
  }

  acknowledge(
    sequence: number,

    renderTimeMs: number,
  ): boolean {
    if (this.disposed || !this.active || this.active.sequence !== sequence) {
      return false;
    }

    this.metrics.renderedFrames++;

    this.metrics.lastRenderTimeMs = renderTimeMs;

    this.metrics.lastRoundTripMs = performance.now() - this.active.sentAt;

    this.active = null;

    this.metrics.inFlight = false;

    this.flush();

    return true;
  }

  getMetrics(): TransportMetrics {
    return {
      ...this.metrics,
    };
  }

  dispose(): void {
    if (this.disposed) return;

    this.disposed = true;

    this.pending = null;

    this.active = null;

    this.modules.clear();

    this.resourceModules.clear();

    this.metrics.inFlight = false;
  }
}
