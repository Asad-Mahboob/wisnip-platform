// Interactive Timeline checkpoint card, shared by public players (Flow, Journey, Library) and the Studio
// preview. It lives inside the player surface, so it stays visible in fullscreen. The production's own
// controls (inside the sandbox) remain the primary interaction; the card states what is expected and
// offers a keyboard-accessible Continue that applies the same validated completion.
import { useEffect, useState } from "react";
import type { ProductionRuntime } from "../runtime/production-runtime";
import type { InteractionView } from "../runtime/interaction/controller";

export function InteractionOverlay({ runtime, view, onContinue }: {
  runtime: ProductionRuntime;
  view: InteractionView | null;
  onContinue?: () => void;
}) {
  const checkpoint = view?.checkpoint ?? null;
  const [error, setError] = useState("");
  useEffect(() => setError(""), [checkpoint?.id, view?.version]);
  if (!checkpoint) {
    return view?.region ? <div className="wp-interaction-hint" role="note">{view.region.hint ?? view.region.label}</div> : null;
  }
  const finish = (skip = false) => {
    const result = runtime.completeCheckpoint(undefined, { skip });
    if (!result.ok) setError(result.error);
    else onContinue?.();
  };
  return <div className="wp-interaction-card" role="group" aria-label={"Interactive moment: " + checkpoint.label}
    onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
    <p className="wp-interaction-title">{checkpoint.label}</p>
    <p className="wp-interaction-prompt" aria-live="polite">{checkpoint.prompt}</p>
    <div className="wp-interaction-actions">
      <button type="button" onClick={() => finish()} aria-disabled={!checkpoint.ready}
        className={checkpoint.ready ? "wp-interaction-continue" : "wp-interaction-continue wp-interaction-waiting"}>
        Continue
      </button>
      {checkpoint.skippable && <button type="button" className="wp-interaction-skip" onClick={() => finish(true)}>Skip</button>}
    </div>
    <p className="wp-interaction-status" role="status">{error || (!checkpoint.ready ? checkpoint.requireMessage ?? "" : "")}</p>
  </div>;
}
