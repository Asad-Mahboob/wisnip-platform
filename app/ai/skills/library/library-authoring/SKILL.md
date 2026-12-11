---
name: library-authoring
description: "Creating and editing programmable Wisnip Library entries: entry types, definitions, aliases, related entries, the interactive production body with meaningful explanation and visualization (not a dictionary card), duplicate avoidance, linking from Flows, and the publish relationship. Use for any Library entry, concept, term, definition, law or formula."
compatibility: Wisnip catalogue library drafts (libraryProduction link to an interactive production)
metadata:
  version: "1.1.0"
  stages: "library,flow,program"
  triggers: "library,definition,concept,term,law,formula,glossary,entry,alias,related"
  depends: "wisnip-product-knowledge,interactive-simulation"
---

# Programmable Library authoring

## Entry draft (catalogue kind `library`)
`{ title, description, entryType: "definition" | "concept" | "law" | "formula" | "term", definition (plain, precise, ≤ 2–3 sentences), aliases: string[], libraryProduction: { productionId, revisionId } | null, related: uuid[] }`. Library entries have no subject or topic. Slugs are unique, lowercase, hyphenated.

## Before creating
Search existing entries by title, slug and aliases (`list_catalogue` kind `library` with a query). If an entry covers the concept — even under another name — reuse it (add an alias in a draft update if useful). Create only for genuinely missing concepts.

## The body is a production
The body is an **interactive** Studio production displayed in a modal with the fit-width player. It should *explain*, not just define:
- the definition, stated precisely, with the key terms emphasized;
- an intuitive explanation and one concrete example;
- a small programmable visualization (SVG, canvas or three.js) — a manipulable diagram, a parameter slider, a labelled structure — where it aids understanding;
- formulas with variables explained and units; derivation steps when relevant;
- related ideas linked with `data-library-id` (only to existing entries).
Use edition theme variables (`var(--wp-text, CanvasText)`, `var(--wp-surface, Canvas)`) and `colorScheme: "light dark"`; height follows content.

## Linking from Flows
Subtitle cues reference entries with `libraryReferences: [{ entryId, start, end }]` where `start`/`end` are character offsets of the term in the cue text. Interactive scenes wrap terms in `data-library-id`.

## Publishing (human step)
Save the body as a revision, select it as `libraryProduction`, then a human publishes the entry. Never publish automatically.

## Breadth follows curiosity, depth follows need
The Flow decides where a learner starts, not where their curiosity ends. Identify concepts a curious learner may want to pursue, including advanced ones (a molecular-dynamics Exploration can lead to Verlet integration, numerical methods, differential equations, statistical mechanics). Regulate each entry's **depth**, not the breadth of what is available. Distinguish concepts the learner actually meets (on screen, in narration, in a control label) from implementation details they never see. Search with `search_library` first (titles, slugs, aliases, definitions), reuse and extend existing entries, add aliases rather than duplicates, and never invent an entry id. Record candidates and decisions in creative memory (`record_creative_work` → `library`), then finalise them against the authored content.
