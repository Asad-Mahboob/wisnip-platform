import type { Production } from "../production/types";
import { validateProduction } from "../production/validation";
export type SavedVersion = {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  production?: Production;
};
export type StudioArchive = {
  production: Production;
  versions: SavedVersion[];
  publishedRevision?: string | null;
  version?: number;
};
export type StudioOpening = { archive: (StudioArchive & { version: number }) | null; error: string | null };
async function localArchive(): Promise<StudioArchive | undefined> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open("wisnip-studio-local", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("archives");
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error("Close other Studio tabs"));
    r.onsuccess = () => {
      const db = r.result;
      const tx = db.transaction("archives", "readonly");
      const get = tx.objectStore("archives").get("current");
      get.onsuccess = () => resolve(get.result);
      get.onerror = () => reject(get.error);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    };
  });
}
async function response(r: Response) {
  if (!r.headers.get("content-type")?.includes("application/json"))
    throw new Error(
      "Studio API returned a non-JSON response (" +
        r.status +
        "). Check the API route and login.",
    );
  const b = await r.json();
  if (!r.ok || b.error) throw new Error(b.error || "Database request failed");
  return b;
}
export async function loadArchive(signal?: AbortSignal, opening?: Promise<StudioOpening>): Promise<StudioArchive | undefined> {
  const id = new URLSearchParams(location.search).get("id");
  const { archive, error } = opening ? await opening : await response(
    await fetch(
      "/admin/studio-api?archive=1" +
        (id ? "&id=" + encodeURIComponent(id) : ""),
      { cache: "no-store", signal },
    ),
  );
  signal?.throwIfAborted();
  if (error) throw new Error(error);
  if (archive) {
    if (
      !validateProduction(archive.production).success ||
      !Array.isArray(archive.versions)
    )
      throw new Error("Invalid cloud archive");
    return archive;
  }
  if (id) throw new Error("Production not found");
  const local = await localArchive();
  if (local && !validateProduction(local.production).success)
    throw new Error("Invalid local archive");
  return local;
}
export async function saveArchive(
  archive: StudioArchive,
  named: boolean,
  expected: number,
): Promise<{ version: number; revision: string | null; deduplicated: boolean }> {
  const last = archive.versions.at(-1);
  const { version, revision, deduplicated } = await response(
    await fetch("/admin/studio-api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        production: archive.production,
        expected,
        label: named ? (last?.name ?? "Version") : null,
        description: named ? (last?.description ?? "") : undefined,
        kind: named ? "named" : undefined,
      }),
    }),
  );
  return { version: Number(version), revision: revision ?? null, deduplicated: !!deduplicated };
}

export type StoredAutosave = { production: Production; baseVersion: number; updatedAt: string };

/** Writes the working draft to this user's autosave slot. Never creates a revision. */
export async function autosaveWorking(production: Production, baseVersion: number): Promise<void> {
  await response(await fetch("/admin/studio-api", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ intent: "autosave", production, baseVersion }) }));
}

export async function loadAutosave(id: string): Promise<StoredAutosave | null> {
  const body = await response(await fetch("/admin/studio-api?" + new URLSearchParams({ autosave: "1", id }), { cache: "no-store" }));
  if (!body.autosave) return null;
  const parsed = validateProduction(body.autosave.production);
  return parsed.success ? { ...body.autosave, production: parsed.production } : null;
}

export async function discardAutosave(id: string): Promise<void> {
  await response(await fetch("/admin/studio-api", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ intent: "discard-autosave", id }) }));
}

export async function loadSavedProduction(id: string, revision: string): Promise<Production> {
  const query = new URLSearchParams({ id, productionRevision: revision });
  const body = await response(await fetch("/admin/studio-api?" + query));
  return body.production;
}

export async function publishSavedProduction(id: string, revision: string): Promise<string> {
  const body = await response(await fetch("/admin/studio-api", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ intent: "publish-revision", id, revision }),
  }));
  return body.publishedRevision;
}
