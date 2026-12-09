---
name: scientific-visualization
description: "Scientific and educational accuracy in visual explanations: verifying facts, representing scale, atoms, ions, molecules, fields, forces, waves and data truthfully, labelling, avoiding visual misconceptions, and checking that rendered frames show what the narration claims. Use in research, verification, storyboard, programming and evaluation of any scientific or mathematical content."
compatibility: Any model
metadata:
  version: "1.0.0"
  stages: "research,verify,objectives,storyboard,program,evaluate,library"
  triggers: "science,physics,chemistry,biology,math,atom,ion,molecule,cell,force,field,energy,wave,light,dissolve,salt,water,gravity,electron,equation,scale,data,accuracy"
  depends: "wisnip-product-knowledge"
---

# Scientific visualization and educational accuracy

## Verification
- Separate **established** facts from simplifications and open questions. Every on-screen number, label and claim must trace to a verified fact.
- Prefer quantitative anchors (sizes, ratios, rates) and state units. Round honestly.
- Name the simplification when one is used ("ions are drawn as spheres; real ions have no hard surface").
- A scientific error blocks approval regardless of artistic quality.

## Representation conventions
- **Scale:** never imply false relative sizes. Na⁺ (~102 pm) is smaller than Cl⁻ (~181 pm); a water molecule is ~0.28 nm across; a cell is ~10⁴× larger than a protein. When scale changes, show the transition (zoom with a scale bar or labelled magnification).
- **Dissolution:** ionic solids dissociate into hydrated ions; water's δ⁻ oxygen faces cations and δ⁺ hydrogens face anions; the salt does not "disappear" — it disperses and remains detectable (taste, conductivity, evaporation recovers it). Dissolving is not melting and not a chemical reaction forming a new substance.
- **Molecules:** consistent element colours within a production (CPK-like: O red, H white, C dark grey, N blue, Cl green, Na violet unless the art direction defines another legend — then show the legend).
- **Fields and forces:** arrows encode direction and magnitude consistently; field lines never cross; equal spacing means equal strength.
- **Motion at the molecular scale** is random thermal motion plus the net effect being explained; do not show purposeful molecules "choosing" targets unless framed as metaphor.
- **Graphs and data:** labelled axes with units, zero-based bars, honest aspect ratios, no 3D distortion of quantities.
- **Mathematics:** notation exactly correct; each derivation step valid; visual geometry consistent with the algebra.

## Misconceptions
List the common misconceptions for the topic and design at least one moment that confronts the most important one visually, without first teaching it as true.

## Checking rendered output
When inspecting frames, ask: Does what is visible match the verified facts? Are labels legible and attached to the right objects? Are relative sizes, colours and counts consistent with the legend and with earlier scenes? Would a careful teacher object to anything? Report problems as specific, scene-anchored corrections.
