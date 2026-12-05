import { expect, it } from "vitest";
import { canStaff, type StaffRole } from "../app/lib/team-permissions";

const capabilities = ["create", "edit", "review", "publish"] as const;

it.each<[StaffRole, boolean[]]>([
  ["creator", [true, true, false, false]],
  ["editor", [true, true, false, false]],
  ["reviewer", [false, false, true, false]],
  ["publisher", [false, false, false, true]],
  ["super_admin", [true, true, true, true]],
])("scopes the %s server permissions", (role, permissions) => {
  expect(capabilities.map(capability => canStaff([role], capability))).toEqual(permissions);
});

it("allows explicitly combined roles and denies a user without any role", () => {
  expect(capabilities.map(capability => canStaff(["creator", "reviewer"], capability)))
    .toEqual([true, true, true, false]);
  expect(capabilities.some(capability => canStaff([], capability))).toBe(false);
});
