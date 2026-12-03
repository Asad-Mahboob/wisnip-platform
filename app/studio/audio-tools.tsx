import { NARRATION_VOICES } from "../runtime/audio/narration/voices";
import { useEffect, useRef, useState } from "react";
import type {
  AudioElement,
  AudioCategory,
  ProductionScene,
} from "../production/types";
import { createAudio } from "../production/create";
import {
  waveformNarration as sharedNarration,
  waveformProcedural as renderProceduralAudio,
} from "./waveforms";

const categories: AudioCategory[] = [
  "narration",
  "dialogue",
  "score",
  "soundtrack",
  "effect",
  "ambience",
];
const btn =
  "rounded border border-border px-2 py-1 hover:bg-soft disabled:opacity-40";
const field = "w-full rounded border border-border bg-page p-1";
export function AudioTools({
  scene,
  fps,
  selected,
  locked,
  onSelect,
  onPatch,
  onSave,
  onDiscard,
  onAdd,
  onDelete,
  pending,
}: {
  scene: ProductionScene;
  fps: number;
  selected: string | null;
  locked: boolean;
  pending: boolean;
  onSelect: (id: string) => void;
  onPatch: (patch: Partial<AudioElement>) => void;
  onSave: () => void;
  onDiscard: () => void;
  onAdd: (a: AudioElement) => void;
  onDelete: (id: string) => void;
}) {
  const [category, setCategory] = useState<AudioCategory>("narration");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [playing, setPlaying] = useState(false);
  const ctx = useRef<AudioContext | null>(null);
  const node = useRef<AudioBufferSourceNode | null>(null);
  const buffer = useRef<AudioBuffer | null>(null);
  const generation = useRef(0);
  const a = scene.audio.find((x) => x.id === selected);
  const key = JSON.stringify(a ?? null);
  function stop() {
    const n = node.current;
    node.current = null;
    if (n) {
      try {
        n.stop();
      } catch {}
      n.disconnect();
    }
    setPlaying(false);
  }
  useEffect(() => {
    generation.current++;
    stop();
    buffer.current = null;
    setPeaks([]);
    setBusy(false);
    setStatus("");
  }, [key]);
  useEffect(
    () => () => {
      generation.current++;
      try {
        node.current?.stop();
      } catch {}
      void ctx.current?.close();
    },
    [],
  );
  async function prepare() {
    if (!a || busy) return;
    const token = ++generation.current;
    setBusy(true);
    setStatus("Preparing audio…");
    try {
      const context = ctx.current ?? (ctx.current = new AudioContext());
      await context.resume();
      let b: AudioBuffer;
      if (a.source.type === "narration" && !a.source.preparedResourceRefId) {
        b = await sharedNarration({ element: a, fps, context });
      } else if (a.source.type === "code") {
        b = await renderProceduralAudio({
          element: a,
          fps,
          sampleRate: context.sampleRate,
        });
      } else
        throw new Error(
          "Resource preview requires the Resource Library integration.",
        );
      if (token !== generation.current) return;
      buffer.current = b;
      const samples = b.getChannelData(0);
      setPeaks(
        Array.from({ length: 160 }, (_, i) => {
          let peak = 0;
          const start = Math.floor((i * samples.length) / 160),
            end = Math.floor(((i + 1) * samples.length) / 160);
          for (let j = start; j < end; j++)
            peak = Math.max(peak, Math.abs(samples[j]));
          return peak;
        }),
      );
      setStatus(
        `${b.duration.toFixed(2)}s generated${b.duration - a.offsetInSeconds > a.durationInFrames / fps + 1 / fps ? " — clip is shorter than audio" : ""}`,
      );
    } catch (e) {
      if (token === generation.current) setStatus(String(e));
    } finally {
      if (token === generation.current) setBusy(false);
    }
  }
  async function play() {
    if (!a || !buffer.current || !ctx.current) return;
    stop();
    const c = ctx.current;
    await c.resume();
    const b = buffer.current;
    if (!b) return;
    const offset = a.loop ? a.offsetInSeconds % b.duration : a.offsetInSeconds;
    if (offset >= b.duration) {
      setStatus("Offset exceeds audio duration");
      return;
    }
    const n = c.createBufferSource(),
      g = c.createGain(),
      pan = c.createStereoPanner();
    n.buffer = b;
    n.loop = a.loop;
    pan.pan.value = a.pan;
    n.connect(g).connect(pan).connect(c.destination);
    const now = c.currentTime,
      duration = Math.min(
        a.durationInFrames / fps,
        a.loop ? Infinity : b.duration - offset,
      ),
      fi = Math.min(duration, a.fadeInFrames / fps),
      fo = Math.min(duration - fi, a.fadeOutFrames / fps);
    g.gain.setValueAtTime(fi ? 0 : a.volume, now);
    if (fi) g.gain.linearRampToValueAtTime(a.volume, now + fi);
    if (fo) {
      g.gain.setValueAtTime(a.volume, now + duration - fo);
      g.gain.linearRampToValueAtTime(0, now + duration);
    }
    node.current = n;
    n.onended = () => {
      n.disconnect();
      g.disconnect();
      pan.disconnect();
      if (node.current === n) {
        node.current = null;
        setPlaying(false);
      }
    };
    n.start(now, offset);
    n.stop(now + duration);
    setPlaying(true);
  }
  const active = a?.category ?? category;
  return (
    <div className="space-y-3 p-3 text-xs">
      <div className="flex flex-wrap gap-1">
        {categories.map((c) => (
          <button
            key={c}
            className={`${btn} capitalize ${active === c ? "border-accent" : ""}`}
            disabled={pending || locked}
            onClick={() => {
              setCategory(c);
              const first = scene.audio.find((x) => x.category === c);
              onSelect(first?.id ?? "");
            }}
          >
            {c} ({scene.audio.filter((x) => x.category === c).length})
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        {scene.audio
          .filter((x) => x.category === active)
          .map((x) => (
            <button
              key={x.id}
              className={`${btn} ${a?.id === x.id ? "border-accent" : ""}`}
              disabled={pending || locked}
              onClick={() => onSelect(x.id)}
            >
              {x.name}
            </button>
          ))}
        <button
          className={btn}
          disabled={pending || locked}
          onClick={() =>
            onAdd(
              createAudio(
                active === "narration" || active === "dialogue"
                  ? {
                      type: "narration",
                      text: "New narration",
                      language: "en",
                      voice: "am_onyx",
                    }
                  : {
                      type: "code",
                      code: {
                        language: "javascript",
                        source: JSON.stringify({
                          notes: [
                            {
                              startTime: 0,
                              frequency: 220,
                              duration: Math.min(
                                1,
                                scene.durationInFrames / fps,
                              ),
                              volume: 0.2,
                            },
                          ],
                        }),
                      },
                    },
                `New ${active}`,
                active,
                scene.durationInFrames,
              ),
            )
          }
        >
          + Audio
        </button>
      </div>
      {a && (
        <>
          <div className="flex gap-2">
            <button className={btn} disabled={!pending} onClick={onSave}>
              Save audio edits
            </button>
            <button className={btn} disabled={!pending} onClick={onDiscard}>
              Discard audio edits
            </button>
            <button
              className={btn}
              disabled={pending || locked}
              onClick={() => {
                if (window.confirm("Delete audio?")) onDelete(a.id);
              }}
            >
              Delete
            </button>
          </div>
          <fieldset disabled={locked} className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <label>
                Name
                <input
                  className={field}
                  key={a.id + a.name}
                  defaultValue={a.name}
                  onBlur={(e) => {
                    if (
                      e.target.value.trim() !== a.name &&
                      e.target.value.trim()
                    )
                      onPatch({ name: e.target.value.trim() });
                  }}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={a.enabled}
                  onChange={(e) => onPatch({ enabled: e.target.checked })}
                />{" "}
                Enabled
              </label>
            </div>
            {a.source.type === "narration" && (
              <>
                <label>
                  Script
                  <textarea
                    className={field}
                    key={a.id + a.source.text}
                    defaultValue={a.source.text}
                    onBlur={(e) => {
                      if (
                        a.source.type === "narration" &&
                        e.target.value !== a.source.text
                      )
                        onPatch({
                          source: {
                            ...a.source,
                            text: e.target.value,
                            preparedResourceRefId: undefined,
                          },
                        });
                    }}
                  />
                </label>
                <label>
                  Voice
                  <select
                    className={field}
                    value={a.source.voice}
                    onChange={(e) => {
                      if (a.source.type === "narration")
                        onPatch({
                          source: {
                            ...a.source,
                            voice: e.target.value,
                            preparedResourceRefId: undefined,
                          },
                        });
                    }}
                  >
                    {["American", "British", "Indian"].map((accent) => (
                      <optgroup key={accent} label={accent}>
                        {NARRATION_VOICES.filter(
                          (v) => v.accent === accent,
                        ).map((v) => (
                          <option
                            key={v.id}
                            value={v.id}
                            disabled={v.language !== "en"}
                          >
                            {v.name} — {v.gender}
                            {v.experimental ? " (experimental)" : ""}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </label>
                <label>
                  Speech speed
                  <input
                    className={field}
                    type="number"
                    min="0.5"
                    max="2"
                    step="0.1"
                    key={key}
                    defaultValue={Number(a.properties.speed ?? 1)}
                    onBlur={(e) => {
                      const n = e.target.valueAsNumber;
                      if (
                        n >= 0.5 &&
                        n <= 2 &&
                        n !== Number(a.properties.speed ?? 1)
                      )
                        onPatch({ properties: { ...a.properties, speed: n } });
                    }}
                  />
                </label>
              </>
            )}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  "startFrame",
                  "durationInFrames",
                  "offsetInSeconds",
                  "volume",
                  "pan",
                  "fadeInFrames",
                  "fadeOutFrames",
                ] as const
              ).map((k) => (
                <label key={a.id + k + a[k]}>
                  {k}
                  <input
                    className={field}
                    type="number"
                    step={
                      k === "volume" || k === "pan" || k === "offsetInSeconds"
                        ? 0.1
                        : 1
                    }
                    defaultValue={a[k]}
                    onBlur={(e) => {
                      const n = e.target.valueAsNumber;
                      if (Number.isFinite(n) && n !== a[k]) onPatch({ [k]: n });
                    }}
                  />
                </label>
              ))}
            </div>
            <label>
              <input
                type="checkbox"
                checked={a.loop}
                onChange={(e) => onPatch({ loop: e.target.checked })}
              />{" "}
              Loop
            </label>
          </fieldset>
          <div className="flex gap-2">
            <button
              className={btn}
              disabled={busy}
              onClick={() => void prepare()}
            >
              {busy
                ? "Preparing…"
                : a.source.type === "narration"
                  ? "Generate narration"
                  : "Prepare audio"}
            </button>
            <button
              className={btn}
              disabled={!peaks.length}
              onClick={() => (playing ? stop() : void play())}
            >
              {playing ? "Stop" : "Preview clip"}
            </button>
            <span>{status}</span>
          </div>
          {peaks.length > 0 && (
            <svg
              viewBox="0 0 320 64"
              className="h-16 w-full bg-page"
              aria-label="Generated audio waveform"
            >
              {peaks.map((v, i) => (
                <line
                  key={i}
                  x1={i * 2}
                  x2={i * 2}
                  y1={32 - v * 30}
                  y2={32 + v * 30}
                  stroke="currentColor"
                />
              ))}
            </svg>
          )}
        </>
      )}
    </div>
  );
}
