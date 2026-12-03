import { Form, data, useNavigation } from "react-router";
import { useEffect, useState } from "react";
import { ResourcePreview } from "../../components/admin/resource-preview";
import type { Route } from "./+types/resources";
import { requireAdmin } from "../../lib/admin.server";
import { createResource, createResourceRevision } from "../../resources/create";
import { parseResource, validateResource } from "../../resources/validation";
import { RESOURCE_KINDS, type Resource } from "../../resources/types";
export async function loader({ request }: Route.LoaderArgs) {
  const { supabase, headers } = await requireAdmin(request);
  const { data: rows, error } = await supabase
    .from("resource_revisions")
    .select("document,created_at")
    .order("created_at", { ascending: false });
  if (error) throw new Response(error.message, { status: 500, headers });
  const revisions: Resource[] = [];
  for (const row of rows ?? []) {
    const r = validateResource(row.document);
    if (r.success) revisions.push(r.resource);
  }
  return data({ revisions }, { headers });
}
export async function action({ request }: Route.ActionArgs) {
  const { supabase, headers } = await requireAdmin(request);
  if (request.headers.get("origin") !== new URL(request.url).origin)
    throw new Response("Invalid origin", { status: 403, headers });
  try {
    const f = await request.formData();
    const parsed = parseResource(String(f.get("document") ?? ""));
    if (!parsed.success)
      throw new Error(
        parsed.issues.map((i) => `${i.path}: ${i.message}`).join("\n"),
      );
    const original = parsed.resource;
    const intent = f.get("intent");
    if (intent !== "create" && intent !== "revise")
      throw new Error("Invalid operation");
    if (intent === "revise") {
      const { data: base, error } = await supabase
        .from("resource_revisions")
        .select("document")
        .eq("id", String(f.get("base")))
        .eq("resource_id", original.id)
        .single();
      if (error || !base || original.revisionId !== String(f.get("base")))
        throw new Error("Resource identity cannot change");
    }
    const r =
      intent === "create"
        ? {
            ...original,
            id: crypto.randomUUID(),
            revisionId: crypto.randomUUID(),
            createdAt: new Date().toISOString(),
          }
        : createResourceRevision(original);
    const { error } = await supabase.rpc("studio_save_resource", {
      p_document: r,
      p_new: intent === "create",
    });
    if (error) throw new Error(error.message);
    return data({ saved: r, error: null }, { headers });
  } catch (e) {
    return data(
      { saved: null, error: e instanceof Error ? e.message : String(e) },
      { status: 400, headers },
    );
  }
}
const btn =
  "rounded border border-border px-3 py-2 text-sm hover:bg-soft disabled:opacity-40";
export default function Resources({
  loaderData,
  actionData,
}: Route.ComponentProps) {
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<Resource["kind"]>("object");
  const [draft, setDraft] = useState("");
  const [base, setBase] = useState("");
  const [identity, setIdentity] = useState("");
  const busy = useNavigation().state !== "idle";
  const latest = Array.from(
    new Map([...loaderData.revisions].reverse().map((r) => [r.id, r])).values(),
  );
  function open(r: Resource) {
    setBase(r.revisionId);
    setIdentity(r.id);
    setDraft(JSON.stringify(r, null, 2));
  }
  function fresh() {
    setBase("");
    setIdentity("");
    setDraft(
      JSON.stringify(
        createResource("Untitled resource", kind, { type: "data", data: {} }),
        null,
        2,
      ),
    );
  }
  const parsed = parseResource(draft);
  const valid =
    parsed.success &&
    (!base ||
      (parsed.resource.id === identity && parsed.resource.revisionId === base));
  const [mode, setMode] = useState<"Code" | "Split" | "Visual">("Split");
  const [library, setLibrary] = useState(true);
  const [history, setHistory] = useState(false);
  const [ratio, setRatio] = useState(45);
  useEffect(() => {
    if (actionData?.saved) open(actionData.saved);
  }, [actionData]);
  return (
    <main className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden p-3 gap-3">
      <Form
        method="post"
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3"
        onSubmit={(e) => {
          if (!valid) e.preventDefault();
        }}
      >
        <input type="hidden" name="intent" value={base ? "revise" : "create"} />
        <input type="hidden" name="base" value={base} />
        <input type="hidden" name="document" value={draft} />
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border pb-3">
          <button
            type="button"
            className={btn}
            onClick={() => setLibrary(!library)}
          >
            Library
          </button>
          <div className="mr-auto min-w-0">
            <h1 className="font-semibold">
              {parsed.success ? parsed.resource.name : "Resources"}
            </h1>
            <p className="text-xs text-muted">Resource workspace</p>
          </div>
          {(["Code", "Split", "Visual"] as const).map((m) => (
            <button
              type="button"
              key={m}
              className={btn + (mode === m ? " bg-soft" : "")}
              onClick={() => setMode(m)}
            >
              {m}
            </button>
          ))}
          <button
            type="button"
            className={btn}
            onClick={() => setHistory(!history)}
          >
            Revisions
          </button>
          <button
            type="button"
            className={btn}
            onClick={() => {
              const r = loaderData.revisions.find((r) => r.revisionId === base);
              if (r) open(r);
              else setDraft("");
            }}
          >
            Discard
          </button>
          <button
            className={btn + " bg-soft font-semibold"}
            disabled={!valid || busy}
          >
            {busy ? "Saving…" : base ? "Save revision" : "Create resource"}
          </button>
        </header>
        {actionData?.error && (
          <p role="alert" className="text-sm text-red-500">
            {actionData.error}
          </p>
        )}
        {history && (
          <div className="max-h-32 shrink-0 overflow-auto rounded border border-border p-2">
            {loaderData.revisions
              .filter((r) => r.id === identity)
              .map((r) => (
                <button
                  type="button"
                  key={r.revisionId}
                  className="block text-xs p-2 hover:bg-soft"
                  onClick={() => open(r)}
                >
                  {new Date(r.createdAt).toLocaleString()} · {r.revisionId}
                </button>
              ))}
          </div>
        )}
        <div className="flex flex-1 min-h-0 min-w-0 gap-2 overflow-hidden">
          {library && (
            <aside className="flex w-52 shrink-0 flex-col gap-2 overflow-auto rounded border border-border p-2">
              <input
                className="w-full rounded border border-border bg-page p-2 text-sm"
                placeholder="Search resources"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <select
                className={btn}
                value={kind}
                onChange={(e) => setKind(e.target.value as Resource["kind"])}
              >
                {RESOURCE_KINDS.map((k) => (
                  <option key={k}>{k}</option>
                ))}
              </select>
              <button type="button" className={btn} onClick={fresh}>
                + New resource
              </button>
              <button
                type="button"
                className={btn}
                onClick={() => {
                  setBase("");
                  setIdentity("");
                  setDraft("");
                  setMode("Split");
                }}
              >
                Import JSON
              </button>
              {latest
                .filter((r) =>
                  `${r.name} ${r.kind}`
                    .toLowerCase()
                    .includes(search.toLowerCase()),
                )
                .map((r) => (
                  <button
                    type="button"
                    key={r.id}
                    className={
                      "rounded border border-border p-2 text-left text-sm hover:bg-soft " +
                      (identity === r.id ? "bg-soft" : "")
                    }
                    onClick={() => open(r)}
                  >
                    {r.name}
                    <span className="block text-xs text-muted">{r.kind}</span>
                  </button>
                ))}
            </aside>
          )}
          <div
            className="grid flex-1 min-w-0 min-h-0 gap-2"
            style={{
              gridTemplateColumns:
                mode === "Split"
                  ? `minmax(0,${ratio}fr) minmax(0,${100 - ratio}fr)`
                  : "minmax(0,1fr)",
            }}
          >
            {mode !== "Visual" && (
              <section className="flex min-w-0 min-h-0 flex-col overflow-hidden rounded border border-border">
                <div className="flex shrink-0 items-center justify-between border-b border-border p-2 text-sm">
                  <span>Resource JSON</span>
                  <button
                    type="button"
                    className={btn}
                    disabled={!parsed.success}
                    onClick={() => {
                      if (parsed.success)
                        setDraft(JSON.stringify(parsed.resource, null, 2));
                    }}
                  >
                    Format
                  </button>
                </div>
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Paste resource JSON"
                  spellCheck={false}
                  wrap="off"
                  className="min-h-0 min-w-0 flex-1 resize-none overflow-auto bg-page p-3 font-mono text-xs outline-none"
                />
                {draft && !valid && (
                  <p className="max-h-24 overflow-auto border-t border-border p-2 text-xs text-red-500">
                    {parsed.success
                      ? "IDs cannot change"
                      : parsed.issues
                          .map((i) => `${i.path}: ${i.message}`)
                          .join("; ")}
                  </p>
                )}
              </section>
            )}
            <section
              className={
                "min-w-0 min-h-0 overflow-auto rounded border border-border " +
                (mode === "Code" ? "hidden" : "")
              }
            >
              {valid && parsed.success ? (
                <ResourcePreview
                  resource={parsed.resource}
                  revisions={loaderData.revisions}
                />
              ) : (
                <p className="p-4 text-sm text-muted">
                  Create or import valid resource JSON to preview.
                </p>
              )}
            </section>
          </div>
        </div>
        {mode === "Split" && (
          <label className="flex shrink-0 items-center gap-3 text-xs text-muted">
            Editor width{" "}
            <input
              type="range"
              min={25}
              max={70}
              value={ratio}
              onChange={(e) => setRatio(+e.target.value)}
            />
          </label>
        )}
      </Form>
    </main>
  );
}
