-- Keep generated revisions addressable by ID while excluding them from reusable listings.
create or replace function public.admin_resource_revisions(p_resource uuid)
returns table (
  id uuid, revision_id uuid, created_at timestamptz, name text, kind text, target text,
  parameters jsonb, source_type text, mime_type text, archived boolean
)
language sql stable security invoker set search_path = '' as $$
  with selected as (
    select r.id, r.archived_at, rr.id as revision_id, rr.created_at, rr.document
    from public.resources r cross join lateral (
      select v.id, v.created_at, v.document from public.resource_revisions v
      where v.resource_id = r.id order by v.created_at desc, v.id desc
      limit (case when p_resource is null then 1 else null end)
    ) rr
    where (p_resource is null or r.id = p_resource)
      and (select public.wisnip_current_admin_role()) = 'super_admin'
  )
  select id, revision_id, created_at, document->>'name', document->>'kind', document->>'target',
    document->'parameters', document #>> '{source,type}', document #>> '{source,mimeType}', archived_at is not null
  from selected
  where p_resource is not null or not (
    coalesce(document->'metadata', '{}'::jsonb) ?| array['narrationKey', 'sceneFingerprint']
    or coalesce(document #>> '{metadata,assetScope}', '') = 'production'
  )
  order by created_at desc, revision_id desc
$$;
