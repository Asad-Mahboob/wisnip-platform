import { pageSize } from "./pagination";
import { data } from "react-router";
import { catalogue, filters, interactions, publicRequest, uuid } from "./data.server";
import { parsePublication, type Publication } from "../catalogue/published.server";
import type { Production } from "../production";
import { readAuthorizedProduction } from "./production.server";
import { discoveryCursor, type DiscoveryCursor } from "./flow-discovery";
import type { DiscoveryHints } from "./flow-history.browser";

type OpeningFlow = { entry: string; revision: string; snapshot: Promise<Production | null> };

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
  local?: { owner: string | null; hints: DiscoveryHints }) {
  const session = publicRequest(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const firstId = uuid.safeParse(url.searchParams.get("entry")).data;
  let after: DiscoveryCursor | undefined;
  if (!prepareOpening && url.searchParams.has("after")) {
    try { after = discoveryCursor.parse(JSON.parse(url.searchParams.get("after")!)); }
    catch { throw new Response("Invalid feed cursor", { status: 400 }); }
  }
  const empty = { entries: [] as Publication[], taxonomy: [] as Publication[],
    reactions: [] as Awaited<ReturnType<typeof interactions>>, cursor: null as DiscoveryCursor | null,
    needsLocal: false, filter, opening: null as OpeningFlow | null, start: 0 };
  if (!session) return data(empty);
  const { supabase, viewer, headers } = session;
  headers.set("Cache-Control", "private, no-store");
  const needsLocal = prepareOpening && request.headers.get("Cookie")?.split(";").some(
    cookie => cookie.trim() === "wisnip-flow-local=1");
  if (needsLocal) return data({ ...empty, needsLocal: true, taxonomy: await loadTaxonomy(supabase) }, { headers });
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
    const summary = first && "summary" in first.metadata ? first.metadata.summary : null;
    let opening: OpeningFlow | null = null;
    if (prepareOpening && summary?.revisionId) {
      const revision = summary.revisionId;
      opening = { entry: first.id, revision,
        snapshot: readAuthorizedProduction(supabase, first.id, revision, first)
          .then(snapshot => Buffer.byteLength(JSON.stringify(snapshot)) <= 512 * 1024 ? snapshot : null)
          .catch(() => null),
      };
    }
    const reactions = user ? await interactions(supabase, entries.map(entry => entry.id)) : [];
    const time = Number(url.searchParams.get("t"));
    const start = firstId === first?.id && time > 0 && time <= 86400 ? time : 0;
    return { entries, cursor, reactions, opening, start };
  });
  const [content, taxonomy] = await Promise.all([feed, prepareOpening ? loadTaxonomy(supabase) : []]);
  return data({ ...content, taxonomy, filter, needsLocal: false }, { headers });
}
