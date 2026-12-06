import { describe, expect, it } from "vitest";
import { editionActive, type Entry, type Draft } from "../app/catalogue/model";
import { parsePublication } from "../app/catalogue/published.server";
import { readForm, validateRelationships } from "../app/catalogue/store.server";

function row(kind: Entry["kind"], draft: Draft, parent_id: string | null = null): Entry {
  return { id: crypto.randomUUID(), kind, draft, parent_id, slug: "example",
    position: 0, version: 1, published_id: null, archived_at: null, updated_at: "2026-12-03T00:00:00Z" };
}
const basic = { title: "Science", description: "" };

describe("Stage 9 catalogue", () => {
  it("rejects cyclic or cross-subject topic hierarchies", () => {
    const subject = row("subject", { ...basic, visible: true });
    const other = row("subject", { ...basic, visible: true });
    const first = row("topic", { ...basic, visible: true, subject: subject.id });
    const child = row("topic", { ...basic, visible: true, subject: subject.id }, first.id);
    expect(() => validateRelationships(child, [subject, first])).not.toThrow();
    expect(() => validateRelationships({ ...first, parent_id: child.id }, [subject, first, child])).toThrow("ancestor");
    expect(() => validateRelationships({ ...child, draft: { ...basic, visible: true, subject: other.id } },
      [subject, other, first])).toThrow("same subject");
  });

  it("preserves the exact production revision and converts IST release time to UTC", () => {
    const productionId = crypto.randomUUID();
    const revisionId = crypto.randomUUID();
    const form = new FormData();
    for (const [key, value] of Object.entries({
      title: "The Solar System", slug: "solar-system", parent: crypto.randomUUID(),
      production: `${productionId}|${revisionId}`, position: "2", releaseAt: "2026-12-03T15:00",
    })) form.set(key, value);
    expect(readForm("journey-item", form)).toMatchObject({
      position: 2, draft: { production: { productionId, revisionId }, releaseAt: "2026-12-03T09:30:00.000Z" },
    });
  });

  it("validates that a published manifest contains immutable revision IDs", () => {
    const id = crypto.randomUUID();
    const publication = {
      id, kind: "subject", slug: "science", parentId: null, position: 0,
      metadata: { ...basic, visible: true }, dependencies: { productions: [], resources: [] },
    };
    expect(parsePublication(publication)).toMatchObject({ id, metadata: { title: "Science" } });
    expect(() => parsePublication({ ...publication, dependencies: {
      productions: [{ productionId: id, revisionId: null }], resources: [],
    }})).toThrow();
  });

  it("round-trips ordered Library sections while preserving legacy definitions", () => {
    const form = new FormData();
    for (const [key, value] of Object.entries({
      title: "Motion", slug: "motion", body: "A change in position.", entryType: "concept",
    })) form.set(key, value);
    const legacy = readForm("library", form).draft;
    expect(legacy).not.toHaveProperty("content");
    const related = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of ["", ...related]) form.append("related", id);
    form.append("examples", "Second example");
    form.append("examples", "   ");
    form.append("examples", "First example");
    form.append("formulas", "<math><mi>v</mi></math>");
    form.append("derivations", "Start here.\r\n\r\nThen simplify.");
    form.append("visualizationUrl", "https://example.test/diagram.webp");
    form.append("visualizationDescription", "A position graph");
    const publication = {
      id: crypto.randomUUID(), kind: "library", slug: "motion", parentId: null, position: 0,
      dependencies: { productions: [], resources: [] },
    };
    expect(parsePublication({ ...publication, metadata: legacy }).metadata).toEqual(legacy);
    const { draft } = readForm("library", form);
    expect(parsePublication({ ...publication, metadata: draft }).metadata).toMatchObject({
      body: "A change in position.", related,
      content: {
        examples: ["Second example", "First example"],
        formulas: ["<math><mi>v</mi></math>"],
        derivations: [["Start here.", "Then simplify."]],
        visualizations: [{ url: "https://example.test/diagram.webp", description: "A position graph" }],
      },
    });
    form.set("visualizationUrl", "http://example.test/diagram.webp");
    expect(() => readForm("library", form)).toThrow();
  });

  it("activates and expires editions at the configured boundaries", () => {
    const draft = { ...basic, journey: crypto.randomUUID(), active: true, artwork: "", accent: "", page: "", text: "",
      startsAt: "2026-12-03T09:00:00Z", endsAt: "2026-12-03T10:00:00Z" };
    expect(editionActive(draft, Date.parse(draft.startsAt) - 1)).toBe(false);
    expect(editionActive(draft, Date.parse(draft.startsAt))).toBe(true);
    expect(editionActive(draft, Date.parse(draft.endsAt))).toBe(false);
    expect(editionActive({ ...draft, active: false }, Date.parse(draft.startsAt))).toBe(false);
  });
});
