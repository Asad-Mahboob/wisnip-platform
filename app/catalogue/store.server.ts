import { paletteKeys } from "../public/theme";
import { sanitizeAvatar } from "./avatar";
import { artworkFields } from "./artwork";
import { MEDIA_BUCKET } from "../resources/media.server";
import { narrationKey, narrationSettings } from "../runtime/audio/narration/prepared";
import { sceneFingerprint } from "../production/prerender";
import { z } from "zod";
import type { requireAdmin } from "../lib/admin.server";
import { validateProduction } from "../production";
import { prepareResources, ResourceRegistry, type ResolvedResource } from "../resources";
import { drafts, productionLinks, type Draft, type Entry, type Kind, type Section } from "./model";
import { productionField, productionFields, supportsProductionField, type ProductionOption } from "./production-options";

type Database = Awaited<ReturnType<typeof requireAdmin>>["supabase"];
const entryColumns = "id,kind,slug,parent_id,draft,position,version,published_id,archived_at,updated_at";
export async function readCatalogue(db: Database, section?: Section): Promise<Entry[]> {
  const types: Partial<Record<Section, Kind[]>> = {
    flow: ["flow", "subject", "topic"],
    journeys: ["journey", "journey-item", "subject", "topic"],
    library: ["library", "subject", "topic"],
    editions: ["edition", "journey"],
    settings: ["settings"],
  };
  const result: Entry[] = [];
  for (;;) {
    const query = db.from("catalogue_entries").select(entryColumns);
    const kinds = section && types[section];
    if (kinds) query.in("kind", kinds);
    const { data, error } = await query.order("position").order("id").range(result.length, result.length + 499);
    if (error) throw new Error(error.code === "42P01" || error.code === "PGRST205"
      ? "Apply the Stage 9 catalogue migration to enable this workspace." : error.message);
    result.push(...data as Entry[]);
    if (data.length < 500) return result;
  }
}
export async function productionChoices(db: Database) {
  const results = await Promise.all([
    db.from("productions").select("id,title").is("archived_at", null).order("title"),
    db.from("production_revisions").select("id,production_id,label,version").order("version", { ascending: false }),
  ]);
  for (const result of results) if (result.error) throw new Error(result.error.message);
  return { productions: results[0].data ?? [], revisions: results[1].data ?? [] };
}

export async function publishedProductionChoices(db: Database): Promise<ProductionOption[]> {
  const result: ProductionOption[] = [];
  const size = 200;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await db.rpc("admin_published_productions").range(offset, offset + size - 1);
    if (error) throw new Error(error.message);
    const rows = data as ProductionOption[];
    result.push(...rows);
    if (rows.length < size) return result;
  }
}

export async function validateProductionChoices(db: Database, draft: Draft, previous?: Draft) {
  await Promise.all(productionFields.filter(field => field !== "environment").map(async field => {
    const link = productionField(draft, field);
    if (!link) return;
    const old = productionField(previous, field);
    const unchanged = old?.productionId === link.productionId && old?.revisionId === link.revisionId;
    if (!link.revisionId) {
      if (unchanged) return;
      throw new Error("Choose a published production revision for " + field + ".");
    }
    const [{ data: production, error }, { data: revision, error: revisionError }] = await Promise.all([
      db.from("productions").select("published_revision_id,archived_at").eq("id", link.productionId).maybeSingle(),
      db.from("production_revisions").select("mode:snapshot->settings->>mode")
        .eq("production_id", link.productionId).eq("id", link.revisionId).maybeSingle(),
    ]);
    if (error || revisionError) throw new Error(error?.message ?? revisionError?.message);
    if (!production || production.archived_at || !revision ||
      (!unchanged && production.published_revision_id !== link.revisionId) ||
      !supportsProductionField(field, revision.mode ?? "")) {
      throw new Error("Choose a compatible published production for " + field + ".");
    }
  }));
}

const slugSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase words separated by hyphens.").max(100);
export function readForm(kind: Kind, form: FormData) {
  const value = (name: string) => String(form.get(name) ?? "").trim();
  const nullable = (name: string) => value(name) || null;
  const values = (name: string) => form.getAll(name).map(item => String(item).trim());
  const nonempty = (name: string) => values(name).filter(Boolean);
  const number = (name: string) => value(name) ? Number(value(name)) : null;
  const flag = (name: string) => form.get(name) === "on";
  const date = (name: string) => value(name) ? new Date(value(name) + "+05:30").toISOString() : null;
  const link = (name: string) => {
    const [productionId, revisionId] = value(name).split("|");
    return productionId ? { productionId, revisionId: revisionId || null } : null;
  };
  const common = { title: value("title"), description: value("description") };
  const taxonomy = { subject: nullable("subject"), topic: nullable("topic") };
  let draft: unknown;
  switch (kind) {
    case "subject": draft = { ...common, visible: flag("visible"), avatar: sanitizeAvatar(value("avatar")) }; break;
    case "topic": draft = { ...common, subject: value("subject"), visible: flag("visible"), avatar: sanitizeAvatar(value("avatar")) }; break;
    case "flow": draft = { ...common, ...taxonomy, artwork: value("artwork"), summary: link("summary"), exploration: link("exploration") }; break;
    case "journey": draft = { ...common, ...taxonomy, artwork: value("artwork"), banner: value("banner"),
      trailer: link("trailer"), releaseAt: date("releaseAt"), presentation: value("presentation") }; break;
    case "journey-item": draft = { ...common, artwork: value("artwork"), production: link("production"), trailer: link("trailer"),
      season: number("season"), episode: number("episode"), movie: number("movie"), releaseAt: date("releaseAt") }; break;
    case "library": {
      const descriptions = values("visualizationDescription");
      const visualizations = values("visualizationUrl").flatMap((url, index) =>
        url || descriptions[index] ? [{ url, description: descriptions[index] ?? "" }] : []);
      const content = {
        explanation: value("explanation") || undefined,
        examples: nonempty("examples"),
        formulas: nonempty("formulas"),
        derivations: nonempty("derivations").map(item => item.split(/\r?\n/).map(step => step.trim()).filter(Boolean)),
        visualizations,
      };
      draft = { ...common, ...taxonomy, entryType: value("entryType"), body: value("body"),
        related: [...new Set(nonempty("related"))],
        ...(Object.values(content).some(field => field?.length) ? { content } : {}) };
      break;
    }
    case "edition": { const palette = (mode: string) => Object.fromEntries(paletteKeys.map(key => [key, value(mode + "-" + key)])); draft = { ...common, journey: value("journey"), artwork: value("artwork"), accent: value("accent"),
      page: value("page"), text: value("text"), startsAt: date("startsAt"), endsAt: date("endsAt"), active: flag("active"), environment: link("environment"),
      theme: { light: palette("light"), dark: palette("dark"), heading: value("heading") || "system", body: value("bodyFont") || "system" } }; break; }
    case "settings": draft = { ...common, defaultLanguage: value("defaultLanguage"),
      languages: [...new Set(form.getAll("languages").flatMap((item) => String(item).split(",")).map((language) => language.trim()).filter(Boolean))],
      visible: flag("visible"), editionsEnabled: flag("editionsEnabled") }; break;
  }
  const parsed = drafts[kind].parse(draft);
  return { draft: parsed, slug: slugSchema.parse(kind === "settings" ? "platform" : value("slug")),
    parent_id: z.uuid().nullable().parse(nullable("parent")), position: z.int().nonnegative().max(1_000_000).parse(number("position") ?? 0) };
}

export function validateRelationships(current: Pick<Entry, "kind" | "draft" | "parent_id"> & { id?: string }, entries: Entry[]) {
  const reference = (id: string, kind: Kind) => {
    const entry = entries.find((item) => item.id === id && item.kind === kind && !item.archived_at);
    if (!entry) throw new Error(`Choose an active ${kind}.`);
    return entry;
  };
  const { draft, kind, parent_id } = current;
  if (kind === "journey-item") {
    if (!parent_id) throw new Error("Choose a Journey.");
    reference(parent_id, "journey");
  } else if (kind !== "topic" && parent_id) throw new Error("This entry does not support a parent.");
  if ("subject" in draft && draft.subject) reference(draft.subject, "subject");
  if ("topic" in draft && draft.topic) {
    const topic = reference(draft.topic, "topic");
    if (!("subject" in topic.draft) || topic.draft.subject !== draft.subject)
      throw new Error("Choose the subject that owns the selected topic.");
  }
  if (kind === "topic" && "subject" in draft) {
    const seen = new Set([current.id]);
    let parent = parent_id;
    while (parent) {
      if (seen.has(parent)) throw new Error("A topic cannot be its own ancestor.");
      seen.add(parent);
      const ancestor = reference(parent, "topic");
      if (!("subject" in ancestor.draft) || ancestor.draft.subject !== draft.subject)
        throw new Error("Parent topics must belong to the same subject.");
      parent = ancestor.parent_id;
    }
    if (entries.some((item) => item.parent_id === current.id && "subject" in item.draft && item.draft.subject !== draft.subject))
      throw new Error("Move child topics before changing this topic’s subject.");
  }
  if ("related" in draft) draft.related.forEach((id) => {
    if (id === current.id) throw new Error("A library entry cannot relate to itself.");
    reference(id, "library");
  });
  if ("journey" in draft) reference(draft.journey, "journey");
  if ("startsAt" in draft && draft.startsAt && draft.endsAt && draft.startsAt >= draft.endsAt)
    throw new Error("Edition expiration must follow activation.");
  if ("defaultLanguage" in draft && !draft.languages.includes(draft.defaultLanguage))
    throw new Error("The default language must be in the supported languages list.");
}

export async function validateArtwork(db: Database, draft: Draft) {
  if ("summary" in draft) return;
  await Promise.all(artworkFields.map(async field => {
    const value = field in draft ? (draft as Partial<Record<typeof field, string>>)[field] : undefined;
    if (!value?.startsWith("storage:")) return;
    const { data, error } = await db.storage.from(MEDIA_BUCKET).exists(value.slice(8));
    if (error || !data) throw new Error("Uploaded artwork is unavailable. Upload it again before saving.");
  }));
}

export async function publicationManifest(db: Database, entry: Entry, entries: Entry[]) {
  validateRelationships(entry, entries);
  await validateArtwork(db, entry.draft);
  if ("summary" in entry.draft && (!entry.draft.summary || !entry.draft.exploration))
    throw new Error("Attach both the Flow summary and exploration before publishing.");
  if ("production" in entry.draft && !entry.draft.production)
    throw new Error("Attach a production before publishing.");
  if (entry.kind === "journey" && !entries.some((row) => row.kind === "journey-item" && row.parent_id === entry.id && row.published_id && !row.archived_at))
    throw new Error("Publish at least one associated production first.");

  const registry = new ResourceRegistry(async ({ resourceId, revisionId }) => {
    const { data, error } = await db.from("resource_revisions").select("document")
      .eq("id", revisionId).eq("resource_id", resourceId).maybeSingle();
    if (error || !data) throw new Error(`Resource revision ${revisionId} is unavailable.`);
    return data.document;
  });
  const productions = [];
  const catalogue = new Map<string, string>();
  function pinCatalogue(id: string, kind: Kind) {
    const dependency = entries.find((row) => row.id === id && row.kind === kind && row.published_id && !row.archived_at);
    if (!dependency?.published_id) throw new Error(`Publish the associated ${kind} before publishing this entry.`);
    catalogue.set(id, dependency.published_id);
  }
  if ("subject" in entry.draft && entry.draft.subject) pinCatalogue(entry.draft.subject, "subject");
  if ("topic" in entry.draft && entry.draft.topic) pinCatalogue(entry.draft.topic, "topic");
  if (entry.kind === "topic" && entry.parent_id) pinCatalogue(entry.parent_id, "topic");
  if ("journey" in entry.draft) pinCatalogue(entry.draft.journey, "journey");
  if ("related" in entry.draft) entry.draft.related.forEach((id) => pinCatalogue(id, "library"));
  const visited = new Map<string, string>();
  const visit = async ({ resource, dependencies }: ResolvedResource) => {
    if (visited.has(resource.revisionId)) return;
    if (resource.source.type === "asset") {
      const { data, error } = await db.storage.from(resource.source.bucket).info(resource.source.path);
      if (error || data?.size !== resource.source.byteSize) throw new Error(`Stored asset for "${resource.name}" is unavailable.`);
    }
    visited.set(resource.revisionId, resource.id);
    for (const dependency of Object.values(dependencies)) await visit(dependency);
  };
  try {
    for (const link of productionLinks(entry.draft)) {
      if (!link.revisionId) throw new Error("Choose an immutable Studio version for each associated production.");
      const { data, error } = await db.from("production_revisions").select("snapshot")
        .eq("id", link.revisionId).eq("production_id", link.productionId).maybeSingle();
      if (error || !data) throw new Error("An associated production revision is unavailable.");
      const parsed = validateProduction(data.snapshot);
      if (!parsed.success || parsed.production.id !== link.productionId) throw new Error("An associated production snapshot is invalid.");
      if ("summary" in entry.draft) {
        const mode = parsed.production.settings.mode;
        if (entry.draft.summary === link && mode !== "timeline") throw new Error("The Flow summary requires a timeline production.");
        if (entry.draft.exploration === link && mode === "timeline") throw new Error("The Flow exploration requires an interactive or hybrid production.");
      }
      const libraryIds = parsed.production.properties.libraryEntryIds;
      if (libraryIds !== undefined) {
        for (const id of z.array(z.uuid()).max(40).parse(libraryIds)) pinCatalogue(id, "library");
      }
      const subtitleIds = new Set(parsed.production.scenes.flatMap(scene => scene.subtitles.flatMap(track =>
        track.cues.flatMap(cue => cue.libraryReferences?.map(reference => reference.entryId) ?? []))));
      for (const id of subtitleIds) pinCatalogue(id, "library");
      for (const prepared of (await prepareResources(parsed.production, registry)).getAll()) await visit(prepared.resolved);
      for (const scene of parsed.production.scenes) {
        for (const clip of scene.audio) {
          if (!clip.enabled || clip.source.type !== "narration") continue;
          if (!clip.source.preparedResourceRefId || (clip.source.preparedKey &&
              clip.source.preparedKey !== await narrationKey(narrationSettings(clip))))
            throw new Error(`Prepare and save narration in "${scene.name}" before publishing.`);
        }
        if (scene.prerender?.mode === "video") {
          if (scene.prerender.fingerprint !== await sceneFingerprint(parsed.production, scene))
            throw new Error(`Refresh the prerender for "${scene.name}" before publishing.`);
          await visit(await registry.resolve(scene.prerender));
        }
      }
      productions.push(link);
    }
  } finally { registry.dispose(); }
  return { productions, catalogue: [...catalogue].map(([entryId, publicationId]) => ({ entryId, publicationId })), resources: [...visited].map(([revisionId, resourceId]) => ({ resourceId, revisionId })) };
}

export function draftError(error: unknown): string {
  if (error instanceof z.ZodError) return error.issues.map((issue) => `${issue.path.join(".") || "Entry"} · ${issue.message}`).join("\n");
  return error instanceof Error ? error.message : "Unable to complete the catalogue operation.";
}
