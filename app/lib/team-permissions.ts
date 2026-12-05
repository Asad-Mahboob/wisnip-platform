export const teamRoles = ["creator", "editor", "reviewer", "publisher"] as const;
export type TeamRole = typeof teamRoles[number];
export type StaffRole = TeamRole | "super_admin";

const capabilities = {
  create: ["creator", "editor"],
  edit: ["creator", "editor"],
  review: ["reviewer"],
  publish: ["publisher"],
} satisfies Record<string, TeamRole[]>;

export function canStaff(roles: readonly StaffRole[], capability: keyof typeof capabilities) {
  return roles.includes("super_admin") ||
    (capabilities[capability] as readonly StaffRole[]).some(role => roles.includes(role));
}
