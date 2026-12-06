create table public.wisnip_flow_history (
  user_id uuid not null references auth.users on delete cascade,
  entry_id uuid not null references public.catalogue_entries on delete cascade,
  revision_id uuid not null references public.production_revisions,
  seconds integer not null check (seconds between 0 and 86400),
  seen_at timestamptz not null default statement_timestamp(),
  completed_at timestamptz,
  updated_at timestamptz not null default statement_timestamp(),
  primary key (user_id, entry_id)
);
alter table public.wisnip_flow_history enable row level security;
revoke all on public.wisnip_flow_history from public, anon, authenticated;
grant select on public.wisnip_flow_history to authenticated;
create policy read_own_flow_history on public.wisnip_flow_history for select to authenticated
using (user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)));
create index wisnip_flow_history_recent on public.wisnip_flow_history(user_id, updated_at desc);
create index wisnip_flow_history_entry on public.wisnip_flow_history(entry_id);

-- Keep the strongest legacy state while consolidating revisions into one record.
insert into public.wisnip_flow_history (user_id, entry_id, revision_id, seconds, seen_at, completed_at, updated_at)
select distinct on (h.user_id, h.entry_id) h.user_id, h.entry_id, h.revision_id, floor(h.seconds)::integer,
  h.updated_at, case when h.completed then h.updated_at end, h.updated_at
from public.wisnip_history h join public.catalogue_entries e on e.id = h.entry_id
where e.kind = 'flow' and (h.completed or h.seconds >= 3)
order by h.user_id, h.entry_id, h.completed desc, (h.revision_id::text =
  (select p.snapshot #>> '{metadata,summary,revisionId}' from public.catalogue_publications p
   where p.id = e.published_id)) desc nulls last, h.updated_at desc, h.revision_id;

delete from public.wisnip_history h using public.catalogue_entries e where e.id = h.entry_id and e.kind = 'flow';
alter policy write_own_history on public.wisnip_history with check (
  user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and public.wisnip_public_target(entry_id, array['journey','journey-item'])
  and public.public_production(entry_id, revision_id) is not null);

create view public.wisnip_watch_history with (security_invoker = true) as
  select user_id, entry_id, revision_id, seconds, completed, updated_at from public.wisnip_history
  union all
  select user_id, entry_id, revision_id, seconds, completed_at is not null, updated_at from public.wisnip_flow_history;
revoke all on public.wisnip_watch_history from public, anon, authenticated;
grant select on public.wisnip_watch_history to authenticated;

-- The only write interface derives ownership from the JWT and upgrades state monotonically.
create function public.wisnip_sync_flow_history(p_owner uuid, p_records jsonb)
returns uuid[] language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  accepted uuid[];
begin
  if owner_id is null or owner_id is distinct from p_owner or coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then
    raise insufficient_privilege;
  end if;
  if jsonb_typeof(p_records) is distinct from 'array' or jsonb_array_length(p_records) > 400
     or octet_length(p_records::text) > 60000 then
    raise exception 'Invalid history batch';
  end if;
  with incoming as materialized (
    select distinct on (r.entry) r.entry, r.revision, r.seconds, r.completed
    from jsonb_to_recordset(p_records) r(entry uuid, revision uuid, seconds integer, completed boolean)
    where r.seconds between 0 and 86400 and r.completed is not null
    order by r.entry, r.completed desc, r.seconds desc, r.revision
  ), validated as materialized (
    select i.* from incoming i
    join public.catalogue_entries e on e.id = i.entry and e.kind = 'flow'
    join public.production_revisions r on r.id = i.revision
    where exists (
      select 1 from public.catalogue_publications p
      where p.entry_id = e.id and p.created_at <= statement_timestamp()
        and coalesce(p.snapshot #>> '{metadata,visible}', 'true') = 'true'
        and coalesce((p.snapshot #>> '{metadata,releaseAt}')::timestamptz <= statement_timestamp(), true)
        and p.snapshot #> '{dependencies,productions}' @>
        jsonb_build_array(jsonb_build_object('revisionId', r.id, 'productionId', r.production_id))
    )
  ), saved as (
    insert into public.wisnip_flow_history as h (user_id, entry_id, revision_id, seconds, completed_at)
    select owner_id, entry, revision, seconds, case when completed then statement_timestamp() end
    from validated order by entry
    on conflict (user_id, entry_id) do update
      set revision_id = excluded.revision_id, seconds = excluded.seconds,
          completed_at = excluded.completed_at, updated_at = statement_timestamp()
      where h.completed_at is null and (excluded.completed_at is not null or (h.seconds = 0 and excluded.seconds > 0))
  )
  select coalesce(array_agg(entry), array[]::uuid[]) into accepted from validated;
  return accepted;
end
$$;
revoke execute on function public.wisnip_sync_flow_history(uuid,jsonb) from public, anon;
grant execute on function public.wisnip_sync_flow_history(uuid,jsonb) to authenticated;

create index wisnip_live_flow_entries on public.catalogue_entries(id)
where kind = 'flow' and archived_at is null and published_id is not null;

-- A feed cursor freezes release recency and the account's state transitions.
-- Rank narrow keys first and fetch full publication snapshots only for the selected page.
create function public.wisnip_discover_flows(
  p_subject uuid, p_topic uuid, p_query text, p_pin uuid, p_cutoff timestamptz,
  p_after bigint[], p_viewed uuid[], p_completed uuid[]
) returns table (snapshot jsonb, cutoff timestamptz, rank_key text[])
language sql stable security definer set search_path = '' as $$
  with settings as (
    select least(coalesce(p_cutoff, statement_timestamp()), statement_timestamp()) as cutoff,
      case when not coalesce((auth.jwt()->>'is_anonymous')::boolean, false) then auth.uid() end as owner
  ), local_state as (
    select id, max(tier) as tier from (
      select unnest(p_viewed[1:16000]) as id, 1 as tier
      union all select unnest(p_completed[1:16000]), 2
    ) hints group by id
  ), taxonomy as materialized (
    select entry_id::text as id, snapshot #>> '{metadata,title}' as title
    from wisnip_internal.published()
    where coalesce(p_query, '') <> '' and kind in ('subject', 'topic')
  ), candidates as (
    select e.id, p.id as publication, p.snapshot #>> '{metadata,subject}' as subject,
      p.snapshot #>> '{metadata,topic}' as topic, s.cutoff,
      greatest(coalesce(l.tier, 0), case when h.completed_at <= s.cutoff then 2 when h.seen_at <= s.cutoff then 1 else 0 end) as tier,
      (hashtext(e.id::text)::bigint + case when greatest(p.created_at,
        (p.snapshot #>> '{metadata,releaseAt}')::timestamptz) >= s.cutoff - interval '14 days'
        then -858993459 else 0 end) as score
    from settings s cross join public.catalogue_entries e
    join public.catalogue_publications p on p.entry_id = e.id and p.id = e.published_id
    left join public.wisnip_flow_history h on h.user_id = s.owner and h.entry_id = e.id
    left join local_state l on l.id = e.id
    left join taxonomy subject_name on subject_name.id = p.snapshot #>> '{metadata,subject}'
    left join taxonomy topic_name on topic_name.id = p.snapshot #>> '{metadata,topic}'
    where e.kind = 'flow' and e.archived_at is null and e.published_id is not null and p.created_at <= s.cutoff
      and e.id is distinct from p_pin
      and coalesce(p.snapshot #>> '{metadata,visible}', 'true') = 'true'
      and coalesce((p.snapshot #>> '{metadata,releaseAt}')::timestamptz <= s.cutoff, true)
      and (p_subject is null or p_subject::text = p.snapshot #>> '{metadata,subject}')
      and (p_topic is null or p_topic::text = p.snapshot #>> '{metadata,topic}')
      and (coalesce(p_query, '') = '' or strpos(lower(concat_ws(' ',
        p.snapshot #>> '{metadata,title}', p.snapshot #>> '{metadata,description}', p.snapshot #>> '{metadata,body}',
        subject_name.title, topic_name.title)),
        lower(left(p_query, 160))) > 0)
  ), topics as (
    select *, case when p_topic is null
      then row_number() over (partition by tier, subject, topic order by score, id) else 0 end as topic_round
    from candidates
  ), subjects as (
    select *, case when p_subject is null and p_topic is null
      then row_number() over (partition by tier, subject order by topic_round, score, id) else topic_round end as subject_round
    from topics
  ), ranked as (
    select publication, cutoff, array[tier, subject_round, score,
      ('x' || left(replace(id::text, '-', ''), 16))::bit(64)::bigint,
      ('x' || right(replace(id::text, '-', ''), 16))::bit(64)::bigint] as key
    from subjects
  ), page as (
    select * from ranked where p_after is null or key > p_after order by key limit 13
  )
  select p.snapshot, page.cutoff, page.key::text[] from page join public.catalogue_publications p on p.id = page.publication
  order by page.key
$$;
revoke execute on function public.wisnip_discover_flows(uuid,uuid,text,uuid,timestamptz,bigint[],uuid[],uuid[]) from public;
grant execute on function public.wisnip_discover_flows(uuid,uuid,text,uuid,timestamptz,bigint[],uuid[],uuid[]) to anon, authenticated;

