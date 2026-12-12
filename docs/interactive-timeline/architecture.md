# Interactive Timeline and the AI execution environment — architecture

Branch `feature/unified-ai-intelligence`. Phase A: an audit of the runtime that exists today, and the design that extends it. No new engine is introduced. Every capability below lives inside a system that already exists.

## 1. Audit: what exists

| System | Where | What matters for this work |
|---|---|---|
| Production document | `app/production/{types,validation}.ts` | Strict zod schema with `settings.mode` set to `timeline`, `interactive` or `hybrid`. The database stores the document without its scenes, plus one row per scene, both as JSON. A new optional top-level field therefore round-trips with **no migration**. |
| Master clock | `app/runtime/clock.ts` | A wall-clock-anchored position with play, pause, seek, rate and `correct`, plus a playback guard used for visual readiness. |
| Production runtime | `app/runtime/production-runtime.ts` | Owns the clock, lifecycle, resources and audio. It resolves snapshots (scene, visuals, audio, subtitles), holds playback while buffering and resumes afterwards (`resumeAfterBuffering`). |
| Visual runtime | `app/runtime/visual/*` | An opaque-origin sandbox iframe with a strict CSP (`default-src 'none'`, no network). Authored modules are loaded through an **allow-list** of modules (`react`, `three`, `@wisnip/assets`, `@wisnip/models`, `@wisnip/authoring`). The host sends a frame only when the frame key changes. Paused interactive scenes stay mounted and animate on their own `requestAnimationFrame`. |
| Audio runtime | `app/runtime/audio/*` | A scheduler driven by runtime snapshots. `runtime.pause()` resets the scheduler, which stops every node. A pause done directly on the clock does **not** reset it. |
| Interactive mode | `app/public/player.tsx` | Interactive productions run with the clock paused (`interactiveExploration` means no autoplay); the scene is driven by the viewer. |
| `hybrid` mode | everywhere | **Only a label today.** Studio fits the width, the catalogue allows it as an Exploration, and the AI pipeline treats some scenes as interactive. No runtime behaviour, state or checkpoints exist. |
| Headless renderer | `app/export/render.server.ts`, `render-entry.tsx` | The real sandbox and runtime in Chromium, with no network and per-frame `seekFrame`. AI inspection, image export and MP4 export all use it. Sandbox DOM actions are supported (`runActions`). |
| Narration | `narration/kokoro.worker.ts` (browser), `routes/admin/narration-api.ts` (server) | Kokoro runs **only in the browser** today. The server checks the content-addressed cache (`narrationKey`, then `narrationResourceId`), encodes Opus with FFmpeg, measures the duration and stores a resource. `measuredNarration` reads durations for the AI. |
| AI | `app/ai/graphs/assistant.server.ts`, `tools/*` | 101 tools. Every model call carries every allowed tool schema, all skills, and every tool result of the turn (up to 48 k characters each). That is the measured ~35 k prompt tokens per call. |

## 2. Interactive Timeline

The internal identifier stays **`hybrid`**, so existing documents are unchanged. The UI calls the mode **Interactive Timeline**. A `hybrid` production without an `interaction` block behaves exactly as before.

### 2.1 Schema: `production.interaction` (optional, canonical JSON)

```ts
interaction?: {
  version: 1;
  variables: {                       // shared, serializable production state
    key: string;                     // /^[A-Za-z][A-Za-z0-9_]{0,39}$/
    label: string;
    type: "number" | "boolean" | "choice" | "text";
    default: string | number | boolean;
    min?: number; max?: number; step?: number;   // number
    options?: string[];                          // choice
    maxLength?: number;                          // text, at most 200
    viewer: boolean;                 // production code may change it on the viewer's behalf
    restore?: boolean;               // persisted for resume (default true)
  }[];
  checkpoints: {                     // blocking interaction
    id: string; label: string;
    sceneId: string; frame: number;  // local frame where the cinematic clock pauses
    prompt: string;                  // accessible instruction shown by the host
    require?: Condition;             // validated against state when the viewer continues
    requireMessage?: string;
    outcomes: { id: string; label: string; when?: Condition;
      set?: Record<string, primitive>;   // state written on completion
      goto?: string }[];                 // forward-only scene jump (branching)
    skippable?: boolean;
    ambience?: string;               // interaction sound looped while blocked
  }[];
  regions: {                         // continuous interaction while playback runs
    id: string; label: string; sceneId: string;
    startFrame: number; durationInFrames: number;
    keys: string[];                  // variables the viewer may change in the window
    hint?: string;
  }[];
  routes: { sceneId: string; when: Condition }[];   // conditional scenes
  sounds: { id: string; audioElementId: string }[]; // interaction-only audio clips
}
Condition = { all: Condition[] } | { any: Condition[] } | { not: Condition }
          | { key, op: "eq"|"ne"|"lt"|"lte"|"gt"|"gte", value } | { key, op: "in", value: primitive[] }
          | { completed: checkpointId } | { checkpoint, outcome }
```

**Design choices:**
- **Branching keeps one linear frame timeline.** Branch scenes are ordinary scenes. They are skipped when their route condition is false or when an outcome's `goto` jumps over them. Studio, the master timeline, rendering, subtitles and audio scheduling therefore stay unchanged and work the same for every branch.
- **`goto` is forward-only.** Together with skipping, every walk through the production is linear in the number of scenes, so a transition loop is impossible by construction.
- **State is serializable and typed, and every write is validated** by type, range, options and length. Only variables with `viewer: true` can be written from the sandbox, and only while a checkpoint is blocking or a region that lists the key is active. Other variables change only through outcome `set` values, so they hold derived state carried across scenes.

### 2.2 Validation (`app/production/interaction.ts`)

**Structural errors** (they reject the document):
- unknown scene, checkpoint, variable or sound references, and duplicate ids or keys;
- defaults outside their type or range;
- a frame outside its scene;
- a `goto` that points backwards or to its own scene;
- a checkpoint with no outcome;
- condition depth above 6 and size caps;
- an `interaction` block on a production whose mode is not `hybrid`;
- a sound whose audio element is not marked `properties.interactionOnly`.

**Analysis warnings** (shown in Studio and given to the AI):
- **What is analysed:** a bounded abstract execution enumerates candidate values for each viewer variable: booleans, choice options, number bounds and the constants that appear in conditions (at most 512 combinations).
- **What it reports:**
  - unreachable scenes, checkpoints and outcomes;
  - no ending reachable;
  - narration that spans a checkpoint, which would be cut mid-sentence;
  - checkpoints that the viewer cannot complete.

### 2.3 Runtime (`app/runtime/interaction/controller.ts`)

`ProductionRuntime` creates an `InteractionController` when `mode === "hybrid"` and `interaction` is present. The controller is pure TypeScript with no DOM dependency, so it runs in browsers, the headless renderer and unit tests.

- **Clock barrier.** `MasterClock.setBarrier(seconds)` clamps playback at the next incomplete checkpoint on the current path. Reaching it pauses exactly on the checkpoint frame. The runtime then resets the audio scheduler (narration stops), records `resumeAfterBlock`, and starts the checkpoint's ambience if it has one.
- **Blocked is derived, never stored.** The production is blocked when the position equals an incomplete, on-path checkpoint frame and enforcement is on. `play()` while blocked does not throw: it remembers the intent. Completing the checkpoint resumes playback automatically, which gives the smooth return to cinematic playback.
- **Routing.** At each scene entry the controller checks the scene's route condition and recorded jumps. An ineligible scene redirects to the next eligible scene start, or to the end.
- **Seeking**, with enforcement on (viewers):
  - **Forward:** clamped to the first incomplete on-path checkpoint; the viewer lands on it, blocked.
  - **Backward to frame F:** every completion whose checkpoint frame is at or after F is reopened. State returns to the snapshot taken before the earliest reopened completion, and jumps recorded by those completions are removed. The branch can then be chosen again.
  - **Restart** (playing again after the end, or seeking to 0): state returns to the defaults and every checkpoint reopens.
  - **Region edits** are live state. They are not rolled back by seeking, except as part of a checkpoint snapshot.
- **Enforcement off** (Studio authoring scrub, MP4 export): there is no barrier and no blocking. Routing still applies, with the defaults and each checkpoint's first matching outcome. Export renders the canonical path.
- **Persistence.** `serialize()` and `restore()` save `{fingerprint, state, completions, jumps}`. The fingerprint hashes the interaction definition, so a changed production discards stale sessions. A position restored without a matching session is clamped to the first incomplete checkpoint, so the viewer can never skip a required interaction by resuming.
- **Audio.** Narration and timeline audio stop while blocked, because the scheduler is reset as on any pause. Interaction sounds (`sounds`) are audio elements marked `interactionOnly`. They are excluded from the timeline scheduler and played by `AudioRuntime.playInteractionSound`: looped ambience while blocked, and one-shot effects requested by the sandbox (bounded concurrency and rate).

### 2.4 Sandbox bridge: `@wisnip/interaction`

This is a new entry in the sandbox's module allow-list. **No new capability is granted to the sandbox.** It already posts messages to its parent; this adds a typed protocol for them.

```js
import { useInteraction } from "@wisnip/interaction";
const ix = useInteraction();      // { available, state, checkpoint, region, completed, outcomes }
ix.set({ gravity: 3.7 })          // → Promise<{ ok, error? }>
ix.submit({ values: { ... } })    // complete the active checkpoint (validated)
ix.pause(); ix.play(); ix.playSound("click");
```

**Protocol:**
- host to sandbox: `wisnip:interaction` carries the view;
- sandbox to host: `wisnip:interaction-request {id, action, …}`;
- host to sandbox: `wisnip:interaction-result {id, ok, error}`.

**Host checks:**
- the origin is `"null"` and the source window matches;
- the request passes zod validation;
- the rate stays under 60 requests per second;
- values pass type and range checks;
- the write is allowed by the active checkpoint or region.

**Not granted:** there is still no network, storage, host DOM or credentials, and the CSP is unchanged. The view is also passed as the `interaction` render prop, so headless frames are deterministic for a given state.

### 2.5 Public playback (Flow, Journey, Library, Studio preview)

One player change applies to every surface, because they all use `Player` and `VisualPreview`.
- **Checkpoint card:** an accessible card inside the player surface, so it works in fullscreen. It shows the prompt, a live status (`role="status"`) and a **Continue** button that is focusable and enabled when the `require` condition holds. When `require` fails it shows `requireMessage`.
- **Interaction:** taps on the surface do not toggle playback while blocked or inside a region.
- **Saved session:** kept in `localStorage`, keyed by viewer, entry and revision, next to the existing position key.
- **Playback history:** still stores seconds. The clamp rule makes that safe.

### 2.6 Studio

**Inspector.** With the production selected, the inspector gains an **Interactive Timeline** section:
- **Authoring:** a mode switch; quick-add of a variable, a checkpoint at the playhead, a region or a route; a JSON editor for the `interaction` block (the same canonical JSON as the Code view); and a validation and analysis report.
- **Test panel:** live state, the active checkpoint, continue with the current state, reset, and **Test as viewer**, which enforces checkpoints while scrubbing. Authoring scrub does not enforce.

**Master timeline:** shows checkpoint and region markers.

## 3. AI execution environment

### 3.1 Logical workspace (no new process model)

`ProjectState.workspace` is optional and read tolerantly, so it needs **no migration**. It holds:
- the focused production, scene and frame;
- bounded recent observations, keyed by content hash, frame, viewport and render settings;
- narration status;
- open findings.

Each turn, the server computes a bounded **WORKSPACE** brief from it plus live database facts: revision, scenes, an interaction summary, the analysis warnings and the narration preparation status. `get_workspace` returns the full detail. Revision safety reuses `saveProduction(expectedVersion)` and the existing checkpoint revisions. When a conversation has no project, the focus comes from the Studio page context.

### 3.2 Execution (bounded sessions)

`execute_production` opens one headless render session (the same `openRenderSession`) and runs a bounded script of at most 40 steps:
- `seek` and `advance` (simulated playback that honours barriers and routes);
- `capture` (a frame or an ordered sequence);
- `set` and `submit` (through the same controller validation as the bridge);
- `dom` (the existing sandbox actions);
- `expect` (blocked, scene, state, outcome);
- `diagnostics`.

It returns an ordered evidence log with images, the controller state and runtime diagnostics. The session closes afterwards, so no permanent Chromium process is needed.

### 3.3 Narration

`prepare_narration` runs Kokoro server-side with `kokoro-js` (Node, `onnxruntime-node`) and the same model id, voices, speed and cache key. It then follows the existing path: lookup by `narrationKey`, FFmpeg Opus encoding with the measured duration, `saveResource`, and `attachPreparedNarration`. Unchanged text is a cache hit and is never regenerated.

`analyze_audio` decodes prepared clips with FFmpeg and reports:
- duration, peak and RMS (dBFS), clipping and silence runs;
- clip-versus-scene overruns, subtitle-versus-narration coverage and bus balance.

All of these are labelled as **technical measurements**, not listening judgements.

### 3.4 Perception and provider reliability

- **Endpoint testing:** endpoints are probed independently of the orchestration (`scripts/verify/nvidia-multimodal-probe.mjs`).
- **Vision circuit breaker:** after a provider-side screening outage, image requests are skipped for a cool-down. The turn continues, with the images explicitly marked as not inspected.
- **Observation cache:** keyed by `stableHash(production content)`, frames, viewport and options, so unchanged evidence is not re-rendered or re-sent.

### 3.5 Context efficiency

- **Tool selection.** Tools are grouped. Each turn offers the core group plus the groups its stage and words call for, and a `use_tools` meta-tool can load another group.
- **In-turn compaction.** Older tool results in the request are replaced by their summaries. The full results stay in the checkpointed state, the job events and the artifacts for audit. Every tool call keeps its tool message, so the protocol stays valid. Authority checks happen at execution and are never affected by compaction.
- **Measurement.** Before-and-after token counts are measured on a fixed building-turn transcript.

## 4. Security summary

- **Discussion is read-only.** Draft changes need change authority; publication, administration and destructive tools keep their approval cards. Interaction tools are risk `draft`; execution and audio analysis are risk `read`.
- **The sandbox gains no capability.** The bridge only narrows what postMessage can ask for. The CSP, the opaque origin and the network blocking are unchanged.
- **Credentials:** none reach production code or the headless page.
