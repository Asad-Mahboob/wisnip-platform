-- Run with the other Supabase migrations before deploying the programmable Library.
-- Keep catalogue IDs and publication IDs intact, including historical publications.
begin;
lock table public.catalogue_entries, public.catalogue_publications in share row exclusive mode;

alter table public.catalogue_publications add column body jsonb
  check (body is null or (body->>'format' = 'wisnip-production' and body #>> '{settings,mode}' = 'interactive') is true);

-- Existing catalogue drafts were administrator-only. Keep that boundary in Studio.
alter table public.productions add column library_private boolean not null default false;
create policy library_production_privacy on public.productions as restrictive for all to authenticated
  using (not library_private or (select public.wisnip_current_admin_role()) = 'super_admin')
  with check (not library_private or (select public.wisnip_current_admin_role()) = 'super_admin');

create function public.studio_create_library_body(p_document jsonb)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare
  saved_version bigint;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise insufficient_privilege using message = 'Library creation forbidden';
  end if;
  if p_document #>> '{settings,mode}' is distinct from 'interactive' then
    raise exception 'The Library body requires an interactive production.';
  end if;
  saved_version := public.studio_save(p_document, 0, null);
  update public.productions set library_private = true where id = (p_document->>'id')::uuid;
  return saved_version;
end;
$$;
revoke execute on function public.studio_create_library_body(jsonb) from public, anon;
grant execute on function public.studio_create_library_body(jsonb) to authenticated;

-- This helper exists for the duration of the migration. Its output is a normal Studio document.
create function pg_temp.library_production(p_id uuid, metadata jsonb)
returns jsonb language sql set search_path = '' as $function$
  select jsonb_build_object(
    'format', 'wisnip-production', 'version', 1, 'id', p_id,
    'title', metadata->>'title', 'description', coalesce(metadata->>'description', ''),
    'settings', jsonb_build_object('width', 640, 'height', 240, 'fps', 30, 'mode', 'interactive'),
    'resources', '[]'::jsonb,
    'properties', jsonb_build_object('legacyLibraryTaxonomy', jsonb_build_object(
      'subject', metadata->'subject', 'topic', metadata->'topic')),
    'scenes', jsonb_build_array(jsonb_build_object(
      'id', gen_random_uuid(), 'name', 'Entry', 'durationInFrames', 300,
      'visuals', '[]'::jsonb, 'audio', '[]'::jsonb, 'subtitles', '[]'::jsonb, 'properties', '{}'::jsonb,
      'code', jsonb_build_object('language', 'jsx', 'source',
$source$import React from 'react';
const entry = $source$ || jsonb_build_object(
    'definition', coalesce(metadata->>'body', ''),
    'content', coalesce(metadata->'content', '{}'::jsonb))::text || $source$;
const tags = new Set('math mrow mi mn mo mtext mfrac msqrt mroot msup msub msubsup munderover munder mover mtable mtr mtd mspace'.split(' '));
const attributes = new Set('display displaystyle mathvariant stretchy fence separator accent accentunder width'.split(' '));

function mathNode(node, index, depth) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || !tags.has(node.localName) || depth >= 32)
    throw new Error('Unsupported MathML');
  const props = Object.fromEntries(Array.from(node.attributes)
    .filter(attribute => attributes.has(attribute.name)).map(attribute => [attribute.name, attribute.value]));
  return React.createElement(node.localName, { ...props, key: index },
    Array.from(node.childNodes, (child, childIndex) => mathNode(child, childIndex, depth + 1)));
}

function Text({ text }) {
  return <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
    {text.split(/(<math(?:\s[^>]*)?>[\s\S]*?<\/math>)/g).map((part, index) => {
      if (index % 2 === 0) return part;
      try {
        return mathNode(new DOMParser().parseFromString(part, 'application/xml').documentElement, index, 0);
      } catch {
        return part;
      }
    })}
  </div>;
}

function Section({ title, children }) {
  return <details style={{ marginBlock: '0.6em', padding: '0.65em', border: '1px solid #8290a470', borderRadius: 12 }}>
    <summary style={{ cursor: 'pointer', fontWeight: 650 }}>{title}</summary>
    <div style={{ marginBlockStart: '0.5em' }}>{children}</div>
  </details>;
}

export default function Entry() {
  const { explanation, examples, formulas, derivations, visualizations } = entry.content ?? {};
  return <article style={{ boxSizing: 'border-box', minHeight: 240, padding: '26px 32px',
    colorScheme: 'light dark', background: 'Canvas', color: 'CanvasText',
    fontFamily: 'system-ui, sans-serif', fontSize: 25, lineHeight: 1.6 }}>
    {entry.definition && <Text text={entry.definition}/>}
    {explanation && <Section title="Detailed explanation"><Text text={explanation}/></Section>}
    {[[examples, 'Examples'], [formulas, 'Formulas']].map(([items, title]) =>
      items?.length ? <Section key={title} title={title}>
        <ul>{items.map((text, index) => <li key={index}><Text text={text}/></li>)}</ul>
      </Section> : null)}
    {!!derivations?.length && <Section title="Derivations">
      {derivations.map((steps, index) => <ol key={index}>
        {steps.map((text, step) => <li key={step}><Text text={text}/></li>)}
      </ol>)}
    </Section>}
    {!!visualizations?.length && <Section title="Visualization sources">
      {visualizations.map(({ url, description }, index) => <figure key={index}>
        <figcaption>{description}</figcaption><Text text={url}/>
      </figure>)}
    </Section>}
  </article>;
}
$source$)))
  );
$function$;

create function pg_temp.library_metadata(metadata jsonb, link jsonb)
returns jsonb language sql set search_path = '' as $function$
  select (metadata - array['subject', 'topic', 'body', 'content']) || jsonb_build_object(
    'definition', coalesce(metadata->>'body', ''),
    'aliases', case when jsonb_typeof(metadata->'aliases') = 'array' then metadata->'aliases' else '[]'::jsonb end,
    'libraryProduction', link
  );
$function$;

do $migration$
declare
  entry record;
  publication record;
  owner_id uuid;
  production_id uuid;
  working jsonb;
  production_body jsonb;
  link jsonb;
  revision_id uuid;
  current_revision uuid;
  revision_version bigint;
  manifest jsonb;
begin
  for entry in select * from public.catalogue_entries
    where kind = 'library' and not (draft ? 'libraryProduction')
  loop
    select p.created_by into owner_id
    from public.catalogue_publications p join auth.users u on u.id = p.created_by
    where p.entry_id = entry.id
    order by (p.id = entry.published_id) desc nulls last, p.created_at desc, p.id limit 1;
    if owner_id is null then
      select a.user_id into owner_id
        from public.admin_roles a join auth.users u on u.id = a.user_id
        where a.role = 'super_admin' order by a.user_id limit 1;
    end if;
    if owner_id is null then
      raise exception 'A super administrator is required to own migrated Library drafts.';
    end if;

    production_id := gen_random_uuid();
    working := pg_temp.library_production(production_id, entry.draft);
    insert into public.productions(id, title, description, document, created_by, library_private)
      values (production_id, working->>'title', working->>'description', working - 'scenes', owner_id, true);
    insert into public.production_scenes(production_id, scene_id, position, document)
      values (production_id, working #>> '{scenes,0,id}', 0, working #> '{scenes,0}');

    current_revision := null;
    revision_version := 0;
    for publication in select p.*, u.id as revision_owner from public.catalogue_publications p
      left join auth.users u on u.id = p.created_by
      where p.entry_id = entry.id order by p.created_at, p.id
    loop
      revision_version := revision_version + 1;
      production_body := pg_temp.library_production(production_id, publication.snapshot->'metadata');
      insert into public.production_revisions(production_id, version, label, snapshot, created_by)
        values (production_id, revision_version, 'Migrated Library publication', production_body,
          coalesce(publication.revision_owner, owner_id))
        returning id into revision_id;
      if publication.id = entry.published_id then current_revision := revision_id; end if;
      link := jsonb_build_object('productionId', production_id, 'revisionId', revision_id);
      manifest := coalesce(publication.snapshot->'dependencies', '{}'::jsonb);
      manifest := manifest || jsonb_build_object(
        'productions', jsonb_build_array(link),
        'catalogue', coalesce((
          select jsonb_agg(ref order by ordinal)
          from jsonb_array_elements(coalesce(manifest->'catalogue', '[]'::jsonb)) with ordinality as refs(ref, ordinal)
          where ref->>'entryId' is distinct from publication.snapshot #>> '{metadata,subject}'
            and ref->>'entryId' is distinct from publication.snapshot #>> '{metadata,topic}'
        ), '[]'::jsonb));
      update public.catalogue_publications
        set snapshot = snapshot || jsonb_build_object('dependencies', manifest, 'metadata',
          pg_temp.library_metadata(snapshot->'metadata', link)), body = production_body
        where id = publication.id;
    end loop;

    update public.productions set published_revision_id = current_revision, version = revision_version + 1
      where id = production_id;
    update public.catalogue_entries
      set draft = pg_temp.library_metadata(draft, jsonb_build_object(
          'productionId', production_id, 'revisionId', current_revision))
      where id = entry.id;
  end loop;
end;
$migration$;

drop function pg_temp.library_production(uuid, jsonb);
drop function pg_temp.library_metadata(jsonb, jsonb);

alter table public.catalogue_entries add constraint catalogue_library_draft_metadata
  check (kind <> 'library' or (draft ? 'libraryProduction' and not (draft ?| array['subject', 'topic', 'body', 'content'])));


create or replace function public.guard_catalogue_production_selection()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  field text;
  link jsonb;
  selected uuid;
  published uuid;
  mode text;
  deleted timestamptz;
begin
  if new.kind not in ('flow', 'journey', 'journey-item', 'library') then return new; end if;
  foreach field in array (case when new.kind = 'library' then array['libraryProduction'] else array['summary', 'exploration', 'production', 'trailer'] end) loop
    link := new.draft->field;
    if link is null or link = 'null'::jsonb then continue; end if;
    if tg_op = 'UPDATE' then
      if (old.draft->field) is not distinct from link then continue; end if;
    end if;
    selected := (link->>'revisionId')::uuid;
    select p.published_revision_id, p.archived_at into published, deleted
      from public.productions p where p.id = (link->>'productionId')::uuid for share;
    if not found or deleted is not null or selected is null or published is distinct from selected then
      raise exception 'Choose the published revision of an active production for %.', field;
    end if;
    select r.snapshot #>> '{settings,mode}' into mode from public.production_revisions r
      where r.id = selected;
    if mode is null or (field = 'summary' and mode <> 'timeline')
      or (field = 'libraryProduction' and mode <> 'interactive')
      or (field = 'exploration' and mode not in ('interactive', 'hybrid'))
      or (field in ('production', 'trailer') and mode not in ('timeline', 'hybrid')) then
      raise exception 'The published production is incompatible with %.', field;
    end if;
  end loop;
  return new;
end;
$$;

create or replace function public.catalogue_publish(p_id uuid, p_expected integer, p_manifest jsonb)
returns uuid language plpgsql security invoker set search_path = '' as $$
declare
  entry public.catalogue_entries%rowtype;
  publication uuid;
  body_link jsonb;
  production_body jsonb;
  selected uuid;
  studio_publication uuid;
  previous_link jsonb;
begin
  if (select public.wisnip_current_admin_role()) is distinct from 'super_admin' then
    raise exception 'Forbidden';
  end if;
  select * into entry from public.catalogue_entries where id = p_id for update;
  if not found or entry.version <> p_expected or entry.archived_at is not null then
    raise exception 'The catalogue entry changed. Reload it before publishing.';
  end if;
  if entry.kind = 'library' then
    body_link := entry.draft->'libraryProduction';
    selected := (body_link->>'revisionId')::uuid;
    if selected is null or (p_manifest->'productions') is distinct from jsonb_build_array(body_link) then
      raise exception 'Choose a published interactive Studio production for the Library body.';
    end if;
    select p.snapshot #> '{metadata,libraryProduction}' into previous_link
      from public.catalogue_publications p where p.id = entry.published_id;
    select p.published_revision_id, r.snapshot into studio_publication, production_body
      from public.productions p
      join public.production_revisions r on r.production_id = p.id and r.id = selected
      where p.id = (body_link->>'productionId')::uuid and p.archived_at is null for share of p;
    if not found or production_body #>> '{settings,mode}' is distinct from 'interactive'
      or (studio_publication is distinct from selected and previous_link is distinct from body_link) then
      raise exception 'Choose a published interactive Studio production for the Library body.';
    end if;
  end if;
  insert into public.catalogue_publications(entry_id, draft_version, snapshot, body)
  values (entry.id, entry.version, jsonb_build_object(
    'id', entry.id, 'kind', entry.kind, 'slug', entry.slug, 'parentId', entry.parent_id,
    'position', entry.position, 'metadata', entry.draft, 'dependencies', p_manifest
  ), production_body) returning id into publication;
  update public.catalogue_entries
    set published_id = publication, updated_at = now(), version = version + 1 where id = entry.id;
  return publication;
end;
$$;


-- Public catalogue responses and search use metadata only. Existing RPC grants stay in place.
create or replace function public.public_catalogue(
  p_kinds text[], p_offset int, p_limit int, p_entry uuid, p_parent uuid,
  p_query text, p_subject uuid, p_topic uuid, p_presentation text, p_latest boolean
) returns setof jsonb language sql stable security definer set search_path = '' as $$
  select p.snapshot from wisnip_internal.published() p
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
      (select string_agg(t.snapshot #>> '{metadata,title}', ' ') from wisnip_internal.published() t
        where t.entry_id::text in (p.snapshot #>> '{metadata,subject}', p.snapshot #>> '{metadata,topic}')))),
      lower(left(p_query,160))) > 0)
  order by case when p_latest then published_at end desc nulls last,
    (snapshot ->> 'position')::integer, entry_id
  limit greatest(1, least(p_limit, 100)) offset greatest(0, p_offset)
$$;

create or replace function public.public_production(p_entry uuid, p_revision uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when p.kind = 'library' then (
    select publication.body
    from public.catalogue_entries entry
    join public.catalogue_publications publication on publication.id = entry.published_id and publication.entry_id = entry.id
    where entry.id = p.entry_id and publication.body->>'id' = r.production_id::text
  ) else r.snapshot end
  from wisnip_internal.published() p
  cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,productions}') d
  join public.production_revisions r on r.id = p_revision and r.id::text = d ->> 'revisionId'
    and r.production_id::text = d ->> 'productionId'
  where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition', 'library')
  limit 1
$$;

create or replace function public.public_production_resource(p_entry uuid, p_resource uuid, p_revision uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select r.document
  from wisnip_internal.published() p
  cross join lateral jsonb_array_elements(p.snapshot #> '{dependencies,resources}') d
  join public.resource_revisions r on r.id = p_revision and r.resource_id = p_resource
    and r.id::text = d ->> 'revisionId' and r.resource_id::text = d ->> 'resourceId'
  where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition', 'library')
  limit 1
$$;

create or replace function public.public_playback_resources(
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
    where p.entry_id = p_entry and p.kind in ('flow', 'journey', 'journey-item', 'edition', 'library')
  )
  select requested.resource_id, requested.revision_id,
    case when requested.known then null else r.document end
  from requested
  join links on links.resource_id = requested.resource_id::text
    and links.revision_id = requested.revision_id::text
  join public.resource_revisions r on r.id = requested.revision_id and r.resource_id = requested.resource_id
$$;

commit;
