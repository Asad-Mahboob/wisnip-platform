type YieldingScheduler = { yield?: () => Promise<void> };

/**
 * Ends the current task so input, rendering and other work can run before the
 * caller continues. Prefers `scheduler.yield()`, whose continuation keeps its
 * place ahead of newly queued tasks, and falls back to a macrotask.
 */
export function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: YieldingScheduler }).scheduler;
  if (typeof scheduler?.yield === "function") return scheduler.yield();
  return new Promise(resolve => setTimeout(resolve, 0));
}
