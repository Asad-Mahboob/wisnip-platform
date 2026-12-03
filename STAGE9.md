# Stage 9 administration

## Enable the catalogue

Review and approve `supabase/migrations/20261203090310_stage9_catalogue.sql`, then apply it to WisnipV2. This additive migration creates the catalogue and immutable-publication tables and the transactional publish RPC. It uses the existing super-admin role function and leaves the prior authoring tables and Storage policies intact. Existing Wisnip authoring records and legacy authoring tables remain available.

Use the ordinary Wisnip admin sign-in. Production attachment uses the existing Studio records. To make a production publishable, use **Save as version** in Studio and pick that named version in the catalogue. A working draft can be attached and previewed immediately. Use HTTPS artwork links and enter release or edition times in IST. Edition theme values accept hex colors for page, text, and accent.

## Publishing workflow

1. Create subjects and nested topics. Save and publish the subject and any parent topics before publishing the topics that use them.
2. In Flow, attach a timeline summary and an interactive or hybrid exploration. In Journeys, attach each production, set its order and optional display numbering, then publish it independently. Publish the Journey after at least one association has a publication.
3. **Save draft** keeps the published snapshot current until **Publish saved update** is used. The publication stores exact production, resource, and contextual revision references. **Unpublish** clears the current pointer. **Archive** preserves history and removes the entry from the active list. Archived entries can be restored as drafts.
4. Related library entries use stable catalogue IDs. To reference an explanation in a production, add its ID to the optional `properties.libraryEntryIds` array in Studio. Publication pins those references to the library entries’ published snapshots.
5. To schedule an edition, publish the Journey, enable editions in a published Platform settings entry, and publish the enabled edition with its activation and expiration times. An associated production’s release leaves the edition schedule to the separately authored edition entry.

## Delivery boundary

The catalogue tables and publish RPC require a super-admin session. There are no anonymous grants or new Storage policies. Future application delivery can use the server-only helpers in `app/catalogue/published.server.ts` to resolve current published metadata, an ordered Journey, an active edition, or a production revision authorized by a publication. The current phase adds no public delivery routes. A future delivery layer must use the publication manifests when resolving assets and issue scoped access to private Storage. The artwork fields are URL-based.
