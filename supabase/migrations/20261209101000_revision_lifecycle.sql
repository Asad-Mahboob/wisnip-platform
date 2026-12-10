-- Intelligent Admin, part 2: revision lifecycle.
-- Adds deterministic content hashes, revision kinds, deduplicating save functions and autosave.
-- Existing revisions are kept unchanged. Adding stored generated columns rewrites the two
-- revision tables once while the migration holds their locks.

-- jsonb text output is canonical (sorted keys, normalized whitespace), so md5 of the jsonb text is
-- a deterministic content fingerprint. Resource hashes exclude identity and timestamps so that a
-- re-save of unchanged content is recognizable.
alter table public.production_revisions
  add column content_hash text generated always as (md5(snapshot::text)) stored,
  add column kind text not null default 'named' check (kind in ('named', 'checkpoint', 'ai', 'migrated')),
  add column description text not null default '' check (char_length(description) <= 2000);
create index production_revisions_hash_idx on public.production_revisions(production_id, content_hash);
create index production_revisions_latest_idx on public.production_revisions(production_id, version desc, created_at desc);

alter table public.resource_revisions
  add column content_hash text generated always as (md5((document - 'id' - 'revisionId' - 'createdAt')::text)) stored;
create index resource_revisions_hash_idx on public.resource_revisions(resource_id, content_hash);

-- Saves the working draft and, when labelled, records a revision unless the latest revision of
-- the production has identical content. Identical drafts are not rewritten.
create function public.studio_save_v2(p_document jsonb, p_expected bigint, p_label text default null,
  p_kind text default 'named', p_description text default '')
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  k uuid := (p_document->>'id')::uuid;
  v bigint;
  current_doc jsonb;
  current_scenes jsonb;
  latest public.production_revisions%rowtype;
  revision uuid;
  unchanged boolean := false;
begin
  if p_kind not in ('named', 'checkpoint', 'ai') then raise exception 'Invalid revision kind'; end if;
  if p_expected > 0 then
    select p.version, p.document into v, current_doc from public.productions p
      where p.id = k and p.archived_at is null for update;
    if v is distinct from p_expected then raise exception 'Save conflict: reload production before saving'; end if;
    select coalesce(jsonb_agg(s.document order by s.position), '[]'::jsonb) into current_scenes
      from public.production_scenes s where s.production_id = k;
    unchanged := current_doc = (p_document - 'scenes') and current_scenes = p_document->'scenes';
  end if;
  if unchanged then
    -- Still enforce the caller's permission to edit the draft.
    if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' and not public.wisnip_can_edit_draft(k) then
      raise insufficient_privilege using message = 'Draft save forbidden';
    end if;
  else
    v := public.studio_save(p_document, p_expected, null);
  end if;
  if p_label is null then
    return jsonb_build_object('version', v, 'revision', null, 'deduplicated', false, 'unchanged', unchanged);
  end if;
  select * into latest from public.production_revisions r where r.production_id = k
    order by r.version desc, r.created_at desc, r.id desc limit 1;
  if found and latest.content_hash = md5(p_document::text) then
    return jsonb_build_object('version', v, 'revision', latest.id, 'deduplicated', true, 'unchanged', unchanged);
  end if;
  insert into public.production_revisions(production_id, version, label, snapshot, kind, description)
    values (k, v, left(p_label, 200), p_document, p_kind, left(coalesce(p_description, ''), 2000))
    returning id into revision;
  return jsonb_build_object('version', v, 'revision', revision, 'deduplicated', false, 'unchanged', unchanged);
end;
$$;
revoke execute on function public.studio_save_v2(jsonb, bigint, text, text, text) from public, anon;
grant execute on function public.studio_save_v2(jsonb, bigint, text, text, text) to authenticated;

-- Wraps the existing resource save. Returns the identity that holds the content: an identical
-- latest revision of the same resource is reused, and production-scoped binary assets (narration,
-- prerendered scenes) reuse an existing resource holding byte-identical content.
create function public.studio_save_resource_v2(p_document jsonb, p_new boolean)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  hash text := md5((p_document - 'id' - 'revisionId' - 'createdAt')::text);
  existing record;
begin
  if not p_new then
    select r.id, r.resource_id, r.content_hash into existing from public.resource_revisions r
      where r.resource_id = (p_document->>'id')::uuid
      order by r.created_at desc, r.id desc limit 1;
    if found and existing.content_hash = hash then
      return jsonb_build_object('resourceId', existing.resource_id, 'revisionId', existing.id, 'deduplicated', true);
    end if;
  elsif p_document #>> '{source,type}' = 'asset' and p_document #>> '{metadata,assetScope}' = 'production' then
    select r.id, r.resource_id into existing from public.resource_revisions r
      join public.resources res on res.id = r.resource_id and res.archived_at is null
      where r.content_hash = hash
        and r.document #>> '{source,checksum}' = p_document #>> '{source,checksum}'
      order by r.created_at desc, r.id desc limit 1;
    if found then
      return jsonb_build_object('resourceId', existing.resource_id, 'revisionId', existing.id, 'deduplicated', true);
    end if;
  end if;
  perform public.studio_save_resource(p_document, p_new);
  return jsonb_build_object('resourceId', p_document->>'id', 'revisionId', p_document->>'revisionId', 'deduplicated', false);
end;
$$;
revoke execute on function public.studio_save_resource_v2(jsonb, boolean) from public, anon;
grant execute on function public.studio_save_resource_v2(jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------------------
-- Autosave: one overwritten row per production and author. Never a revision.
-- ---------------------------------------------------------------------------
create table public.studio_autosaves (
  production_id uuid not null references public.productions(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  base_version bigint not null,
  document jsonb not null check (jsonb_typeof(document) = 'object' and pg_column_size(document) <= 8388608),
  content_hash text generated always as (md5(document::text)) stored,
  updated_at timestamptz not null default now(),
  primary key (production_id, user_id)
);
alter table public.studio_autosaves enable row level security;
revoke all on public.studio_autosaves from public, anon, authenticated;
grant select, delete on public.studio_autosaves to authenticated;
create policy studio_autosave_own on public.studio_autosaves for select to authenticated
  using (user_id = (select auth.uid()));
create policy studio_autosave_discard on public.studio_autosaves for delete to authenticated
  using (user_id = (select auth.uid()));

create function public.studio_autosave(p_id uuid, p_document jsonb, p_base_version bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  saved timestamptz;
begin
  if (select auth.uid()) is null or not (
    (select public.wisnip_current_admin_role()) is not distinct from 'super_admin' or public.wisnip_can_edit_draft(p_id)) then
    raise insufficient_privilege using message = 'Autosave forbidden';
  end if;
  if (p_document->>'id')::uuid is distinct from p_id or p_document->>'format' is distinct from 'wisnip-production' then
    raise exception 'Invalid autosave';
  end if;
  if not exists (select 1 from public.productions where id = p_id and archived_at is null) then
    raise exception 'Unknown production';
  end if;
  insert into public.studio_autosaves(production_id, user_id, base_version, document)
    values (p_id, (select auth.uid()), p_base_version, p_document)
    on conflict (production_id, user_id) do update
      set base_version = excluded.base_version, document = excluded.document, updated_at = now()
      where public.studio_autosaves.content_hash is distinct from md5(excluded.document::text)
         or public.studio_autosaves.base_version is distinct from excluded.base_version
    returning updated_at into saved;
  return jsonb_build_object('saved', saved is not null, 'updatedAt', saved);
end;
$$;
revoke execute on function public.studio_autosave(uuid, jsonb, bigint) from public, anon;
grant execute on function public.studio_autosave(uuid, jsonb, bigint) to authenticated;

-- Revision history with kinds and sizes, newest first, bounded.
create function public.studio_revision_history(p_id uuid, p_limit integer default 100)
returns table (id uuid, version bigint, label text, kind text, description text, created_at timestamptz,
  created_by uuid, bytes integer, content_hash text, published boolean)
language sql stable security invoker set search_path = '' as $$
  select r.id, r.version, r.label, r.kind, r.description, r.created_at, r.created_by,
    pg_column_size(r.snapshot), r.content_hash, p.published_revision_id = r.id
  from public.production_revisions r join public.productions p on p.id = r.production_id
  where r.production_id = p_id
  order by r.version desc, r.created_at desc, r.id desc
  limit greatest(1, least(coalesce(p_limit, 100), 500))
$$;
revoke execute on function public.studio_revision_history(uuid, integer) from public, anon;
grant execute on function public.studio_revision_history(uuid, integer) to authenticated;
