import { afterEach, expect, it, vi } from "vitest";
import { FlowHost } from "../app/public/flow-host";

afterEach(() => vi.unstubAllGlobals());

it("invalidates queued callbacks and cannot cancel a replacement clock", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
    frames.push(cb),
  );
  const cancel = vi.fn();
  vi.stubGlobal("cancelAnimationFrame", cancel);
  const host = new FlowHost();
  const first = host.activate();
  const render = vi.fn();
  first.request(render);
  const next = host.activate();
  expect(cancel).toHaveBeenCalledWith(1);
  next.request(render);
  first.cancel(2);
  expect(first.request(render)).toBe(-1);
  expect(cancel).toHaveBeenCalledTimes(1);
  frames[0](12);
  frames[1](24);
  host.dispose();
  frames[1](36);
  expect(render.mock.calls).toEqual([[24]]);
});

it("transfers one pending definition to the selected session and cancels abandoned reads", async () => {
  const signals: AbortSignal[] = [];
  const fetch = vi.fn((_url: string, options: RequestInit) => {
    const signal = options.signal!;
    signals.push(signal);
    return new Promise<Response>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      if (signals.length === 2) resolve(Response.json({ id: "chosen" }));
    });
  });
  vi.stubGlobal("fetch", fetch);
  const host = new FlowHost();
  const session = new AbortController();
  host.prepare("/abandoned");
  host.prepare("/chosen");
  host.prepare("/chosen");
  await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
  // The definition is handed over unparsed; the validation worker parses it.
  expect(await host.take("/chosen", session.signal)).toEqual({ json: JSON.stringify({ id: "chosen" }) });
  expect(host.take("/chosen", session.signal)).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2);
  host.prepare("/pending");
  const pending = host.take("/pending", session.signal);
  session.abort();
  expect(await pending).toBeNull();
  expect(signals[2].aborted).toBe(true);
  host.prepare("/last");
  host.dispose();
  await vi.waitFor(() => expect(signals[3].aborted).toBe(true));
});
