# Wisnip platform readiness

Review base `1177e9e` (Home publication efficiency merged after Home discovery, Journey viewing and programmable character work). Local branch `refine/platform-final-readiness`. Main and origin/main were even at checkout. Existing worktrees and stashes retained.

## A. Decision

**Begin a supervised cinematic pilot. Hold broad launch and a long production commitment.** A small team can author original meshes and shaders, animate them on a reusable rig, run interactive scenes and export frames. The unresolved question is how much of a finished shot will survive the lowest supported device, repeated edits and delivery. A short rendered character test cannot establish sustained two-character performance, subtle acting, reliable contacts or shot continuity.

## B. System map and audit boundaries

Paths below are relative to app unless prefixed with tests, scripts or supabase. The source map describes reviewed control paths. Browser and test evidence is called out separately. See [measurements](MEASUREMENTS.md) for sample sizes, exceptions and screenshots.

* React Router defines public and staff layouts in routes.ts. Server loaders use request sessions, public catalogue snapshots and revision pins. The public layout coordinates navigation, account context, intent preloads, delayed skeletons and route recovery. Public metadata and crawler routes are separate from authenticated UI.
* Studio edits production documents. Resources have typed parameters, dependencies and revisions. Validation and publication are different steps. Publishing a Studio revision does not repoint a public catalogue snapshot. The server resolves pinned assets and prepares playback data. ProductionRuntime coordinates a clock, current scenes, interaction barriers, subtitle state, audio and visual readiness. VisualPreview communicates with an isolated iframe. The character extension is requested by module reference. Export has its own frame capture and offline audio path.
* Assistants run as durable jobs through a model gateway, checkpointed graph, skills, tool registry and review/approval paths. A job can inspect rendered results. It still needs an authorized operator, reference designs and acceptance criteria.

### Public surfaces

| Surface under routes/public unless specified | Review and residual risk |
|---|---|
| routes/home.tsx, home-history, artwork | Catalogue summaries, revision durations, private variants and local guest progress. Existing Home browser fixture separates parent artwork from episode progress and navigation. An uncached image still needs publication authorization. Unknown duration should keep a timestamp without a guessed percentage. |
| flow, flow-page, flow-history | Paginated discovery, playback slots and intent-sensitive preparation. tests/flow-browser covers touch, keyboard, captions and player layout. Check feed churn and memory on physical phones. |
| journeys, journey | Listing and detail have different costs. The detail loader also prepares transcript/SEO and related data. The hero starts playback in place. Exercise saved offsets, episodes, captions and playback recovery independently. Historical [Journey measurements](../journey-followup.md) supersede speculative prefetch timings. |
| library, library-entry | Bounded page plus lookahead, summary projections and delayed search placeholders. Search requests use noindex. A definition preview can legitimately require a runtime. No reason to subscribe the listing to an unused modal action. |
| taxonomy, clusters | Subject/topic hubs depend on catalogue visibility. Verify real slug coverage in the target catalogue. Clusters are intentionally disabled in public/features.ts. Preserve routes, media checks, moderation and migrations. |
| profile, settings, notifications, sign-in, routes/login and callback | Guest gating, personal data, preferences and account transitions need distinct checks. Local policy and notification store tests cover parts of this boundary. Live identity redirects, email delivery and multi-device reconciliation remain unverified. |
| information, layout, robots, sitemap | About, Contact, Privacy and Terms share the information component. Inspect keyboard navigation and contrast with real devices before launch. SEO unit tests and local head tags cannot prove indexing, valid external canonical host configuration or content quality. |

### Admin and AI

| Area | Evidence and operational assessment |
|---|---|
| Production Studio, production review and catalogue | routes/admin/studio-api.ts guards origin and separates edit/publish. tests/studio-document, studio-json-authoring, studio-resource-commands and studio-narration-commands exercise shared document mutations. Keep visual, code and split workflows. Catalogue preview and Studio preview answer different revision questions. Verify rollback with a staging editor. |
| Resources, character, animation, environments, models | components/admin/resource-preview.tsx and character-workspace.tsx have different lifecycles. The character inspector uses native controls while code and model previews need an executable host. Reusing dependencies matters more than merging these interfaces. Inspect model and audio memory with real assets. |
| Visual, audio, narration, production, model and resource tests | The standalone routes isolate faults outside Studio. Keep them for diagnosis. Local export and playback tests exercise underlying services. No exhaustive manual pass through every tester or every saved user configuration. |
| Team, users, moderation, audit, analytics, configuration, announcements, database, system | routes/admin/layout.tsx requires production staff. Individual loaders/actions and database permissions remain necessary. tests/database-migrations and team-permissions check authority, last administrator, config, audit and ownership. Dashboard accuracy, moderation throughput, analytics attribution and operational recovery require staging evidence. |
| Assistant, skills, standards | Lazy panel, workspace IDs, conversation messages, pinned skill selection, creative guidance, model capabilities, constrained tool specs and checkpoints. ai/tools/registry.ts distinguishes change, administration and publication scope. Sensitive and destructive tools require approval. Keep validation, resource pins and human review even for persuasive generated output. |
| Reliability and cost | ai/graphs/assistant.server.ts requests up to 24,576 output tokens or 32,768 on nudged calls. These are ceilings. A direct invocation used the graph default recursion limit of 25. jobs/assistant-executor.server.ts sets a larger bound with independent job budgets. Repeated silence could consume that budget. A model may still invent anatomy, weak staging or incorrect code. Benchmark real provider token usage, tool latency and revision conflict recovery on approved jobs before relying on autonomous production. |

### Data, isolation and operations

* supabase/migrations and tests/database-migrations cover owner policies, super-admin AI isolation, job leases, immutable job identity, draft reuse, publication and revision history. The Home migration revokes public access to internal running times, grants the filtered summary function to guests and members and limits history claiming to authenticated users. Ownership, revision visibility and current publication must be checked server-side regardless of browser state.
* routes/public/artwork.ts checks the current publication and version before consulting the 32-entry process cache. Private browser caching allows an already delivered copy to remain visible for up to an hour. Old originals and pins can still have legitimate references. Do not promote these responses to shared public cache without a revocation design. Serverless cold instances may repeat storage reads. Conversion belongs to publication.
* lib/admin.server.ts, lib/request-origin.server.ts and the API routes separate session capability from mutation origin. Keep provider credentials, signed URLs and access tokens out of public bundles and benchmark attachments. No live secret rotation, destructive SQL, provider calls or production policy changes were performed. Verify deployment environment separation, rate ceilings, backup restoration and public/authenticated cache headers on staging. No comprehensive penetration test or production query-plan evidence.
* runtime/visual/visual-preview.tsx uses an allow-scripts iframe. sandbox-document.ts starts from deny-by-default CSP, limits connections to blob/data and permits code evaluation for the programmable contract. Code validation cannot bound GPU work, prevent all memory pressure or guarantee determinism. Require review of authored code and shaders. Retain source, message and revision checks. Do not add unrestricted imports or same-origin privileges.
* Catalogue lookahead, revision keys and bounded artwork caching reduce document reads. RPC counts are HTTP calls. They cannot establish internal SQL cost, index selectivity or Vercel billing. Before scale-up, inspect representative plans for publication lookups, visible episode totals, history joins and feed pagination with realistic cardinality. No speculative indexes or schema changes.

## C. Cinematic capability matrix

**1** implemented and verified for the named case. **2** implemented with important coverage gaps. **3** achievable via programmable code, requiring author work. **4** partial or constrained. **5** no dedicated capability identified. Test names below refer to tests/*.test.ts. A mechanism passing a test does not certify the aesthetic result.

| Capability | Class | Mechanism, evidence and boundary |
|---|---|---|
| SVG, Canvas, Three.js and raw WebGL | 1 | runtime/visual/sandbox-entry.tsx, visual-transport and mixed playback benchmark. Author code must use host time for scrubbing. |
| Executable modules and dependencies | 1 | visual/compiler.ts, resource-compiler.ts, extensions.ts, resources/registry.ts, visual-resources and resource-preparation. Pinned imports and a bounded module surface. |
| Shader compilation and material control | 2 | visual/shader-warmup.ts extracts a limited set of programs. Dynamically constructed shaders can still compile on first use. Custom ShaderMaterial and toon maps are viable. Validate driver-specific cost. |
| Native body, joints and original sculpt | 1 | character/definition.ts, runtime/character/programmable.ts and procedural.ts. programmable-character covers High sculpt topology, parameter substitution, skin weights, bad bind data and factory cleanup. |
| Model rigs | 1 | visual/model-manager.ts and model-manager test cover real GLB, independent skeletons, shared geometry, deformed vertices, override isolation, embedded animation, backward seek and release. Mapping an arbitrary production rig correctly still needs artist input. |
| Clip editing, playback and blends | 1 | character/clips.ts, joints.ts and performance.ts support joint masks, layer weights and fades. character-core and character-runtime cover sampled motion. No assurance of natural transitions between unrelated takes. |
| Eyes, gaze, face, morph targets | 1 | character/face.ts, instance.ts, programmable.ts. Face channels drive named morphs and callbacks. The sculpt must supply appropriate geometry and correctives for close-ups. |
| Lip synchronization | 2 | character/visemes.ts and sampleDialogue, narration timing and authored shapes. Verify phoneme timing and mouth asymmetry against real multilingual performances. |
| IK, attachments and props | 4 | runtime/character/ik.ts, reach and attach support limb targets and joint-relative placement. Coordinated grips, foot plants and release handoffs require animation work. |
| Hair and clothing | 4 | secondary.ts and configurable chains supply repeatable secondary motion. Locks, cloth panels and silhouette are programmable. No general collision-aware garment simulation verified. |
| Character interaction and combat | 3 | Multiple independent instances, shared clock, targets, keyframes and authored contact poses. No demonstrated contact solver across actors or fight editor. |
| Detailed environment, camera, lights, shadows | 3 | Three scenes, GLB instances, shared code resources, camera paths and custom materials. Stage lighting is preview support. Validate actual shot exposure, shadow resolution and clipping independently. |
| Particles, atmosphere, volumetrics | 3 | Author shaders, instancing and quality-aware effects. Particle scale and shadow size are available in performance/quality-controller.ts. Authors must honor the budget. Fill rate and transparency ordering remain constraints. |
| Stylized face shadows and outlines | 2 | runtime/character/materials.ts and instance.ts plus custom shaders. Native presets and authored materials need separate light tests, especially on moving faces. |
| Post-processing, compositing | 3 | Author render targets and passes inside a renderer or compose visual layers. Mixed fixture exercises layers. No evidence of shared depth or a color-managed multipass workflow across independent canvases. |
| Finger-level native rig, automatic skinning and universal retargeting | 5 | No general native solution found. The existing hierarchy is finite. Author detail with morphs or local procedural controls, or animate an imported rig separately. |
| Music, mixing and narration | 2 | runtime/audio/{mixer,scheduler,buffer-cache,composition,synthesis,procedural-renderer}. audio-runtime and audio-cold-start cover scheduling and preparation. Real narration synthesis, sustained drift and perceptual mix across devices need listening tests. |
| Interactive timeline, conditional paths | 1 | production/interaction.ts, runtime/interaction and production-runtime.ts. interactive-timeline tests validate typed writes, blocking, redirects and incompatible saved sessions. Branch coverage depends on each authored graph. |
| Scene readiness, preparation, seeking | 1 | production-runtime.ts, visual transport and scene-window, runtime-readiness, public-playback-loading tests. First acknowledgment, time advance and audible output are different milestones. |
| LOD and resolution | 1 | runtime/performance/quality-controller.ts, visual/resolution.ts, character/stage.tsx and quality-controller, visual-resolution tests. Geometry LOD and drawing buffer scale are independent. Custom modules can ignore quality. |
| Resource lifetime | 2 | resource-ownership, programmable-character, model-manager and scene-window cover controlled ownership. Textures outside observed material fields, render targets and callbacks need explicit ownership. A dropped JS reference is insufficient evidence of VRAM reclamation. |
| Export | 2 | export/render.server.ts, offline-audio.ts, image-export.server.ts, video-export and subtitle-export. Short synchronized MP4 is a smoke test. Long jobs, farm capacity, nonlinear path choice and color parity remain unqualified. |

## D. Anime readiness

**Yes, for authored shots within measured budgets.** The programmable factory can supply arbitrary topology, fitted clothing, spline hair, custom eyes, weighted meshes, morphs and materials. Bind pivots can change while joint identities stay compatible. The synchronous factory adds objects in joint or bind space. Skinned meshes must be direct bind-space additions. Updates receive sampled time and face state. See [geometry contract](../programmable-characters.md). A new sculpt does not require a new animation engine.

* Engine limits include finite joint conventions, constrained imports, isolated rendering surfaces and lack of general simulation or contact solving. Keep the sandbox. Consider extending joint controls only after demonstrating an impossible shot.
* Workflow limits include hand-authored weights, expression mappings, cuts, contact alignment, corrective poses, material matching and shot-to-shot review. A programmable effect still requires someone to implement, budget and maintain it.
* Performance limits include shader stalls, transparent overdraw, decoded texture memory, draw submission, audio startup and heat. Historical [Haru trials](../haru-verification.md) held 30 FPS for one custom actor at High with 102,888 asset triangles and 26 stage calls. GPU p95 reached 12.29 ms. That leaves unknown room for a second character, environment and effects. Lower LOD alone cannot solve fragment cost.
* AI can assist with source generation, parameter edits, validation and rendered iteration. A capable graph does not establish coherent acting or consistent output from a particular model. The quality of reference sheets, animation direction, sound, lighting, staging and editorial review is an artistic production constraint.
* Pilot acceptance should include a dialogue close-up, two-person prop exchange, fast movement and a continuous moving-camera cut in a lit environment. Compare exported frames to browser samples at identical times, including after backwards seek. Check seams, face shadows, secondary motion, audio sync, sustained frame pacing, context count and memory after repeated exit on a real budget handset. Defer any new compositor, physics or rig system until this test isolates a specific obstacle.

## E. Maturity scores

Engineering judgment, independent of Lighthouse. A 3 indicates isolated primitives, 5 a functional but weakly evidenced workflow, 7 repeatable integration evidence, 9 sustained real-device and operating evidence and 10 a demonstrated target at production scale. Half points indicate uneven coverage. No weighted average can substitute for a release gate.

| Area | /10 | Reason |
|---|---:|---|
| Public platform | 7 | Responsive Home parity, real playback and guest route smoke. Authenticated and assistive-technology gaps. |
| Admin infrastructure | 6.5 | Role and policy tests, resource workspace evidence. Limited live operational coverage. |
| Production Studio | 7 | Document, command, preview and revision tests. Complex collaboration still unproven. |
| Visual engine | 7 | Multiple backends, sandbox and readiness signals. Variable GPU and compile cost. |
| Character infrastructure | 7.5 | Original sculpt on native rig, GLB and lifecycle tests. Rig transfer is manual. |
| Animation | 6.5 | Blends, gaze, IK and seek. Limited multi-actor contact evidence. |
| Environment | 5.5 | Models and executable scenes. No dense production-set stress qualification. |
| Cinematic rendering | 6 | Programmable lights and shaders, limited color and compositing parity evidence. |
| Audio | 6.5 | Real scheduling, mix and export. Startup and long-session sync remain risks. |
| Interactive timeline | 7 | Typed state, checkpoints and restore tests. Needs production path coverage. |
| AI | 6 | Tool controls and failure recovery, no current live model quality or cost benchmark. |
| Database | 7 | Revision and policy fixtures, deployment and large-scale plans outstanding. |
| Security | 6.5 | Origin, capability and sandbox boundaries. Resource exhaustion and live controls require review. |
| Performance | 6.5 | Lean discovery and bounded loading. Variable startup tail and unqualified mobile GPU. |
| Scalability | 5 | Cache and pagination design present. No concurrency, egress or fleet measurements. |
| Maintainability | 6.5 | Strong regression surface. Multiple execution paths, generated code and stale test selectors add cost. |
| Production readiness | 6 | Suitable for controlled production trials. Launch evidence incomplete. |

## F. Changes and removals

1. Bound consecutive tool-free whitespace or empty answers in ai/graphs/assistant.server.ts. Two corrective retries then the existing explanatory fallback. Progress, including a tool call with empty text, resets the streak. Preserve the separate total nudge counter, larger continuation allowance, approval and budget rules. Older checkpoints without the field start at zero. tests/ai-refinement.test.ts asserts exactly three calls, two retry events and recovery across a six-call tool sequence.
2. The stricter TypeScript pass exposed seven unused declarations. Removed type-only ToolRisk and Production imports, the unused Admin Status import, Library's unused context subscription, ShelfHeader and its only CSS hooks, the unused hairWeights closure, and storage of the first-token timeout as an instance field. The constructor still arms the timer. The active chain selection, bind weights and topology are unchanged. Regenerated the checked-in character runtime with the normal prebuild. Only the generated extension changed among tracked runtime outputs.
3. scripts/bench/public-playback.mjs used a removed watch-cover selector and a deep link. Use a direct detail visit, wait for player diagnostics and click the current accessible Watch now button. This changes benchmark entry semantics. Avoid comparing its startup times to automatic deep links.
4. No package, historical migration, public route, generated runtime contract or experimental cinematic feature was removed. A compiler scan cannot prove an entire dependency unused in server scripts, CSS, workers or sandbox aliases. Retain the standalone testing routes and model path. Historical reports describe their own revisions. In particular use [Home publication](../home-publication.md) over the offline-duration and session-only notes in Home discovery, and [Journey follow-up](../journey-followup.md) over the earlier startup experiment.

## G–H. Priorities and release sequence

* **P0** No confirmed critical blocker for a supervised local pilot. This rating excludes unaudited live infrastructure.
* **P1 before broad release** Qualify the pilot on budget hardware under sustained load. Verify staging authentication, roles, private media, migration parity, publication and rollback. Investigate intermittent poster availability and startup tails with request-level traces. Inspect production-shaped database plans and serverless telemetry under load. Check caption, keyboard, reduced-motion and screen-reader usability in context.
* **P2** Track per-shot budgets, cold shader and audio costs, context lifetime and cut continuity. Add stable evidence for account migration, author preview versus export parity, long narration, model call costs and recovery after an interrupted edit. Review React Router future-flag and build warnings separately.
* **P3** Consider richer retargeting, contact constraints or shared compositing only if the pilot demonstrates a recurring need. Preserve code authorship as the escape hatch.

**Release** No new migration, backfill, dependency or environment variable. Verify prerequisites of the merged [Home rollout](../home-publication.md) separately. Build with the pinned install and npm run build so the extension and hashed assets agree. Drain or complete active assistant jobs before swapping versions. On staging smoke-test a read-only assistant turn, mock silence, character insert, guest resume and private artwork. Roll back application and matching static assets together, retaining previous hashed assets for open clients. No schema rollback required. No deployment or remote branch update performed.

## Final assessment by production task

These grades describe the strongest evidence for the **specific task**. Implemented means a code path exists. Experimental means repeatable local fixture or viewer evidence. Partial means important parts still require custom work. Missing means no dedicated facility identified. Production-proven would require sustained delivery evidence on the intended fleet and a representative finished production. **None of the following end-to-end tasks meets that last standard yet.** Playing a published film locally verifies compatibility with that release.

| Task | Demonstrated level | Gap to a production shot |
|---|---|---|
| Original anatomy, weights and deformation | Experimental | Custom Haru and GLB fixtures. Need joint extremes, corrective shapes and close-up approval. Automatic skinning missing. |
| Expressions, gaze and lip sync | Experimental | Same-time face comparisons. Emotional acting and close dialogue remain partial. Validate timing and expression beats by listening. |
| Character animation and choreography | Experimental single actor, partial ensemble | Native clips, IK and props work in isolation. Shared contact, fighting and complex hand acting need authored tests. |
| Environment, lighting, atmospheric effects | Implemented model and material primitives, partial environment workflow | Physical and standard materials rendered. Dense sets, layered transparency, volumetrics and sustained shadow cost unqualified. |
| Cinematography and composition | Implemented programmable cameras, experimental layer composition | Mixed scenes cut successfully. Consistent lens, blocking and camera direction across cuts require pilot footage. |
| Toon shading and post effects | Experimental toon rendering, partial post pipeline | Hand-built toon maps and outlines. Dedicated shared color-managed compositor missing. |
| Narration, dialogue, scores and sound design | Experimental | Decoded narration, score preparation and output signal. No fresh neural synthesis, listening panel or feature-length mix. |
| Branching narrative | Experimental | Checkpoint, redirect and restore tests. Complete authored story-path QA remains manual. |
| Reuse and scale | Experimental revision reuse, partial capacity evidence | Shared geometry, revision pins and lazy resources. No large asset library load simulation. |
| Mobile graphics, memory and stability | Partial | Throttling and disposal assertions. Physical device VRAM, context loss recovery during a film and thermal limits unknown. |
| Studio and AI production | Experimental Studio, partial AI | Mock staff insertion and bounded silence recovery. Live provider costs, long creative workflows and artistic consistency unverified. |
| Determinism and export | Experimental | Repeated pose seek, GLB sampling and short MP4. Arbitrary user code may read wall time or randomness. No deterministic guarantee for all scripts or long exports. |

**Merge recommendation** Approve the scoped reliability, cleanup and benchmark corrections after review. No new runtime regression identified. The shader tail is a real delivery risk independent of the AI fix. Start serious work with a bounded sequence and measured art budgets. Require pilot sign-off before committing to a series or building new infrastructure.
