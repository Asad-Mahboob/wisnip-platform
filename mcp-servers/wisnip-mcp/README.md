# Wisnip MCP server

An MCP (Model Context Protocol) server over stdio that lets AI clients — Claude
Desktop, Claude Code, mobile assistants — create content directly in Wisnip:
upload characters and assets, create productions, add scenes, place resources
in scenes, set GLB node overrides and add narration clips.

Everything goes through the **same database RPCs the app's Studio uses**
(`studio_save_v2`, `studio_load_working`, `studio_save_resource_v2`, …) with
documents validated against the application's schemas, so anything created
here is indistinguishable from Studio-authored content and opens correctly in
the admin UI.

## Requirements

- Node.js 20+
- A Supabase project with the Wisnip migrations applied
- A Wisnip account with a **super-admin** or **team role** (creator/editor).
  Every write is enforced by the database's own permission functions; the
  publishable key alone can do nothing.

## Setup

```bash
cd mcp-servers/wisnip-mcp
npm install
```

Configuration comes from the environment, or from a `.env` file in this folder
(`SUPABASE_URL=…`, etc.). Required in all cases:

```env
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_...   # or SUPABASE_KEY / SUPABASE_ANON_KEY
```

### Signing in (one of the following, in order of precedence)

1. **`SUPABASE_REFRESH_TOKEN`** — long-lived, refreshed automatically. Best option.
2. **`SUPABASE_EMAIL` + `SUPABASE_PASSWORD`** — requires email/password auth to
   be enabled in the Supabase project.
3. **`SUPABASE_SESSION_COOKIE`** — the value of the `sb-<project-ref>-auth-token`
   cookie from a browser signed into the app (DevTools → Application → Cookies).
   Plain, `base64-`-prefixed and chunked cookie formats are all parsed.
4. **`SUPABASE_ACCESS_TOKEN`** — short-lived (~1 hour), no auto-refresh.
5. **Persisted session** — after any successful sign-in the session is saved to
   `.session.json` next to this server (gitignored) and reused, including
   automatic refresh, until it is revoked.

On startup the server verifies the session and checks that the account has a
Wisnip admin or team role; tool calls report a clear error if not.

> **Security:** the session file and any refresh token grant full admin access
> to your Wisnip database. Keep them out of version control (already gitignored)
> and treat them like passwords. Never use a service-role key here.

## Claude Desktop / Claude Code configuration

```json
{
  "mcpServers": {
    "wisnip": {
      "command": "node",
      "args": ["C:/path/to/wisnip-starter/mcp-servers/wisnip-mcp/wisnip-mcp-server.js"],
      "env": {
        "SUPABASE_URL": "https://your-project.supabase.co",
        "SUPABASE_PUBLISHABLE_KEY": "sb_publishable_...",
        "SUPABASE_REFRESH_TOKEN": "your-refresh-token"
      }
    }
  }
}
```

Alternatively, omit the credential variables and put them in
`mcp-servers/wisnip-mcp/.env`.

## Tools

| Tool | What it does |
| --- | --- |
| `wisnip_get_authoring_guide` | The runtime API reference (scene-code contract, GLB model animation, character performance vocabulary, workflow). **Call before writing code.** |
| `wisnip_upload_resource` | Uploads a local file (glb, png, jpg, jpeg, webp, ktx2, wav, mp3, ogg, woff2, ttf, mp4) to the private `wisnip-stage8-media` bucket, content-addressed by sha256, and registers a resource revision. |
| `wisnip_list_resources` | Lists resources and their latest revision (super admin). Filter by `kind`. |
| `wisnip_create_production` | Creates a production working draft (title, fps, size, mode, optional scene list). |
| `wisnip_list_productions` | Lists productions with mode, scene count, version and published state (super admin). |
| `wisnip_get_production` | Returns a structured summary of a production's working draft. |
| `wisnip_add_scene` | Appends a scene to the working draft. |
| `wisnip_use_resource_in_scene` | Places a GLB model or native character resource in a scene. GLBs get a generated **animation-ready code layer** (`instantiateModel` + `sampleAnimation` hooks); characters get a live idle/gaze/camera/lighting layer. |
| `wisnip_set_scene_code` | Writes scene code (a React component), linted with the application's static checks before saving. |
| `wisnip_set_layer_code` | Writes one layer's code — the choreography tool for placed GLB models. |
| `wisnip_set_layer_properties` | Replaces a layer's properties — code-free character direction (performance, camera shots, lighting). |
| `wisnip_set_resource_model_overrides` | Sets per-node GLB overrides (position, rotation, scale, visible, color) as a new resource revision. |
| `wisnip_add_narration` | Adds a narration clip (text, voice, language, timing) to a scene; the audio is prepared in Studio or by the app's AI pipeline. |

### Choreography and linting

Scene and layer code is held to the application's own static checks before it
is saved (ported from `app/ai/tools/scene-code.server.ts`): a default-exported
React component, sandbox imports only (`react`, `three`, `@wisnip/*` and the
production's `@wisnip/resource/<alias>` pins), deterministic frame/time-derived
motion, real three.js r187 classes and methods (verified against the actual
exports), no wall-clock/timers/network/eval, and a renderer created once per
size. Broken code is rejected with actionable messages instead of reaching the
database.

Production edits use optimistic concurrency: a save fails if the working draft
changed since it was loaded, so concurrent Studio edits are never silently
overwritten.

## Typical flow

```text
wisnip_get_authoring_guide(topic="glb-models")        # learn the API first

wisnip_upload_resource(filePath="hero.glb", kind="character", name="Hero")
  → { resourceId, revisionId }

wisnip_create_production(title="Anime Adventure", scenes=[{ name: "Opening", durationSeconds: 15 }])
  → { productionId }

wisnip_use_resource_in_scene(productionId, sceneId, resourceId, position=[0,0,0])
  → { layerId, resourceAlias }                        # layer carries animation-ready code

wisnip_set_layer_code(productionId, sceneId, layerId, source=<choreography>)
  → linted, saved                                     # sampleAnimation("Walk", time), bone poses, camera

wisnip_add_narration(productionId, sceneId, text="Our hero begins…", voice="af_heart")
  → { clipId }
```

Then open the production in Studio to prepare the narration audio, review the
rendered frames and publish a revision.

## Tests

```bash
npm test   # unit tests: document builders/validators, code lint, tool handlers, cookie parsing, asset inspection
```

## Deployment (remote/mobile use)

The server is a plain Node program; run it wherever your MCP client runs, or
host it behind an MCP gateway. It needs outbound access to your Supabase
project only. If you deploy it, provide credentials through the host's secret
storage (environment variables) and never commit `.session.json`.

## Notes and limits

- Storage uploads require a **super-admin** session (the bucket policy allows
  super admins only); team-role accounts can still create and edit
  productions.
- `gltf`, `hdr` and `exr` files are rejected: the private bucket policy only
  accepts the twelve extensions listed above. Blender GLB exports must also
  avoid Draco/meshopt compression and KTX2/basis textures (the runtime rejects
  those GLB extensions) and stay under 64 MiB.
- Narration clips store text/voice/language; synthesis happens in Studio or in
  the app's AI pipeline, which pins the prepared audio as a resource.
- GLB layers are code-driven: a placed model is visible immediately, but its
  motion comes from the layer's code (`wisnip_set_layer_code`). Native
  `wisnip-character` resources animate through layer properties without code.
- Character/animation *documents* (wisnip-character, wisnip-animation) are
  authored in Studio or the app's AI; MCP places existing ones.
- The app's own **Unified AI** (admin → AI) offers a much larger toolset for
  authoring; this MCP server is the bridge for external AI clients.