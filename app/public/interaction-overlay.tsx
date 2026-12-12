// Interactive Timeline checkpoint card, shared by public players (Flow, Journey, Library) and the Studio
// preview. It lives inside the player surface, so it stays visible in fullscreen. The production's own
// controls (inside the sandbox) remain the primary interaction; the card states what is expected and
// offers a keyboard-accessible Continue that applies the same validated completion.
import { useEffect, useRef, useState } from "react";
import type { ProductionRuntime } from "../runtime/production-runtime";
import type { InteractionView } from "../runtime/interaction/controller";

export function InteractionOverlay({ runtime, view, onContinue, onActivity }: {
  runtime: ProductionRuntime;
  view: InteractionView | null;
  onContinue?: () => void;
  /** The card was touched: hosts that fade their controls while a checkpoint waits reveal them briefly. */
  onActivity?: () => void;
}) {
  const checkpoint = view?.checkpoint ?? null;
  const [error, setError] = useState("");
  useEffect(() => setError(""), [checkpoint?.id, view?.version]);
  const card = useRef<HTMLDivElement>(null);
  // When a checkpoint opens while focus is in the player (e.g. on its Play button), focus moves to the
  // card: keyboard and screen-reader users land on the prompt, and focused player controls no longer
  // stay raised over the production's own interface.
  useEffect(() => {
    const element = card.current;
    if (!checkpoint || !element) return;
    const player = element.closest(".wp-player");
    if (player?.contains(document.activeElement) && document.activeElement !== element) element.focus({ preventScroll: true });
  }, [checkpoint?.id]);
  if (!checkpoint) {
    return view?.region ? <div className="wp-interaction-hint" role="note">{view.region.hint ?? view.region.label}</div> : null;
  }
  const finish = (skip = false) => {
    const result = runtime.completeCheckpoint(undefined, { skip });
    if (!result.ok) setError(result.error);
    else onContinue?.();
  };
  return <div ref={card} tabIndex={-1} className="wp-interaction-card" role="group" aria-label={"Interactive moment: " + checkpoint.label}
    onClick={(event) => { event.stopPropagation(); onActivity?.(); }} onKeyDown={(event) => event.stopPropagation()}>
    <div className="wp-interaction-text">
      <p className="wp-interaction-title">{checkpoint.label}</p>
      <p className="wp-interaction-prompt" aria-live="polite">{checkpoint.prompt}</p>
      <p className="wp-interaction-status" role="status">{error || (!checkpoint.ready ? checkpoint.requireMessage ?? "" : "")}</p>
    </div>
    <div className="wp-interaction-actions">
      <button type="button" onClick={() => finish()} aria-disabled={!checkpoint.ready}
        className={checkpoint.ready ? "wp-interaction-continue" : "wp-interaction-continue wp-interaction-waiting"}>
        Continue
      </button>
      {checkpoint.skippable && <button type="button" className="wp-interaction-skip" onClick={() => finish(true)}>Skip</button>}
    </div>
  </div>;
}
