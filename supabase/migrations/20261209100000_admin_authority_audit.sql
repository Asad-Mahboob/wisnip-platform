-- Intelligent Admin, part 1: administrative authority, audit trail and platform configuration.
-- Review before applying. Adds tables and functions only; no existing row is modified or deleted.

create schema if not exists wisnip_internal;
revoke all on schema wisnip_internal from public, anon;

-- ---------------------------------------------------------------------------
-- Capabilities
-- ---------------------------------------------------------------------------
-- Super administrators hold every capability. Grants to other accounts are recorded here for
-- future delegation, but restricted capabilities (AI, database cleanup, user, configuration and
-- security management) remain exclusive to super administrators in this release: the check in
-- wisnip_has_capability() ignores grants for them. Lifting that restriction is a deliberate
-- one-line change to wisnip_internal.restricted_capability().
create table public.wisnip_admin_capabilities (
  user_id uuid not null references auth.users(id) on delete cascade,
  capability text not null check (capability in (
    'ai.use', 'ai.agent', 'ai.configure', 'ai.jobs',
    'database.inspect', 'database.cleanup', 'config.manage', 'users.manage', 'audit.read',
    'content.publish', 'resources.manage'
  )),
  granted_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (user_id, capability)
);
alter table public.wisnip_admin_capabilities enable row level security;
revoke all on public.wisnip_admin_capabilities from public, anon, authenticated;
grant select on public.wisnip_admin_capabilities to authenticated;
create policy admin_capabilities_read on public.wisnip_admin_capabilities for select to authenticated
  using (user_id = (select auth.uid()) or (select public.wisnip_current_admin_role()) = 'super_admin');

create function wisnip_internal.restricted_capability(p_capability text)
returns boolean language sql immutable set search_path = '' as $$
  select p_capability like 'ai.%' or p_capability in ('database.cleanup', 'config.manage', 'users.manage', 'audit.read')
$$;

create function public.wisnip_has_capability(p_capability text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select public.wisnip_current_admin_role()) = 'super_admin', false)
    or (not wisnip_internal.restricted_capability(p_capability) and exists (
      select 1 from public.wisnip_admin_capabilities c
      where c.user_id = (select auth.uid()) and c.capability = p_capability))
$$;
revoke execute on function public.wisnip_has_capability(text) from public, anon;
grant execute on function public.wisnip_has_capability(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
create table public.wisnip_audit_log (
  id bigint generated always as identity primary key,
  actor_id uuid,
  action text not null check (action ~ '^[a-z][a-z0-9_.:-]{1,80}$'),
  target_type text not null check (char_length(target_type) between 1 and 60),
  target_id text check (char_length(target_id) <= 200),
  summary text not null default '' check (char_length(summary) <= 2000),
  changes jsonb not null default '{}'::jsonb check (jsonb_typeof(changes) = 'object' and pg_column_size(changes) <= 65536),
  source text not null default 'admin' check (source in ('admin', 'ai', 'system')),
  ai_job_id uuid,
  created_at timestamptz not null default now()
);
create index wisnip_audit_log_recent_idx on public.wisnip_audit_log(created_at desc, id desc);
create index wisnip_audit_log_target_idx on public.wisnip_audit_log(target_type, target_id, created_at desc);
create index wisnip_audit_log_actor_idx on public.wisnip_audit_log(actor_id, created_at desc);
alter table public.wisnip_audit_log enable row level security;
revoke all on public.wisnip_audit_log from public, anon, authenticated;
grant select on public.wisnip_audit_log to authenticated;
create policy audit_log_read on public.wisnip_audit_log for select to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin');

create function wisnip_internal.audit(p_action text, p_target_type text, p_target_id text,
  p_summary text, p_changes jsonb, p_source text default 'admin', p_job uuid default null)
returns bigint language sql volatile security definer set search_path = '' as $$
  insert into public.wisnip_audit_log(actor_id, action, target_type, target_id, summary, changes, source, ai_job_id)
  values ((select auth.uid()), p_action, p_target_type, p_target_id, left(coalesce(p_summary, ''), 2000),
    coalesce(p_changes, '{}'::jsonb), coalesce(p_source, 'admin'), p_job)
  returning id
$$;
revoke execute on function wisnip_internal.audit(text, text, text, text, jsonb, text, uuid) from public, anon, authenticated;

-- Application entry point. The actor is always the caller; it cannot be supplied.
create function public.wisnip_record_audit(p_action text, p_target_type text, p_target_id text,
  p_summary text, p_changes jsonb default '{}'::jsonb, p_source text default 'admin', p_job uuid default null)
returns bigint language plpgsql volatile security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null or not (
    (select public.wisnip_current_admin_role()) is not distinct from 'super_admin'
    or exists (select 1 from public.wisnip_team_roles where user_id = (select auth.uid()))
  ) then
    raise insufficient_privilege using message = 'Audit recording forbidden';
  end if;
  if p_source = 'ai' and not public.wisnip_has_capability('ai.agent') then
    raise insufficient_privilege using message = 'AI audit recording forbidden';
  end if;
  return wisnip_internal.audit(p_action, p_target_type, p_target_id, p_summary, p_changes, p_source, p_job);
end;
$$;
revoke execute on function public.wisnip_record_audit(text, text, text, text, jsonb, text, uuid) from public, anon;
grant execute on function public.wisnip_record_audit(text, text, text, text, jsonb, text, uuid) to authenticated;

-- Database-level audit of existing high-impact changes, independent of the calling code path.
create function wisnip_internal.audit_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'productions' then
    if new.published_revision_id is distinct from old.published_revision_id then
      perform wisnip_internal.audit('production.publish', 'production', new.id::text,
        'Published revision changed for "' || left(new.title, 160) || '"',
        jsonb_build_object('from', old.published_revision_id, 'to', new.published_revision_id));
    end if;
    if new.archived_at is distinct from old.archived_at then
      perform wisnip_internal.audit(case when new.archived_at is null then 'production.restore' else 'production.archive' end,
        'production', new.id::text, left(new.title, 160), '{}'::jsonb);
    end if;
  elsif tg_table_name = 'catalogue_entries' then
    if new.published_id is distinct from old.published_id then
      perform wisnip_internal.audit(case when new.published_id is null then 'catalogue.unpublish' else 'catalogue.publish' end,
        'catalogue:' || new.kind, new.id::text, left(coalesce(new.draft->>'title', new.slug), 160),
        jsonb_build_object('from', old.published_id, 'to', new.published_id));
    end if;
    if new.archived_at is distinct from old.archived_at then
      perform wisnip_internal.audit(case when new.archived_at is null then 'catalogue.restore' else 'catalogue.archive' end,
        'catalogue:' || new.kind, new.id::text, left(coalesce(new.draft->>'title', new.slug), 160), '{}'::jsonb);
    end if;
  elsif tg_table_name = 'resources' then
    if new.archived_at is distinct from old.archived_at then
      perform wisnip_internal.audit(case when new.archived_at is null then 'resource.restore' else 'resource.archive' end,
        'resource', new.id::text, '', '{}'::jsonb);
    end if;
  elsif tg_table_name = 'wisnip_team_roles' then
    if tg_op = 'INSERT' then
      perform wisnip_internal.audit('team.grant', 'user', new.user_id::text, new.role, jsonb_build_object('role', new.role));
      return new;
    else
      perform wisnip_internal.audit('team.revoke', 'user', old.user_id::text, old.role, jsonb_build_object('role', old.role));
      return old;
    end if;
  elsif tg_table_name = 'wisnip_admin_capabilities' then
    if tg_op = 'INSERT' then
      perform wisnip_internal.audit('capability.grant', 'user', new.user_id::text, new.capability, '{}'::jsonb);
      return new;
    else
      perform wisnip_internal.audit('capability.revoke', 'user', old.user_id::text, old.capability, '{}'::jsonb);
      return old;
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function wisnip_internal.audit_trigger() from public, anon, authenticated;
create trigger audit_production_changes after update of published_revision_id, archived_at on public.productions
  for each row execute function wisnip_internal.audit_trigger();
create trigger audit_catalogue_changes after update of published_id, archived_at on public.catalogue_entries
  for each row execute function wisnip_internal.audit_trigger();
create trigger audit_resource_changes after update of archived_at on public.resources
  for each row execute function wisnip_internal.audit_trigger();
create trigger audit_team_role_changes after insert or delete on public.wisnip_team_roles
  for each row execute function wisnip_internal.audit_trigger();
create trigger audit_capability_changes after insert or delete on public.wisnip_admin_capabilities
  for each row execute function wisnip_internal.audit_trigger();

-- ---------------------------------------------------------------------------
-- Super administrator management with last-administrator protection
-- ---------------------------------------------------------------------------
create function wisnip_internal.protect_last_super_admin()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.role = 'super_admin' and (tg_op = 'DELETE' or new.role is distinct from 'super_admin' or new.user_id is distinct from old.user_id)
    and not exists (select 1 from public.admin_roles a where a.role = 'super_admin' and a.user_id <> old.user_id) then
    raise exception 'The last super administrator cannot be removed.';
  end if;
  return coalesce(new, old);
end;
$$;
revoke execute on function wisnip_internal.protect_last_super_admin() from public, anon, authenticated;
create trigger protect_last_super_admin before delete or update on public.admin_roles
  for each row execute function wisnip_internal.protect_last_super_admin();

create function public.admin_list_users(p_query text default '', p_offset integer default 0)
returns table (id uuid, email text, created_at timestamptz, last_sign_in_at timestamptz,
  super_admin boolean, team_roles text[], capabilities text[], total bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.wisnip_has_capability('users.manage') then
    raise insufficient_privilege using message = 'User management forbidden';
  end if;
  return query
    with matched as (
      select u.id, u.email::text as email, u.created_at, u.last_sign_in_at, count(*) over () as total
      from auth.users u
      where coalesce(u.is_anonymous, false) = false
        and (coalesce(p_query, '') = '' or strpos(lower(coalesce(u.email::text, '') || ' ' || u.id::text), lower(left(p_query, 160))) > 0)
      order by (exists (select 1 from public.admin_roles a where a.user_id = u.id)
        or exists (select 1 from public.wisnip_team_roles t where t.user_id = u.id)) desc, u.created_at desc, u.id
      limit 50 offset greatest(0, least(coalesce(p_offset, 0), 100000))
    )
    select m.id, m.email, m.created_at, m.last_sign_in_at,
      exists (select 1 from public.admin_roles a where a.user_id = m.id and a.role = 'super_admin'),
      coalesce((select array_agg(t.role order by t.role) from public.wisnip_team_roles t where t.user_id = m.id), '{}'),
      coalesce((select array_agg(c.capability order by c.capability) from public.wisnip_admin_capabilities c where c.user_id = m.id), '{}'),
      m.total
    from matched m;
end;
$$;
revoke execute on function public.admin_list_users(text, integer) from public, anon;
grant execute on function public.admin_list_users(text, integer) to authenticated;

-- p_confirmation must repeat the target account's e-mail address (or its id when it has none).
create function public.admin_set_super_admin(p_user uuid, p_grant boolean, p_confirmation text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  target_email text;
begin
  if not public.wisnip_has_capability('users.manage') then
    raise insufficient_privilege using message = 'User management forbidden';
  end if;
  select coalesce(u.email::text, u.id::text) into target_email from auth.users u where u.id = p_user;
  if target_email is null then raise exception 'Unknown account.'; end if;
  if lower(trim(coalesce(p_confirmation, ''))) <> lower(target_email) then
    raise exception 'Type the account e-mail address to confirm this change.';
  end if;
  if p_grant then
    insert into public.admin_roles(user_id, role) values (p_user, 'super_admin') on conflict do nothing;
    perform wisnip_internal.audit('admin.grant', 'user', p_user::text, 'Super administrator granted', '{}'::jsonb);
  else
    delete from public.admin_roles where user_id = p_user and role = 'super_admin';
    perform wisnip_internal.audit('admin.revoke', 'user', p_user::text, 'Super administrator revoked', '{}'::jsonb);
  end if;
end;
$$;
revoke execute on function public.admin_set_super_admin(uuid, boolean, text) from public, anon;
grant execute on function public.admin_set_super_admin(uuid, boolean, text) to authenticated;

create function public.admin_set_capability(p_user uuid, p_capability text, p_grant boolean)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.wisnip_has_capability('users.manage') then
    raise insufficient_privilege using message = 'User management forbidden';
  end if;
  if p_grant then
    insert into public.wisnip_admin_capabilities(user_id, capability) values (p_user, p_capability) on conflict do nothing;
  else
    delete from public.wisnip_admin_capabilities where user_id = p_user and capability = p_capability;
  end if;
end;
$$;
revoke execute on function public.admin_set_capability(uuid, text, boolean) from public, anon;
grant execute on function public.admin_set_capability(uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Platform configuration, feature flags and maintenance mode
-- ---------------------------------------------------------------------------
create table public.wisnip_platform_config (
  key text primary key check (key ~ '^[a-z][a-z0-9_.-]{1,80}$'),
  value jsonb not null check (pg_column_size(value) <= 65536),
  description text not null default '' check (char_length(description) <= 500),
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.wisnip_platform_config enable row level security;
revoke all on public.wisnip_platform_config from public, anon, authenticated;
grant select on public.wisnip_platform_config to authenticated;
create policy platform_config_read on public.wisnip_platform_config for select to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin');

insert into public.wisnip_platform_config(key, value, description) values
  ('maintenance', '{"enabled": false, "message": ""}', 'Public maintenance mode. Administration remains available.'),
  ('flags', '{"ai.sidebar": true, "ai.agent": true, "ai.production": true, "studio.autosave": true}', 'Feature flags.'),
  ('ai.budgets', '{"maxModelCallsPerJob": 60, "maxToolCallsPerJob": 80, "maxRenderIterations": 3, "maxJobMinutes": 45, "maxConcurrentJobs": 2, "maxOutputTokens": 8192}', 'AI execution budgets.'),
  ('retention', '{"productionCheckpoints": {"keepLatest": 20, "maxAgeDays": 30}, "autosaves": {"maxAgeDays": 30}, "aiArtifacts": {"maxAgeDays": 14}, "aiCheckpoints": {"maxAgeDays": 7}, "auditLog": {"maxAgeDays": 0}}', 'Retention policies. 0 disables age-based cleanup.')
on conflict (key) do nothing;

create function public.admin_set_config(p_key text, p_value jsonb, p_expected timestamptz default null)
returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare
  previous public.wisnip_platform_config%rowtype;
  saved timestamptz;
begin
  if not public.wisnip_has_capability('config.manage') then
    raise insufficient_privilege using message = 'Configuration forbidden';
  end if;
  if p_key not in ('maintenance', 'flags', 'ai.budgets', 'retention', 'ai.routing') then
    raise exception 'Unknown configuration key.';
  end if;
  if jsonb_typeof(p_value) is distinct from 'object' then raise exception 'Configuration must be an object.'; end if;
  select * into previous from public.wisnip_platform_config where key = p_key for update;
  if found and p_expected is not null and previous.updated_at <> p_expected then
    raise exception 'The configuration changed. Reload it before saving.';
  end if;
  insert into public.wisnip_platform_config(key, value, updated_by, updated_at)
    values (p_key, p_value, (select auth.uid()), now())
    on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at
    returning updated_at into saved;
  perform wisnip_internal.audit('config.update', 'config', p_key, 'Configuration updated',
    jsonb_build_object('before', previous.value, 'after', p_value));
  return saved;
end;
$$;
revoke execute on function public.admin_set_config(text, jsonb, timestamptz) from public, anon;
grant execute on function public.admin_set_config(text, jsonb, timestamptz) to authenticated;

-- The only configuration visible to the public: whether the site is in maintenance and its message.
create function public.public_platform_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'maintenance', coalesce((value->>'enabled')::boolean, false),
    'message', left(coalesce(value->>'message', ''), 500))
  from public.wisnip_platform_config where key = 'maintenance'
$$;
revoke execute on function public.public_platform_status() from public;
grant execute on function public.public_platform_status() to anon, authenticated;
