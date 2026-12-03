import type { Production } from "../production/types";
import { validateProduction } from "../production/validation";
export type SavedVersion = {
  id: string;
  name: string;
  description: string;
  createdAt: string;
  production: Production;
};
export type StudioArchive = {
  production: Production;
  versions: SavedVersion[];
};
let expected = 0;
let identity: string | undefined;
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
export async function loadArchive(): Promise<StudioArchive | undefined> {
  const id = new URLSearchParams(location.search).get("id");
  const { archive } = await response(
    await fetch(
      "/admin/studio-api?archive=1" +
        (id ? "&id=" + encodeURIComponent(id) : ""),
      { cache: "no-store" },
    ),
  );
  if (archive) {
    if (
      !validateProduction(archive.production).success ||
      !Array.isArray(archive.versions)
    )
      throw new Error("Invalid cloud archive");
    expected = Number(archive.version);
    identity = archive.production.id;
    return archive;
  }
  if (id) throw new Error("Production not found");
  expected = 0;
  identity = undefined;
  const local = await localArchive();
  if (local && !validateProduction(local.production).success)
    throw new Error("Invalid local archive");
  return local;
}
export async function saveArchive(
  archive: StudioArchive,
  named = false,
): Promise<void> {
  if (identity && identity !== archive.production.id)
    throw new Error("Production identity changed");
  const last = archive.versions.at(-1);
  const { version } = await response(
    await fetch("/admin/studio-api", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        production: archive.production,
        expected,
        label: named ? (last?.name ?? "Version") : null,
      }),
    }),
  );
  expected = Number(version);
  identity = archive.production.id;
}
