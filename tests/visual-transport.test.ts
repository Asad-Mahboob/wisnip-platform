import { describe, it, expect } from "vitest";

import { VisualTransport } from "../app/runtime/visual/transport";

import type {
  VisualRenderRequest,
  VisualRuntimeMessage,
} from "../app/runtime/visual/types";

function request(
  frame: number,
  code = "module.exports = function Visual() {}",
): VisualRenderRequest {
  return {
    width: 1280,
    height: 720,
    visuals: [
      {
        id: "visual-1",
        code,
        context: {
          frame,
          time: frame / 30,
          globalFrame: frame,
          globalTime: frame / 30,
          fps: 30,
          width: 1280,
          height: 720,
          durationInFrames: 300,
          playing: true,
          properties: {},
        },
        children: [],
      },
    ],
  };
}

function setup() {
  const messages: VisualRuntimeMessage[] = [];

  const transport = new VisualTransport((message) => {
    messages.push(message);
  });

  return {
    transport,
    messages,

    renders: () =>
      messages.filter((message) => message.type === "wisnip:render"),

    registrations: () =>
      messages.filter((message) => message.type === "wisnip:register"),
  };
}

describe("Visual transport", () => {
  it("registers code before rendering", () => {
    const test = setup();

    test.transport.submit(request(0));

    expect(test.messages[0].type).toBe("wisnip:register");

    expect(test.messages[1].type).toBe("wisnip:render");
  });

  it("registers identical code only once", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.acknowledge(1, 2);
    test.transport.submit(request(1));

    expect(test.registrations()).toHaveLength(1);
    expect(test.renders()).toHaveLength(2);
  });

  it("allows only one frame in flight", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.submit(request(1));

    expect(test.renders()).toHaveLength(1);

    expect(test.transport.getMetrics().inFlight).toBe(true);
  });

  it("replaces outdated pending frames", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.submit(request(1));
    test.transport.submit(request(2));
    test.transport.submit(request(3));

    test.transport.acknowledge(1, 2);

    const renders = test.renders();

    expect(renders).toHaveLength(2);

    expect(renders[1].payload.visuals[0].context.frame).toBe(3);

    expect(test.transport.getMetrics().replacedFrames).toBe(2);
  });

  it("ignores incorrect acknowledgements", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.submit(request(1));

    expect(test.transport.acknowledge(99, 2)).toBe(false);

    expect(test.renders()).toHaveLength(1);
  });

  it("registers changed code", () => {
    const test = setup();

    test.transport.submit(request(0, "first"));
    test.transport.acknowledge(1, 2);
    test.transport.submit(request(1, "second"));

    expect(test.registrations()).toHaveLength(2);
  });

  it("does not include code in frame messages", () => {
    const test = setup();

    test.transport.submit(request(0));

    const visual = test.renders()[0].payload.visuals[0];

    expect(visual).not.toHaveProperty("code");
    expect(visual.moduleId).toBe("module-1");
  });

  it("records rendering metrics", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.acknowledge(1, 4.5);

    const metrics = test.transport.getMetrics();

    expect(metrics.renderedFrames).toBe(1);
    expect(metrics.lastRenderTimeMs).toBe(4.5);
    expect(metrics.inFlight).toBe(false);
  });

  it("releases pending work on disposal", () => {
    const test = setup();

    test.transport.submit(request(0));
    test.transport.submit(request(1));

    test.transport.dispose();
    test.transport.acknowledge(1, 2);
    test.transport.submit(request(2));

    expect(test.renders()).toHaveLength(1);

    expect(test.transport.getMetrics().inFlight).toBe(false);
  });
});
