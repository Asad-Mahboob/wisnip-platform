// Studio publishes what is open (and whether it has unsaved edits) for the AI panel. The latest value is
// kept so a panel opened later still sees it; the panel sanitizes nothing here — the server does.
import type { AiPageContext } from "./types";

export type StudioAiContext = NonNullable<AiPageContext["studio"]>;
let latest: StudioAiContext | undefined;

export function publishStudioContext(value: StudioAiContext | undefined) {
  latest = value;
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("wisnip:ai-studio", { detail: value }));
}
export const currentStudioContext = () => latest;
