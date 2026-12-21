export let audioContext: AudioContext | undefined;
/** Use the original Watch gesture on browsers with strict Web Audio activation. */
export function activateJourneyAudio() {
  try { void sharedPlaybackContext().resume().catch(() => {}); }
  catch { /* Player exposes the normal audio retry controls. */ }
}
export function sharedPlaybackContext() {
  if (!audioContext || audioContext.state === "closed") audioContext = new AudioContext({ latencyHint: "interactive" });
  return audioContext;
}
