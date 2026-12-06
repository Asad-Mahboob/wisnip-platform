import { expect, it, vi } from "vitest";
import { loadFlow } from "../app/public/flow.server";
import { catalogue, publicRequest } from "../app/public/data.server";
import { samplePlayback, viewingLevel, type PlaybackSample } from "../app/public/flow-history";

vi.mock("../app/public/data.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/public/data.server")>();
  return { ...actual, catalogue: vi.fn(), publicRequest: vi.fn() };
});

it("uses the same cutoff and filtering across pages, while excluding the deep-linked Flow from ranked results", async () => {
  const topic = "ec5595b4-47a5-4d0e-8aa2-a47c46a8fef5";
  const rows = Array.from({ length: 36 }, (_, position) => ({
    id: crypto.randomUUID(), kind: "flow" as const, position, parentId: null, slug: "example",
    metadata: { title: String(position), description: "", subject: null, topic, artwork: "", summary: null, exploration: null }, dependencies: { catalogue: [], productions: [], resources: [] },
  }));
  const pinned = rows[20];
  const cutoff = "2026-12-06T00:00:00+00:00";
  const rpc = vi.fn(async (_, args) => {
    const offset = Number(args.p_after?.[1] ?? 0);
    expect(args.p_topic).toBe(topic);
    expect(args.p_pin).toBe(pinned.id);
    expect(args.p_cutoff).toBe(offset ? cutoff : null);
    return { data: rows.filter(row => row.id !== args.p_pin).slice(offset, offset + 13)
      .map((snapshot, index) => ({ snapshot, cutoff, rank_key: ["0", String(offset + index + 1), "0", "0", "0"] })) };
  });
  vi.mocked(publicRequest).mockReturnValue({
    supabase: { rpc }, viewer: Promise.resolve(null), headers: new Headers(),
  } as unknown as NonNullable<ReturnType<typeof publicRequest>>);
  vi.mocked(catalogue).mockImplementation(async (_, kinds, options) => {
    if (!kinds.includes("flow")) return [];
    expect(options?.topic).toBe(topic);
    return options?.entry === pinned.id ? [pinned as unknown as Awaited<ReturnType<typeof catalogue>>[number]] : [];
  });

  const url = new URL("https://test.invalid/flow?topic=" + topic + "&entry=" + pinned.id + "&t=4");
  const first = (await loadFlow(new Request(url), true)).data;
  url.searchParams.set("after", JSON.stringify(first.cursor));
  const second = (await loadFlow(new Request(url))).data;
  url.searchParams.set("after", JSON.stringify(second.cursor));
  const third = (await loadFlow(new Request(url))).data;

  expect(first.entries[0]?.id).toBe(pinned.id);
  expect(first.start).toBe(4);
  expect(third.cursor).toBeNull();
  expect(new Set([first, second, third].flatMap(page => page.entries.map(row => row.id))).size).toBe(36);
  expect([first, second, third].reduce((count, page) => count + page.entries.length, 0)).toBe(36);
});

it("recognizes actual playback and rejects preparation, fast scrolling and a jump to the end", () => {
  let sample: PlaybackSample | undefined;
  sample = samplePlayback(sample, 0, 0, "paused");
  expect(viewingLevel(sample, 5)).toBe(0);
  sample = samplePlayback(sample, .1, 100, "playing");
  sample = samplePlayback(sample, 5, 200, "ended");
  expect(viewingLevel(sample, 5)).toBe(0);
  sample = undefined;
  for (let tick = 0; tick <= 30; tick++) {
    sample = samplePlayback(sample, tick / 10, tick * 100, "playing");
    if (tick === 1) expect(viewingLevel(sample, 5)).toBe(0);
  }
  expect(viewingLevel(sample!, 5)).toBe(2);
  for (let tick = 31; tick <= 50; tick++) {
    sample = samplePlayback(sample, tick / 10, tick * 100, tick === 50 ? "ended" : "playing");
  }
  expect(viewingLevel(sample!, 5)).toBe(3);
});
