// Page context sent from the admin UI to the assistant. Only structural identifiers are kept:
// no document bodies, form values, tokens, e-mail addresses or query strings beyond known keys.
import type { AiPageContext } from "./types";

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const KEEP_QUERY = new Set(["id", "item", "section", "scene", "entry", "tab", "resource", "revision"]);
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/g;

const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(EMAIL, "[email]").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, max) : undefined;

function reference(value: unknown) {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const type = clean(item.type, 32);
  const id = typeof item.id === "string" && ID.test(item.id) ? item.id : undefined;
  if (!type || !/^[a-z-]+$/.test(type) || !id) return undefined;
  return { type, id, label: clean(item.label, 120) };
}

export function sanitizeContext(raw: unknown): AiPageContext | null {
  if (!raw || typeof raw !== "object") return null;
  const input = raw as Record<string, unknown>;
  let path = "/admin";
  try {
    const url = new URL(String(input.path ?? "/admin"), "https://wisnip.invalid");
    if (!url.pathname.startsWith("/admin")) return null;
    const query = [...url.searchParams].filter(([key, value]) => KEEP_QUERY.has(key) && ID.test(value)).slice(0, 4);
    path = url.pathname.slice(0, 160) + (query.length ? "?" + new URLSearchParams(query).toString() : "");
  } catch { return null; }
  const selection = Array.isArray(input.selection) ? input.selection.map(reference).filter((x) => !!x).slice(0, 10) : undefined;
  return { path, title: clean(input.title, 120), entity: reference(input.entity), selection: selection?.length ? selection : undefined, studio: studio(input.studio) };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function studio(value: unknown): AiPageContext["studio"] {
  if (!value || typeof value !== "object") return undefined;
  const s = value as Record<string, unknown>;
  if (typeof s.productionId !== "string" || !UUID.test(s.productionId)) return undefined;
  return { productionId: s.productionId, sceneId: typeof s.sceneId === "string" && ID.test(s.sceneId) ? s.sceneId : undefined,
    sceneName: clean(s.sceneName, 80), unsaved: s.unsaved === true,
    savedVersion: Number.isInteger(s.savedVersion) && (s.savedVersion as number) >= 0 ? s.savedVersion as number : undefined,
    mode: typeof s.mode === "string" && ["timeline", "interactive", "hybrid"].includes(s.mode) ? s.mode : undefined };
}
