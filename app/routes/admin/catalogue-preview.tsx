import { data, Link } from "react-router";
import type { Route } from "./+types/catalogue-preview";
import { requireAdmin } from "../../lib/admin.server";
import { validateProduction } from "../../production";
import { lazy, Suspense } from "react";
import { AdminPlaceholder } from "../../components/admin/admin-loading";
import { readMix } from "../../studio/studio-mixer";
import { z } from "zod";
import { hasLibraryPreview, previewEditionStyle } from "../../public/library-theme.server";
import type { ProductionPresentation } from "../../public/theme";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const url = new URL(request.url);
  const id = z.uuid().safeParse(url.searchParams.get("production"));
  const revision = z.uuid().safeParse(url.searchParams.get("revision"));
  if (!id.success || !revision.success) throw new Response("Select a saved production revision.", { status: 400, headers });
  const { data: row, error } = await supabase.from("production_revisions").select("snapshot,label")
    .eq("id", revision.data).eq("production_id", id.data).maybeSingle();
  if (error || !row) throw new Response("Production revision unavailable.", { status: 404, headers });
  const parsed = validateProduction(row.snapshot);
  if (!parsed.success) throw new Response("Production revision is invalid.", { status: 422, headers });
  const requested = url.searchParams.get("presentation");
  const presentation: ProductionPresentation | undefined = requested === "exploration" ? requested :
    parsed.production.settings.mode === "interactive" &&
    await hasLibraryPreview(supabase, id.data, requested === "library") ? "library" : undefined;
  const editionTheme = parsed.production.settings.mode === "interactive" || presentation === "exploration"
    ? await previewEditionStyle(supabase).catch(() => ({})) : undefined;
  return data({ production: parsed.production, label: row.label, editionTheme, presentation }, { headers });
}

const noop = () => {};
const LivePreview = lazy(() => import("../../studio/live-preview").then(module => ({ default: module.LivePreview })));
async function playOnly() { return false; }
export default function CataloguePreview({ loaderData }: Route.ComponentProps) {
  const { production, label, editionTheme, presentation } = loaderData;
  return <main className="flex h-full min-h-0 flex-col p-4">
    <div className="mb-3 flex justify-between gap-2">
      <h1 className="text-lg font-semibold">{production.title} · {label ?? "Saved revision"}</h1>
      <Link className="text-sm text-accent" to={`/admin/studio?id=${production.id}${presentation ? "&presentation=" + presentation : ""}`}>Open Studio draft</Link>
    </div>
    <div className="min-h-0 flex-1">
      <Suspense fallback={<AdminPlaceholder variant="preview" label="Loading saved production preview" />}>
        <LivePreview production={production} selected={production.scenes[0].id} visible onRuntime={noop}
          mix={readMix(production.properties.audioMixer)} narrationLocked onPrepareNarration={playOnly}
          editionTheme={editionTheme} presentation={presentation} />
      </Suspense>
    </div>
  </main>;
}
