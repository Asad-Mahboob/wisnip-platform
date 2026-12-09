-- Aggregate platform analytics for super administrators. Member tables are owner-only under RLS,
-- so counting through a normal session would silently report only the caller's own rows. This
-- definer function returns aggregates only: no member identifiers or content.

create function public.admin_platform_analytics(p_days integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  since timestamptz := now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365)));
  result jsonb;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise insufficient_privilege using message = 'Analytics are restricted to super administrators';
  end if;
  select jsonb_build_object(
    'days', greatest(1, least(coalesce(p_days, 30), 365)),
    'members', (select count(*) from auth.users where not coalesce(is_anonymous, false)),
    'newMembers', (select count(*) from auth.users where not coalesce(is_anonymous, false) and created_at >= since),
    'activeMembers', (select count(distinct user_id) from (
        select user_id from public.wisnip_flow_history where updated_at >= since
        union all select user_id from public.wisnip_history where updated_at >= since
        union all select user_id from public.wisnip_posts where created_at >= since) a),
    'posts', (select count(*) from public.wisnip_posts where created_at >= since),
    'hiddenPosts', (select count(*) from public.wisnip_posts where hidden_at is not null),
    'reactions', (select count(*) from public.wisnip_reactions),
    'flowViews', (select count(*) from public.wisnip_flow_history where updated_at >= since),
    'flowCompletions', (select count(*) from public.wisnip_flow_history where completed_at >= since),
    'journeyViews', (select count(*) from public.wisnip_history where updated_at >= since),
    'catalogue', (select coalesce(jsonb_object_agg(kind, counts), '{}'::jsonb) from (
        select kind, jsonb_build_object(
          'published', count(*) filter (where published_id is not null and archived_at is null),
          'draft', count(*) filter (where published_id is null and archived_at is null),
          'archived', count(*) filter (where archived_at is not null)) counts
        from public.catalogue_entries group by kind) c),
    'topFlows', (select coalesce(jsonb_agg(t order by t.views desc), '[]'::jsonb) from (
        select h.entry_id as id, ce.draft->>'title' as title, count(*) as views, count(h.completed_at) as completions
        from public.wisnip_flow_history h join public.catalogue_entries ce on ce.id = h.entry_id
        where h.updated_at >= since group by h.entry_id, ce.draft->>'title' order by count(*) desc limit 10) t),
    'daily', (select coalesce(jsonb_agg(d order by d.day), '[]'::jsonb) from (
        select day::date as day,
          (select count(*) from public.wisnip_flow_history where updated_at >= day and updated_at < day + interval '1 day') as views,
          (select count(*) from public.wisnip_posts where created_at >= day and created_at < day + interval '1 day') as posts,
          (select count(*) from auth.users where created_at >= day and created_at < day + interval '1 day' and not coalesce(is_anonymous, false)) as members
        from generate_series(date_trunc('day', since), date_trunc('day', now()), interval '1 day') day) d)
  ) into result;
  return result;
end;
$$;

revoke execute on function public.admin_platform_analytics(integer) from public, anon;
grant execute on function public.admin_platform_analytics(integer) to authenticated;
