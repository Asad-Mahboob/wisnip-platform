-- A named Studio save is immutable. Publishing pins one revision independently of the draft.
alter table public.production_revisions
  add constraint production_revisions_owner_revision_key unique (production_id, id);
alter table public.productions add column published_revision_id uuid;
alter table public.productions add constraint production_published_revision_fk
  foreign key (id, published_revision_id) references public.production_revisions(production_id, id);

with released as (
  select distinct on (r.production_id) r.production_id, r.id
  from public.catalogue_entries e
  join public.catalogue_publications p on p.entry_id = e.id and p.id = e.published_id
  cross join lateral jsonb_array_elements(coalesce(p.snapshot #> '{dependencies,productions}', '[]')) link
  join public.production_revisions r on r.id::text = link->>'revisionId'
    and r.production_id::text = link->>'productionId'
  where e.archived_at is null
  order by r.production_id, r.version desc, r.id
)
update public.productions p set published_revision_id = released.id
from released where p.id = released.production_id and p.archived_at is null;

create function public.admin_published_productions()
returns table (id uuid, revision_id uuid, title text, label text, version bigint, mode text)
language sql stable security invoker set search_path = '' as $$
  select p.id, r.id, r.snapshot->>'title', r.label, r.version, r.snapshot #>> '{settings,mode}'
  from public.productions p
  join public.production_revisions r on (r.production_id, r.id) = (p.id, p.published_revision_id)
  where p.archived_at is null and (select public.wisnip_current_admin_role()) = 'super_admin'
  order by r.snapshot->>'title', p.id
$$;

create function public.studio_load_working(p_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'production', p.document || jsonb_build_object('scenes', coalesce((
      select jsonb_agg(s.document order by s.position) from public.production_scenes s
      where s.production_id = p.id), '[]'::jsonb)),
    'version', p.version, 'publishedRevision', p.published_revision_id,
    'versions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.label, 'description', '', 'createdAt', r.created_at) order by r.version)
      from public.production_revisions r where r.production_id = p.id), '[]'::jsonb))
  from public.productions p
  where p.archived_at is null and (p_id is null or p.id = p_id)
    and (select public.wisnip_current_admin_role()) = 'super_admin'
  order by p.updated_at desc, p.id limit 1
$$;

revoke execute on function public.admin_published_productions(), public.studio_load_working(uuid) from public, anon;
grant execute on function public.admin_published_productions(), public.studio_load_working(uuid) to authenticated;

create function public.admin_production_list(p_archived boolean, p_mode text, p_query text, p_offset integer)
returns table (
  id uuid, title text, description text, version bigint, updated_at timestamptz,
  archived_at timestamptz, published_revision_id uuid, settings jsonb,
  scene_count bigint, frames bigint, total bigint
)
language sql stable security invoker set search_path = '' as $$
  with page as (
    select p.id, p.title, p.description, p.version, p.updated_at, p.archived_at, p.published_revision_id,
      p.document->'settings' as settings, count(*) over () as total
    from public.productions p
    where (p.archived_at is not null) = p_archived
      and (coalesce(p_mode, '') = '' or p.document #>> '{settings,mode}' = p_mode)
      and (coalesce(p_query, '') = '' or strpos(lower(concat_ws(' ', p.title, p.description)), lower(left(p_query, 160))) > 0)
      and (select public.wisnip_current_admin_role()) = 'super_admin'
    order by p.updated_at desc, p.id
    limit 24 offset greatest(0, least(p_offset, 239976))
  )
  select page.id, page.title, page.description, page.version, page.updated_at, page.archived_at,
    page.published_revision_id, page.settings, stats.scene_count, stats.frames, page.total
  from page cross join lateral (
    select count(*) scene_count, coalesce(sum((s.document->>'durationInFrames')::integer), 0) frames
    from public.production_scenes s where s.production_id = page.id
  ) stats
  order by page.updated_at desc, page.id
$$;
revoke execute on function public.admin_production_list(boolean, text, text, integer) from public, anon;
grant execute on function public.admin_production_list(boolean, text, text, integer) to authenticated;

create index resource_revisions_latest_idx on public.resource_revisions(resource_id, created_at desc, id desc);

create function public.admin_resource_revisions(p_resource uuid)
returns table (
  id uuid, revision_id uuid, created_at timestamptz, name text, kind text, target text,
  parameters jsonb, source_type text, mime_type text, archived boolean
)
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select r.id, r.archived_at, rr.id as revision_id, rr.created_at, rr.document
    from public.resources r cross join lateral (
      select v.id, v.created_at, v.document from public.resource_revisions v
      where v.resource_id = r.id order by v.created_at desc, v.id desc
      limit (case when p_resource is null then 1 else null end)
    ) rr
    where (p_resource is null or r.id = p_resource)
      and (select public.wisnip_current_admin_role()) = 'super_admin'
  )
  select id, revision_id, created_at, document->>'name', document->>'kind', document->>'target',
    document->'parameters', document #>> '{source,type}', document #>> '{source,mimeType}', archived_at is not null
  from selected order by created_at desc, revision_id desc
$$;
revoke execute on function public.admin_resource_revisions(uuid) from public, anon;
grant execute on function public.admin_resource_revisions(uuid) to authenticated;

create function public.guard_catalogue_production_selection()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  field text;
  link jsonb;
  selected uuid;
  published uuid;
  mode text;
  deleted timestamptz;
begin
  if new.kind not in ('flow', 'journey', 'journey-item') then return new; end if;
  foreach field in array array['summary', 'exploration', 'production', 'trailer'] loop
    link := new.draft->field;
    if link is null or link = 'null'::jsonb then continue; end if;
    if tg_op = 'UPDATE' then
      if (old.draft->field) is not distinct from link then continue; end if;
    end if;
    selected := (link->>'revisionId')::uuid;
    select p.published_revision_id, p.archived_at into published, deleted
      from public.productions p where p.id = (link->>'productionId')::uuid for share;
    if not found or deleted is not null or selected is null or published is distinct from selected then
      raise exception 'Choose the published revision of an active production for %.', field;
    end if;
    select r.snapshot #>> '{settings,mode}' into mode from public.production_revisions r
      where r.id = selected;
    if mode is null or (field = 'summary' and mode <> 'timeline')
      or (field = 'exploration' and mode not in ('interactive', 'hybrid'))
      or (field in ('production', 'trailer') and mode not in ('timeline', 'hybrid')) then
      raise exception 'The published production is incompatible with %.', field;
    end if;
  end loop;
  return new;
end;
$$;
revoke execute on function public.guard_catalogue_production_selection() from public, anon, authenticated;
create trigger protect_catalogue_production_selection before insert or update of draft on public.catalogue_entries
  for each row execute function public.guard_catalogue_production_selection();

-- Reversible deletion retains immutable revisions and shared storage objects.
create function public.guard_admin_archive()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  ref jsonb := jsonb_build_object('id', new.id::text);
  publication jsonb;
begin
  if tg_table_name = 'catalogue_entries' then
    if new.kind = 'edition' and old.published_id is not null and new.published_id is null then
      select snapshot->'metadata' into publication from public.catalogue_publications where id = old.published_id;
      if publication->>'active' = 'true'
         and coalesce((publication->>'endsAt')::timestamptz > now(), true) then
        raise exception 'Publish an inactive Edition before removing this active or scheduled Edition.';
      end if;
    end if;
  end if;
  if old.archived_at is not null or new.archived_at is null then return new; end if;
  if tg_table_name = 'productions' then
    if exists (select 1 from public.catalogue_entries e where e.archived_at is null
        and jsonb_path_exists(e.draft, '$.**.productionId ? (@ == $id)', ref))
      or exists (select 1 from public.catalogue_entries e join public.catalogue_publications p on p.id = e.published_id
        where e.archived_at is null
          and jsonb_path_exists(p.snapshot #> '{dependencies,productions}', '$[*].productionId ? (@ == $id)', ref)) then
      raise exception 'This production is referenced by a catalogue draft or publication. Remove or replace the association first.';
    end if;
  elsif tg_table_name = 'resources' then
    if exists (select 1 from public.productions p
        where jsonb_path_exists(p.document, '$.resources[*].resourceId ? (@ == $id)', ref))
      or exists (select 1 from public.production_scenes s
        where s.document #>> '{prerender,resourceId}' = new.id::text)
      or exists (select 1 from public.production_revisions r
        where jsonb_path_exists(r.snapshot, '$.resources[*].resourceId ? (@ == $id)', ref)
          or jsonb_path_exists(r.snapshot, '$.scenes[*].prerender.resourceId ? (@ == $id)', ref))
      or exists (select 1 from public.resource_revisions r
        where r.resource_id <> new.id and jsonb_path_exists(r.document, '$.dependencies[*].resourceId ? (@ == $id)', ref))
      or exists (select 1 from public.catalogue_entries e join public.catalogue_publications p on p.id = e.published_id
        where e.archived_at is null and jsonb_path_exists(p.snapshot #> '{dependencies,resources}', '$[*].resourceId ? (@ == $id)', ref)) then
      raise exception 'This resource is used by a production, saved revision, or another resource. Its files and revisions are protected.';
    end if;
  elsif tg_table_name = 'catalogue_entries' then
    if exists (select 1 from public.catalogue_entries e where e.id <> new.id and e.archived_at is null
      and (e.parent_id = new.id or new.id::text in (e.draft->>'subject', e.draft->>'topic', e.draft->>'journey')
        or (e.draft->'related') ? new.id::text))
      or exists (select 1 from public.catalogue_entries e join public.catalogue_publications p on p.id = e.published_id
        where e.id <> new.id and e.archived_at is null
          and jsonb_path_exists(p.snapshot #> '{dependencies,catalogue}', '$[*].entryId ? (@ == $id)', ref)) then
      raise exception 'This entry has active children or catalogue references. Remove or replace those associations first.';
    end if;
    if new.kind = 'library' and (
      exists (select 1 from public.productions p where (p.document #> '{properties,libraryEntryIds}') ? new.id::text)
      or exists (select 1 from public.production_revisions r where (r.snapshot #> '{properties,libraryEntryIds}') ? new.id::text)
    ) then
      raise exception 'This Library entry is used by a production or saved production revision.';
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function public.guard_admin_archive() from public, anon, authenticated;
create trigger protect_production_archive before update of archived_at on public.productions
  for each row execute function public.guard_admin_archive();
create trigger protect_resource_archive before update of archived_at on public.resources
  for each row execute function public.guard_admin_archive();
create trigger protect_catalogue_archive before update of archived_at, published_id on public.catalogue_entries
  for each row execute function public.guard_admin_archive();
