# Programmable Library

Library entries keep their catalogue identity, slug, aliases, related entries and publication history. The Library draft holds searchable metadata and points to a Studio production revision. Once published, the catalogue publication stores the full production in its JSONB `body` column and pins the same revision and its resource dependencies in the existing publication manifest. Public listings and definition lookups read the metadata snapshot. Search uses the title, slug, description, definition and aliases.

## Migration

1. Back up the database and verify that the existing catalogue and Studio migrations are applied. Use a disposable copy with the existing Library data for the first run.
2. Run `supabase migration up` on the local copy. The migration is `20261207065947_programmable_library.sql`. It uses a transaction and takes write-blocking locks on both catalogue tables during conversion.
3. Compare Library entry and publication counts before and after. Check a published entry, an unpublished draft and an entry with both a published version and distinct draft edits. Open the existing references from a Flow and a Journey.
4. Coordinate the database migration and app deployment in the same maintenance window. Have the new app build ready before running the migration. The old Library UI expects the previous metadata shape. Restore the pre-migration database backup and the previous app release together if rollback is required.

Each legacy entry receives one editable interactive Studio production. Each historical Library publication receives its own saved production revision. The public entry points to the revision converted from its current publication, and the Studio draft starts with the legacy draft content. Subject and topic associations are removed from the catalogue. The original IDs are retained in the converted production properties. Text, formulas, ordered examples and derivations move into the converted scene. Visualization descriptions and original URLs are retained as sources. To display a legacy external image inline, attach it through Studio’s resource library and update the scene. The existing sandbox only permits approved assets.

## Author and publish

1. In Admin → Library, create or edit the title, slug, definition, aliases and related entries. Save the Library draft.
2. Create an interactive production from that entry, or open an existing body in Unified Studio. Edit the full production using the normal Studio tools and preview.
3. Save and publish a named revision in Studio. Back in Admin → Library, select that published interactive revision as the Library body. The Preview link opens the selected revision.
4. Save the Library draft and publish it. Later Studio or catalogue draft edits stay private until their revisions are selected and the Library entry is published again.

Working productions created from Admin → Library and migrated from older entries are visible in Studio to super administrators. If an administrator attaches an existing shared Studio production, that production keeps its existing team permissions.

The modal uses the same sandboxed, width-fitting production player as Flow exploration. Authored content determines its height and internal structure. Closing or navigating within the modal disposes the active runtime; the originating Flow or Journey resumes through the existing overlay lifecycle.

