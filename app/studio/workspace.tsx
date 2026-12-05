import { attachPreparedNarration, narrationFromSubtitles } from "./narration-commands";
import { narrationKey, narrationSettings } from "../runtime/audio/narration/prepared";
import { sceneFingerprint } from "../production/prerender";
import { insertLibraryResource, updateLibraryReference, removeLibraryReference } from "./resource-commands";
import { MasterTimeline } from "./master-timeline";
import { SubtitleDesigner, SubtitleLibraryHelp } from "./subtitle-designer";
import { ChevronRight, ChevronDown } from "lucide-react";
import { StudioMixer, readMix, type Mix } from "./studio-mixer";
import type { ProductionRuntime } from "../runtime/production-runtime";
import { updateAudio, removeAudio } from "./commands";
import type { AudioElement } from "../production/types";
import { loadArchive, loadSavedProduction, publishSavedProduction, saveArchive, type SavedVersion, type StudioOpening } from "./persistence";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from "react";
import { StudioDocument } from "./document";
import {
  addScene,
  removeScene,
  duplicateScene,
  moveScene,
  updateScene,
  addVisual,
  addAudio,
} from "./commands";
import { createVisual, createAudio } from "../production/create";
import {
  importProduction,
  locateVisual,
  duplicateVisual,
  moveVisual,
} from "./visual-authoring";
import { updateVisual, removeVisual } from "./commands";
import { scopedText, applyScope, type Scope } from "./scoped-editor";
import type { VisualElement } from "../production/types";
import { createProduction } from "../production/create";
import type { Production } from "../production/types";
import { AdminPlaceholder } from "../components/admin/admin-loading";
import { useBlocker } from "react-router";

const VideoExport = lazy(() => import("./video-export-panel").then(module => ({ default: module.VideoExport })));
const SubtitleExport = lazy(() => import("./subtitle-export-panel").then(module => ({ default: module.SubtitleExport })));
const ResourceLibrary = lazy(() => import("./resource-library-panel").then(module => ({ default: module.ResourceLibrary })));
const AudioTools = lazy(() => import("./audio-tools").then(module => ({ default: module.AudioTools })));
const loadLivePreview = () => import("./live-preview").then(module => ({ default: module.LivePreview }));
const LivePreview = lazy(loadLivePreview);

type Panel = "code" | "preview" | "visual" | "audio" | "timeline";
type Layout = {
  left: number;
  right: number;
  audio: number;
  timeline: number;
  hidden: Panel[];
};
const defaults: Layout = {
  left: 300,
  right: 260,
  audio: 150,
  timeline: 180,
  hidden: [],
};
const names: Record<Panel, string> = {
  code: "Scoped code editor",
  preview: "Production preview",
  visual: "Inspector",
  audio: "Audio tools",
  timeline: "Master timeline",
};
const panels = Object.keys(names) as Panel[];
const clamp = (n: number, min: number, max: number) =>
  Math.min(max, Math.max(min, n));
const button =
  "rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-40 disabled:cursor-not-allowed";
// Authored properties are the opt-in Inspector contract. No guessing from JSX.
const vectorKeys = [
  "position",
  "rotation",
  "scale",
  "cameraPosition",
  "lightPosition",
] as const;
const axes = ["x", "y", "z"] as const;
function readVector(
  value: unknown,
): { x: number; y: number; z: number } | null {
  const parts = Array.isArray(value)
    ? value
    : value && typeof value === "object"
      ? axes.map((axis) => (value as Record<string, unknown>)[axis])
      : [];
  if (
    parts.length !== 3 ||
    !parts.every((v) => typeof v === "number" && Number.isFinite(v))
  )
    return null;
  return { x: parts[0], y: parts[1], z: parts[2] };
}
function restore(): Layout {
  try {
    const v = JSON.parse(
      localStorage.getItem("wisnip-studio-layout-v1") || "null",
    );
    if (!v) return defaults;
    const num = (
      key: "left" | "right" | "audio" | "timeline",
      min: number,
      max: number,
    ) =>
      typeof v[key] === "number" && Number.isFinite(v[key])
        ? clamp(v[key], min, max)
        : defaults[key];
    return {
      left: num("left", 180, 600),
      right: num("right", 180, 500),
      audio: num("audio", 80, 400),
      timeline: num("timeline", 90, 400),
      hidden: Array.isArray(v.hidden)
        ? panels.filter((p) => v.hidden.includes(p))
        : [],
    };
  } catch {
    return defaults;
  }
}
function Handle({
  vertical,
  onDelta,
  label,
}: {
  vertical: boolean;
  onDelta: (n: number) => void;
  label: string;
}) {
  const last = useRef(0);
  function start(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    last.current = vertical ? e.clientY : e.clientX;
    e.currentTarget.setPointerCapture(e.pointerId);
  }
  return (
    <div
      role="separator"
      aria-label={label}
      aria-orientation={vertical ? "horizontal" : "vertical"}
      tabIndex={0}
      onPointerDown={start}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const n = vertical ? e.clientY : e.clientX;
        onDelta(n - last.current);
        last.current = n;
      }}
      onKeyDown={(e) => {
        const d = vertical
          ? e.key === "ArrowUp"
            ? -1
            : e.key === "ArrowDown"
              ? 1
              : 0
          : e.key === "ArrowLeft"
            ? -1
            : e.key === "ArrowRight"
              ? 1
              : 0;
        if (d) {
          e.preventDefault();
          onDelta(d * 16);
        }
      }}
      className={`shrink-0 touch-none bg-border hover:bg-accent focus:bg-accent ${vertical ? "h-1 cursor-row-resize" : "w-1 cursor-col-resize"}`}
    />
  );
}
// JSON edits may change content, not structural identity. Use Studio actions for structure.
function identitySignature(p: Production): string {
  const visual = (v: VisualElement): unknown => [v.id, v.children.map(visual)];
  return JSON.stringify([
    p.id,
    p.resources.map((r) => r.id),
    p.scenes.map((s) => [
      s.id,
      s.visuals.map(visual),
      s.audio.map((a) => a.id),
      s.subtitles.map((t) => [t.id, t.cues.map((c) => c.id)]),
    ]),
  ]);
}

export function StudioWorkspace({ opening, canEdit = true, canPublish = true }: { opening?: Promise<StudioOpening>; canEdit?: boolean; canPublish?: boolean } = {}) {
  // Initialize after hydration: factory IDs are random and must not differ between SSR and client.
  const [doc, setDoc] = useState<StudioDocument | null>(null);
  const [versions, setVersions] = useState<SavedVersion[]>([]);
  const [publishedRevision, setPublishedRevision] = useState<string | null>(null);
  const [loadedVersion, setLoadedVersion] = useState(0);
  const [loadError, setLoadError] = useState("");
  const initialOpening = useRef(opening);
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    void loadLivePreview().catch(() => {});
    loadArchive(controller.signal, initialOpening.current)
      .then((a) => {
        if (active) {
          setVersions(a?.versions ?? []);
          setPublishedRevision(a?.publishedRevision ?? null);
          setLoadedVersion(Number(a?.version ?? 0));
          setDoc(new StudioDocument(a?.production ?? createProduction()));
        }
      })
      .catch((e) => {
        if (active) setLoadError(String(e));
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, []);
  return doc ? (
    <Workspace doc={doc} versions={versions} setVersions={setVersions}
      publishedRevision={publishedRevision} setPublishedRevision={setPublishedRevision} loadedVersion={loadedVersion} canEdit={canEdit} canPublish={canPublish} />
  ) : (
    loadError ? <div role="alert" className="p-6 text-muted">{loadError}</div> :
      <AdminPlaceholder variant="studio" label="Opening Unified Studio" />
  );
}
function Workspace({
  doc,
  versions,
  setVersions,
  publishedRevision,
  setPublishedRevision,
  loadedVersion,
  canEdit,
  canPublish,
}: {
  doc: StudioDocument;
  versions: SavedVersion[];
  setVersions: (v: SavedVersion[]) => void;
  publishedRevision: string | null;
  setPublishedRevision: (id: string) => void;
  loadedVersion: number;
  canEdit: boolean;
  canPublish: boolean;
}) {
  const expectedVersion = useRef(loadedVersion);
  const [snapshot, setSnapshot] = useState(() => doc.getSnapshot());
  const [layout, setLayout] = useState<Layout>(defaults);
  const [restored, setRestored] = useState(false);
  const [expanded, setExpanded] = useState<Panel | null>(null);
  const [selected, setSelected] = useState(snapshot.production.scenes[0].id);
  useEffect(() => {
    setSnapshot(doc.getSnapshot());
    return doc.subscribe(() => setSnapshot(doc.getSnapshot()));
  }, [doc]);
  useEffect(() => {
    setLayout(restore());
    setRestored(true);
  }, []);
  useEffect(() => {
    if (restored)
      try {
        localStorage.setItem("wisnip-studio-layout-v1", JSON.stringify(layout));
      } catch {}
  }, [layout, restored]);
  useEffect(() => {
    if (!snapshot.dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [snapshot.dirty]);
  useEffect(() => {
    if (!expanded) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") setExpanded(null);
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [expanded]);
  const [runtime, setRuntime] = useState<ProductionRuntime | null>(null);
  const [mixDraft, setMixDraft] = useState<Mix | null>(null);
  const [tool, setTool] = useState<Production | null>(null);
  const [timelineDraft, setTimelineDraft] = useState<Production | null>(null);
  const [saved, setSaved] = useState(() => doc.getSnapshot().production);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(false);
  const [saveStatus, setSaveStatus] = useState("");
  const p: Production = timelineDraft ?? tool ?? snapshot.production;
  // Applied revisions only; draft typing must not recreate the runtime.
  const [settledTimelineDraft, setSettledTimelineDraft] = useState<Production | null>(null);
  useEffect(() => {
    if (!timelineDraft) { setSettledTimelineDraft(null); return; }
    const timer = setTimeout(() => setSettledTimelineDraft(timelineDraft), 180);
    return () => clearTimeout(timer);
  }, [timelineDraft]);
  const applied = useMemo(
    () => (timelineDraft && settledTimelineDraft) || tool || doc.getSnapshot().production,
    [doc, snapshot.revision, tool, settledTimelineDraft, !!timelineDraft],
  );
  const scene = p.scenes.find((s) => s.id === selected) ?? p.scenes[0];
  const [scope, setScope] = useState<Scope>({ kind: "production" });
  const [mode, setMode] = useState<"json" | "source" | "import">("json");
  const [language, setLanguage] = useState<
    "javascript" | "typescript" | "jsx" | "tsx"
  >("jsx");
  const [draft, setDraft] = useState<string | null>(null);
  const [issue, setIssue] = useState("");
  const [hierarchy, setHierarchy] = useState(false);
  const [branch, setBranch] = useState<
    "visuals" | "audio" | "subtitles" | null
  >(null);
  const [openVisuals, setOpenVisuals] = useState<string[]>([]);
  const [menu, setMenu] = useState(false);
  const [library, setLibrary] = useState(false);
  const [videoExport, setVideoExport] = useState(false);
  const [openedVideoExport, setOpenedVideoExport] = useState(false);
  const [subtitlesExport, setSubtitlesExport] = useState(false);
  useEffect(() => {
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        setHierarchy(false);
      }
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  const [dragged, setDragged] = useState<string | null>(null);
  const hit =
    scope.kind === "visual" ? locateVisual(scene.visuals, scope.id) : undefined;
  const visual = hit?.value;
  const track =
    scope.kind === "subtitle"
      ? scene.subtitles.find((t) => t.id === scope.id)
      : undefined;
  const canonical = useMemo(() => {
    if (mode === "source") return visual?.code?.source ?? "";
    if (mode === "import") return "";
    try {
      if (scope.kind === "production") return JSON.stringify(p, null, 2);
      if (scope.kind === "scene") return JSON.stringify(p.scenes.find(item => item.id === scope.id), null, 2);
      return scopedText(p, scope);
    } catch {
      return scopedText(p, { kind: "production" });
    }
  }, [p, scope, mode, visual?.code?.source]);
  const previewMix = useMemo(() => mixDraft ?? readMix(p.properties.audioMixer), [mixDraft, p.properties.audioMixer]);
  const pending = draft !== null && draft !== canonical;
  useEffect(() => {
    if (draft !== null || tool || timelineDraft) {
      const warn = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = "";
      };
      window.addEventListener("beforeunload", warn);
      return () => window.removeEventListener("beforeunload", warn);
    }
  }, [draft, tool, timelineDraft]);
  function choose(next: Scope) {
    if (tool || mixDraft || timelineDraft) {
      setIssue("Save or discard tool edits first.");
      return false;
    }
    if (pending && !window.confirm("Discard unapplied scoped edits?"))
      return false;
    setDraft(null);
    setIssue("");
    setScope(next);
    setMode("json");
    return true;
  }
  function selectScene(id: string) {
    if (choose({ kind: "scene", sceneId: id, id })) {
      setSelected(id);
      setHierarchy(false);
      setBranch(null);
      setOpenVisuals([]);
      setMenu(false);
    }
  }
  function commit(validateOnly = false) {
    if (tool || busy || timelineDraft || mixDraft) return;
    try {
      const command = (candidate: Production) => {
        const identities = identitySignature(candidate);
        if (mode === "import") importProduction(candidate, draft ?? "");
        else if (mode === "source") {
          if (!visual) throw new Error("Select a visual");
          updateVisual(scene.id, visual.id, {
            code: { language, source: draft ?? canonical },
          })(candidate);
        } else if (scope.kind === "production") {
          const value = JSON.parse(draft ?? canonical);
          if (value.id !== undefined && value.id !== candidate.id)
            throw Error("Production ID cannot change. Use Import production to replace content.");
          Object.assign(candidate, value, { id: candidate.id, title: candidate.title });
        } else if (scope.kind === "scene") {
          const i = candidate.scenes.findIndex((s) => s.id === scope.id);
          const value = JSON.parse(draft ?? canonical);
          if (i < 0 || value.id !== scope.id)
            throw Error("Scene ID cannot change");
          candidate.scenes[i] = value;
        } else applyScope(candidate, scope, draft ?? canonical);
        if (mode === "json" && identitySignature(candidate) !== identities)
          throw new Error(
            "IDs and structural ordering are immutable in JSON edits. Use Studio controls to add, delete, duplicate or reorder elements.",
          );
      };
      if (validateOnly) {
        const probe = new StudioDocument(p);
        const result = probe.edit(command);
        setIssue(
          result.success
            ? "Valid production"
            : result.issues.map((i) => i.message).join("\n"),
        );
        return;
      }
      if (
        mode === "import" &&
        !window.confirm("Replace this production content? Undo is available.")
      )
        return;
      const result = doc.edit(command);
      if (result.success) {
        setDraft(null);
        setIssue("");
        if (mode === "import") {
          setMode("json");
          setScope({ kind: "production" });
          setSelected(doc.getSnapshot().production.scenes[0].id);
          setHierarchy(false);
          setBranch(null);
          setOpenVisuals([]);
        }
      } else setIssue(result.issues.map((i) => i.message).join("\n"));
    } catch (e) {
      setIssue(e instanceof Error ? e.message : String(e));
    }
  }
  function changeMode(next: "json" | "source" | "import") {
    if (tool || timelineDraft) {
      setIssue("Save or discard tool edits first.");
      return;
    }
    if (pending && !window.confirm("Discard unapplied edits?")) return;
    setDraft(null);
    setIssue("");
    setMode(next);
    if (next === "source") setLanguage(visual?.code?.language ?? "jsx");
  }
  function patchVisual(patch: Partial<Omit<VisualElement, "id" | "children">>) {
    if (!visual || pending || busy || timelineDraft) return;
    const probe = new StudioDocument(p);
    const r = probe.edit(updateVisual(scene.id, visual.id, patch));
    if (r.success) {
      setTool(probe.getSnapshot().production);
      setIssue("");
    } else setIssue(r.issues.map((i) => i.message).join("\n"));
  }
  function acceptTool() {
    if (!tool) return;
    const r = doc.edit((candidate) =>
      Object.assign(candidate, structuredClone(tool)),
    );
    if (r.success) setTool(null);
    else setIssue(r.issues.map((i) => i.message).join("\n"));
  }
  async function manageVersion(version: SavedVersion, publish: boolean) {
    if (publish && !canPublish) return;
    if (busy || !window.confirm(publish
      ? "Publish this saved version for new Flow and Journey associations?"
      : "Replace the working production with this saved version?")) return;
    setBusy(true);
    try {
      if (publish) {
        setPublishedRevision(await publishSavedProduction(snapshot.production.id, version.id));
        setSaveStatus("Saved revision published");
      } else restoreProduction(version.production ?? await loadSavedProduction(snapshot.production.id, version.id), true);
    } catch (error) {
      setSaveStatus(String(error));
    } finally {
      setBusy(false);
    }
  }
  async function persist(named = false) {
    if (!canEdit) return;
    if (busy || pending || tool || mixDraft || timelineDraft) return;
    const name = named ? window.prompt("Version name") : null;
    if (named && !name?.trim()) return;
    const description = named
      ? (window.prompt("Version description (optional)") ?? "")
      : "";
    const current = doc.getSnapshot();
    const next = named
      ? [
          ...versions,
          {
            id: crypto.randomUUID(),
            name: name!.trim(),
            description,
            createdAt: new Date().toISOString(),
            production: current.production,
          },
        ]
      : versions;
    setBusy(true);
    try {
      const { version, revision } = await saveArchive(
        { production: current.production, versions: next },
        named,
        expectedVersion.current,
      );
      expectedVersion.current = version;
      setSaved(current.production);
      if (named && revision) setVersions([...versions, { ...next.at(-1)!, id: revision, production: undefined }]);
      else if (named) setVersions(next);
      doc.markSaved(current.revision);
      setSaveStatus("Saved to Supabase");
    } catch (e) {
      setSaveStatus(String(e));
    } finally {
      setBusy(false);
    }
  }
  function restoreProduction(value: Production, confirmed = false) {
    if (!confirmed && (busy || !window.confirm("Replace working production?"))) return;
    setMixDraft(null);
    setTool(null);
    setTimelineDraft(null);
    setDraft(null);
    const r = doc.edit((candidate) =>
      Object.assign(candidate, structuredClone(value), { id: candidate.id }),
    );
    if (r.success) {
      setScope({ kind: "production" });
      setMode("json");
      setSelected(value.scenes[0].id);
      setHierarchy(false);
      setIssue("");
    } else setIssue(r.issues.map((i) => i.message).join("\n"));
  }

  function property(
    key: string,
    value: import("../production/types").JsonValue,
  ) {
    if (visual)
      patchVisual({ properties: { ...visual.properties, [key]: value } });
  }
  function visualAction(action: (list: VisualElement[]) => void) {
    return structural((candidate) => {
      const target = candidate.scenes.find((s) => s.id === scene.id);
      if (!target) throw new Error("Scene missing");
      action(target.visuals);
    });
  }
  function visualTree(list: VisualElement[]): ReactNode {
    return list.map((v) => (
      <div key={v.id} className="flex shrink-0 items-center gap-1">
        <button
          className={`${button} whitespace-nowrap ${scope.kind === "visual" && scope.id === v.id ? "bg-accent/10 border-accent" : ""}`}
          onClick={() =>
            choose({ kind: "visual", sceneId: scene.id, id: v.id })
          }
        >
          {v.name}
          {v.children.length > 0 ? " · " + v.children.length : ""}
        </button>
        {v.children.length > 0 && (
          <button
            title="Toggle children"
            aria-label="Toggle children"
            onClick={() =>
              setOpenVisuals((old) =>
                old.includes(v.id)
                  ? old.filter((id) => id !== v.id)
                  : [...old, v.id],
              )
            }
          >
            {openVisuals.includes(v.id) ? (
              <ChevronDown size={14} />
            ) : (
              <ChevronRight size={14} />
            )}
          </button>
        )}
        {openVisuals.includes(v.id) && visualTree(v.children)}
      </div>
    ));
  }
  const pendingEdits = pending || !!tool || busy || !!mixDraft || !!timelineDraft;
  const unsaved = snapshot.dirty || pendingEdits;
  const blocker = useBlocker(({ currentLocation, nextLocation }) => unsaved &&
    (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (window.confirm("Leave Studio and discard unsaved changes?")) blocker.proceed();
    else blocker.reset();
  }, [blocker]);
  const pendingEditsRef = useRef(pendingEdits);
  pendingEditsRef.current = pendingEdits;
  const prepareNarration = useCallback(async (signal: AbortSignal, progress: (message: string) => void) => {
    if (pendingEditsRef.current) throw new Error("Finish pending Studio edits before preparing narration.");
    const { prepareStoredNarration } = await import("./stored-narration");
    signal.throwIfAborted();
    const current = doc.getSnapshot();
    const updates: [sceneId: string, clipId: string, resource: Parameters<typeof attachPreparedNarration>[3], key: string][] = [];
    const context = new AudioContext();
    try {
      for (const scene of current.production.scenes) {
        for (const element of scene.audio) {
          const source = element.source;
          if (!element.enabled || source.type !== "narration") continue;
          try {
            const key = await narrationKey(narrationSettings(element));
            if (source.preparedResourceRefId && (!source.preparedKey || source.preparedKey === key)) continue;
            const report = (message: string) => progress(`${scene.name} · ${element.name} · ${message}`);
            const prepared = await prepareStoredNarration({
              element, fps: current.production.settings.fps, context, signal,
              backend: "auto", regenerate: false, progress: report,
              onSnapshot: (state) => {
                if (state.status === "loading" || state.status === "generating")
                  report([state.status === "loading" ? `Loading ${Math.round(state.progress)}%` : "Generating speech",
                    state.device === "webgpu" ? "WebGPU" : state.device === "wasm" ? "WASM" : null, state.fallback]
                    .filter(Boolean).join(" · "));
              },
            });
            updates.push([scene.id, element.id, prepared.resource, prepared.key]);
          } catch (error) {
            signal.throwIfAborted();
            throw new Error(`${scene.name} · ${element.name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
      signal.throwIfAborted();
      if (!updates.length) return false;
      if (pendingEditsRef.current || doc.getSnapshot().revision !== current.revision)
        throw new Error("The production changed during preparation. Retry to insert the stored narration.");
      const result = doc.edit((candidate) => {
        for (const update of updates) attachPreparedNarration(candidate, ...update);
      });
      if (!result.success) throw new Error(result.issues.map((item) => item.message).join("\n"));
      return true;
    } finally {
      await context.close();
    }
  }, [doc]);
  function structural(command: Parameters<StudioDocument["edit"]>[0]) {
    if (pending || tool || busy || mixDraft || timelineDraft) {
      setIssue("Finish pending edits first.");
      return false;
    }
    const r = doc.edit(command);
    setIssue(r.success ? "" : r.issues.map((i) => i.message).join("\n"));
    return r.success;
  }
  const visible = (id: Panel) => !layout.hidden.includes(id);
  const shown = (id: Panel) => visible(id) && (!expanded || expanded === id);
  const toggle = (id: Panel) =>
    setLayout((l) => ({
      ...l,
      hidden: l.hidden.includes(id)
        ? l.hidden.filter((x) => x !== id)
        : [...l.hidden, id],
    }));
  const resize = (
    key: "left" | "right" | "audio" | "timeline",
    delta: number,
  ) =>
    setLayout((l) => ({
      ...l,
      [key]: clamp(
        l[key] + delta,
        key === "left" || key === "right" ? 180 : 80,
        key === "left" ? 600 : key === "right" ? 500 : 400,
      ),
    }));
  function panel(id: Panel, children: ReactNode) {
    return (
      <section className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden border border-border bg-surface">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
          <h2 className="truncate text-xs font-semibold">{names[id]}</h2>
          <div className="flex gap-1">
            <button
              className={button}
              onClick={() => setExpanded(expanded === id ? null : id)}
            >
              {expanded === id ? "Restore" : "Expand"}
            </button>
            <button
              className={button}
              onClick={() => {
                toggle(id);
                setExpanded(null);
              }}
            >
              Hide
            </button>
          </div>
        </header>
        <div className="min-h-0 flex-1 overflow-auto"><Suspense
          fallback={<AdminPlaceholder variant="editor" label={"Loading " + names[id]} />}>{children}</Suspense></div>
      </section>
    );
  }
  const content: Record<Panel, ReactNode> = {
    code: (
      <div className="flex h-full min-h-0 flex-col">
        <div className="flex flex-wrap gap-1 p-2">
          <button
            className={button}
            onClick={() => choose({ kind: "production" })}
          >
            Production
          </button>
          <button className={button} onClick={() => changeMode("import")}>
            Import production
          </button>
          {visual && (
            <button
              className={button}
              onClick={() => changeMode(mode === "source" ? "json" : "source")}
            >
              {mode === "source" ? "JSON" : "Source"}
            </button>
          )}
          {mode === "source" && (
            <select
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value as typeof language);
                setDraft(draft ?? canonical);
              }}
            >
              {["javascript", "typescript", "jsx", "tsx"].map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          )}
          <span className="text-xs text-muted">
            {mode === "import" ? "Import" : scope.kind}
          </span>
          <button className={button} onClick={() => commit(true)}>
            Validate
          </button>
          <button
            className={button}
            disabled={!pending && mode !== "source"}
            onClick={() => commit()}
          >
            Apply
          </button>
          <button
            className={button}
            disabled={!pending}
            onClick={() => {
              setDraft(null);
              setIssue("");
            }}
          >
            Discard
          </button>
        </div>
        {mode === "import" && (
          <p className="px-2 pb-1 text-xs text-muted">Import replaces content, preserves the production name and ID, and generates new scene and element IDs.</p>
        )}
        {mode === "json" && (
          <p className="px-2 pb-1 text-xs text-muted">
            IDs are locked on Validate and Apply. Use Studio controls for
            structural changes.
          </p>
        )}
        <textarea
          aria-label={mode === "source" ? "Visual source" : "Production JSON"}
          placeholder={
            mode === "import"
              ? "Paste production content here. IDs and title are assigned automatically."
              : undefined
          }
          spellCheck={false}
          className="min-h-0 flex-1 resize-none bg-page p-3 font-mono text-xs outline-none"
          value={draft ?? canonical}
          readOnly={!!tool || busy || !!timelineDraft}
          onChange={(e) => {
            setDraft(e.target.value);
            setIssue("");
          }}
        />
        {issue && (
          <div
            role="status"
            className="max-h-28 overflow-auto whitespace-pre-wrap p-2 text-xs"
          >
            {issue}
          </div>
        )}
      </div>
    ),
    preview: (
      <div className="flex h-full min-h-0 flex-col">
        <div
          className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-border p-2"
          aria-label="Scene strip"
        >
          {p.scenes.map((s, i) => (
            <div
              key={s.id}
              className="flex shrink-0 items-center gap-2"
              onDragOver={(e) => {
                if (dragged && !pending) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (dragged && dragged !== s.id)
                  structural(moveScene(dragged, i));
                setDragged(null);
              }}
            >
              <div
                className={`flex shrink-0 items-center gap-2 rounded-md border px-2 py-2 ${scene.id === s.id ? "border-accent bg-accent/10" : "border-border bg-soft"}`}
              >
                <span
                  draggable={!pending}
                  title="Drag to reorder scene"
                  aria-label="Drag to reorder scene"
                  className="cursor-grab select-none text-muted active:cursor-grabbing"
                  onDragStart={(e) => {
                    setDragged(s.id);
                    e.dataTransfer.setData("text/plain", s.id);
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setDragged(null)}
                >
                  ⠿
                </span>
                <button
                  className="min-w-16 whitespace-nowrap text-left text-xs"
                  aria-expanded={scene.id === s.id && hierarchy}
                  onClick={() => selectScene(s.id)}
                >
                  <span className="block text-[10px] text-muted">
                    Scene {i + 1}
                  </span>
                  <span className="font-medium">{s.name}</span>
                </button>
                <button
                  title="Toggle hierarchy"
                  aria-label="Toggle hierarchy"
                  aria-expanded={scene.id === s.id && hierarchy}
                  onClick={() => {
                    if (scene.id === s.id) setHierarchy((v) => !v);
                    else if (
                      choose({ kind: "scene", sceneId: s.id, id: s.id })
                    ) {
                      setSelected(s.id);
                      setHierarchy(true);
                      setBranch(null);
                      setOpenVisuals([]);
                    }
                  }}
                >
                  {scene.id === s.id && hierarchy ? (
                    <ChevronDown size={14} />
                  ) : (
                    <ChevronRight size={14} />
                  )}
                </button>
              </div>
              {hierarchy && scene.id === s.id && (
                <div className="flex shrink-0 items-center gap-1 rounded-md border border-border bg-page p-1.5">
                  {(["visuals", "audio", "subtitles"] as const).map((k) => (
                    <div key={k} className="flex shrink-0 items-center gap-1">
                      <button
                        aria-expanded={branch === k}
                        className={`${button} capitalize whitespace-nowrap ${branch === k ? "border-accent bg-accent/10" : ""}`}
                        onClick={() =>
                          setBranch((old) => (old === k ? null : k))
                        }
                      >
                        {k}{" "}
                        <span className="text-muted">{scene[k].length}</span>
                      </button>
                      {branch === k && (
                        <div className="flex shrink-0 items-center gap-1 border-l border-border pl-1">
                          {k === "visuals" && (
                            <>
                              {visualTree(scene.visuals)}
                              <button
                                className={button}
                                disabled={pending}
                                onClick={() => {
                                  const v = createVisual(
                                    "New visual",
                                    scene.durationInFrames,
                                  );
                                  if (structural(addVisual(scene.id, v)))
                                    choose({
                                      kind: "visual",
                                      sceneId: scene.id,
                                      id: v.id,
                                    });
                                }}
                              >
                                + Visual
                              </button>
                            </>
                          )}
                          {k === "audio" && (
                            <>
                              {scene.audio.map((a) => (
                                <button
                                  key={a.id}
                                  className={`${button} whitespace-nowrap ${scope.kind === "audio" && scope.id === a.id ? "border-accent" : ""}`}
                                  onClick={() =>
                                    choose({
                                      kind: "audio",
                                      sceneId: scene.id,
                                      id: a.id,
                                    })
                                  }
                                >
                                  {a.name}
                                </button>
                              ))}
                              <button
                                className={`${button} whitespace-nowrap`}
                                disabled={pending}
                                onClick={() => {
                                  const a = createAudio(
                                    {
                                      type: "narration",
                                      text: "New narration",
                                      language: "en",
                                      voice: "am_onyx",
                                    },
                                    "Narration",
                                    "narration",
                                    scene.durationInFrames,
                                  );
                                  if (structural(addAudio(scene.id, a)))
                                    choose({
                                      kind: "audio",
                                      sceneId: scene.id,
                                      id: a.id,
                                    });
                                }}
                              >
                                + Narration
                              </button>
                            </>
                          )}
                          {k === "subtitles" && (
                            <>
                              {scene.subtitles.map((t) => (
                                <button
                                  key={t.id}
                                  className={`${button} whitespace-nowrap ${scope.kind === "subtitle" && scope.id === t.id ? "border-accent" : ""}`}
                                  onClick={() =>
                                    choose({
                                      kind: "subtitle",
                                      sceneId: scene.id,
                                      id: t.id,
                                    })
                                  }
                                >
                                  {t.label}
                                </button>
                              ))}
                              <button
                                className={button}
                                disabled={pending || !!tool || !!mixDraft}
                                onClick={() => {
                                  const id = crypto.randomUUID();
                                  if (
                                    structural((candidate) => {
                                      candidate.scenes
                                        .find((s) => s.id === scene.id)!
                                        .subtitles.push({
                                          id,
                                          language: "en",
                                          label: "English",
                                          style: {},
                                          cues: [
                                            {
                                              id: crypto.randomUUID(),
                                              text: "New subtitle",
                                              startFrame: 0,
                                              durationInFrames: Math.min(
                                                scene.durationInFrames,
                                                p.settings.fps * 2,
                                              ),
                                            },
                                          ],
                                        });
                                    })
                                  )
                                    choose({
                                      kind: "subtitle",
                                      sceneId: scene.id,
                                      id,
                                    });
                                }}
                              >
                                + Track
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                  <button
                    className={button}
                    aria-label="Scene actions"
                    aria-expanded={menu}
                    onClick={() => setMenu((v) => !v)}
                  >
                    ⋯
                  </button>
                  {menu && (
                    <div className="flex shrink-0 items-center gap-1 border-l border-border pl-1">
                      <button
                        className={button}
                        disabled={pending}
                        onClick={() => {
                          const name = window.prompt("Scene name", scene.name);
                          if (name?.trim())
                            structural(
                              updateScene(scene.id, { name: name.trim() }),
                            );
                          setMenu(false);
                        }}
                      >
                        Rename
                      </button>
                      <button
                        className={button}
                        disabled={pending}
                        onClick={() => {
                          if (structural(duplicateScene(scene.id)))
                            selectScene(
                              doc.getSnapshot().production.scenes[i + 1].id,
                            );
                        }}
                      >
                        Duplicate
                      </button>
                      <button
                        className={button}
                        disabled={pending || p.scenes.length === 1}
                        onClick={() => {
                          if (
                            window.confirm("Delete this scene?") &&
                            structural(removeScene(scene.id))
                          )
                            selectScene(
                              doc.getSnapshot().production.scenes[0].id,
                            );
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
          <button
            className={`${button} shrink-0 whitespace-nowrap`}
            disabled={pending}
            onClick={() => {
              if (
                structural(
                  addScene(`Scene ${p.scenes.length + 1}`, p.settings.fps * 10),
                )
              )
                selectScene(doc.getSnapshot().production.scenes.at(-1)!.id);
            }}
          >
            + Scene
          </button>
        </div>
        <div className="relative min-h-0 flex-1">
          <LivePreview
            production={applied}
            selected={scene.id}
            visible={shown("preview")}
            onRuntime={setRuntime}
            mix={previewMix}
            onPrepareNarration={prepareNarration}
            narrationLocked={pendingEdits}
            onAddNarration={
              !scene.audio.some((clip) => clip.source.type === "narration") &&
              scene.subtitles.some((track) => track.language === "en" && track.cues.some((cue) => cue.text.trim()))
                ? () => {
                    const clip = narrationFromSubtitles(scene);
                    if (clip && structural(addAudio(scene.id, clip)))
                      choose({ kind: "audio", sceneId: scene.id, id: clip.id });
                  }
                : undefined
            }
          />
        </div>
      </div>
    ),
    visual: track ? (
      <><SubtitleLibraryHelp/><SubtitleDesigner
        track={track}
        locked={pending || busy || !!mixDraft || !!timelineDraft}
        dirty={!!tool}
        onSave={acceptTool}
        onDiscard={() => setTool(null)}
        onPatch={(patch) => {
          if (pending || busy || mixDraft || timelineDraft) return;
          const probe = new StudioDocument(p);
          const r = probe.edit((candidate) => {
            const t = candidate.scenes
              .find((s) => s.id === scene.id)
              ?.subtitles.find((t) => t.id === track.id);
            if (!t) throw new Error("Subtitle track missing");
            Object.assign(t, patch);
          });
          if (r.success) {
            setTool(probe.getSnapshot().production);
            setIssue("");
          } else setIssue(r.issues.map((i) => i.message).join("\n"));
        }}
      /></>
    ) : scope.kind === "audio" ? (
      <AudioTools
        scene={scene}
        fps={p.settings.fps}
        selected={scope.kind === "audio" ? scope.id : null}
        locked={
          pending ||
          busy ||
          !!timelineDraft ||
          (!!tool && scope.kind !== "audio")
        }
        pending={!!tool && scope.kind === "audio"}
        references={p.resources}
        onPrepared={(resource, key) => {
          if (pending || busy || timelineDraft || mixDraft) return;
          const probe = new StudioDocument(p);
          const result = probe.edit((candidate) => {
            attachPreparedNarration(candidate, scene.id, scope.id, resource, key);
          });
          if (result.success) setTool(probe.getSnapshot().production);
          else setIssue(result.issues.map((item) => item.message).join("\n"));
        }}
        onSelect={(id) =>
          choose(
            id
              ? { kind: "audio", sceneId: scene.id, id }
              : { kind: "scene", sceneId: scene.id, id: scene.id },
          )
        }
        onPatch={(patch: Partial<AudioElement>) => {
          if (scope.kind !== "audio" || pending || busy || timelineDraft)
            return;
          const probe = new StudioDocument(p);
          const r = probe.edit(updateAudio(scene.id, scope.id, patch));
          if (r.success) {
            setTool(probe.getSnapshot().production);
            setIssue("");
          } else setIssue(r.issues.map((i) => i.message).join("\n"));
        }}
        onSave={acceptTool}
        onDiscard={() => setTool(null)}
        onAdd={(a) => {
          if (structural(addAudio(scene.id, a)))
            choose({ kind: "audio", sceneId: scene.id, id: a.id });
        }}
        onDelete={(id) => {
          if (structural(removeAudio(scene.id, id)))
            choose({ kind: "scene", sceneId: scene.id, id: scene.id });
        }}
      />
    ) : (
      <div className="space-y-3 p-3 text-xs">
        <p className="font-semibold">{scene.name}</p>
        {tool && scope.kind === "visual" && (
          <div className="flex gap-1">
            <button className={button} onClick={acceptTool}>
              Save visual edits
            </button>
            <button className={button} onClick={() => setTool(null)}>
              Discard visual edits
            </button>
          </div>
        )}
        {visual ? (
          <fieldset
            disabled={pending || !!timelineDraft}
            className="space-y-3 disabled:opacity-50"
          >
            <label className="block">
              Name
              <input
                key={visual.id + visual.name}
                defaultValue={visual.name}
                onBlur={(e) => {
                  if (e.target.value.trim() && e.target.value !== visual.name)
                    patchVisual({ name: e.target.value.trim() });
                }}
                className="block w-full rounded border border-border bg-page p-2"
              />
            </label>
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={visual.enabled}
                onChange={(e) => patchVisual({ enabled: e.target.checked })}
              />
              Visible
            </label>
            {(["startFrame", "durationInFrames"] as const).map((k) => (
              <label key={visual.id + k + visual[k]} className="block">
                {k}
                <input
                  type="number"
                  min={k === "startFrame" ? 0 : 1}
                  step={1}
                  defaultValue={visual[k]}
                  onBlur={(e) => {
                    const n = e.target.valueAsNumber;
                    if (Number.isInteger(n) && n !== visual[k])
                      patchVisual({ [k]: n });
                  }}
                  className="block w-full rounded border border-border bg-page p-2"
                />
              </label>
            ))}
            <p className="text-muted">
              Controls appear for authored properties. Visual code must consume
              them. Rotation units follow the visual source (Three.js normally
              uses radians).
            </p>
            {vectorKeys.map((k) => {
              const values = readVector(visual.properties[k]);
              if (!values) return null;
              return (
                <div key={k}>
                  <p>{k}</p>
                  <div className="flex gap-1">
                    {axes.map((axis) => (
                      <label
                        key={visual.id + k + axis + values[axis]}
                        className="min-w-0 flex-1"
                      >
                        {axis.toUpperCase()}
                        <input
                          type="number"
                          step="0.1"
                          defaultValue={values[axis]}
                          onBlur={(e) => {
                            const n = e.target.valueAsNumber;
                            if (
                              Number.isFinite(n) &&
                              (n !== values[axis] ||
                                Array.isArray(visual.properties[k]))
                            )
                              property(k, { ...values, [axis]: n });
                          }}
                          className="w-full rounded border border-border bg-page p-1"
                        />
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {typeof visual.properties.background === "string" && (
              <label className="block">
                Background
                <input
                  className="w-full bg-page border border-border"
                  key={visual.id + visual.properties.background}
                  defaultValue={visual.properties.background}
                  onBlur={(e) => property("background", e.target.value)}
                />
              </label>
            )}
            {typeof visual.properties.color === "string" &&
              /^#[0-9a-f]{6}$/i.test(visual.properties.color) && (
                <label className="block">
                  Color
                  <input
                    type="color"
                    value={visual.properties.color}
                    onChange={(e) => property("color", e.target.value)}
                  />
                </label>
              )}
            {typeof visual.properties.lightIntensity === "number" && (
              <label className="block">
                Light intensity
                <input
                  key={visual.id + String(visual.properties.lightIntensity)}
                  type="number"
                  min="0"
                  step="0.1"
                  defaultValue={visual.properties.lightIntensity}
                  onBlur={(e) => {
                    if (
                      Number.isFinite(e.target.valueAsNumber) &&
                      e.target.valueAsNumber >= 0 &&
                      e.target.valueAsNumber !==
                        visual.properties.lightIntensity
                    )
                      property("lightIntensity", e.target.valueAsNumber);
                  }}
                  className="w-full rounded border border-border bg-page p-1"
                />
              </label>
            )}
            {!vectorKeys.some((k) => readVector(visual.properties[k])) &&
              !(
                typeof visual.properties.color === "string" &&
                /^#[0-9a-f]{6}$/i.test(visual.properties.color)
              ) &&
              typeof visual.properties.lightIntensity !== "number" && (
                <p className="text-muted">
                  No compatible Inspector properties declared. Add properties
                  and consume them in visual source.
                </p>
              )}
            <div className="flex flex-wrap gap-1">
              <button
                className={button}
                onClick={() => {
                  const v = createVisual(
                    "Child visual",
                    visual.durationInFrames,
                  );
                  if (structural(addVisual(scene.id, v, visual.id))) {
                    setOpenVisuals((old) => [...new Set([...old, visual.id])]);
                    choose({ kind: "visual", sceneId: scene.id, id: v.id });
                  }
                }}
              >
                + Child
              </button>
              <button
                className={button}
                onClick={() =>
                  visualAction((list) => duplicateVisual(list, visual.id))
                }
              >
                Duplicate
              </button>
              <button
                className={button}
                disabled={hit?.index === 0}
                onClick={() =>
                  visualAction((list) => moveVisual(list, visual.id, -1))
                }
              >
                Earlier
              </button>
              <button
                className={button}
                disabled={hit?.index === (hit?.list.length ?? 0) - 1}
                onClick={() =>
                  visualAction((list) => moveVisual(list, visual.id, 1))
                }
              >
                Later
              </button>
              <button
                className={button}
                onClick={() => {
                  if (
                    window.confirm("Delete visual and its children?") &&
                    structural(removeVisual(scene.id, visual.id))
                  )
                    choose({ kind: "scene", sceneId: scene.id, id: scene.id });
                }}
              >
                Delete
              </button>
            </div>
          </fieldset>
        ) : (
          <>
            <p className="text-muted">
              Select a visual in the horizontal hierarchy.
            </p>
            <button
              className={button}
              disabled={pending}
              onClick={() => {
                const v = createVisual("New visual", scene.durationInFrames);
                if (structural(addVisual(scene.id, v))) {
                  setHierarchy(true);
                  setBranch("visuals");
                  choose({ kind: "visual", sceneId: scene.id, id: v.id });
                }
              }}
            >
              + Visual
            </button>
          </>
        )}
      </div>
    ),
    audio: (
      <StudioMixer
        runtime={runtime}
        mix={mixDraft ?? readMix(p.properties.audioMixer)}
        dirty={!!mixDraft}
        locked={pending || busy || !!tool || !!timelineDraft}
        onChange={setMixDraft}
        onDiscard={() => setMixDraft(null)}
        onSave={() => {
          if (!mixDraft) return;
          const r = doc.edit((candidate) => {
            candidate.properties.audioMixer = JSON.parse(
              JSON.stringify(mixDraft),
            );
          });
          if (r.success) setMixDraft(null);
          else setIssue(r.issues.map((i) => i.message).join("\n"));
        }}
      />
    ),
    timeline: (
      <MasterTimeline
        production={p}
        runtime={runtime}
        scope={scope}
        locked={pending || busy || !!tool || !!mixDraft}
        dirty={!!timelineDraft}
        onSave={() => {
          if (!timelineDraft) return;
          const r = doc.edit((candidate) =>
            Object.assign(candidate, structuredClone(timelineDraft)),
          );
          if (r.success) {
            setTimelineDraft(null);
            setIssue("");
          } else setIssue(r.issues.map((i) => i.message).join("\n"));
        }}
        onDiscard={() => {
          setTimelineDraft(null);
          setIssue("");
        }}
        onSelect={(next) => {
          if (timelineDraft) {
            setScope(next);
            setMode("json");
            setDraft(null);
          } else if (!choose(next)) return false;
          if (next.kind !== "production") setSelected(next.sceneId);
          return true;
        }}
        onEdit={(command) => {
          if (pending || busy || tool || mixDraft) return false;
          const probe = new StudioDocument(p);
          const r = probe.edit(command);
          if (r.success) {
            setTimelineDraft(probe.getSnapshot().production);
            setIssue("");
          } else setIssue(r.issues.map((i) => i.message).join("\n"));
          return r.success;
        }}
      />
    ),
  };
  return (
    <div className="flex h-full min-h-0 flex-col bg-page text-text">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface p-2">
        <strong className="mr-2 text-sm">{p.title}</strong>
        {scene.prerender && <>
          <button className={button} onClick={() => {
            const current = scene.prerender!;
            const mode = current.mode === "coded" ? "video" : "coded";
            if (mode === "video" && p.settings.mode !== "timeline" &&
                !window.confirm("Prerendered video cannot respond to authored scene interactions. Enable video for this scene?")) return;
            structural(updateScene(scene.id, { prerender: { ...current, mode } }));
          }}>{scene.prerender.mode === "coded" ? "Use prerendered video" : "Use coded rendering"}</button>
          <button className={button} onClick={() => structural(updateScene(scene.id, { prerender: undefined }))}>Remove prerender</button>
        </>}
        <button className={button} aria-expanded={library} onClick={() => setLibrary(!library)}>
          Resource Library
        </button>
        <button className={button} aria-expanded={videoExport}
          onClick={() => { setOpenedVideoExport(true); setVideoExport(!videoExport); }}>Export MP4</button>
        <button className={button} aria-expanded={subtitlesExport} onClick={() => setSubtitlesExport(!subtitlesExport)}>
          Export subtitles
        </button>
        <span className="text-xs text-muted">
          {timelineDraft
            ? "Pending timeline edits"
            : tool
              ? "Pending tool edits"
              : pending
                ? "Unapplied JSON"
                : snapshot.dirty
                  ? "Unsaved changes"
                  : "Saved baseline"}
        </span>
        <button
          className={button}
          disabled={
            pending ||
            !!tool ||
            !!timelineDraft ||
            !!mixDraft ||
            busy ||
            !snapshot.canUndo
          }
          onClick={() => {
            doc.undo();
            choose({ kind: "production" });
          }}
        >
          Undo
        </button>
        <button
          className={button}
          disabled={
            pending ||
            !!tool ||
            !!timelineDraft ||
            !!mixDraft ||
            busy ||
            !snapshot.canRedo
          }
          onClick={() => {
            doc.redo();
            choose({ kind: "production" });
          }}
        >
          Redo
        </button>
        <button
          className={button}
          disabled={!canEdit || busy || pending || !!tool || !!mixDraft || !!timelineDraft}
          onClick={() => void persist()}
        >
          Save production
        </button>
        <button
          className={button}
          disabled={!canEdit || busy || pending || !!tool || !!mixDraft || !!timelineDraft}
          onClick={() => void persist(true)}
        >
          Save as version
        </button>
        <button
          className={button}
          disabled={busy}
          onClick={() => restoreProduction(saved)}
        >
          Discard all
        </button>
        <button className={button} onClick={() => setHistory((v) => !v)}>
          Versions ({versions.length})
        </button>
        <span role="status" className="text-xs">
          {saveStatus}
        </span>
        <div className="ml-auto flex flex-wrap gap-1">
          {panels.map((id) => (
            <button
              key={id}
              aria-pressed={visible(id)}
              className={`${button} ${visible(id) ? "bg-soft" : ""}`}
              onClick={() => {
                toggle(id);
                if (expanded === id) setExpanded(null);
              }}
            >
              {names[id]}
            </button>
          ))}
          <button
            className={button}
            onClick={() => {
              setLayout(defaults);
              setExpanded(null);
            }}
          >
            Reset layout
          </button>
        </div>
      </div>
      {openedVideoExport && <div hidden={!videoExport}><Suspense fallback={<AdminPlaceholder variant="editor" label="Loading MP4 export" />}>
        <VideoExport production={snapshot.production} sceneId={scene.id}
          locked={!videoExport || pending || !!tool || !!timelineDraft || !!mixDraft}
          onAssociate={async (sceneId, prerender) => {
            const current = doc.getSnapshot();
            const target = current.production.scenes.find((item) => item.id === sceneId);
            if (!target || prerender.fingerprint !== await sceneFingerprint(current.production, target) ||
                current.revision !== doc.getSnapshot().revision)
              throw new Error("The scene changed since export. Export it again before attaching a prerender.");
            if (!structural(updateScene(sceneId, { prerender }))) throw new Error("Finish pending Studio edits.");
          }} />
      </Suspense></div>}
      {subtitlesExport && <Suspense fallback={<AdminPlaceholder variant="editor" label="Loading subtitle export" />}>
        <SubtitleExport production={snapshot.production} sceneId={scene.id} />
      </Suspense>}
      {library && (
        <div className="max-h-56 shrink-0 overflow-auto bg-surface">
          <Suspense fallback={<AdminPlaceholder variant="list" label="Loading Resource Library" />}><ResourceLibrary
            references={p.resources}
            onInsert={(revision, placement) => {
              const result = insertLibraryResource(scene, revision, placement);
              if (!structural(result.command)) return;
              if (result.visual) choose({ kind: "visual", sceneId: scene.id, id: result.visual.id });
              if (result.audio) choose({ kind: "audio", sceneId: scene.id, id: result.audio.id });
            }}
            onUpdate={(id, revision, parameters) => structural(updateLibraryReference(id, revision, parameters))}
            onRemove={(id) => structural(removeLibraryReference(id))}
          /></Suspense>
          {issue && <p role="alert" className="px-3 pb-2 text-xs text-red-500">{issue}</p>}
        </div>
      )}
      {history && (
        <div className="max-h-48 overflow-auto border-b border-border p-2 text-xs">
          {versions.length === 0
            ? "No saved versions"
            : versions.map((v, i) => (
                <div key={v.id} className="flex items-center gap-2 p-1">
                  <strong>
                    Version {i + 1}: {v.name}
                  </strong>
                  <span>
                    {v.description} · {new Date(v.createdAt).toLocaleString()}
                  </span>
                  <button
                    className={button}
                    disabled={busy}
                    onClick={() => { void manageVersion(v, false); }}
                  >
                    {canEdit ? "Restore" : "Preview version"}
                  </button>
                  {publishedRevision === v.id ? <span className="text-accent">Published</span> :
                    canPublish && !v.production && <button className={button} disabled={busy}
                      onClick={() => { void manageVersion(v, true); }}>Publish version</button>}
                </div>
              ))}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {
          <div className="flex h-full min-h-[620px] min-w-[850px] flex-col p-1">
            <div
              className="flex min-h-[240px] flex-1"
              style={{
                display:
                  expanded === "audio" || expanded === "timeline"
                    ? "none"
                    : undefined,
              }}
            >
              {shown("code") && (
                <>
                  <div
                    className="shrink-0"
                    style={{
                      width: expanded === "code" ? "100%" : layout.left,
                    }}
                  >
                    {panel("code", content.code)}
                  </div>
                  <Handle
                    vertical={false}
                    label="Resize code panel"
                    onDelta={(d) => resize("left", d)}
                  />
                </>
              )}
              <div
                className="min-w-[220px] flex-1"
                style={{ display: shown("preview") ? undefined : "none" }}
              >
                {panel("preview", content.preview)}
              </div>
              {shown("visual") && (
                <>
                  <Handle
                    vertical={false}
                    label="Resize visual tools"
                    onDelta={(d) => resize("right", -d)}
                  />
                  <div
                    className="shrink-0"
                    style={{
                      width: expanded === "visual" ? "100%" : layout.right,
                    }}
                  >
                    {panel("visual", content.visual)}
                  </div>
                </>
              )}
            </div>
            {shown("audio") && (
              <>
                <Handle
                  vertical
                  label="Resize audio tools"
                  onDelta={(d) => resize("audio", -d)}
                />
                <div
                  className="shrink-0"
                  style={{
                    height: expanded === "audio" ? "100%" : layout.audio,
                  }}
                >
                  {panel("audio", content.audio)}
                </div>
              </>
            )}
            {shown("timeline") && (
              <>
                <Handle
                  vertical
                  label="Resize timeline"
                  onDelta={(d) => resize("timeline", -d)}
                />
                <div
                  className="shrink-0"
                  style={{
                    height: expanded === "timeline" ? "100%" : layout.timeline,
                  }}
                >
                  {panel("timeline", content.timeline)}
                </div>
              </>
            )}
          </div>
        }
      </div>
    </div>
  );
}

