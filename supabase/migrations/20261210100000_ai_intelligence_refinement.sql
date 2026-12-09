-- Intelligent Admin refinement: public media access fix, resumable job states, Agent Skills,
-- the Creative Standards registry and measured model benchmarks.
--
-- Security model (unchanged): every AI table is restricted to callers holding an AI capability,
-- which only super administrators hold (wisnip_internal.restricted_capability). Human approval of
-- skills and creative references is a separate RPC that no AI tool calls; it records who decided.

-- ---------------------------------------------------------------------------
-- 1. Public media regression. Public read policies evaluate wisnip_current_admin_role() for
-- anonymous callers. Without EXECUTE, anonymous playback of published narration fails while
-- signed-in users still succeed. The function is SECURITY DEFINER and only reports the caller's
-- own role (NULL for anon), so granting EXECUTE discloses nothing. Guarded so the migration also
-- applies where the base schema defines the function differently.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regprocedure('public.wisnip_current_admin_role()') is not null then
    execute 'grant execute on function public.wisnip_current_admin_role() to anon, authenticated';
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Resumable job states. "paused" is an administrator pause; "incomplete" means the job stopped
-- at its budget with its completed work preserved. Both are resumable and not finished.
-- ---------------------------------------------------------------------------
alter table public.ai_jobs drop constraint if exists ai_jobs_status_check;
alter table public.ai_jobs add constraint ai_jobs_status_check check (status in
  ('queued', 'running', 'waiting_approval', 'waiting_for_worker', 'paused', 'incomplete', 'succeeded', 'failed', 'cancelled'));

alter table public.ai_job_artifacts drop constraint if exists ai_job_artifacts_kind_check;
alter table public.ai_job_artifacts add constraint ai_job_artifacts_kind_check check (kind in ('production-draft', 'research',
  'objectives', 'storyboard', 'direction', 'frames', 'evaluation', 'plan', 'narration', 'score', 'report',
  'requirements', 'skills', 'creative', 'library', 'visual', 'benchmark'));

-- Model-specific configuration measured or set by administrators: timeouts, streaming, limits.
alter table public.ai_models add column if not exists config jsonb not null default '{}'::jsonb
  check (jsonb_typeof(config) = 'object' and pg_column_size(config) <= 16384);

-- ---------------------------------------------------------------------------
-- 3. Agent Skills. Built-in skills ship with the application; this table records administrator
-- state (enabled, active version) and imported or AI-proposed versions. Versions are immutable.
-- ---------------------------------------------------------------------------
create table public.ai_skills (
  slug text primary key check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 64),
  enabled boolean not null default true,
  -- NULL means the built-in version shipped with the application is active.
  active_version_id uuid,
  source text not null default 'builtin' check (source in ('builtin', 'imported', 'generated')),
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now()
);

create table public.ai_skill_versions (
  id uuid primary key default gen_random_uuid(),
  skill_slug text not null check (skill_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(skill_slug) <= 64),
  version text not null check (version ~ '^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$'),
  -- {"skill": "<SKILL.md text>", "files": {"references/x.md": "..."}}
  content jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) <= 1048576),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  origin text not null check (origin in ('builtin', 'human', 'ai', 'import')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  change_note text not null default '' check (char_length(change_note) <= 4000),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text not null default '' check (char_length(decision_note) <= 2000),
  unique (skill_slug, version),
  unique (skill_slug, content_hash)
);
create index ai_skill_versions_slug_idx on public.ai_skill_versions(skill_slug, created_at desc);

alter table public.ai_skills add constraint ai_skills_active_version_fkey
  foreign key (active_version_id) references public.ai_skill_versions(id) on delete restrict;

create table public.ai_skill_usage (
  id bigint generated always as identity primary key,
  owner_id uuid not null default auth.uid(),
  job_id uuid references public.ai_jobs(id) on delete set null,
  skill_slug text not null,
  version text not null,
  content_hash text not null,
  purpose text not null default '' check (char_length(purpose) <= 80),
  created_at timestamptz not null default now()
);
create index ai_skill_usage_recent_idx on public.ai_skill_usage(skill_slug, created_at desc);

-- With-and-without comparisons of a skill on a task, measured on real model output.
create table public.ai_skill_evaluations (
  id uuid primary key default gen_random_uuid(),
  skill_slug text not null,
  version text not null,
  task text not null check (char_length(task) <= 200),
  model text not null check (char_length(model) <= 200),
  with_skill jsonb not null default '{}'::jsonb,
  without_skill jsonb not null default '{}'::jsonb,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);

alter table public.ai_skills enable row level security;
alter table public.ai_skill_versions enable row level security;
alter table public.ai_skill_usage enable row level security;
alter table public.ai_skill_evaluations enable row level security;
revoke all on public.ai_skills, public.ai_skill_versions, public.ai_skill_usage, public.ai_skill_evaluations from public, anon;

grant select, insert, update on public.ai_skills to authenticated;
create policy ai_skills_admin on public.ai_skills for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')))
  with check ((select public.wisnip_has_capability('ai.configure')));

-- Versions are inserted pending; decisions go through ai_decide_skill_version.
grant select, insert on public.ai_skill_versions to authenticated;
create policy ai_skill_versions_read on public.ai_skill_versions for select to authenticated
  using ((select public.wisnip_has_capability('ai.use')));
create policy ai_skill_versions_insert on public.ai_skill_versions for insert to authenticated
  with check ((select public.wisnip_has_capability('ai.use')) and created_by = (select auth.uid())
    and decided_by is null and decided_at is null
    and (status = 'pending' or (origin = 'builtin' and status = 'approved')));

grant select, insert on public.ai_skill_usage to authenticated;
create policy ai_skill_usage_owner on public.ai_skill_usage for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')))
  with check ((select public.wisnip_has_capability('ai.use')) and owner_id = (select auth.uid()));

grant select, insert on public.ai_skill_evaluations to authenticated;
create policy ai_skill_evaluations_admin on public.ai_skill_evaluations for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')))
  with check ((select public.wisnip_has_capability('ai.use')) and created_by = (select auth.uid()));

-- Human decision on a pending skill version. Approval does not activate a version; activation is
-- a separate, audited update of ai_skills.active_version_id restricted to approved versions.
create function public.ai_decide_skill_version(p_version uuid, p_approved boolean, p_note text default '')
returns public.ai_skill_versions language plpgsql volatile security invoker set search_path = '' as $$
declare
  decided public.ai_skill_versions;
begin
  if not (select public.wisnip_has_capability('ai.configure')) then
    raise exception 'Not authorized to decide skill versions.';
  end if;
  update public.ai_skill_versions set status = case when p_approved then 'approved' else 'rejected' end,
      decided_by = (select auth.uid()), decided_at = now(), decision_note = left(coalesce(p_note, ''), 2000)
    where id = p_version and status = 'pending'
    returning * into decided;
  if decided.id is null then raise exception 'The skill version is not pending.'; end if;
  perform public.wisnip_record_audit('ai.skill.' || case when p_approved then 'approve' else 'reject' end, 'ai_skill',
    decided.skill_slug, decided.skill_slug || ' ' || decided.version, jsonb_build_object('version', decided.version, 'origin', decided.origin));
  return decided;
end;
$$;
-- Only this function may change a version, and only its decision fields.
grant update (status, decided_by, decided_at, decision_note) on public.ai_skill_versions to authenticated;
create policy ai_skill_versions_decide on public.ai_skill_versions for update to authenticated
  using ((select public.wisnip_has_capability('ai.configure')) and status = 'pending')
  with check ((select public.wisnip_has_capability('ai.configure')) and decided_by = (select auth.uid()));

create function wisnip_internal.guard_skill_version()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.content is distinct from old.content or new.content_hash is distinct from old.content_hash
    or new.version is distinct from old.version or new.skill_slug is distinct from old.skill_slug
    or new.origin is distinct from old.origin or new.created_by is distinct from old.created_by then
    raise exception 'Skill versions are immutable.';
  end if;
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_skill_version() from public, anon, authenticated;
create trigger guard_skill_version before update on public.ai_skill_versions
  for each row execute function wisnip_internal.guard_skill_version();

create function wisnip_internal.guard_skill_activation()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.active_version_id is not null and not exists (
    select 1 from public.ai_skill_versions v where v.id = new.active_version_id and v.skill_slug = new.slug and v.status = 'approved') then
    raise exception 'Only an approved version of this skill can be activated.';
  end if;
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_skill_activation() from public, anon, authenticated;
create trigger guard_skill_activation before insert or update on public.ai_skills
  for each row execute function wisnip_internal.guard_skill_activation();

revoke execute on function public.ai_decide_skill_version(uuid, boolean, text) from public, anon;
grant execute on function public.ai_decide_skill_version(uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Creative Standards registry. Human-approved references are kept apart from unverified AI
-- material by status: the AI may only propose candidates; approval and rejection are human
-- decisions recorded with their reasons.
-- ---------------------------------------------------------------------------
create table public.creative_references (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('production', 'scene', 'resource', 'frames', 'direction', 'pattern',
    'convention', 'feedback', 'correction')),
  status text not null default 'candidate' check (status in ('candidate', 'approved', 'rejected')),
  origin text not null default 'human' check (origin in ('human', 'ai')),
  title text not null check (char_length(title) between 1 and 200),
  summary text not null default '' check (char_length(summary) <= 4000),
  subjects text[] not null default '{}' check (cardinality(subjects) <= 20),
  styles text[] not null default '{}' check (cardinality(styles) <= 20),
  techniques text[] not null default '{}' check (cardinality(techniques) <= 20),
  production_id uuid,
  revision_id uuid,
  scene_id text check (char_length(scene_id) <= 100),
  resource_id uuid,
  -- Code, production JSON excerpts, before/after corrections, frame data URLs, notes.
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object' and pg_column_size(content) <= 2097152),
  evaluation jsonb not null default '{}'::jsonb check (jsonb_typeof(evaluation) = 'object'),
  metrics jsonb not null default '{}'::jsonb check (jsonb_typeof(metrics) = 'object'),
  decision_note text not null default '' check (char_length(decision_note) <= 4000),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  decided_by uuid,
  decided_at timestamptz,
  search tsvector generated always as (to_tsvector('simple', coalesce(title, '') || ' ' || coalesce(summary, ''))) stored
);
create index creative_references_lookup_idx on public.creative_references(status, kind, created_at desc);
create index creative_references_search_idx on public.creative_references using gin(search);

alter table public.creative_references enable row level security;
revoke all on public.creative_references from public, anon;
grant select, insert on public.creative_references to authenticated;
grant update (status, decided_by, decided_at, decision_note) on public.creative_references to authenticated;
create policy creative_references_read on public.creative_references for select to authenticated
  using ((select public.wisnip_has_capability('ai.use')));
create policy creative_references_propose on public.creative_references for insert to authenticated
  with check ((select public.wisnip_has_capability('ai.use')) and created_by = (select auth.uid())
    and decided_by is null and (status = 'candidate' or (origin = 'human' and status in ('approved', 'rejected')
      and (select public.wisnip_has_capability('ai.configure')))));
create policy creative_references_decide on public.creative_references for update to authenticated
  using ((select public.wisnip_has_capability('ai.configure')))
  with check ((select public.wisnip_has_capability('ai.configure')) and decided_by = (select auth.uid()));

create function public.ai_decide_creative_reference(p_reference uuid, p_status text, p_note text default '')
returns public.creative_references language plpgsql volatile security invoker set search_path = '' as $$
declare
  decided public.creative_references;
begin
  if p_status not in ('approved', 'rejected', 'candidate') then raise exception 'Invalid decision.'; end if;
  if p_status = 'rejected' and char_length(coalesce(p_note, '')) < 3 then
    raise exception 'A rejection needs a reason.';
  end if;
  update public.creative_references set status = p_status, decided_by = (select auth.uid()), decided_at = now(),
      decision_note = left(coalesce(p_note, ''), 4000)
    where id = p_reference returning * into decided;
  if decided.id is null then raise exception 'Reference not found.'; end if;
  perform public.wisnip_record_audit('creative.reference.' || p_status, 'creative_reference', decided.id::text, decided.title,
    jsonb_build_object('kind', decided.kind, 'origin', decided.origin));
  return decided;
end;
$$;
revoke execute on function public.ai_decide_creative_reference(uuid, text, text) from public, anon;
grant execute on function public.ai_decide_creative_reference(uuid, text, text) to authenticated;

create function wisnip_internal.guard_creative_reference()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if new.content is distinct from old.content or new.kind is distinct from old.kind or new.origin is distinct from old.origin
    or new.title is distinct from old.title or new.created_by is distinct from old.created_by then
    raise exception 'Creative references are immutable; propose a new reference instead.';
  end if;
  return new;
end;
$$;
revoke execute on function wisnip_internal.guard_creative_reference() from public, anon, authenticated;
create trigger guard_creative_reference before update on public.creative_references
  for each row execute function wisnip_internal.guard_creative_reference();

-- ---------------------------------------------------------------------------
-- 5. Model benchmarks: measured quality, latency and reliability per representative task.
-- ---------------------------------------------------------------------------
create table public.ai_model_benchmarks (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null,
  model text not null check (char_length(model) <= 200),
  task text not null check (char_length(task) <= 80),
  ok boolean not null,
  score numeric check (score is null or (score >= 0 and score <= 10)),
  latency_ms integer not null default 0,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  finish_reason text check (char_length(finish_reason) <= 40),
  error_kind text check (char_length(error_kind) <= 40),
  details jsonb not null default '{}'::jsonb check (pg_column_size(details) <= 262144),
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now()
);
create index ai_model_benchmarks_lookup_idx on public.ai_model_benchmarks(model, task, created_at desc);
alter table public.ai_model_benchmarks enable row level security;
revoke all on public.ai_model_benchmarks from public, anon;
grant select, insert on public.ai_model_benchmarks to authenticated;
create policy ai_model_benchmarks_admin on public.ai_model_benchmarks for all to authenticated
  using ((select public.wisnip_has_capability('ai.use')))
  with check ((select public.wisnip_has_capability('ai.configure')) and created_by = (select auth.uid()));

-- Measured suitability per model and task over the last 30 days (benchmarks and live usage).
create function public.ai_model_reliability(p_days integer default 30)
returns table(model text, purpose text, calls bigint, failures bigint, timeouts bigint, p50_latency_ms integer)
language sql stable security invoker set search_path = '' as $$
  select u.model, split_part(u.purpose, '.', 1) || '.' || split_part(u.purpose, '.', 2), count(*),
    count(*) filter (where u.status not in ('ok', 'cancelled')), count(*) filter (where u.status = 'timeout'),
    (percentile_cont(0.5) within group (order by u.latency_ms) filter (where u.status = 'ok'))::integer
  from public.ai_usage u
  where u.created_at > now() - make_interval(days => greatest(1, least(p_days, 365)))
    and (select public.wisnip_has_capability('ai.use'))
  group by 1, 2
$$;
revoke execute on function public.ai_model_reliability(integer) from public, anon;
grant execute on function public.ai_model_reliability(integer) to authenticated;
