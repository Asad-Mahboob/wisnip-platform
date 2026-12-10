-- Intelligent Admin, part 3: AI orchestration persistence.
-- Every table is restricted to callers holding the corresponding AI capability, which in this
-- release only super administrators hold (see wisnip_has_capability). Conversations, jobs and
-- their dependents are additionally private to their owner. Provider rows name the environment
-- variable that holds a credential; credentials are never stored in the database.

create table public.ai_providers (
  id text primary key check (id ~ '^[a-z][a-z0-9-]{1,40}$'),
  label text not null check (char_length(label) between 1 and 80),
  kind text not null default 'openai-compatible' check (kind in ('openai-compatible')),
  base_url text not null check (base_url ~ '^https://[^\s/$.?#].[^\s]*$' and char_length(base_url) <= 300),
  api_key_env text not null check (api_key_env ~ '^[A-Z][A-Z0-9_]{2,63}$'),
  enabled boolean not null default true,
  config jsonb not null default '{}'::jsonb check (jsonb_typeof(config) = 'object'),
  updated_by uuid,
  updated_at timestamptz not null default now()
);

create table public.ai_models (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null references public.ai_providers(id) on delete cascade,
  model text not null check (char_length(model) between 1 and 200),
  label text not null default '' check (char_length(label) <= 120),
  enabled boolean not null default true,
  -- Declared capabilities override probe results only when explicitly set by an administrator.
  declared jsonb not null default '{}'::jsonb check (jsonb_typeof(declared) = 'object'),
  -- Last measured capabilities: {"chat":bool,"tools":bool,"json":bool,"vision":bool,"stream":bool,
  -- "latencyMs":int,"error":text,"probedAt":timestamptz}
  probe jsonb not null default '{}'::jsonb check (jsonb_typeof(probe) = 'object'),
  roles text[] not null default '{}' check (roles <@ array['reasoning', 'coding', 'vision', 'fast', 'planning', 'evaluation', 'writing']::text[]),
  priority integer not null default 100 check (priority between 0 and 1000),
  context_window integer check (context_window is null or context_window > 0),
  max_output_tokens integer check (max_output_tokens is null or max_output_tokens > 0),
  updated_at timestamptz not null default now(),
  unique (provider_id, model)
);

create table public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null default 'New conversation' check (char_length(title) <= 200),
  mode text not null default 'ask' check (mode in ('ask', 'plan', 'agent')),
  model_preference text check (char_length(model_preference) <= 240),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index ai_conversations_recent_idx on public.ai_conversations(owner_id, updated_at desc) where archived_at is null;

create table public.ai_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  conversation_id uuid references public.ai_conversations(id) on delete set null,
  kind text not null check (kind in ('assistant', 'production', 'probe', 'render')),
  mode text not null default 'ask' check (mode in ('ask', 'plan', 'agent')),
  status text not null default 'queued' check (status in
    ('queued', 'running', 'waiting_approval', 'waiting_for_worker', 'succeeded', 'failed', 'cancelled')),
  title text not null default '' check (char_length(title) <= 200),
  input jsonb not null default '{}'::jsonb check (pg_column_size(input) <= 1048576),
  result jsonb check (result is null or pg_column_size(result) <= 1048576),
  error text check (char_length(error) <= 4000),
  budget jsonb not null default '{}'::jsonb,
  usage jsonb not null default '{}'::jsonb,
  progress jsonb not null default '{}'::jsonb,
  cancel_requested boolean not null default false,
  lease_owner text check (char_length(lease_owner) <= 120),
  lease_expires_at timestamptz,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index ai_jobs_owner_recent_idx on public.ai_jobs(owner_id, created_at desc);
create index ai_jobs_resumable_idx on public.ai_jobs(owner_id, status) where status in ('queued', 'running', 'waiting_for_worker');
create index ai_jobs_conversation_idx on public.ai_jobs(conversation_id, created_at desc);

create table public.ai_messages (
  id bigint generated always as identity primary key,
  conversation_id uuid not null references public.ai_conversations(id) on delete cascade,
  role text not null check (role in ('user', 'assistant', 'tool', 'system')),
  content text not null default '' check (char_length(content) <= 200000),
  parts jsonb not null default '[]'::jsonb check (jsonb_typeof(parts) = 'array' and pg_column_size(parts) <= 1048576),
  model text check (char_length(model) <= 240),
  job_id uuid references public.ai_jobs(id) on delete set null,
  created_at timestamptz not null default now()
);
create index ai_messages_conversation_idx on public.ai_messages(conversation_id, id);

create table public.ai_job_events (
  id bigint generated always as identity primary key,
  job_id uuid not null references public.ai_jobs(id) on delete cascade,
  type text not null check (type ~ '^[a-z][a-z0-9_.-]{1,60}$'),
  payload jsonb not null default '{}'::jsonb check (pg_column_size(payload) <= 262144),
  created_at timestamptz not null default now()
);
create index ai_job_events_job_idx on public.ai_job_events(job_id, id);

create table public.ai_approvals (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.ai_jobs(id) on delete cascade,
  tool text not null check (char_length(tool) <= 120),
  risk text not null check (risk in ('sensitive', 'destructive')),
  arguments jsonb not null check (pg_column_size(arguments) <= 262144),
  preview jsonb not null default '{}'::jsonb check (pg_column_size(preview) <= 262144),
  arguments_hash text generated always as (md5(arguments::text)) stored,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'expired')),
  note text not null default '' check (char_length(note) <= 2000),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index ai_approvals_job_idx on public.ai_approvals(job_id, created_at);

-- Job-scoped working material: intermediate production drafts, research, storyboards, captured
-- frames and evaluations. Upserted by (job, kind, name) so refinement iterations overwrite
-- rather than accumulate, and removed by retention after the job finishes.
create table public.ai_job_artifacts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.ai_jobs(id) on delete cascade,
  kind text not null check (kind in ('production-draft', 'research', 'objectives', 'storyboard', 'direction',
    'frames', 'evaluation', 'plan', 'narration', 'score', 'report')),
  name text not null default 'current' check (char_length(name) <= 120),
  content jsonb not null check (pg_column_size(content) <= 4194304),
  content_hash text generated always as (md5(content::text)) stored,
  iteration integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (job_id, kind, name)
);

-- LangGraph checkpoints. Only the latest checkpoint per thread and namespace is retained by the
-- application saver, which bounds storage; pending writes belong to that checkpoint.
create table public.ai_checkpoints (
  thread_id uuid not null references public.ai_jobs(id) on delete cascade,
  checkpoint_ns text not null default '' check (char_length(checkpoint_ns) <= 400),
  checkpoint_id text not null check (char_length(checkpoint_id) <= 80),
  parent_checkpoint_id text check (char_length(parent_checkpoint_id) <= 80),
  checkpoint text not null,
  metadata text not null default '{}',
  encoding text not null default 'json' check (encoding in ('json', 'base64')),
  created_at timestamptz not null default now(),
  primary key (thread_id, checkpoint_ns, checkpoint_id),
  check (octet_length(checkpoint) <= 8388608)
);
create table public.ai_checkpoint_writes (
  thread_id uuid not null references public.ai_jobs(id) on delete cascade,
  checkpoint_ns text not null default '',
  checkpoint_id text not null,
  task_id text not null check (char_length(task_id) <= 120),
  task_path text not null default '' check (char_length(task_path) <= 400),
  idx integer not null,
  channel text not null check (char_length(channel) <= 200),
  value text not null check (octet_length(value) <= 8388608),
  encoding text not null default 'json' check (encoding in ('json', 'base64')),
  primary key (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
);

create table public.ai_usage (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid(),
  job_id uuid references public.ai_jobs(id) on delete set null,
  provider_id text not null,
  model text not null,
  purpose text not null default '' check (char_length(purpose) <= 80),
  status text not null check (status in ('ok', 'error', 'rate_limited', 'timeout', 'cancelled')),
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  latency_ms integer not null default 0,
  error text check (char_length(error) <= 1000),
  created_at timestamptz not null default now()
);
create index ai_usage_recent_idx on public.ai_usage(created_at desc);
create index ai_usage_model_idx on public.ai_usage(model, created_at desc);

-- ---------------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------------
alter table public.ai_providers enable row level security;
alter table public.ai_models enable row level security;
alter table public.ai_conversations enable row level security;
alter table public.ai_jobs enable row level security;
alter table public.ai_messages enable row level security;
alter table public.ai_job_events enable row level security;
alter table public.ai_approvals enable row level security;
alter table public.ai_job_artifacts enable row level security;
alter table public.ai_checkpoints enable row level security;
alter table public.ai_checkpoint_writes enable row level security;
alter table public.ai_usage enable row level security;
revoke all on public.ai_providers, public.ai_models, public.ai_conversations, public.ai_jobs, public.ai_messages,
  public.ai_job_events, public.ai_approvals, public.ai_job_artifacts, public.ai_checkpoints,
  public.ai_checkpoint_writes, public.ai_usage from public, anon, authenticated;

create function public.ai_owns_job(p_job uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.ai_jobs j where j.id = p_job and j.owner_id = (select auth.uid()))
$$;
revoke execute on function public.ai_owns_job(uuid) from public, anon;
grant execute on function public.ai_owns_job(uuid) to authenticated;

grant select on public.ai_providers, public.ai_models to authenticated;
grant insert, update, delete on public.ai_providers, public.ai_models to authenticated;
create policy ai_providers_read on public.ai_providers for select to authenticated
  using ((select public.wisnip_has_capability('ai.use')));
create policy ai_providers_manage on public.ai_providers for all to authenticated
  using ((select public.wisnip_has_capability('ai.configure')))
  with check ((select public.wisnip_has_capability('ai.configure')));
create policy ai_models_read on public.ai_models for select to authenticated
  using ((select public.wisnip_has_capability('ai.use')));
create policy ai_models_manage on public.ai_models for all to authenticated
  using ((select public.wisnip_has_capability('ai.configure')))
  with check ((select public.wisnip_has_capability('ai.configure')));

grant select, insert, update on public.ai_conversations to authenticated;
create policy ai_conversations_owner on public.ai_conversations for all to authenticated
  using (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')))
  with check (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')));

grant select, insert on public.ai_messages to authenticated;
create policy ai_messages_owner on public.ai_messages for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')) and exists (
    select 1 from public.ai_conversations c where c.id = conversation_id and c.owner_id = (select auth.uid())))
  with check ((select public.wisnip_has_capability('ai.use')) and exists (
    select 1 from public.ai_conversations c where c.id = conversation_id and c.owner_id = (select auth.uid())));

grant select, insert, update on public.ai_jobs to authenticated;
create policy ai_jobs_owner on public.ai_jobs for all to authenticated
  using (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')))
  with check (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use'))
    and (mode <> 'agent' or (select public.wisnip_has_capability('ai.agent')))
    and (kind <> 'production' or (select public.wisnip_has_capability('ai.agent'))));
-- The owner cannot rewrite a job's identity or input after creation.
create function wisnip_internal.guard_ai_job_update()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.owner_id is distinct from old.owner_id or new.kind is distinct from old.kind
    or new.mode is distinct from old.mode or new.input is distinct from old.input
    or new.created_at is distinct from old.created_at then
    raise exception 'AI job identity is immutable.';
  end if;
  if old.status in ('succeeded', 'failed', 'cancelled') and new.status is distinct from old.status then
    raise exception 'A finished AI job cannot change state.';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_ai_job_update() from public, anon, authenticated;
create trigger guard_ai_job_update before update on public.ai_jobs
  for each row execute function wisnip_internal.guard_ai_job_update();

grant select, insert on public.ai_job_events to authenticated;
create policy ai_job_events_owner on public.ai_job_events for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(job_id))
  with check ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(job_id));

grant select, insert on public.ai_approvals to authenticated;
grant update (status, note, decided_by, decided_at) on public.ai_approvals to authenticated;
create policy ai_approvals_owner on public.ai_approvals for all to authenticated
  using ((select public.wisnip_has_capability('ai.agent')) and public.ai_owns_job(job_id))
  with check ((select public.wisnip_has_capability('ai.agent')) and public.ai_owns_job(job_id));

grant select, insert, update, delete on public.ai_job_artifacts, public.ai_checkpoints, public.ai_checkpoint_writes to authenticated;
create policy ai_job_artifacts_owner on public.ai_job_artifacts for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(job_id))
  with check ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(job_id));
create policy ai_checkpoints_owner on public.ai_checkpoints for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(thread_id))
  with check ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(thread_id));
create policy ai_checkpoint_writes_owner on public.ai_checkpoint_writes for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(thread_id))
  with check ((select public.wisnip_has_capability('ai.use')) and public.ai_owns_job(thread_id));

grant select, insert on public.ai_usage to authenticated;
create policy ai_usage_read on public.ai_usage for select to authenticated
  using ((select public.wisnip_has_capability('ai.jobs')));
create policy ai_usage_record on public.ai_usage for insert to authenticated
  with check (owner_id = (select auth.uid()) and (select public.wisnip_has_capability('ai.use')));

-- ---------------------------------------------------------------------------
-- Worker leases. A job is claimable when it is queued, waiting for a worker, or running with an
-- expired lease. Claiming increments attempts so recovery is observable.
-- ---------------------------------------------------------------------------
create function public.ai_claim_job(p_job uuid, p_worker text, p_lease_seconds integer default 60)
returns public.ai_jobs language plpgsql volatile security invoker set search_path = '' as $$
declare
  claimed public.ai_jobs;
begin
  update public.ai_jobs j set
      lease_owner = p_worker,
      lease_expires_at = now() + make_interval(secs => greatest(15, least(p_lease_seconds, 600))),
      status = case when j.status in ('queued', 'waiting_for_worker') then 'running' else j.status end,
      started_at = coalesce(j.started_at, now()),
      attempts = j.attempts + 1
    where j.id = p_job and j.owner_id = (select auth.uid()) and not j.cancel_requested
      and (j.status in ('queued', 'waiting_for_worker')
        or (j.status = 'running' and (j.lease_owner is null or j.lease_expires_at < now() or j.lease_owner = p_worker)))
    returning j.* into claimed;
  return claimed;
end;
$$;

create function public.ai_renew_lease(p_job uuid, p_worker text, p_lease_seconds integer default 60)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
  update public.ai_jobs set lease_expires_at = now() + make_interval(secs => greatest(15, least(p_lease_seconds, 600)))
    where id = p_job and lease_owner = p_worker and status in ('running', 'waiting_approval');
  return found;
end;
$$;

-- Marks the caller's running jobs whose lease expired as waiting for a worker.
create function public.ai_recover_jobs()
returns integer language plpgsql volatile security invoker set search_path = '' as $$
declare
  recovered integer;
begin
  update public.ai_jobs set status = 'waiting_for_worker', lease_owner = null, lease_expires_at = null
    where owner_id = (select auth.uid()) and status = 'running' and lease_expires_at < now();
  get diagnostics recovered = row_count;
  return recovered;
end;
$$;
revoke execute on function public.ai_claim_job(uuid, text, integer), public.ai_renew_lease(uuid, text, integer),
  public.ai_recover_jobs() from public, anon;
grant execute on function public.ai_claim_job(uuid, text, integer), public.ai_renew_lease(uuid, text, integer),
  public.ai_recover_jobs() to authenticated;

-- Usage summary for the AI workspace.
create function public.ai_usage_summary(p_days integer default 7)
returns table (model text, provider_id text, calls bigint, errors bigint, rate_limited bigint,
  prompt_tokens bigint, completion_tokens bigint, avg_latency_ms integer)
language sql stable security invoker set search_path = '' as $$
  select u.model, u.provider_id, count(*), count(*) filter (where u.status <> 'ok'),
    count(*) filter (where u.status = 'rate_limited'), coalesce(sum(u.prompt_tokens), 0),
    coalesce(sum(u.completion_tokens), 0), coalesce(avg(u.latency_ms), 0)::integer
  from public.ai_usage u
  where u.created_at > now() - make_interval(days => greatest(1, least(coalesce(p_days, 7), 90)))
  group by u.model, u.provider_id order by count(*) desc
$$;
revoke execute on function public.ai_usage_summary(integer) from public, anon;
grant execute on function public.ai_usage_summary(integer) to authenticated;

insert into public.ai_providers(id, label, base_url, api_key_env)
values ('nvidia', 'NVIDIA', 'https://integrate.api.nvidia.com/v1', 'NVIDIA_API_KEY')
on conflict (id) do nothing;
