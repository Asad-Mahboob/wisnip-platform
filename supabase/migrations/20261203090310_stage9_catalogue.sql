create table public.catalogue_entries (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('subject','topic','flow','journey','journey-item','library','edition','settings')),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 100),
  parent_id uuid references public.catalogue_entries(id),
  draft jsonb not null check (jsonb_typeof(draft) = 'object'),
  position integer not null default 0 check (position >= 0),
  version integer not null default 1,
  published_id uuid,
  archived_at timestamptz,
  updated_at timestamptz not null default now(),
  check (kind <> 'settings' or slug = 'platform'),
  check (kind <> 'journey-item' or parent_id is not null)
);
create unique index catalogue_entry_slug_idx on public.catalogue_entries(kind, slug) where kind <> 'journey-item';
create unique index catalogue_journey_item_slug_idx on public.catalogue_entries(parent_id, slug) where kind = 'journey-item';
create index catalogue_entries_parent_order_idx on public.catalogue_entries(parent_id, position, id);
create index catalogue_entries_kind_updated_idx on public.catalogue_entries(kind, updated_at desc, id);

create table public.catalogue_publications (
  id uuid primary key default gen_random_uuid(),
  entry_id uuid not null references public.catalogue_entries(id),
  draft_version integer not null,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  unique (entry_id, id)
);
alter table public.catalogue_entries add constraint catalogue_current_publication_fk
  foreign key (id, published_id) references public.catalogue_publications(entry_id, id);
alter table public.catalogue_entries enable row level security;
alter table public.catalogue_publications enable row level security;
revoke all on public.catalogue_entries, public.catalogue_publications from public, anon, authenticated;
grant select, insert, update on public.catalogue_entries to authenticated;
grant select, insert on public.catalogue_publications to authenticated;
create policy catalogue_admin_select on public.catalogue_entries for select to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin');
create policy catalogue_admin_insert on public.catalogue_entries for insert to authenticated
  with check ((select public.wisnip_current_admin_role()) = 'super_admin');
create policy catalogue_admin_update on public.catalogue_entries for update to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin')
  with check ((select public.wisnip_current_admin_role()) = 'super_admin');
create policy catalogue_publication_admin_select on public.catalogue_publications for select to authenticated
  using ((select public.wisnip_current_admin_role()) = 'super_admin');
create policy catalogue_publication_admin_insert on public.catalogue_publications for insert to authenticated
  with check ((select public.wisnip_current_admin_role()) = 'super_admin' and created_by = (select auth.uid()));

create function public.catalogue_preserve_association_parent()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if old.kind = 'journey-item' and new.parent_id is distinct from old.parent_id then
    raise exception 'Create a new association to attach a production to a different Journey.';
  end if;
  if new.kind is distinct from old.kind then
    raise exception 'The catalogue entry kind is immutable.';
  end if;
  return new;
end;
$$;
revoke execute on function public.catalogue_preserve_association_parent() from public, anon, authenticated;
create trigger catalogue_preserve_association_parent
before update of parent_id, kind on public.catalogue_entries
for each row execute function public.catalogue_preserve_association_parent();

create function public.catalogue_publish(p_id uuid, p_expected integer, p_manifest jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  entry public.catalogue_entries%rowtype;
  publication uuid;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise exception 'Forbidden';
  end if;
  select * into entry from public.catalogue_entries where id = p_id for update;
  if not found or entry.version <> p_expected or entry.archived_at is not null then
    raise exception 'The catalogue entry changed. Reload it before publishing.';
  end if;
  insert into public.catalogue_publications(entry_id, draft_version, snapshot)
  values (entry.id, entry.version, pg_catalog.jsonb_build_object(
    'id', entry.id, 'kind', entry.kind, 'slug', entry.slug, 'parentId', entry.parent_id,
    'position', entry.position, 'metadata', entry.draft, 'dependencies', p_manifest
  )) returning id into publication;
  update public.catalogue_entries
    set published_id = publication, updated_at = now(), version = version + 1 where id = entry.id;
  return publication;
end;
$$;
revoke execute on function public.catalogue_publish(uuid, integer, jsonb) from public, anon;
grant execute on function public.catalogue_publish(uuid, integer, jsonb) to authenticated;
