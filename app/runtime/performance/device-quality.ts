import type { QualityLevel } from "./quality-controller";

type InitialLevel = Exclude<QualityLevel, "ultra">;

/**
 * Productions differ widely in rendering cost. Learned device performance is
 * stored per tier so a lightweight DOM production does not inherit the level
 * a full-screen shader needed, and vice versa.
 */
export type QualityTier = "graphics" | "standard";

const STORAGE_KEY = "wisnip-quality-v1";
const MEMORY_DAYS = 30;
const graphicsPattern = /WebGLRenderer|ShaderMaterial|RawShaderMaterial|fragmentShader|getContext\(\s*["'`](?:webgl2?|experimental-webgl)/;

export function qualityTier(sources: Iterable<string>): QualityTier {
  for (const source of sources) if (graphicsPattern.test(source)) return "graphics";
  return "standard";
}

type StoredQuality = Partial<Record<QualityTier, { level: InitialLevel; at: number }>>;

function readStored(): StoredQuality {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as StoredQuality;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

/** Remembers the level this device sustained for a tier of production. */
export function rememberQuality(tier: QualityTier, level: QualityLevel): void {
  const stored = readStored();
  const capped: InitialLevel = level === "ultra" ? "high" : level;
  if (stored[tier]?.level === capped) return;
  stored[tier] = { level: capped, at: Date.now() };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage can be unavailable in private browsing; adaptation still works.
  }
}

type GraphicsCapability = { software: boolean; highp: boolean; maxTexture: number } | null;
let capability: GraphicsCapability | undefined;

/**
 * A single lightweight WebGL probe per page. It reads only coarse limits that
 * affect rendering decisions (no renderer or vendor strings) and releases the
 * context immediately.
 */
function probeGraphics(): GraphicsCapability {
  if (capability !== undefined) return capability;
  capability = null;
  try {
    const canvas = document.createElement("canvas");
    const strict = canvas.getContext("webgl", { failIfMajorPerformanceCaveat: true }) as WebGLRenderingContext | null;
    const gl = strict ?? (document.createElement("canvas").getContext("webgl") as WebGLRenderingContext | null);
    if (!gl) return capability;
    const precision = gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT);
    capability = {
      software: !strict,
      highp: !!precision && precision.precision > 0,
      maxTexture: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0,
    };
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch {
    capability = null;
  }
  return capability;
}

function rank(level: InitialLevel) {
  return level === "low" ? 0 : level === "medium" ? 1 : 2;
}

function lowest(...values: InitialLevel[]): InitialLevel {
  return values.reduce((a, b) => (rank(b) < rank(a) ? b : a));
}

export function detectInitialQuality(tier: QualityTier = "graphics"): InitialLevel {
  if (typeof navigator === "undefined") return "high";
  const stored = typeof localStorage === "undefined" ? undefined : readStored()[tier];
  if (stored && Date.now() - stored.at < MEMORY_DAYS * 86_400_000 &&
      (stored.level === "low" || stored.level === "medium" || stored.level === "high")) {
    // Established performance on this device outranks static heuristics.
    return stored.level;
  }

  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency;
  const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
  let level: InitialLevel = "high";
  if ((typeof memory === "number" && memory <= 2) || (cores > 0 && cores <= 2) || saveData) level = "low";
  else if ((typeof memory === "number" && memory <= 4) || (cores > 0 && cores <= 4)) level = "medium";

  // DOM-only productions are cheap; keep the static heuristic.
  if (tier === "standard" || typeof document === "undefined") return level;

  const graphics = probeGraphics();
  if (!graphics || graphics.software || !graphics.highp) return "low";
  if (graphics.maxTexture > 0 && graphics.maxTexture < 8192) level = lowest(level, "medium");

  // Touch-first devices with dense displays and modest memory are the
  // budget-phone profile: many CPU cores, but a weak GPU for full-screen
  // shaders. Start at medium and let measured performance raise it.
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  const pixels = typeof screen === "undefined" ? 0 : screen.width * screen.height * (devicePixelRatio || 1) ** 2;
  if (coarse && (typeof memory !== "number" || memory < 8) && pixels > 2_000_000) level = lowest(level, "medium");
  return level;
}
