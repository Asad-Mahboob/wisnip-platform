# Public platform polish

Branch `refinement/public-platform-polish`, from `main` at `b10c01b`. A refinement of the
existing public platform. It doesn't redesign it, and it leaves Studio, the admin interface,
the database, the playback engines, SEO and notifications unchanged.

## How it was evaluated

`scripts/verify/public-audit.mjs` serves a production build against the configured Supabase
project, signed out and read-only, and drives Chromium:

- every public route at 320, 360, 390, 430, 768, 1024, 1440 and 1920 px, in light and dark,
  checking for horizontal overflow and taking screenshots at 390 and 1440 px;
- every route's loading placeholder, held open by delaying the route's data request, at 390
  and 1440 px in light and dark;
- client-side navigation between the primary sections, from a cold start and on repeat
  visits, at normal speed and on a slow network (400 ms latency, 1.6 Mbit/s). It records
  duration, how long a full-page placeholder was visible, loader requests and the number of
  active navigation items.

Signed-in pages (Profile, Settings, the notification popover and page) were captured with
`scripts/verify/notifications-e2e.mjs`, which runs the production build against a local
PGlite database with every migration applied. It now takes `--build <dir>`, so it can be
run against the baseline build too.

```
WISNIP_EXPORT_CHROMIUM=<chrome> node --env-file=.env scripts/verify/public-audit.mjs --build build --out <dir> [--quick]
WISNIP_EXPORT_CHROMIUM=<chrome> node scripts/verify/notifications-e2e.mjs --build build --screenshots <dir>
```

## Problems found

Navigation and loading:

1. **Every navigation showed a full-page placeholder.** On a normal connection it was visible
   for 66–190 ms on every section change, even though the destination's data arrived in about
   100 ms. The layout swapped the page for its placeholder the moment navigation started.
2. **Each hover-then-click ran the destination's loader twice.** `<Link prefetch="intent">`
   prefetched the route's data, but public loader responses are `Cache-Control: no-cache`, so
   the click fetched the data again. That doubled server and Supabase work on desktop
   navigations and saved no time.
3. **Two navigation items appeared active during navigation.** On desktop the active item had
   two indicators (a short line and an older full-width border), and the border stayed visible
   when another item became pending. On phones the old item kept its filled pill, and the
   pending item looked identical to the active one.
4. **Placeholders didn't match their pages.** The Journeys placeholder showed a ringed
   gradient hero and ringed card art, for a page that had no featured hero. Placeholder blocks
   touched (the title and tabs). Clusters showed tabs the page doesn't have, square avatars
   and a nested composer box. Library rows and the Home hero lines collapsed. About, Contact,
   Privacy, Terms and the subject and topic hubs showed a blank main area. Static titles,
   tabs and descriptions were replaced with grey blocks although they were already known.
5. The Library's search placeholder replaced the results instantly on every query.

Visual design:

6. Decorative gradients and concentric-ring patterns: the Home hero, the sign-in panel, card
   art placeholders and the Featured Flow rows. The Library introduction and the Profile
   header were gradient cards, and the Profile page stacked two cards.
7. Inconsistent content widths. The navigation bar was 1040 px wide, Home and Journeys
   1180 px, and the Library 1040 px, so the brand didn't line up with page content.
8. Page titles used different scales and spacing (Journeys' tabs pressed against its title).
   Section "Browse" links sat below their headings' baseline.
9. The Wisnip logo was underlined on hover: `.wp-platform a:hover` (0,2,1) beat
   `.wp-brand:hover` (0,2,0).
10. The signed-out account control was a boxed square on phones, unlike the Search icon beside
    it.
11. The Flow subject strip ran under the pinned Topics control and cut a label ("B…").
12. The Clusters composer was a field inside a card; on phones "Apply filters" sat indented
    on its own row.
13. On phones the Settings switches dropped below their descriptions (except the first, which
    happened to fit), so controls lined up inconsistently.
14. Repeated "DEFINITION" labels had decorative dots and an accent colour; the Home footer's
    links spread into a widely spaced grid on phones.

No route overflowed horizontally at any width, before or after.

## Refinements

**Loading and navigation** (`app/routes/public/layout.tsx`, `app/public/skeleton.tsx`,
`app/public/route-preload.ts`, `app/routes/public/library.tsx`)

- The current page stays in place while the next one loads. The destination's placeholder
  appears only if loading takes longer than 280 ms. Content renders as soon as its data arrives;
  nothing waits on the threshold. A slim progress line at the top of the viewport appears
  after 150 ms of loading.
- Navigation links preload only the destination's route code (JavaScript and CSS chunks) on
  hover, focus or touch. They no longer prefetch loader data, which removes the duplicate
  loader run. This adds no server or database requests.
- One indicator per navigation item. A pending destination brightens and its indicator grows
  as a slim line. The previously active item steps back, so only one item is ever emphasised,
  and pending is visually distinct from active. Labels keep one weight in every state, so the
  navigation never shifts.
- Placeholders are built from each destination's own containers and typography, so blocks
  take the size of the content that replaces them. Text lines are sized in `em` inside the real
  text element and centred in its line box. Titles, tabs, static descriptions, the Library
  search field and section headings render as themselves. Placeholders now exist for every
  public route, including the information pages and the subject and topic hubs. Blocks use the
  Edition's text colour at 8% strength, so they read in light and dark Editions. They pulse
  with opacity, which the compositor animates without repainting, and stay still with reduced
  motion.
- The Library's search results stay visible during a fast search, and placeholders appear only
  after the same threshold.

**Design** (`app/public/platform.css`; colours come only from Edition tokens)

- Decorative rings and multi-colour gradients removed everywhere. The Home hero and sign-in
  panel keep one quiet wash of the Edition's primary colour, and placeholders have none.
- One content frame (`--wp-frame: 1180px`). The navigation bar spans it, so the brand lines up
  with page content, and the Library uses it.
- One page-title scale and lead style across Journeys, Clusters, Library, Profile, Settings,
  Notifications, hubs and the information pages.
- Home: "Browse" links share their headings' baseline, Featured Flow rows are flat surfaces
  with a clear hover, the mobile hero is more compact, and the footer is tighter.
- The Library introduction and the Profile header are part of the page rather than cards.
- Clusters: the composer is one field with its actions; filters use the standard control shape.
- Flow: subjects fade out before the pinned Topics control instead of being cut. The Flow
  layout and its playback controls are otherwise unchanged.
- Settings: switches stay beside their descriptions at every width.
- The signed-out account control is a quiet pill on desktop and a plain icon on phones. The
  logo is never underlined.

## Measured navigation

Medians across three section changes per row (Home → Journeys → Clusters → Library, then
repeat visits), single runs on one machine. "Placeholder" is the time a full-page placeholder
was visible.

| Network, layout, visit | Duration before | after | Placeholder before | after | Loader requests before | after |
|---|---|---|---|---|---|---|
| normal desktop first | 220 ms | 137 ms | 118 ms | 0 ms | 2.0 | 1.0 |
| normal desktop repeat | 120 ms | 156 ms | 67 ms | 0 ms | 1.0 | 1.0 |
| normal mobile first | 167 ms | 153 ms | 114 ms | 0 ms | 1.3 | 1.0 |
| normal mobile repeat | 190 ms | 140 ms | 102 ms | 0 ms | 1.5 | 1.0 |
| slow desktop first | 785 ms | 508 ms | 553 ms | 157 ms | 2.0 | 1.0 |
| slow desktop repeat | 563 ms | 484 ms | 465 ms | 148 ms | 2.0 | 1.0 |
| slow mobile first | 571 ms | 521 ms | 537 ms | 153 ms | 2.0 | 1.0 |
| slow mobile repeat | 522 ms | 474 ms | 473 ms | 159 ms | 2.0 | 1.0 |

Navigation now makes one loader request instead of two. No full-page placeholder appears on a
normal connection; on a slow network it appears only for the part of the wait beyond 280 ms.
Every row reported exactly one active navigation item. The 13 ms readings for Home in the after
run are Home's own deferred shelves streaming in, not a page placeholder.

Repeat visits are not cached on the client. They still make one round trip of roughly
100–150 ms to the loader, because public loaders return `no-cache` data that includes the
viewer's own state. The "normal desktop repeat" difference (120 → 156 ms) is run-to-run noise
around that round trip. A client data cache would hide that time, but it could show stale
signed-in state, so it was left out deliberately.

## Verification

- `npm run typecheck`: clean.
- `npm run build`: passes.
- Vitest: 448 passed and 15 skipped across 49 files, excluding `tests/ai-refinement.test.ts`.
  That file has one failing test ("in Agent mode, an announcement without a tool call is
  pushed to actually act"); this branch changes no AI code, and the same test failed before
  this work.
- Public audit: no horizontal overflow on any route at any of the eight widths in light or
  dark. Every route has a placeholder. One active navigation item throughout.
- Notifications end-to-end on the refined build: 32/32 checks pass. These cover the badge
  count, pagination, mark read, navigation from a notification, a reply posted through the
  interface, preferences, account switching, isolation, the visitor experience, mobile, dark
  mode, start-up and idle request counts, and the empty, error and retry states.

## Screenshots

`docs/public-polish/before/` and `docs/public-polish/after/` hold matching captures (WebP):

- pages at 1440 px light and 390 px dark: Home, Flow, Journeys, Clusters, a discussion,
  Library, a Library entry, About and Sign in;
- loading placeholders for Home, Journeys, Clusters, Library, Profile and Settings at 1440 px
  light and 390 px dark;
- signed in: Profile at 1440 px light, Settings at 390 px light, the notification popover,
  and the notifications page at 390 px dark.

## Remaining issues and limitations

- **Journeys** had no published Journeys in the live catalogue, so the cinematic discovery
  page, Journey detail, resume and fullscreen controls could only be checked in their empty
  state and in their placeholders. They received the shared title, placeholder and token
  changes but no Journey-specific visual review.
- **First load of a Flow entry in headless Chromium.** In both builds, the first cold load of
  `/flow/<slug>` in a fresh browser sometimes took more than 30 s to reach DOMContentLoaded.
  The server delivers the complete document in 0.1–0.5 s, so the time is spent running the
  page's start-up scripts, most likely the Flow player's preparation on the software renderer.
  It did not recur once warm and was not investigated further, because the playback engines
  are out of scope. The Flow entry document is also large: 380 KB uncompressed.
- The Library entry production was not visually re-reviewed in detail. Programmable
  productions are authored content and were left untouched.
- The dark theme was checked with the default Edition only. Custom Editions inherit every
  change through the `--wp-*` tokens, but none was rendered.
- No real-device testing. Mobile layouts were checked with Chromium device emulation.
