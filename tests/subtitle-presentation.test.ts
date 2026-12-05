import { expect, it } from "vitest";
import { subtitleStyle } from "../app/studio/subtitle-designer";

it("uses responsive sizing and a compact, readable default subtitle surface", () => {
  expect(subtitleStyle({})).toMatchObject({
    fontSize: "clamp(0.75rem, 2.4cqw, 1.5rem)",
    backgroundColor: "rgba(15, 15, 18, 0.78)",
    lineHeight: 1.35,
    maxWidth: "100%",
  });
});

it("keeps the typography and colors set by the author", () => {
  expect(subtitleStyle({ fontFamily: "serif", fontSize: 36, background: "#121212",
    color: "#ffffee", fontWeight: 700, opacity: 0.9 })).toMatchObject({
    fontFamily: "serif", fontSize: "5cqh", backgroundColor: "#121212",
    color: "#ffffee", fontWeight: 700, opacity: 0.9,
  });
});
