-- Keep immutable snapshots untouched. Compute once per revision, including
-- catalogue pins that outlive the current Studio publication.
create table wisnip_internal.running_times (
  revision_id uuid primary key references public.production_revisions(id) on delete cascade,
  seconds double precision not null check (seconds > 0 and seconds < 'Infinity'::float8)
);
revoke all on wisnip_internal.running_times from public, anon, authenticated;

create function wisnip_internal.running_time(document jsonb)
returns double precision language sql immutable strict set search_path = '' as $$
  select case when document #>> '{settings,fps}' ~ '^[1-9][0-9]{0,5}([.][0-9]{1,8})?$'
    and bool_and(coalesce(scene->>'durationInFrames' ~ '^[1-9][0-9]{0,9}$', false))
    then sum(case when scene->>'durationInFrames' ~ '^[1-9][0-9]{0,9}$'
      then (scene->>'durationInFrames')::float8 end) / (document #>> '{settings,fps}')::float8 end
  from jsonb_array_elements(case when jsonb_typeof(document->'scenes')='array'
    then document->'scenes' else '[]'::jsonb end) scene
$$;

create function wisnip_internal.record_running_times() returns trigger
language plpgsql security definer set search_path = '' as $$
declare ids uuid[];
begin
  if tg_table_name = 'productions' then
    ids := array[new.published_revision_id];
  else
    select array_agg(r.id) into ids
    from jsonb_array_elements(new.snapshot #> '{dependencies,productions}') pin
    join public.production_revisions r on r.id = (pin->>'revisionId')::uuid
      and r.production_id = (pin->>'productionId')::uuid;
  end if;
  with calculated as materialized (
    select r.id, wisnip_internal.running_time(r.snapshot) seconds
    from public.production_revisions r where r.id = any(ids)
      and not exists (select from wisnip_internal.running_times t where t.revision_id=r.id)
  )
  insert into wisnip_internal.running_times select * from calculated where seconds is not null
  on conflict do nothing;
  return new;
end $$;
revoke all on function wisnip_internal.record_running_times() from public, anon, authenticated;
create trigger record_studio_duration after insert or update of published_revision_id on public.productions
  for each row when (new.published_revision_id is not null) execute function wisnip_internal.record_running_times();
create trigger record_catalogue_durations after insert on public.catalogue_publications
  for each row execute function wisnip_internal.record_running_times();

with pins as (
  select published_revision_id id from public.productions where published_revision_id is not null
  union
  select (pin->>'revisionId')::uuid from public.catalogue_entries e
  join public.catalogue_publications p on p.id=e.published_id
  cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,productions}') pin
  where pin->>'revisionId' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
), calculated as materialized (
  select r.id, wisnip_internal.running_time(r.snapshot) seconds
  from pins join public.production_revisions r using(id)
)
insert into wisnip_internal.running_times select * from calculated where seconds is not null
on conflict do nothing;

-- Aggregate all visible episodes, not a global page of episodes. Never
-- advertise a partial series duration or use a trailer for a film.
create function public.wisnip_home_details(p_ids uuid[]) returns jsonb
language sql stable security definer set search_path = '' as $$
  with visible as materialized (
    select p.entry_id, p.parent_id, p.kind, p.snapshot,
      case p.kind when 'flow' then p.snapshot #> '{metadata,summary}'
        when 'journey-item' then p.snapshot #> '{metadata,production}' end pin
    from wisnip_internal.published() p
    where p.kind in ('flow','journey-item') and
      (p.entry_id = any(p_ids[1:64]) or p.parent_id = any(p_ids[1:64]))
  ), measured as (
    select v.*, t.seconds from visible v
    left join wisnip_internal.running_times t on t.revision_id=(v.pin->>'revisionId')::uuid
      and v.snapshot #> '{dependencies,productions}' @> jsonb_build_array(v.pin)
  ), parents as (
    select parent_id, case when count(*)=count(seconds) then sum(seconds) end seconds,
      (array_agg(entry_id order by (snapshot->>'position')::int,entry_id))[1] first_id
    from measured where kind='journey-item' and parent_id=any(p_ids[1:64]) group by parent_id
  )
  select jsonb_build_object(
    'durations', coalesce((select jsonb_object_agg(key,seconds) from (
      select distinct pin->>'revisionId' key, seconds from measured where seconds is not null
        and (entry_id=any(p_ids[1:64]) or entry_id in (select first_id from parents))
      union all select parent_id::text,seconds from parents where seconds is not null
    ) d), '{}'),
    'episodes', coalesce((select jsonb_agg(snapshot - 'dependencies' ||
      jsonb_build_object('dependencies', '{"productions":[],"resources":[]}'::jsonb))
      from measured where entry_id in (select first_id from parents)), '[]'))
$$;
revoke all on function public.wisnip_home_details(uuid[]) from public;
grant execute on function public.wisnip_home_details(uuid[]) to anon, authenticated;

-- Derived paths are immutable. An unpublished original cannot authorize a variant.
create policy home_variant_insert on storage.objects for insert to authenticated with check (
  bucket_id='wisnip-stage8-media' and (select public.wisnip_current_admin_role())='super_admin'
  and name ~ '^home-v1/[a-f0-9]{64}[.](png|jpe?g|webp)/(480|800|1280|1920)[.]webp$'
);
create policy home_variant_read on storage.objects for select to anon, authenticated using (
  bucket_id='wisnip-stage8-media'
  and name ~ '^home-v1/[a-f0-9]{64}[.](png|jpe?g|webp)/(480|800|1280|1920)[.]webp$'
  and public.public_media_available(bucket_id, split_part(name,'/',2))
);

-- A guest claim may seed a missing position, never overwrite an account's
-- saved progress or completion. Stale pins are acknowledged but discarded.
create function public.wisnip_claim_journeys(p_owner uuid, p_records jsonb) returns uuid[]
language plpgsql security definer set search_path = '' as $$
declare accepted uuid[];
begin
  if auth.uid() is null or auth.uid() is distinct from p_owner or
     coalesce((auth.jwt()->>'is_anonymous')::boolean,false) or jsonb_array_length(p_records)>400 then
    raise exception 'Forbidden';
  end if;
  with incoming as (
    select distinct on (entry) * from jsonb_to_recordset(p_records)
      as x(entry uuid, revision uuid, seconds float8, completed boolean)
    where seconds between 0 and 86400 order by entry, completed desc, seconds desc
  ), saved as (
    insert into public.wisnip_history(user_id,entry_id,revision_id,seconds,completed)
    select p_owner,i.entry,i.revision,i.seconds,i.completed
    from incoming i join wisnip_internal.published() p on p.entry_id=i.entry and p.kind='journey-item'
    where p.snapshot #>> '{metadata,production,revisionId}'=i.revision::text
      and p.snapshot #> '{dependencies,productions}' @> jsonb_build_array(p.snapshot #> '{metadata,production}')
    on conflict do nothing
  )
  select coalesce(array_agg(entry),array[]::uuid[]) into accepted from incoming;
  return accepted;
end $$;
revoke all on function public.wisnip_claim_journeys(uuid,jsonb) from public, anon;
grant execute on function public.wisnip_claim_journeys(uuid,jsonb) to authenticated;
