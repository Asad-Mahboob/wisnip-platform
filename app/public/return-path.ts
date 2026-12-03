export function returnPath(value: unknown) {
  if (typeof value !== "string" || !/^\/(?![\\/])/.test(value) || /[\\\x00-\x20]/.test(value)) return "/";
  return value.slice(0, 1500);
}
