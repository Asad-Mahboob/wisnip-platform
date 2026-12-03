# Stage 8 setup and verification

## Local worker

Run the standard development or production build from the repository root. The build produces the sandbox and export host bundles under `public/runtime`. Configure `WISNIP_EXPORT_CHROMIUM` with an absolute Chrome or Chromium executable path and `WISNIP_EXPORT_FFMPEG` with an absolute FFmpeg executable path. FFmpeg needs `libx264`, AAC, and `libopus` encoders. Playwright Core drives Chromium and uses its compositor to capture the existing sandboxed preview. The project does not download a browser during npm install.

Use one Node instance for an export session. Job status and ownership are process-local, and MP4s are held in the server temporary directory for 15 minutes after completion. A process crash can leave temporary job directories. The worker accepts one concurrent job per process, caps snapshots at 8 MiB, export dimensions at 4096 × 4096, output at approximately 1 GiB, and output duration at ten minutes. Audio exports are limited to the first ten production minutes so the compressor can render from the beginning and preserve its history. FFmpeg receives each captured frame through a pipe with backpressure. The OfflineAudioContext allocates a bounded mix buffer and sends one second of interleaved PCM at a time to disk for AAC encoding.

## WisnipV2 storage

Review and approve `supabase/migrations/20261203065416_stage8_private_media.sql` before applying it to WisnipV2. It adds one private bucket and super-admin-only read and insert policies. The existing narration bucket still accepts WAV. The new bucket accepts Opus in Ogg for prepared speech and the selected other media formats. The migration grants neither object replacement nor deletion. Storage objects use a SHA-256 filename, and saving a resource or narration creates an immutable resource revision via the existing RPC. If a database write fails after upload, the content-addressed object can be reused on retry. The app has no object deletion or orphan collection workflow.

The database stores the existing version 1 resource and production documents as JSONB. New optional fields are `Resource.authoring`, `Resource.modelOverrides`, narration `preparedKey`, and `ProductionScene.prerender`. The existing RPCs already preserve these fields in the JSON documents and continue to store production scenes separately. Resource archival uses `resources.archived_at`. It hides resources from new insertions while keeping exact historical revisions accessible.

## Resource and production demonstration

Generate the two resource fixtures and a skinned GLB.

```powershell
npx esbuild scripts/stage8-demo.ts --bundle --platform=node --format=esm --outfile=build/stage8-demo.mjs
node build/stage8-demo.mjs
```

1. In **Resources**, import `build/stage8-demo/character.json` and `environment.json` separately. Apply each document and create the resource. Select **Left eye** in the character hierarchy. Change its position or material through the Inspector, drag its translation gizmo, and verify that the component definition reflects the change. Save a revision and reopen it. Repeat with a canopy on the environment.
2. Upload `build/stage8-demo/articulated.glb` as a Model resource. Save it, open its node hierarchy, and inspect the bones, materials, and clips. Change a node transformation or mesh color and save a revision.
3. Copy the full saved resource JSON for the character and environment into two local files. Generate the production fixture with those exact saved revisions.

```powershell
node build/stage8-demo.mjs character-saved.json environment-saved.json
```

4. Create a production in **Productions**, open its Studio, and use **Import production** with `build/stage8-demo/production.json`. The import preserves the production identity assigned by Studio. The two scene programs import independently saved resources by their production aliases. The scene uses two separately articulated instances in the same Three.js scene with animated terrain props, camera tracking, lighting, and shadows.
5. In each scene, select **Guide narration**, choose **Prepare and store narration**, then **Save audio edits**. If generation reports a duration conflict, extend the clip and retry. Save the production, refresh, and prepare playback. The saved Opus asset should load without Kokoro generation. Seek across scenes, switch English and Hinglish subtitles, adjust the mixer, save a named version, and reopen.
6. Export the full production with audio and a subtitle language. Export one complete scene with **No burned-in subtitles**, then use **Attach as scene prerender**. Selecting video playback is a separate action after attaching. Save, reload, seek across the coded and video scenes, and confirm the existing Audio Runtime owns narration and effects while the video is muted. Edit the scene or its pinned resource revisions to make the association stale. Remove the association to restore coded playback.

## Renderer contract and limits

Structured resources store an ordered component list and stable resource-local IDs. Individual definitions are the scoped source for generated groups, meshes, bones, and point lights. The Visual Runtime compiles that definition to a factory returning a Three.js root and a map of component IDs to independent objects. Legacy executable resources retain their original code and import aliases. GLB overrides address nodes by child index paths for the exact model revision. Material color changes clone instance materials, while unmodified geometry and textures remain shared. Animation tracks can drive properties also set by static node overrides.

Visual code can import a saved image, font, or video as a sandbox-local blob URL from its production or dependency alias. A GLB import provides an `instantiate` function and an immutable model reference. Binary bytes pass the existing loader's size and checksum checks before crossing into the sandbox.

Export uses Chromium screenshots after a sandbox render acknowledgement and browser paint, so supported React, SVG, Canvas, and Three.js content is captured together. Authored time and frame values follow the production clock. Wall-clock timers, autonomous CSS animations, and externally driven interactive state do not have deterministic replay. Keep authored export animation tied to provided frame or time values. Preview acknowledges committed frames and does not measure displayed FPS.

The visual iframe retains its opaque origin and script-only sandbox. Export injects the exact local sandbox bundle under a CSP hash and denies browser worker network requests outside the synthetic export host. Validated viewport messages can select a known node or edit local transforms, and stale or missing prerenders fall back to coded rendering. Sandboxing is not a guarantee against resource exhaustion, malicious shaders, browser bugs, or sandbox escape vulnerabilities.

## Automated media verification

```powershell
npm run build:visual
$env:WISNIP_EXPORT_CHROMIUM = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:WISNIP_EXPORT_FFMPEG = (Get-Command ffmpeg).Source
$env:WISNIP_EXPORT_FFPROBE = (Get-Command ffprobe).Source
npx vitest run tests/video-export.test.ts
```

The media test drives a real Chromium instance, probes the encoded metadata, checks frame colors and decoded audio timing, and cancels a second export after a rendered frame. The authenticated Supabase demonstration requires a signed-in administrator and approval of the storage migration.
