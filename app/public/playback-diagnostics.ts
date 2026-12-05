type Details = Record<string, string | number | boolean | undefined>;
type Diagnostic = Details & { event: string; time: number };
const events: Diagnostic[] = [];

export function playbackDiagnostic(event: string, details: Details = {}) {
  if (typeof window === "undefined") return;
  const entry = { ...details, event, time: Math.round(performance.now()) };
  events.push(entry);
  if (events.length > 200) events.shift();
  window.dispatchEvent(new CustomEvent("wisnip:playback-diagnostic", { detail: entry }));
}

export function playbackError(error: unknown) {
  const message = error instanceof Error
    ? error.message + (error.cause instanceof Error ? " " + error.cause.message : "") : String(error);
  return message.replace(/https?:\/\/[^\s]+/gi, "[url]").slice(0, 240);
}

if (typeof window !== "undefined") {
  Object.assign(window, { wisnipPlaybackDiagnostics: () => events.map(event => ({ ...event })) });
}
