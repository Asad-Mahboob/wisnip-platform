# Resource and Character Workspace

Review date 15 December 2026 · branch `feature/resource-character-workspace` · baseline `ad3186d`

**Hold for production sign-off.** The workspace can author a revision, insert it into Studio and render two productions. A single low-detail instance cleared 30 FPS on average in the throttled software renderer. It still missed 12 of 90 frame budgets. Physical phone testing and an art pass remain open.

![Mirei in the resource workspace](character-evidence/workspace-overview.png)

## What changed

The handoff at `da24b07` already included the procedural runtime, document validators, editor, AI skill, two productions and verification harnesses. Two untracked renderer benchmark files were retained and completed. The existing detached main worktree was reused. No Node benchmark was running at handoff.

This pass corrected reversed winding on both ends of lofted surfaces. Side and cap edges now traverse in opposite directions. That removed the dark fingertip caps visible in the greeting. Wider tapered locks fill more of the gaps between bangs. A normal-direction test covers both ends. The editor now reserves space for the viewport, stacks narrow inspectors and split views, closes the library when opening a character, and guards dirty drafts during replacement and navigation. The inspector rejects incomplete diagnostics. The AI revision tool protects omitted fields and refuses partial revision identifiers.

## Authoring

1. Open **Admin → Resources → Library**. Search by name or category. Use **New character** for the procedural template or **New animation** for a reusable clip. Existing code and asset resources keep their own preview paths.
2. In **Visual**, choose a hierarchy item. Edit proportions, face, hair, clothes, shading, secondary motion, bindings or attachment points. Drag to orbit, Shift-drag or middle-drag to pan and scroll to zoom. Set gaze to forward for a true side view. The framing, grid, skeleton, lighting, test dialogue and pose controls preview a performance. Save persistent changes in the document.
3. Use **Code** or **Split** for JSON. Select Data document to edit the payload, apply the edit, inspect validation paths, undo or redo and save a revision. Use Revisions to open an earlier version. The URL identifies the loaded revision. A draft in the text editor does not become a saved AI input until saved.
4. In **Studio → Resource Library**, choose the character category, resource and revision, then **Add visual**. This creates a pinned reference with idle performance, full framing and studio lighting. Edit visual properties to direct the shot. Add a saved animation as a dependency of the character to expose its clip by name.

![Studio insertion from the resource library](character-evidence/studio.png)

The browser check used a production build with local fixture authentication and a mock save RPC. It exercised real client and server validation, revision changes, cancellation of draft replacement, undo/redo, split editing, invalid data, playback, dialogue, animation preview and Studio insertion. The assistant displayed the resource context. It did not send a live AI request.

| Layout | Measured viewport | Capture |
| --- | --- | --- |
| Desktop 1680 × 1050 | See overview | [Split edit](character-evidence/workspace-split-edit.png) |
| Laptop 1280 × 720 | 454 × 254 | [Laptop](character-evidence/workspace-laptop.png) |
| Assistant open 1280 × 800 | 611 × 384 | [Assistant](character-evidence/workspace-assistant.png) |
| Phone width 390 × 844 | 348 × 405 | [Mobile](character-evidence/workspace-mobile.png) |

The smaller layouts require scrolling to reach lower controls. Laptop framing is tight with all panels visible. Fullscreen and panel toggles provide more room. Mobile evidence covers viewport resizing, not physical touch usability.

## Runtime and API

The production engine remains graphics-independent. The character data compiler exports a bound stage as default, plus `Stage`, `create`, `document` and `clips`. The animation compiler exports the clip. The host scans scene, visual and compiled module code for extension names. It caches a download per page and retries failed downloads. Detection is conservative across the production, so even a comment or an unused referenced module can trigger preparation. Three and React come from the sandbox.

Use version 1 data formats `wisnip-character` and `wisnip-animation`. The [authoring skill](../app/ai/skills/library/character-animation/SKILL.md) includes a complete character template, clip vocabulary, joint conventions and the method reference. [The validator](../app/character/document.ts) defines the accepted ranges. An example of visual properties follows.

```json
{
  "lighting": "sunset",
  "camera": [{ "time": 0, "shot": "medium" }],
  "performance": {
    "base": "idle",
    "layers": [{ "clip": "walk", "start": 0, "end": 2, "fadeOut": 0.3 }],
    "gaze": [{ "time": 2, "target": "camera" }],
    "expressions": [{ "time": 2, "expression": "happy", "blend": 0.25 }],
    "dialogue": [{ "start": 2, "duration": 1.5, "text": "Look up!" }]
  }
}
```

For a custom scene, import the factory from the pinned resource alias. Create once per mounted instance. The following functions belong in the scene's existing lifecycle.

```js
import { create } from "@wisnip/resource/mirei";

export function mount(scene, camera) {
  const actor = create({ quality: "medium" });
  scene.add(actor.root);
  actor.setCamera(camera);
  actor.setPerformance({ base: "idle", gaze: [{ time: 0, target: "camera" }] });
  return {
    update(time) { actor.update(time); },
    dispose() { actor.dispose(); }
  };
}
```

Pass production time in seconds after positioning the camera. No second animation clock is needed. Layer masks, fades, speed, root motion and placement are sampled at that time. The performance path reconstructs secondary motion over a bounded window. The manual path can be stateful. Semantic joint rotations are XYZ degrees. Two-bone IK has reachable and unreachable target tests. Expression channels combine with seeded blink, gaze and dialogue. Authored visemes take priority over text estimation.

Instances share reference-counted geometry within a runtime and LOD. Skeletons and mutable shader uniforms belong to each actor. Material objects remain independent while the renderer reuses compatible shader programs. Disposal releases materials, skeletons and the last geometry reference. Stage cleanup detaches listeners, helpers, renderer and canvas. Existing GLBs still use the prepared model API. The mapped GLB character rig backend remains unsupported.

## Visual review and portability

[Hello, Sunset](../content/characters/demos/mirei-hello-sunset.production.json) runs for 720 frames at 30 FPS. Arrival covers 0–7 seconds, Greeting 7–14 and Sunset question 14–24. A walking entrance and turn lead to a greeting, then a close-up with changes in gaze, expression and mouth shape. The second [two-instance production](../content/characters/demos/mirei-two-instances.production.json) reuses [Mirei](../content/characters/mirei-hoshikawa.resource.json) with separate styling and direction. Both resolve the same saved revision and [greeting dependency](../content/characters/bright-greeting.animation.resource.json). These are production JSON files. Dialogue uses text, captions and estimated mouth motion without a recorded voice track.

| Front | Profile | Three-quarter |
| --- | --- | --- |
| ![Front](character-evidence/front.png) | ![Profile](character-evidence/side.png) | ![Three-quarter](character-evidence/angle.png) |

| Walking | Gesture | Dialogue |
| --- | --- | --- |
| ![Walk](character-evidence/hello-sunset-0060.png) | ![Greeting](character-evidence/hello-sunset-0400.png) | ![Speaking](character-evidence/hello-sunset-0520.png) |
| ![Thoughtful](character-evidence/hello-sunset-0600.png) | ![Smile](character-evidence/hello-sunset-0690.png) | ![Two instances](character-evidence/two-instances-0090.png) |

The [skeleton walk](character-evidence/workspace-walk-skeleton.png) and [expression editor](character-evidence/workspace-face-dialogue.png) came from the live sandbox. The export path rendered 14 cinematic and five ensemble frames at 960 × 540 with [no reported capture errors](character-evidence/report.json).

Mirei reads clearly from the front. The iris highlights and closed-eye smile survive the close-up. The face is flat in profile and long side locks hide most of it. Shoulders remain angular, especially on the raised-arm pose. The simplified hands lack articulated fingers. Hair tips and highlights still repeat. The skirt behaves like a stiff shell, the contact shadow is soft and generic, and the backgrounds lack environmental detail. The samples show no gross limb detachment. They cannot rule out transient clipping, foot slide or hair and cloth collisions. This is a working procedural character and shot demonstration. Production art quality needs additional topology, facial modelling, animation polish and continuous motion review.

## Trust boundaries

The host checks the exact iframe window and opaque origin. The sandbox checks its parent. Inspection data travels by structured clone and is consumed only in inspection mode. Diagnostics accept finite nonnegative metrics and bounded display strings. The editor never evaluates returned code. The extension executes inside the visual sandbox. Nested live performance data is trusted host input and receives only shallow record checks. This channel should not be exposed as an arbitrary document ingestion API.

The resource action checks admin access, mutation origin, identity and revision lookup. Existing role enforcement, draft risk, approval and audit infrastructure remain in use. The AI context prefers the workspace's resource parameter and retains its revision selection. The tool requires a matching format and both identifiers for a revision. Omitted parameters, tags and description survive revision. Generic resource kinds still accept other formats. Character validation limits body dimensions, accessories, 32 embedded clips, 32 expressions, 16 attachments, 32 bindings and 2,000 keys per track. These are per-field limits. Authored sandbox code can still consume substantial CPU or GPU time.

No schema change or migration is required for this branch on the current resource schema. No live data, permissions or deployment were changed. Real database policy testing and long-running memory profiling remain outstanding.

## Rendering cost

[Raw benchmark](character-evidence/ch-bench.json) · Windows Chrome, ANGLE SwiftShader, pixel ratio 1, 90 timed frames per case. The 4× profile enables touch, mobile emulation and CPU throttling. Canvas sizes are fixed. These measurements exercise the runtime directly with blocking pixel readback. They exclude application boot, downloading, WebGL context creation and display scheduling. First visual includes actor construction and the first shader-bearing render. Advance includes the next rendered pose at 1/30 second. FPS uses total measured time. Late counts frames over 33.33 ms. Actual display drops and isolated hardware GPU or shader compilation time are unavailable.

| CPU | Actors and detail | First / advance ms | Mean FPS | Frame p50 / p95 ms | Late / 90 | Pose p50 ms | Calls | Triangles |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1× | 1 high | 1065 / 1124 | 17.0 | 58.6 / 62.6 | 90 | 1.8 | 10 | 36,680 |
| 1× | 1 medium | 651 / 686 | 23.5 | 42.6 / 46.4 | 90 | 1.8 | 10 | 22,104 |
| 1× | 1 low | 655 / 674 | 52.0 | 19.1 / 22.0 | 0 | 1.2 | 10 | 13,352 |
| 1× | 4 medium | 900 / 1014 | 6.7 | 149.8 / 157.7 | 90 | 6.2 | 40 | 88,416 |
| 4× | 1 high | 1496 / 1561 | 15.3 | 64.5 / 75.9 | 90 | 9.2 | 10 | 36,680 |
| 4× | 1 medium | 1054 / 1108 | 18.9 | 51.5 / 73.1 | 90 | 9.5 | 10 | 22,104 |
| 4× | 1 low | 1016 / 1073 | 33.7 | 28.9 / 36.2 | 12 | 7.1 | 10 | 13,352 |
| 4× | 4 medium | 1612 / 1776 | 5.9 | 163.6 / 206.0 | 90 | 26.8 | 40 | 88,416 |

Low used 640 × 360. Other cases used 960 × 540. Geometry and resolution changed together. One and four instances each used 10 geometries and five programs. Bone textures increased from one to four. All counters returned to zero after disposal and a five-frame replay. Post-replay JS heap snapshots ranged from 9.1 to 18.2 MB without forced collection. This checks short-term resource release. It cannot establish a long-session leak rate. The actual workspace adds background, ground and shadow rendering. Its high-detail inspector reported 37,274 triangles and 13 calls.

## Production delivery

Both worktrees used the same installed dependencies and `npm.cmd run build`. Comparing requested paths avoids merging unrelated Vite chunks. Only a terminal eight-character Vite hash was stripped for exploratory filename comparisons. The standalone runtime assets use 20 hex characters. The following byte counts use the actual emitted files and Node gzip.

| Asset | Main raw / gzip | Feature raw / gzip |
| --- | ---: | ---: |
| Visual runtime | 1,046,955 / 280,857 | 1,047,663 / 281,054 |
| Character extension | absent | 86,175 / 31,194 |
| Lazy editor chunk | absent | 38,520 / 12,708 |

With empty fixture catalogues, Chrome Resource Timing reported 402,062 → 403,069 transferred bytes on Flow and 256,745 → 256,938 on Journeys. [Main requests](character-evidence/main.json) and [feature requests](character-evidence/feature.json) include local analytics endpoints that returned 404 on both builds. Neither public page requested a character bundle. The editor requested the hashed extension on opening Mirei.

### Populated playback

The [24 request traces](character-evidence/playback.json) use the local catalogue and productions from the Flow browser test. A temporary runner reused the test fixture setup with each worktree's production server. Three pairs ran main first and three ran feature first. Each pair used fresh Chrome contexts at 1366 × 900. Flow loaded first on each server, then the 90-minute Journey at 2,670 seconds. The first-frame proxy is elapsed navigation time until the iframe's first visible data-frame element. CDP recorded encoded transfer bytes through 1.2 seconds later. These figures include startup requests and variable prefetching. No request in any trace fetched the character runtime, workspace or character definition chunk.

| Median across six loads per build | Main | Feature | Change |
| --- | ---: | ---: | ---: |
| Flow first visible frame | 2,022.5 ms | 2,206.5 ms | +184 ms |
| Flow transferred | 658,964.5 B | 659,400.5 B | +436 B |
| Journey first visible frame | 1,133 ms | 1,081.5 ms | −51.5 ms |
| Journey transferred | 649,898 B | 651,077.5 B | +1,179.5 B |

In the three reverse-order pairs, process launch to the first successful local robots.txt response measured 995–1,191 ms on main and 981–1,802 ms on feature. Medians were 1,075 and 1,180 ms. Each cold measurement is repeated in both route records for that server. The launch script, production engine and public route sources have no changes against main. The recent server bundling configuration is retained. These small samples do not establish startup parity. Repeat on a controlled host before merging, especially for Flow and cold server readiness. The fixture measures local processes without production CDN or serverless infrastructure.

## Verification

- TypeScript and both production builds passed. The pre-existing shader-warmup import.meta warning also appeared on main.
- Browser-enabled Vitest with two workers and a 60-second default timeout finished with 633 passing, nine skipped and one failing. All 41 character tests passed, including the AI template, revision preservation, mesh winding and malformed diagnostics. The Flow, Studio, long Journey, playback and export regression tests passed. Optional live services were not exercised.
- The failing AI refinement case retries a persistent empty answer and reaches LangGraph's recursion limit of 25. Running the same file in isolated main reproduced the same failure with 40 passing and one failing. This branch leaves that unrelated behaviour unchanged.
- [All 24 fixture browser checks passed](character-evidence/checks.json). The mock database does not establish real row-policy or concurrent write behaviour.

Run these commands from the repository root with local Chrome configured. The last line accepts a separate main worktree as the third argument to collect its public requests alone.

```powershell
npm.cmd run typecheck
npm.cmd run build
node_modules/.bin/vitest.cmd run --maxWorkers 2 --testTimeout 60000
node scripts/bench/character-render.mjs build/bench.json
node scripts/verify/character/render-productions.mjs build/frames 960 540
node scripts/verify/character/workspace-e2e.mjs build/workspace
node scripts/verify/character/workspace-e2e.mjs build/baseline $mainWorktree
```
