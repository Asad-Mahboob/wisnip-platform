# Intelligent Admin: implementation report

This report describes what was built on `feature/intelligent-admin`, the decisions behind it, how to deploy it, and what remains. The audit and the original plan are in [architecture.md](architecture.md).

## Status by requirement

| Area | Status | Where |
|---|---|---|
| Repository audit | Done | `architecture.md` §1 |
| Workspace navigation | Done: Overview, Productions, Resources, Flow/Journeys/Library/Subjects/Topics/Editions, Clusters and moderation, Users and permissions, Production team, Analytics, AI administration, Database and storage, System health, Audit log, Configuration, Platform settings | `app/components/admin/admin-sidebar.tsx`, `app/routes/admin/*.tsx` |
| AI sidebar | Done: persistent, resizable (pointer and keyboard), collapsible (Ctrl+I), expandable, full screen on mobile, lazy-loaded, super admin only | `app/routes/admin/layout.tsx`, `app/components/ai/*` |
| Ask / Plan / Agent | Done: modes enforced by the tool registry, not by prompts | `app/ai/tools/registry.ts` |
| Streaming, progress, approvals, cancel/retry/resume | Done: SSE with replay (`Last-Event-ID`), hash-bound approvals, typed confirmation for destructive actions | `app/routes/admin/ai-api.ts`, `app/components/ai/job-card.tsx` |
| Page context | Done: identifiers only, sanitized server-side; pages can publish a selection with the `wisnip:ai-selection` window event | `app/ai/context.ts` |
| LangGraph orchestration | Done: assistant graph with `interrupt` approvals; 15-stage production graph | `app/ai/graphs`, `app/ai/pipeline` |
| Provider and model registry | Done: model discovery, capability probes, roles, priority, routing with fallback and cooldown, usage tracking | `app/ai/models`, `app/ai/gateway.ts`, `/admin/ai` |
| Durable jobs | Done: leases, renewal, recovery, persistent checkpoints, `waiting_for_worker` pause and resume | `app/ai/jobs/runner.ts` |
| Tools over existing services | Done: productions, scenes, code, narration, subtitles, score, resources, catalogue (Flows, Journeys, Library, subjects, topics, editions), analytics, diagnostics, cleanup, team roles, flags, pipeline start | `app/ai/tools/*` |
| Production pipeline | Done; verified live (see below) | `app/ai/pipeline/production-graph.server.ts` |
| Render worker | Done: shared with MP4 export, sandboxed, deterministic frames, console errors, timings, serialized | `app/export/render.server.ts`, `app/ai/render/frames.server.ts` |
| Database audit and management | Done: measured diagnostics, dry-run cleanup, token-verified transactional execution, history, no SQL console | `20261209103000_database_management.sql`, `/admin/database` |
| Revision lifecycle | Done: hash dedupe, revision kinds, autosave slot, AI checkpoints, reference-aware cleanup | `20261209101000_revision_lifecycle.sql`, `app/studio/*` |
| Super admin authority | Done: users, super admins (typed e-mail confirmation, last-admin protection), team roles, delegated capabilities, configuration, maintenance, flags, budgets, retention, audit | `20261209100000_admin_authority_audit.sql` |
| Moderation | Done: reversible, audited hiding; hidden posts excluded from public reads | `20261209104000_cluster_moderation.sql` |
| Analytics | Done: aggregate-only RPC (member tables are owner-only under RLS) | `20261209105000_admin_analytics.sql` |

## Key decisions

- **No service-role key.** Background jobs run as the super administrator who started them. They use that user's current access token, held only in server memory and refreshed on every admin request. If the token lapses, the job pauses at its last checkpoint as `waiting_for_worker` and resumes when the owner returns. The database enforces job ownership on claim (`ai_claim_job`).
- **Capabilities are measured, not assumed.** Every model is probed for chat, tools, JSON schema, vision and streaming. Routing uses probe results, which declared overrides can only restrict, plus administrator-assigned roles and priority. Nothing in code names a model.
- **Approvals bind to exact arguments.** An approval stores the reviewed arguments. A decision is applied only if its canonical hash matches the paused request, only once, and only through the job's most recent approval.
- **One render path.** AI evaluation reuses the MP4 exporter's sandboxed Chromium session (`openRenderSession`), so frames match what export and playback produce.
- **Deterministic score.** A model chooses the musical direction (key, mode, tempo, mood, intensity per scene). Code composes the notes, so identical inputs produce identical revisions, which then deduplicate.
- **Nothing is published automatically.** The pipeline ends at a Studio draft, one AI checkpoint revision and an unlinked Flow draft. Narration audio must still be prepared in Studio (browser Kokoro), and publishing stays an approved human step.
- **Autosave is not history.** Autosaves live in a per-user slot (`studio_autosaves`) and never create revisions. Named saves of unchanged content reuse the existing revision.

## Security boundaries

1. **Route level:** `requireAiAccess` checks the super admin role and `wisnip_has_capability('ai.use')`. The other new workspaces use `requireAdmin`. Mutations validate request origin.
2. **Database level:** every AI table has RLS keyed on capabilities and ownership. AI, configuration, user, audit and cleanup capabilities are restricted to super administrators even if granted (`wisnip_internal.restricted_capability`). Audit rows are append-only.
3. **Tool level:** the registry filters by mode and capability, validates arguments with strict zod schemas (unknown keys such as `sql` are rejected), and audits every non-read execution. There is no raw SQL, shell or network tool.
4. **Credentials:** provider keys come only from `*_API_KEY` environment variables named in `ai_providers.api_key_env`. A provider base URL must use https, or http on localhost. Neither the key nor the token reaches the client or the logs. The client bundle check found only the help text naming the variable.
5. **Prompt injection:** tool results are labelled as data in the system prompt. Page context is reduced to identifiers. Model-produced code passes the sandbox import whitelist and ban list, and runs only in the opaque-origin runtime.

## Migrations (apply in order)

| File | Purpose |
|---|---|
| `20261209100000_admin_authority_audit.sql` | Capabilities, audit log, last-admin protection, user management, platform configuration, maintenance status |
| `20261209101000_revision_lifecycle.sql` | Content hashes, revision kinds, `studio_save_v2`, resource dedupe, autosaves, history |
| `20261209102000_ai_orchestration.sql` | Providers, models, conversations, jobs, events, approvals, artifacts, checkpoints, usage, lease RPCs |
| `20261209103000_database_management.sql` | Diagnostics, reference checks, cleanup preview and execute, cleanup history |
| `20261209104000_cluster_moderation.sql` | Reversible moderation, updated public read policy and discussions RPC |
| `20261209105000_admin_analytics.sql` | Aggregate analytics RPC |

Apply them with `supabase db push`, or paste them in order into the SQL editor. The application degrades gracefully until then: saves fall back to the v1 RPCs, and the new workspaces show a "migrations not applied" notice. After applying, open **AI administration**, choose **Discover models**, then **Probe enabled models**.

Environment: `NVIDIA_API_KEY` (required for AI), optional `NVIDIA_BASE_URL`, and `WISNIP_EXPORT_CHROMIUM` (required for frame evaluation; without it the pipeline skips rendering and says so).

## Verification

- `npx vitest run`: 378 passed, 4 skipped. The skipped tests are the opt-in live demo and existing export or render tests that need local binaries. Coverage includes:
  - `tests/database-migrations.test.ts`: 14 tests running every migration in PGlite as the `authenticated` role with RLS, covering exclusivity, job isolation, leases, last-admin protection, audit immutability, dedupe, autosave, cleanup protections and stale tokens, moderation and analytics.
  - `tests/ai-core.test.ts`: routing, retries, streaming parse, fallback, budgets, structured output repair, tool authorization, approval interrupt and resume executing each tool exactly once, rejection, resume after worker loss, cancellation.
  - `tests/ai-pipeline.test.ts`: end-to-end pipeline with a scripted model, a correction loop within budget, resume at the interrupted stage, and Agent-only enforcement.
  - `tests/ai-server.test.ts`: context sanitizing, credential resolution rules, approval single use.
  - `tests/ai-render.test.ts`: real Chromium frame capture (SVG and Three.js) and sandbox error reporting.
- `npm run build` succeeds. The panel is a separate lazy client chunk, and the public bundles only gain the maintenance notice.
- Browser checks:
  - The AI panel was rendered with scripted data at 1440×900 in light and dark and at 390×844: no console errors and no horizontal overflow.
  - Public home, Flow and Library were rendered against the live project with no errors.
  - Unauthenticated `/admin/ai` and `/admin/ai-api` (GET and POST) redirect.
- Live demo: `WISNIP_LIVE_AI=1 npx vitest run tests/ai-live.test.ts`. An Agent-mode request starts the pipeline through the assistant's `start_production_pipeline` tool, and the pipeline runs on NVIDIA models with real Chromium frames. Artifacts are written to `build/ai-demo/` (production JSON, frames, storyboard, evaluation, event log, model-call log).

### Live results (2026-12-09)

| Run | Outcome | What it taught |
|---|---|---|
| 1 | Failed after 22 min | The reasoning model timed out on scene code three times and was retried instead of replaced. The reviewer's JSON was truncated at 4,000 tokens, which failed a finished draft. A scene used an undeclared variable. |
| 2 | **Succeeded in 10 min**: "From Atoms to Crystals: The Birth of Table Salt", 7 scenes, 6 frames, 1 AI revision, 1 Flow draft, 23 model calls, about 104k tokens | Two correction rounds fixed some scenes. The reviewer scored the draft 4/10 and reported 4 scenes as remaining issues. |

Fixes made after run 1:
- Our own request deadline now falls back to the next model instead of retrying the same one.
- Structured stage outputs have 12,000 tokens of room.
- A failed review keeps the draft and records that the review was unavailable.
- Runtime errors are attributed to the scene that names the failing identifier.

Fixes made after run 2:
- A runtime lint rejects GLSL hex literals, int and float mixing, and React elements passed to `Object3D.add` before rendering.
- The scene contract now states these rules.

**Honest quality assessment:** the pipeline reliably produces a reviewable, structurally valid draft. Cinematic quality from current open models is uneven: some scenes render blank, and one scene showed wrong numbers despite the verified facts. The evaluation stage catches these and lists them for the human reviewer. Expect to finish AI drafts in Studio rather than publish them as delivered. Model choice matters most here; reassign the coding role in **AI administration** as better models appear.

## Limitations and remaining work

- **Migrations are not applied to the hosted project.** Applying them changes production schema and RLS, so it needs your approval. Everything was validated in PGlite against the full migration history.
- **Signed-in admin pages were not exercised in a browser.** That needs a super admin session. They typecheck, build and use the tested RPCs, and the panel itself was verified in isolation.
- **One worker process.** Jobs, leases and recovery are designed for several workers, but the in-memory delegated credential means a job resumes on a server its owner has contacted. A dedicated worker would need a per-job credential handoff.
- **Per-user AI permissions** are modelled (`wisnip_admin_capabilities` with `ai.*`) but deliberately locked to super administrators by `restricted_capability`. Granting them later is a one-line migration plus review.
- **Narration audio** is prepared in the browser (Kokoro), so AI drafts carry narration text and subtitles. Audio is synthesized when the draft is opened in Studio.
- **`catalogue_publish`** still republishes identical snapshots. The new `duplicateCataloguePublications` metric measures this; change it only if the numbers justify it.
- **Resource generation** creates at most two reusable code resources per job. Character rigs and textures beyond code modules remain manual.
- `pg_stat_statements` must be enabled in Supabase for statement-level measurements.
