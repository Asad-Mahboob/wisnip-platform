import "dotenv/config";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { allowedActionHosts } from "../app/lib/application-origin.mjs";

process.env.NODE_ENV = "production";

if (process.argv[2]) {
  // The serve CLI imports this same cached build. Refresh its framework
  // allowlist from runtime configuration so builds are portable.
  const build = await import(pathToFileURL(resolve(process.argv[2])).href);
  if (Array.isArray(build.allowedActionOrigins)) {
    build.allowedActionOrigins.splice(0, build.allowedActionOrigins.length, ...allowedActionHosts());
  }
}
await import("../node_modules/@react-router/serve/dist/cli.js");
