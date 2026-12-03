import { SaxesParser } from "saxes";

const elements = new Set("svg g path rect circle ellipse line polygon polyline title desc defs linearGradient radialGradient stop".split(" "));
const attributes = new Set("viewBox width height x y x1 x2 y1 y2 cx cy r rx ry fx fy d points transform fill stroke stroke-width fill-rule clip-rule stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity offset stop-color stop-opacity gradientUnits gradientTransform id".split(" "));
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

export function sanitizeAvatar(source: string) {
  if (!source.trim()) return "";
  if (source.length > 32_768) throw new Error("SVG avatars must be 32 KB or smaller.");
  const parser = new SaxesParser();
  let output = "";
  let depth = 0;
  parser.on("doctype", () => { throw new Error("SVG document types are unsupported."); });
  parser.on("processinginstruction", () => { throw new Error("SVG processing instructions are unsupported."); });
  parser.on("opentag", ({ name, attributes: values }) => {
    if (!elements.has(name) || (depth === 0 ? name !== "svg" : name === "svg") || ++depth > 24)
      throw new Error("Use a simple SVG composed of shapes, paths and gradients.");
    output += "<" + name + (depth === 1 ? ' xmlns="http://www.w3.org/2000/svg"' : "");
    for (const [key, value] of Object.entries(values)) {
      if (key === "xmlns" && depth === 1 && value === "http://www.w3.org/2000/svg") continue;
      if (!attributes.has(key) || !/^[a-z0-9\s.,#%()+-]*$/i.test(value) ||
          (/url\s*\(/i.test(value) && !/^url\(#[a-z][\w-]*\)$/i.test(value)))
        throw new Error(`Unsupported SVG attribute "${key}".`);
      output += ` ${key}="${escape(value)}"`;
    }
    output += ">";
  });
  parser.on("text", (value) => { if (depth) output += escape(value); });
  parser.on("closetag", ({ name }) => { output += "</" + name + ">"; depth--; });
  parser.write(source).close();
  if (!output) throw new Error("Provide a complete SVG document.");
  return output;
}
