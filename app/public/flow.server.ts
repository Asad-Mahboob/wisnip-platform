import { pageSize } from "./pagination";
import { data } from "react-router";
import { catalogue, filters, interactions, publicRequest, uuid } from "./data.server";
import type { Publication } from "../catalogue/published.server";
import type { Production } from "../production";
import { readAuthorizedProduction } from "./production.server";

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

export async function loadFlow(request: Request, prepareOpening = false, context?: object) {
  const session = publicRequest(request, context);
  const url = new URL(request.url);
  const filter = filters(url);
  const firstId = uuid.safeParse(url.searchParams.get("entry")).data;
  const offset = prepareOpening ? 0 : Math.min(2_147_483_647, Math.max(0, Number.parseInt(url.searchParams.get("offset") ?? "", 10) || 0));
  if (!session) return { entries: [] as Publication[], taxonomy: [] as Publication[], reactions: [], more: false, filter, offset, opening: null, start: 0 };
  const { supabase, viewer, headers } = session;
  const options = { ...filter, offset, limit: pageSize + 1 };
  const feed = Promise.all([
    catalogue(supabase, ["flow"], options),
    firstId && !offset ? catalogue(supabase, ["flow"], { ...filter, entry: firstId, limit: 1 }) : [],
  ]).then(([list, pinned]) => {
    const entries = [...pinned, ...list.slice(0, pageSize).filter(entry => !pinned.some(item => item.id === entry.id))];
    const first = entries[0];
    const summary = first && "summary" in first.metadata ? first.metadata.summary : null;
    let opening: OpeningFlow | null = null;
    if (prepareOpening && !offset && summary?.revisionId) {
      const revision = summary.revisionId;
      opening = { entry: first.id, revision,
        snapshot: readAuthorizedProduction(supabase, first.id, revision, first)
          .then(snapshot => Buffer.byteLength(JSON.stringify(snapshot)) <= 512 * 1024 ? snapshot : null)
          .catch(() => null),
      };
    }
    return { entries, more: list.length > pageSize, opening };
  });
  const [content, taxonomy, reactions] = await Promise.all([
    feed,
    offset ? [] : loadTaxonomy(supabase),
    viewer.then(user => user ? feed.then(({ entries }) => interactions(supabase, entries.map(entry => entry.id))) : []),
  ]);
  const time = Number(url.searchParams.get("t"));
  const start = firstId === content.entries[0]?.id && time > 0 && time <= 86400 ? time : 0;
  return data({ ...content, taxonomy, filter, offset, reactions, start }, { headers });
}
