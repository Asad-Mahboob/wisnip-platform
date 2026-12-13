import { clustersEnabled } from "../../public/features";
import { useState } from "react";
import { data, Link } from "react-router";
import { requireAdmin } from "../../lib/admin.server";
import { uuid } from "../../public/data.server";
import type { Route } from "./+types/edition-preview";

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request, context);
  const id = uuid.safeParse(new URL(request.url).searchParams.get("id")).data;
  if (!id) throw new Response(null, { status: 404, headers });
  const { data: edition } = await supabase.from("catalogue_entries").select("id,draft").eq("kind", "edition").eq("id", id).maybeSingle();
  if (!edition) throw new Response(null, { status: 404, headers });
  return data({ id, title: edition.draft.title as string }, { headers });
}
const pages = [["/", "Home"], ["/flow", "Flow"], ["/journeys", "Journeys"], ["/clusters", "Clusters"], ["/library", "Library"], ["/sign-in", "Sign in"]]
  .filter(([path]) => clustersEnabled || path !== "/clusters");

export default function EditionPreview({ loaderData }: Route.ComponentProps) {
  const [page, setPage] = useState("/");
  const [mobile, setMobile] = useState(false);
  const [theme, setTheme] = useState("light");
  const query = new URLSearchParams({ editionPreview: loaderData.id, previewTheme: theme });
  return <section className="space-y-3 p-4">
    <h1 className="text-xl font-semibold">{loaderData.title} preview</h1>
    <div className="flex flex-wrap items-center gap-4">
      <Link to={"/admin/editions?id=" + loaderData.id}>Edition editor</Link>
      <label>Page <select value={page} onChange={event => setPage(event.target.value)}>{pages.map(([path, label]) =>
        <option key={path} value={path}>{label}</option>)}</select></label>
      <label>Preview viewport <select aria-label="Preview viewport" value={mobile ? "mobile" : "desktop"} onChange={event => setMobile(event.target.value === "mobile")}>
        <option value="desktop">Desktop</option><option value="mobile">Mobile</option></select></label>
      <label>Preview theme <select aria-label="Preview theme" value={theme} onChange={event => setTheme(event.target.value)}>
        <option value="light">Light</option><option value="dark">Dark</option></select></label>
    </div>
    <iframe className="mx-auto block h-[75dvh] max-w-full rounded border border-border bg-page" title="Edition preview"
      style={{ width: mobile ? 390 : "100%" }} src={page + "?" + query}/>
  </section>;
}
