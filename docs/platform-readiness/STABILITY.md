# WISNIP 2.0 stability closeout

Base e1657e1 on main has the same tree as 6ce4deb. This pass builds on the [architecture and capability review](REPORT.md) and its [measurements](MEASUREMENTS.md). The earlier Home Lighthouse results, mixed-scene traces, six layout comparisons and 52 character checks are historical evidence on that identical base. They were not remeasured in this pass.

## Decision boundary

Begin supervised Flow and Journey production. Freeze broad infrastructure work. Public launch approval still requires a real staging rehearsal. The relevant threshold here is whether an author can safely iterate, recover, preview and release a revision and a viewer can use it. Neither a synthetic performance score nor evidence of a complete animated film is required.

## Findings and fixes

- P0 security boundary corrected. The sign-in loader, Google OAuth initiation and callback share public/return-path.ts. Checking only the incoming prefix allowed URL normalization to yield a path beginning with two slashes. The callback reconstructs a redirect from that normalized pathname. The helper now checks the normalized pathname too and falls back to the site root. tests/return-path.test.ts covers local paths, preserved episode/query/anchor and unsafe normalized returns, including the error path. No claim of a production incident.
- P1 review found no confirmed outstanding release-blocking defect in the exercised local workflows. Local checks do not establish live policy parity or third-party availability.
- P2 artwork recovery. The prior detail view rendered a failed image even though playback was independent. routes/public/journey.tsx now drops the failed source, preserving the existing gradient, caption and controls. The ref checks a failure that preceded hydration, and the error handler covers later failures. A different source can render normally. tests/home-browser.test.ts aborts media delivery and checks the Watch action before exercising playback, seeking and persistent history. This fallback does not fix an unavailable storage origin.
- P3 deferred. Shader and score startup tails, physical-device profiling, advanced characters, simulation, richer editing tools and long-form export optimization should be driven by observed production problems. The prior isolated cold shader wait reached 7.51 s. Slow initialization remains possible. No quality cuts or automatic preloading were added.

## Architecture and workflow evidence

The public React Router server loaders project catalogue pins into discovery, detail and account views. The public layout coordinates hydration, navigation, auth errors and guest state. Profile, notifications and settings depend on session state. Subject, topic, Library and information routes share catalogue or layout infrastructure. Clusters remain intentionally gated. Earlier guest smoke covered 18 destinations at three widths, including missing entries and signed-out redirects. Real screen readers, every OAuth provider error, actual email delivery and a populated member account were outside this pass. Local Vercel telemetry URLs may return 404 without the hosting integration.

Session cookies and private response headers are handled in lib/supabase.server.ts. Mutation origin guards, staff capability checks and database ownership policies complement one another. Studio edit permission does not imply publication permission. Local migration tests use PGlite and a Supabase base fixture. They exercise ordered migrations, roles, ownership, private media access, revision deduplication, stale version rejection, publication pins, duration updates, claims and policy visibility. They cannot verify deployed role grants, real Storage or live schema drift.

Studio workspace.tsx guards navigation with unsaved edits, offers recovery for an existing saved production and schedules autosave after 20 seconds of quiet. Make an initial explicit save and keep named checkpoints. Do not assume an unsaved new document or unapplied JSON survives a browser crash. The Studio API validates the caller, origin and mutation intent. Saving, choosing an active saved revision and republishing a catalogue pin are separate steps. Public playback follows the pinned revision. Older assets must remain available for retained releases.

The runtime coordinates the production clock, scene window, sandbox, subtitles, audio and interaction barriers. The browser fixture exercises Flow controls, responsive layouts, long Journey seeking, subtitles, Studio creation and document saves against a mock backend. Publication is verified at the local database and service layers separately, without a real user publishing to a hosted catalogue. No dependency, role, migration, renderer or character change was warranted.

## Manual release gates

1. Confirm the target schema and private artwork backfill against [Home rollout](../home-publication.md), review required environment values, configured origin, OAuth callback allowlist, cookie behavior and deployment secrets. This patch adds no migration, variable or dependency.
2. On staging, sign in, cancel, return to an episode and sign out. Exercise viewer, editor and publisher boundaries with distinct accounts. Confirm private media and draft visibility.
3. Save a disposable production, reload, recover an autosave, reject a stale save, publish and repin a revision. Verify from a clean viewer, test guest-to-member history and roll back the pin. Test a physical phone and a representative full-length export before committing to scale.
4. Deploy only after approval. Preserve the previous application and hashed assets for rollback. No database rollback is needed for this patch.

## Final verification on this branch

- npm run typecheck with --noUnusedLocals --noUnusedParameters passed under strict tsconfig. npm run build passed. Existing build and React Router future-flag warnings remain.
- Vitest with two workers, Chromium, FFmpeg and ffprobe completed in 197.80 seconds. 654 passed, zero failed, nine skipped across 72 files. Baseline 652 passed with the same skips. Additional tests cover authentication return paths. The browser fixture also checks failed Journey artwork. The MP4 smoke encoded 12 frames in 4.75 seconds. This does not qualify long exports.
- Eight opt-in live AI cases and one optional Kokoro synthesis test skipped. Provider access, live tool costs and fresh neural voice generation remain unverified.
- scripts/verify/studio-interactive-e2e.mjs passed 11/11 against local mock staff and draft data. Author scrub reached frame 420, viewer blocked at 195, the production control enabled continuation, the light branch played and invalid JSON was refused. [Blocked viewer screenshot](studio-viewer-blocked.png).
- CHECK_UI=1 with scripts/bench/journey.mjs passed at 1366, 768 and 393 CSS pixels using the local build and published The Scene Beyond Seen as a guest. Verified poster decoding, no pre-Watch iframe or production requests, advancing playback, seek, captions, fullscreen, navigation away, stopped acknowledgments and resume. Desktop Chrome with viewport emulation is not physical phone verification.

No new application launch blocker was reproduced. Recommend merging after review and freezing broad platform development for content production, with staging checks before public rollout.
