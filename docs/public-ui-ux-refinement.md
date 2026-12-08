# Public UI/UX refinement

Branch `refine/public-ui-ux` (from `main` at `183e715`). Not merged, pushed or deployed.

## Method
I ran the production build and captured every public page and key state (Home, Flow, Flow with transcript, Journeys, Clusters, a discussion, Library, Library search, the Library modal, a Library entry page, a subject hub, the sign-in modal, `/sign-in`, and 404). Each was captured at mobile (390 px), tablet (820 px) and desktop (1440 px) widths, in light and dark: 84 screenshots before and 84 after. No page had horizontal overflow before or after. Selected pairs are in `docs/ui-review/` (`before-*.png` / `after-*.png`).

## Problems found and changes made
| Area | Problem | Change |
|---|---|---|
| Errors / 404 | A missing page lost the whole shell: no header, no navigation, an unstyled column and a bare link. | Every public route now has an error boundary that renders inside the layout, with clear copy and next steps (Explore Flow, Browse the Library, Home, or Try again). The layout-level fallback is branded. |
| Flow text equivalents | “Explore further” notes were sentence fragments, split around inline Library terms. The transcript showed one subtitle cue per line. | The extractor now emits whole text blocks, flattens inline elements and the authored `term()`/`p()` helpers, and drops interface labels. The transcript has one paragraph per scene. Extracted text renders as headings and paragraphs (`TextBlocks`). This also improves Library “Read as text” and SEO descriptions. Covered by a new test. |
| Home | Empty Journeys shelf (“No published entries yet”). Hollow, tall Library cards. Text-only loading fallback. The hero pointed only to the Library. | Empty Journeys shelf omitted (resolved during SSR, so no layout shift). Compact Library cards, two columns on mobile, with a matching skeleton. Hero: “Start exploring” (Flow) as the primary action and “Browse the Library” as the secondary. |
| Clusters | No explanation of what Clusters is. Raw ISO dates. Discussion page had a giant “Discussion” heading and a bare text link back. | Lead line under the heading. Dates such as “Dec 8, 2026”, formatted in UTC so SSR and hydration match, with the full timestamp as a tooltip. Breadcrumb back link, visually hidden h1, and a replies label. |
| Library | The type kicker repeated in accent capitals on every entry. Full-width search button on mobile. Stray separator lines between cards on mobile. | Quieter type label, inline search button, separators removed. |
| Dialogs | Close controls varied (bordered square vs. round, text “×” glyph). | One round 40 px icon button (Lucide X) in every dialog. |
| `/sign-in` | Plain indigo button, inconsistent with the Google-branded modal button. | Same Google button, spinner state and full-width layout. |
| Hubs | Subject avatar distorted into an oval. Breadcrumb without affordance. Topics crowding the Flows heading. | Fixed 56 px avatar, back-arrow breadcrumb, section spacing. |
| Journeys | Native ▶ disclosure marker. Empty state not explaining what Journeys are. | Chevron disclosure pill matching other disclosures. Factual empty-state copy. |
| Accessibility | Flow page had no h1. Heading jump on Library pages. Links under 24 px tall (“Browse”, “Keep browsing”, post dates, Flow titles). | h1 on Flow (pinned title, or “Flow”). Heading levels passed to `TextBlocks`. Minimum target sizes. |

Unchanged on purpose: the open-book Flow layout, mobile summary-first order, centre-tap playback, players and engines, the floating header (a deliberate design), authored production backgrounds and content.

## Verification
- **Accessibility audit** (scripted; 9 pages × light/dark, mobile). Checks: unnamed controls, targets under 24 px, image alt text, h1 count and heading order, and WCAG text contrast against resolved backgrounds. All clear. The only remaining flag is the intentional Flow Pause button, which is 1 px until it receives keyboard focus and then becomes visible.
- **Alternative Edition palette** (green light / amber dark), injected via Edition token overrides: the refined components followed the tokens. Screenshots are in the session scratchpad only, not committed.
- `npm run typecheck`, `npm test` (328 passed, 3 skipped) and `npm run build` all pass.

## Not done (usage limit reached)
- **No performance comparison with `main`** was run for this branch. The changes are CSS, copy, error boundaries, and server-side text extraction (which runs once per revision). There are no new dependencies, requests or animations, but this is unmeasured. Recommended: re-run the round-2 benchmark (`se4x /flow` hard and client, desktop).
- **Profile and Settings** could not be inspected signed in (Google OAuth can't be automated here). Only shared styles reach them.
- **Edition screenshots** were checked programmatically only; I did not review them visually.
