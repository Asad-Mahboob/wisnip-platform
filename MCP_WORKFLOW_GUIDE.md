# Wisnip MCP workflow guide

End-to-end guide for AI-driven content creation: model characters in Blender
(optional), bring them into Wisnip over MCP, build a production, and finish in
Studio.

> Setup, authentication and the full tool reference live in
> `mcp-servers/wisnip-mcp/README.md`. This guide assumes the server is
> configured and the AI client is connected.

## Overview

```
┌─────────────────────────────────────────────────────────────┐
│                     AI client (Claude, …)                    │
└─────────────────────────────────────────────────────────────┘
                │                                │
                ▼                                ▼
   ┌──────────────────────┐        ┌──────────────────────────┐
   │  Blender MCP (official,│       │  Wisnip MCP (this repo)   │
   │  Blender Lab add-on)  │       │  mcp-servers/wisnip-mcp   │
   └──────────────────────┘        └──────────────────────────┘
                │                                │
                ▼                                ▼
        Blender 3D creation            Supabase (Wisnip database)
                │                                ▲
                └────── export GLB ──────────────┘
                        (uploaded as a resource)
```

## Part 1: Create a character in Blender (optional)

Use the official Blender MCP server from Blender Lab
(https://www.blender.org/lab/mcp-server/, Blender 5.1+) to model, rig and
animate a character, then export a GLB. Anime-style tips: slightly oversized
head, larger eyes, cel-shaded materials, bold color palettes.

Exact Blender tool names depend on the official add-on; the one output Wisnip
needs is a `.glb` file on disk.

## Part 2: Upload the character to Wisnip

```text
wisnip_upload_resource(
  filePath="C:/models/anime-hero.glb",
  kind="character",
  name="Anime Hero",
  description="Main character with walk cycle",
  tags=["anime", "hero"]
)
→ { "resourceId": "…", "revisionId": "…", "checksum": "…" }
```

The file is validated (magic bytes, size), stored content-addressed in the
private `wisnip-stage8-media` bucket and registered as a resource revision —
the same pipeline the Studio's Resources page uses. Uploads require a
super-admin session.

Keep the `resourceId`; you need it in Part 4. `wisnip_list_resources` shows
everything already in the library.

## Part 3: Create a production

```text
wisnip_create_production(
  title="Anime Adventure",
  description="An anime-style adventure",
  fps=30, width=1920, height=1080, mode="timeline",
  scenes=[
    { "name": "Opening", "durationSeconds": 15 },
    { "name": "The Road", "durationSeconds": 20 }
  ]
)
→ { "productionId": "…", "version": 1, "sceneCount": 2 }
```

Without `scenes` the production starts with one 10-second scene.
`wisnip_add_scene` appends more scenes later. `wisnip_list_productions` and
`wisnip_get_production` inspect what exists.

## Part 4: Place the character in a scene

```text
wisnip_use_resource_in_scene(
  productionId="…",
  sceneId="…",            // scene id or name
  resourceId="…",         // from Part 2
  name="Hero",
  position=[0, 0, 0], rotation=[0, 0, 0], scale=[1, 1, 1]
)
→ { "layerId": "…", "resourceAlias": "anime-hero", "placement": "model" }
```

For a GLB the tool pins the resource's latest revision and adds a layer whose
**generated code** instantiates it (GLB assets are not component references in
the visual runtime, so the layer carries code, not a `resourceRefId`). The
character is visible immediately — standing in the scene, lit, ready to move.
Re-running with the same resource and revision reuses the existing pin and
alias (a readable slug like `anime-hero`).

Native `wisnip-character` resources (authored in Studio / the app's AI) take
the other path: a `resourceRefId` layer with live defaults — idle breathing,
automatic blinks, camera gaze, full shot, studio lighting — directed through
layer properties without any code.

For per-node GLB tweaks (hide a node, recolor, reposition a part):

```text
wisnip_set_resource_model_overrides(
  resourceId="…",
  overrides={ "0": { "visible": true, "color": "#ff6b9d" }, "0/1": { "rotation": [0, 0.3, 0] } }
)
```

Overrides are stored on the resource revision and apply wherever it is used.

## Part 4b: Choreograph the scene (make the character move)

Read the API reference first — it is the same guidance the app's AI receives:

```text
wisnip_get_authoring_guide(topic="glb-models")   // or "characters", "contract", "authoring"
```

Then write the layer's code (linted against the app's own static checks before
saving — sandbox imports, deterministic frame/time motion, real three.js r187
APIs, renderer lifecycle):

```text
wisnip_set_layer_code(
  productionId="…",
  sceneId="…",
  layerId="…",             // from Part 4
  source=<a React component that drives the model>
)
```

The essential patterns for a Blender-rigged GLB:

```js
import { instantiateModel } from "@wisnip/models";

const model = instantiateModel("anime-hero");   // the alias from Part 4
scene.add(model.root);

// per frame:
model.sampleAnimation("Walk", time);            // a clip baked into your GLB
model.setBoneRotation("Head", 0, Math.sin(time) * 0.2, 0);   // procedural posing
```

The clip names come from the actions you exported from Blender. Whole-body
movement is a matter of transforming `model.root` (or the generated layer's
`group`) as a pure function of `time`; cameras, lights and overlays are
ordinary three.js built once per size and rendered per frame.

For native characters, prefer code-free direction instead:
`wisnip_set_layer_properties` with `performance` (base clip, layered clips,
expressions, gaze, dialogue with visemes, blink), `camera` shots and
`lighting` presets — the guide's "characters" topic lists the full vocabulary
(clips, joints, face channels, shots).

Scene-level code (multi-character staging, environments, effects) goes through
`wisnip_set_scene_code` with the same contract.

## Part 5: Add narration

```text
wisnip_add_narration(
  productionId="…",
  sceneId="…",
  text="Our hero begins their journey…",
  voice="af_heart",     // af_*/am_*/bf_*/bm_* English, hf_*/hm_* Hindi
  startFrame=30
)
→ { "clipId": "…" }
```

The clip stores text, voice and language. The audio is synthesized when the
clip is prepared — in Studio (browser Kokoro worker) or by the app's AI
pipeline — which pins the prepared audio as a resource. The app also exposes
`POST /admin/narration-generate` for server-side synthesis from an
authenticated browser session.

## Part 6: Finish in Studio

Open **Admin → Studio**, open the production and:

1. Review the rendered frames of the MCP-authored choreography (or let the
   app's Unified AI refine it — it has a much larger toolset than MCP),
2. Prepare the narration audio and sync timing,
3. **Save as version** to record a revision, then publish it from the
   catalogue workflow (see `STAGE9.md`).

## Mobile / remote use

The MCP server is a plain Node program with outbound access to Supabase only.
Run it wherever your MCP client runs, or host it behind an MCP gateway with
credentials in secret storage. Never commit `.session.json` or refresh tokens.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY … required` | Set them in the client's `env` block or `mcp-servers/wisnip-mcp/.env`. |
| `No Supabase credentials found` | Provide a refresh token, session cookie, email/password or access token (see README). |
| `… has no Wisnip admin or team role` | Grant the account a role in Admin → Users/Team, then restart the server. |
| `Upload failed … super-admin` | Storage uploads require super admin; team roles can still edit productions. |
| `Save conflict: reload production before saving` | The working draft changed since it was loaded (e.g. Studio had it open). Retry; the server reloads on the next call. |
| `Unsupported file extension` | The bucket accepts glb, png, jpg, jpeg, webp, ktx2, wav, mp3, ogg, woff2, ttf, mp4 only. Blender exports must also avoid Draco/meshopt compression and KTX2/basis textures. |
| `Scene code problems: …` on a code save | The lint rejected the code — fix the named issue (invented three.js class, wall-clock time, disallowed import, renderer in a per-frame effect…) and re-save. Call `wisnip_get_authoring_guide` first next time. |
| Character stands still in playback | GLB motion comes from the layer's code: choreograph it with `wisnip_set_layer_code` (`sampleAnimation` with your exported clip names). Native characters animate from layer properties. |
| Session expired errors after hours | Provide a `SUPABASE_REFRESH_TOKEN` (auto-refreshes) instead of a short-lived access token. |

## Related

- `mcp-servers/wisnip-mcp/README.md` — setup and tool reference
- `MCP_IMPLEMENTATION_SUMMARY.md` — architecture and design notes
- Official Blender MCP: https://www.blender.org/lab/mcp-server/
- Kokoro TTS: https://github.com/hexgrad/kokoro