# Home publication efficiency

This change keeps the existing Home design and the published catalogue as the source of truth. No runtime, player or production document is needed to calculate durations on Home.

## Publication and visibility

The migration stores total scene frames divided by FPS in a private table keyed by immutable revision. Studio publication and catalogue insertion triggers populate it. The migration also fills existing Studio pointers and current catalogue pins. Invalid timing data yields no duration. A Studio revision alone cannot silently replace an episode already pinned in the catalogue. Publish the new pin there to switch public playback and duration together.

Home requests one bounded metadata projection in place of the global 24-episode page. The RPC joins the visible catalogue to durations for pinned summaries and episodes. A parent total includes every visible episode, even beyond the old page window. If any visible episode has unknown length, the parent total is omitted. Home only needs the first episode per displayed parent and explicit history selections. Personal progress always uses the specific revision and never the series total. Timestamps without a known duration remain usable.

When the same source is used again, publication lists its immutable private folder before doing any conversions. Missing WebPs are generated sequentially at widths 480, 800, 1280 and 1920 with the original quality setting of 82 and no enlargement. Publishing advances the catalogue pointer only after preparation succeeds. An upload failure may leave private files for retry. Replacing an original changes its content-addressed folder and versioned public URL. Old files remain available to other publications that still reference their original. Banners, posters, episode artwork, external URLs and release stills retain their existing roles.

The delivery route checks current publication access even for process-cache hits. Public requests never invoke Sharp. Unprepared artwork uses the original short-lived signed redirect. Browser caching for variants remains private for an hour. A previously downloaded copy may remain visible until expiry. The 32-entry process cache shares pending reads and bytes, with no requirement that a serverless instance survive. There is no new shared CDN cache of private responses. See [Vercel cache control](https://vercel.com/docs/headers/cache-control-headers) and [function scaling](https://vercel.com/docs/functions/concurrency-scaling).

## Guest progress

The existing IndexedDB owner and entry keys also hold revision-specific Journey positions. Journey updates can move backwards. They stay out of Flow discovery hints. Progress is sampled during playback and saved on pause, visibility change and departure. The existing per-tab fallback still works if storage is restricted. Browser data deletion, private browsing and abrupt termination can lose local progress. This does not provide cross-device guest history.

The browser rotates the guest owner when an account claims local history. Journey claims use the existing bounded history endpoint and a separate database RPC. The RPC checks the JWT owner and current visible revision, ignores stale claims and preserves an existing account row, including completed entries. Historical revisions are retained without transferring their timestamps to a new cut.

## Rollout after approval

1. Test the migration against a staging snapshot. Apply [20261221150000_home_publication_efficiency.sql](../supabase/migrations/20261221150000_home_publication_efficiency.sql) before deploying the code. Budget for a one-time read of pinned snapshots. Verify RLS and the new RPCs in the target environment.
2. Prepare existing published artwork before switching traffic. This is a one-time optimization for legacy releases. The helper enumerates the public catalogue and never publishes pending draft changes. Use the intended Supabase URL and publishable key. Verify the printed origin in dry-run mode. For an approved write, supply a short-lived super administrator session through the environment. Never commit session credentials.

```powershell
node_modules/.bin/esbuild.cmd scripts/prepare-published-artwork.ts --bundle --platform=node --format=esm --packages=external --outfile=node_modules/.cache/prepare-published-artwork.mjs
node --env-file=.env node_modules/.cache/prepare-published-artwork.mjs
# Only after approval, with WISNIP_ADMIN_ACCESS_TOKEN set
node --env-file=.env node_modules/.cache/prepare-published-artwork.mjs --apply
```

3. Deploy the application after approval. Verify an ordinary publish, an artwork replacement, anonymous delivery and unpublishing. Inspect Storage egress, function duration and error rates. If a deployment is rolled back, leave the additive schema in place while clients can still use the new endpoints.
4. Future publication through the shared catalogue service prepares new variants automatically. Direct SQL clients bypass that service and must arrange artwork preparation separately. Scheduled releases outside the backfill window may initially use the original. There is no duration refresh command or deployment per release.


## Local measurements

The merged release at a947864 and the refinement were run as production builds in Chrome. Both used the same loopback HTTP fixture with the published catalogue and original banner for The Scene Beyond Seen. For timing, the fixture returned equivalent metadata in the baseline and projected formats, and served the matching pre-generated variants. The database tests separately exercised real migration SQL in PGlite. RPC counts are observed HTTP requests rather than PostgreSQL execution plans. No migration was applied to the hosted project.

Three independent Node processes each served a first Home navigation and two warm visits. The harness contacted robots.txt first to detect server readiness. Cold here means an empty Home and image cache, excluding boot time. A server fetch probe counted backend requests and a Sharp probe counted conversions. The browser reused its cache on warm visits. The fixture held the persistent bytes outside the application process. There was no Vercel deployment, billing observation or direct measurement of production cold starts.

| Median or count | Main | Refinement |
| --- | ---: | ---: |
| Cold document TTFB | 221.7 ms | 112.5 ms |
| Warm document TTFB | 34.3 ms | 20.7 ms |
| Cold banner request duration | 264.7 ms | 38.3 ms |
| Cold catalogue and status calls including banner | 8 | 8 |
| Warm backend calls | 6 | 6 |
| Storage requests per cold / warm visit | 1 / 0 | 1 / 0 |
| Storage response body for the cold 1280 px banner | 1,092,579 B | 24,972 B |
| Public conversions across three fresh processes | 3 | 0 |

The storage response body shrank by about 97.7% for this asset. The browser already received a compressed WebP on main. Its banner transfer remained 25,272 B including the browser's header allowance. The four stored variants together use 90,372 B for this original. Publication pays one listing, one source download and up to four conversions and uploads per new original. The local legacy preparation exercise used two fixture paths, yielding eight uploads and two reads on the first pass and no new uploads or reads on the second. There is still a public artwork request on an uncached browser. Actual execution cost and CDN hit rates depend on the deployment. The small sample and simulated backend do not support attributing the document timing difference to database speed.

[Desktop](home-publication/1366.png) · [Tablet](home-publication/768.png) · [Mobile](home-publication/393.png) · [Run data](home-publication/measurements.json)

The guest captures at 1920, 1366, 1024, 768, 393 and 360 pixels were byte-identical to the matching main screenshots. No canvas context, audio context, player iframe or production request was observed during discovery.

### Matched Lighthouse checks

Three runs per device preset and build used Lighthouse 13.0.3 against the same local catalogue, viewport warmup and Chrome configuration. The following are medians. Vercel telemetry endpoints were absent locally on both builds. The request counts include those two requests. Successful JavaScript totals include only script responses with status 200.

| Metric | Desktop main | Desktop revised | Mobile main | Mobile revised |
| --- | ---: | ---: | ---: | ---: |
| Performance | 100 | 99 | 90 | 90 |
| Accessibility | 100 | 100 | 100 | 100 |
| LCP (ms) | 703 | 740 | 3218 | 3250 |
| FCP (ms) | 608 | 608 | 2329 | 2334 |
| Speed Index (ms) | 608 | 610 | 2329 | 2334 |
| TBT (ms) | 0 | 0 | 0 | 2 |
| CLS | 0 | 0 | 0 | 0 |
| Requests | 37 | 37 | 37 | 37 |
| Browser transfer (B) | 292830 | 293232 | 292830 | 293230 |
| Script transfer (B) | 148220 | 148583 | 148220 | 148583 |
| Decoded scripts (B) | 407398 | 408739 | 407398 | 408739 |

The intermediate mobile build imported validation code for the image widths. It requested 24 scripts totalling 178,971 transferred bytes including a 29,439-byte schema chunk. After isolating the constants, all six final reports show 22 scripts and no schema chunk. The remaining JavaScript difference from main is 363 transferred bytes. The final performance score is one point lower on desktop than the paired main run. LCP rose slightly on both profiles. These local samples cannot establish the direction of a field performance change.

### Browser restarts and regression results

[Restart samples](home-publication/restarts.json) · [Desktop resume](home-publication/resume-1366.png) · [Mobile resume](home-publication/resume-393.png)

Chrome was closed and relaunched three times per width and branch with a persistent browser profile. An 83-second position for a 417-second episode was seeded once, in the original session store on main and the guest IndexedDB record on the refinement. A separate browser regression exercises actual Watch, seeking, restart, Resume, details and account claim. The timing exercise used desktop Chrome and an emulated mobile viewport, without CPU or network throttling.

| Median after restart | 1366 px | 393 px |
| --- | ---: | ---: |
| Main restored | 0/3 | 0/3 |
| Revised restored | 3/3 | 3/3 |
| Navigation to progress element | 292.8 ms | 273.6 ms |
| HTML response end to progress element | 187.7 ms | 204.4 ms |
| Navigation to second animation callback after insertion | 627.0 ms | 591.3 ms |
| Additional history HTTP requests | 0 | 0 |

The DOM measurement excludes browser launch. The animation callback is a rendering opportunity, not proof of a specific display paint. Main had no post-restart restoration time. An ordinary same-session reload restored the element in 83 versus 68 ms on desktop and 64.7 versus 61.4 ms on mobile. The desktop shelf insertion on reload had the same 0.0408 layout shift on both builds. Mobile reload and all measured restarts recorded zero. Out-of-window history can still require a bounded lookup.

The Journey detail page reads the selected episode's current revision from IndexedDB when the guest has no explicit timestamp or account position. Home links include the episode and timestamp directly. Session storage remains a fallback. Opening a series without an episode selection continues to use the existing episode selection rules.

The production build and type check passed. The full run had 649 passed, 9 skipped and one failure. After additional test coverage, the four focused files passed all 30 tests. The isolated AI suite on unchanged a947864 also failed only the persistent empty reply case at the same recursion limit of 25. No AI changes were made.

## Production checklist and rollback

- Record the current application deployment, migration history and a recoverable database backup. Confirm the intended project, private bucket, administrator role and available execution window. Check for pending migrations before applying only the reviewed migration through the normal migration runner. Do not enable a public bucket or deploy the new publisher first.
- After the migration, verify the two triggers, the private running_times table, the two variant policies and the grants on wisnip_home_details and wisnip_claim_journeys. Compare a known Flow and episode to their pinned frames and FPS, test a hidden episode and reject a cross-owner claim. Confirm that anonymous users cannot read unpublished variants.
- Follow the dry run and approved backfill above. Re-run after concurrent publications or an interrupted upload. Confirm the prepared originals now require zero uploads, then clear the temporary credential. Release the application, test from a new browser profile, republish one controlled revision and check a new artwork URL, old-version rejection, progress and sign-in. Observe storage reads and function errors before broadening traffic.
- If backfill fails, keep the prior application serving traffic and retry. If application verification fails, restore the recorded prior application first. Its offline duration index may be stale and guest Journey progress will again be session-scoped on that version. Keep the additive schema and original objects. Preserve IndexedDB and account history. Pre-generated files need no cleanup for rollback.
- If the database change itself breaks publication, pause publication, roll back application traffic and use a separately reviewed corrective migration. Remove the new triggers before their functions, revoke the new RPC grants and remove the variant policies only after dependent clients have drained. Preserve running times until recovery is verified. Do not drop existing history, media or catalogue snapshots. Invalidate access immediately at the publication boundary, allowing for the existing private browser cache lifetime.
