---
name: interactive-simulation
description: "Building self-paced interactive Wisnip productions (mode interactive; for films with checkpoints see interactive-timeline): React state and controls, simulations stepped by user time rather than the timeline, fit-width layout, edition theme tokens, Library links, accessibility, and testing interaction states. Use for Explorations, Library bodies, simulations, calculators and any request for something the learner explores at their own pace."
compatibility: Wisnip Visual Runtime interactive mode (fit-width sandbox, public interactions)
metadata:
  version: "1.0.0"
  stages: "requirements,storyboard,program,correct,library,flow"
  triggers: "interactive,self-paced,simulation,explore,exploration,slider,control,drag,click,manipulate,sandbox,calculator,experiment,parameter,playground"
  depends: "studio-production-schema"
---

# Interactive productions and simulations

## What changes in interactive mode
- Set `settings.mode = "interactive"`. The player does **not** play the timeline: `playing` is false and `frame` does not advance. All change comes from the learner.
  (A narrated film the learner takes part in, with checkpoints and branches, is an **Interactive Timeline** (`hybrid`), not this; see the interactive-timeline skill.)
- The sandbox is **fit-width**: content is scaled to the container width and the document height is measured from your content (`scrollHeight`). Design for a column layout that grows vertically; never assume a fixed viewport height.
- **No narration, score or timed subtitles** unless the requirements explicitly ask for audio. A self-paced production is not a film with controls on top.
- One scene is usual. Give it a duration that does not matter (e.g. 1 frame per second of nominal length); it is not played.

## State and motion
- Use React state (`useState`, `useReducer`) for parameters and UI. Controls are real elements: `<input type="range">`, `<button>`, `<select>`, `<label>`. Clicks on these never trigger the player's surface tap.
- Mark custom interactive surfaces (a draggable canvas) with `data-wisnip-interactive` so taps are not treated as player gestures.
- Continuous simulations may run a `requestAnimationFrame` loop **inside an effect with cleanup** (cancel on unmount), stepping physics with a fixed timestep (accumulator) so behaviour is the same on fast and slow devices. Pause the loop when nothing changes. Never use `Date.now`/`performance.now` (rejected by the sandbox check) — accumulate the rAF callback's timestamp argument instead.
- Make the initial state meaningful and stable, so a still image of the first render explains something (it is what thumbnails and inspection capture).

## Theme and layout
- Edition themes reach the sandbox as CSS variables: `--wp-page, --wp-surface, --wp-text, --wp-muted, --wp-border, --wp-primary, --wp-secondary, --wp-elevated`. Use them with fallbacks: `color: "var(--wp-text, CanvasText)"`, `background: "var(--wp-surface, Canvas)"`, and `colorScheme: "light dark"`. Verify light and dark.
- Base font size ≈ 18–25 px in the design width; touch targets ≥ 44 px; responsive from 360 px wide.

## Library links
Any element with `data-library-id="<library entry uuid>"` opens that Library entry when tapped in public playback. Use it on terms in text: `<span data-library-id={id} style={{ textDecoration: "underline dotted" }}>ionic bond</span>`. Only link entries that exist (search the Library first).

## Accessibility
Every control has a visible label and keyboard operation; focus is visible; state changes are announced in text (e.g. "Temperature: 40 °C — 36 g dissolves"); colour is never the only signal.

## Verifying
Capture the initial state and at least two interaction states (different parameter values) at desktop and mobile widths. Check that controls respond, numbers are correct, the simulation stays stable at extremes, and nothing overflows horizontally.
