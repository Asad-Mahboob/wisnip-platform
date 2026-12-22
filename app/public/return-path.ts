export function returnPath(value: unknown) {
  if (typeof value !== "string" || !/^\/(?![\\/])/.test(value) || /[\\\x00-\x20]/.test(value)) return "/";
  const path = value.slice(0, 1500);
  // The callback redirects using pathname after URL dot-segment normalization.
  return new URL(path, "https://wisnip.invalid").pathname.startsWith("//") ? "/" : path;
}

/** Adds an authentication outcome to a validated return path. */
export function withAuthError(next: string, reason: "login" | "callback" | "cancelled") {
  const target = new URL(returnPath(next), "https://wisnip.invalid");
  target.searchParams.delete("oauth-return");
  target.searchParams.set("authError", reason);
  return target.pathname + target.search + target.hash;
}
