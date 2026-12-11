// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotificationStore, type NotificationItem, type NotificationTransport, type RealtimeHandlers } from "../app/public/notifications";
import { relativeTime } from "../app/public/notification-center";
import { parseCursor } from "../app/public/notifications.server";

class FakeTarget {
  listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, listener: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(listener);
  }
  removeEventListener(type: string, listener: () => void) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string) {
    for (const listener of [...this.listeners.get(type) ?? []]) listener();
  }
  count(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
}
let doc: FakeTarget & { hidden: boolean };
let win: FakeTarget;

beforeEach(() => {
  vi.useFakeTimers();
  doc = Object.assign(new FakeTarget(), { hidden: false });
  win = new FakeTarget();
  vi.stubGlobal("document", doc);
  vi.stubGlobal("window", win);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function harness(options: { counts?: (number | "signed-out")[] } = {}) {
  const counts = [...(options.counts ?? [])];
  const calls = { count: 0, markRead: [] as (string[] | "all")[], connect: [] as string[], stopped: 0 };
  let handlers: RealtimeHandlers | null = null;
  let markResult = true;
  const transport: NotificationTransport = {
    async count() {
      calls.count++;
      return counts.length ? counts.shift()! : 0;
    },
    async markRead(ids) {
      calls.markRead.push(ids);
      return markResult;
    },
    async connect(owner, next) {
      calls.connect.push(owner);
      handlers = next;
      return { stop: () => void calls.stopped++ };
    },
  };
  const idle: (() => void)[] = [];
  const store = new NotificationStore(transport, {
    idle(run) { idle.push(run); return idle.length; },
    cancel(handle) { idle[handle - 1] = () => {}; },
  });
  return {
    store, calls, transport,
    runIdle: async () => {
      for (const run of idle.splice(0)) run();
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
      else await new Promise(resolve => setTimeout(resolve, 0));
    },
    handlers: () => handlers!,
    failMarks: () => { markResult = false; },
  };
}

const item = (id: string, read = false): NotificationItem => ({ id, source: "personal", kind: "reply", at: new Date(Date.now() - 1000).toISOString(),
  read, actor: "Ana", actorCount: 1, subject: "snip", title: null, excerpt: "", href: "/clusters/x" });

describe("notification store", () => {
  it("does nothing for visitors and defers the first count to idle time", async () => {
    const { store, calls, runIdle } = harness({ counts: [3] });
    store.setOwner(null);
    await runIdle();
    expect(calls.count).toBe(0);
    store.setOwner("ana");
    expect(calls.count).toBe(0);
    await runIdle();
    expect(calls.count).toBe(1);
    expect(store.getUnread()).toBe(3);
    expect(calls.connect).toEqual(["ana"]);
    // Re-rendering with the same account is a no-op (no repeated requests on navigation).
    store.setOwner("ana");
    await runIdle();
    expect(calls.count).toBe(1);
    expect(calls.connect).toHaveLength(1);
  });

  it("invalidates open lists only when the account changes, not on the first sign-in", async () => {
    const { store } = harness();
    const initial = store.getGeneration();
    store.setOwner("ana");
    expect(store.getGeneration()).toBe(initial);
    store.setOwner("ben");
    expect(store.getGeneration()).toBe(initial + 1);
    store.setOwner(null);
    expect(store.getGeneration()).toBe(initial + 2);
  });

  it("coalesces concurrent refreshes into one follow-up request", async () => {
    const { store, calls, runIdle, transport } = harness();
    const first = deferred<number>();
    transport.count = () => { calls.count++; return calls.count === 1 ? first.promise : Promise.resolve(0); };
    store.setOwner("ana");
    await runIdle();
    void store.refresh();
    void store.refresh();
    void store.refresh();
    expect(calls.count).toBe(1);
    first.resolve(5);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.count).toBe(2);
  });

  it("refreshes on personal signals and spreads shared broadcasts over a jitter window", async () => {
    const { store, calls, runIdle, handlers } = harness({ counts: [0, 1, 2, 3] });
    store.setOwner("ana");
    await runIdle();
    const generation = store.getGeneration();
    handlers().onSignal(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getUnread()).toBe(1);
    expect(store.getGeneration()).toBe(generation + 1);
    handlers().onSignal(true);
    handlers().onSignal(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.count).toBe(2);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(calls.count).toBe(3);
    // Missed events after a reconnection are recovered with one refresh.
    handlers().onResume();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.count).toBe(4);
  });

  it("disconnects after the tab is hidden for five minutes and resynchronises on return", async () => {
    const { store, calls, runIdle } = harness({ counts: [1, 4] });
    store.setOwner("ana");
    await runIdle();
    doc.hidden = true;
    doc.dispatch("visibilitychange");
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(calls.stopped).toBe(0);
    doc.hidden = false;
    doc.dispatch("visibilitychange"); // a short absence keeps the connection
    doc.hidden = true;
    doc.dispatch("visibilitychange");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls.stopped).toBe(1);
    doc.hidden = false;
    doc.dispatch("visibilitychange");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.connect).toHaveLength(2);
    expect(calls.count).toBe(2);
    expect(store.getUnread()).toBe(4);
  });

  it("switches accounts cleanly and discards responses for the previous account", async () => {
    const { store, calls, runIdle, transport } = harness();
    const late = deferred<number>();
    transport.count = () => { calls.count++; return late.promise; };
    store.setOwner("ana");
    await runIdle();
    store.setOwner("ben");
    expect(calls.stopped).toBe(1);
    expect(doc.count("visibilitychange")).toBe(1);
    expect(win.count("online")).toBe(1);
    late.resolve(9);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getUnread()).toBeNull();
    store.setOwner(null);
    expect(doc.count("visibilitychange")).toBe(0);
    expect(win.count("online")).toBe(0);
  });

  it("stops realtime and clears the badge when the session has ended", async () => {
    const { store, calls, runIdle } = harness({ counts: [2, "signed-out"] });
    store.setOwner("ana");
    await runIdle();
    await store.refresh();
    expect(store.getUnread()).toBe(0);
    expect(calls.stopped).toBe(1);
  });

  it("marks read optimistically, skips already-read items and reverts on failure", async () => {
    const { store, calls, runIdle, failMarks } = harness({ counts: [3] });
    store.setOwner("ana");
    await runIdle();
    await store.markRead([item("a"), item("b", true)]);
    expect(calls.markRead).toEqual([["a"]]);
    expect(store.getUnread()).toBe(2);
    expect(store.isRead(item("a"))).toBe(true);
    await store.markRead([item("a")]);
    expect(calls.markRead).toHaveLength(1);
    failMarks();
    await store.markRead([item("c")]);
    expect(store.getUnread()).toBe(2);
    expect(store.isRead(item("c"))).toBe(false);
    expect(await store.markAllRead()).toBe(false);
    expect(store.getUnread()).toBe(2);
  });

  it("shares read state with other tabs of the same account only", async () => {
    vi.useRealTimers();
    const a = harness({ counts: [3] }), b = harness({ counts: [3] }), other = harness({ counts: [7] });
    a.store.setOwner("ana");
    b.store.setOwner("ana");
    other.store.setOwner("ben");
    await Promise.all([a.runIdle(), b.runIdle(), other.runIdle()]);
    await new Promise(resolve => setTimeout(resolve, 10));
    await a.store.markAllRead();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(b.store.getUnread()).toBe(0);
    expect(b.store.isRead(item("anything"))).toBe(true);
    expect(other.store.getUnread()).toBe(7);
    for (const { store } of [a, b, other]) store.setOwner(null);
  });
});

describe("presentation helpers", () => {
  it("formats relative times compactly", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    expect(relativeTime("2026-12-10T11:59:30Z", now)).toBe("Just now");
    expect(relativeTime("2026-12-10T11:45:00Z", now)).toBe("15 min ago");
    expect(relativeTime("2026-12-10T11:00:00Z", now)).toBe("1 hour ago");
    expect(relativeTime("2026-12-09T10:00:00Z", now)).toBe("Yesterday");
    expect(relativeTime("2026-12-06T10:00:00Z", now)).toBe("4 days ago");
    expect(relativeTime("2026-11-20T10:00:00Z", now)).toBe("Nov 20");
    expect(relativeTime("2025-11-20T10:00:00Z", now)).toBe("Nov 20, 2025");
  });

  it("accepts only well-formed cursors", () => {
    expect(parseCursor("2026-12-10T12:00:00.000Z|00000000-0000-4000-8000-000000000001"))
      .toEqual({ at: "2026-12-10T12:00:00.000Z", id: "00000000-0000-4000-8000-000000000001" });
    expect(parseCursor("nonsense|x")).toBeNull();
    expect(parseCursor("2026-12-10T12:00:00.000Z|'; drop table")).toBeNull();
    expect(parseCursor(null)).toBeNull();
  });
});
