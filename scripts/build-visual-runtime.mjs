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

console.log(
  "Wisnip Visual Runtime built successfully."
);