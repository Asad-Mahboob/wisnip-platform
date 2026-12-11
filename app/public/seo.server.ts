import ts from "typescript";
import { configuredApplicationOrigin, loopbackHosts } from "../lib/application-origin.mjs";
import type { CodeModule, Production, VisualElement } from "../production";
import { brandDefinition, instagramUrl } from "./seo";

/**
 * Canonical origin for URLs in metadata, sitemaps and structured data.
 * Uses APP_ORIGIN in production so canonical URLs never depend on the host a
 * request arrived through (preview deployments, alternative domains).
 */
export function siteOrigin(request: Request): string {
  const configured = configuredApplicationOrigin();
  if (configured && !loopbackHosts.has(configured.hostname)) return configured.origin;
  return new URL(request.url).origin;
}

export function summarize(text: string, max = 158): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const boundary = cut.lastIndexOf(" ");
  return (boundary > max * 0.6 ? cut.slice(0, boundary) : cut).replace(/[\s,;:–—-]+$/, "") + "…";
}

export type ProductionText = {
  /** Spoken narration or subtitles, one paragraph per scene, in playback order. */
  transcript: string[];
  /** Explanatory prose authored in the production's interface. */
  text: string[];
  durationSeconds: number;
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
  let frames = 0;
  for (const scene of production.scenes) {
    frames += scene.durationInFrames;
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
  return { transcript: [...new Set(transcript)], text: [...new Set(text)], durationSeconds: frames / production.settings.fps };
}

/** ISO 8601 duration for structured data, from the production's real length. */
export function isoDuration(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  return "PT" + (minutes ? minutes + "M" : "") + (total % 60 ? (total % 60) + "S" : minutes ? "" : "0S");
}

// ---------------------------------------------------------------------------
// Structured data. Only published facts are used: no ratings, authors or
// durations are invented. Duration comes from the production timeline.
// ---------------------------------------------------------------------------
export function organization(origin: string) {
  return { "@type": "Organization", "@id": origin + "/#organization", name: "Wisnip", url: origin + "/",
    description: brandDefinition, sameAs: [instagramUrl],
    logo: { "@type": "ImageObject", url: origin + "/icon-512.png", width: 512, height: 512 } };
}

export function websiteJsonLd(origin: string, description: string) {
  return {
    "@context": "https://schema.org",
    "@graph": [
      organization(origin),
      {
        "@type": "WebSite", "@id": origin + "/#website", name: "Wisnip", url: origin + "/", description,
        publisher: { "@id": origin + "/#organization" }, inLanguage: "en",
      },
    ],
  };
}

export function breadcrumbs(origin: string, items: { name: string; path: string }[]) {
  return {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => ({ "@type": "ListItem", position: index + 1, name: item.name, item: origin + item.path })),
  };
}

export function learningResource(origin: string, resource: {
  name: string; description?: string; path: string; type: string; seconds?: number; about?: string[]; image?: string;
  parts?: { name: string; path: string }[]; interactivity?: "mixed" | "expositive";
}) {
  return {
    "@context": "https://schema.org", "@type": "LearningResource",
    name: resource.name, url: origin + resource.path, description: resource.description || undefined,
    learningResourceType: resource.type, inLanguage: "en", isAccessibleForFree: true,
    interactivityType: resource.interactivity ?? "mixed", timeRequired: resource.seconds ? isoDuration(resource.seconds) : undefined,
    image: resource.image, about: resource.about?.length ? resource.about.map(name => ({ "@type": "Thing", name })) : undefined,
    hasPart: resource.parts?.map(part => ({ "@type": "LearningResource", name: part.name, url: origin + part.path })),
    publisher: organization(origin),
  };
}

export function definedTerm(origin: string, term: { name: string; description?: string; path: string; aliases: string[] }) {
  return {
    "@context": "https://schema.org", "@type": "DefinedTerm",
    name: term.name, url: origin + term.path, description: term.description || undefined,
    alternateName: term.aliases.length ? term.aliases : undefined,
    inDefinedTermSet: { "@type": "DefinedTermSet", "@id": origin + "/library#set", name: "Wisnip Library", url: origin + "/library" },
  };
}

/**
 * Picks the sentence that defines a term from an entry's authored prose:
 * first a definitional sentence ("An atom is ..."), then the paragraph that
 * follows the term's own heading, then any substantial sentence about it.
 */
export function definitionLead(title: string, prose: string[]): string {
  const name = title.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const words = (segment: string) => segment.split(/\s+/).length;
  const definitional = new RegExp("^(?:an?|the)?\\s*" + name +
    "(?:s|es)?\\s+(?:is|are|refers|describes|means|states|was|were|can be defined)\\b", "i");
  const found = prose.find(segment => definitional.test(segment));
  if (found) return found;
  const heading = prose.findIndex(segment => segment.toLowerCase() === title.trim().toLowerCase());
  if (heading >= 0) {
    const next = prose.slice(heading + 1).find(segment => words(segment) >= 8);
    if (next) return next;
  }
  return prose.find(segment => words(segment) >= 8 && segment.toLowerCase().includes(title.toLowerCase())) ??
    prose.find(segment => words(segment) >= 8) ?? "";
}
