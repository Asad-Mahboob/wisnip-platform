import { configuredApplicationOrigin, loopbackHosts } from "./application-origin.mjs";

// The configured browser-facing origin is authoritative behind a proxy.
// Forwarding headers never determine the trusted origin.
function trustedRequestOrigin(request: Request): string | null {
  const target = new URL(request.url);
  if (target.protocol !== "http:" && target.protocol !== "https:") return null;

  const application = configuredApplicationOrigin();
  if (application === null) return null;
  if (application && !loopbackHosts.has(application.hostname)) return application.origin;

  // Local dev and the local production server share .env but use different ports.
  // Only trust the exact request origin, including its scheme and port.
  return loopbackHosts.has(target.hostname) ? target.origin : null;
}

export function validatedMutationOrigin(request: Request): string | null {
  const expected = trustedRequestOrigin(request);
  return expected && request.headers.get("Origin") === expected ? expected : null;
}
