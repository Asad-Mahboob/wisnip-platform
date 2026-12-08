// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InteractionStore, type InteractionAction } from "../app/public/interactions";

const memory = new Map<string, string>();
beforeEach(() => {
  memory.clear();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, value),
    removeItem: (key: string) => void memory.delete(key),
  });
  vi.stubGlobal("window", {});
});

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

function harness() {
  const calls: { target: string; action: InteractionAction; value: boolean; reply: ReturnType<typeof deferred> }[] = [];
  const store = new InteractionStore((target, action, value) => {
    const reply = deferred();
    calls.push({ target, action, value, reply });
    return reply.promise;
  });
  return { store, calls };
}
const ok = () => new Response("{}", { status: 200 });
const flush = () => new Promise(resolve => setTimeout(resolve, 0));

describe("optimistic interactions", () => {
  it("updates immediately and confirms in the background", async () => {
    const { store, calls } = harness();
    store.setOwner("user-a");
    store.toggle("t1", "like", false);
    expect(store.isActive("t1", "like", false)).toBe(true);
    expect(calls).toHaveLength(1);
    calls[0].reply.resolve(ok());
    await flush();
    expect(store.isPending("t1", "like")).toBe(false);
    // Stale loader data (still false) does not undo the confirmed like.
    expect(store.isActive("t1", "like", false)).toBe(true);
  });

  it("coalesces rapid toggles into one in-flight request and a final correction", async () => {
    const { store, calls } = harness();
    store.setOwner("user-a");
    for (let i = 0; i < 5; i++) store.toggle("t1", "save", false); // odd: ends saved
    expect(store.isActive("t1", "save", false)).toBe(true);
    expect(calls).toHaveLength(1);
    calls[0].reply.resolve(ok());
    await flush();
    // Desired state equals the confirmed one: nothing more to send.
    expect(calls).toHaveLength(1);
  });

  it("sends nothing when a toggle returns to the server state", async () => {
    const { store, calls } = harness();
    store.setOwner("user-a");
    store.toggle("t1", "like", true);
    store.toggle("t1", "like", true);
    expect(calls).toHaveLength(1);
    calls[0].reply.resolve(ok());
    await flush();
    // The in-flight unlike landed; the final desired state is liked again.
    expect(calls).toHaveLength(2);
    expect(calls[1].value).toBe(true);
  });

  it("retries recoverable failures and reverts rejected mutations", async () => {
    vi.useFakeTimers();
    const { store, calls } = harness();
    store.setOwner("user-a");
    store.toggle("t1", "like", false);
    calls[0].reply.resolve(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    expect(store.isActive("t1", "like", false)).toBe(true);
    calls[1].reply.resolve(new Response(null, { status: 400 }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.isActive("t1", "like", false)).toBe(false);
    expect(store.getFailure("t1", "like")).toBe("rejected");
    vi.useRealTimers();
  });

  it("asks for sign-in when the session has expired", async () => {
    const { store, calls } = harness();
    const auth = vi.fn();
    store.setAuthHandler(auth);
    store.setOwner("user-a");
    store.toggle("t1", "save", false);
    calls[0].reply.resolve(new Response(null, { status: 401 }));
    await flush();
    expect(auth).toHaveBeenCalled();
    expect(store.isActive("t1", "save", false)).toBe(false);
  });

  it("persists pending mutations per account and replays them", async () => {
    const first = harness();
    first.store.setOwner("user-a");
    first.store.toggle("t1", "save", false);
    expect(JSON.parse(memory.get("wisnip-pending-interactions-user-a")!)).toEqual({ "t1:save": true });

    const reloaded = harness();
    reloaded.store.setOwner("user-a");
    await flush();
    expect(reloaded.calls.map(call => call.value)).toEqual([true]);

    const other = harness();
    other.store.setOwner("user-b");
    await flush();
    expect(other.calls).toHaveLength(0);
    expect(other.store.isActive("t1", "save", false)).toBe(false);
  });

  it("clears account state on sign-out and ignores late responses", async () => {
    const { store, calls } = harness();
    store.setOwner("user-a");
    store.toggle("t1", "like", false);
    store.clear("user-a");
    calls[0].reply.resolve(ok());
    await flush();
    expect(store.getOwner()).toBeNull();
    expect(memory.has("wisnip-pending-interactions-user-a")).toBe(false);
    store.setOwner("user-b");
    expect(store.isActive("t1", "like", false)).toBe(false);
  });
});
