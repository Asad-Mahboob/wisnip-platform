# Programmable geometry for native characters

A version 1 `wisnip-character` can delegate its appearance to a pinned Three.js module. The same CharacterInstance still samples clips, composes poses, solves gaze and limb IK, evaluates facial channels, places attachments and simulates secondary motion. Remove the optional `geometry` property to use the existing procedural meshes. Native Haru and Mirei use this original path. No database migration is required.

## Authoring and insertion

1. Create a visual code resource of kind `module`. Use [Haru's sculpt](../content/characters/haru-sculpt.js) as a working example. Set the entry point to the factory export, usually `default`. Keep code in the module. The character document contains no executable strings.
2. Pin that module in the **resource** dependencies array. Inside **source.data**, set geometry.dependency to its alias. Retain the procedural rig and the existing v1 sections. The palette, face, clothing and hair preset fields remain valid metadata and binding targets. The module can ignore all of them and make its own surfaces.
3. Use the Resource Workspace Data editor for character fields, the resource document for pins and the module editor for source. For AI authoring, call `create_code_resource`, then `create_character_resource` with the resulting dependency entry. Pass the full dependency array if replacing pins. Saving module edits alone leaves previous character revisions unchanged.
4. In Studio select the character revision in Resource Library and choose Add visual. The stage receives resolved production parameters. Scene code can import the default Stage or named `create` from `@wisnip/resource/<reference>`. Call `create({parameters, quality, clips, seed})` for an imperative instance. Pass parameter values explicitly for imperative construction. The bound exports load the factory and animation dependencies. Raw `createCharacter(document, options)` requires `options.geometry` to be the already loaded function. `bindStage(document, clips, geometry)` supports the same injection.

The complete examples are [native Haru](../content/characters/haru.resource.json) and [Custom Haru](../content/characters/haru-custom.resource.json). The verification script packages the readable JS as `haru-sculpt.resource.json` at the fixture IDs. In a real library substitute the actual module ID and revision returned by the save. Avoid overwriting an existing character. The custom example has its own identity and copies Haru's look-around animation. The reference sculpt is derived from the supplied custom code revision `8e2f553c-22d4-40a0-b5a7-63c84009885b`.

## Document fields

```json
{
  "geometry": {
    "dependency": "sculpt",
    "joints": { "head": [0, 1.45, 0] },
    "head": { "center": [0, 1.58, 0], "radius": 0.15 },
    "faceChannels": ["smile", "mouthOpen", "blinkLeft", "blinkRight"],
    "chains": [{
      "name": "strand", "kind": "hair", "parent": "head",
      "points": [[0, 1.67, -0.09], [0, 1.5, -0.14], [0, 1.37, -0.16]]
    }]
  }
}
```

Only dependency is required within geometry. Use an identifier of up to 64 letters, digits or underscores starting with a letter or underscore. The dependency must resolve to a non-audio code module. Bindings cannot replace geometry fields. Use parameters for additional shape controls. Workspace previews pass unbound parameter defaults and use current document values for bound properties.

All points use absolute bind-space metres, each coordinate between −10 and 10. Y points up, +Z faces the camera and +X is character left. Bind rotations are identity. Optional joint overrides replace individual pivots from the native body proportions. Adjacent pivots must differ. Preserve the [19 semantic joint names, parent hierarchy and rotation limits](../app/character/joints.ts). Body height still controls general framing and attachment and IK offset scaling. Match it to the art. Changing height alone does not rescale explicit pivots or chain points. The optional head sphere controls framing and gaze, with radius 0.001–10 m.

Declare up to 24 hair or cloth chains. Choose unique names starting with a letter, followed by letters, digits, underscores or hyphens, at most 48 characters. Use 2–9 points with nonzero adjacent distances. Bind meshes to `strand:0`, `strand:1` and so on. The final point is a tail. The native secondary settings apply. This contract supplies no custom collision spheres. Use a performance for deterministic windowed springs. Imperative secondary motion without a performance retains its existing stateful behaviour.

## Factory lifecycle

```js
import * as T from "three";
export default function sculpt({document, parameters, quality, index, position, add, own}) {
  const g = new T.SphereGeometry(.1, quality === "high" ? 32 : 16, 12);
  g.translate(...position("head").toArray());
  const indices = [], weights = [];
  for (let i = 0; i < g.attributes.position.count; i++) {
    indices.push(index("head"), index("neck"), 0, 0);
    weights.push(.95, .05, 0, 0);
  }
  g.setAttribute("skinIndex", new T.Uint16BufferAttribute(indices, 4));
  g.setAttribute("skinWeight", new T.Float32BufferAttribute(weights, 4));
  const material = new T.MeshStandardMaterial({color: document.skin.color});
  add(new T.SkinnedMesh(g, material));
  return {update({time, face}) { material.roughness = .8 - .2 * (face.blush ?? 0); }};
}
```

- Build synchronously once per instance. The factory receives copies of the resolved document and parameter values. Quality is low, medium or high. Implement tessellation choices explicitly. Resolution and MSAA belong to the host renderer. Changing resolution preserves the instance. Changing geometry detail rebuilds the stage while retaining the native playback session.
- `position(name)` returns a fresh Vector3. `index(name)` resolves a native joint or chain bone. Unknown names fail. `add(object)` transfers an unattached object to the body. `add(group, joint)` parents rigid pieces in joint-local coordinates. Submit each skinned mesh directly with identity transform and vertex data baked into character space. Supply four valid integer indices and four finite nonnegative weights per vertex summing to one within 0.001. Zero-weight slots still require valid indices. The runtime binds each mesh to the same skeleton.
- Use custom BufferGeometry, built-in materials, textures or shader code. Stage key and ambient lights serve lit materials. ShaderMaterial authors implement their own shading, skinning, morphs and colour output. The native procedural ink pass and presets cannot automatically restyle arbitrary shaders. Use the stage in a visual, or supply lights in an imperative scene.
- Name position morph attributes after [native facial channels](../app/character/face.ts) before constructing the mesh or call updateMorphTargets before add. Native evaluation writes matching influences, clearing missing values to zero. An optional synchronous update receives absolute seconds and the composed face after expressions, automatic blink, gaze and viseme mapping. Use zero for absent channels. The six visemes drive mouth channels through the document mouth shapes. Additional named morphs and uniforms can be assigned in update. Declare supported channels with faceChannels to report omissions. Without that declaration, capability reporting assumes the complete vocabulary.
- Derive every frame from its inputs. Avoid clocks, random state, independent renderers and animation loops. Factory return values are void or an object with an optional update function. No asynchronous construction. No replacement skeleton or independent animation controller.
- Allocate fresh assets per instance. The instance disposes submitted geometries, materials, direct material textures, direct texture uniforms and their arrays, and instanced mesh allocations. Register extra resources, nested uniforms, replacements and cleanup callbacks with `own(resource)` or `own({dispose(){...}})` as soon as allocated. Ownership deduplicates by identity and cleanup also runs on construction failure. External attachments retain caller ownership. Avoid sharing disposable objects across instances.
- Execution uses existing visual compilation, module alias resolution and the sandbox iframe. No new global API, host execution or dynamic import permission. Only run reviewed modules. Validation cannot prove shader safety, bounded CPU/GPU use or deterministic user code. Unsupported cases include GLB retargeting through this backend, independent finger bones and automatic weight generation for arbitrary topology.

## Measuring quality changes

Keep the pose, stage framing, drawing buffer and lighting fixed while comparing mesh detail. Fewer triangles reduce vertex work. They may leave fragment shading, MSAA, skinning uploads, material changes and draw calls nearly constant. Group compatible opaque surfaces in a common bind space when they share a material and vertex layout. Preserve independent transforms, morphs, UVs, transparency ordering and the original High topology. The Haru example batches only surfaces whose materials use the retained attributes.

Use the [browser checks](haru-verification.md) with `WISNIP_HARU_PROFILE=1` to rotate LOD order and compare initial and steady playback. The profiler records shader compile and link calls, per-frame diagnostics and available asynchronous WebGL timer results. A single slow sample or a short run at the production frame cap is insufficient evidence for changing a sculpt. Profile several orders and report distributions alongside means.
