-- Delegated production permissions are independent of legacy administrator roles.
create table public.wisnip_team_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('creator', 'editor', 'reviewer', 'publisher')),
  granted_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (user_id, role)
);

alter table public.wisnip_team_roles enable row level security;
revoke all on public.wisnip_team_roles from public, anon, authenticated;
grant select, delete on public.wisnip_team_roles to authenticated;
grant insert (user_id, role) on public.wisnip_team_roles to authenticated;
create policy team_roles_read on public.wisnip_team_roles for select to authenticated
  using (user_id = (select auth.uid()) or (select public.wisnip_current_admin_role()) = 'super_admin');
create policy team_roles_grant on public.wisnip_team_roles for insert to authenticated
  with check ((select public.wisnip_current_admin_role()) = 'super_admin' and granted_by = (select auth.uid()));
create policy team_roles_revoke on public.wisnip_team_roles for delete to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin');

create function public.wisnip_has_team_role(p_roles text[])
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.wisnip_team_roles
    where user_id = (select auth.uid()) and role = any(p_roles)
  );
$$;
revoke execute on function public.wisnip_has_team_role(text[]) from public, anon;
grant execute on function public.wisnip_has_team_role(text[]) to authenticated;

create policy team_production_read on public.productions for select to authenticated
  using (archived_at is null and (
    (select public.wisnip_has_team_role(array['editor', 'reviewer', 'publisher']))
    or (created_by = (select auth.uid()) and (select public.wisnip_has_team_role(array['creator'])))
  ));
create policy team_production_create on public.productions for insert to authenticated
  with check (created_by = (select auth.uid()) and archived_at is null and published_revision_id is null
    and (select public.wisnip_has_team_role(array['creator', 'editor'])));
create policy team_production_update on public.productions for update to authenticated
  using (archived_at is null and (
    (select public.wisnip_has_team_role(array['editor', 'publisher']))
    or (created_by = (select auth.uid()) and (select public.wisnip_has_team_role(array['creator'])))
  ))
  with check (archived_at is null and (
    (select public.wisnip_has_team_role(array['editor', 'publisher']))
    or (created_by = (select auth.uid()) and (select public.wisnip_has_team_role(array['creator'])))
  ));

-- Existing authenticated UPDATE grants include the publication and ownership columns.
-- Compare changed columns so the same row can be edited and published by different roles.
create function public.guard_team_production_update()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if current_user <> 'authenticated' or (select public.wisnip_current_admin_role()) = 'super_admin' then
    return new;
  end if;
  if (to_jsonb(new) - array['published_revision_id']) is distinct from
     (to_jsonb(old) - array['published_revision_id'])
    and ((to_jsonb(new) - array['title', 'description', 'document', 'version', 'updated_at', 'published_revision_id']) is distinct from
         (to_jsonb(old) - array['title', 'description', 'document', 'version', 'updated_at', 'published_revision_id'])
      or not ((select public.wisnip_has_team_role(array['editor']))
        or (old.created_by = (select auth.uid()) and (select public.wisnip_has_team_role(array['creator']))))) then
    raise insufficient_privilege using message = 'Draft update forbidden';
  end if;
  if new.published_revision_id is distinct from old.published_revision_id
      and not (select public.wisnip_has_team_role(array['publisher'])) then
    raise insufficient_privilege using message = 'Publication forbidden';
  end if;
  return new;
end;
$$;
revoke execute on function public.guard_team_production_update() from public, anon, authenticated;
create trigger protect_team_production_update before update on public.productions
  for each row execute function public.guard_team_production_update();

create function public.wisnip_can_edit_draft(p_id uuid)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from public.productions p where p.id = p_id and p.archived_at is null and (
      (select public.wisnip_has_team_role(array['editor']))
      or (p.created_by = (select auth.uid()) and (select public.wisnip_has_team_role(array['creator'])))
    )
  );
$$;
revoke execute on function public.wisnip_can_edit_draft(uuid) from public, anon;
grant execute on function public.wisnip_can_edit_draft(uuid) to authenticated;

create policy team_scene_read on public.production_scenes for select to authenticated
  using (exists (select 1 from public.productions p where p.id = production_id));
create policy team_scene_insert on public.production_scenes for insert to authenticated
  with check (public.wisnip_can_edit_draft(production_id));
create policy team_scene_delete on public.production_scenes for delete to authenticated
  using (public.wisnip_can_edit_draft(production_id));
create policy team_revision_read on public.production_revisions for select to authenticated
  using (exists (select 1 from public.productions p where p.id = production_id));
create policy team_revision_insert on public.production_revisions for insert to authenticated
  with check (created_by = (select auth.uid()) and public.wisnip_can_edit_draft(production_id));

create table public.wisnip_production_reviews (
  id bigint generated always as identity primary key,
  production_id uuid not null,
  revision_id uuid not null,
  reviewer_id uuid not null default auth.uid(),
  decision text not null check (decision in ('approved', 'changes_requested')),
  note text not null default '' check (char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  foreign key (production_id, revision_id) references public.production_revisions(production_id, id)
);
create index wisnip_production_reviews_revision_idx
  on public.wisnip_production_reviews(production_id, revision_id, created_at desc);
alter table public.wisnip_production_reviews enable row level security;
revoke all on public.wisnip_production_reviews from public, anon, authenticated;
grant select on public.wisnip_production_reviews to authenticated;
grant insert (production_id, revision_id, decision, note) on public.wisnip_production_reviews to authenticated;
create policy production_reviews_read on public.wisnip_production_reviews for select to authenticated
  using (exists (select 1 from public.productions p where p.id = production_id));
create policy production_reviews_record on public.wisnip_production_reviews for insert to authenticated
  with check (reviewer_id = (select auth.uid())
    and ((select public.wisnip_current_admin_role()) = 'super_admin'
      or (select public.wisnip_has_team_role(array['reviewer'])))
    and exists (select 1 from public.productions p where p.id = production_id and p.archived_at is null));

create or replace function public.studio_save(p_document jsonb, p_expected bigint, p_label text default null)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  k uuid := (p_document->>'id')::uuid;
  v bigint;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' and not (
    (p_expected = 0 and (select public.wisnip_has_team_role(array['creator', 'editor'])))
    or (p_expected > 0 and public.wisnip_can_edit_draft(k))
  ) then
    raise insufficient_privilege using message = 'Draft save forbidden';
  end if;
  if p_document->>'format' is distinct from 'wisnip-production'
    or jsonb_typeof(p_document->'scenes') is distinct from 'array' then
    raise exception 'Invalid production';
  end if;
  if jsonb_array_length(p_document->'scenes') = 0 then raise exception 'No scenes'; end if;

  if p_expected = 0 then
    insert into public.productions(id, title, description, document)
      values(k, p_document->>'title', p_document->>'description', p_document-'scenes')
      on conflict do nothing returning version into v;
  else
    update public.productions set title = p_document->>'title', description = p_document->>'description',
      document = p_document-'scenes', version = version + 1, updated_at = now()
      where id = k and version = p_expected and archived_at is null returning version into v;
  end if;
  if v is null then raise exception 'Save conflict: reload production before saving'; end if;
  delete from public.production_scenes where production_id = k;
  insert into public.production_scenes(production_id, scene_id, position, document)
    select k, s->>'id', (n-1)::integer, s
    from jsonb_array_elements(p_document->'scenes') with ordinality as a(s,n);
  if p_label is not null then
    insert into public.production_revisions(production_id, version, label, snapshot)
      values(k, v, p_label, p_document);
  end if;
  return v;
end;
$$;
revoke execute on function public.studio_save(jsonb, bigint, text) from public, anon;
grant execute on function public.studio_save(jsonb, bigint, text) to authenticated;

create or replace function public.studio_load_working(p_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'production', p.document || jsonb_build_object('scenes', coalesce((
      select jsonb_agg(s.document order by s.position) from public.production_scenes s
      where s.production_id = p.id), '[]'::jsonb)),
    'version', p.version, 'publishedRevision', p.published_revision_id,
    'versions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.label, 'description', '', 'createdAt', r.created_at) order by r.version)
      from public.production_revisions r where r.production_id = p.id), '[]'::jsonb))
  from public.productions p
  where p.archived_at is null and (p_id is null or p.id = p_id)
  order by p.updated_at desc, p.id limit 1
$$;

create or replace function public.admin_production_list(p_archived boolean, p_mode text, p_query text, p_offset integer)
returns table (
  id uuid, title text, description text, version bigint, updated_at timestamptz,
  archived_at timestamptz, published_revision_id uuid, settings jsonb,
  scene_count bigint, frames bigint, total bigint
)
language sql stable security invoker set search_path = '' as $$
  with page as (
    select p.id, p.title, p.description, p.version, p.updated_at, p.archived_at, p.published_revision_id,
      p.document->'settings' as settings, count(*) over () as total
    from public.productions p
    where (p.archived_at is not null) = p_archived
      and (coalesce(p_mode, '') = '' or p.document #>> '{settings,mode}' = p_mode)
      and (coalesce(p_query, '') = '' or strpos(lower(concat_ws(' ', p.title, p.description)), lower(left(p_query, 160))) > 0)
    order by p.updated_at desc, p.id
    limit 24 offset greatest(0, least(p_offset, 239976))
  )
  select page.id, page.title, page.description, page.version, page.updated_at, page.archived_at,
    page.published_revision_id, page.settings, stats.scene_count, stats.frames, page.total
  from page cross join lateral (
    select count(*) scene_count, coalesce(sum((s.document->>'durationInFrames')::integer), 0) frames
    from public.production_scenes s where s.production_id = page.id
  ) stats
  order by page.updated_at desc, page.id
$$;
