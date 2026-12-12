// use_tools: lets the model add tool groups it needs for the rest of the job (see groups.ts).
import { z } from "zod";
import { defineTool } from "./registry";
import { TOOL_GROUPS, type ToolGroup } from "./groups";

const requested = new Map<string, Set<ToolGroup>>();
export const requestedGroups = (jobId: string): Set<ToolGroup> => requested.get(jobId) ?? new Set();

const selectable = (Object.keys(TOOL_GROUPS) as ToolGroup[]).filter((g) => g !== "core" && g !== "release" && g !== "admin") as [ToolGroup, ...ToolGroup[]];

export const metaTools = [
  defineTool({
    name: "use_tools", risk: "read", capability: "ai.use",
    description: "Add tool groups you need (they are offered from your next step until the job ends). Groups: " +
      selectable.map((g) => `${g} (${TOOL_GROUPS[g]})`).join("; ") + ".",
    input: z.strictObject({ groups: z.array(z.enum(selectable)).min(1).max(selectable.length) }),
    async run(input, ctx) {
      const set = new Set([...requestedGroups(ctx.jobId), ...input.groups]);
      requested.set(ctx.jobId, set);
      if (requested.size > 500) requested.delete(requested.keys().next().value!);
      return { ok: true, summary: `Added tool groups: ${input.groups.join(", ")}. Their tools are available from your next step.` };
    },
  }),
];
