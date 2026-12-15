import { pageSize } from "./pagination";
import { data } from "react-router";
import { catalogue, filters, forClient, interactions, publicRequest, uuid } from "./data.server";
import { parsePublication, type Publication } from "../catalogue/published.server";
import { preloadProductionText, readAuthorizedPreparedProduction, readAuthorizedText, type PreparedProduction } from "./production.server";
import { breadcrumbs, learningResource, siteOrigin, summarize } from "./seo.server";
import { catalogueIndex, resolveSlug } from "./catalogue-index.server";
import { artwork } from "./links";
import type { Seo } from "./seo";
import { responseStarted, timedSync } from "../lib/server-timing.server";

/** Server-rendered text equivalent of a Flow (narration and explanations). */
export type FlowAbout = {
  id: string;
  transcript: string[];
  notes: string[];
  concepts: { slug: string; title: string }[];
};

const flowDescription = "Explore ideas and how they work through short visual explanations, narration and interactive models on Wisnip.";

async function aboutFlow(db: Parameters<typeof catalogue>[0], flow: Publication,
  summary: Promise<PreparedProduction | null> | null) {
  if (!("summary" in flow.metadata)) return null;
  const { exploration } = flow.metadata;
  const [details, explore, index] = await Promise.all([
    summary,
    exploration?.revisionId === flow.metadata.summary?.revisionId ? summary?.then(value => value?.text) :
      exploration?.revisionId ? readAuthorizedText(db, flow.id, exploration.revisionId, flow).catch(() => null) : null,
    catalogueIndex(db).catch(() => null),
  ]);
  const narration = details?.text;
  const ids = details?.properties.libraryEntryIds;
  const concepts = Array.isArray(ids) ? ids.flatMap(id => {
    const entry = typeof id === "string" ? index?.byId.get(id) : undefined;
    return entry?.kind === "library" ? [{ slug: entry.slug, title: entry.title }] : [];
  }) : [];
  return {
    about: { id: flow.id, transcript: narration?.transcript ?? [],
      notes: [...new Set([...(narration?.text ?? []), ...(explore?.text ?? [])])].slice(0, 60), concepts } satisfies FlowAbout,
    seconds: narration?.durationSeconds,
  };
}
import { discoveryCursor, type DiscoveryCursor } from "./flow-discovery";
import type { DiscoveryHints } from "./flow-history.browser";

/**
 * The opening production's definition as JSON text. Streamed as one string, it is decoded on the
 * client as a single value and parsed by the validation worker, instead of being rebuilt object
 * by object on the main thread; the size check's serialization is the payload itself.
 */
type OpeningFlow = { entry: string; revision: string; snapshot: Promise<string | null> };

export async function loadTaxonomy(db: Parameters<typeof catalogue>[0]) {
  const records: Publication[] = [];
  const limit = 100;
  for (let offset = 0; ; offset += limit) {
    const page = await catalogue(db, ["subject", "topic"], { offset, limit });
    records.push(...page);
    if (page.length < limit) return records;
  }
}

export async function loadFlow(request: Request, prepareOpening = false, context?: object,
  local?: { owner: string | null; hints: DiscoveryHints }, slug?: string) {
  const session = publicRequest(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  let firstId = uuid.safeParse(url.searchParams.get("entry")).data;
  // A pinned Flow renders its production's text: load the parser while the catalogue is read.
  if (prepareOpening && (slug !== undefined || firstId)) preloadProductionText();
  // The taxonomy is independent of slug resolution and viewer discovery.
  const taxonomyRequest = session && prepareOpening ? loadTaxonomy(session.supabase) : Promise.resolve([]);
  // A missing slug or invalid cursor can terminate the loader before the join.
  void taxonomyRequest.catch(() => {});
  if (slug !== undefined) {
    if (!session) throw new Response(null, { status: 404 });
    const resolved = await resolveSlug(session.supabase, "flow", slug);
    if (!resolved) throw new Response(null, { status: 404 });
    firstId = resolved.id;
  }
  let after: DiscoveryCursor | undefined;
  if (!prepareOpening && url.searchParams.has("after")) {
    try { after = discoveryCursor.parse(JSON.parse(url.searchParams.get("after")!)); }
    catch { throw new Response("Invalid feed cursor", { status: 400 }); }
  }
  const origin = siteOrigin(request);
  const filtered = !!(filter.subject || filter.topic || filter.query);
  const feedSeo: Seo = { title: "Flow", description: flowDescription, url: origin + "/flow",
    robots: filtered || url.searchParams.has("after") ? "noindex, follow" : undefined };
  const empty = { entries: [] as Publication[], taxonomy: [] as Publication[],
    reactions: [] as Awaited<ReturnType<typeof interactions>>, cursor: null as DiscoveryCursor | null,
    needsLocal: false, localHints: false, filter, opening: null as OpeningFlow | null, start: 0, about: null as FlowAbout | null,
    seo: feedSeo, pinned: firstId ?? null };
  if (!session) return data(empty);
  const { supabase, viewer, headers } = session;
  headers.set("Cache-Control", "private, no-store");
  const needsLocal = prepareOpening && request.headers.get("Cookie")?.split(";").some(
    cookie => cookie.trim() === "wisnip-flow-local=1");
  // Visitors with local discovery history get a personalised feed from the
  // client. A pinned Flow (a shared or indexed URL) is always server-rendered.
  if (needsLocal && !firstId) return data({ ...empty, needsLocal: true, taxonomy: (await taxonomyRequest).map(forClient) }, { headers });
  const feed = viewer.then(async user => {
    if (local && local.owner !== (user?.id ?? null)) throw new Response("Feed account changed", { status: 409, headers });
    const [result, pinned] = await Promise.all([
      supabase.rpc("wisnip_discover_flows", {
        p_subject: filter.subject ?? null, p_topic: filter.topic ?? null, p_query: filter.query,
        p_pin: firstId ?? null, p_cutoff: after?.cutoff ?? null, p_after: after?.key ?? null,
        p_viewed: local?.hints.viewed ?? [], p_completed: local?.hints.completed ?? [],
      }),
      firstId && !after ? catalogue(supabase, ["flow"], { ...filter, entry: firstId, limit: 1 }) : [],
    ]);
    if (result.error) throw new Error(result.error.message);
    const rows = (result.data ?? []) as { snapshot: unknown; cutoff: string; rank_key: string[] }[];
    const last = rows.length > pageSize ? rows[pageSize - 1] : undefined;
    const cursor = last ? discoveryCursor.parse({ cutoff: last.cutoff, key: last.rank_key }) : null;
    const entries = [...pinned, ...rows.slice(0, pageSize).map(row => parsePublication(row.snapshot))];
    const first = entries[0];
    const revision = first && "summary" in first.metadata ? first.metadata.summary?.revisionId : null;
    const pinnedFlow = prepareOpening && firstId && first?.id === firstId ? first : null;
    // A pinned Flow renders its text (transcript, notes, library links), so its preparation is on
    // the page's critical path. Otherwise the opening production is used only by the streamed
    // snapshot: it downloads now and is prepared after the first byte. Compilation is always
    // after the first byte and arrives with the snapshot.
    const summary = prepareOpening && revision
      ? readAuthorizedPreparedProduction(supabase, first.id, revision, first, { deferred: !pinnedFlow }).catch(() => null)
      : null;
    let opening: OpeningFlow | null = null;
    if (summary && revision) {
      opening = { entry: first.id, revision,
        snapshot: Promise.all([summary, responseStarted()]).then(([prepared]) => prepared?.executable() ?? null).then(details => {
          const json = details ? timedSync("serialize", () => JSON.stringify(details.production)) : null;
          return json && Buffer.byteLength(json) <= 512 * 1024 ? json : null;
        }).catch(() => null),
      };
    }
    const [reactions, described] = await Promise.all([
      user ? interactions(supabase, entries.map(entry => entry.id)) : [],
      pinnedFlow ? aboutFlow(supabase, pinnedFlow, summary) : null,
    ]);
    const time = Number(url.searchParams.get("t"));
    const start = firstId === first?.id && time > 0 && time <= 86400 ? time : 0;
    return { entries: entries.map(forClient), cursor, reactions, opening, start, pinned: pinnedFlow, described };
  });
  const [content, taxonomy] = await Promise.all([feed, taxonomyRequest]);
  if (firstId && prepareOpening && !content.pinned) throw new Response(null, { status: 404, headers });
  const { pinned, described, ...rest } = content;
  let seo = feedSeo;
  if (pinned && "summary" in pinned.metadata) {
    const metadata = pinned.metadata;
    const subject = taxonomy.find(item => item.id === metadata.subject);
    const topic = taxonomy.find(item => item.id === metadata.topic);
    const path = "/flow/" + pinned.slug;
    const about = described?.about;
    const description = summarize(pinned.metadata.description || about?.transcript.join(" ") || about?.notes.join(" ") ||
      `Explore ${pinned.metadata.title} in an interactive Wisnip Flow.`);
    const image = artwork(pinned) ? new URL(artwork(pinned)!, origin).href : undefined;
    seo = {
      title: pinned.metadata.title, description, url: origin + path, type: "article", image,
      jsonLd: [
        learningResource(origin, { name: pinned.metadata.title, description, path, type: "Interactive explanation",
          seconds: described?.seconds, image, about: [subject?.metadata.title, topic?.metadata.title].filter((name): name is string => !!name) }),
        breadcrumbs(origin, [
          { name: "Flow", path: "/flow" },
          ...(subject ? [{ name: subject.metadata.title, path: "/subjects/" + subject.slug }] : []),
          ...(topic ? [{ name: topic.metadata.title, path: "/topics/" + topic.slug }] : []),
          { name: pinned.metadata.title, path },
        ]),
      ],
    };
  }
  // A pinned Flow is server-rendered even for visitors with local history;
  // their following pages still use that history (localHints).
  return data({ ...rest, taxonomy: taxonomy.map(forClient), filter, needsLocal: false, localHints: !!needsLocal, about: described?.about ?? null, seo,
    pinned: firstId ?? null }, { headers });
}
