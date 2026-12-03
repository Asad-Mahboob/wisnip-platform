-- Public delivery reads immutable snapshots. Draft tables retain their existing admin policies.
create schema if not exists wisnip_internal;
revoke all on schema wisnip_internal from public, anon, authenticated;

create function wisnip_internal.published()
returns table (entry_id uuid, kind text, parent_id uuid, snapshot jsonb, published_at timestamptz)
language sql stable set search_path = '' as $$
  with current_rows as (
    select e.id, e.kind, e.parent_id, p.snapshot, p.created_at
    from public.catalogue_entries e join public.catalogue_publications p
      on p.entry_id = e.id and p.id = e.published_id
    where e.archived_at is null
      and coalesce(p.snapshot #>> '{metadata,visible}', 'true') = 'true'
      and coalesce((p.snapshot #>> '{metadata,releaseAt}')::timestamptz <= now(), true)
  ), active_edition as (
    select e.id
    from current_rows e
    where e.kind = 'edition' and e.snapshot #>> '{metadata,active}' = 'true'
      and coalesce((e.snapshot #>> '{metadata,startsAt}')::timestamptz <= now(), true)
      and coalesce((e.snapshot #>> '{metadata,endsAt}')::timestamptz > now(), true)
      and exists (select 1 from current_rows s where s.kind = 'settings'
        and s.snapshot #>> '{metadata,editionsEnabled}' = 'true')
      and exists (select 1 from current_rows j join current_rows i on i.parent_id = j.id
        where j.kind = 'journey' and i.kind = 'journey-item' and j.id::text = e.snapshot #>> '{metadata,journey}')
    order by (e.snapshot #>> '{metadata,startsAt}')::timestamptz desc nulls last,
      (e.snapshot ->> 'position')::integer, e.id
    limit 1
  )
  select r.id, r.kind, r.parent_id, r.snapshot, r.created_at from current_rows r
  where r.kind <> 'settings'
    and (r.kind <> 'edition' or r.id in (select id from active_edition))
    and (r.kind <> 'journey-item' or exists
      (select 1 from current_rows j where j.id = r.parent_id and j.kind = 'journey'))
$$;

create function public.public_catalogue(
  p_kinds text[], p_offset int, p_limit int, p_entry uuid, p_parent uuid,
  p_query text, p_subject uuid, p_topic uuid, p_presentation text, p_latest boolean
) returns setof jsonb language sql stable security definer set search_path = '' as $$
  select p.snapshot from wisnip_internal.published() p
  where kind = any(p_kinds)
    and (p_entry is null or entry_id = p_entry)
    and (p_parent is null or parent_id = p_parent)
    and (p_subject is null or p_subject::text = snapshot #>> '{metadata,subject}')
    and (p_topic is null or p_topic::text = snapshot #>> '{metadata,topic}')
    and (p_presentation is null or (case when p_presentation = 'series'
      then snapshot #>> '{metadata,presentation}' <> 'movie'
      else snapshot #>> '{metadata,presentation}' = p_presentation end))
    and (coalesce(p_query, '') = '' or strpos(lower(concat_ws(' ',
      snapshot #>> '{metadata,title}', snapshot #>> '{metadata,description}', snapshot #>> '{metadata,body}',
      (select string_agg(t.snapshot #>> '{metadata,title}', ' ') from wisnip_internal.published() t
        where t.entry_id::text in (p.snapshot #>> '{metadata,subject}', p.snapshot #>> '{metadata,topic}')))),
      lower(left(p_query,160))) > 0)
  order by case when p_latest then published_at end desc nulls last,
    (snapshot ->> 'position')::integer, entry_id
  limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset)
$$;

create function public.public_production(p_entry uuid, p_revision uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select r.snapshot
  from wisnip_internal.published() p
  cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,productions}') d
  join public.production_revisions r on r.id = p_revision and r.id::text = d ->> 'revisionId'
    and r.production_id::text = d ->> 'productionId'
  where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition')
  limit 1
$$;

create function public.public_production_resource(p_entry uuid, p_resource uuid, p_revision uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select r.document
  from wisnip_internal.published() p
  cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,resources}') d
  join public.resource_revisions r on r.id = p_revision and r.resource_id = p_resource
    and r.id::text = d ->> 'revisionId' and r.resource_id::text = d ->> 'resourceId'
  where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition')
  limit 1
$$;

create function public.public_media_available(p_bucket text, p_path text)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_bucket = 'wisnip-stage8-media' and exists (
    select 1 from wisnip_internal.published() p
    where ('storage:' || p_path) in (p.snapshot #>> '{metadata,artwork}', p.snapshot #>> '{metadata,banner}')
      or exists (
        select 1 from jsonb_array_elements(p.snapshot #> '{dependencies,resources}') d
        join public.resource_revisions r on r.id::text = d ->> 'revisionId'
          and r.resource_id::text = d ->> 'resourceId'
        where r.document #>> '{source,type}' = 'asset'
          and r.document #>> '{source,bucket}' = p_bucket and r.document #>> '{source,path}' = p_path
      )
  )
$$;

revoke all on function public.public_catalogue(text[],int,int,uuid,uuid,text,uuid,uuid,text,boolean),
  public.public_production(uuid,uuid), public.public_production_resource(uuid,uuid,uuid),
  public.public_media_available(text,text) from public;
grant execute on function public.public_catalogue(text[],int,int,uuid,uuid,text,uuid,uuid,text,boolean),
  public.public_production(uuid,uuid), public.public_production_resource(uuid,uuid,uuid),
  public.public_media_available(text,text) to anon, authenticated;

create policy wisnip_public_pinned_media on storage.objects for select to anon, authenticated
using (bucket_id = 'wisnip-stage8-media' and (select public.public_media_available(bucket_id, name)));

create table public.wisnip_profiles (
  user_id uuid primary key references auth.users on delete cascade,
  display_name text not null default '' check (char_length(display_name) <= 100),
  username text unique check (username ~ '^[a-z0-9_]{3,30}$'),
  bio text not null default '' check (char_length(bio) <= 500),
  avatar text check (char_length(avatar) <= 2048 and avatar ~ '^https://'),
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object' and pg_column_size(settings) <= 4096)
);
create table public.wisnip_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  parent_id uuid references public.wisnip_posts on delete cascade,
  content_id uuid references public.catalogue_entries,
  subject_id uuid references public.catalogue_entries,
  topic_id uuid references public.catalogue_entries,
  at_seconds integer check (at_seconds between 0 and 86400),
  body text not null check (char_length(btrim(body)) between 1 and 3000),
  image_url text check (char_length(image_url) <= 2048 and image_url ~ '^https://'),
  image_path text check (image_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$'),
  check (image_url is null or image_path is null),
  created_at timestamptz not null default now()
);
create index wisnip_posts_parent_order on public.wisnip_posts(parent_id, created_at desc, id desc);
create index wisnip_posts_content_order on public.wisnip_posts(content_id, created_at desc);
create index wisnip_posts_author_order on public.wisnip_posts(user_id, created_at desc);
create index wisnip_posts_subject_order on public.wisnip_posts(subject_id, created_at desc);
create index wisnip_posts_topic_order on public.wisnip_posts(topic_id, created_at desc);
create table public.wisnip_reactions (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  target uuid not null,
  action text not null check (action in ('like', 'save')),
  primary key(user_id, target, action)
);
create index wisnip_reactions_target_action on public.wisnip_reactions(target, action);
create table public.wisnip_history (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  entry_id uuid not null references public.catalogue_entries,
  revision_id uuid not null references public.production_revisions,
  seconds double precision not null check (seconds between 0 and 86400),
  completed boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key(user_id, entry_id, revision_id)
);
create index wisnip_history_recent on public.wisnip_history(user_id, updated_at desc);
create table public.wisnip_follows (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  author_id uuid not null references auth.users on delete cascade,
  check (user_id <> author_id),
  primary key(user_id, author_id)
);

create function public.wisnip_public_target(p_id uuid, p_kinds text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from wisnip_internal.published() where entry_id = p_id and kind = any(p_kinds))
$$;
revoke execute on function public.wisnip_public_target(uuid,text[]) from public;
grant execute on function public.wisnip_public_target(uuid,text[]) to anon, authenticated;

alter table public.wisnip_profiles enable row level security;
alter table public.wisnip_posts enable row level security;
alter table public.wisnip_reactions enable row level security;
alter table public.wisnip_history enable row level security;
alter table public.wisnip_follows enable row level security;

revoke all on public.wisnip_profiles, public.wisnip_posts, public.wisnip_reactions,
  public.wisnip_history, public.wisnip_follows from public, anon, authenticated;
grant select, insert, update on public.wisnip_profiles, public.wisnip_history to authenticated;
grant select on public.wisnip_posts to anon, authenticated;
grant insert (parent_id, content_id, subject_id, topic_id, at_seconds, body, image_url, image_path) on public.wisnip_posts to authenticated;
grant select, delete on public.wisnip_reactions, public.wisnip_follows to authenticated;
grant insert (target, action) on public.wisnip_reactions to authenticated;
grant insert (author_id) on public.wisnip_follows to authenticated;

create policy own_profile on public.wisnip_profiles for all to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)));
create policy read_posts on public.wisnip_posts for select to anon, authenticated
using (content_id is null or public.wisnip_public_target(content_id, array['flow', 'journey', 'journey-item']));
create policy create_post on public.wisnip_posts for insert to authenticated with check (
  user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and (content_id is null or public.wisnip_public_target(content_id, array['flow', 'journey', 'journey-item']))
  and (subject_id is null or public.wisnip_public_target(subject_id, array['subject']))
  and (topic_id is null or public.wisnip_public_target(topic_id, array['topic']))
  and (at_seconds is null or content_id is not null)
  and (image_path is null or split_part(image_path, '/', 1) = (select auth.uid())::text)
);
create policy read_own_reactions on public.wisnip_reactions for select to authenticated using (user_id = (select auth.uid()));
create policy delete_own_reactions on public.wisnip_reactions for delete to authenticated using (user_id = (select auth.uid()));
create policy add_own_reaction on public.wisnip_reactions for insert to authenticated with check (
  user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and (public.wisnip_public_target(target, array['flow','journey','journey-item'])
    or exists (select 1 from public.wisnip_posts where id = target))
);
create policy read_own_history on public.wisnip_history for select to authenticated using (user_id = (select auth.uid()));
create policy write_own_history on public.wisnip_history for all to authenticated
using (user_id = (select auth.uid())) with check (
  user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and public.public_production(entry_id, revision_id) is not null);
create policy own_follows on public.wisnip_follows for all to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()) and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false)));

create function public.wisnip_discussions(p_filter text, p_id uuid, p_parent uuid, p_content uuid,
  p_subject uuid, p_topic uuid, p_offset int)
returns table (id uuid, user_id uuid, parent_id uuid, content_id uuid, at_seconds int,
  body text, image_url text, created_at timestamptz, author text, avatar text, likes bigint)
language sql stable security definer set search_path = '' as $$
  select p.id, p.user_id, p.parent_id, p.content_id, p.at_seconds,
    p.body, coalesce(p.image_url, case when p.image_path is not null then '/cluster-image/' || p.id end), p.created_at, coalesce(nullif(pr.display_name, ''), pr.username, 'Wisnip member'),
    pr.avatar, (select count(*) from public.wisnip_reactions r where r.target = p.id and r.action = 'like') as likes
  from public.wisnip_posts p left join public.wisnip_profiles pr on pr.user_id = p.user_id
  where (p.content_id is null or public.wisnip_public_target(p.content_id, array['flow','journey','journey-item']))
    and (case when p_id is not null then p.id = p_id else p.parent_id is not distinct from p_parent end)
    and (p_content is null or p.content_id = p_content)
    and (p_subject is null or p.subject_id = p_subject)
    and (p_topic is null or p.topic_id = p_topic)
    and (coalesce(p_filter, '') <> 'following' or exists
      (select 1 from public.wisnip_follows f where f.user_id = (select auth.uid()) and f.author_id = p.user_id))
  order by case when p_filter = 'trending' then
    (select count(*) from public.wisnip_reactions r where r.target = p.id and r.action = 'like') end desc nulls last,
    p.created_at desc, p.id desc
  limit 24 offset greatest(0, p_offset)
$$;
revoke execute on function public.wisnip_discussions(text,uuid,uuid,uuid,uuid,uuid,int) from public;
grant execute on function public.wisnip_discussions(text,uuid,uuid,uuid,uuid,uuid,int) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wisnip-cluster-images', 'wisnip-cluster-images', false, 5242880, array['image/png','image/jpeg','image/webp'])
on conflict (id) do nothing;

create policy wisnip_cluster_image_read on storage.objects for select to anon, authenticated
using (bucket_id = 'wisnip-cluster-images' and (
  split_part(name, '/', 1) = (select auth.uid())::text
  or exists (select 1 from public.wisnip_posts p where p.image_path = name)
));
create policy wisnip_cluster_image_write on storage.objects for insert to authenticated
with check (bucket_id = 'wisnip-cluster-images'
  and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and split_part(name, '/', 1) = (select auth.uid())::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$');
create policy wisnip_cluster_image_cleanup on storage.objects for delete to authenticated
using (bucket_id = 'wisnip-cluster-images'
  and split_part(name, '/', 1) = (select auth.uid())::text
  and not exists (select 1 from public.wisnip_posts p where p.image_path = name));
create index wisnip_posts_image_path on public.wisnip_posts(image_path) where image_path is not null;
