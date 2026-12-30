# MCP implementation summary

## What the Wisnip MCP server is

`mcp-servers/wisnip-mcp/` is a stdio MCP server (Node 20+) that lets external
AI clients — Claude Desktop, Claude Code, mobile assistants — author content
directly in Wisnip. See `mcp-servers/wisnip-mcp/README.md` for setup,
authentication and the full tool reference.

## How it works

The server does not talk to the app over HTTP and does not use a service-role
key. It signs in to Supabase as a real admin/team user and calls the **same
database RPCs the Studio uses**:

| Operation | RPC / mechanism |
| --- | --- |
| Create / update a production draft | `studio_save_v2` (falls back to `studio_save`) |
| Load a working draft | `studio_load_working` |
| Save a resource revision | `studio_save_resource_v2` (falls back to `studio_save_resource`) |
| Resolve a resource's latest revision, list resources | `admin_resource_revisions` |
| List productions | `admin_production_list` |
| Upload binary assets | Supabase Storage, private `wisnip-stage8-media` bucket, content-addressed by sha256 (same path scheme as `app/routes/admin/media-api.ts`) |

Documents are built and validated by `wisnip-core.js`, a dependency-free
module that mirrors the application's schemas:

- production documents follow `app/production/types.ts` +
  `app/production/validation.ts` (`title`, scenes with `properties`, visual
  layers pinned through `resources[]` references and `resourceRefId`,
  narration audio sources, subtitle tracks),
- resource documents follow `app/resources/types.ts` +
  `app/resources/validation.ts` (`wisnip-resource` format, kinds, targets,
  asset sources, model overrides restricted to GLB assets),
- binary uploads follow the bucket's storage policy (sha256 object names,
  twelve accepted extensions, 64 MiB limit) with header sniffing like
  `app/resources/binary-validation.ts`.

Because the database enforces its own permissions inside these RPCs, the
server must authenticate as a user with a super-admin or team role; an anon
or publishable key alone cannot write anything. Sessions can be provided via
refresh token, email/password, a browser session cookie or an access token,
and are persisted (refreshed automatically) to a gitignored `.session.json`.

## Tools

`wisnip_get_authoring_guide`, `wisnip_upload_resource`, `wisnip_list_resources`,
`wisnip_create_production`, `wisnip_list_productions`, `wisnip_get_production`,
`wisnip_add_scene`, `wisnip_use_resource_in_scene`, `wisnip_set_scene_code`,
`wisnip_set_layer_code`, `wisnip_set_layer_properties`,
`wisnip_set_resource_model_overrides`, `wisnip_add_narration`.

Notes:

- **Choreography is code-first.** Scene and layer code is written through
  `wisnip_set_scene_code` / `wisnip_set_layer_code` and linted with the
  application's own static checks (`wisnip-lint.js`, ported from
  `app/ai/tools/scene-code.server.ts`: sandbox import allowlist, deterministic
  frame/time motion, three.js r187 export and method verification against the
  real library, GLSL rules, renderer lifecycle) before it is saved.
  `wisnip_get_authoring_guide` serves the runtime API reference (condensed
  from the app's scene-code contract and skill library) so external AI clients
  write working code instead of guessing.
- **GLB placement generates animation-ready code.** GLB assets are not
  component references in the visual runtime (`resource-compiler.ts` excludes
  them), so `wisnip_use_resource_in_scene` pins the resource and gives the
  layer generated code that calls `instantiateModel(alias)` and exposes
  `sampleAnimation`/`setBoneRotation` hooks — mirroring the runtime's verified
  model-test pattern. Native `wisnip-character` resources get a
  `resourceRefId` layer with Studio's live idle/gaze/camera/lighting defaults,
  directed through properties without code.
- Model overrides live on the **resource** (`resource.modelOverrides`, applied
  wherever the revision is used), not on scene layers — matching
  `app/runtime/visual/model-preparation.ts`.
- Narration clips store text/voice/language; the audio itself is prepared in
  Studio or by the app's AI pipeline (`/admin/narration-generate` remains
  available for browser-driven server synthesis).
- Production saves use optimistic concurrency (version checks), so concurrent
  Studio edits are never silently overwritten.

## Architecture

```
AI client (Claude Desktop / Code, mobile)
        │  MCP (stdio)
        ▼
wisnip-mcp-server.js ── wisnip-tools.js (handlers) ── wisnip-guide.js (API reference)
        │                    │
        │                    ├── wisnip-core.js (builders + validators)
        │                    └── wisnip-lint.js (scene/layer code checks)
        │  Supabase Auth (admin/team session)
        ▼
Supabase PostgREST + Storage
        │  studio_save_v2 · studio_load_working · studio_save_resource_v2
        ▼
productions · production_scenes · production_revisions
resources · resource_revisions · wisnip-stage8-media bucket
```

The official Blender MCP server (Blender Lab) remains the recommended way to
create 3D characters; export a GLB and hand it to `wisnip_upload_resource`.

## Files

- `mcp-servers/wisnip-mcp/wisnip-mcp-server.js` — MCP wiring, Supabase
  session management, data service (RPCs, storage uploads)
- `mcp-servers/wisnip-mcp/wisnip-tools.js` — tool definitions and handlers
- `mcp-servers/wisnip-mcp/wisnip-core.js` — dependency-free builders and
  validators mirrored from the app, the generated GLB layer template
- `mcp-servers/wisnip-mcp/wisnip-lint.js` — scene/layer code lint ported from
  the application (esbuild syntax pass + real three.js export verification)
- `mcp-servers/wisnip-mcp/wisnip-guide.js` — authoring guidance served by
  `wisnip_get_authoring_guide`
- `mcp-servers/wisnip-mcp/wisnip-*.test.js` — unit tests (`npm test`; root
  `npm run test:mcp`)
- `mcp-servers/wisnip-mcp/README.md` — setup, auth, tools, deployment
- `app/routes/admin/narration-generate.ts` — browser-admin server-side
  narration synthesis endpoint (separate from MCP)

## Testing status

- 61 unit tests cover document builders/validators, the code lint (valid
  samples plus every rejection rule), tool handler document shapes and guards,
  session-cookie parsing and asset inspection (`npm test` in the MCP folder).
- The stdio protocol was smoke-tested end to end (initialize, tools/list,
  argument validation, clean auth errors).
- A live end-to-end run against a Supabase project requires an admin session
  (see the README's signing-in section).

## Known app-side inconsistency (observed while porting the lint)

The visual sandbox resolves resource imports through the production imports
map, whose keys are `@wisnip/resource/<alias>` (`resource-compiler.ts`,
`sandbox-entry.tsx`), and the app's own content/tests/docs use that prefixed
form. The application's `checkSceneCode` allowlist, however, only contains
the bare alias ids — so the prefixed (runtime-correct) import form would fail
the app's own lint. The MCP lint accepts both forms; the app may warrant a
matching fix.