import { themeSchema } from "../public/theme";
import { artworkSchema as artwork } from "./artwork";
import { z } from "zod";

export const sections = {
  subjects: { kind: "subject", title: "Subjects" },
  topics: { kind: "topic", title: "Topics" },
  flow: { kind: "flow", title: "Flow" },
  journeys: { kind: "journey", title: "Journeys" },
  library: { kind: "library", title: "Library" },
  editions: { kind: "edition", title: "Release editions" },
  settings: { kind: "settings", title: "Platform settings" },
} as const;

export type Section = keyof typeof sections;
export const kinds = ["subject", "topic", "flow", "journey", "journey-item", "library", "edition", "settings"] as const;
export type Kind = typeof kinds[number];
const link = z.strictObject({ productionId: z.uuid(), revisionId: z.uuid().nullable() });
export type ProductionLink = z.infer<typeof link>;
const datetime = z.iso.datetime().nullable();
const common = { title: z.string().trim().min(1).max(180), description: z.string().trim().max(10_000) };
const taxonomy = { subject: z.uuid().nullable(), topic: z.uuid().nullable() };
const hex = z.string().regex(/^#[0-9a-f]{6}$/i).or(z.literal(""));
const libraryText = z.string().trim().min(1).max(8_000);
export const libraryContent = z.strictObject({
  explanation: z.string().trim().min(1).max(40_000).optional(),
  examples: z.array(libraryText).max(20).optional(),
  formulas: z.array(libraryText).max(20).optional(),
  derivations: z.array(z.array(libraryText).min(1).max(30)).max(20).optional(),
  visualizations: z.array(z.strictObject({
    url: z.url({ protocol: /^https$/ }).max(2048),
    description: z.string().trim().max(1000),
  })).max(20).optional(),
});
export const drafts = {
  subject: z.strictObject({ ...common, visible: z.boolean(), avatar: z.string().max(80_000).optional() }),
  topic: z.strictObject({ ...common, subject: z.uuid(), visible: z.boolean(), avatar: z.string().max(80_000).optional() }),
  flow: z.strictObject({ ...common, ...taxonomy, artwork, summary: link.nullable(), exploration: link.nullable() }),
  journey: z.strictObject({ ...common, ...taxonomy, artwork, banner: artwork,
    presentation: z.enum(["movie", "collection", "episodic"]), trailer: link.nullable(), releaseAt: datetime }),
  "journey-item": z.strictObject({ ...common, artwork, production: link.nullable(), trailer: link.nullable(),
    season: z.int().positive().nullable(), episode: z.int().positive().nullable(), movie: z.int().positive().nullable(), releaseAt: datetime }),
  library: z.strictObject({ ...common, ...taxonomy, entryType: z.enum(["definition", "concept", "law", "formula", "term"]),
    body: z.string().trim().min(1).max(40_000), related: z.array(z.uuid()).max(40), content: libraryContent.optional() }),
  edition: z.strictObject({ ...common, journey: z.uuid(), artwork, accent: hex, page: hex, text: hex,
    startsAt: datetime, endsAt: datetime, active: z.boolean(), theme: themeSchema.optional(), environment: link.nullable().optional() }),
  settings: z.strictObject({ ...common, defaultLanguage: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/),
    languages: z.array(z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/)).min(1).max(20),
    visible: z.boolean(), editionsEnabled: z.boolean() }),
};
export type Draft = z.infer<(typeof drafts)[Kind]>;
export type LibraryDraft = z.infer<typeof drafts.library>;
export type Entry = { id: string; kind: Kind; slug: string; parent_id: string | null; draft: Draft;
  position: number; version: number; published_id: string | null; archived_at: string | null; updated_at: string };

export function sectionFor(kind: Kind): Section {
  return (Object.keys(sections) as Section[]).find((value) => sections[value].kind === kind) ?? "journeys";
}
export function productionLinks(draft: Draft): ProductionLink[] {
  const keys = ["summary", "exploration", "production", "trailer", "environment"] as const;
  const links = draft as Partial<Record<typeof keys[number], ProductionLink | null>>;
  return keys.flatMap((key) => links[key] ? [links[key]] : []);
}
export function editionActive(draft: z.infer<typeof drafts.edition>, now: number): boolean {
  return draft.active && (!draft.startsAt || Date.parse(draft.startsAt) <= now) &&
    (!draft.endsAt || Date.parse(draft.endsAt) > now);
}
