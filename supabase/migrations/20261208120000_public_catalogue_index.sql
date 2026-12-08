-- Lightweight index of published catalogue entries for sitemaps and slug URLs.
--
-- Exposes only fields that public_catalogue already returns for the same
-- published, visible and released entries (id, kind, slug, parent, title,
-- subject, topic), plus the publication time used as the sitemap <lastmod>. Keyset pagination
-- on entry_id keeps each call bounded as the catalogue grows.
create or replace function public.public_catalogue_index(p_kinds text[], p_after uuid default null, p_limit int default 1000)
returns table (entry_id uuid, kind text, slug text, parent_id uuid, title text, published_at timestamptz,
  subject_id text, topic_id text)
language sql stable security definer set search_path = '' as $$
  select p.entry_id, p.kind, p.snapshot ->> 'slug', p.parent_id, p.snapshot #>> '{metadata,title}', p.published_at,
    p.snapshot #>> '{metadata,subject}', p.snapshot #>> '{metadata,topic}'
  from wisnip_internal.published() p
  where p.kind = any(p_kinds)
    and p.kind in ('subject', 'topic', 'flow', 'journey', 'journey-item', 'library')
    and (p_after is null or p.entry_id > p_after)
  order by p.entry_id
  limit least(greatest(coalesce(p_limit, 1000), 1), 5000)
$$;

revoke execute on function public.public_catalogue_index(text[], uuid, int) from public;
grant execute on function public.public_catalogue_index(text[], uuid, int) to anon, authenticated;
