import { describe, expect, it } from "vitest";
import { analyzeInteraction, createAudio, createProduction, createScene, validateProduction, type Production } from "../app/production";
import { ProductionRuntime, type ClockDriver } from "../app/runtime";
import { InteractionController } from "../app/runtime/interaction/controller";
import { buildAudioTimeline } from "../app/runtime/audio/timeline";

function driver() {
  let time = 0;
  let id = 1;
  const callbacks = new Map<number, (t: number) => void>();
  const value: ClockDriver = { now: () => time, request(cb) { callbacks.set(id, cb); return id++; }, cancel(handle) { callbacks.delete(handle); } };
  return {
    driver: value,
    advance(ms: number, steps = 1) {
      for (let i = 0; i < steps; i++) {
        time += ms / steps;
        for (const [key, cb] of [...callbacks]) { callbacks.delete(key); cb(time); }
      }
    },
  };
}

/**
 * Gravity film (30 fps):
 *   intro (60f, region lets the viewer change g while playing) → experiment (90f, checkpoint at 30 needs
 *   a drop) → heavy (60f, only when g > 15) → light (60f, only when g <= 15) → ending (60f).
 * The experiment's outcome records the regime (derived state) used by the ending.
 */
function gravityFilm(): Production {
  const production = createProduction("Gravity", { width: 640, height: 360, fps: 30, mode: "hybrid" });
  const ids = ["intro", "experiment", "heavy", "light", "ending"];
  production.scenes = ids.map((id) => ({ ...createScene(id, id === "experiment" ? 90 : 60), id }));
  production.interaction = {
    version: 1,
    variables: [
      { key: "g", label: "Gravity (m/s²)", type: "number", default: 9.8, min: 1, max: 30, step: 0.1, viewer: true },
      { key: "dropped", label: "Dropped", type: "boolean", default: false, viewer: true },
      { key: "regime", label: "Regime", type: "choice", options: ["unknown", "heavy", "light"], default: "unknown", viewer: false },
    ],
    checkpoints: [{
      id: "drop", label: "Drop the ball", sceneId: "experiment", frame: 30, prompt: "Choose g and drop the ball.",
      require: { key: "dropped", op: "eq", value: true }, requireMessage: "Drop the ball first.",
      outcomes: [
        { id: "heavy", label: "Strong gravity", when: { key: "g", op: "gt", value: 15 }, set: { regime: "heavy" } },
        { id: "light", label: "Weak gravity", set: { regime: "light" } },
      ],
    }],
    regions: [{ id: "tilt", label: "Adjust gravity", sceneId: "intro", startFrame: 0, durationInFrames: 60, keys: ["g"] }],
    routes: [
      { sceneId: "heavy", when: { key: "regime", op: "eq", value: "heavy" } },
      { sceneId: "light", when: { key: "regime", op: "eq", value: "light" } },
    ],
    sounds: [],
  };
  return production;
}

const ready = async (runtime: ProductionRuntime) => { await runtime.prepare(); return runtime; };

describe("Interactive Timeline schema", () => {
  it("accepts a valid definition and keeps old productions valid", () => {
    expect(validateProduction(gravityFilm()).success).toBe(true);
    const legacy = createProduction("Old hybrid", { mode: "hybrid" });
    expect(validateProduction(legacy).success).toBe(true);
  });

  it("rejects broken references, backward jumps and non-hybrid modes", () => {
    const film = gravityFilm();
    film.interaction!.checkpoints[0].outcomes[0].goto = "intro";
    film.interaction!.routes.push({ sceneId: "nope", when: { key: "missing", op: "eq", value: 1 } });
    film.interaction!.checkpoints[0].frame = 500;
    const result = validateProduction(film);
    expect(result.success).toBe(false);
    const messages = !result.success ? result.issues.map((i) => i.message).join("\n") : "";
    expect(messages).toMatch(/only jump forward/);
    expect(messages).toMatch(/Unknown scene: nope/);
    expect(messages).toMatch(/Unknown variable in condition: missing/);
    expect(messages).toMatch(/outside its scene/);
    const timeline = gravityFilm();
    timeline.settings.mode = "timeline";
    expect(validateProduction(timeline).success).toBe(false);
  });

  it("requires interaction sounds to be excluded from timeline playback", () => {
    const film = gravityFilm();
    const hum = createAudio({ type: "code", code: { language: "javascript", source: "export default () => 0" } }, "Hum", "ambience", 60);
    film.scenes[1].audio.push(hum);
    film.interaction!.sounds.push({ id: "hum", audioElementId: hum.id });
    expect(validateProduction(film).success).toBe(false);
    hum.properties.interactionOnly = true;
    expect(validateProduction(film).success).toBe(true);
    expect(buildAudioTimeline(film).some((clip) => clip.id === hum.id)).toBe(false);
  });

  it("analyses reachability: both branches reachable, unreachable scenes and dead outcomes flagged", () => {
    const film = gravityFilm();
    const analysis = analyzeInteraction(film);
    expect(analysis.reachable.scenes.sort()).toEqual(["ending", "experiment", "heavy", "intro", "light"]);
    expect(analysis.warnings).toEqual([]);
    film.interaction!.checkpoints[0].outcomes.unshift({ id: "always", label: "Always", set: { regime: "light" } });
    const dead = analyzeInteraction(film);
    expect(dead.warnings.join("\n")).toMatch(/Outcome "Strong gravity".*never matches/);
    expect(dead.warnings.join("\n")).toMatch(/Scene "heavy" is unreachable/);
  });

  it("warns when narration would be cut by a checkpoint", () => {
    const film = gravityFilm();
    film.scenes[1].audio.push(createAudio({ type: "narration", text: "Now drop it.", language: "en", voice: "af_heart" }, "N", "narration", 60));
    expect(analyzeInteraction(film).warnings.join("\n")).toMatch(/spans checkpoint/);
  });
});

describe("Interaction controller", () => {
  it("validates viewer writes against checkpoints, regions and types", () => {
    const film = gravityFilm();
    const controller = new InteractionController(film);
    expect(controller.set({ g: 20 }, 10).ok).toBe(true); // intro region lists g
    expect(controller.set({ dropped: true }, 10)).toMatchObject({ ok: false }); // not in region
    expect(controller.set({ g: 99 }, 10)).toMatchObject({ ok: false, error: expect.stringMatching(/at most 30/) });
    expect(controller.set({ regime: "heavy" }, 90)).toMatchObject({ ok: false, error: expect.stringMatching(/not viewer-writable/) });
    expect(controller.set({ g: 3 }, 61)).toMatchObject({ ok: false }); // outside region, not blocked
    expect(controller.set({ regime: "heavy" }, 61, "author").ok).toBe(true);
  });

  it("rejects incompatible saved sessions and restores valid ones", () => {
    const film = gravityFilm();
    const a = new InteractionController(film);
    expect(a.blockedAt(90)).not.toBeNull();
    expect(a.complete(90, { dropped: true, g: 20 }).ok).toBe(true);
    const session = a.serialize();
    const b = new InteractionController(film);
    expect(b.restore(session)).toBe(true);
    expect(b.outcomes()).toEqual({ drop: "heavy" });
    expect(b.getState()).toMatchObject({ regime: "heavy", g: 20 });
    const changed = gravityFilm();
    changed.interaction!.checkpoints[0].frame = 31;
    expect(new InteractionController(changed).restore(session)).toBe(false);
    expect(b.restore({ ...session, completions: [{ checkpointId: "drop", outcome: "forged" }] })).toBe(false);
  });

  it("changes the view version when blocking or the active region changes, not only when state changes", () => {
    // Regression: hosts forward the view to the sandbox only on a version change; blocking is derived from
    // the position, so a production never learned that its checkpoint was waiting.
    const controller = new InteractionController(gravityFilm());
    const inRegion = controller.view(10).version;
    const between = controller.view(70).version;
    const blocked = controller.view(90);
    expect(between).not.toBe(inRegion);
    expect(blocked.checkpoint?.id).toBe("drop");
    expect(blocked.version).not.toBe(between);
    expect(controller.view(90).version).toBe(blocked.version); // stable while nothing changes
  });
});

describe("Interactive Timeline runtime", () => {
  it("pauses exactly at a checkpoint, silences narration, keeps the intent and resumes on completion", async () => {
    const clock = driver();
    const runtime = await ready(new ProductionRuntime(gravityFilm(), clock.driver));
    await runtime.play({ silent: true });
    clock.advance(4000, 40); // would reach 120 frames; the checkpoint is at global frame 90
    let snapshot = runtime.getSnapshot();
    expect(snapshot.clock.frame).toBe(90);
    expect(snapshot.clock.status).toBe("paused");
    expect(snapshot.interaction?.checkpoint).toMatchObject({ id: "drop", ready: false });
    await runtime.play({ silent: true }); // ignored while blocked, intent kept
    expect(runtime.getSnapshot().clock.status).toBe("paused");
    expect(runtime.completeCheckpoint()).toMatchObject({ ok: false, error: "Drop the ball first." });
    expect(runtime.setInteractionValues({ dropped: true, g: 22 }).ok).toBe(true);
    expect(runtime.getSnapshot().interaction?.checkpoint?.ready).toBe(true);
    expect(runtime.completeCheckpoint()).toMatchObject({ ok: true, outcome: "heavy" });
    await Promise.resolve(); await Promise.resolve();
    expect(runtime.getSnapshot().clock.status).toBe("playing");
    clock.advance(3000, 30); // into the branch region: "heavy" plays, "light" is skipped
    snapshot = runtime.getSnapshot();
    expect(["heavy", "ending"]).toContain(snapshot.scene?.scene.id);
    clock.advance(3000, 30);
    expect(runtime.getSnapshot().scene?.scene.id).toBe("ending");
    expect(runtime.getSnapshot().interaction?.state.regime).toBe("heavy");
    runtime.dispose();
  });

  it("clamps forward seeks to the incomplete checkpoint and reopens it when seeking back", async () => {
    const runtime = await ready(new ProductionRuntime(gravityFilm(), driver().driver));
    runtime.seek(8); // beyond the checkpoint
    expect(runtime.getSnapshot().clock.frame).toBe(90);
    expect(runtime.isBlocked()).toBe(true);
    runtime.setInteractionValues({ dropped: true, g: 5 });
    expect(runtime.completeCheckpoint()).toMatchObject({ ok: true, outcome: "light" });
    runtime.seek(8);
    expect(runtime.getSnapshot().clock.frame).toBe(240); // light plays (150-…): heavy skipped at 150 → light 210…
    runtime.seek(1); // back before the checkpoint: reopened, state restored
    expect(runtime.interaction!.outcomes()).toEqual({});
    expect(runtime.getSnapshot().interaction?.state).toMatchObject({ dropped: false, regime: "unknown" });
    runtime.seek(0);
    expect(runtime.getSnapshot().interaction?.state.g).toBe(9.8); // restart resets everything
    runtime.dispose();
  });

  it("branches with goto and skips the jumped-over scenes", async () => {
    const film = gravityFilm();
    film.interaction!.routes = [];
    film.interaction!.checkpoints[0].outcomes = [{ id: "skip", label: "Skip ahead", goto: "ending" }];
    const runtime = await ready(new ProductionRuntime(film, driver().driver));
    runtime.seek(3);
    runtime.setInteractionValues({ dropped: true });
    expect(runtime.completeCheckpoint()).toMatchObject({ ok: true, goto: 270 });
    expect(runtime.getSnapshot().scene?.scene.id).toBe("ending");
    runtime.seek(140 / 30); // into the rest of experiment, then heavy/light are skipped on entry
    runtime.advance(9);
    expect(runtime.getSnapshot().scene?.scene.id).toBe("ending");
    runtime.dispose();
  });

  it("simulated advance stops at checkpoints like real playback", async () => {
    const runtime = await ready(new ProductionRuntime(gravityFilm(), driver().driver));
    expect(runtime.advance(10)).toMatchObject({ blocked: true });
    expect(runtime.getSnapshot().clock.frame).toBe(90);
    runtime.completeCheckpoint({ dropped: true });
    // A checkpoint reached by simulation does not start real-time playback when completed.
    expect(runtime.getSnapshot().clock.status).not.toBe("playing");
    // Advance is relative to the current position (regression: it was treated as an absolute time).
    runtime.advance(1);
    expect(runtime.getSnapshot().clock.frame).toBe(120);
    expect(runtime.advance(20).blocked).toBe(false);
    expect(runtime.getSnapshot().clock.status).toBe("ended");
    runtime.dispose();
  });

  it("canonical policy renders the default path without blocking; author policy shows every scene", async () => {
    const canonical = await ready(new ProductionRuntime(gravityFilm(), driver().driver, { interactionPolicy: "canonical" }));
    for (let frame = 0; frame < 330; frame += 15) canonical.seekFrame(frame);
    expect(canonical.interaction!.outcomes()).toEqual({ drop: "light" });
    canonical.seekFrame(160); // heavy is not on the canonical path → light
    expect(canonical.getSnapshot().scene?.scene.id).toBe("light");
    canonical.dispose();
    const author = await ready(new ProductionRuntime(gravityFilm(), driver().driver, { interactionPolicy: "author" }));
    author.seekFrame(160);
    expect(author.getSnapshot().scene?.scene.id).toBe("heavy");
    expect(author.isBlocked()).toBe(false);
    author.seekFrame(90);
    expect(author.isBlocked()).toBe(false);
    author.dispose();
  });

  it("restores a session so a resumed viewer is not sent back, and clamps without one", async () => {
    const film = gravityFilm();
    const first = await ready(new ProductionRuntime(film, driver().driver));
    first.seek(3);
    first.completeCheckpoint({ dropped: true, g: 25 });
    const session = first.interaction!.serialize();
    first.dispose();
    const resumed = await ready(new ProductionRuntime(film, driver().driver));
    expect(resumed.restoreInteraction(session)).toBe(true);
    resumed.seek(6);
    expect(resumed.getSnapshot().clock.frame).toBe(180);
    expect(resumed.getSnapshot().scene?.scene.id).toBe("heavy");
    resumed.dispose();
    const fresh = await ready(new ProductionRuntime(film, driver().driver));
    fresh.seek(6);
    expect(fresh.getSnapshot().clock.frame).toBe(90);
    fresh.dispose();
  });

  it("leaves timeline and interactive productions unchanged", async () => {
    const production = createProduction("Film", { fps: 30, mode: "timeline" });
    const runtime = await ready(new ProductionRuntime(production, driver().driver));
    expect(runtime.interaction).toBeNull();
    expect(runtime.getSnapshot().interaction).toBeNull();
    runtime.seek(5);
    expect(runtime.getSnapshot().clock.frame).toBe(150);
    runtime.dispose();
  });
});

describe("@wisnip/interaction host bridge", async () => {
  const { handleInteractionRequest, requestLimiter } = await import("../app/runtime/interaction/bridge");
  const request = (fields: Record<string, unknown>) => ({ type: "wisnip:interaction-request", id: 7, ...fields });

  it("applies only typed, permitted requests", async () => {
    const runtime = await ready(new ProductionRuntime(gravityFilm(), driver().driver));
    expect(handleInteractionRequest(runtime, request({ action: "set", values: { g: 12 } }), { allowPlayback: true })).toMatchObject({ id: 7, ok: true });
    expect(runtime.getSnapshot().interaction?.state.g).toBe(12);
    expect(handleInteractionRequest(runtime, request({ action: "set", values: { regime: "heavy" } }), { allowPlayback: true }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/not viewer-writable/) });
    expect(handleInteractionRequest(runtime, request({ action: "eval", code: "fetch('/')" }), { allowPlayback: true }))
      .toMatchObject({ ok: false, error: "Invalid interaction request." });
    expect(handleInteractionRequest(runtime, { type: "wisnip:interaction-request", action: "set" }, { allowPlayback: true })).toBeNull();
    expect(handleInteractionRequest(runtime, request({ action: "sound", sound: "missing" }), { allowPlayback: true })).toMatchObject({ ok: false });
    runtime.seek(4);
    expect(handleInteractionRequest(runtime, request({ action: "play" }), { allowPlayback: true }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/Complete the interaction/) });
    expect(handleInteractionRequest(runtime, request({ action: "submit", values: { dropped: true } }), { allowPlayback: false })).toMatchObject({ ok: true });
    expect(runtime.interaction!.outcomes()).toEqual({ drop: "light" });
    expect(handleInteractionRequest(runtime, request({ action: "pause" }), { allowPlayback: false })).toMatchObject({ ok: false });
    runtime.dispose();
  });

  it("rate-limits requests per second", () => {
    const allow = requestLimiter(3);
    expect([allow(0), allow(10), allow(20), allow(30)]).toEqual([true, true, true, false]);
    expect(allow(1100)).toBe(true);
  });
});
