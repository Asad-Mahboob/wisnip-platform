import { z } from "zod";
import type { Route } from "./+types/flow-history";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { readBoundedUpload } from "../../resources/media.server";
import { requireVisitor, uuid } from "../../public/data.server";
import { historyBatchSize, historyLevel, type FlowRecord } from "../../public/flow-history";

const batch = z.object({
  owner: uuid,
  journey: z.boolean().optional(),
  records: z
    .array(
      z.object({
        entry: uuid,
        revision: uuid,
        seconds: z.number().min(0).max(86400),
        completed: z.boolean(),
      }),
    )
    .min(1)
    .max(historyBatchSize),
});

export async function action({ request }: Route.ActionArgs) {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!validatedMutationOrigin(request)) return new Response(null, { status: 403 });
  const { supabase, user, headers } = await requireVisitor(request);
  headers.set("Cache-Control", "private, no-store");
  let payload: z.infer<typeof batch>;
  try {
    payload = batch.parse(JSON.parse(new TextDecoder().decode(await readBoundedUpload(request, 60_000))));
  } catch {
    return new Response(null, { status: 400, headers });
  }
  if (payload.owner !== user.id) return new Response(null, { status: 403, headers });
  if (!payload.journey && payload.records.some((row) => !Number.isInteger(row.seconds)))
    return new Response(null, { status: 400, headers });
  const records = new Map<string, FlowRecord>();
  for (const record of payload.records) {
    const previous = records.get(record.entry);
    if (!previous || historyLevel(record) > historyLevel(previous)) records.set(record.entry, record);
  }
  const { data, error } = await supabase.rpc(
    payload.journey ? "wisnip_claim_journeys" : "wisnip_sync_flow_history",
    {
      p_owner: user.id,
      p_records: [...records.values()],
    },
  );
  return error ? new Response(null, { status: 503, headers }) : Response.json(data, { headers });
}
