-- In-app notifications.
--
-- Two delivery models:
--   * Personal notifications (replies and likes on a member's Snips and responses) are stored one
--     row per recipient. Unread events of the same kind on the same post collapse into one grouped
--     row; once read, the next event starts a new row.
--   * Broadcasts (new Journeys, major releases, official announcements) are stored once and shared.
--     Read state is per member: individual reads plus a "read everything before" watermark, so a
--     broadcast never fans out into one row per registered user.
--
-- Rows are created only by SECURITY DEFINER triggers and administrator RPCs. Members can read and
-- mark their own notifications; RLS denies every other row, and no client role may insert or
-- delete notification rows directly. Realtime signals use Supabase broadcast-from-database on
-- private per-member topics when the `realtime` schema is present (it is a no-op elsewhere).
--
-- Review before applying. Adds tables, functions and triggers only; no existing row is changed.

-- ---------------------------------------------------------------------------
-- Personal notifications
-- ---------------------------------------------------------------------------
create table public.wisnip_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references auth.users on delete cascade,
  kind text not null check (kind in ('reply', 'like')),
  -- Grouping identity, e.g. 'reply:<post id>'. Unique among unread rows of a recipient.
  group_key text not null check (char_length(group_key) <= 120),
  -- The recipient's post the event concerns. Deleting it removes the notification.
  subject_id uuid not null references public.wisnip_posts on delete cascade,
  -- The most recent reply in the group (replies only). Maintained by triggers when replies go away.
  source_id uuid,
  -- Most recent distinct actors first (bounded); actor_count counts distinct actors in the group.
  actors uuid[] not null default '{}' check (cardinality(actors) <= 10),
  actor_count integer not null default 1 check (actor_count >= 0),
  event_count integer not null default 1 check (event_count >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  read_at timestamptz
);
-- Chronological retrieval and keyset pagination.
create index wisnip_notifications_feed on public.wisnip_notifications(recipient_id, updated_at desc, id desc);
-- Unread counts touch only unread rows.
create index wisnip_notifications_unread on public.wisnip_notifications(recipient_id) where read_at is null;
-- Grouping target for upserts: one unread row per recipient and group.
create unique index wisnip_notifications_open_group on public.wisnip_notifications(recipient_id, group_key) where read_at is null;
create index wisnip_notifications_source on public.wisnip_notifications(source_id) where source_id is not null;
create index wisnip_notifications_subject on public.wisnip_notifications(subject_id);

-- Idempotency ledger: one row per distinct event (a reply, or one member liking one post).
-- Re-delivering an event, or like → unlike → like, never notifies twice. Also backs throttling.
create table public.wisnip_notification_events (
  recipient_id uuid not null references auth.users on delete cascade,
  event_key text not null check (char_length(event_key) <= 160),
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (recipient_id, event_key)
);
create index wisnip_notification_events_actor on public.wisnip_notification_events(recipient_id, actor_id, created_at desc);
create index wisnip_notification_events_age on public.wisnip_notification_events(created_at);

-- ---------------------------------------------------------------------------
-- Broadcasts
-- ---------------------------------------------------------------------------
create table public.wisnip_broadcasts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('journey', 'release', 'announcement')),
  -- Idempotency: 'journey:<entry id>' for automatic Journey releases, a random key otherwise.
  group_key text not null unique check (char_length(group_key) <= 120),
  -- Automatic Journey releases resolve title and destination from the live publication.
  entry_id uuid references public.catalogue_entries on delete cascade,
  title text not null default '' check (char_length(title) <= 120),
  body text not null default '' check (char_length(body) <= 500),
  -- Internal destinations only: a site-relative path.
  href text check (href is null or (char_length(href) <= 300 and href ~ '^/[^/\\]' or href = '/')),
  visible_from timestamptz not null default now(),
  expires_at timestamptz,
  withdrawn_at timestamptz,
  created_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  check (kind = 'journey' or char_length(btrim(title)) > 0),
  check (expires_at is null or expires_at > visible_from)
);
create index wisnip_broadcasts_feed on public.wisnip_broadcasts(visible_from desc, id desc) where withdrawn_at is null;

create table public.wisnip_broadcast_reads (
  user_id uuid not null references auth.users on delete cascade,
  broadcast_id uuid not null references public.wisnip_broadcasts on delete cascade,
  read_at timestamptz not null default now(),
  primary key (user_id, broadcast_id)
);
create index wisnip_broadcast_reads_broadcast on public.wisnip_broadcast_reads(broadcast_id);

-- Per-member state: broadcasts visible at or before the watermark count as read.
create table public.wisnip_notification_state (
  user_id uuid primary key references auth.users on delete cascade,
  broadcasts_read_before timestamptz not null default '-infinity'
);

-- ---------------------------------------------------------------------------
-- Access control. Reads go through the feed RPC; direct reads are recipient-only.
-- ---------------------------------------------------------------------------
alter table public.wisnip_notifications enable row level security;
alter table public.wisnip_notification_events enable row level security;
alter table public.wisnip_broadcasts enable row level security;
alter table public.wisnip_broadcast_reads enable row level security;
alter table public.wisnip_notification_state enable row level security;
revoke all on public.wisnip_notifications, public.wisnip_notification_events, public.wisnip_broadcasts,
  public.wisnip_broadcast_reads, public.wisnip_notification_state from public, anon, authenticated;
grant select on public.wisnip_notifications, public.wisnip_broadcasts, public.wisnip_broadcast_reads,
  public.wisnip_notification_state to authenticated;

create policy read_own_notifications on public.wisnip_notifications for select to authenticated
  using (recipient_id = (select auth.uid()));
create policy read_live_broadcasts on public.wisnip_broadcasts for select to authenticated
  using (withdrawn_at is null and visible_from <= now() and (expires_at is null or expires_at > now()));
create policy read_own_broadcast_reads on public.wisnip_broadcast_reads for select to authenticated
  using (user_id = (select auth.uid()));
create policy read_own_notification_state on public.wisnip_notification_state for select to authenticated
  using (user_id = (select auth.uid()));
-- The idempotency ledger has no client policy: it is internal.

-- ---------------------------------------------------------------------------
-- Preferences: four category switches in wisnip_profiles.settings (absent = on).
-- ---------------------------------------------------------------------------
create or replace function public.wisnip_update_preferences(p_patch jsonb)
returns void language sql security invoker set search_path = '' as $$
  insert into public.wisnip_profiles (user_id, settings)
  select (select auth.uid()), coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from jsonb_each(p_patch)
  where (key = 'appearance' and value in ('"system"', '"light"', '"dark"'))
    or (key in ('audio', 'subtitleVisibility', 'notifyReplies', 'notifyReactions', 'notifyReleases', 'notifyAnnouncements')
      and jsonb_typeof(value) = 'boolean')
  on conflict (user_id) do update
    set settings = wisnip_profiles.settings || excluded.settings
$$;

-- Categories a member has switched off, as notification/broadcast kinds.
create function wisnip_internal.muted_kinds(p_user uuid)
returns text[] language sql stable security definer set search_path = '' as $$
  select array_remove(array[
    case when s ->> 'notifyReplies' = 'false' then 'reply' end,
    case when s ->> 'notifyReactions' = 'false' then 'like' end,
    case when s ->> 'notifyReleases' = 'false' then 'journey' end,
    case when s ->> 'notifyReleases' = 'false' then 'release' end,
    case when s ->> 'notifyAnnouncements' = 'false' then 'announcement' end
  ], null)
  from (select coalesce((select settings from public.wisnip_profiles where user_id = p_user), '{}'::jsonb) s) p
$$;

-- ---------------------------------------------------------------------------
-- Realtime signal. Payloads carry no content: clients refetch through RLS-checked RPCs.
-- ---------------------------------------------------------------------------
create function wisnip_internal.signal(p_topic text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return; end if;
  begin
    perform realtime.send('{}'::jsonb, 'changed', p_topic, true);
  exception when others then
    -- Delivery is best-effort; clients also refresh on focus and reconnection.
    null;
  end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Generation
-- ---------------------------------------------------------------------------
create function wisnip_internal.notify(p_recipient uuid, p_actor uuid, p_kind text, p_subject uuid,
  p_source uuid, p_event_key text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  recent integer;
begin
  -- Never notify members about their own actions, anonymous sessions or missing accounts.
  if p_recipient is null or p_actor is null or p_recipient = p_actor then return; end if;
  if p_kind = any(wisnip_internal.muted_kinds(p_recipient)) then return; end if;
  -- Throttle: at most 30 notifying events from one member to another per hour.
  select count(*) into recent from (
    select 1 from public.wisnip_notification_events
    where recipient_id = p_recipient and actor_id = p_actor and created_at > now() - interval '1 hour'
    limit 30) r;
  if recent >= 30 then return; end if;
  insert into public.wisnip_notification_events(recipient_id, event_key, actor_id)
    values (p_recipient, p_event_key, p_actor) on conflict do nothing;
  if not found then return; end if;
  insert into public.wisnip_notifications as n (recipient_id, kind, group_key, subject_id, source_id, actors)
    values (p_recipient, p_kind, p_kind || ':' || p_subject, p_subject, p_source, array[p_actor])
  on conflict (recipient_id, group_key) where read_at is null do update set
    updated_at = now(),
    source_id = coalesce(excluded.source_id, n.source_id),
    actor_count = n.actor_count + case when p_actor = any(n.actors) then 0 else 1 end,
    actors = (array[p_actor] || array_remove(n.actors, p_actor))[1:10],
    event_count = n.event_count + 1;
  -- Bounded per-recipient retention, served by the recipient indexes.
  delete from public.wisnip_notifications
    where recipient_id = p_recipient and updated_at < now() - interval '120 days';
  delete from public.wisnip_notification_events
    where recipient_id = p_recipient and created_at < now() - interval '120 days';
end;
$$;

create function wisnip_internal.notify_reply()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  parent record;
begin
  if new.parent_id is null or new.hidden_at is not null then return null; end if;
  select user_id, hidden_at into parent from public.wisnip_posts where id = new.parent_id;
  if not found or parent.hidden_at is not null then return null; end if;
  perform wisnip_internal.notify(parent.user_id, new.user_id, 'reply', new.parent_id, new.id, 'reply:' || new.id);
  return null;
end;
$$;

create function wisnip_internal.notify_like()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  author uuid;
begin
  if new.action <> 'like' then return null; end if;
  select user_id into author from public.wisnip_posts where id = new.target and hidden_at is null;
  if author is null then return null; end if;  -- Likes on Flows and Journeys have no member recipient.
  perform wisnip_internal.notify(author, new.user_id, 'like', new.target, null, 'like:' || new.target || ':' || new.user_id);
  return null;
end;
$$;

-- An unread like notification that only this member caused disappears when the like is withdrawn.
create function wisnip_internal.withdraw_like()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.action <> 'like' then return null; end if;
  delete from public.wisnip_notifications
    where group_key = 'like:' || old.target and read_at is null and actors = array[old.user_id] and actor_count <= 1
      and subject_id = old.target;
  return null;
end;
$$;

-- A reply that is deleted or hidden no longer announces itself: its group points at the newest
-- remaining visible reply, or disappears when none is left.
create function wisnip_internal.withdraw_reply()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  removed uuid := old.id;
  item record;
  replacement uuid;
begin
  if tg_op = 'UPDATE' and not (old.hidden_at is null and new.hidden_at is not null) then return null; end if;
  for item in select id, recipient_id, subject_id from public.wisnip_notifications where source_id = removed loop
    select p.id into replacement from public.wisnip_posts p
      where p.parent_id = item.subject_id and p.id <> removed and p.hidden_at is null and p.user_id <> item.recipient_id
      order by p.created_at desc, p.id desc limit 1;
    if replacement is null then
      delete from public.wisnip_notifications where id = item.id;
    else
      update public.wisnip_notifications set source_id = replacement, event_count = greatest(1, event_count - 1)
        where id = item.id;
    end if;
  end loop;
  return null;
end;
$$;

create trigger wisnip_notify_reply after insert on public.wisnip_posts
  for each row execute function wisnip_internal.notify_reply();
create trigger wisnip_withdraw_reply after delete or update of hidden_at on public.wisnip_posts
  for each row execute function wisnip_internal.withdraw_reply();
create trigger wisnip_notify_like after insert on public.wisnip_reactions
  for each row execute function wisnip_internal.notify_like();
create trigger wisnip_withdraw_like after delete on public.wisnip_reactions
  for each row execute function wisnip_internal.withdraw_like();

create function wisnip_internal.signal_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform wisnip_internal.signal('notifications:' || new.recipient_id);
  return null;
end;
$$;
create trigger wisnip_signal_notification after insert or update of updated_at on public.wisnip_notifications
  for each row execute function wisnip_internal.signal_notification();

-- A catalogue entry is live when its current publication is visible and released.
create function wisnip_internal.entry_live(p_entry uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.catalogue_entries e
    join public.catalogue_publications p on p.id = e.published_id and p.entry_id = e.id
    where e.id = p_entry and e.archived_at is null
      and coalesce(p.snapshot #>> '{metadata,visible}', 'true') = 'true'
      and coalesce((p.snapshot #>> '{metadata,releaseAt}')::timestamptz <= now(), true))
$$;

-- The first visible publication of a Journey announces it once. Scheduled releases become visible
-- at their release time; republishing never announces again.
create function wisnip_internal.announce_journey()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  snapshot jsonb;
begin
  if new.kind <> 'journey' or new.published_id is null or new.archived_at is not null
    or new.published_id is not distinct from old.published_id then return null; end if;
  select p.snapshot into snapshot from public.catalogue_publications p where p.id = new.published_id;
  if coalesce(snapshot #>> '{metadata,visible}', 'true') <> 'true' then return null; end if;
  insert into public.wisnip_broadcasts(kind, group_key, entry_id, visible_from, created_by)
    values ('journey', 'journey:' || new.id, new.id,
      greatest(now(), coalesce((snapshot #>> '{metadata,releaseAt}')::timestamptz, now())), (select auth.uid()))
    on conflict (group_key) do nothing;
  return null;
end;
$$;
create trigger wisnip_announce_journey after update of published_id on public.catalogue_entries
  for each row execute function wisnip_internal.announce_journey();

create function wisnip_internal.signal_broadcast()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.visible_from <= now() and new.withdrawn_at is null then
    perform wisnip_internal.signal('notifications:all');
  end if;
  return null;
end;
$$;
create trigger wisnip_signal_broadcast after insert on public.wisnip_broadcasts
  for each row execute function wisnip_internal.signal_broadcast();

-- ---------------------------------------------------------------------------
-- Member API
-- ---------------------------------------------------------------------------
-- Broadcasts a member can see: live, within the last 60 days, not older than two weeks before the
-- member joined, and in a category they have not switched off.
create function wisnip_internal.member_broadcasts(p_user uuid)
returns table (id uuid, kind text, entry_id uuid, title text, body text, href text, visible_from timestamptz, read boolean)
language sql stable security definer set search_path = '' as $$
  select b.id, b.kind, b.entry_id, b.title, b.body, b.href, b.visible_from,
    b.visible_from <= coalesce(st.broadcasts_read_before, '-infinity') or r.user_id is not null
  from public.wisnip_broadcasts b
  cross join (select created_at from auth.users where id = p_user) u
  left join public.wisnip_notification_state st on st.user_id = p_user
  left join public.wisnip_broadcast_reads r on r.broadcast_id = b.id and r.user_id = p_user
  where b.withdrawn_at is null and b.visible_from <= now() and b.visible_from > now() - interval '60 days'
    and b.visible_from > coalesce(u.created_at, now()) - interval '14 days'
    and (b.expires_at is null or b.expires_at > now())
    and b.kind <> all(wisnip_internal.muted_kinds(p_user))
    and (b.entry_id is null or wisnip_internal.entry_live(b.entry_id))
$$;

create function wisnip_internal.member()
returns uuid language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) where not coalesce(((select auth.jwt()) ->> 'is_anonymous')::boolean, false)
$$;

-- Unified feed, newest first, keyset-paginated by (at, id).
create function public.wisnip_notification_feed(p_before timestamptz default null, p_before_id uuid default null,
  p_limit integer default 20)
returns table (id uuid, source text, kind text, at timestamptz, read boolean, actor text, actor_count integer,
  subject text, title text, excerpt text, href text)
language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := wisnip_internal.member();
  lim integer := greatest(1, least(coalesce(p_limit, 20), 50));
  muted text[];
begin
  if me is null then return; end if;
  muted := wisnip_internal.muted_kinds(me);
  return query
  with personal as (
    select n.* from public.wisnip_notifications n
    where n.recipient_id = me and n.kind <> all(muted)
      and (p_before is null or (n.updated_at, n.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)))
    order by n.updated_at desc, n.id desc limit lim
  ), shared as (
    select b.* from wisnip_internal.member_broadcasts(me) b
    where p_before is null or (b.visible_from, b.id) < (p_before, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
    order by b.visible_from desc, b.id desc limit lim
  )
  select * from (
    select n.id, 'personal'::text, n.kind, n.updated_at, n.read_at is not null,
      coalesce(nullif(pr.display_name, ''), pr.username, 'A Wisnip member'), n.actor_count,
      case when subject.parent_id is null then 'snip' else 'response' end,
      null::text,
      left(regexp_replace(coalesce(case when n.kind = 'reply' then source.body end, subject.body), '\s+', ' ', 'g'), 160),
      '/clusters/' || n.subject_id
    from personal n
    join public.wisnip_posts subject on subject.id = n.subject_id
    left join public.wisnip_posts source on source.id = n.source_id and source.hidden_at is null
    left join public.wisnip_profiles pr on pr.user_id = n.actors[1]
    union all
    select b.id, 'broadcast'::text, b.kind, b.visible_from, b.read, null::text, 0, null::text,
      coalesce(nullif(b.title, ''), pub.snapshot #>> '{metadata,title}', 'A new Journey'),
      left(coalesce(nullif(b.body, ''), pub.snapshot #>> '{metadata,description}', ''), 160),
      coalesce(b.href, case when e.id is not null then '/journeys/' || e.slug end)
    from shared b
    left join public.catalogue_entries e on e.id = b.entry_id
    left join public.catalogue_publications pub on pub.id = e.published_id
  ) feed(id, source, kind, at, read, actor, actor_count, subject, title, excerpt, href)
  order by feed.at desc, feed.id desc
  limit lim;
end;
$$;

-- Unread total, capped at 100 (the interface shows "99+").
create function public.wisnip_notification_unread()
returns integer language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := wisnip_internal.member();
  muted text[];
  personal integer;
  shared integer;
begin
  if me is null then return 0; end if;
  muted := wisnip_internal.muted_kinds(me);
  select count(*) into personal from (select 1 from public.wisnip_notifications
    where recipient_id = me and read_at is null and kind <> all(muted) limit 100) u;
  select count(*) into shared from wisnip_internal.member_broadcasts(me) b where not b.read;
  return least(100, personal + shared);
end;
$$;

-- Marks the given notifications read. Ids that are not the caller's are ignored.
create function public.wisnip_mark_notifications_read(p_ids uuid[])
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := wisnip_internal.member();
  ids uuid[] := p_ids[1:100];
  personal integer;
  shared integer;
begin
  if me is null then raise insufficient_privilege using message = 'Sign in to manage notifications'; end if;
  update public.wisnip_notifications set read_at = now()
    where recipient_id = me and id = any(ids) and read_at is null;
  get diagnostics personal = row_count;
  insert into public.wisnip_broadcast_reads(user_id, broadcast_id)
    select me, b.id from wisnip_internal.member_broadcasts(me) b where b.id = any(ids) and not b.read
    on conflict do nothing;
  get diagnostics shared = row_count;
  return personal + shared;
end;
$$;

create function public.wisnip_mark_all_notifications_read()
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare
  me uuid := wisnip_internal.member();
  personal integer;
begin
  if me is null then raise insufficient_privilege using message = 'Sign in to manage notifications'; end if;
  update public.wisnip_notifications set read_at = now() where recipient_id = me and read_at is null;
  get diagnostics personal = row_count;
  insert into public.wisnip_notification_state(user_id, broadcasts_read_before) values (me, now())
    on conflict (user_id) do update set broadcasts_read_before = excluded.broadcasts_read_before;
  -- Individual reads at or before the watermark are now redundant.
  delete from public.wisnip_broadcast_reads r using public.wisnip_broadcasts b
    where r.user_id = me and b.id = r.broadcast_id and b.visible_from <= now();
  return personal;
end;
$$;

revoke execute on function public.wisnip_notification_feed(timestamptz, uuid, integer), public.wisnip_notification_unread(),
  public.wisnip_mark_notifications_read(uuid[]), public.wisnip_mark_all_notifications_read() from public, anon;
grant execute on function public.wisnip_notification_feed(timestamptz, uuid, integer), public.wisnip_notification_unread(),
  public.wisnip_mark_notifications_read(uuid[]), public.wisnip_mark_all_notifications_read() to authenticated;
revoke execute on function wisnip_internal.muted_kinds(uuid), wisnip_internal.signal(text),
  wisnip_internal.notify(uuid, uuid, text, uuid, uuid, text), wisnip_internal.notify_reply(), wisnip_internal.notify_like(),
  wisnip_internal.withdraw_like(), wisnip_internal.withdraw_reply(), wisnip_internal.signal_notification(),
  wisnip_internal.entry_live(uuid), wisnip_internal.announce_journey(), wisnip_internal.signal_broadcast(),
  wisnip_internal.member_broadcasts(uuid), wisnip_internal.member() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Administration: announcements and major releases
-- ---------------------------------------------------------------------------
create function public.admin_publish_broadcast(p_kind text, p_title text, p_body text, p_href text default null,
  p_visible_from timestamptz default null, p_expires_at timestamptz default null)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare
  created uuid;
  starts timestamptz := greatest(now(), coalesce(p_visible_from, now()));
begin
  if not public.wisnip_has_capability('content.publish') then
    raise insufficient_privilege using message = 'Publishing announcements requires content publishing permission';
  end if;
  if p_kind not in ('release', 'announcement') then raise exception 'Choose a release or an announcement.'; end if;
  insert into public.wisnip_broadcasts(kind, group_key, title, body, href, visible_from, expires_at)
    values (p_kind, p_kind || ':' || gen_random_uuid(), btrim(coalesce(p_title, '')), btrim(coalesce(p_body, '')),
      nullif(btrim(coalesce(p_href, '')), ''), starts, coalesce(p_expires_at, starts + interval '60 days'))
    returning id into created;
  perform wisnip_internal.audit('notification.broadcast', 'broadcast', created::text,
    'Published ' || p_kind || ' "' || left(btrim(p_title), 120) || '"',
    jsonb_build_object('kind', p_kind, 'href', p_href, 'visibleFrom', starts));
  return created;
end;
$$;

create function public.admin_withdraw_broadcast(p_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.wisnip_has_capability('content.publish') then
    raise insufficient_privilege using message = 'Withdrawing announcements requires content publishing permission';
  end if;
  update public.wisnip_broadcasts set withdrawn_at = now() where id = p_id and withdrawn_at is null;
  if found then
    perform wisnip_internal.audit('notification.withdraw', 'broadcast', p_id::text, 'Withdrew a broadcast notification', '{}'::jsonb);
  end if;
end;
$$;

create function public.admin_broadcasts(p_limit integer default 50)
returns table (id uuid, kind text, title text, body text, href text, visible_from timestamptz, expires_at timestamptz,
  withdrawn_at timestamptz, created_at timestamptz, reads bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.wisnip_has_capability('content.publish') then
    raise insufficient_privilege using message = 'Viewing announcements requires content publishing permission';
  end if;
  return query
  select b.id, b.kind, coalesce(nullif(b.title, ''), pub.snapshot #>> '{metadata,title}', 'Journey'), b.body,
    coalesce(b.href, case when e.id is not null then '/journeys/' || e.slug end),
    b.visible_from, b.expires_at, b.withdrawn_at, b.created_at,
    (select count(*) from public.wisnip_broadcast_reads r where r.broadcast_id = b.id)
  from public.wisnip_broadcasts b
  left join public.catalogue_entries e on e.id = b.entry_id
  left join public.catalogue_publications pub on pub.id = e.published_id
  order by b.visible_from desc, b.id desc
  limit greatest(1, least(coalesce(p_limit, 50), 200));
end;
$$;

-- Global retention sweep for operators (per-recipient pruning already happens on every event).
create function public.admin_prune_notifications()
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  personal integer;
  events integer;
  shared integer;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise insufficient_privilege using message = 'Notification retention is restricted to super administrators';
  end if;
  delete from public.wisnip_notifications
    where (read_at is not null and read_at < now() - interval '60 days') or updated_at < now() - interval '120 days';
  get diagnostics personal = row_count;
  delete from public.wisnip_notification_events where created_at < now() - interval '120 days';
  get diagnostics events = row_count;
  delete from public.wisnip_broadcasts where visible_from < now() - interval '180 days';
  get diagnostics shared = row_count;
  perform wisnip_internal.audit('notification.prune', 'notifications', null, 'Pruned expired notifications',
    jsonb_build_object('personal', personal, 'events', events, 'broadcasts', shared));
  return jsonb_build_object('personal', personal, 'events', events, 'broadcasts', shared);
end;
$$;

revoke execute on function public.admin_publish_broadcast(text, text, text, text, timestamptz, timestamptz),
  public.admin_withdraw_broadcast(uuid), public.admin_broadcasts(integer), public.admin_prune_notifications() from public, anon;
grant execute on function public.admin_publish_broadcast(text, text, text, text, timestamptz, timestamptz),
  public.admin_withdraw_broadcast(uuid), public.admin_broadcasts(integer), public.admin_prune_notifications() to authenticated;

-- ---------------------------------------------------------------------------
-- Realtime authorization: members may receive only their own topic and the shared topic.
-- Applied only where Supabase Realtime is installed.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('realtime.messages') is not null and to_regprocedure('realtime.topic()') is not null then
    execute $policy$
      create policy wisnip_notification_topics on realtime.messages for select to authenticated
      using (
        realtime.messages.extension = 'broadcast'
        and (select realtime.topic()) in ('notifications:' || (select auth.uid())::text, 'notifications:all')
      )
    $policy$;
  end if;
end;
$$;
