import { type RouteConfig, index, route } from "@react-router/dev/routes";
export default [
  index("routes/home.tsx"),
  route("auth/login", "routes/login.ts"),
  route("auth/callback", "routes/callback.ts"),
  route("auth/logout", "routes/logout.ts"),
  route("admin", "routes/admin/layout.tsx", [
    index("routes/admin/index.tsx"),
    route("studio", "routes/admin/studio.tsx"),
    route("studio-api", "routes/admin/studio-api.ts"),
    route("export-api", "routes/admin/export-api.ts"),
    route("narration-api", "routes/admin/narration-api.ts"),
    route("media-api", "routes/admin/media-api.ts"),
    route("visual-test", "routes/admin/visual-test.tsx"),
    route("audio-test", "routes/admin/audio-test.tsx"),
    route("narration-test", "routes/admin/narration-test.tsx"),
    route("production-test", "routes/admin/production-test.tsx"),
    route("resource-test", "routes/admin/resource-test.tsx"),
    route("model-test", "routes/admin/model-test.tsx"),
    route("productions", "routes/admin/productions.tsx"),
    route("resources", "routes/admin/resources.tsx"),
  ]),
] satisfies RouteConfig;
