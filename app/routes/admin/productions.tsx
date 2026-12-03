import { Form, Link, redirect, data, useNavigation } from "react-router";
import { useState } from "react";
import type { Route } from "./+types/productions";
import { requireAdmin } from "../../lib/admin.server";
import { createProduction } from "../../production/create";
import { validateProduction } from "../../production/validation";
export async function loader({ request }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const { data: items, error } = await supabase
    .from("productions")
    .select("id,title,description,version,updated_at,archived_at")
    .order("updated_at", { ascending: false });
  if (error) throw new Response(error.message, { status: 500, headers });
  return data({ items: items ?? [] }, { headers });
}
export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403, headers });
  const f = await request.formData(),
    intent = f.get("intent"),
    id = String(f.get("id") ?? "");
  try {
    if (intent === "archive" || intent === "restore") {
      const { error } = await supabase
        .from("productions")
        .update({
          archived_at: intent === "archive" ? new Date().toISOString() : null,
        })
        .eq("id", id);
      if (error) throw new Error(error.message);
      return redirect("/admin/productions", { headers });
    }
    let p = createProduction(
      String(f.get("title") ?? "").trim() || "Untitled production",
    );
    if (intent === "duplicate") {
      const { data: archive, error } = await supabase.rpc("studio_load", {
        p_id: id,
      });
      if (error || !archive)
        throw new Error(error?.message ?? "Production not found");
      const result = validateProduction(archive.production);
      if (!result.success) throw new Error("Invalid source production");
      p = {
        ...structuredClone(result.production),
        id: p.id,
        title: result.production.title + " — Copy",
      };
    } else if (intent !== "create") throw new Error("Unknown operation");
    const { error } = await supabase.rpc("studio_save", {
      p_document: p,
      p_expected: 0,
      p_label: null,
    });
    if (error) throw new Error(error.message);
    return redirect("/admin/studio?id=" + encodeURIComponent(p.id), {
      headers,
    });
  } catch (e) {
    return data(
      { error: e instanceof Error ? e.message : String(e) },
      { status: 400, headers },
    );
  }
}
const btn =
  "rounded border border-border px-3 py-2 text-xs hover:bg-soft disabled:opacity-40";
export default function Productions({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const [search, setSearch] = useState(""),
    [archived, setArchived] = useState(false);
  const busy = useNavigation().state !== "idle";
  const items = loaderData.items.filter(
    (p) =>
      Boolean(p.archived_at) === archived &&
      `${p.title} ${p.description}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-6 text-text">
      <header>
        <h1 className="text-xl font-semibold">Productions</h1>
        <p className="text-sm text-muted">
          Manage your universal Studio productions.
        </p>
      </header>
      <Form method="post" className="flex flex-wrap gap-2">
        <input type="hidden" name="intent" value="create" />
        <input
          name="title"
          required
          placeholder="Production title"
          className="rounded border border-border bg-page px-3 py-2 text-sm"
        />
        <button disabled={busy} className={btn}>
          + Create production
        </button>
      </Form>
      {actionData?.error && (
        <p role="alert" className="text-sm">
          {actionData.error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search productions"
          className="flex-1 rounded border border-border bg-page px-3 py-2 text-sm"
        />
        <button
          className={btn}
          onClick={() => setArchived(false)}
          aria-pressed={!archived}
        >
          Active
        </button>
        <button
          className={btn}
          onClick={() => setArchived(true)}
          aria-pressed={archived}
        >
          Archived
        </button>
      </div>
      <div className="divide-y divide-border rounded border border-border bg-surface">
        {items.length === 0 ? (
          <p className="p-5 text-sm text-muted">No productions found.</p>
        ) : (
          items.map((p) => (
            <article
              key={p.id}
              className="flex flex-wrap items-center gap-3 p-4"
            >
              <div className="min-w-0 flex-1">
                <h2 className="font-medium">{p.title}</h2>
                <p className="text-xs text-muted">{p.description}</p>
                <p className="mt-1 text-xs text-muted">
                  Revision {p.version} ·{" "}
                  {new Date(p.updated_at).toLocaleString()}
                </p>
              </div>
              {!archived && (
                <Link
                  className={btn}
                  to={"/admin/studio?id=" + encodeURIComponent(p.id)}
                >
                  Open Studio
                </Link>
              )}
              <Form
                method="post"
                className="flex gap-2"
                onSubmit={(e) => {
                  const submitter = (e.nativeEvent as SubmitEvent)
                    .submitter as HTMLButtonElement | null;
                  if (
                    submitter?.value === "archive" &&
                    !window.confirm("Archive this production?")
                  )
                    e.preventDefault();
                }}
              >
                <input type="hidden" name="id" value={p.id} />
                {!archived && (
                  <button
                    disabled={busy}
                    className={btn}
                    name="intent"
                    value="duplicate"
                  >
                    Duplicate
                  </button>
                )}
                <button
                  disabled={busy}
                  className={btn}
                  name="intent"
                  value={archived ? "restore" : "archive"}
                >
                  {archived ? "Restore" : "Archive"}
                </button>
              </Form>
            </article>
          ))
        )}
      </div>
    </main>
  );
}
