-- Create mode: the collaborative creative workflow in Unified Studio. Conversations and jobs may
-- now record mode 'create' in addition to ask, plan and agent. Existing rows are unaffected.
alter table public.ai_conversations drop constraint if exists ai_conversations_mode_check;
alter table public.ai_conversations add constraint ai_conversations_mode_check
  check (mode in ('ask', 'plan', 'agent', 'create'));

alter table public.ai_jobs drop constraint if exists ai_jobs_mode_check;
alter table public.ai_jobs add constraint ai_jobs_mode_check
  check (mode in ('ask', 'plan', 'agent', 'create'));
