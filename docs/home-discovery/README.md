# Home discovery review

This report describes the original discovery release. See [Home publication efficiency](../home-publication.md) for the current metadata, artwork and history architecture.

The comparison uses the production server on loopback and the same public catalogue as the original build at fe590b1. The released film has an empty description and its episode has no artwork. Both Flows have subject icons. There are no published Library entries. No account or catalogue records were changed.

| Width | Original | Revised | Local resume point |
| --- | --- | --- | --- |
| 1366 | [Before](before-1366.png) | [Home](after-1366.png) | [One item](resume-1366.png) · [Three items](multiple-1366.png) |
| 768 | [Before](before-768.png) | [Home](after-768.png) | [One item](resume-768.png) |
| 393 | [Before](before-393.png) | [Home](after-393.png) | [One item](resume-393.png) · [Three items](multiple-393.png) |

Additional captures cover [1920](after-1920.png), [1024](after-1024.png) and [360](after-360.png). Mobile after images show the initial viewport because stitching a full page moves the fixed navigation. Original captures are full page. [Desktop playback](playing-1366.png) and [mobile playback](playing-393.png) follow Resume Watching with the same session position of 83 seconds. The two Flow positions in the multi-item captures were seeded at 37 seconds.

## Implementation notes

- The original shared grid distributed all remaining width to one item. Home uses horizontal tracks capped at 312 CSS pixels for landscape cards and 176 for posters. The featured title only returns in a shelf for a distinct action such as resuming playback.
- The hero uses the published Journey banner first. Episode thumbnails prefer the episode artwork, then the parent banner, then a still matching that exact release if one exists. Portrait catalogue cards use the poster. An empty description produces no paragraph. A missing image leaves a reserved area with a readable caption.
- Watch links explicitly request playback. More Details opens the normal Journey page. The episode identifier, revision and saved seconds are kept separate from the parent's display metadata. Account history is server-rendered. Guest Journey positions are session-scoped and guest Flows use the existing local history and session stores. Reading local records can insert a shelf after hydration.
- The SSR catalogue window covers 12 Journeys, 24 episode records, 8 Flows and 4 Library entries. The episode read runs in parallel. Parent and taxonomy lookups are batched by ID. Out-of-window guest records trigger one additional HTTP request for up to eight public entries, with a batched parent lookup when needed. No production is opened for discovery.
- Current publication metadata lacks running times. The original release used an offline index generated before each build. The index and its generator have since been removed. This command reads public productions and saves only durations by immutable revision. Until indexed, a new revision shows the saved time without a fabricated percentage. A film outside the episode window can lack a duration. Series do not assume a single episode represents the whole Journey.
- Storage artwork gets a content-versioned URL and a responsive WebP variant. The server checks publication access before consulting a 32-entry process cache. A cold variant costs a storage read and image conversion. The browser can reuse it for an hour. External HTTPS assets keep their original URL. Sharp was already installed transitively and is now a declared server dependency.

## Reproduction

Build with `npm run build`. Set `WISNIP_FLOW_CHROMIUM` to a local Chrome executable. Install Lighthouse 13.0.3 under `node_modules/.cache/home-tools` and run `node scripts/bench/home.mjs final`. Use a fresh output name to preserve earlier artifacts. Setting `SKIP_LH=1` skips Lighthouse. Set both `HOME_HISTORY=1` and `SKIP_LH=1` for the published catalogue playback exercise. That exercise assumes one film and two indexed Flows. The separate Vitest browser test uses a local account fixture, placeholder image responses and a larger synthetic catalogue.

Measurements use three fresh Lighthouse browser runs per preset after viewport checks on the running server. Image variants may therefore be warm on the server. Browser transfer totals include cross-origin storage responses. Results exclude hosting latency and do not predict field performance.

## Results

| Lighthouse median | Desktop before | Desktop after | Mobile before | Mobile after |
| --- | ---: | ---: | ---: | ---: |
| Performance | 93 | 99 | 72 | 90 |
| Accessibility | 100 | 100 | 100 | 100 |
| Requests | 40 | 37 | 40 | 37 |
| Transferred bytes | 2,136,273 | 292,833 | 2,134,953 | 292,833 |
| First contentful paint (ms) | 594 | 624 | 2,344 | 2,370 |
| Largest contentful paint (ms) | 1,789 | 745 | 12,613 | 3,262 |
| Total blocking time (ms) | 0 | 0 | 0 | 18 |
| Layout shift | 0 | 0.0001 | 0 | 0 |

[All runs](lighthouse.json) include the mobile performance range of 88–90. Desktop cleared the requested threshold. Mobile fell short of above 90 and recorded up to 69 ms of blocking. The cold browser numbers do not measure guest-history insertion.

Chrome showed no Home canvas context, audio context, player iframe or production request at the six tested widths. The single 16:9 thumbnail measured 312 × 175.5 px on desktop and tablet, 296.45 × 166.75 at 393 and 271.56 × 152.75 at 360. The [signed-in fixture](home-signed-in.png) includes a missing banner and poster, five valid positions, a stale revision excluded from the shelf and a Library entry. The fixture uses plain placeholder responses for published images. The guest test also covered a saved episode outside the initial window. Keyboard entry opened the requested episode in the player. The published guest film advanced from 83 to 83.2 seconds on both desktop and mobile. Fresh Watch advanced to 0.25 seconds. More Details left the player unloaded. Flow, Journeys and Library navigation worked. The fixed mobile navigation can cross content while scrolling. At the [end of the 360 px page](footer-360.png) all footer links were actionable with about 40 px clearance.

Type checking and the production build passed. The regression suite had 647 passed, 9 skipped and 1 failed. The AI refinement persistent empty reply case hit the same GraphRecursionError at 25 steps recorded before the Home branch. No AI or playback engine files changed.
