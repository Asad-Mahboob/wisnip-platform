import { build } from "esbuild";

await build({
  entryPoints: [
    "app/runtime/visual/sandbox-entry.tsx",
  ],

  outfile:
    "public/runtime/visual-runtime.js",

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