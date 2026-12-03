# Stage 9.1 administration

The management routes share the existing Wisnip theme tokens and separate management controls. Studio, diagnostic routes, runtime code, and global theme CSS retain their existing configuration.

## Media

Subject and topic avatars live in the existing catalogue JSONB documents and travel with immutable publications. Paste or upload a small SVG containing standard shapes, paths, and gradients. Active markup, external resources, stylesheets, and non-allowlisted SVG constructs are rejected. Avatars are displayed as image resources.

Catalogue artwork supports PNG, JPEG, and WebP up to 12 MiB through the Stage 8 private media bucket. Uploads are content-addressed. Drafts store a stable object reference, and the administrator preview obtains a short-lived signed URL. Replacing or removing draft artwork leaves previously published object references intact. Existing HTTPS URLs remain supported.

No Stage 9.1 migration is required. The Stage 9 catalogue migration and the Stage 8 private media bucket with its existing administrator read/insert permissions must already be available. The future public delivery layer will need to authorize assets from published snapshots before signing URLs.

## Journey ordering

Drag a production to its new position or use its Up and Down controls. Changes update draft positions. Republish affected associations to change the published order. The current catalogue API checks the versions of affected rows independently, so a concurrent edit can interrupt a reorder after some draft positions have been saved. Reload and check the order in that case.

## Screenshots

The accompanying PNGs show the management screens using an isolated fixture. They contain no hosted catalogue or administrator data.
