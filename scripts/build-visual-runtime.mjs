import { build } from "esbuild";

await build({
  entryPoints: {
    "visual-runtime": "app/runtime/visual/sandbox-entry.tsx",
    "export-renderer": "app/export/render-entry.tsx",
  },
  outdir: "public/runtime",

  bundle: true,

  platform: "browser",

  format: "iife",

  target: "es2022",

  jsx: "automatic",

  minify: true,

  sourcemap: false,

  define: {
    "process.env.NODE_ENV":
      JSON.stringify("production"),
  },

  logLevel: "info",
});

// The character runtime is a sandbox extension: `three` and `react` come from the visual runtime's
// module table (so the governed renderer and one React instance are shared), and it is delivered
// to a sandbox only when a production references `@wisnip/characters`.
await build({
  entryPoints: { "character-runtime": "app/runtime/character/extension.ts" },
  outdir: "public/runtime",
  bundle: true,
  platform: "browser",
  format: "cjs",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  sourcemap: false,
  external: ["three", "react", "react/jsx-runtime"],
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  logLevel: "info",
});

console.log(
  "Wisnip Visual Runtime built successfully."
);