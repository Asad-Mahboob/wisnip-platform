-- Match the existing single-resource RPC's publication and revision checks.
-- Known revisions can skip document transfer, but still require a current link.
create function public.public_playback_resources(
  p_entry uuid, p_resources uuid[], p_revisions uuid[], p_known boolean[]
) returns table(resource_id uuid, revision_id uuid, document jsonb)
language sql stable security definer set search_path = '' as $$
  with requested as (
    select distinct resource_id, revision_id, known
    from unnest(p_resources, p_revisions, p_known) as request(resource_id, revision_id, known)
    where cardinality(p_resources) between 1 and 16
      and cardinality(p_resources) = cardinality(p_revisions)
      and cardinality(p_resources) = cardinality(p_known)
  ), links as (
    select d ->> 'resourceId' as resource_id, d ->> 'revisionId' as revision_id
    from wisnip_internal.published() p
    cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,resources}') d
    where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition')
  )
  select requested.resource_id, requested.revision_id,
    case when requested.known then null else r.document end
  from requested
  join links on links.resource_id = requested.resource_id::text
    and links.revision_id = requested.revision_id::text
  join public.resource_revisions r on r.id = requested.revision_id and r.resource_id = requested.resource_id
$$;

revoke all on function public.public_playback_resources(uuid, uuid[], uuid[], boolean[]) from public;
grant execute on function public.public_playback_resources(uuid, uuid[], uuid[], boolean[]) to anon, authenticated;
