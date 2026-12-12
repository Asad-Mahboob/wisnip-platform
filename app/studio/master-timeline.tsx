import { clipPeaks, subscribeWaveforms } from "./waveforms";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  Production,
  VisualElement,
  JsonObject,
} from "../production/types";
import type { ProductionRuntime } from "../runtime/production-runtime";
import type { Scope } from "./scoped-editor";
import {
  numericPaths,
  readKeys,
  readNumber,
  writeKeys,
  evaluateProperties,
  easings,
  type Easing,
} from "../production/keyframes";
type Row = {
  id: string;
  sceneId: string;
  kind: "scene" | "visual" | "audio" | "subtitle";
  trackId?: string;
  name: string;
  base: number;
  start: number;
  duration: number;
  limit: number;
  minDuration: number;
  depth: number;
  properties?: JsonObject;
};
const btn =
  "rounded border border-border px-2 py-1 text-xs disabled:opacity-40";
const clamp = (n: number, a: number, b: number) => Math.max(a, Math.min(b, n));
function rowsFor(p: Production): Row[] {
  let base = 0;
  const rows: Row[] = [];
  for (const s of p.scenes) {
    rows.push({
      id: s.id,
      sceneId: s.id,
      kind: "scene",
      name: s.name,
      base,
      start: 0,
      duration: s.durationInFrames,
      limit: s.durationInFrames,
      minDuration: Math.max(
        1,
        ...s.visuals.map((v) => v.startFrame + v.durationInFrames),
        ...s.audio.map((a) => a.startFrame + a.durationInFrames),
        ...s.subtitles.flatMap((t) =>
          t.cues.map((c) => c.startFrame + c.durationInFrames),
        ),
      ),
      depth: 0,
    });
    function walk(
      list: VisualElement[],
      origin: number,
      limit: number,
      depth: number,
    ) {
      for (const v of list) {
        rows.push({
          id: v.id,
          sceneId: s.id,
          kind: "visual",
          name: v.name,
          base: origin,
          start: v.startFrame,
          duration: v.durationInFrames,
          limit,
          minDuration: Math.max(
            1,
            ...v.children.map((c) => c.startFrame + c.durationInFrames),
            ...numericPaths(v.properties).flatMap((k) =>
              readKeys(v.properties, k).map((x) => x.frame + 1),
            ),
          ),
          depth,
          properties: v.properties,
        });
        walk(v.children, origin + v.startFrame, v.durationInFrames, depth + 1);
      }
    }
    walk(s.visuals, base, s.durationInFrames, 1);
    for (const a of s.audio)
      rows.push({
        id: a.id,
        sceneId: s.id,
        kind: "audio",
        name: a.name,
        base,
        start: a.startFrame,
        duration: a.durationInFrames,
        limit: s.durationInFrames,
        minDuration: Math.max(1, a.fadeInFrames + a.fadeOutFrames),
        depth: 1,
      });
    for (const t of s.subtitles)
      for (const c of t.cues)
        rows.push({
          id: c.id,
          sceneId: s.id,
          kind: "subtitle",
          trackId: t.id,
          name: `${t.label}: ${c.text}`,
          base,
          start: c.startFrame,
          duration: c.durationInFrames,
          limit: s.durationInFrames,
          minDuration: 1,
          depth: 1,
        });
    base += s.durationInFrames;
  }
  return rows;
}
function findVisual(
  list: VisualElement[],
  id: string,
): VisualElement | undefined {
  for (const v of list) {
    if (v.id === id) return v;
    const child = findVisual(v.children, id);
    if (child) return child;
  }
}
export function MasterTimeline({
  production: p,
  runtime,
  scope,
  locked,
  dirty,
  onSave,
  onDiscard,
  onSelect,
  onEdit,
}: {
  production: Production;
  runtime: ProductionRuntime | null;
  scope: Scope;
  locked: boolean;
  dirty: boolean;
  onSave: () => void;
  onDiscard: () => void;
  onSelect: (s: Scope) => boolean;
  onEdit: (fn: (p: Production) => void) => boolean;
}) {
  const [frame, setFrame] = useState(0),
    [zoom, setZoom] = useState(60),
    [snap, setSnap] = useState(true),
    [closed, setClosed] = useState<string[]>([]),
    [path, setPath] = useState(""),
    [cue, setCue] = useState<string | null>(null);
  const [ghost, setGhost] = useState<{
    id: string;
    start: number;
    duration: number;
  } | null>(null);
  const keyDrag = useRef<{ x: number } | null>(null);
  const drag = useRef<{
    row: Row;
    x: number;
    mode: "move" | "left" | "right";
    start: number;
    duration: number;
  } | null>(null);
  const rows = useMemo(() => rowsFor(p), [p]),
    total = p.scenes.reduce((n, s) => n + s.durationInFrames, 0),
    px = zoom / p.settings.fps,
    width = Math.max(1, total * px),
    selected = rows.find(
      (r) =>
        scope.kind !== "production" &&
        (r.kind === "subtitle"
          ? r.id === cue && r.trackId === scope.id
          : r.id === scope.id),
    );
  const props = selected?.properties;
  const paths = props ? numericPaths(props) : [];
  const activePath = paths.includes(path) ? path : (paths[0] ?? "");
  const keys = props ? readKeys(props, activePath) : [];
  const local = selected
    ? clamp(frame - selected.base - selected.start, 0, selected.duration - 1)
    : 0;
  const [, refreshWaveforms] = useState(0);
  useEffect(() => subscribeWaveforms(() => refreshWaveforms((n) => n + 1)), []);
  // The playhead moves every clock frame. Re-rendering every row (and its
  // waveform) for that kept the main thread busy enough to starve the
  // preview's frame scheduling, so the playhead and the frame label are
  // updated directly; React state (keyframe editing) follows when playback
  // pauses, ends or seeks.
  const timelineRef = useRef<HTMLDivElement>(null);
  const frameLabelRef = useRef<HTMLSpanElement>(null);
  const shownFrame = useRef(0);
  const pxRef = useRef(1);
  const showFrame = (value: number) => {
    shownFrame.current = value;
    // A transform on the playhead lines only: compositing, no style
    // recalculation or layout for the rest of the timeline.
    const transform = `translateX(${value * pxRef.current}px)`;
    timelineRef.current?.querySelectorAll<HTMLElement>("[data-playhead]").forEach((line) => { line.style.transform = transform; });
    if (frameLabelRef.current) frameLabelRef.current.textContent = String(value);
  };
  useEffect(() => {
    if (!runtime) return;
    let committed = runtime.getSnapshot().clock.frame;
    setFrame(committed);
    showFrame(committed);
    return runtime.subscribe((s) => {
      const value = s.clock.frame;
      showFrame(value);
      if (value === committed || s.clock.status === "playing") return;
      committed = value;
      setFrame(value);
    });
  }, [runtime]);
  // Elements mounted by a later render (rows, the label) and zoom changes pick up the latest frame.
  pxRef.current = px;
  useEffect(() => { showFrame(shownFrame.current); });
  function select(r: Row) {
    setCue(r.kind === "subtitle" ? r.id : null);
    return onSelect({
      kind: r.kind,
      sceneId: r.sceneId,
      id: r.trackId ?? r.id,
    } as Scope);
  }
  function editRow(r: Row, start: number, duration: number) {
    onEdit((candidate) => {
      const s = candidate.scenes.find((s) => s.id === r.sceneId);
      if (!s) throw Error("Scene missing");
      if (r.kind === "scene") {
        s.durationInFrames = duration;
        return;
      }
      const target =
        r.kind === "visual"
          ? findVisual(s.visuals, r.id)
          : r.kind === "audio"
            ? s.audio.find((a) => a.id === r.id)
            : s.subtitles
                .find((t) => t.id === r.trackId)
                ?.cues.find((c) => c.id === r.id);
      if (!target) throw Error("Track missing");
      target.startFrame = start;
      target.durationInFrames = duration;
    });
  }
  function updateKeys(next: typeof keys) {
    if (!selected || !props || !activePath) return;
    onEdit((candidate) => {
      const s = candidate.scenes.find((s) => s.id === selected.sceneId);
      const v = s && findVisual(s.visuals, selected.id);
      if (!v) throw Error("Visual missing");
      v.properties = writeKeys(
        v.properties,
        activePath,
        next.sort((a, b) => a.frame - b.frame),
      );
    });
  }
  return (
    <div className="flex h-full min-h-0 flex-col text-xs">
      <div className="flex flex-wrap items-center gap-2 border-b border-border p-2">
        <span>
          Frame <span ref={frameLabelRef} /> / {total}
        </span>
        <button className={btn} disabled={!dirty || locked} onClick={onSave}>
          Save
        </button>
        <button className={btn} disabled={!dirty} onClick={onDiscard}>
          Discard
        </button>
        <button className={btn} onClick={() => runtime?.seekFrame(0)}>
          Start
        </button>
        <button className={btn} onClick={() => runtime?.seekFrame(total - 1)}>
          End
        </button>
        <label>
          Zoom{" "}
          <input
            type="range"
            min={20}
            max={240}
            value={zoom}
            onChange={(e) => setZoom(+e.target.value)}
          />
        </label>
        <label>
          <input
            type="checkbox"
            checked={snap}
            onChange={(e) => setSnap(e.target.checked)}
          />{" "}
          Snap 5 frames
        </label>
        {locked && <span>Finish pending edits first</span>}
      </div>
      <div ref={timelineRef} className="min-h-0 flex-1 overflow-auto">
        <div style={{ width: 180 + width }}>
          <div className="sticky top-0 z-20 flex bg-surface border-b border-border">
            <div className="sticky left-0 z-30 w-[180px] shrink-0 bg-surface p-1">
              Tracks
            </div>
            <div
              className="relative h-7 shrink-0 cursor-crosshair overflow-hidden"
              style={{ width }}
              onPointerDown={(e) => {
                runtime?.pause();
                e.currentTarget.setPointerCapture(e.pointerId);
                runtime?.seekFrame(
                  clamp(
                    Math.round(
                      (e.clientX -
                        e.currentTarget.getBoundingClientRect().left) /
                        px,
                    ),
                    0,
                    total - 1,
                  ),
                );
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  runtime?.seekFrame(
                    clamp(
                      Math.round(
                        (e.clientX -
                          e.currentTarget.getBoundingClientRect().left) /
                          px,
                      ),
                      0,
                      total - 1,
                    ),
                  );
              }}
            >
              {Array.from(
                {
                  length: Math.min(2000, Math.ceil(total / p.settings.fps) + 1),
                },
                (_, i) => (
                  <span
                    key={i}
                    className="absolute border-l border-border pl-1"
                    style={{ left: i * zoom }}
                  >
                    {i}s
                  </span>
                ),
              )}
            </div>
          </div>
          {p.interaction && (p.interaction.checkpoints.length > 0 || p.interaction.regions.length > 0) && (() => {
            const starts = new Map<string, number>();
            p.scenes.reduce((n, s) => { starts.set(s.id, n); return n + s.durationInFrames; }, 0);
            return (
              <div className="flex h-7 border-b border-border" aria-label="Interactive Timeline markers">
                <div className="sticky left-0 z-10 flex w-[180px] shrink-0 items-center bg-surface pl-2">Interaction</div>
                <div className="relative shrink-0" style={{ width }}>
                  {p.interaction.regions.map((region) => starts.has(region.sceneId) && (
                    <button key={region.id} type="button" title={`Region: ${region.label} (${region.keys.join(", ")})`}
                      className="absolute top-1.5 h-4 rounded bg-sky-600/60 text-[10px] text-white"
                      style={{ left: (starts.get(region.sceneId)! + region.startFrame) * px, width: Math.max(4, region.durationInFrames * px) }}
                      onClick={() => runtime?.seekFrame(starts.get(region.sceneId)! + region.startFrame)}>↔</button>
                  ))}
                  {p.interaction.checkpoints.map((checkpoint) => starts.has(checkpoint.sceneId) && (
                    <button key={checkpoint.id} type="button" title={`Checkpoint: ${checkpoint.label}`} aria-label={`Checkpoint ${checkpoint.label}`}
                      className="absolute top-0.5 h-6 w-3 -translate-x-1/2 rounded-sm bg-fuchsia-600 text-[10px] text-white"
                      style={{ left: (starts.get(checkpoint.sceneId)! + checkpoint.frame) * px }}
                      onClick={() => runtime?.seekFrame(starts.get(checkpoint.sceneId)! + checkpoint.frame)}>⏸</button>
                  ))}
                </div>
              </div>
            );
          })()}
          {rows
            .filter((r) => r.kind === "scene" || !closed.includes(r.sceneId))
            .map((r) => {
              const g = ghost?.id === r.id ? ghost : r;
              const audio =
                r.kind === "audio"
                  ? p.scenes
                      .find((s) => s.id === r.sceneId)
                      ?.audio.find((a) => a.id === r.id)
                  : undefined;
              const peaks = audio ? clipPeaks(audio, p.settings.fps) : null;
              return (
                <div key={r.id} className="flex h-8 border-b border-border">
                  <div
                    className="sticky left-0 z-10 flex w-[180px] shrink-0 items-center bg-surface"
                    style={{ paddingLeft: 8 + r.depth * 10 }}
                  >
                    {r.kind === "scene" && (
                      <button
                        onClick={() =>
                          setClosed((old) =>
                            old.includes(r.id)
                              ? old.filter((x) => x !== r.id)
                              : [...old, r.id],
                          )
                        }
                      >
                        {closed.includes(r.id) ? "▸" : "▾"}
                      </button>
                    )}
                    <button
                      className="truncate text-left"
                      title={r.name}
                      aria-pressed={selected?.id === r.id}
                      onClick={() => select(r)}
                    >
                      {r.name}
                    </button>
                  </div>
                  <div className="relative shrink-0" style={{ width }}>
                    <div
                      title={r.name}
                      className={`absolute top-1 h-6 touch-none select-none overflow-hidden rounded border ${selected?.id === r.id ? "border-white" : "border-border"} ${r.kind === "audio" ? "bg-emerald-700" : r.kind === "subtitle" ? "bg-amber-700" : r.kind === "visual" ? "bg-indigo-700" : "bg-slate-600"} text-white`}
                      style={{
                        left: (r.base + g.start) * px,
                        width: Math.max(2, g.duration * px),
                      }}
                      onPointerDown={(e) => {
                        if (e.button !== 0 || locked || !select(r)) return;
                        if (
                          r.kind === "scene" &&
                          e.clientX -
                            e.currentTarget.getBoundingClientRect().right <
                            -6
                        ) {
                          runtime?.seekFrame(r.base);
                          return;
                        }
                        e.preventDefault();
                        runtime?.pause();
                        const x =
                          e.clientX -
                          e.currentTarget.getBoundingClientRect().left;
                        const w = e.currentTarget.clientWidth;
                        drag.current = {
                          row: r,
                          x: e.clientX,
                          mode:
                            r.kind === "scene"
                              ? "right"
                              : x < 5 && w > 14
                                ? "left"
                                : x > w - 5 && w > 14
                                  ? "right"
                                  : "move",
                          start: r.start,
                          duration: r.duration,
                        };
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const d = drag.current;
                        if (
                          !d ||
                          d.row.id !== r.id ||
                          !e.currentTarget.hasPointerCapture(e.pointerId)
                        )
                          return;
                        let delta = Math.round((e.clientX - d.x) / px);
                        if (snap) delta = Math.round(delta / 5) * 5;
                        let start = r.start,
                          duration = r.duration;
                        if (d.mode === "move")
                          start = clamp(start + delta, 0, r.limit - duration);
                        else if (d.mode === "right")
                          duration = clamp(
                            duration + delta,
                            r.minDuration,
                            r.kind === "scene"
                              ? Number.MAX_SAFE_INTEGER
                              : r.limit - start,
                          );
                        else {
                          start = clamp(
                            start + delta,
                            0,
                            r.start + r.duration - r.minDuration,
                          );
                          duration = r.start + r.duration - start;
                        }
                        d.start = start;
                        d.duration = duration;
                        setGhost({ id: r.id, start, duration });
                      }}
                      onPointerUp={() => {
                        const d = drag.current;
                        drag.current = null;
                        setGhost(null);
                        if (
                          d &&
                          (d.start !== r.start || d.duration !== r.duration)
                        )
                          editRow(r, d.start, d.duration);
                      }}
                      onPointerCancel={() => {
                        drag.current = null;
                        setGhost(null);
                      }}
                    >
                      {peaks && (
                        <svg
                          className="pointer-events-none absolute inset-0 h-full w-full opacity-50"
                          viewBox="0 0 96 24"
                          preserveAspectRatio="none"
                        >
                          {peaks.map((v, i) => (
                            <line
                              key={i}
                              x1={i}
                              x2={i}
                              y1={12 - 11 * v}
                              y2={12 + 11 * v}
                              stroke="white"
                              strokeWidth={0.7}
                            />
                          ))}
                        </svg>
                      )}
                      <span className="relative px-2 whitespace-nowrap">
                        {r.name}
                      </span>
                      {r.properties &&
                        numericPaths(r.properties)
                          .flatMap((path) =>
                            readKeys(r.properties!, path).map((k) => ({
                              path,
                              k,
                            })),
                          )
                          .map(({ path, k }, i) => (
                            <span
                              key={i}
                              title={`${path}: ${k.frame}`}
                              className="absolute top-2 h-2 w-2 rotate-45 bg-white cursor-ew-resize"
                              style={{ left: k.frame * px }}
                              onPointerDown={(e) => {
                                e.stopPropagation();
                                if (locked || !select(r)) return;
                                runtime?.pause();
                                keyDrag.current = { x: e.clientX };
                                e.currentTarget.setPointerCapture(e.pointerId);
                              }}
                              onPointerUp={(e) => {
                                e.stopPropagation();
                                const d = keyDrag.current;
                                keyDrag.current = null;
                                if (!d) return;
                                let delta = Math.round((e.clientX - d.x) / px);
                                if (snap) delta = Math.round(delta / 5) * 5;
                                const f = clamp(
                                  k.frame + delta,
                                  0,
                                  r.duration - 1,
                                );
                                if (f === k.frame) return;
                                onEdit((candidate) => {
                                  const s = candidate.scenes.find(
                                    (s) => s.id === r.sceneId,
                                  );
                                  const v = s && findVisual(s.visuals, r.id);
                                  if (!v) throw Error("Visual missing");
                                  const list = readKeys(v.properties, path);
                                  if (list.some((x) => x.frame === f))
                                    throw Error("Keyframe already exists");
                                  v.properties = writeKeys(
                                    v.properties,
                                    path,
                                    list.map((x) =>
                                      x.frame === k.frame
                                        ? { ...x, frame: f }
                                        : x,
                                    ),
                                  );
                                });
                              }}
                              onPointerCancel={() => {
                                keyDrag.current = null;
                              }}
                            />
                          ))}
                    </div>
                    <div
                      data-playhead
                      className="pointer-events-none absolute inset-y-0 left-0 w-px bg-red-500 will-change-transform"
                    />
                  </div>
                </div>
              );
            })}
        </div>
      </div>
      {props && selected && (
        <div className="max-h-36 overflow-auto border-t border-border p-2">
          <div className="flex flex-wrap gap-2 items-center">
            <strong>Keyframes · {selected.name}</strong>
            <select
              value={activePath}
              onChange={(e) => setPath(e.target.value)}
              className={btn}
            >
              {paths.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
            <button
              className={btn}
              disabled={locked || !activePath}
              onClick={() =>
                updateKeys([
                  ...keys.filter((k) => k.frame !== local),
                  {
                    frame: local,
                    value: readNumber(
                      evaluateProperties(props, local),
                      activePath,
                    ),
                    easing: "linear",
                  },
                ])
              }
            >
              + Key at {local}
            </button>
          </div>
          {keys.map((k) => (
            <div key={k.frame} className="flex gap-2 items-center">
              <input
                aria-label="Keyframe frame"
                type="number"
                min={0}
                max={selected.duration - 1}
                className="w-20 bg-page"
                key={`f${k.frame}`}
                defaultValue={k.frame}
                disabled={locked}
                onBlur={(e) => {
                  const f = e.target.valueAsNumber;
                  if (
                    Number.isInteger(f) &&
                    f >= 0 &&
                    f < selected.duration &&
                    !keys.some((x) => x !== k && x.frame === f)
                  )
                    updateKeys(
                      keys.map((x) => (x === k ? { ...x, frame: f } : x)),
                    );
                }}
              />
              <input
                aria-label="Keyframe value"
                type="number"
                step="any"
                className="w-24 bg-page"
                key={`v${k.frame}:${k.value}`}
                defaultValue={k.value}
                disabled={locked}
                onBlur={(e) => {
                  if (Number.isFinite(e.target.valueAsNumber))
                    updateKeys(
                      keys.map((x) =>
                        x === k ? { ...x, value: e.target.valueAsNumber } : x,
                      ),
                    );
                }}
              />
              <select
                className={btn}
                value={k.easing}
                disabled={locked}
                onChange={(e) =>
                  updateKeys(
                    keys.map((x) =>
                      x === k ? { ...x, easing: e.target.value as Easing } : x,
                    ),
                  )
                }
              >
                {easings.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <button
                className={btn}
                onClick={() =>
                  runtime?.seekFrame(selected.base + selected.start + k.frame)
                }
              >
                Seek
              </button>
              <button
                className={btn}
                disabled={locked}
                onClick={() => updateKeys(keys.filter((x) => x !== k))}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
