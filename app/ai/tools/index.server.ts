import { adminTools } from "./admin-tools.server";
import { catalogueTools, resourceTools } from "./content-tools.server";
import { productionTools } from "./production-tools.server";
import { studioTools } from "./studio-tools.server";
import { sourceTools } from "./source-tools.server";
import { creativeTools, skillTools } from "./knowledge-tools.server";
import { creativeDirectionTools } from "./creative-direction-tools.server";
import { projectTools } from "./project-tools.server";
import { reviewTools } from "./review-tools.server";
import { workspaceTools } from "./workspace-tools.server";
import { metaTools } from "./meta-tools.server";
import { ToolRegistry, type AiCapability } from "./registry";

let registry: ToolRegistry | undefined;

export function wisnipTools(): ToolRegistry {
  return registry ??= new ToolRegistry([...productionTools, ...studioTools, ...sourceTools, ...resourceTools, ...catalogueTools, ...skillTools, ...creativeTools, ...creativeDirectionTools, ...projectTools, ...reviewTools, ...workspaceTools, ...metaTools, ...adminTools]);
}

/** Every capability. In this release only super administrators reach the AI layer at all. */
export const SUPER_ADMIN_CAPABILITIES: ReadonlySet<AiCapability> = new Set<AiCapability>([
  "ai.use", "ai.agent", "ai.configure", "ai.jobs", "database.inspect", "database.cleanup", "config.manage",
  "users.manage", "audit.read", "content.publish", "resources.manage",
]);
