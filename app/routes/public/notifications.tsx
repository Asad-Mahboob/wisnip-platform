import { redirect } from "react-router";
import type { Route } from "./+types/notifications";

/**
 * Notifications live in the header bell's popover (wide screens) and
 * right-side drawer (phones); there is no dedicated page. Bookmarks and old
 * links return to the page the visitor came from (same origin only) or home.
 */
export async function loader({ request }: Route.LoaderArgs) {
  let target = "/";
  const referer = request.headers.get("referer");
  if (referer) {
    try {
      const from = new URL(referer);
      if (from.origin === new URL(request.url).origin &&
          !/^\/notifications(\/|$)/.test(from.pathname))
        target = from.pathname + from.search;
    } catch {
      // A malformed referer falls through to home.
    }
  }
  throw redirect(target);
}