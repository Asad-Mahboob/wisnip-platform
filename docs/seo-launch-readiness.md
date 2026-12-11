# Wisnip SEO launch readiness

Branch `refinement/seo-launch-readiness`

## Existing SEO audited

Wisnip already had React Router SSR, a request-independent production origin, readable catalogue URLs, canonical and robots metadata, a published-catalogue sitemap, and structured data for the site, educational resources, terms and discussions. The playback routes extracted authored production text and narration on the server.

The live sitemap audit covered all 55 listed educational entries, comprising two Flows and 53 Library entries. All 55 returned HTTP 200 while signed out and included distinct titles and descriptions, matching `https://wisnip.in` canonicals, educational JSON-LD and a reading section. The live sitemap listed zero Journeys. Journey and episode SEO were checked against the local production fixture. Journeys remain in the sitemap as canonical landing pages, with episode links discoverable from each Journey.

## Changes

- Added public, server-rendered About Us, Contact Us, Privacy Policy and Terms of Service pages. The pages use the existing public layout and Edition typography and color tokens. Contact Us uses the founder-confirmed address, **wisnip.info@gmail.com**.
- Linked the four pages in the Home footer and below Profile content. The legal pages have native section navigation and a last-updated date.
- Reused the existing SEO metadata and sitemap. Root Cluster discussions qualify when their bodies contain at least 140 characters after removing URLs and normalizing whitespace, with at least 12 distinct words. The sitemap reads as an anonymous visitor under the existing database visibility policy and explicitly filters out moderated posts.
- Corrected the Organization logo to reference the built image, supplied the Twitter image tag and removed the legacy WebSite search action. Cluster structured data describes eligible discussions and avoids publishing a page-sized reply count as the thread total.
- Added optional `GOOGLE_SITE_VERIFICATION` for the signed-out Home page. It takes the token from the HTML tag’s `content` attribute.
- Explained the origin of Wisnip’s name, **Wissen** (German for knowledge) + **Snip**. The Home title is **Wisnip — Explore Knowledge**. Home, About, Organization and WebSite structured data, the manifest and the branded social card reflect the platform’s broader knowledge-exploration identity. Individual entries keep their subject-specific copy.
- Added stable, host-independent URLs for the official favicon variants, touch icon, app icons, manifest and 1200×630 social card. The SVG wrapper embeds the original raster mark at favicon size to preserve its original proportions and shading. The Organization references the 512px icon. Content artwork remains the preferred share image when available.
- Added the official Instagram profile to Home, Profile, About and Contact. The same site configuration value feeds Organization `sameAs`. The links use a local icon and open in a new tab.
- Made authored Flow summary prose available alongside exploration notes. Improved Journey episode descriptions, previews and educational JSON-LD using the existing loader data. Extended the reading view to Journey prose and added a server-rendered Library definition fallback when extracted prose is unavailable.

The SEO paths use standard HTTP responses, React Router SSR and files served from the public root. On another host, serve the client build’s static files alongside the SSR application and supply the same browser-facing `APP_ORIGIN` at build time and runtime. Google Search Console verification depends on the public HTML or DNS, independent of the host.

Home metadata uses the description “Explore knowledge through immersive visual storytelling, interactive experiences and meaningful exploration. Discover Flows, Journeys and the Library on Wisnip.” About and the Organization entity use the definition “Wisnip is a knowledge exploration platform designed to transform information into understanding.”

## Files

| Area | Files |
| --- | --- |
| Informational pages and styling | `app/routes.ts`, `app/routes/public/information.tsx`, `app/public/information.tsx`, `app/public/platform.css` |
| Link placement and Home verification tag | `app/routes/home.tsx`, `app/routes/public/profile.tsx`, `.env.example` |
| Sitemap and metadata | `app/routes/public/sitemap.ts`, `app/routes/public/clusters.tsx`, `app/public/cluster-seo.server.ts`, `app/public/seo.ts`, `app/public/seo.server.ts` |
| Educational metadata and reading | `app/public/flow.server.ts`, `app/routes/public/journey.tsx`, `app/routes/public/library-entry.tsx` |
| Brand assets and HTML head | `app/root.tsx`, `app/routes/public/layout.tsx`, `public/favicon.ico`, `public/favicon.svg`, `public/favicon-96.png`, `public/apple-touch-icon.png`, `public/icon-192.png`, `public/icon-512.png`, `public/site.webmanifest`, `public/wisnip-social.jpg` |
| SEO regression coverage | `tests/seo-text.test.ts` |
| Report and captures | `docs/seo-launch-readiness.md`, `docs/seo-launch-screenshots/` |

## Verification

- Typecheck and production build passed.
- The focused SEO and request-origin run passed all 27 tests, including the Organization’s Instagram association.
- The full Vitest run finished with 468 passing, 7 skipped and one failing test. The same agent tool-call assertion failed at `tests/ai-refinement.test.ts:158` in an untouched copy of the original revision.
- An anonymous PostgreSQL query against the repository migrations returned a public root discussion and excluded a moderated discussion, a discussion tied to an unpublished Flow, a deleted discussion and a reply.
- The current live deployment returns 200 for Home, robots.txt, sitemap.xml, favicon, header logo and social image. Its Organization logo URL and the four new routes return 404. This branch has yet to be deployed.
- On the local build, Edge decoded the ICO, SVG, PNG icons and JPG social card. The manifest and image responses had the expected media types and dimensions. The Library identifier returned its existing 301 to the slug, missing educational entries returned 404, and signed-out Profile returned its sign-in redirect.
- The fixture recorded only the existing active Edition read for each information page after the shared maintenance cache was warm. Educational metadata uses the existing published catalogue and production text reads.
- At 390px in the local Edge fixture, the observed LCP samples for About, Flow, Journey and Library were 140, 944, 516 and 164 ms. Their observed CLS values were 0, 0.047, 0 and 0. These are local smoke measurements. Production field data and INP for the new build are pending deployment.

## Browser screenshots

Edge ran the production build locally with `APP_ORIGIN=https://wisnip.in`, a fixture Supabase API and a fixture Profile session. All four pages returned 200 and included their headings, copy, unique titles and production canonicals in the signed-out HTML. The brand asset URLs resolved against the build, sitemap XML parsed, robots.txt advertised the production sitemap, and Flow, Journey and Library educational text was available with JavaScript disabled. The fixture also verified discussion structured data for a substantial root post, `noindex` for a thin post and successful rendering of the public content routes and Settings.

The six views were inspected at 360, 390, 768, 1024 and 1440 pixels in light and dark modes. The mobile Home and Profile links were refined to a two-column layout. Individual captures are in `docs/seo-launch-screenshots/`.

| View | Light and dark across all five widths |
| --- | --- |
| About Us | [Screenshot matrix](seo-launch-screenshots/about-matrix.png) |
| Contact Us | [Screenshot matrix](seo-launch-screenshots/contact-matrix.png) |
| Privacy Policy | [Screenshot matrix](seo-launch-screenshots/privacy-matrix.png) |
| Terms of Service | [Screenshot matrix](seo-launch-screenshots/terms-matrix.png) |
| Home footer | [Screenshot matrix](seo-launch-screenshots/home-footer-matrix.png) |
| Profile links | [Screenshot matrix](seo-launch-screenshots/profile-links-matrix.png) |

[1200×630 Open Graph card](../public/wisnip-social.jpg)

![About Us at 390 pixels in dark mode](seo-launch-screenshots/about-390-dark.png)

![Home footer at 390 pixels in light mode](seo-launch-screenshots/home-footer-390-light.png)

## Founder approval

The contact address is confirmed. Before publishing the legal copy, confirm the legal operator and any required address, governing law and dispute venue, and the intended age and account-eligibility policy. Approve the licence for member contributions, moderation and suspension terms, and liability wording.

Confirm retention and backup periods, account and content deletion procedures, privacy request handling, and any provider or hosting disclosures required for the deployed service. The Privacy Policy describes the repository’s actual data flows and provides an email request channel. It gives no fixed deletion deadline or guarantee about backups, copies or search results.

## Google Search Console

1. After deployment, check that `https://wisnip.in/`, `https://wisnip.in/sitemap.xml` and `https://wisnip.in/robots.txt` are reachable while signed out. Set production `APP_ORIGIN` to `https://wisnip.in` at build time and runtime.
2. In [Google Search Console](https://search.google.com/search-console/welcome), choose **Add property → URL prefix** and enter `https://wisnip.in/`.
3. Choose **HTML tag** and copy the value inside the tag’s `content` attribute into the production `GOOGLE_SITE_VERIFICATION` environment variable. Deploy with that setting, then view the signed-out Home page source and confirm that it contains the provided meta tag. Return to Search Console and click **Verify**. Keep the token configured to retain verification. For a Domain property, add `wisnip.in` instead and publish the DNS TXT record Google supplies. [Google ownership verification](https://support.google.com/webmasters/answer/9008080)
4. In the verified property, open **Indexing → Sitemaps**. Enter `sitemap.xml` if Search Console shows the site prefix, or `https://wisnip.in/sitemap.xml` if the field expects a full URL. Click **Submit** and check that the status becomes **Success**. [Google Sitemaps report](https://support.google.com/webmasters/answer/7451001)
5. Use **URL Inspection → Test live URL** for `https://wisnip.in/`, `https://wisnip.in/about`, `https://wisnip.in/contact`, `https://wisnip.in/privacy`, `https://wisnip.in/terms` and educational URLs from `https://wisnip.in/sitemap.xml`. Check Google’s access and the declared canonical. Request indexing for Home after the favicon update. Verify that the assets at `https://wisnip.in/favicon-96.png` and `https://wisnip.in/wisnip-social.jpg` are accessible. [Google favicon guidance](https://developers.google.com/search/docs/appearance/favicon-in-search)
6. Review **Experience → Core Web Vitals** once the deployed URLs have field data.
