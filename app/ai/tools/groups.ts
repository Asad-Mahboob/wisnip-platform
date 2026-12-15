// Tool groups: the context-efficient tool selection. Every model call carries the core tools; the other
// groups are added when the human's words or the page make them relevant, or when the model asks for them
// with use_tools. Authorization is unchanged (authority, capability, risk and approvals are still checked
// on every call), and a registered tool called while its group is not offered still runs if authorised,
// so selection can only save context, never block work.
import type { TurnAuthority } from "../types";

export const TOOL_GROUPS = {
  core: "reading productions, source, skills, the Library and the workspace; source patches; creating productions and scenes; rendering frames; executing productions; findings",
  "audio-text": "narration (Kokoro preparation with measured durations, listening/transcription, timing sync), audio clips and score, objective audio diagnostics, subtitles",
  interaction: "Interactive Timeline authoring (variables, checkpoints, regions, routes, branches)",
  structure: "layers, production settings, scene order/removal, revisions, checkpoints of the draft",
  creative: "creative direction, engine capabilities, reference productions, approved references, creative projects and human decisions, skill files and skill proposals",
  review: "independent review, image export, the background production pipeline",
  content: "resources and the catalogue (Flows, Journeys, Library entries) drafts",
  release: "publishing and archiving (offered only when the human asked; approval still required)",
  admin: "platform administration (offered only when the human asked; approval still required)",
} as const;
export type ToolGroup = keyof typeof TOOL_GROUPS;

const GROUP_OF: Record<string, ToolGroup> = {
  // core
  get_workspace: "core", set_focus: "core", record_finding: "core", resolve_finding: "core", execute_production: "core",
  list_productions: "core", get_production: "core", create_production: "core", add_scene: "core", update_scene: "core", render_production_frames: "core",
  get_studio_state: "core", get_scene_details: "core", read_source: "core", outline_source: "core", search_source: "core", patch_source: "core", diff_source: "core",
  list_skills: "core", load_skill: "core", search_library: "core", get_creative_project: "core", record_creative_work: "core",
  // audio-text
  set_scene_narration: "audio-text", set_scene_subtitles: "audio-text", set_scene_score: "audio-text", inspect_narration: "audio-text",
  sync_narration_timing: "audio-text", update_audio_clip: "audio-text", update_subtitle_cue: "audio-text", prepare_narration: "audio-text",
  listen_narration: "audio-text", analyze_audio: "audio-text",
  // interaction
  set_interaction: "interaction",
  // structure
  update_layer: "structure", add_layer: "structure", remove_layer: "structure", set_production_settings: "structure", reorder_scenes: "structure",
  remove_scene: "structure", list_revisions: "structure", restore_revision: "structure", save_production_checkpoint: "structure",
  // creative
  get_creative_direction: "creative", set_creative_direction: "creative", get_engine_capabilities: "creative", find_reference_productions: "creative",
  search_creative_references: "creative", get_creative_reference: "creative", propose_creative_reference: "creative", list_creative_projects: "creative",
  start_creative_project: "creative", attach_creative_project: "creative", record_human_decisions: "creative", read_skill_file: "creative", propose_skill_update: "creative",
  // review
  review_production: "review", export_production_images: "review", start_production_pipeline: "review",
  // content
  search_resources: "content", get_resource: "content", create_code_resource: "content", create_character_resource: "content", attach_resource: "content", archive_resource: "content",
  list_catalogue: "content", get_catalogue_entry: "content", save_catalogue_draft: "content", archive_catalogue_entry: "content",
  // release / admin
  publish_production_revision: "release", archive_production: "release", publish_catalogue_entry: "release",
  platform_analytics: "admin", system_diagnostics: "admin", preview_cleanup: "admin", execute_cleanup: "admin", recent_audit_events: "admin",
  set_team_role: "admin", set_feature_flag: "admin",
};

/** Unknown tools (new ones not yet mapped) are core, so nothing silently disappears. */
export const groupOf = (name: string): ToolGroup => GROUP_OF[name] ?? "core";

const SIGNALS: [ToolGroup, RegExp][] = [
  ["audio-text", /narrat|voice|voice-?over|speech|spoken|audio|sound|music|score|ambien|subtitle|caption|kokoro|listen|pronounc|loud|mix/i],
  ["interaction", /interactiv|checkpoint|branch|learner (?:choos|decid|chang|drag|tap)|explor|hybrid|interaction|viewer (?:can|choos)|pause (?:and|until)/i],
  ["structure", /layer|setting|resolution|aspect|fps|frame rate|reorder|move scene|remove (?:the )?scene|delete (?:the )?scene|revision|restore|roll ?back|checkpoint of the draft/i],
  ["creative", /direction|style|look and feel|reference|inspir|creative project|decision|approve|skill|engine capabilit/i],
  ["review", /review|critique|evaluat|export|image files?|thumbnail|pipeline/i],
  ["content", /resource|catalog|catalogue|journey|flow|library entr|season|episode/i],
];

/**
 * Groups to offer for a turn: core, groups signalled by the human's words or the page, groups the
 * model requested with use_tools, and release/admin only under the matching authority (whose tools the
 * registry already restricts to those turns).
 */
export function selectGroups(input: { text: string; path?: string; authority: TurnAuthority; requested?: Iterable<ToolGroup>; studio?: boolean; hybrid?: boolean }): Set<ToolGroup> {
  const groups = new Set<ToolGroup>(["core", ...(input.requested ?? [])]);
  for (const [group, pattern] of SIGNALS) if (pattern.test(input.text)) groups.add(group);
  if (input.hybrid) groups.add("interaction");
  if (input.studio && input.authority.change) groups.add("structure");
  if (/\/admin\/(catalogue|flows|journeys|library|resources)/.test(input.path ?? "")) groups.add("content");
  if (input.authority.publish) groups.add("release");
  if (input.authority.administer) groups.add("admin");
  return groups;
}

export const groupIndex = (offered: Set<ToolGroup>) => (Object.keys(TOOL_GROUPS) as ToolGroup[])
  .filter((group) => !offered.has(group) && group !== "release" && group !== "admin")
  .map((group) => `- ${group}: ${TOOL_GROUPS[group]}`).join("\n");
