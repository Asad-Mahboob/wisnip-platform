-- Public profile photos are writable only in the signed-in owner's directory.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('wisnip-profile-avatars', 'wisnip-profile-avatars', true, 5242880, array['image/png','image/jpeg','image/webp']);

alter table public.wisnip_profiles drop constraint wisnip_profiles_avatar_check;
alter table public.wisnip_profiles add constraint wisnip_profiles_avatar_check check (
  char_length(avatar) <= 2048 and (avatar ~ '^https://' or (
    left(avatar, 45) = 'storage:' || user_id::text || '/'
    and avatar ~ '^storage:[0-9a-f-]{36}/[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$'
  ))
);

create policy wisnip_avatar_upload on storage.objects for insert to authenticated
with check (bucket_id = 'wisnip-profile-avatars'
  and not (select coalesce((auth.jwt()->>'is_anonymous')::boolean, false))
  and split_part(name, '/', 1) = (select auth.uid())::text
  and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](png|jpg|jpeg|webp)$');

create policy wisnip_avatar_owner_read on storage.objects for select to authenticated
using (bucket_id = 'wisnip-profile-avatars' and split_part(name, '/', 1) = (select auth.uid())::text);

create policy wisnip_avatar_cleanup on storage.objects for delete to authenticated
using (bucket_id = 'wisnip-profile-avatars'
  and split_part(name, '/', 1) = (select auth.uid())::text
  and not exists (select 1 from public.wisnip_profiles p where p.user_id = (select auth.uid())
    and p.avatar = 'storage:' || name));

-- Merge independent preferences atomically and preserve unexposed settings.
create function public.wisnip_update_preferences(p_patch jsonb)
returns void language sql security invoker set search_path = '' as $$
  insert into public.wisnip_profiles (user_id, settings)
  select (select auth.uid()), coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
  from jsonb_each(p_patch)
  where (key = 'appearance' and value in ('"system"', '"light"', '"dark"'))
    or (key in ('audio', 'subtitleVisibility') and jsonb_typeof(value) = 'boolean')
  on conflict (user_id) do update
    set settings = wisnip_profiles.settings || excluded.settings
$$;
revoke execute on function public.wisnip_update_preferences(jsonb) from public, anon;
grant execute on function public.wisnip_update_preferences(jsonb) to authenticated;

-- Batch reads stay within the existing public publication boundary.
create function public.wisnip_catalogue_entries(p_ids uuid[], p_kinds text[])
returns setof jsonb language sql stable security definer set search_path = '' as $$
  select p.snapshot from wisnip_internal.published() p
  where p.entry_id = any(p_ids[1:128]) and p.kind = any(p_kinds)
$$;
revoke execute on function public.wisnip_catalogue_entries(uuid[], text[]) from public;
grant execute on function public.wisnip_catalogue_entries(uuid[], text[]) to anon, authenticated;

create function public.wisnip_discussions_by_id(p_ids uuid[])
returns table (id uuid, user_id uuid, parent_id uuid, content_id uuid, at_seconds int,
  body text, image_url text, created_at timestamptz, author text, avatar text, likes bigint)
language sql stable security invoker set search_path = '' as $$
  select d.* from (select distinct unnest(p_ids[1:128]) as id) ids
  cross join lateral public.wisnip_discussions(null, ids.id, null, null, null, null, 0) d
  where ids.id is not null
$$;
revoke execute on function public.wisnip_discussions_by_id(uuid[]) from public, anon;
grant execute on function public.wisnip_discussions_by_id(uuid[]) to authenticated;

-- Library links use authored relations and the production's pinned Library references.
create function public.wisnip_library_relations(p_id uuid)
returns table (id uuid, kind text, title text)
language sql stable security definer set search_path = '' as $$
  with published as materialized (select * from wisnip_internal.published()),
  source as (select snapshot from published where entry_id = p_id and kind = 'library'),
  related as (
    select linked.entry_id, linked.kind, linked.snapshot #>> '{metadata,title}' as title, authored.position
    from source
    cross join lateral jsonb_array_elements_text(source.snapshot #> '{metadata,related}')
      with ordinality authored(id, position)
    join published linked on linked.entry_id::text = authored.id and linked.kind = 'library'
    where linked.entry_id <> p_id
  ), appearances as (
    select distinct linked.entry_id, linked.kind, linked.snapshot #>> '{metadata,title}' as title, 100::bigint as position
    from source cross join published production
    join published linked on linked.entry_id = case when production.kind = 'journey-item' then production.parent_id else production.entry_id end
    where production.kind in ('flow', 'journey', 'journey-item')
      and production.snapshot #> '{dependencies,catalogue}' @> jsonb_build_array(jsonb_build_object('entryId', p_id))
  )
  select entry_id, candidates.kind, candidates.title
  from (select * from related union all select * from appearances) candidates
  group by entry_id, candidates.kind, candidates.title
  order by min(position), candidates.title, entry_id
  limit 48
$$;
revoke execute on function public.wisnip_library_relations(uuid) from public;
grant execute on function public.wisnip_library_relations(uuid) to anon, authenticated;

