type BrowserStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(kind: "session" | "local"): BrowserStorage | null {
  if (typeof window === "undefined") return null;
  try { return kind === "session" ? window.sessionStorage : window.localStorage; }
  catch { return null; }
}

export function playbackPositionKey(ownerPrefix: string, entry: string, revision: string): string {
  return `wisnip-position-${ownerPrefix}${entry}-${revision}`;
}
export function playbackManualKey(ownerPrefix: string, entry: string, revision: string): string {
  return playbackPositionKey(ownerPrefix, entry, revision) + "-manual";
}
export function playbackInteractionKey(viewer: string, entry: string, revision: string): string {
  return `wisnip-interaction-${viewer}-${entry}-${revision}`;
}
export function readSessionValue(key: string): string | null {
  try { return storage("session")?.getItem(key) ?? null; } catch { return null; }
}
export function writeSessionValue(key: string, value: string): void {
  try { storage("session")?.setItem(key, value); } catch { /* Storage is optional. */ }
}
export function readJson<T>(key: string): T | null {
  try {
    const value = storage("local")?.getItem(key);
    return value ? JSON.parse(value) as T : null;
  } catch {
    // A truncated or incompatible session must not poison future playback.
    try { storage("local")?.removeItem(key); } catch { /* Storage is optional. */ }
    return null;
  }
}
export function writeJson(key: string, value: unknown): void {
  try { storage("local")?.setItem(key, JSON.stringify(value)); } catch { /* Storage is optional. */ }
}
export function removeLocalValue(key: string): void {
  try { storage("local")?.removeItem(key); } catch { /* Storage is optional. */ }
}
