-- Cluster moderation. Moderation hides posts reversibly; it never deletes member content.
-- Hidden posts disappear from public reads (RLS and the discussions RPC) and stay visible to their
-- author and to super administrators. Every decision is audited.

alter table public.wisnip_posts
  add column hidden_at timestamptz,
  add column hidden_by uuid references auth.users on delete set null,
  add column hidden_reason text check (char_length(hidden_reason) <= 500);

create index wisnip_posts_moderation_order on public.wisnip_posts(created_at desc, id desc);
create index wisnip_posts_hidden on public.wisnip_posts(hidden_at) where hidden_at is not null;

drop policy read_posts on public.wisnip_posts;
create policy read_posts on public.wisnip_posts for select to anon, authenticated
using (
  (hidden_at is null and (content_id is null or public.wisnip_public_target(content_id, array['flow', 'journey', 'journey-item'])))
  or user_id = (select auth.uid())
  or (select public.wisnip_current_admin_role()) is not distinct from 'super_admin'
);

-- Same definition as before, excluding hidden posts.
create or replace function public.wisnip_discussions(p_filter text, p_id uuid, p_parent uuid, p_content uuid,
  p_subject uuid, p_topic uuid, p_offset int)
returns table (id uuid, user_id uuid, parent_id uuid, content_id uuid, at_seconds int,
  body text, image_url text, created_at timestamptz, author text, avatar text, likes bigint)
language sql stable security definer set search_path = '' as $$
  select p.id, p.user_id, p.parent_id, p.content_id, p.at_seconds,
    p.body, coalesce(p.image_url, case when p.image_path is not null then '/cluster-image/' || p.id end), p.created_at, coalesce(nullif(pr.display_name, ''), pr.username, 'Wisnip member'),
    pr.avatar, (select count(*) from public.wisnip_reactions r where r.target = p.id and r.action = 'like') as likes
  from public.wisnip_posts p left join public.wisnip_profiles pr on pr.user_id = p.user_id
  where p.hidden_at is null
    and (p.content_id is null or public.wisnip_public_target(p.content_id, array['flow','journey','journey-item']))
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

-- Moderation queue for super administrators: newest first, optional text search and state filter.
create function public.admin_moderation_queue(p_query text default '', p_state text default 'all', p_before timestamptz default null, p_limit integer default 50)
returns table (id uuid, user_id uuid, author text, parent_id uuid, content_id uuid, content_title text, body text, has_image boolean,
  created_at timestamptz, hidden_at timestamptz, hidden_reason text, replies bigint, likes bigint)
language plpgsql stable security definer set search_path = '' as $$
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise insufficient_privilege using message = 'Moderation is restricted to super administrators';
  end if;
  return query
  select p.id, p.user_id, coalesce(nullif(pr.display_name, ''), pr.username, 'Wisnip member'), p.parent_id, p.content_id,
    ce.draft->>'title', p.body, (p.image_path is not null or p.image_url is not null), p.created_at, p.hidden_at, p.hidden_reason,
    (select count(*) from public.wisnip_posts c where c.parent_id = p.id),
    (select count(*) from public.wisnip_reactions r where r.target = p.id and r.action = 'like')
  from public.wisnip_posts p
  left join public.wisnip_profiles pr on pr.user_id = p.user_id
  left join public.catalogue_entries ce on ce.id = p.content_id
  where (coalesce(p_query, '') = '' or p.body ilike '%' || replace(replace(p_query, '%', '\%'), '_', '\_') || '%')
    and (p_state = 'all' or (p_state = 'hidden' and p.hidden_at is not null) or (p_state = 'visible' and p.hidden_at is null))
    and (p_before is null or p.created_at < p_before)
  order by p.created_at desc, p.id desc
  limit greatest(1, least(p_limit, 200));
end;
$$;

create function public.admin_moderate_post(p_post uuid, p_hide boolean, p_reason text default '')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  previous public.wisnip_posts;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise insufficient_privilege using message = 'Moderation is restricted to super administrators';
  end if;
  select * into previous from public.wisnip_posts where id = p_post for update;
  if not found then raise exception 'Post not found' using errcode = 'P0002'; end if;
  if p_hide and previous.hidden_at is not null then return; end if;
  if not p_hide and previous.hidden_at is null then return; end if;
  update public.wisnip_posts set
    hidden_at = case when p_hide then now() end,
    hidden_by = case when p_hide then (select auth.uid()) end,
    hidden_reason = case when p_hide then nullif(left(btrim(coalesce(p_reason, '')), 500), '') end
  where id = p_post;
  perform wisnip_internal.audit(case when p_hide then 'moderation.hide' else 'moderation.restore' end, 'post', p_post::text,
    case when p_hide then 'Hid a cluster post' else 'Restored a cluster post' end,
    jsonb_build_object('author', previous.user_id, 'reason', p_reason, 'excerpt', left(previous.body, 160)));
end;
$$;

revoke execute on function public.admin_moderation_queue(text, text, timestamptz, integer), public.admin_moderate_post(uuid, boolean, text) from public, anon;
grant execute on function public.admin_moderation_queue(text, text, timestamptz, integer), public.admin_moderate_post(uuid, boolean, text) to authenticated;
