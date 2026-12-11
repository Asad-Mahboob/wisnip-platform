import { data } from "react-router";
import { z } from "zod";
import { validatedMutationOrigin } from "../../lib/request-origin.server";
import { publicConfig } from "../../lib/supabase.server";
import { publicSession } from "../../public/data.server";
import { notificationPage, parseCursor, unreadNotifications } from "../../public/notifications.server";
import type { Route } from "./+types/notifications-api";

async function member(request: Request, context?: object) {
  const session = await publicSession(request, context);
  if (!session?.user) throw data({ error: "Sign in to see notifications." }, { status: 401, headers: session?.headers });
  return { ...session, user: session.user };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const { supabase, headers, user } = await member(request, context);
  const url = new URL(request.url);
  try {
    switch (url.searchParams.get("view")) {
      case "count":
        return data({ unread: await unreadNotifications(supabase) }, { headers });
      case "page":
        return data(await notificationPage(supabase, parseCursor(url.searchParams.get("cursor"))), { headers });
      case "realtime": {
        // The member's own access token, already held by their browser session.
        // The server stays the only party that refreshes it.
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || session.user.id !== user.id) return data({ error: "Session unavailable." }, { status: 401, headers });
        const { url: supabaseUrl, key } = publicConfig();
        return data({ url: supabaseUrl, key, userId: user.id, token: session.access_token,
          expiresAt: session.expires_at ?? Math.floor(Date.now() / 1000) + 300 }, { headers });
      }
      default:
        return data({ error: "Unknown view." }, { status: 400, headers });
    }
  } catch {
    return data({ error: "Notifications are unavailable right now." }, { status: 503, headers });
  }
}

const readInput = z.object({ ids: z.array(z.uuid()).min(1).max(100) });

export async function action({ request, context }: Route.ActionArgs) {
  if (!validatedMutationOrigin(request)) return data({ error: "Invalid request origin." }, { status: 403 });
  const { supabase, headers } = await member(request, context);
  const form = await request.formData();
  const intent = form.get("intent");
  if (intent === "read-all") {
    const { error } = await supabase.rpc("wisnip_mark_all_notifications_read");
    if (error) return data({ error: "Notifications could not be updated." }, { status: 503, headers });
    return data({ ok: true }, { headers });
  }
  if (intent === "read") {
    const input = readInput.safeParse({ ids: form.getAll("id") });
    if (!input.success) return data({ error: "Invalid request." }, { status: 400, headers });
    const { error } = await supabase.rpc("wisnip_mark_notifications_read", { p_ids: input.data.ids });
    if (error) return data({ error: "Notifications could not be updated." }, { status: 503, headers });
    return data({ ok: true }, { headers });
  }
  return data({ error: "Invalid action." }, { status: 400, headers });
}
