import { expect, it, vi } from "vitest";
import { loadFlow } from "../app/public/flow.server";
import { catalogue, publicRequest } from "../app/public/data.server";

vi.mock("../app/public/data.server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../app/public/data.server")>();
  return { ...actual, catalogue: vi.fn(), publicRequest: vi.fn() };
});

it("retrieves 36 filtered Flows across three 12-entry batches without repeating a pinned Flow", async () => {
  const topic = "ec5595b4-47a5-4d0e-8aa2-a47c46a8fef5";
  const pinned = "62f96801-4bdb-4f29-8873-444099a86f89";
  const rows = Array.from({ length: 36 }, (_, index) => ({
    id: index === 20 ? pinned : String(index),
    kind: "flow",
    metadata: { title: String(index) },
  })) as Awaited<ReturnType<typeof catalogue>>;
  vi.mocked(publicRequest).mockReturnValue({
    supabase: {}, viewer: Promise.resolve(null), headers: new Headers(),
  } as NonNullable<ReturnType<typeof publicRequest>>);
  vi.mocked(catalogue).mockImplementation(async (_, kinds, options) => {
    if (!kinds.includes("flow")) return [];
    expect(options?.topic).toBe(topic);
    if (options?.entry) return rows.filter(row => row.id === options.entry);
    const offset = options?.offset ?? 0;
    return rows.slice(offset, offset + (options?.limit ?? 12));
  });

  const url = "https://test.invalid/flow?topic=" + topic + "&entry=" + pinned;
  const first = (await loadFlow(new Request(url + "&offset=24"), true)).data;
  const second = (await loadFlow(new Request(url + "&offset=12"))).data;
  const third = (await loadFlow(new Request(url + "&offset=24"))).data;

  expect([first.offset, second.offset, third.offset]).toEqual([0, 12, 24]);
  expect([first.more, second.more, third.more]).toEqual([true, true, false]);
  expect(first.entries[0]?.id).toBe(pinned);
  expect(new Set([first, second, third].flatMap(page => page.entries.map(row => row.id))).size).toBe(36);
});

