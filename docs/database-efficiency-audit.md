# Wisnip database efficiency and security audit

Baseline `main` at `b10c01b`. Changes are local on `audit/database-efficiency-security`. Live access consisted of read-only catalogue, advisor, aggregate log and statement-statistics queries. The migration was exercised against disposable PGlite databases.

## Live evidence

| Observation | Evidence and interpretation |
| --- | --- |
| PostgREST session configuration | `pg_stat_statements` attributed the normalized top-level transaction setup statement to the PostgreSQL `authenticated` role. It showed **331,382,891** calls at both 05:06:14 and 05:11:38 UTC on December 11. Anonymous calls increased from 15,730 to 15,841 between nearby samples. Statistics had last reset at 01:13:28 UTC on November 25. A database role and normalized statement cannot identify a calling application or account. |
| Query duration | The authenticated setup family had 6,069,491.8 ms of cumulative execution time, about 0.018 ms per call. The supplied snapshot shows catalogue at 9,475 × 13.13 ms and 3,447 × 11.57 ms, resource batching at 2,588 × 6.15 ms, and Flow discovery at 931 × 19.69 ms. These are lifetime means for statement families and give no latency distribution. |
| Database and logs | The sampled database size was 29,742,771 bytes, about 28.4 MiB. The available 24-hour stream contained 7,783 edge events and 14 PostgREST log events. These event counts and the cumulative catalog counter cover different scopes and periods. The supplied PostgREST service scan reported no recent errors. |
| Schema drift | The live database lacked `public_catalogue_index(text[],uuid,integer)`, which is in the repository. The current app falls back to paginated `public_catalogue` reads if the index RPC is unavailable. Live also has a `delete_own_post` policy absent from the clean repository schema. Reconcile migration history before rollout. |

The third read-only sample at 05:22:29 UTC again returned **331,382,891**, with the same reset timestamp. The earlier anonymous counter increase confirms the database was receiving traffic during observation. The historical accumulation remains unattributed and the samples show no ongoing spike in that authenticated statement. No production limits, counters, settings, tables or grants were changed.

## Application request counts

Edge drove identical scenarios against production builds with a local HTTP fixture that recorded calls to the Supabase boundary. It supplied deterministic published content, a member session, and an admin role. Calls in this table count Supabase Auth and Data API requests. Realtime WebSocket handshake attempts are excluded and described separately. Timing is browser navigation-to-idle, including Playwright's 500 ms quiet window. It is a local sample, with no production latency or throughput inference.

| Scenario | Before → after requests | Before → after elapsed |
| --- | ---: | ---: |
| Guest Home, first visit | 8 → 7 | 1,568 → 2,145 ms |
| Guest Home, four warm navigations | 7 → 6 each | 795 → 693 ms median |
| Guest pinned Flow | 8 → 7 | 2,369 → 1,752 ms |
| Guest Journey | 6 → 5 | 1,829 → 1,209 ms |
| Guest Library entry | 5 → 5 | 1,270 → 1,018 ms |
| Guest Library list then client-side search | 4 → 4 | 1,612 → 1,135 ms |
| Member Home | 13 → 12 | 1,483 → 1,525 ms |
| Member Profile | 10 → 10 | 1,090 → 862 ms |
| Member Settings | 6 → 6 | 1,360 → 986 ms |
| Member Notifications | 8 → 8 | 868 → 782 ms |
| Member idle, three seconds | 0 → 0 | Fixed observation window |
| Admin Database | 9 → 9 | 869 → 975 ms |
| Warm sitemap, two requests | 1 → 1 each | 18, 18 → 25, 14 ms |
| Robots | 0 → 0 | 7 → 7 ms |

### Changes justified by the traces

- Home and the public layout previously issued identical active Edition requests during the same navigation. Both now use the lazy promise owned by the existing per-request context. Home made one Edition call instead of two on all five guest navigations and on the member navigation. Edition previews still load the selected draft and published Edition data stays request-fresh.
- A cold pinned Flow previously called `public_production` three times for the same entry and revision, for opening playback, narration and notes, and linked concepts. All three consumers now use one authorized read and the same resulting production details. A distinct exploration revision keeps its own authorization read. The trace recorded three → one production RPCs and one additional catalogue authorization during the optimized navigation. The Journey difference was a catalogue authorization call in the navigation trace. No Journey loader change accounts for that difference.

### Reviewed without changes

- Public loaders already share the validated viewer for a request. Profile made two `wisnip_profiles` requests with distinct projections (layout preferences and profile fields). Member cold navigation also starts the notification count and Realtime configuration in separate HTTP requests, each with an identity check. There is no shared private user cache.
- React Router owns request/revalidation. The package has no React Query dependency or invalidation layer. Public layout revalidation already skips same-route Flow filter changes when preview and OAuth parameters are stable. The measured Library search triggered one layout Edition read and one results read. A broad revalidation exemption could delay account, Edition or maintenance changes and was outside the measured fixes.
- The public layout deliberately shows the destination skeleton while React Router waits for new loader data. Home streams its Flow and Library shelves, but waits for Journey list, history and active Edition before resolving its featured item. Journeys waits for publication, child entries and the transcript needed for SSR. Library search awaits the filtered results; Library entry detail awaits its published record, relations and readable content. The warm Home estimate above is a repeated navigation with a warm process. The Library search row includes an actual client navigation. The fixture did not time skeleton paint duration separately.
- Published catalogue pages filter and paginate at the database boundary. The shared sitemap catalogue index is public and cached in-process; the warm sitemap requested only the anonymous discussion selection. The local fixture implements the index RPC, so the timings do not represent the live fallback. Robots made zero calls.
- Playback resource reads are batched behind published entry and pinned revision authorization. The trace measured production and catalogue reads, not a heavy resource-bearing production or live Storage throughput. Client preloading and playback engines were unchanged. The player interval tracks progress, with a separate throttled history write path.
- Library definitions and Library-entry playback use the existing publication checks. The Library-entry route reads the published entry and relation RPC in parallel. Cached production reads still authorize the current entry before reuse, and resource payloads still use the existing playback batch. The measured Library detail stayed at five requests. There was no evidence to justify suppressing a freshness or authorization read.
- Notification startup schedules one unread count and a private socket per signed-in document. It joins personal and shared topics, coalesces simultaneous unread requests, staggers shared signals, and defers token retrieval until near expiry. The HTTP fixture did not provide a WebSocket service. It observed two reconnect handshake attempts during three seconds of idle time in each build, and no new Auth or database calls during idle. This is failure-path traffic, not a live reconnect-rate estimate. Native delivery was covered separately by database and local notification integration checks.
- Admin Database issues six diagnostics RPCs, the cleanup log query, an Auth lookup and a role lookup on entry. No dashboard timer repeatedly calls those diagnostics. The admin AI event stream has scoped database fallback polling and a separate connection heartbeat, with cleanup on close. This audit did not establish traffic rates for active production AI streams.

## Database policies and security

The live advisor reported seven auth-initplan findings and two overlapping permissive SELECT findings. The seven existing rules already wrap the relevant authentication expressions in independent uncorrelated subqueries. The migration consolidates member eligibility and the owner identifier into one row-independent expression where both were required. On post insertion, the upload owner check reuses the row owner, which the same policy must match to the signed-in member. Other publication, target, timestamp and owner predicates stay in place.

| Advisor policy | Change |
| --- | --- |
| `wisnip_profiles.own_profile` | Combine owner and anonymous-session guard in the write check. Existing read scope stays in place. |
| `wisnip_posts.create_post` | Combine owner and anonymous-session guard, reusing the validated owner for upload paths. |
| `wisnip_flow_history.read_own_flow_history` | One eligible owner subquery for the read. |
| `wisnip_reactions.add_own_reaction` | Combine owner and anonymous-session guard while keeping target validation. |
| `wisnip_follows.own_follows` | Combine owner and anonymous-session guard in the write check. |
| `wisnip_history.write_own_history` | Combine owner and anonymous-session guard in the write check while keeping Journey and production checks. |
| `wisnip_posts.delete_own_post` | Update the existing live policy conditionally. Clean installs gain no new delete policy or grant. |
| `ai_models` and `ai_providers` | Use one SELECT policy per table with the former permissive union of `ai.use` and `ai.configure`. INSERT, UPDATE and DELETE still require `ai.configure`. |

The PGlite plan comparison used 20,000 Flow history rows across two member IDs and the stock AI fixtures. For Flow history, AI providers and AI models, the tested SELECTs went from two InitPlans to one. Before and after, the member saw only their 10,000 history rows and could delete only their own test post; an anonymous-auth member saw zero history and could delete zero posts. The outsider saw zero providers and models. The live-only policy was mirrored for this test, while the repository suites applied the same migration with that policy absent.

Median execution time from nine measured executions per query, after two warmups, was 6.90 → 5.74 ms for Flow history, 0.953 → 0.668 ms for AI providers, and 0.117 → 0.234 ms for AI models. The provider and model fixtures contained one and zero rows respectively, and a separate run reversed the AI models timing direction. The reproducible evidence is the plan shape and matching access results. Hosted timings and post-migration advisor status are pending rollout.

### SECURITY DEFINER review

- Live inventory found 49 definer functions in `public` and 22 in `wisnip_internal`. All 71 had an explicit empty `search_path`. Twelve public functions had effective anonymous EXECUTE and 45 had effective authenticated EXECUTE. Neither role could execute an internal definer. The warning counts describe effective privileges and require reviewing the intended entry points. [Anonymous definer advisor](https://supabase.com/docs/guides/database/database-linter?lint=0028_anon_security_definer_function_executable) · [Authenticated definer advisor](https://supabase.com/docs/guides/database/database-linter?lint=0029_authenticated_security_definer_function_executable)
- Anonymous functions mainly serve published catalogue, playback, media, discussions, taxonomy relations and maintenance status. The admin role helper reads only `auth.uid()`; anonymous EXECUTE also supports the anonymous discussion and media visibility policies that call it. Revoking it broadly would affect those reads.
- Authenticated application functions include owner-bound history and notification operations, staff workspaces, capability checks, administrative functions and public reads. Notification feed and unread scope comes from the caller's member identity through internal helpers. Administrative database tools check capability, privileged moderation and analytics check the super administrator role, and cleanup checks permission and confirmation. Trigger-only functions and internal helpers are outside the broad public application grants.
- Public playback RPCs resolve the published snapshot first. Resource batching accepts at most 16 requests per call and matches both resource and revision against published dependencies. The public discussion RPC filters moderated and unpublished targets. The definer boundary lets these APIs serve authorized public projections without granting clients direct access to draft or raw revision tables.
- The legacy live `wisnip_save_scenes` and `wisnip_write_item` RPCs check staff role. Their bodies allow the legacy `creator` role and use optimistic version checks. The latter updates legacy `wisnip_items` without a per-item owner predicate. Its intended scope requires confirming whether any live callers or remaining legacy staff depend on shared item editing. Ownership restrictions or grant removal were deferred pending that evidence.
- User and capability administration checks `users.manage`, and super administrator changes enforce typed confirmation and last-holder protection. Broadcast publication, withdrawal and listing require `content.publish`. Pruning requires super administrator. Cleanup preview and execution require their respective capabilities and execution validates the preview token. The diagnostic query-statistics RPC quotes the extension schema identifier and clamps its numeric limit.
- The generic audit-recording RPC accepts caller-supplied event labels from authorized staff while deriving the recorded actor from the authenticated principal. Treat trigger-generated records and caller-authored entries as different evidence. Restricting accepted events requires reviewing the legitimate AI and moderation callers. The leaked-password advisor remains a hosted Auth setting. The notification event table has RLS with no client-facing policies by design. No grants were changed by the migration.

## Files and verification

- Request-scoped Edition sharing in `app/public/data.server.ts`, `app/public/library-theme.server.ts`, `app/routes/home.tsx` and `app/routes/public/layout.tsx`.
- Flow production sharing in `app/public/flow.server.ts` and `app/public/production.server.ts`.
- Local migration `supabase/migrations/20261212100100_database_policy_efficiency.sql`. Supabase CLI generated the migration, and its version was placed after the notification migration so it can be applied in sequence.
- Typecheck and production build passed. The five focused database, notification, SEO and origin suites passed all 74 tests.
- The notification browser run passed all 32 checks. It confirmed one startup unread lookup, one Realtime configuration request and zero further requests during route changes or a 20-second idle window. It exercised unread state, read operations, pagination, mobile views, account switching, authentication and cross-account isolation. The local HTTP fixture does not validate production WebSocket transport.
- The migration suite passed all 21 checks after adding a regression test for eligible-owner writes and rejection of anonymous-auth and cross-owner writes.
- The complete suite finished with **497 passed, 7 skipped and 1 failed**. The remaining failure is the pre-existing Agent-mode assertion at `tests/ai-refinement.test.ts:158`, previously reproduced on an untouched baseline. The first run also had five renderer failures caused by the Windows checkout's CRLF runtime bytes differing from the browser's normalized inline-script bytes. The final run used the exact tracked LF bytes and those five cases passed. No runtime or rendering engine changes are included.
- The production-build Edge fixture passed signed-out educational SSR, canonical metadata, sitemap and robots checks. It exercised the library and Journey episode URLs, sign-in redirects and the published Flow transcript. Live playback throughput, live Realtime delivery and hosted publishing freshness were outside the fixture's coverage.

## Migration reconciliation and rollout

Production has `public.wisnip_notifications` and `public.wisnip_notification_unread()`, yet the recorded migration versions from December 8 onward contained only `20261208105304`. This establishes schema/history drift. It does not establish that the complete notification migration ran.

1. Export a production schema-only snapshot and list recorded versions using `supabase migration list --linked` from the intended linked project. Use read-only catalogue queries to compare notification tables, indexes, policies, grants, functions and trigger definitions against `20261212100000_notifications.sql`. Include the `realtime.messages` policy, notification prerequisites, and other missing recorded versions in the reconciliation.
2. Restore a production snapshot into staging. Rehearse reconciliation there. If the full effect of a missing migration is already present, record that version as applied with `supabase migration repair 20261212100000 --status applied --linked` against staging first. If objects differ or are missing, prepare and test a forward reconciliation SQL migration that preserves existing notification data. Replaying the historical notification migration wholesale risks collisions with existing objects.
3. After approval, use the staged reconciliation procedure against production and inspect `supabase db push --dry-run --linked`. Verify that the plan contains only the approved pending migrations. Apply with `supabase db push --linked` only after review. Confirm authenticated and anonymous notification and history behavior, rerun the policy advisors, and observe recent request rates. An advisor may still flag a wrapped authentication expression even where the execution plan uses one InitPlan.
4. The application changes use existing RPCs and can be deployed independently. Build and deploy the approved commit through the normal pipeline, then repeat Home, pinned Flow, Library, and notification checks. Roll back the application by redeploying the previous build. For a database rollback, restore the prior policy definitions from the schema snapshot in a reviewed forward migration.
