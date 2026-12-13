# Flow playback

The [historical fixture baseline](../platform-performance-baseline-2026-12-13.md) predates the host. The comparison build is commit `d7d6bf0`. Both builds include playback-session hardening.

## Ownership and isolation

`app/routes/public/flow.tsx` owns one `FlowHost` for the lifetime of a feed. Account, filters, pinned URL and explicit start-time changes reset that scope. The scroll root chooses one row at a majority threshold. Between rows the outgoing session pauses until a winner emerges. Other rows retain catalogue identity and actions. Their production trees are absent. The route retains visited catalogue pages for native backward scrolling, so metadata and row DOM still grow with pagination.

The old feed mounted the anchor plus two neighbours after startup. Each mounted Player could construct a ProductionRuntime, a resource registry, audio scheduling and a VisualPreview. Each preview created its own opaque document, loaded the entire IIFE including Three.js, executed its own module registry and could prepare an opening frame while inactive. Desktop could repeat that work for each Exploration. The AudioContext, decoded audio cache, visual asset cache, shader warmer, quality history and in-flight request coalescing already existed.

The new host owns the visual bootstrap, a clean sandbox slot, clock dispatch and a single speculative definition. The clock driver guards callbacks with a generation. The session retains its own clock position, interaction state, overlay, subtitles, language, timeline and resource graph. The slot can be prepared in parallel with module, definition and audio loading. On supported browsers DOM `moveBefore` hands a pristine document to VisualPreview without restarting it. The host records an early ready event only from that frame and opaque origin. If state-preserving moves are unavailable, attachment creates the frame directly. On capable fine-pointer devices the idle policy may boot one spare with no production, scene, resources or audio. Only a pristine frame can enter the slot. A visible desktop Exploration or retained mobile sheet has a separate sandbox.

The asset emitted by Vite has a build-time SHA-256 digest. A same-origin fetch with integrity verification supplies the source once per feed. The existing hash-restricted inline document path executes it only in the sandbox. Invalid downloads, unsupported source text and development builds use the existing exact asset URL policy. The parent never evaluates visual code. No production text enters the bootstrap markup. The runtime still uses an opaque origin, allow-scripts, the restricted module resolver and the existing resource protocol.

`sandbox-entry.tsx` evaluates authored modules with `new Function`. Code can retain global references, listeners, scheduled work and WebGL contexts beyond a React unmount. Its dispose protocol cannot prove that arbitrary authored callbacks have stopped. Consequently a used realm is detached and never assigned another production. The new window identity rejects delayed messages in VisualPreview. This trades repeated realm initialization for isolation. GPU reclamation after destruction remains browser-controlled. There is no cross-production reuse of textures, authored modules or renderer objects. A clock generation, abort signals and keyed session cleanup protect the parent. ProductionRuntime.dispose aborts preparation, unsubscribes the clock, stops ambience, disposes audio and the resource registry and clears listeners. Preview cleanup cancels pending preparation, disposes asset loading and transport and detaches listeners. Session values remain scoped by viewer, entry and revision.

## Preparation and interaction

The route starts independent taxonomy retrieval alongside slug resolution. After the current opening settles, a 1.2 s quiet period and idle scheduling gate one low-priority definition request. Save-data, slow connections, small devices, hidden tabs and preview mode suppress speculative work. Selection transfers the pending request to the new session, or aborts it on mismatch. No predicted scene or shader is executed. Existing per-scene shader preparation, frame acknowledgements, backpressure and quality decisions remain in place. The definition policy uses browser capability hints and idle time. It does not measure live GPU memory pressure.

The header and navigation sit outside the scroll root. Flex sizing uses the dynamic viewport and existing safe-area padding. Each row fills the scroll root edge to edge with no border, radius or padding. The stage uses container units to fit the Summary at the production's own aspect ratio (`--wp-flow-ar`, reported by the player once the definition is validated, 4:5 until then), or two equal flush panels on desktop. VisualPreview measures its scale before the first paint and letterboxes, so productions are never cropped or stretched. See [the edge-to-edge layout notes](reels.md). The seek control keeps its 3 px line and larger hit area. Scroll snapping handles swipes and wheels, while keyboard handling skips interactive elements and dialogs. Exploration contains its own overscroll. A pinned transcript expands within the row. Canonical links and the existing discovery/history protocol are preserved. Scrolling does not add history entries or rewrite the shared URL. The initial time parameter applies only to the first visit.

## Reproduction

Use a local production build configured for read access to the published catalogue. The reference directory must contain the baseline build and have access to the workspace dependencies. Set WISNIP_EXPORT_CHROMIUM to the Chrome executable. Run the comparisons sequentially on an idle machine.

```powershell
npm.cmd run build
node scripts/bench/flow-published.mjs before node_modules/.cache/flow-reference-d7d6bf0
node scripts/bench/flow-published.mjs after
node scripts/bench/flow-results.mjs --json
$env:FLOW_LIGHTHOUSE='node_modules/.cache/flow-tools/node_modules/lighthouse/cli/index.js'
node scripts/bench/flow-published.mjs before node_modules/.cache/flow-reference-d7d6bf0
node scripts/bench/flow-published.mjs after
Remove-Item Env:FLOW_LIGHTHOUSE
node scripts/bench/public-feed.mjs --count 36 --rounds 3
node scripts/bench/public-startup.mjs --trials 2 --kinds svg,canvas,raw,three
node scripts/bench/public-dormancy.mjs
$env:WISNIP_FLOW_CHROMIUM=$env:WISNIP_EXPORT_CHROMIUM
node_modules/.bin/vitest.cmd run tests/flow-browser.test.ts
```

The comparison script starts a local server for each build and saves diagnostic events, request timing, CDP counters, first-trial traces and screenshots under `node_modules/.cache/flow-{before,after}`. Raw traces may contain signed asset URLs and are kept out of Git. The checked-in comparison uses numerical summaries only. The Lighthouse option expects a separately installed Lighthouse CLI. The fixture tests use an in-memory catalogue and synthetic narration.
