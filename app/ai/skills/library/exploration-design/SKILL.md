---
name: exploration-design
description: "Designing a Flow Exploration (and interactive Library bodies) as independent scientific investigation: deciding what the learner should discover after the Summary, experiments where behaviour emerges from real rules, thought experiments, manipulable models and comparisons; honest units, assumptions and limitations; feedback that teaches; inheriting the Summary's identity; and testing real interaction states. Use when planning or critiquing an Exploration or any interactive experience before implementation."
compatibility: Any model
metadata:
  version: "1.0.0"
  stages: "creative,flow,storyboard"
  triggers: "exploration,interactive,experiment,simulation,simulate,investigate,laboratory,lab,manipulate,slider,control,playground,sandbox,model,try,discover,hands-on"
  depends: "interactive-simulation,scientific-discovery"
---

# Exploration design

## Purpose
The Summary builds intuition by showing. The Exploration lets the learner **find out for themselves** — test the Summary's claims, push a model to its limits, meet the next question. It deepens; it does not repeat.

## Start from questions, not widgets
For each candidate experiment write: the question the learner investigates, what they can manipulate, what they will observe, the insight that emerges, and the misconception it dislodges. Keep an experiment only if the insight is worth having. The number of experiments follows the subject — one deep investigation can beat six shallow ones.

## Emergence beats calculation
Strongest: the behaviour **emerges** from real rules the learner did not need to be told ("Change only the temperature and watch the phases appear by themselves"). Strong: building a result from individual events (an orbital from single position measurements). Weaker: a slider that changes an input and prints an output — a calculator. A calculator is acceptable only as a tool inside an investigation (estimating a sail's acceleration after discovering why reflection doubles the push), not as the experience itself.

## Kinds of investigation
- **Emergent simulation** — particles, fields, populations, orbits following real equations.
- **Measurement experiment** — repeated trials, noise, statistics, the learner sees a law appear.
- **Comparison** — two worlds side by side differing in one variable (absorb vs reflect; with and without the Pauli principle).
- **Thought experiment** — a guided "what if" with the consequence rendered honestly.
- **Construction** — the learner assembles the thing (a nucleus, a circuit, a sentence) and the rules respond.
- **Scale explorer** — zoom through magnitudes with real numbers.

## Honest models
Show units on every quantity, real constants, and the model's simplifications in plain words near the control ("ignores the Sun's curvature of space; valid for small speeds"). Where a model fails, say so — that is often the most interesting part. Verify calculations against the scientific foundations in project memory.

## Feedback that teaches
Respond immediately and visibly to every manipulation. Draw attention to the change that matters (highlight, annotation, a counter). Offer a prediction prompt before a result when the surprise is the point. Never make the learner read a paragraph to understand what a control does.

## Identity, layout and access
Inherit the Summary's visual identity (palette roles, typography, motifs), not the platform theme by default. Lay out for the actual container: it fills the width and grows to its content height; readable at ~360 px wide and on desktop. Labelled, keyboard-accessible controls; sufficient contrast; no information carried by colour alone; no timeline dependency or narration.

## Test real states
Render the initial state on mobile and desktop and at least one state after a meaningful interaction (`render_production_frames` with `actions`, or `review_production` with `actions`). An Exploration that only looks right before anyone touches it is unverified.

## Library connections
Each experiment names the concepts a curious learner may pursue next (including advanced ones: the integrator in the simulation, the statistics behind the measurement). Search the Library, reuse entries, and link them with the supported mechanisms.
