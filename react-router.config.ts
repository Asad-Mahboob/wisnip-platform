import "dotenv/config";
import type { Config } from "@react-router/dev/config";
import { allowedActionHosts } from "./app/lib/application-origin.mjs";

export default {
  ssr: true,
  allowedActionOrigins: allowedActionHosts(),
  future: {
    // Development only: without this, Vite's dependency scanner is given no entry files. Every
    // client dependency is then discovered during the first page request, Vite re-bundles and
    // force-reloads, and the reloaded page can mix the old React chunk with the new react-dom,
    // which fails with "Invalid hook call" and paints the error page about 25 s later.
    // Production builds are unaffected.
    unstable_optimizeDeps: true,
  },
} satisfies Config;
