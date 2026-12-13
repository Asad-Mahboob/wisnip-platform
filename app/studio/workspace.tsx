import { flowAspectRange } from "../runtime/visual/viewport";
import { attachPreparedNarration, narrationFromSubtitles, narrationSourceIdentity } from "./narration-commands";
import { publishStudioContext } from "../ai/studio-context";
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
import { autosaveWorking, discardAutosave, loadArchive, loadAutosave, loadSavedProduction, publishSavedProduction, saveArchive, type SavedVersion, type StoredAutosave, type StudioOpening } from "./persistence";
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
  locateVisual,
  duplicateVisual,
  moveVisual,
} from "./visual-authoring";
import { updateVisual, removeVisual } from "./commands";
import { scopedText, scopeValue, applyAuthoring, changedVisualSources, type Scope, type Creation } from "./scoped-editor";
import type { VisualElement } from "../production/types";
import { createProduction } from "../production/create";
import type { Production } from "../production/types";
import { AdminPlaceholder } from "../components/admin/admin-loading";
import { useBlocker } from "react-router";

import { InteractionPanel } from "./interaction-panel";
const VideoExport = lazy(() => import("./video-export-panel").then(module => ({ default: module.ExportPanel })));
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
export function StudioWorkspace({ opening, canEdit = true, canPublish = true, editionTheme, presentation }: {
  opening?: Promise<StudioOpening>; canEdit?: boolean; canPublish?: boolean;
  editionTheme?: import("../public/theme").EditionStyle;
  presentation?: import("../public/theme").ProductionPresentation;
} = {}) {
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
      publishedRevision={publishedRevision} setPublishedRevision={setPublishedRevision} loadedVersion={loadedVersion} canEdit={canEdit} canPublish={canPublish}
      editionTheme={editionTheme} presentation={presentation} />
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
  editionTheme,
  presentation,
}: {
  doc: StudioDocument;
  versions: SavedVersion[];
  setVersions: (v: SavedVersion[]) => void;
  publishedRevision: string | null;
  setPublishedRevision: (id: string) => void;
  loadedVersion: number;
  canEdit: boolean;
  canPublish: boolean;
  editionTheme?: import("../public/theme").EditionStyle;
  presentation?: import("../public/theme").ProductionPresentation;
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
  // Autosave: dirty drafts go to this user's autosave slot after a quiet period. Autosaves never
  // create revisions and are cleared when a version is saved.
  const autosavedRevision = useRef<unknown>(null);
  const [recovery, setRecovery] = useState<StoredAutosave | null>(null);
  useEffect(() => {
    if (!canEdit || loadedVersion < 1) return;
    let active = true;
    loadAutosave(snapshot.production.id).then((stored) => {
      if (active && stored && JSON.stringify(stored.production) !== JSON.stringify(doc.getSnapshot().production)) setRecovery(stored);
    }, () => {});
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!canEdit || loadedVersion < 1 || !snapshot.dirty || recovery || autosavedRevision.current === snapshot.revision) return;
    const timer = setTimeout(() => {
      const current = doc.getSnapshot();
      autosaveWorking(current.production, expectedVersion.current).then(() => {
        autosavedRevision.current = current.revision;
        setSaveStatus("Draft autosaved " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }));
      }, () => setSaveStatus("Autosave unavailable"));
    }, 20_000);
    return () => clearTimeout(timer);
  }, [snapshot.dirty, snapshot.revision, canEdit, loadedVersion, recovery, doc]);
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
  const [audioInspector, setAudioInspector] = useState(false);
  const [creation, setCreation] = useState<Creation>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const selectedVisualButton = useRef<HTMLButtonElement>(null);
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
    if (mode === "import" || creation) return "";
    return scopedText(p, scope);
  }, [p, scope, mode, creation, visual?.code?.source]);
  useEffect(() => {
    if (scope.kind !== "production" && !scopeValue(p, scope) && draft === null) {
      setAudioInspector(false);
      setScope({ kind: "scene", sceneId: scene.id, id: scene.id });
      setSelected(scene.id);
      setMode("json");
    }
  }, [p, scope, scene.id, draft]);
  useEffect(() => {
    if (hierarchy && branch === "visuals") selectedVisualButton.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [scope, hierarchy, branch, openVisuals]);
  const components = useMemo(() => {
    const items: { kind: "visual" | "audio" | "subtitle"; id: string; label: string }[] = [];
    function addVisuals(visuals: VisualElement[], parent = "") {
      for (const item of visuals) {
        const label = parent + item.name;
        items.push({ kind: "visual", id: item.id, label: "Visual · " + label });
        addVisuals(item.children, label + " / ");
      }
    }
    addVisuals(scene.visuals);
    for (const clip of scene.audio) items.push({ kind: "audio", id: clip.id,
      label: (clip.source.type === "narration" ? "Narration · " : "Audio · ") + clip.name });
    for (const track of scene.subtitles) items.push({ kind: "subtitle", id: track.id,
      label: "Subtitle · " + track.label + " (" + track.language + ")" });
    return items;
  }, [scene]);
  const previewMix = useMemo(() => mixDraft ?? readMix(p.properties.audioMixer), [mixDraft, p.properties.audioMixer]);
  const pending = draft !== null && (draft !== canonical || (mode === "source" && language !== (visual?.code?.language ?? "jsx")));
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
  function choose(next: Scope, keepSource = false) {
    if (busy) return false;
    if (!creation && mode !== "import" && next.kind === scope.kind &&
        (next.kind === "production" || (scope.kind !== "production" && next.id === scope.id))) return true;
    if (tool || mixDraft || timelineDraft) {
      setIssue("Save or discard tool edits first.");
      return false;
    }
    if (pending && !window.confirm("Discard unapplied scoped edits?"))
      return false;
    setDraft(null);
    setIssue("");
    setCreation(undefined);
    setAudioInspector(next.kind === "audio");
    setScope(next);
    if (next.kind !== "production") setSelected(next.sceneId);
    if (keepSource && mode === "source" && next.kind === "visual") {
      const nextScene = p.scenes.find(item => item.id === next.sceneId);
      setLanguage((nextScene && locateVisual(nextScene.visuals, next.id)?.value.code?.language) ?? "jsx");
    } else setMode("json");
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
  async function commit(validateOnly = false) {
    if (tool || busy || timelineDraft || mixDraft || (!canEdit && !validateOnly)) return;
    setBusy(true);
    try {
      const text = draft ?? canonical;
      const current = doc.getSnapshot().production;
      const authored = mode === "source" ? undefined : applyAuthoring(current,
        mode === "import" ? { kind: "production" } : scope, text, { create: creation, replace: mode === "import" });
      const source = mode === "source" ? { language, source: text } : undefined;
      const sources = source ? [{ code: source, path: "visual.code" }]
        : authored ? changedVisualSources(current, authored.production) : [];
      if (authored) {
        const before = new Set(current.resources.map(ref => JSON.stringify([ref.resourceId, ref.revisionId])));
        for (const item of current.scenes) {
          if (item.prerender) before.add(JSON.stringify([item.prerender.resourceId, item.prerender.revisionId]));
        }
        const added = new Map<string, { resourceId: string; revisionId: string; path: string }>();
        function check(ref: { resourceId: string; revisionId: string }, path: string) {
          const key = JSON.stringify([ref.resourceId, ref.revisionId]);
          if (!before.has(key) && !added.has(key)) added.set(key, { ...ref, path });
        }
        authored.production.resources.forEach((ref, index) => check(ref, "resources." + index));
        authored.production.scenes.forEach((item, index) => {
          if (item.prerender) check(item.prerender, "scenes." + index + ".prerender");
        });
        if (added.size) {
          const { fetchLibraryRevision } = await import("./resource-library");
          const revisions = [...added.values()];
          for (let index = 0; index < revisions.length; index += 8) {
            await Promise.all(revisions.slice(index, index + 8).map(async ref => {
              try {
                const found = await fetchLibraryRevision(ref.resourceId, ref.revisionId, AbortSignal.timeout(10_000));
                if (found.id !== ref.resourceId || found.revisionId !== ref.revisionId)
                  throw new Error("Returned revision does not match the supplied reference.");
              } catch (error) {
                throw new Error(ref.path + ": " + (error instanceof Error ? error.message : String(error)));
              }
            }));
          }
        }
      }
      if (sources.length) {
        await import("../runtime/visual/typescript-transpiler");
        const { compileVisual } = await import("../runtime/visual/compiler");
        for (const item of sources) {
          const result = compileVisual(item.code);
          if (!result.success) throw new Error(item.path + ": " + result.errors.join("\n"));
        }
      }
      const command = (candidate: Production) => {
        if (authored) Object.assign(candidate, authored.production);
        else {
          if (!visual) throw new Error("Select a visual.");
          updateVisual(scene.id, visual.id, { code: { language, source: text } })(candidate);
        }
      };
      if (validateOnly) {
        const result = authored ? { success: true as const } : new StudioDocument(current).edit(command);
        setIssue(result.success ? "Valid production" : result.issues.map(i => i.path + ": " + i.message).join("\n"));
        return;
      }
      if (mode === "import" && !window.confirm("Replace this production content? Undo is available.")) return;
      const result = doc.edit(command);
      if (!result.success) {
        setIssue(result.issues.map(i => i.path + ": " + i.message).join("\n"));
        return;
      }
      setDraft(null);
      setIssue("");
      if (authored) {
        setScope(authored.scope);
        setAudioInspector(authored.scope.kind === "audio");
        setCreation(undefined);
        setMode("json");
        if (authored.scope.kind !== "production") setSelected(authored.scope.sceneId);
        else if (!authored.production.scenes.some(item => item.id === selected)) setSelected(authored.production.scenes[0].id);
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  function changeMode(next: "json" | "source" | "import") {
    if (tool || timelineDraft || mixDraft || busy) {
      setIssue("Save or discard tool edits first.");
      return;
    }
    if (pending && !window.confirm("Discard unapplied edits?")) return;
    setDraft(null);
    setCreation(undefined);
    setIssue("");
    setMode(next);
    if (next === "source") setLanguage(visual?.code?.language ?? "jsx");
  }
  function createFromJson(kind: Creation["kind"], child = false) {
    if (!canEdit || tool || busy || timelineDraft || mixDraft) return;
    if (pending && !window.confirm("Discard unapplied edits?")) return;
    setIssue("");
    setDraft(null);
    setMode("json");
    setCreation({ kind, sceneId: scene.id, parentId: child ? visual?.id : undefined });
  }
  function selectVisualComponent(sceneId: string, id: string, reveal = false) {
    const target = p.scenes.find(item => item.id === sceneId);
    if (!target) return false;
    function ancestors(items: VisualElement[], parents: string[]): string[] | undefined {
      for (const item of items) {
        if (item.id === id) return parents;
        const nested = ancestors(item.children, [...parents, item.id]);
        if (nested) return nested;
      }
    }
    const parents = ancestors(target.visuals, []);
    if (!parents || !choose({ kind: "visual", sceneId, id }, true)) return false;
    setOpenVisuals(current => [...new Set([...current, ...parents])]);
    if (reveal) {
      setHierarchy(true);
      setBranch("visuals");
      setLayout(current => current.hidden.includes("visual")
        ? { ...current, hidden: current.hidden.filter(panel => panel !== "visual") } : current);
    }
    return true;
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
      const { version, revision, deduplicated } = await saveArchive(
        { production: current.production, versions: next },
        named,
        expectedVersion.current,
      );
      expectedVersion.current = version;
      setSaved(current.production);
      // Identical content reuses the existing revision instead of adding a duplicate version.
      if (named && revision && versions.some((v) => v.id === revision)) setSaveStatus("No changes since that version; reused it");
      else if (named && revision) setVersions([...versions, { ...next.at(-1)!, id: revision, production: undefined }]);
      else if (named) setVersions(next);
      doc.markSaved(current.revision);
      autosavedRevision.current = current.revision;
      if (!(named && deduplicated)) setSaveStatus(named ? "Version saved" : "Saved to Supabase");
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
    setCreation(undefined);
    setAudioInspector(false);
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
          ref={scope.kind === "visual" && scope.id === v.id ? selectedVisualButton : undefined}
          aria-pressed={scope.kind === "visual" && scope.id === v.id}
          onClick={() => selectVisualComponent(scene.id, v.id)}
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
  // Tell the AI panel what is open, so it inspects the right production and never overwrites unsaved work.
  useEffect(() => {
    publishStudioContext({ productionId: snapshot.production.id, sceneId: scene.id, sceneName: scene.name, unsaved,
      mode: snapshot.production.settings.mode });
  }, [snapshot.production.id, scene.id, scene.name, unsaved, snapshot.production.settings.mode]);
  useEffect(() => () => publishStudioContext(undefined), []);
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
          <select aria-label="Edit scene" value={!creation && mode !== "import" && scope.kind === "scene" ? scene.id : ""}
            disabled={busy} onChange={event => { if (event.target.value) selectScene(event.target.value); }}>
            <option value="">Scenes</option>
            {p.scenes.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select aria-label="Edit scene component"
            value={!creation && scope.kind !== "production" && scope.kind !== "scene" ? scope.id : ""}
            disabled={!components.length || busy}
            onChange={event => {
              const item = components.find(component => component.id === event.target.value);
              if (item?.kind === "visual") selectVisualComponent(scene.id, item.id);
              else if (item) choose({ kind: item.kind, sceneId: scene.id, id: item.id });
            }}>
            <option value="">Scene components</option>
            {components.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <select aria-label="Create from JSON" value="" disabled={!canEdit || !!tool || busy || !!timelineDraft || !!mixDraft}
            onChange={event => {
              const value = event.target.value;
              if (value) createFromJson(value === "child" ? "visual" : value as Creation["kind"], value === "child");
            }}>
            <option value="">New from JSON</option>
            <option value="scene">Scene</option>
            <option value="visual">Visual</option>
            {visual && <option value="child">Child visual</option>}
            <option value="narration">Narration</option>
            <option value="audio">Audio</option>
            <option value="subtitle">Subtitle</option>
          </select>
          {visual && !creation && mode !== "import" && (
            <button
              className={button}
              onClick={() => changeMode(mode === "source" ? "json" : "source")}
            >
              {mode === "source" ? "Visual JSON" : "Visual source"}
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
            {mode === "import" ? "Import production" : creation ? "New " + creation.kind : scope.kind === "audio" && scene.audio.find(clip => clip.id === scope.id)?.source.type === "narration" ? "narration" : scope.kind}
          </span>
          <button className={button} disabled={busy || !!tool || !!mixDraft || !!timelineDraft} onClick={() => void commit(true)}>
            Validate
          </button>
          <button
            className={button}
            disabled={!canEdit || busy || !!tool || !!mixDraft || !!timelineDraft || (!pending && mode !== "source")}
            onClick={() => void commit()}
          >
            Apply
          </button>
          <button className={button} onClick={() => {
            void Promise.resolve().then(() => navigator.clipboard.writeText(draft ?? canonical)).then(() => setIssue("Copied")).catch(() => {
              editor.current?.focus();
              editor.current?.select();
              setIssue("Use your browser’s copy command to copy the selected text.");
            });
          }}>Copy</button>
          <button
            className={button}
            disabled={!pending}
            onClick={() => {
              setDraft(null);
              if (mode === "source") setLanguage(visual?.code?.language ?? "jsx");
              setIssue("");
            }}
          >
            Discard
          </button>
        </div>
        <textarea
          ref={editor}
          aria-label={mode === "source" ? "Visual source" : "Production JSON"}
          placeholder={creation ? "Paste " + creation.kind + " JSON" : mode === "import" ? "Paste complete production JSON" : undefined}
          spellCheck={false}
          className="min-h-0 flex-1 resize-none bg-page p-3 font-mono text-xs outline-none"
          value={draft ?? canonical}
          readOnly={!canEdit || !!tool || busy || !!timelineDraft || !!mixDraft}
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
            editionTheme={editionTheme}
            presentation={presentation}
            selected={scene.id}
            visible={shown("preview")}
            onRuntime={setRuntime}
            selectedVisual={scope.kind === "visual" ? scope.id : undefined}
            onSelectVisual={(sceneId, id) => id === sceneId ? selectScene(sceneId) : selectVisualComponent(sceneId, id, true)}
            mix={previewMix}
            onPrepareNarration={prepareNarration}
            onResponsiveChange={(on) => structural((draft) => {
              if (on) draft.settings.responsive = { ...flowAspectRange };
              else delete draft.settings.responsive;
            })}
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
    ) : scope.kind === "audio" || audioInspector ? (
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
        onPrepared={(clipId, resource, key) => {
          if (scope.kind !== "audio" || scope.id !== clipId) return;
          if (pending || busy || timelineDraft || mixDraft) return;
          const probe = new StudioDocument(p);
          const result = probe.edit((candidate) => {
            attachPreparedNarration(candidate, scene.id, clipId, resource, key);
          });
          if (result.success) setTool(probe.getSnapshot().production);
          else setIssue(result.issues.map((item) => item.message).join("\n"));
        }}
        onSelect={id => {
          if (choose(id ? { kind: "audio", sceneId: scene.id, id } : { kind: "scene", sceneId: scene.id, id: scene.id })) {
            setAudioInspector(true);
          }
        }}
        onPatch={(patch: Partial<AudioElement>) => {
          if (scope.kind !== "audio" || pending || busy || timelineDraft)
            return;
          const clipId = scope.id;
          const probe = new StudioDocument(p);
          const r = probe.edit(candidate => {
            const clip = candidate.scenes.find(item => item.id === scene.id)?.audio.find(item => item.id === clipId);
            if (!clip) throw new Error("The selected audio clip no longer exists.");
            const previous = narrationSourceIdentity(clip);
            updateAudio(scene.id, clipId, patch)(candidate);
            if (previous !== narrationSourceIdentity(clip) && clip.source.type === "narration") {
              delete clip.source.preparedKey;
              delete clip.source.preparedResourceRefId;
            }
          });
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
          if (structural(removeAudio(scene.id, id)) && choose({ kind: "scene", sceneId: scene.id, id: scene.id }))
            setAudioInspector(true);
        }}
      />
    ) : (
      <div className="space-y-3 p-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <p className="font-semibold">{scene.name}</p>
          <button className={button} onClick={() => {
            if (choose({ kind: "scene", sceneId: scene.id, id: scene.id })) setAudioInspector(true);
          }}>Audio clips</button>
        </div>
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
            {(p.settings.mode === "hybrid" || p.interaction || scope.kind === "production") && (
              <InteractionPanel production={p} runtime={runtime} sceneId={scene.id}
                canEdit={canEdit && !pending && !timelineDraft && !tool} onEdit={(command) => structural(command)} />
            )}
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
          } else if (next.kind === "visual") {
            if (!selectVisualComponent(next.sceneId, next.id)) return false;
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
          onClick={() => { setOpenedVideoExport(true); setVideoExport(!videoExport); }}>Export</button>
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
        {recovery && <span role="alert" className="flex flex-wrap items-center gap-1 rounded border border-amber-500/50 px-2 py-0.5 text-xs">
          Unsaved autosave from {new Date(recovery.updatedAt).toLocaleString()}{recovery.baseVersion !== expectedVersion.current ? " (based on an older draft)" : ""}
          <button className={button} onClick={() => { restoreProduction(recovery.production, true); setRecovery(null); setSaveStatus("Autosave restored — save to keep it"); }}>Restore</button>
          <button className={button} onClick={() => { void discardAutosave(snapshot.production.id).catch(() => {}); setRecovery(null); }}>Discard</button>
        </span>}
        <div className="ml-auto flex flex-wrap gap-1">
          {(["Visual", "Code", "Split"] as const).map(view => (
            <button key={view} className={button}
              aria-pressed={!expanded && (view === "Split" ? visible("code") && visible("preview")
                : view === "Visual" ? visible("preview") && !visible("code") : visible("code") && !visible("preview"))}
              onClick={() => {
                setExpanded(null);
                setLayout(current => {
                  const hidden: Panel[] = current.hidden.filter(id => id !== "code" && id !== "preview");
                  if (view !== "Split") hidden.push(view === "Visual" ? "code" : "preview");
                  return { ...current, hidden };
                });
              }}>{view}</button>
          ))}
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
      {openedVideoExport && <div hidden={!videoExport}><Suspense fallback={<AdminPlaceholder variant="editor" label="Loading export" />}>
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

