-- Minimal emulation of the Supabase platform and Wisnip base schema that predates the
-- repository's migrations. Used only to validate migrations in PGlite.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
create schema auth;
create schema storage;
create schema extensions;
create table auth.users (id uuid primary key, email text, is_anonymous boolean default false, created_at timestamptz default now(), last_sign_in_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
grant select on auth.users to authenticated;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid,
  metadata jsonb, created_at timestamptz default now(), updated_at timestamptz default now(), last_accessed_at timestamptz);
alter table storage.objects enable row level security;
grant usage on schema storage to anon, authenticated;
grant select, insert, delete on storage.objects to authenticated;
grant select on storage.objects to anon; -- as on Supabase: access is decided by RLS policies
grant select on storage.buckets to authenticated;

create table public.admin_roles (user_id uuid references auth.users(id), role text, primary key (user_id, role));
alter table public.admin_roles enable row level security;
create function public.wisnip_current_admin_role() returns text language sql stable security definer set search_path = '' as $$
  select role from public.admin_roles where user_id = auth.uid() order by role limit 1 $$;
-- Mirrors the live project before 20261210100000: anon lacked EXECUTE (the public narration regression).
grant execute on function public.wisnip_current_admin_role() to authenticated;
revoke execute on function public.wisnip_current_admin_role() from public, anon;

create table public.productions (
  id uuid primary key default gen_random_uuid(), title text not null default '', description text not null default '',
  document jsonb not null, version bigint not null default 1, created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), archived_at timestamptz);
create table public.production_scenes (production_id uuid references public.productions(id), scene_id text, position integer,
  document jsonb, primary key (production_id, scene_id));
create table public.production_revisions (id uuid primary key default gen_random_uuid(), production_id uuid not null references public.productions(id),
  version bigint not null, label text, snapshot jsonb not null, created_by uuid not null default auth.uid(), created_at timestamptz not null default now());
create table public.resources (id uuid primary key, created_by uuid default auth.uid(), created_at timestamptz default now(), archived_at timestamptz);
create table public.resource_revisions (id uuid primary key, resource_id uuid not null references public.resources(id),
  document jsonb not null, created_by uuid default auth.uid(), created_at timestamptz not null default now());
alter table public.productions enable row level security;
alter table public.production_scenes enable row level security;
alter table public.production_revisions enable row level security;
alter table public.resources enable row level security;
alter table public.resource_revisions enable row level security;
grant select, insert, update on public.productions to authenticated;
grant select, insert, delete on public.production_scenes to authenticated;
grant select, insert on public.production_revisions to authenticated;
grant select, insert, update on public.resources, public.resource_revisions to authenticated;
create policy admin_all_productions on public.productions for all to authenticated using (public.wisnip_current_admin_role() = 'super_admin') with check (public.wisnip_current_admin_role() = 'super_admin');
create policy admin_all_scenes on public.production_scenes for all to authenticated using (public.wisnip_current_admin_role() = 'super_admin') with check (public.wisnip_current_admin_role() = 'super_admin');
create policy admin_all_revisions on public.production_revisions for all to authenticated using (public.wisnip_current_admin_role() = 'super_admin') with check (public.wisnip_current_admin_role() = 'super_admin');
create policy admin_all_resources on public.resources for all to authenticated using (public.wisnip_current_admin_role() = 'super_admin') with check (public.wisnip_current_admin_role() = 'super_admin');
create policy admin_all_resource_revisions on public.resource_revisions for all to authenticated using (public.wisnip_current_admin_role() = 'super_admin') with check (public.wisnip_current_admin_role() = 'super_admin');

create function public.studio_save_resource(p_document jsonb, p_new boolean) returns void language plpgsql security invoker set search_path = '' as $$
begin
  if p_new then insert into public.resources(id) values ((p_document->>'id')::uuid); end if;
  insert into public.resource_revisions(id, resource_id, document) values ((p_document->>'revisionId')::uuid, (p_document->>'id')::uuid, p_document);
end $$;
grant execute on function public.studio_save_resource(jsonb, boolean) to authenticated;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant execute on function auth.jwt() to anon, authenticated;
create function storage.foldername(name text) returns text[] language sql immutable as $$ select string_to_array(name, '/') $$;
create function storage.filename(name text) returns text language sql immutable as $$ select split_part(name, '/', -1) $$;
grant execute on function storage.foldername(text), storage.filename(text) to anon, authenticated;
