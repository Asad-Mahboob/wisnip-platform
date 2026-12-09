-- Intelligent Admin, part 4: database and storage management.
-- Read-only diagnostics and dependency-aware, preview-first cleanup. There is no SQL console.
-- Every function re-checks capabilities because it runs with definer rights to read statistics.

create table public.wisnip_cleanup_runs (
  id bigint generated always as identity primary key,
  category text not null,
  actor_id uuid not null default auth.uid(),
  token text not null,
  item_count integer not null,
  bytes bigint not null,
  items jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index wisnip_cleanup_runs_recent_idx on public.wisnip_cleanup_runs(created_at desc);
alter table public.wisnip_cleanup_runs enable row level security;
revoke all on public.wisnip_cleanup_runs from public, anon, authenticated;
grant select on public.wisnip_cleanup_runs to authenticated;
create policy cleanup_runs_read on public.wisnip_cleanup_runs for select to authenticated
  using ((select public.wisnip_has_capability('database.inspect')));

create function wisnip_internal.require_capability(p_capability text)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.wisnip_has_capability(p_capability) then
    raise insufficient_privilege using message = 'Database management forbidden';
  end if;
end;
$$;
revoke execute on function wisnip_internal.require_capability(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Diagnostics
-- ---------------------------------------------------------------------------
create function public.admin_db_overview()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  result jsonb;
begin
  perform wisnip_internal.require_capability('database.inspect');
  select jsonb_build_object(
    'databaseBytes', pg_database_size(current_database()),
    'productions', (select count(*) from public.productions),
    'productionRevisions', (select count(*) from public.production_revisions),
    'productionRevisionBytes', (select coalesce(sum(pg_column_size(snapshot)), 0) from public.production_revisions),
    'duplicateProductionRevisions', (select count(*) - count(distinct (production_id, content_hash)) from public.production_revisions),
    'resources', (select count(*) from public.resources),
    'resourceRevisions', (select count(*) from public.resource_revisions),
    'resourceRevisionBytes', (select coalesce(sum(pg_column_size(document)), 0) from public.resource_revisions),
    'duplicateResourceRevisions', (select count(*) - count(distinct (resource_id, content_hash)) from public.resource_revisions),
    'cataloguePublications', (select count(*) from public.catalogue_publications),
    'duplicateCataloguePublications', (select count(*) - count(distinct (entry_id, md5(snapshot::text))) from public.catalogue_publications),
    'autosaves', (select count(*) from public.studio_autosaves),
    'aiJobs', (select count(*) from public.ai_jobs),
    'aiArtifactBytes', (select coalesce(sum(pg_column_size(content)), 0) from public.ai_job_artifacts),
    'aiCheckpointBytes', (select coalesce(sum(octet_length(checkpoint)), 0) from public.ai_checkpoints)
      + (select coalesce(sum(octet_length(value)), 0) from public.ai_checkpoint_writes),
    'storageObjects', (select count(*) from storage.objects),
    'storageBytes', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects),
    'statementsAvailable', exists (select 1 from pg_extension where extname = 'pg_stat_statements'),
    'measuredAt', now()
  ) into result;
  return result;
end;
$$;

create function public.admin_db_table_stats()
returns table (schema_name text, table_name text, total_bytes bigint, table_bytes bigint, index_bytes bigint,
  toast_bytes bigint, live_rows bigint, dead_rows bigint, seq_scans bigint, seq_rows_read bigint,
  index_scans bigint, inserts bigint, updates bigint, deletes bigint, last_vacuum timestamptz, last_analyze timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform wisnip_internal.require_capability('database.inspect');
  return query
    select s.schemaname::text, s.relname::text, pg_total_relation_size(s.relid), pg_relation_size(s.relid),
      pg_indexes_size(s.relid), coalesce(pg_total_relation_size(c.reltoastrelid), 0),
      s.n_live_tup, s.n_dead_tup, s.seq_scan, s.seq_tup_read, coalesce(s.idx_scan, 0),
      s.n_tup_ins, s.n_tup_upd, s.n_tup_del,
      greatest(s.last_vacuum, s.last_autovacuum), greatest(s.last_analyze, s.last_autoanalyze)
    from pg_stat_user_tables s join pg_class c on c.oid = s.relid
    where s.schemaname in ('public', 'storage', 'wisnip_internal')
    order by pg_total_relation_size(s.relid) desc;
end;
$$;

create function public.admin_db_index_stats()
returns table (schema_name text, table_name text, index_name text, index_bytes bigint, scans bigint,
  tuples_read bigint, is_unique boolean, is_primary boolean, definition text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform wisnip_internal.require_capability('database.inspect');
  return query
    select s.schemaname::text, s.relname::text, s.indexrelname::text, pg_relation_size(s.indexrelid), s.idx_scan,
      s.idx_tup_read, i.indisunique, i.indisprimary, pg_get_indexdef(s.indexrelid)
    from pg_stat_user_indexes s join pg_index i on i.indexrelid = s.indexrelid
    where s.schemaname in ('public', 'storage')
    order by s.idx_scan asc, pg_relation_size(s.indexrelid) desc;
end;
$$;

-- Per-entity revision statistics, largest first.
create function public.admin_db_revision_stats(p_limit integer default 50)
returns table (entity_type text, entity_id uuid, title text, revisions bigint, distinct_contents bigint,
  bytes bigint, duplicate_bytes bigint, latest_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform wisnip_internal.require_capability('database.inspect');
  return query
    (select 'production'::text, r.production_id, max(p.title), count(*), count(distinct r.content_hash),
      sum(pg_column_size(r.snapshot))::bigint,
      (sum(pg_column_size(r.snapshot)) - sum(pg_column_size(r.snapshot)) filter (where r.first_of_hash))::bigint,
      max(r.created_at)
    from (select x.*, row_number() over (partition by x.production_id, x.content_hash order by x.created_at, x.id) = 1 as first_of_hash
          from public.production_revisions x) r
    join public.productions p on p.id = r.production_id
    group by r.production_id
    union all
    select 'resource'::text, r.resource_id, max(r.document->>'name'), count(*), count(distinct r.content_hash),
      sum(pg_column_size(r.document))::bigint,
      (sum(pg_column_size(r.document)) - sum(pg_column_size(r.document)) filter (where r.first_of_hash))::bigint,
      max(r.created_at)
    from (select x.*, row_number() over (partition by x.resource_id, x.content_hash order by x.created_at, x.id) = 1 as first_of_hash
          from public.resource_revisions x) r
    group by r.resource_id)
    order by 6 desc
    limit greatest(1, least(coalesce(p_limit, 50), 500));
end;
$$;

create function public.admin_db_storage_stats()
returns table (bucket text, objects bigint, bytes bigint, oldest timestamptz, newest timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform wisnip_internal.require_capability('database.inspect');
  return query
    select o.bucket_id::text, count(*), coalesce(sum((o.metadata->>'size')::bigint), 0)::bigint, min(o.created_at), max(o.created_at)
    from storage.objects o group by o.bucket_id order by 3 desc;
end;
$$;

-- Top statements when pg_stat_statements is installed. Query text is truncated.
create function public.admin_db_query_stats(p_limit integer default 25)
returns table (query text, calls bigint, total_ms double precision, mean_ms double precision, rows_returned bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  location text;
begin
  perform wisnip_internal.require_capability('database.inspect');
  select n.nspname into location from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pg_stat_statements';
  if location is null then return; end if;
  return query execute format(
    'select left(regexp_replace(s.query, ''\s+'', '' '', ''g''), 400), s.calls, s.total_exec_time, s.mean_exec_time, s.rows
     from %I.pg_stat_statements s join pg_database d on d.oid = s.dbid
     where d.datname = current_database() and s.query not ilike ''%%pg_stat_statements%%''
     order by s.total_exec_time desc limit %s', location, greatest(1, least(coalesce(p_limit, 25), 100)));
end;
$$;

-- ---------------------------------------------------------------------------
-- Reference checks shared by cleanup and storage deletion policy
-- ---------------------------------------------------------------------------
create function wisnip_internal.production_revision_referenced(p_production uuid, p_revision uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.productions p where p.id = p_production and p.published_revision_id = p_revision)
    or exists (select 1 from public.wisnip_production_reviews v where v.revision_id = p_revision)
    or exists (select 1 from public.catalogue_entries e
      where jsonb_path_exists(e.draft, '$.**.revisionId ? (@ == $id)', jsonb_build_object('id', p_revision::text)))
    or exists (select 1 from public.catalogue_publications c
      where jsonb_path_exists(c.snapshot, '$.**.revisionId ? (@ == $id)', jsonb_build_object('id', p_revision::text)))
$$;

create function wisnip_internal.resource_revision_referenced(p_resource uuid, p_revision uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  with ref as (select jsonb_build_object('id', p_revision::text) as v)
  select exists (select 1 from public.productions p, ref
      where jsonb_path_exists(p.document, '$.resources[*].revisionId ? (@ == $id)', ref.v))
    or exists (select 1 from public.production_scenes s where s.document #>> '{prerender,revisionId}' = p_revision::text)
    or exists (select 1 from public.production_revisions r, ref
      where jsonb_path_exists(r.snapshot, '$.resources[*].revisionId ? (@ == $id)', ref.v)
         or jsonb_path_exists(r.snapshot, '$.scenes[*].prerender.revisionId ? (@ == $id)', ref.v))
    or exists (select 1 from public.resource_revisions r, ref
      where r.id <> p_revision and jsonb_path_exists(r.document, '$.dependencies[*].revisionId ? (@ == $id)', ref.v))
    or exists (select 1 from public.catalogue_publications c, ref
      where jsonb_path_exists(c.snapshot, '$.dependencies.resources[*].revisionId ? (@ == $id)', ref.v))
    or exists (select 1 from public.studio_autosaves a, ref
      where jsonb_path_exists(a.document, '$.resources[*].revisionId ? (@ == $id)', ref.v))
    or exists (select 1 from public.ai_job_artifacts a join public.ai_jobs j on j.id = a.job_id, ref
      where j.status not in ('succeeded', 'failed', 'cancelled')
        and jsonb_path_exists(a.content, '$.**.revisionId ? (@ == $id)', ref.v))
$$;

create function wisnip_internal.media_object_referenced(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.resource_revisions r where r.document #>> '{source,path}' = p_name)
    or exists (select 1 from public.catalogue_entries e where strpos(e.draft::text, 'storage:' || p_name) > 0)
    or exists (select 1 from public.catalogue_publications c where strpos(c.snapshot::text, 'storage:' || p_name) > 0)
$$;

-- Unreferenced media may be deleted by a super administrator through the Storage API, and only
-- after a day so uploads waiting for their revision row are never collected.
create function public.wisnip_media_deletable(p_name text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.wisnip_has_capability('database.cleanup')
    and not wisnip_internal.media_object_referenced(p_name)
    and exists (select 1 from storage.objects o where o.bucket_id = 'wisnip-stage8-media' and o.name = p_name
      and o.created_at < now() - interval '1 day')
$$;
revoke execute on function public.wisnip_media_deletable(text) from public, anon;
grant execute on function public.wisnip_media_deletable(text) to authenticated;
create policy "Stage 8 media unreferenced cleanup" on storage.objects for delete to authenticated
  using (bucket_id = 'wisnip-stage8-media' and (select public.wisnip_media_deletable(name)));

-- ---------------------------------------------------------------------------
-- Cleanup candidates. Each category is conservative: published, pinned, reviewed, referenced,
-- newest and active-job material is always excluded.
-- ---------------------------------------------------------------------------
create function wisnip_internal.retention(p_path text[], p_default integer)
returns integer language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> p_path)::integer from public.wisnip_platform_config where key = 'retention'), p_default)
$$;

create function wisnip_internal.cleanup_candidates(p_category text, p_limit integer)
returns table (item_type text, item_id text, parent_id text, reason text, bytes bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  keep_latest integer := greatest(1, wisnip_internal.retention(array['productionCheckpoints', 'keepLatest'], 20));
  checkpoint_age integer := wisnip_internal.retention(array['productionCheckpoints', 'maxAgeDays'], 30);
  autosave_age integer := wisnip_internal.retention(array['autosaves', 'maxAgeDays'], 30);
  artifact_age integer := wisnip_internal.retention(array['aiArtifacts', 'maxAgeDays'], 14);
  ai_checkpoint_age integer := wisnip_internal.retention(array['aiCheckpoints', 'maxAgeDays'], 7);
  lim integer := greatest(1, least(coalesce(p_limit, 500), 2000));
begin
  if p_category = 'duplicate-production-revisions' then
    -- A later revision identical to an earlier one of the same production; the earliest is kept.
    return query
      select 'production_revision', r.id::text, r.production_id::text,
        'Identical to revision ' || r.keeper::text, pg_column_size(r.snapshot)::bigint
      from (select x.*, first_value(x.id) over w as keeper, row_number() over w as n
            from public.production_revisions x
            window w as (partition by x.production_id, x.content_hash order by x.created_at, x.id)) r
      where r.n > 1 and not wisnip_internal.production_revision_referenced(r.production_id, r.id)
      order by r.created_at limit lim;
  elsif p_category = 'expired-production-checkpoints' then
    if checkpoint_age <= 0 then return; end if;
    return query
      select 'production_revision', r.id::text, r.production_id::text,
        'Checkpoint older than ' || checkpoint_age || ' days beyond the newest ' || keep_latest, pg_column_size(r.snapshot)::bigint
      from (select x.*, row_number() over (partition by x.production_id order by x.version desc, x.created_at desc) as n
            from public.production_revisions x where x.kind in ('checkpoint', 'ai')) r
      where r.n > keep_latest and r.created_at < now() - make_interval(days => checkpoint_age)
        and not wisnip_internal.production_revision_referenced(r.production_id, r.id)
      order by r.created_at limit lim;
  elsif p_category = 'duplicate-resource-revisions' then
    return query
      select 'resource_revision', r.id::text, r.resource_id::text,
        'Identical to revision ' || r.keeper::text, pg_column_size(r.document)::bigint
      from (select x.*, first_value(x.id) over w as keeper, row_number() over w as n
            from public.resource_revisions x
            window w as (partition by x.resource_id, x.content_hash order by x.created_at, x.id)) r
      where r.n > 1 and not wisnip_internal.resource_revision_referenced(r.resource_id, r.id)
      order by r.created_at limit lim;
  elsif p_category = 'stale-autosaves' then
    if autosave_age <= 0 then return; end if;
    return query
      select 'autosave', a.production_id::text || ':' || a.user_id::text, a.production_id::text,
        case when p.version > a.base_version then 'Superseded by a later save' else 'Older than ' || autosave_age || ' days' end,
        pg_column_size(a.document)::bigint
      from public.studio_autosaves a join public.productions p on p.id = a.production_id
      where a.updated_at < now() - make_interval(days => autosave_age) or p.version > a.base_version
      order by a.updated_at limit lim;
  elsif p_category = 'expired-ai-artifacts' then
    if artifact_age <= 0 then return; end if;
    return query
      select 'ai_artifact', a.id::text, a.job_id::text, 'Artifact of a ' || j.status || ' job older than ' || artifact_age || ' days',
        pg_column_size(a.content)::bigint
      from public.ai_job_artifacts a join public.ai_jobs j on j.id = a.job_id
      where j.status in ('succeeded', 'failed', 'cancelled') and coalesce(j.finished_at, j.updated_at) < now() - make_interval(days => artifact_age)
      order by a.created_at limit lim;
  elsif p_category = 'expired-ai-checkpoints' then
    if ai_checkpoint_age <= 0 then return; end if;
    return query
      select 'ai_checkpoint', c.thread_id::text || ':' || c.checkpoint_ns || ':' || c.checkpoint_id, c.thread_id::text,
        'Checkpoint of a ' || j.status || ' job', (octet_length(c.checkpoint) + coalesce((select sum(octet_length(w.value))
          from public.ai_checkpoint_writes w where w.thread_id = c.thread_id and w.checkpoint_ns = c.checkpoint_ns
            and w.checkpoint_id = c.checkpoint_id), 0))::bigint
      from public.ai_checkpoints c join public.ai_jobs j on j.id = c.thread_id
      where j.status in ('succeeded', 'failed', 'cancelled') and coalesce(j.finished_at, j.updated_at) < now() - make_interval(days => ai_checkpoint_age)
      order by c.created_at limit lim;
  elsif p_category = 'unreferenced-media' then
    -- Reported here for review; deletion happens through the Storage API under the
    -- "Stage 8 media unreferenced cleanup" policy, which re-checks every reference.
    return query
      select 'storage_object', o.name::text, o.bucket_id::text, 'No resource revision or catalogue entry references this object',
        coalesce((o.metadata->>'size')::bigint, 0)
      from storage.objects o
      where o.bucket_id = 'wisnip-stage8-media' and o.created_at < now() - interval '1 day'
        and not wisnip_internal.media_object_referenced(o.name)
      order by o.created_at limit lim;
  elsif p_category = 'unused-resources' then
    -- Informational: active resources that nothing references. Archive them from Resources.
    return query
      select 'resource', res.id::text, null::text, 'Not referenced by any production, revision, resource or publication',
        coalesce((select sum(pg_column_size(r.document)) from public.resource_revisions r where r.resource_id = res.id), 0)::bigint
      from public.resources res
      where res.archived_at is null
        and not exists (select 1 from public.resource_revisions r where r.resource_id = res.id
          and wisnip_internal.resource_revision_referenced(res.id, r.id))
        and not exists (select 1 from public.productions p
          where jsonb_path_exists(p.document, '$.resources[*].resourceId ? (@ == $id)', jsonb_build_object('id', res.id::text)))
      order by res.created_at limit lim;
  else
    raise exception 'Unknown cleanup category.';
  end if;
end;
$$;
revoke execute on function wisnip_internal.cleanup_candidates(text, integer) from public, anon, authenticated;

create function public.admin_cleanup_preview(p_category text, p_limit integer default 500)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  items jsonb;
begin
  perform wisnip_internal.require_capability('database.inspect');
  select coalesce(jsonb_agg(jsonb_build_object('type', c.item_type, 'id', c.item_id, 'parent', c.parent_id,
      'reason', c.reason, 'bytes', c.bytes) order by c.item_id), '[]'::jsonb)
    into items from wisnip_internal.cleanup_candidates(p_category, p_limit) c;
  return jsonb_build_object('category', p_category, 'items', items, 'count', jsonb_array_length(items),
    'bytes', (select coalesce(sum((i->>'bytes')::bigint), 0) from jsonb_array_elements(items) i),
    'token', md5(p_category || ':' || (select coalesce(string_agg(i->>'id', ',' order by i->>'id'), '') from jsonb_array_elements(items) i)),
    'executable', p_category not in ('unreferenced-media', 'unused-resources'),
    'previewedAt', now());
end;
$$;

-- Re-derives the candidates in this transaction and refuses to run when they differ from the
-- previewed set. p_confirmation must repeat the category name.
create function public.admin_cleanup_execute(p_category text, p_token text, p_confirmation text, p_limit integer default 500)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  preview jsonb;
  ids text[];
  deleted integer := 0;
  run_id bigint;
begin
  perform wisnip_internal.require_capability('database.cleanup');
  if p_confirmation is distinct from p_category then
    raise exception 'Type the cleanup category to confirm.';
  end if;
  if p_category in ('unreferenced-media', 'unused-resources') then
    raise exception 'This category is reviewed here and executed from its own workflow.';
  end if;
  -- Serialize cleanups.
  perform pg_advisory_xact_lock(hashtext('wisnip-cleanup'));
  preview := public.admin_cleanup_preview(p_category, p_limit);
  if preview->>'token' is distinct from p_token then
    raise exception 'The cleanup candidates changed since the preview. Preview again.';
  end if;
  select coalesce(array_agg(i->>'id'), '{}') into ids from jsonb_array_elements(preview->'items') i;
  if cardinality(ids) = 0 then return jsonb_build_object('deleted', 0); end if;

  if p_category in ('duplicate-production-revisions', 'expired-production-checkpoints') then
    delete from public.production_revisions r where r.id::text = any(ids)
      and not wisnip_internal.production_revision_referenced(r.production_id, r.id);
  elsif p_category = 'duplicate-resource-revisions' then
    delete from public.resource_revisions r where r.id::text = any(ids)
      and not wisnip_internal.resource_revision_referenced(r.resource_id, r.id);
  elsif p_category = 'stale-autosaves' then
    delete from public.studio_autosaves a where (a.production_id::text || ':' || a.user_id::text) = any(ids);
  elsif p_category = 'expired-ai-artifacts' then
    delete from public.ai_job_artifacts a where a.id::text = any(ids);
  elsif p_category = 'expired-ai-checkpoints' then
    delete from public.ai_checkpoint_writes w where (w.thread_id::text || ':' || w.checkpoint_ns || ':' || w.checkpoint_id) = any(ids);
    delete from public.ai_checkpoints c where (c.thread_id::text || ':' || c.checkpoint_ns || ':' || c.checkpoint_id) = any(ids);
  end if;
  get diagnostics deleted = row_count;

  insert into public.wisnip_cleanup_runs(category, token, item_count, bytes, items)
    values (p_category, p_token, deleted, (preview->>'bytes')::bigint, to_jsonb(ids)) returning id into run_id;
  perform wisnip_internal.audit('database.cleanup', 'cleanup', p_category,
    deleted || ' item(s) removed', jsonb_build_object('run', run_id, 'bytes', preview->'bytes', 'previewed', cardinality(ids)));
  return jsonb_build_object('deleted', deleted, 'run', run_id, 'bytes', preview->'bytes');
end;
$$;

revoke execute on function public.admin_db_overview(), public.admin_db_table_stats(), public.admin_db_index_stats(),
  public.admin_db_revision_stats(integer), public.admin_db_storage_stats(), public.admin_db_query_stats(integer),
  public.admin_cleanup_preview(text, integer), public.admin_cleanup_execute(text, text, text, integer) from public, anon;
grant execute on function public.admin_db_overview(), public.admin_db_table_stats(), public.admin_db_index_stats(),
  public.admin_db_revision_stats(integer), public.admin_db_storage_stats(), public.admin_db_query_stats(integer),
  public.admin_cleanup_preview(text, integer), public.admin_cleanup_execute(text, text, text, integer) to authenticated;
revoke execute on function wisnip_internal.production_revision_referenced(uuid, uuid),
  wisnip_internal.resource_revision_referenced(uuid, uuid), wisnip_internal.media_object_referenced(text),
  wisnip_internal.retention(text[], integer) from public, anon, authenticated;
