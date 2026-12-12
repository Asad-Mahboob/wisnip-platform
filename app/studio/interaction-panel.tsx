// Studio: Interactive Timeline authoring and testing. The interaction is part of the canonical production
// JSON (`production.interaction`); this panel offers quick structured additions, the same JSON for direct
// editing (Code), validation and reachability analysis, and live testing against the preview runtime.
import { useEffect, useMemo, useState } from "react";
import type { Production } from "../production/types";
import { analyzeInteraction, emptyInteraction, validateProduction, type InteractionDefinition, type InteractionPrimitive } from "../production";
import type { ProductionRuntime, RuntimeSnapshot } from "../runtime/production-runtime";
import type { InteractionPolicy } from "../runtime/interaction/controller";

const button = "rounded border border-border px-2 py-1 text-xs hover:bg-soft disabled:opacity-40";
const field = "block w-full rounded border border-border bg-page p-1.5 text-xs";

type Edit = (command: (draft: Production) => void) => boolean;

// The preview runtime is recreated on every applied edit; the chosen test behaviour persists across them.
let studioPolicy: InteractionPolicy = "author";
export const studioInteractionPolicy = () => studioPolicy;

function uniqueId(prefix: string, taken: Iterable<string>) {
  const used = new Set(taken);
  for (let n = 1; ; n++) if (!used.has(prefix + n)) return prefix + n;
}

/** Errors and warnings for the interaction block of `production` (validation paths under `interaction`). */
export function interactionReport(production: Production) {
  const result = validateProduction(production);
  const errors = result.success ? [] : result.issues.filter((issue) => issue.path.startsWith("interaction")).map((issue) => `${issue.path}: ${issue.message}`);
  const analysis = result.success && production.interaction ? analyzeInteraction(production) : null;
  return { errors, warnings: analysis?.warnings ?? [], paths: analysis?.paths ?? 0 };
}

export function InteractionPanel({ production, runtime, sceneId, canEdit, onEdit }: {
  production: Production;
  runtime: ProductionRuntime | null;
  sceneId: string;
  canEdit: boolean;
  onEdit: Edit;
}) {
  const interaction = production.interaction;
  const hybrid = production.settings.mode === "hybrid";
  const [snapshot, setSnapshot] = useState<RuntimeSnapshot | null>(null);
  const [json, setJson] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [policy, setPolicyState] = useState<InteractionPolicy>(studioPolicy);
  const setPolicy = (value: InteractionPolicy) => { studioPolicy = value; setPolicyState(value); };
  useEffect(() => {
    if (!runtime?.interaction) { setSnapshot(null); return; }
    runtime.setInteractionPolicy(policy);
    setSnapshot(runtime.getSnapshot());
    let last = -1;
    return runtime.subscribe((value) => {
      const key = (value.interaction?.version ?? 0) * 1e7 + value.clock.frame;
      if (key !== last) { last = key; setSnapshot(value); }
    });
  }, [runtime, policy]);
  const report = useMemo(() => interactionReport(production), [production]);
  const view = snapshot?.interaction ?? null;
  const fps = production.settings.fps;

  function apply(mutate: (definition: InteractionDefinition, draft: Production) => void) {
    const ok = onEdit((draft) => {
      if (draft.settings.mode !== "hybrid") draft.settings.mode = "hybrid";
      draft.interaction ??= emptyInteraction();
      mutate(draft.interaction, draft);
    });
    setMessage(ok ? "" : "The change was not applied; see the issue shown in Studio.");
    return ok;
  }

  /** Current scene and local frame of the playhead (falls back to the selected scene's start). */
  function playhead() {
    const scene = snapshot?.scene;
    if (scene) return { sceneId: scene.scene.id, frame: scene.localFrame, duration: scene.scene.durationInFrames };
    const selected = production.scenes.find((s) => s.id === sceneId) ?? production.scenes[0];
    return { sceneId: selected.id, frame: 0, duration: selected.durationInFrames };
  }

  const taken = () => [...(interaction?.checkpoints.map((c) => c.id) ?? []), ...(interaction?.regions.map((r) => r.id) ?? []), ...(interaction?.sounds.map((s) => s.id) ?? [])];

  if (!hybrid && !interaction) {
    return <section className="space-y-2 rounded border border-border p-2" aria-label="Interactive Timeline">
      <p className="font-semibold">Interactive Timeline</p>
      <p className="text-muted">Combine cinematic playback with viewer interaction: continuous manipulation while the film plays,
        checkpoints that pause the story until the viewer experiments or decides, shared state and branching scenes.</p>
      <button className={button} disabled={!canEdit} onClick={() => apply(() => {})}>Make this an Interactive Timeline</button>
    </section>;
  }

  const sceneName = (id: string) => production.scenes.find((s) => s.id === id)?.name ?? id;
  const seekTo = (id: string, frame: number) => {
    const start = production.scenes.slice(0, production.scenes.findIndex((s) => s.id === id)).reduce((n, s) => n + s.durationInFrames, 0);
    runtime?.seekFrame(start + frame);
  };

  return <section className="space-y-3 rounded border border-border p-2" aria-label="Interactive Timeline">
    <div className="flex items-center justify-between gap-2">
      <p className="font-semibold">Interactive Timeline</p>
      <span className="text-muted">{interaction ? `${interaction.variables.length} variables · ${interaction.checkpoints.length} checkpoints` : "no interaction yet"}</span>
    </div>

    {/* Testing */}
    {runtime?.interaction && <div className="space-y-2 rounded bg-soft/50 p-2">
      <label className="block">Preview behaviour
        <select className={field} value={policy} onChange={(e) => setPolicy(e.target.value as InteractionPolicy)}>
          <option value="author">Author — scrub every scene freely</option>
          <option value="viewer">Test as viewer — checkpoints block, branches route</option>
          <option value="canonical">Canonical path — what export renders</option>
        </select>
      </label>
      {view?.checkpoint && <div role="status" className="rounded border border-accent p-2">
        <p className="font-semibold">Waiting: {view.checkpoint.label}</p>
        <p>{view.checkpoint.prompt}</p>
        <div className="mt-1 flex gap-1">
          <button className={button} onClick={() => {
            const result = runtime.completeCheckpoint();
            setMessage(result.ok ? `Completed with outcome "${result.outcome}".` : result.error);
          }}>Continue with current state</button>
          {view.checkpoint.skippable && <button className={button} onClick={() => runtime.completeCheckpoint(undefined, { skip: true })}>Skip</button>}
        </div>
        {!view.checkpoint.ready && <p className="text-muted">{view.checkpoint.requireMessage ?? "The requirement is not met yet."}</p>}
      </div>}
      {view?.region && <p>Interaction region: <b>{view.region.label}</b> ({view.region.keys.join(", ")})</p>}
      {interaction && interaction.variables.length > 0 && <table className="w-full">
        <tbody>{interaction.variables.map((variable) => {
          const value = view?.state[variable.key];
          const set = (next: InteractionPrimitive) => {
            const result = runtime.setInteractionValues({ [variable.key]: next }, "author");
            if (!result.ok) setMessage(result.error);
          };
          return <tr key={variable.key}>
            <td className="pr-1 align-middle" title={variable.label}>{variable.key}</td>
            <td>{variable.type === "boolean" ? <input type="checkbox" aria-label={variable.label} checked={value === true} onChange={(e) => set(e.target.checked)}/>
              : variable.type === "choice" ? <select className={field} aria-label={variable.label} value={String(value)} onChange={(e) => set(e.target.value)}>
                {variable.options?.map((option) => <option key={option}>{option}</option>)}</select>
              : variable.type === "number" ? <input className={field} type="number" aria-label={variable.label} value={Number(value)} min={variable.min} max={variable.max} step={variable.step ?? "any"}
                onChange={(e) => Number.isFinite(e.target.valueAsNumber) && set(e.target.valueAsNumber)}/>
              : <input className={field} aria-label={variable.label} value={String(value ?? "")} onChange={(e) => set(e.target.value)}/>}</td>
          </tr>;
        })}</tbody>
      </table>}
      <div className="flex flex-wrap gap-1">
        <button className={button} onClick={() => { runtime.interaction?.reset(); setMessage("Interaction state reset."); }}>Reset state</button>
        {Object.keys(view?.outcomes ?? {}).length > 0 && <span className="text-muted">Outcomes: {Object.entries(view!.outcomes).map(([c, o]) => `${c} → ${o}`).join(", ")}</span>}
      </div>
    </div>}
    {hybrid && !runtime?.interaction && interaction && <p className="text-muted">Testing is available once the preview has loaded the saved definition.</p>}

    {/* Structure */}
    {interaction && <div className="space-y-1">
      {interaction.checkpoints.map((checkpoint) => <div key={checkpoint.id} className="flex items-center justify-between gap-1">
        <button className="truncate text-left underline-offset-2 hover:underline" onClick={() => seekTo(checkpoint.sceneId, checkpoint.frame)}
          title="Move the playhead to this checkpoint">⏸ {checkpoint.label} — {sceneName(checkpoint.sceneId)} @ {(checkpoint.frame / fps).toFixed(2)} s</button>
        <span className="text-muted">{checkpoint.outcomes.length} outcome{checkpoint.outcomes.length === 1 ? "" : "s"}</span>
      </div>)}
      {interaction.regions.map((region) => <div key={region.id}>
        <button className="truncate text-left hover:underline" onClick={() => seekTo(region.sceneId, region.startFrame)}>↔ {region.label} — {sceneName(region.sceneId)} ({region.keys.join(", ")})</button>
      </div>)}
      {interaction.routes.map((route) => <p key={route.sceneId}>⤳ {sceneName(route.sceneId)} plays only when its condition holds</p>)}
    </div>}

    <div className="flex flex-wrap gap-1">
      <button className={button} disabled={!canEdit} onClick={() => apply((d) => {
        const key = uniqueId("value", d.variables.map((v) => v.key));
        d.variables.push({ key, label: "New value", type: "number", default: 1, min: 0, max: 10, step: 0.1, viewer: true });
      })}>+ Variable</button>
      <button className={button} disabled={!canEdit} onClick={() => apply((d) => {
        const at = playhead();
        const id = uniqueId("checkpoint", taken());
        d.checkpoints.push({ id, label: "Interactive moment", sceneId: at.sceneId, frame: Math.min(at.frame, at.duration - 1),
          prompt: "Try it yourself, then continue.", outcomes: [{ id: "continue", label: "Continue" }] });
      })}>+ Checkpoint at playhead</button>
      <button className={button} disabled={!canEdit || !interaction?.variables.some((v) => v.viewer)} onClick={() => apply((d) => {
        const at = playhead();
        const keys = d.variables.filter((v) => v.viewer).slice(0, 1).map((v) => v.key);
        d.regions.push({ id: uniqueId("region", taken()), label: "Explore while it plays", sceneId: at.sceneId, startFrame: Math.min(at.frame, at.duration - 1),
          durationInFrames: Math.max(1, Math.min(fps * 4, at.duration - at.frame)), keys });
      })} title="Requires a viewer-writable variable">+ Region at playhead</button>
      <button className={button} disabled={!canEdit || !interaction?.variables.length || interaction.routes.some((r) => r.sceneId === sceneId)} onClick={() => apply((d) => {
        const variable = d.variables[0];
        d.routes.push({ sceneId, when: { key: variable.key, op: "eq", value: variable.default } });
      })}>+ Route for selected scene</button>
    </div>

    {/* Code: the canonical JSON of the interaction */}
    <details open={json !== null} onToggle={(e) => setJson((e.target as HTMLDetailsElement).open ? JSON.stringify(interaction ?? emptyInteraction(), null, 2) : null)}>
      <summary className="cursor-pointer">Edit interaction JSON</summary>
      {json !== null && <div className="mt-1 space-y-1">
        <textarea className={field + " h-64 font-mono"} spellCheck={false} aria-label="Interaction JSON" value={json} onChange={(e) => setJson(e.target.value)} readOnly={!canEdit}/>
        <div className="flex gap-1">
          <button className={button} disabled={!canEdit} onClick={() => {
            let parsed: unknown;
            try { parsed = JSON.parse(json); } catch (error) { setMessage("Invalid JSON: " + (error instanceof Error ? error.message : String(error))); return; }
            if (onEdit((draft) => { draft.settings.mode = "hybrid"; draft.interaction = parsed as InteractionDefinition; })) setMessage("Interaction updated.");
          }}>Apply JSON</button>
          <button className={button} disabled={!canEdit} onClick={() => setJson(JSON.stringify(interaction ?? emptyInteraction(), null, 2))}>Revert</button>
          {interaction && <button className={button} disabled={!canEdit} onClick={() => {
            if (onEdit((draft) => { delete draft.interaction; })) setMessage("Interaction removed; the production stays an Interactive Timeline without interaction.");
          }}>Remove interaction</button>}
        </div>
      </div>}
    </details>

    {/* Validation and analysis */}
    {(report.errors.length > 0 || report.warnings.length > 0) ? <div role="alert" className="space-y-1">
      {report.errors.map((error) => <p key={error} className="text-red-500">{error}</p>)}
      {report.warnings.map((warning) => <p key={warning} className="text-amber-600">⚠ {warning}</p>)}
    </div> : interaction && <p className="text-muted">Valid · {report.paths} viewer path{report.paths === 1 ? "" : "s"} analysed, every scene and outcome reachable.</p>}
    {message && <p role="status">{message}</p>}
  </section>;
}
