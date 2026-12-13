import { afterEach, describe, expect, it, vi } from "vitest";
import {
  playbackInteractionKey,
  playbackManualKey,
  playbackPositionKey,
  readJson,
  readSessionValue,
  removeLocalValue,
  writeJson,
  writeSessionValue,
} from "../app/public/playback-session";

function store() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("persistent playback session", () => {
  it("keeps the existing per-entry position and manual-intent key contract", () => {
    expect(playbackPositionKey("guest-", "entry", "revision")).toBe("wisnip-position-guest-entry-revision");
    expect(playbackManualKey("", "entry", "revision")).toBe("wisnip-position-entry-revision-manual");
    expect(playbackInteractionKey("viewer", "entry", "revision")).toBe("wisnip-interaction-viewer-entry-revision");
  });

  it("round-trips session position and local interaction state", () => {
    const sessionStorage = store();
    const localStorage = store();
    vi.stubGlobal("window", { sessionStorage, localStorage });
    writeSessionValue("position", "12.5");
    expect(readSessionValue("position")).toBe("12.5");
    writeJson("interaction", { checkpoint: "one", choices: ["a"] });
    expect(readJson("interaction")).toEqual({ checkpoint: "one", choices: ["a"] });
    removeLocalValue("interaction");
    expect(readJson("interaction")).toBeNull();
  });

  it("treats malformed persisted interaction data as absent", () => {
    const localStorage = store();
    localStorage.setItem("interaction", "not-json");
    vi.stubGlobal("window", { sessionStorage: store(), localStorage });
    expect(readJson("interaction")).toBeNull();
  });
});
