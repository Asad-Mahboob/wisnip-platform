-- The AI's logical Studio workspace, persisted per conversation across turns: focus, observations
-- (labelled by perception and by the draft version they were made on), findings and measured
-- narration durations. Live facts are re-derived from the saved draft each turn and are not stored.
--
-- • Additive and nullable-by-default: existing conversations read as an empty workspace.
-- • The existing owner-only, ai.use-gated RLS policy on ai_conversations covers the column; no new
--   grant, policy or function is added. Size is bounded so a runaway tool cannot bloat the row.
alter table public.ai_conversations add column if not exists workspace jsonb not null default '{}'::jsonb;
alter table public.ai_conversations drop constraint if exists ai_conversations_workspace_check;
alter table public.ai_conversations add constraint ai_conversations_workspace_check
  check (jsonb_typeof(workspace) = 'object' and pg_column_size(workspace) <= 262144);
