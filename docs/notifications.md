# In-app notifications

In-app only. No email, SMS, browser push or external services.

## What members are notified about

| Event | Kind | Recipient | Grouping |
| --- | --- | --- | --- |
| Someone replies to your Snip or response | `reply` | author of the parent post | Unread replies to the same post collapse into one row: "Ana and 2 others replied to your Snip". |
| Someone likes your Snip or response | `like` | author of the post | Unread likes on the same post collapse into one row. |
| A Journey is first published and visible | `journey` (broadcast) | every member | One shared row. Scheduled releases appear at `releaseAt`. Republishing never announces again. |
| A major content release | `release` (broadcast) | every member | Created by staff in **Admin → Announcements**. |
| An official announcement | `announcement` (broadcast) | every member | Created by staff in **Admin → Announcements**. |

Not notified, by design:
- individual Flow publications;
- saves, which are private;
- likes on Flows and Journeys, which have no member recipient;
- a member's own actions.

**Mentions** and **follows** are not covered. Mentions don't exist on the platform. Follows have a server intent but no interface. Neither was added.

## Architecture

```
wisnip_posts ──insert──▶ notify_reply ─┐
wisnip_reactions ─insert─▶ notify_like ┼─▶ wisnip_internal.notify ─▶ wisnip_notifications ─▶ realtime.send('notifications:<uid>')
catalogue_entries ─publish─▶ announce_journey ─▶ wisnip_broadcasts ─▶ realtime.send('notifications:all')
admin_publish_broadcast() ────────────────────▶ wisnip_broadcasts
```

* **Trusted creation.** Rows are written only by `SECURITY DEFINER` triggers and staff RPCs. Clients have no `INSERT`, `UPDATE` or `DELETE` grant on any notification table. The internal functions can't be executed by `anon` or `authenticated`. No service-role key is used or needed.
* **Personal notifications** (`wisnip_notifications`) are one row per recipient and group.
  * A partial unique index on `(recipient_id, group_key) WHERE read_at IS NULL` lets new events merge into the open, unread group.
  * Once that group is read, the next event opens a new row.
* **Idempotency and spam protection** (`wisnip_notification_events`) is a ledger keyed by `(recipient, event)`.
  * A re-delivered event never notifies twice.
  * Like → unlike → like never notifies twice.
  * The same ledger caps notifying events from one member to another at 30 per hour.
* **Broadcasts** (`wisnip_broadcasts`) are stored once.
  * Read state is per member: `wisnip_broadcast_reads` holds individual reads, and `wisnip_notification_state.broadcasts_read_before` is a watermark.
  * "Mark all as read" moves the watermark. It never writes a row per broadcast, and announcing never writes a row per member.
  * Members see live broadcasts from the last 60 days, but never ones from more than 14 days before they joined.
* **Deleted and unavailable content.**
  * Deleting a member's post cascades to notifications about it.
  * A deleted or moderated reply re-points its group at the newest remaining visible reply, or removes the group when none is left.
  * Withdrawing the only like in an unread group removes it.
  * An archived, hidden or unreleased Journey stops appearing. Its title and link always come from the live publication.
  * Destinations are site-relative paths only, checked in the database and again on the server.
* **Preferences.** Four switches in Settings are stored in `wisnip_profiles.settings` through the existing `wisnip_update_preferences`: `notifyReplies`, `notifyReactions`, `notifyReleases` and `notifyAnnouncements`. Switching one off stops new rows from being generated and also hides existing ones immediately, for both the list and the count.
* **Retention.**
  * Every new event prunes the recipient's own rows older than 120 days. This is bounded and index-served.
  * `admin_prune_notifications()` sweeps globally: read rows older than 60 days, any row older than 120 days, and broadcasts older than 180 days.

### Indexes (100k MAU)

| Need | Index |
| --- | --- |
| Feed and keyset pagination | `(recipient_id, updated_at desc, id desc)` |
| Unread count (capped at 100, shown as "99+") | partial `(recipient_id) WHERE read_at IS NULL` |
| Grouping upsert | partial unique `(recipient_id, group_key) WHERE read_at IS NULL` |
| Throttle | `(recipient_id, actor_id, created_at desc)` on the ledger |
| Broadcast window | partial `(visible_from desc, id desc) WHERE withdrawn_at IS NULL` |

Broadcast reads are bounded by the small number of live broadcasts, not by member count.

### Member API

All member functions are `SECURITY DEFINER`, scoped to `auth.uid()`, and treat anonymous Supabase sessions as signed out. RLS also restricts direct table reads to the recipient.

- `wisnip_notification_feed(p_before, p_before_id, p_limit)` returns personal and broadcast items in one list, ordered by `(at, id)` descending and keyset-paginated.
- `wisnip_notification_unread()`
- `wisnip_mark_notifications_read(uuid[])` ignores ids that aren't the caller's.
- `wisnip_mark_all_notifications_read()`

The server exposes these at `/notifications-api`:

| Request | Purpose |
| --- | --- |
| `GET ?view=count` | Unread count. |
| `GET ?view=page&cursor=…` | One page of the feed. |
| `GET ?view=realtime` | Realtime configuration: the member's own access token. The server remains the only party that refreshes it. |
| `POST intent=read` | Mark the given notifications read. Origin-checked. |
| `POST intent=read-all` | Mark everything read. Origin-checked. |

### Client

| Module | Loaded | Size |
| --- | --- | --- |
| `notifications.ts` (store) and `notification-bell.tsx` | with the layout | ≈2.7 kB gzip JS, ≈0.7 kB gzip CSS |
| `notification-center.tsx` (list) | on first hover, focus or open | 7.3 kB (2.6 kB gzip) |
| `notifications-realtime.ts` | after idle, signed-in members only | 61 kB (18 kB gzip) |

* **Requests.**
  * A member makes one unread-count request per session, at idle time after the load event.
  * Route changes never refetch.
  * Visitors make no requests at all.
* **Realtime.** Supabase broadcast-from-database on private topics `notifications:<uid>` and `notifications:all`, joined over one socket.
  * RLS on `realtime.messages` limits each member to their own topic and the shared one.
  * Payloads carry no content. A signal triggers one coalesced recount, and a reload of the list if it is open.
  * Platform-wide broadcasts are followed up after 0–15 s of random jitter, so members don't all recount at once.
  * The access token is cached and fetched from the server only near expiry. realtime-js asks for it on every heartbeat.
  * The socket disconnects after the tab has been hidden for 5 minutes. Returning reconnects and resynchronises once, and a rejoin after an interruption triggers one recount.
* **Accounts.** Switching account tears down the subscription, timers and listeners first, and discards in-flight responses for the previous account. Read-state changes are shared between tabs of the same account over `BroadcastChannel`.
* **Playback.** Nothing interrupts playback. Arrivals update only the badge, with no toasts or sounds. The popover doesn't pause players. On phones the bell opens `/notifications`.

## Deployment

1. **Review** `supabase/migrations/20261212100000_notifications.sql`. It only adds tables, functions, triggers and policies, plus a `CREATE OR REPLACE` of `wisnip_update_preferences` that adds four keys. No existing row changes.
2. **Apply** it to the live project (for example `supabase db push`, or the SQL editor). The `realtime.messages` policy is created only where Supabase Realtime is installed, which it is on hosted projects.
3. **Realtime.** Nothing to configure. The topics are private channels, authorised by the RLS policy that the migration adds on `realtime.messages`. They work whether or not "Allow public access" is enabled in Realtime settings. No `supabase_realtime` publication change is needed.
4. **Deploy** the application. The client degrades gracefully before the migration is applied: no badge appears, and the list shows its error state. So the order of steps 2 and 4 is not critical, but apply the migration first.
5. **Retention (optional).** Schedule `select public.admin_prune_notifications();` as a super administrator, or run it from the SQL editor periodically. Per-recipient pruning already happens on every event.

## Verification

* `tests/notifications-database.test.ts` (16 tests, PGlite with RLS and an emulated `realtime` schema) covers:
  * generation, grouping, self-exclusion, idempotency and throttling;
  * deletion, moderation and withdrawn likes;
  * preferences;
  * Journey announcements, including hidden and scheduled ones;
  * staff announcements and audit;
  * the join-date window and keyset pagination;
  * watermark mark-all;
  * cross-member isolation, anonymous sessions and realtime topic authorisation.
* `tests/notifications-store.test.ts` (11 tests) covers:
  * idle start, coalescing, signals and jitter, resume after reconnection;
  * hidden-tab disconnect and resync;
  * account switching and stale responses, ended sessions;
  * optimistic reads with revert, cross-tab sync;
  * time formatting and cursor parsing.
* `scripts/verify/notifications-e2e.mjs` runs the production build in Chromium against a disposable PGlite database with every migration applied. Its 32 checks cover:
  * badge accuracy, no refetch on navigation, popover pagination, mark one and mark all;
  * Escape and focus return, destination navigation;
  * a reply posted through the interface notifying its author;
  * preference switches;
  * dark mode, account switching, cross-member API isolation, cross-origin rejection;
  * visitors, mobile layout and navigation;
  * empty, error and retry states;
  * signed-in idle cost compared with a visitor (long tasks and requests).

  Screenshots are in `docs/notifications/screenshots/`.

```
WISNIP_EXPORT_CHROMIUM=<chrome> node scripts/verify/notifications-e2e.mjs   # after npm run build
```

## Known limitations

* Realtime delivery was verified at the database (signal and topic policy) and in the client store with a simulated transport. It was not verified against a live Supabase Realtime server, because the live database was intentionally left untouched.
* A scheduled broadcast or Journey release sends no realtime signal when its time arrives. Members see it on their next page load, or when they return to the tab after 60 s or more away.
* Mark-read in one browser updates other tabs of the same browser immediately. Other devices update on their next signal or load.
* Restoring a moderated reply does not recreate its notification.
* A legacy `notifications` boolean that older settings forms wrote to `wisnip_profiles.settings` is ignored.
