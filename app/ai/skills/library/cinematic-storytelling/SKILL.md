---
name: cinematic-storytelling
description: "Creative development and cinematic direction for Wisnip productions: exploring alternative concepts and visual metaphors before choosing one, structuring a film or episode, shot design, camera choreography, pacing without dead air, continuity of characters, palettes, lighting and visual language across scenes and episodes, and studio-grade artistic ambition without copying protected work. Use in concept, storyboard and art-direction stages and when judging artistic direction."
compatibility: Any model; output feeds the storyboard and direction schemas
metadata:
  version: "1.0.0"
  stages: "creative,storyboard,direction,evaluate,flow"
  triggers: "cinematic,film,story,storyboard,concept,metaphor,camera,shot,direction,art,style,anime,cel,mood,palette,lighting,episode,series,journey,pacing"
  depends: "wisnip-product-knowledge"
---

# Cinematic storytelling for knowledge

## Develop before you program
1. **Explore at least three distinct concepts.** For each: the central visual metaphor, the emotional arc, the one image the viewer will remember, and the technique it implies. Concepts must differ in *idea*, not only colour.
2. **Choose deliberately** against the requirements: what makes the knowledge click, what is feasible in real-time rendering, what fits the audience. Record why.
3. **Define the visual language** once: palette (with roles: background, subject, accent, annotation), lighting model, materials, line/shape language, typography, camera grammar (lens feel, movement vocabulary), transition grammar. Every scene inherits it.

## Structure
- Open with an image or question that creates curiosity within the first second; narration starts about 1 s in.
- Each scene advances understanding or feeling; if it does neither, cut it. Scene count and duration follow the idea — never pad to a target.
- Build scale deliberately: macro ↔ micro transitions, establishing → detail → consequence.
- End on resolution: the idea made visible, not a summary slide.

## Shot design
- Compose for one focal point per moment; use thirds, leading lines, depth layering (foreground silhouette, subject, atmospheric background) and negative space.
- Camera movement must mean something: push-in for revelation, pull-out for context, orbit for structure, rack focus (depth-of-field fake) for attention shifts. Ease every move; avoid constant spinning.
- Motion: anticipation, follow-through, overlapping action, ease-in/ease-out, holds that let an idea land (short — 0.5–1.5 s).
- Light tells the eye where to look: key/rim separation, atmospheric falloff, emissive accents on the concept being explained.

## Styles available in real time
Stylized 3D, cel shading with outlines (`MeshToonMaterial` + inverted hull), anime-inspired 2.5D (layered planes, painted gradients, speed lines, impact frames, dramatic lighting), procedural environments, atmospheric shaders, kinetic typography, ink and line art in SVG, scientific macro/microscopic realism. Ambition at the level of high-end animation studios is the goal — composition, timing, effects animation and lighting craft — **never** reproducing their characters, designs, logos, frames or music.

## Continuity
Keep a continuity sheet in the art direction: characters (proportions, colours, silhouettes), environments, materials, light direction and colour temperature per location, camera conventions, scientific representations (e.g. Na⁺ always violet and smaller, Cl⁻ green and larger), narration voice and tone, music key and motifs. Reuse shared resources (rigs, environments, materials) across scenes, episodes and films instead of re-describing them.

## Quality is not quantity
More particles, geometry, effects or code do not make better art. Judge by clarity of the idea, composition, emotion, movement and whether the viewer understands. A single well-lit object can beat ten thousand particles.
