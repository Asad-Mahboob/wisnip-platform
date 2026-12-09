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
- **Alternative Edition palette** (green light / amber dark), injected via Edition token overrides: the refined components followed the tokens. Screenshots are in the session scratchpad only, not committed. Reviewed visually in the completion pass below.
- `npm run typecheck`, `npm test` (328 passed, 3 skipped) and `npm run build` all pass.

## Completion pass (verification only, no feature or design changes)

### Performance against `main`
Same harness and method as round 2 (`docs/production-readiness.md`): production builds of `main` (`183e715`) and this branch served side by side, headless Chrome, software GL, 8 scenarios × 2 rounds × 3 runs, alternating builds. Medians per round (`round 1 / round 2`):

| Scenario (`/flow` unless noted) | Metric | `main` | Branch |
|---|---|---|---|
| Desktop, cold | LCP | 900 / 380 ms | 404 / 368 ms |
| | First frame | 1,985 / 967 ms | 1,069 / 977 ms |
| Mobile, cold | LCP | 400 / 444 ms | 340 / 708 ms |
| | First frame | 968 / 1,259 ms | 880 / 1,775 ms |
| iPhone SE 4x, cold | LCP | 1,240 / 620 ms | 1,064 / 660 ms |
| | First frame | 4,673 / 2,461 ms | 5,410 / 2,517 ms |
| | TBT | 899 / 299 ms | 1,092 / 322 ms |
| iPhone SE 4x, warm | First frame | 1,671 / 1,428 ms | 1,883 / 1,667 ms |
| | Rerun, 2 × 5 runs, branch first | 2,353 / 1,631 ms | **2,030 / 1,514 ms** |
| iPhone SE 4x, client nav from Home | First frame | 1,808 / 1,741 ms | 1,819 / 2,234 ms |
| | TBT | 120 / 181 ms | 133 / 359 ms |
| Mobile 4x + Fast 4G, cold | First frame | 4,555 / 4,230 ms | 3,857 / 5,197 ms |
| Home, iPhone SE 4x, cold | LCP | 1,696 / 704 ms | 980 / 1,152 ms |
| Library, iPhone SE 4x, cold | LCP | 948 / 1,712 ms | 1,180 / 584 ms |

No scenario moves consistently in either direction: differences flip between rounds and are within the run-to-run variation documented in round 2. The one difference repeated in both rounds (warm first frame, branch ~200 ms later) reversed when re-measured with five runs and the branch first in each pair. CLS 0, one audio synchronisation per playback, drift ≤ 10 ms, 29–30 fps in both builds; the bottom bar stayed in place in every run.

Requests: +1 per Flow load and +2 per Home/Library load. These are three small chunks split out by the build (`error-page` 1.2 KB, the Lucide `X` 0.2 KB and `Compass` 0.3 KB icons), all `modulepreload`ed from the initial HTML, so they load in parallel and add no round trip. The large shared chunk is unchanged in size (renamed).

### Screenshots and Edition palettes (reviewed visually)
- All before/after pairs reviewed. Four committed “after” images predated the last edits and did not show them: Library separators, the full-width `/sign-in` Google button, the hub back arrow, and the discussion replies label. They were replaced with captures of the current build, which show all four as described above.
- Alternative Edition (green light / amber dark, Home, Clusters, the sign-in dialog, 404), regenerated against the current build: every refined component follows the tokens (hero actions, Browse links, nav indicator, 404 actions, Post button, dialog close). Only the Google button stays white, as Google's guidelines require.

### Profile and Settings (signed in)
Google sign-in cannot be automated, so these were rendered from a scratch copy of this branch (not committed) whose server treated requests as a stand-in signed-in user; Supabase reads used the publishable key only. Profile (empty states, tabs), the Edit profile dialog (new 40 px close control), Settings, the signed-in header and the in-shell error page all render correctly at mobile and desktop widths in light and dark, with no overflow. No branch change reaches Settings beyond its error boundary.

Pre-existing, not changed (no redesign in this pass): on mobile Settings the Subtitles switch wraps under its label while the Audio switch sits beside its own, and the Playback card has extra bottom space.

### Accessibility flag: Flow Play/Pause
Not a defect and not caused by this branch (the control dates from the platform foundation). The button is visually hidden until keyboard focus, like a skip link. Checked on `main` and the branch at mobile and desktop widths:
- Centre-tap lands on the production iframe (the hidden button does not intercept it) and toggles Pause → Play → Pause.
- Unfocused, the button is 1 × 1 with `clip-path: inset(50%)`, so it is not a pointer target. On Tab (second stop) it is a visible 44 × 44 control on top, inside the viewport, with a focus outline; Enter and Space toggle playback.

WCAG 2.5.8 is about pointer targets, and the pointer route (centre-tap on the whole surface) is far above 24 px. The audit measured every control at rest; measuring visually hidden controls while they have focus, all 18 page/scheme combinations pass. No product change was made.

### The three skipped tests
They are opt-in integration tests that need local executables, gated by environment variables; `.env` sets `WISNIP_EXPORT_CHROMIUM` and `WISNIP_EXPORT_FFMPEG` (so the Opus encoding test runs) but not the other two:
- `video-export.test.ts` × 2 (MP4 capture and cancellation) need `WISNIP_EXPORT_FFPROBE`.
- `flow-browser.test.ts` (end-to-end Flow, Studio, Journey and Library modal) needs `WISNIP_FLOW_CHROMIUM`.

Run with both set to the local Chrome and ffprobe: both video-export tests pass. The browser test fails identically on `main`: it looks for Library search results as buttons whose name begins with the title, but since `68bd066` (SEO round, already on `main`) results are crawlable links whose accessible name begins with the type label. It is a stale test that predates this branch, left unchanged here.
