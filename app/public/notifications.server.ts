import { clustersEnabled } from "./features";
import { z } from "zod";
import type { PublicDb } from "./data.server";
import type { NotificationItem, NotificationPage } from "./notifications";

export const notificationPageSize = 20;

const row = z.object({
  id: z.uuid(),
  source: z.enum(["personal", "broadcast"]),
  kind: z.enum(["reply", "like", "journey", "release", "announcement"]),
  at: z.string(),
  read: z.boolean(),
  actor: z.string().nullable(),
  actor_count: z.number().int(),
  subject: z.enum(["snip", "response"]).nullable(),
  title: z.string().nullable(),
  excerpt: z.string().nullable(),
  href: z.string().nullable(),
});

/** Only site-relative destinations leave the server; anything else is treated as unavailable. */
function safeHref(href: string | null) {
  if (!clustersEnabled && href && /^\/clusters(?:[/?#]|$)/.test(href)) return null;
  return href && /^\/(?![/\\])/.test(href) ? href : null;
}

export async function notificationPage(db: PublicDb, cursor: { at: string; id: string } | null): Promise<NotificationPage> {
  const { data, error } = await db.rpc("wisnip_notification_feed", {
    p_before: cursor?.at ?? null, p_before_id: cursor?.id ?? null, p_limit: notificationPageSize,
  });
  if (error) throw new Error(error.message);
  const items: NotificationItem[] = (data ?? []).map((value: unknown) => {
    const item = row.parse(value);
    return {
      id: item.id, source: item.source, kind: item.kind, at: item.at, read: item.read,
      actor: item.actor, actorCount: item.actor_count, subject: item.subject,
      title: item.title, excerpt: item.excerpt ?? "", href: safeHref(item.href),
    };
  });
  const last = items.at(-1);
  return { items, next: items.length === notificationPageSize && last ? last.at + "|" + last.id : null };
}

export async function unreadNotifications(db: PublicDb) {
  const { data, error } = await db.rpc("wisnip_notification_unread");
  if (error) throw new Error(error.message);
  return Math.max(0, Math.min(100, Number(data) || 0));
}

export function parseCursor(value: string | null) {
  if (!value) return null;
  const [at, id] = value.split("|");
  if (!at || Number.isNaN(Date.parse(at)) || !z.uuid().safeParse(id).success) return null;
  return { at, id };
}
