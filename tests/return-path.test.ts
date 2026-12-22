import { expect, it } from "vitest";
import { returnPath, withAuthError } from "../app/public/return-path";

it("keeps authentication redirects local after path normalization", () => {
  for (const path of ["//other.invalid", "/a/..//other.invalid", "/%2e//other.invalid"]) {
    expect(returnPath(path)).toBe("/");
    expect(withAuthError(path, "callback")).toBe("/?authError=callback");
  }
});

it("preserves a local episode, query and playback anchor", () => {
  const path = "/journeys/movie?episode=2&t=15#watch";
  expect(returnPath(path)).toBe(path);
  expect(withAuthError(path, "cancelled")).toBe("/journeys/movie?episode=2&t=15&authError=cancelled#watch");
});
