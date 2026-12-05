export const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function configuredApplicationOrigin(value = process.env.APP_ORIGIN) {
  if (!value?.trim()) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === "http:" || url.protocol === "https:") &&
      !url.username && !url.password && !url.hostname.includes("*") &&
      url.pathname === "/" && !url.search && !url.hash) return url;
  } catch {
    // Invalid settings must never grant access.
  }
  return null;
}

export function allowedActionHosts(value = process.env.APP_ORIGIN) {
  const url = configuredApplicationOrigin(value);
  return url && !loopbackHosts.has(url.hostname) ? [url.host] : [];
}
