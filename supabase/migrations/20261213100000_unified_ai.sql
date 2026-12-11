-- Unified Wisnip AI: one conversational experience instead of Ask, Plan, Agent and Create modes,
-- creative project memory, and the one-click permission request.
--
-- • New conversations and jobs record mode 'unified'. The legacy values stay valid so existing
--   conversations and unfinished jobs keep their meaning; no existing row is rewritten.
-- • ai_approvals accepts risk 'authority': the human's one-click permission for the AI to change
--   drafts in the current request. Decisions use the existing audited approval flow.
-- • ai_creative_projects holds structured creative memory (proposals, human-approved decisions,
--   questions, production links, scene progress, Library concepts) owned by one super administrator,
--   attached to conversations so long projects such as Journeys continue across conversations.

alter table public.ai_conversations drop constraint if exists ai_conversations_mode_check;
alter table public.ai_conversations add constraint ai_conversations_mode_check
  check (mode in ('unified', 'ask', 'plan', 'agent', 'create'));
alter table public.ai_conversations alter column mode set default 'unified';

alter table public.ai_jobs drop constraint if exists ai_jobs_mode_check;
alter table public.ai_jobs add constraint ai_jobs_mode_check
  check (mode in ('unified', 'ask', 'plan', 'agent', 'create'));
alter table public.ai_jobs alter column mode set default 'unified';

alter table public.ai_approvals drop constraint if exists ai_approvals_risk_check;
alter table public.ai_approvals add constraint ai_approvals_risk_check
  check (risk in ('sensitive', 'destructive', 'authority'));

create table public.ai_creative_projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  format text not null default 'undecided' check (format in ('undecided', 'flow', 'journey', 'library', 'mixed')),
  state jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object' and pg_column_size(state) <= 2097152),
  version integer not null default 1,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_creative_projects_recent_idx on public.ai_creative_projects(owner_id, updated_at desc) where archived_at is null;

alter table public.ai_creative_projects enable row level security;
revoke all on public.ai_creative_projects from public, anon, authenticated;
grant select, insert, update on public.ai_creative_projects to authenticated;
create policy ai_creative_projects_owner on public.ai_creative_projects for all to authenticated
  using (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')))
  with check (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')));

-- Optimistic concurrency: every write advances the version; owner and identity cannot change.
create function wisnip_internal.guard_ai_creative_project()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;
  if new.owner_id is distinct from old.owner_id or new.id is distinct from old.id or new.created_at is distinct from old.created_at then
    raise exception 'Creative project identity is immutable.';
  end if;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_ai_creative_project() from public, anon, authenticated;
create trigger guard_ai_creative_project before insert or update on public.ai_creative_projects
  for each row execute function wisnip_internal.guard_ai_creative_project();

alter table public.ai_conversations add column project_id uuid references public.ai_creative_projects(id) on delete set null;
create index ai_conversations_project_idx on public.ai_conversations(project_id) where project_id is not null;

-- A conversation can only be attached to a project owned by the same person.
create function wisnip_internal.guard_ai_conversation_project()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.project_id is not null and new.project_id is distinct from old.project_id and not exists (
    select 1 from public.ai_creative_projects p where p.id = new.project_id and p.owner_id = new.owner_id) then
    raise exception 'A conversation can only use your own creative project.';
  end if;
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_ai_conversation_project() from public, anon, authenticated;
create trigger guard_ai_conversation_project before update of project_id on public.ai_conversations
  for each row execute function wisnip_internal.guard_ai_conversation_project();
