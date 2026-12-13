# Open-ended execution and resource measurement

Branch: `feature/unified-ai-intelligence`

## Implementation status

- **Adaptive generation:** model requests now use task complexity (standard vs demanding) and the
  configured/provider model allowance. The former gateway-wide 4k default and assistant 12k/16k
  ceilings are removed. Continuations still join partial output and never mark truncated output as
  complete.
- **Timing:** the existing 120 s first-token and 75 s inactivity watchdogs remain configurable per
  model; streamed requests have a longer 900 s inference ceiling. Active progress resets inactivity.
- **Persistent execution:** durable jobs, LangGraph checkpoints, leases, pause/cancel/redirect and
  budget extension persist across worker slices. Assistant corrective nudges are no longer capped at
  two; the configurable job budget and repeated-result detector remain the safety boundaries.
- **Telemetry:** provider-reported prompt, completion, reasoning and cached-prompt tokens plus
  first-token latency are retained when supplied. Missing provider measurements remain unavailable.
  Job events now include live elapsed time, active time, token totals and model/tool call counts.
- **Administrator experience:** job cards expose a compact expandable live statistics panel; the
  existing controls continue to pause, cancel, redirect, extend and resume jobs.
- **Persistence:** `20261215100000_ai_execution_telemetry.sql` adds nullable detailed usage fields
  without changing existing rows or security policies.

## Verification

- Focused regression: 68 tests passed across migrations, orchestration, pipeline, rendering and server
  authorization.
- `npm run typecheck`: passed.
- `npm run build`: passed, with existing Vite chunk-size/future-flag warnings only.
- Live NVIDIA production benchmark: not run in this environment because `NVIDIA_API_KEY` is not
  configured. No live token/time/quality values are invented. Run the opt-in live benchmark after
  configuring credentials and retain its production JSON, resources, frames, transcript and report.

## Remaining limitations

Provider-specific maximum context/output limits cannot be inferred reliably from an OpenAI-compatible
`/models` listing; they remain unavailable unless the endpoint reports them or the administrator sets
`ai_models.max_output_tokens`. Audio synthesis and narration verification still depend on the existing
browser preparation path. The migration must be applied before the new nullable usage columns can be
written to hosted Supabase.
