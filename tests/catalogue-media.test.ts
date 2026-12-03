import { expect, it } from "vitest";
import { sanitizeAvatar } from "../app/catalogue/avatar";
import { artworkSchema, artworkUrl, slugify } from "../app/catalogue/artwork";

it("normalizes simple SVG artwork and rejects active or external SVG features", () => {
  const avatar = sanitizeAvatar('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#369e91"/></svg>');
  expect(avatar).toContain('<svg xmlns="http://www.w3.org/2000/svg"');
  expect(sanitizeAvatar(avatar)).toEqual(avatar);
  for (const svg of [
    '<svg onload="alert(1)"/>', '<svg><script>alert(1)</script></svg>',
    '<svg><image href="https://example.com/a.png"/></svg>',
    '<svg><circle fill="url(https://example.com/a)"/></svg>',
    '<!DOCTYPE svg [<!ENTITY remote SYSTEM "file:///secret">]><svg>&remote;</svg>',
    '<svg><path></svg>',
  ]) expect(() => sanitizeAvatar(svg)).toThrow();
});

it("keeps uploaded artwork immutable and limits storage path syntax", () => {
  const path = "d".repeat(64) + ".png";
  expect(artworkSchema.parse("storage:" + path)).toEqual("storage:" + path);
  expect(artworkUrl("storage:" + path)).toBe("/admin/catalogue-artwork?path=" + path);
  expect(artworkSchema.safeParse("storage:../picture.png").success).toBe(false);
  expect(artworkUrl("javascript:alert(1)")).toBe("");
  expect(slugify("  Énergie & Gravity  ")).toBe("energie-gravity");
});
