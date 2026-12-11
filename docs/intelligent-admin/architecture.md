# Intelligent Admin: architecture audit and implementation plan

Branch: `feature/intelligent-admin`. Nothing has been deployed, published or migrated.

## 1. Audit of the existing system

### Authorization

| Layer | Finding |
|---|---|
| Server | `app/lib/admin.server.ts` exposes `requireAdmin` (super admin via `admin_roles`) and `requireProductionStaff` (super admin or delegated `wisnip_team_roles`). Results are memoized per request. |
| Database | Every admin table relies on RLS through `wisnip_current_admin_role()` and `wisnip_has_team_role()`. The server uses the **user's session** and the publishable key. There is no service-role key, by design (README). |
| Mutations | `validatedMutationOrigin` enforces exact-origin checks on every action. |
| Gaps | No audit trail. No protection against removing the last super admin (`admin_roles` is not managed by the app at all). No feature flags or maintenance mode. Team management accepts raw UUIDs and records no history. |

Consequence for AI: the AI layer must act **as the signed-in super admin** through the same RLS-enforced client. It cannot hold a database credential of its own, and it does not need one.

### Productions and revisions

- `productions` (mutable working draft, optimistic `version`), `production_scenes` (scenes, rewritten on every save), `production_revisions` (immutable snapshots), `productions.published_revision_id` (pinned publication).
- `studio_save(document, expected, label)` writes the draft and inserts a revision **only when a label is given**. Unlabelled saves are already non-revisioning, and Studio has no timer-based autosave.
- **Root causes of unnecessary revisions** (static analysis; no live statistics were available):
  1. Named saves never compare content, so saving the same production twice under a name creates two identical snapshots.
  2. Resource saves (`studio_save_resource`, called from Resources, narration and export) always create a revision. Re-saving an unchanged resource duplicates its full document.
  3. Narration `?regenerate` re-encodes and re-saves identical settings. Each attach of an identical prerender MP4 creates a **new resource** (`p_new: true`) whose storage object is shared but whose revision rows are duplicated.
  4. `catalogue_publish` inserts a new publication snapshot even when the snapshot is identical to the current one.
- `studio_save` deletes and reinserts every scene row on each save. Write amplification is proportional to scene count. This is kept because published reads do not depend on it, and scene rows are small next to snapshots.

### Resources

Content-addressed storage objects (`sha256.ext`) in `wisnip-stage8-media`. No deletion policy exists, which is good for safety. There is also no orphan detection. Archival is guarded by `guard_admin_archive`, which walks JSONB documents for references. That is the dependency model cleanup must reuse.

### Rendering

`app/export/render.server.ts` already drives headless Chromium (Playwright Core) against the exact sandbox bundle. It blocks all network access except a synthetic origin, enforces per-frame deadlines and captures console errors. Representative frame capture and evaluation **reuse this pipeline** instead of creating a second renderer.

### Database observability

No live database access, `pg_stat_statements` output or query plans were available in previous rounds or in this one (no service role, database URL or running Docker daemon). Index recommendations in `docs/sql/recommended-query-optimizations.sql` remain unverified.

**Decision:** the database workspace measures through super-admin-gated, read-only `security definer` diagnostic functions that query `pg_stat_user_tables`, `pg_stat_user_indexes`, `pg_class` sizes, revision statistics and duplicate hashes. Optimization becomes data-driven from inside the product. No index is added speculatively in this branch.

### Weaknesses found

- The admin navigation has no workspace for system, AI, database, audit or configuration.
- The `catalogue` route (566 lines) handles seven sections. It is reused and only extended with links.
- Revision lists load every revision of every production for choices (`productionChoices`). This is unbounded.
- There is no audit log for publish, permission, archive or cleanup operations.
- A `tar` advisory comes from `kokoro-js → onnxruntime-node`. It predates this branch and was not introduced by it.

## 2. NVIDIA model verification (measured 2026-12-09)

`GET /v1/models` listed 32 models. Probing chat, tool calling, `json_schema` structured output, image input and streaming showed:

| Model | Chat | Tools | JSON schema | Vision | Stream | Notes |
|---|---|---|---|---|---|---|
| nvidia/nemotron-3-ultra-550b-a55b | ✓ | ✓ | ✓ | ✗ | ✓ | reasoning field |
| nvidia/nemotron-3.5-super-vl-120b-a12b | ✓ | ✓ | ✓ | ✓ | ✓ | reasoning field |
| nvidia/nemotron-3.5-lightning-30b-a3b | ✓ | ✓ | ✓ | ✗ | ✓ | fast |
| nvidia/nemotron-3-nano-omni-30b-a3b-reasoning | ✓ | ✓ | ✓ | ✓ | ✓ | |
| nvidia/nemotron-3.5-bolt-e4b | ✓ | ✓ | ✓ | ✓ | ✓ | smallest/fastest |
| minimaxai/minimax-m3.1-flash | ✓ | ✓ | ✓ | ✓ | 429 | rate limited during probe |
| stepfun-ai/step-5-preview | ✓ | ✓ | ✓ | ✓ | ✓ | |
| poolside/laguna-xs-2.1 | ✓ | ✓ | ✓ | ✗ | ✓ | coding |
| thinkingmachines/inkling-2-small | ✓ | ✓ | ✓ | ✓ | ✓ | 17 s latency |
| moonshotai/kimi-k3.1-pro | 503 overloaded | | | | | |
| mistralai/mistral-large-4-1t-a52b, z-ai/glm-5.3-flash | timeout (60 s) | | | | | |
| google/gemma-3-12b-it, nvidia/cosmos-reason2-8b | 404 for this account | | | | | listed but unavailable |

Conclusion: the model listing is **not** a reliable statement of availability or capability. The registry stores **probed** capabilities with timestamps, routing excludes models whose last probe failed, and the probe can be re-run from the AI workspace. No model is hardcoded. Defaults are chosen by capability and measured latency.

## 3. Target architecture

```
app/ai/
  providers/      OpenAI-compatible provider (NVIDIA), errors, retry/rate-limit, streaming parser
  models/         registry (configured + probed capabilities), probe, capability router
  graphs/         LangGraph graphs: assistant (ask/plan/agent), production pipeline
  tools/          typed tool registry; each tool wraps an existing Wisnip service
  persistence/    Supabase checkpoint saver, conversation/job store (+ in-memory store for tests)
  jobs/           job runner: leases, bounded concurrency, cancellation, recovery, budgets
  render/         frame capture worker built on app/export/render.server.ts
  context.ts      page/entity/selection context sanitizer
  policy.server.ts  AI permission checks (super admin only in this release)
app/components/admin/ai/   lazy-loaded sidebar (never imported by public routes)
app/routes/admin/ai-api.ts, ai.tsx, database.tsx, system.tsx, audit.tsx, configuration.tsx, users.tsx
supabase/migrations/2026120910*.sql
```

Separation: graphs depend on a `ModelGateway` interface and a `ToolContext` interface, never on HTTP or Supabase directly. Presentation consumes a typed event stream (`ai-events.ts`).

### Security boundaries

1. **Server:** every AI endpoint calls `requireAiAccess` (super admin plus the `ai.use` capability). Tool execution re-checks the tool's own capability.
2. **Database:** all AI tables have RLS restricted to `wisnip_current_admin_role() = 'super_admin'`. `ai_conversations` and `ai_jobs` also require `owner_id = auth.uid()`. RPCs re-check the role. A hidden panel is not the control.
3. **Model boundary:** models never receive credentials, never run SQL and never run arbitrary server code. Tools are narrow zod-validated operations. Generated scene code runs only in the existing opaque-origin sandbox inside headless Chromium, with no network access, a frame deadline and a capped viewport.
4. **Approval:** tools are classified as `read`, `memory` (creative project memory), `draft` (reversible draft mutation), `sensitive` (publish, permissions, cleanup) and `destructive`. *(Superseded: the Ask/Plan/Agent/Create modes were replaced by one conversation with server-enforced turn authority — see [../unified-intelligence/report.md](../unified-intelligence/report.md).)* `draft` tools run when the human asked for a change; publication and administration require an explicit request; `sensitive` and `destructive` tools pause the graph (LangGraph `interrupt`) until the super admin approves the exact previewed arguments.
5. **Audit:** every tool mutation, approval decision, permission change, configuration change and cleanup writes `wisnip_audit_log` (actor, action, target, timestamp, change summary) through a definer function that sets the actor from `auth.uid()` so it cannot be forged.
6. **Secrets:** `NVIDIA_API_KEY` is read only in `*.server.ts` modules. Provider rows store the **name** of the environment variable, never the key.

### Durable jobs without a service-role key

A job runs in a server worker as the super admin who started it, using that user's current access token. The token is refreshed on every authenticated contact from the admin UI and held only in memory. Job state, events and LangGraph checkpoints are stored in the database after each node. If the process restarts or the token expires, the job moves to `waiting_for_worker`. It resumes from its last checkpoint when the owner next contacts the server, and resumption re-claims the lease. Leases expire, so two workers cannot run the same job. Remote workers can later implement the same lease protocol with their own credential.

### Revision lifecycle

| State | Storage | Permanent? |
|---|---|---|
| Working draft | `productions.document` + scenes (existing) | mutable |
| Autosave | `studio_autosaves` (one row per production and user, upserted) | overwritten |
| AI checkpoint | `ai_job_artifacts` (job-scoped draft documents) | removed by retention |
| User checkpoint | `production_revisions` with `kind = 'checkpoint'` | retained until retention allows cleanup |
| Historical revision | `production_revisions` with `kind = 'named'` | kept |
| Published revision | referenced by `published_revision_id` or catalogue manifests | never deleted |

Deduplication uses a stored generated `content_hash` (md5 of canonical `jsonb` text, excluding identity and timestamps for resources). `studio_save_v2` reuses the latest revision when its hash is identical. Resource saves reuse identical latest revisions. `catalogue_publish` reuses the current publication when its snapshot is unchanged.

Cleanup is preview-first: `admin_cleanup_preview` returns candidate rows, the reason each is a candidate, dependency checks and estimated bytes. `admin_cleanup_execute` re-derives the same candidates **inside one transaction** and refuses to run if the preview token (a hash of the candidate set) has changed. Published, pinned, referenced, newest-N and active-job rows are always excluded.

## 4. Milestones

1. Migration: authority, audit, configuration, AI tables, revision lifecycle and diagnostics.
2. AI core: provider, registry, probe, router, retry/budget, checkpoint saver, job runner.
3. Tool registry and assistant graph with Ask, Plan and Agent modes and approvals.
4. Production pipeline graph with research, objectives, storyboard, art direction, resources, scenes, narration and subtitles, score, assembly, render, evaluate, correct and finalize.
5. Rendering worker for frame capture and evaluation.
6. Admin UI: navigation, global AI sidebar, AI workspace, database workspace, system, audit, configuration, users.
7. Revision dedupe integration in Studio and resource paths.
8. Tests, typecheck, build and browser verification.
