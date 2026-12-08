-- Recommended query optimisations from the static database audit.
--
-- NOT A MIGRATION. These statements were derived from the repository's
-- migrations and the application's query patterns; they have not been run
-- against the production database (no access was available). Apply them to
-- a copy of production first, compare results, and check the plans with the
-- EXPLAIN commands at the end. Each change preserves the existing semantics,
-- RLS behaviour and publishing rules as documented beside it.

-- ---------------------------------------------------------------------------
-- R1. wisnip_public_target: constant-time lookup instead of materialising the
--     whole published catalogue.
--
-- Problem: wisnip_internal.published() is not inlinable (CTEs, ORDER BY,
-- LIMIT), so every call rebuilds all current publications. This function is
-- evaluated per row by the read_posts RLS policy and inside
-- wisnip_discussions, so listing discussions costs O(posts x catalogue).
--
-- Equivalence: published() keeps non-archived entries whose current
-- publication is visible and released, excludes settings, keeps only the
-- active edition, and keeps a journey-item only when its parent journey is
-- itself current. All callers pass subject, topic, flow, journey or
-- journey-item (never edition or settings), so the edition branch is not
-- needed; it is excluded explicitly to keep the function conservative.
-- ---------------------------------------------------------------------------
create or replace function public.wisnip_public_target(p_id uuid, p_kinds text[])
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.catalogue_entries e
    join public.catalogue_publications p on p.id = e.published_id and p.entry_id = e.id
    where e.id = p_id
      and e.kind = any(p_kinds)
      and e.kind not in ('settings', 'edition')
      and e.archived_at is null
      and coalesce(p.snapshot #>> '{metadata,visible}', 'true') = 'true'
      and coalesce((p.snapshot #>> '{metadata,releaseAt}')::timestamptz <= now(), true)
      and (e.kind <> 'journey-item' or exists (
        select 1
        from public.catalogue_entries j
        join public.catalogue_publications jp on jp.id = j.published_id and jp.entry_id = j.id
        where j.id = e.parent_id and j.kind = 'journey' and j.archived_at is null
          and coalesce(jp.snapshot #>> '{metadata,visible}', 'true') = 'true'
          and coalesce((jp.snapshot #>> '{metadata,releaseAt}')::timestamptz <= now(), true)))
  )
$$;

-- ---------------------------------------------------------------------------
-- R2. public_catalogue search: one taxonomy join instead of a correlated
--     published() scan per candidate row.
--
-- Problem: with a non-empty p_query, the WHERE clause runs
-- (select string_agg(...) from wisnip_internal.published() t ...) for every
-- candidate row, i.e. O(catalogue^2) per search request.
--
-- Equivalence: the subquery concatenated the titles of the entries whose id
-- equals the row's subject or topic. The joins below provide the same titles.
-- The concatenation order of the two titles can differ, which only matters
-- for a query that spans the boundary between the two titles.
-- ---------------------------------------------------------------------------
create or replace function public.public_catalogue(
  p_kinds text[], p_offset int, p_limit int, p_entry uuid, p_parent uuid,
  p_query text, p_subject uuid, p_topic uuid, p_presentation text, p_latest boolean
) returns setof jsonb language sql stable security definer set search_path = '' as $$
  with published as materialized (select * from wisnip_internal.published()),
  taxonomy as (
    select entry_id::text as id, snapshot #>> '{metadata,title}' as title
    from published where kind in ('subject', 'topic') and coalesce(p_query, '') <> ''
  )
  select p.snapshot from published p
  left join taxonomy subject_title on subject_title.id = p.snapshot #>> '{metadata,subject}'
  left join taxonomy topic_title on topic_title.id = p.snapshot #>> '{metadata,topic}'
  where kind = any(p_kinds)
    and (p_entry is null or entry_id = p_entry)
    and (p_parent is null or parent_id = p_parent)
    and (p_subject is null or p_subject::text = snapshot #>> '{metadata,subject}')
    and (p_topic is null or p_topic::text = snapshot #>> '{metadata,topic}')
    and (p_presentation is null or (case when p_presentation = 'series'
      then snapshot #>> '{metadata,presentation}' <> 'movie'
      else snapshot #>> '{metadata,presentation}' = p_presentation end))
    and (coalesce(p_query, '') = '' or strpos(lower(concat_ws(' ',
      snapshot #>> '{metadata,title}', snapshot #>> '{metadata,description}',
      case when p.kind = 'library' then concat_ws(' ', snapshot->>'slug',
        snapshot #>> '{metadata,definition}', snapshot #>> '{metadata,aliases}') end,
      subject_title.title, topic_title.title)),
      lower(left(p_query, 160))) > 0)
  order by case when p_latest then published_at end desc nulls last,
    (snapshot ->> 'position')::integer, entry_id
  limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset)
$$;

-- ---------------------------------------------------------------------------
-- R3. wisnip_discussions: index-friendly single-post lookup.
--
-- Problem: `case when p_id is not null then p.id = p_id else ... end` hides
-- the primary-key predicate from the planner, so loading one discussion (and
-- wisnip_discussions_by_id, which calls it once per id) can scan posts.
-- Suggested shape (same columns and ordering): add
--     and (p_id is null or p.id = p_id)
--     and (p_id is not null or p.parent_id is not distinct from p_parent)
-- in place of the CASE expression. Verify with EXPLAIN (below) that the
-- p_id path uses wisnip_posts_pkey and the list path uses
-- wisnip_posts_parent_order / wisnip_posts_content_order.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Verification (run on a production copy, before and after each change).
-- Use SET ROLE anon or authenticated so RLS policies are included.
-- ---------------------------------------------------------------------------
-- set role anon;
-- explain (analyze, buffers) select * from public.wisnip_discussions(null, null, null, null, null, null, 0);
-- explain (analyze, buffers) select * from public.wisnip_discussions(null, '<post-id>', null, null, null, null, 0);
-- explain (analyze, buffers) select public.wisnip_public_target('<flow-entry-id>', array['flow','journey','journey-item']);
-- explain (analyze, buffers) select * from public.public_catalogue(array['library'], 0, 25, null, null, 'atom', null, null, null, true);
-- explain (analyze, buffers) select * from public.wisnip_discover_flows(null, null, '', null, null, null, '{}', '{}');
-- reset role;
--
-- Compare results before and after (they must be identical):
-- select count(*) from public.wisnip_discussions(null, null, null, null, null, null, 0);
-- select md5(string_agg(x::text, ',' order by x::text)) from public.public_catalogue(array['flow','library','journey'], 0, 100, null, null, 'matter', null, null, null, false) x;
--
-- Inspect statistics before considering any index:
-- select relname, seq_scan, idx_scan, n_live_tup from pg_stat_user_tables where schemaname = 'public' order by seq_scan desc;
-- select * from pg_stat_statements order by total_exec_time desc limit 20;  -- if the extension is enabled
