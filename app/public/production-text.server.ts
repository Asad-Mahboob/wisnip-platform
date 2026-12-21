import ts from "typescript";
import type { CodeModule, Production, VisualElement } from "../production";

// Text equivalents of a published production. This module loads the TypeScript parser, so it is
// imported only when a revision is prepared (see production.server.ts), never by page modules.

export type ProductionText = {
  /** Spoken narration or subtitles, one paragraph per scene, in playback order. */
  transcript: string[];
  /** Explanatory prose authored in the production's interface. */
  text: string[];
  durationSeconds: number;
  format: { width: number; height: number; fps: number; frames: number[]; audioOnly: string[] };
};

const meaningful = (segment: string) => {
  const words = segment.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word));
  // Interface labels ("CHEMISTRY / EXPLORE", "06 investigations") are not
  // explanatory text: require a sentence, or a short heading that starts with
  // a letter and is not set in capitals.
  const heading = words.length >= 2 && words.length <= 10 && /^\p{Lu}/u.test(segment) &&
    segment !== segment.toUpperCase() && segment.length >= 8;
  return words.length >= 4 && /\p{Ll}/u.test(segment) || heading;
};

/**
 * Collects the literal text an authored component renders, one entry per
 * text block. An element that directly contains text is a block: its text,
 * including inline children such as Library term links, is flattened into a
 * single paragraph so sentences are not split around inline elements.
 * The code is parsed, never executed: published productions are author code
 * and must not run on the server. Text computed at runtime (from data arrays
 * or state) is not captured, so the result is an accurate subset of the
 * visible content, never invented text.
 */
export function codeText(module: CodeModule): string[] {
  if (module.language !== "jsx" && module.language !== "tsx") return [];
  const file = ts.createSourceFile("visual." + module.language, module.source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const segments: string[] = [];
  const literal = (child: ts.Node) => ts.isJsxExpression(child) && child.expression && ts.isStringLiteralLike(child.expression)
    ? child.expression.text : undefined;
  const isJsx = (node: ts.Node): node is ts.JsxElement | ts.JsxFragment | ts.JsxSelfClosingElement =>
    ts.isJsxElement(node) || ts.isJsxFragment(node) || ts.isJsxSelfClosingElement(node);
  // Authored helpers such as term('mass') or term('matter', 'Matter') render
  // their label inline: by convention the last string argument.
  const callLabel = (call: ts.CallExpression) => {
    const strings = call.arguments.filter(ts.isStringLiteralLike);
    if (strings.length) return strings[strings.length - 1].text;
    const markup = call.arguments.find(isJsx);
    return markup ? flatten(markup) : "";
  };
  const hasText = (node: ts.JsxElement | ts.JsxFragment) => node.children.some(child =>
    (ts.isJsxText(child) && child.text.trim() !== "") || literal(child)?.trim());
  const flatten = (node: ts.Node): string => {
    if (ts.isJsxText(node)) return node.text;
    const text = literal(node);
    if (text !== undefined) return text;
    if (ts.isJsxExpression(node) && node.expression && ts.isCallExpression(node.expression)) return callLabel(node.expression);
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) return node.children.map(flatten).join("");
    if (ts.isJsxSelfClosingElement(node)) return /^br$/i.test(node.tagName.getText(file)) ? " " : "";
    return "";
  };
  const clean = (text: string) => text.replace(/\s+/g, " ").replace(/\s+([.,;:!?)])/g, "$1").replace(/\(\s+/g, "(").trim();
  const visit = (node: ts.Node) => {
    if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && hasText(node)) {
      const text = clean(flatten(node));
      if (text) segments.push(text);
      return;
    }
    // A helper call placed between blocks, e.g. p('...') or
    // section('01', 'Title', <>...</>): its string arguments are candidate
    // blocks and its markup arguments are processed in turn.
    if (ts.isJsxExpression(node) && node.expression && ts.isCallExpression(node.expression)) {
      for (const argument of node.expression.arguments) {
        if (ts.isStringLiteralLike(argument)) segments.push(clean(argument.text));
        else visit(argument);
      }
      return;
    }
    node.forEachChild(visit);
  };
  visit(file);
  const seen = new Set<string>();
  return segments.filter(segment => meaningful(segment) && !seen.has(segment) && seen.add(segment));
}

function visualModules(visuals: VisualElement[], out: CodeModule[]) {
  for (const visual of visuals) {
    if (visual.code) out.push(visual.code);
    visualModules(visual.children, out);
  }
}

export function extractProductionText(production: Production, language = "en"): ProductionText {
  const transcript: string[] = [];
  const text: string[] = [];
  // Classify before the manifest strips later scenes, including nested visuals.
  const audioOnly = new Set<string>();
  for (const scene of production.scenes) for (const { source } of scene.audio) {
    if (source.type === "narration" && source.preparedResourceRefId) audioOnly.add(source.preparedResourceRefId);
  }
  function retainVisuals(visuals: VisualElement[]) {
    for (const visual of visuals) {
      if (visual.resourceRefId) audioOnly.delete(visual.resourceRefId);
      retainVisuals(visual.children);
    }
  }
  let frames = 0;
  for (const scene of production.scenes) {
    frames += scene.durationInFrames;
    retainVisuals(scene.visuals);
    const track = scene.subtitles.find(item => item.language.startsWith(language)) ?? scene.subtitles[0];
    if (track?.cues.length) {
      // One paragraph per scene: subtitle cues are timing fragments, not
      // sentences, and read poorly one per line.
      transcript.push([...track.cues].sort((a, b) => a.startFrame - b.startFrame).map(cue => cue.text.trim()).filter(Boolean).join(" "));
    } else {
      for (const clip of scene.audio) {
        if (clip.enabled && clip.source.type === "narration" &&
            (clip.source.language.startsWith(language) || !scene.audio.some(other => other.source.type === "narration" && other.source.language.startsWith(language)))) {
          transcript.push(clip.source.text.trim());
        }
      }
    }
    const modules: CodeModule[] = scene.code ? [scene.code] : [];
    visualModules(scene.visuals, modules);
    for (const module of modules) text.push(...codeText(module));
  }
  const { width, height, fps } = production.settings;
  return { format: { width, height, fps, audioOnly: [...audioOnly], frames: production.scenes.map(scene => scene.durationInFrames) }, transcript: [...new Set(transcript)], text: [...new Set(text)], durationSeconds: frames / production.settings.fps };
}
