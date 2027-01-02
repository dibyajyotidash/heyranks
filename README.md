# HeyRanks

Website growth intelligence for small businesses: a free 60+ check homepage scan, and on the $10 pass a
50-page full-site audit with evidence for every finding, category scores, competitor comparison, optional
keyword / backlink / AI-visibility data, a 26-week plan, weekly monitoring and period reports.
Admins see revenue, customers, signups, visits and external API costs.

## Run it locally

```
npm install
npm run seed:demo      # optional: demo login with 70 weeks of history + demo customers
npm run dev            # http://localhost:8787  (SQLite file in .data/dev.db)
npm test               # API, period maths and legacy-migration tests
```

Demo login: `demo@heyranks.com` / `demo-password`. To open `/admin` locally, start the server with
`ADMIN_EMAILS=demo@heyranks.com npm run dev`. Without `RESEND_API_KEY`, no email is sent: login and
reset links are printed in the terminal instead.

## Files

| File | Purpose |
|---|---|
| `index.html` | Landing page: free scan, live counters, pricing |
| `signup.html`, `login.html`, `reset.html` | Accounts: sign-up (name, email, password, emailed 6-digit code), login, password reset |
| `payment.html` | Return page after Cashfree checkout: confirms the payment and shows the plan |
| `dashboard.html` | User dashboard: scores, category health, full-audit card, period reports, fixes, account settings |
| `report.html` | Full-site audit report: 19 sections, issue drawer, filters, roadmap, settings; prints to PDF |
| `admin.html` | Admin: revenue, customers, signups, visits, user management |
| `assets/app.css`, `assets/app.js` | Shared styles, API helper and SVG charts for the app pages |
| `lib/api.js` | Every `/api/*` route |
| `lib/schema.js` | **Database schema + migrations** (source of truth; runs automatically) |
| `lib/reports.js` | Weekly → yearly period roll-ups |
| `lib/journey.js` | The dashboard's main view: plan day, rings, monthly checkpoints, next fixes, work log |
| `lib/llmstxt.js` | Free llms.txt generator: a draft from the site's own homepage, menu, sitemap and page titles |
| `lib/uptime.js` | Daily "is the site up?" check for paid sites, with down / back-up emails |
| `lib/auth.js` | Password hashing, sessions, login tokens, rate limits |
| `lib/cashfree.js` | Cashfree Orders API client and webhook signature check |
| `lib/plans.js` | Plans, prices and granting a plan (shared by the API and the daily job) |
| `lib/analytics.js` | Visitor analytics: records page views, builds the Admin → Visitors report |
| `assets/track.js` | Page-view tracker included on the public pages (no cookies) |
| `manifest.webmanifest`, `sw.js`, `offline.html`, `assets/pwa.js`, `assets/icons/`, `apple-touch-icon.png` | Phone app (PWA) for Android and iOS: see "Mobile app" below |
| `lib/core.js` | Email templates, saving scans, the daily job |
| `lib/scan.js` | Homepage scan: collects site-wide evidence in parallel and scores it |
| `lib/audit.js` | Full-site audit job: resumable crawl, link checks, data modules, AI analysts, findings, re-checks |
| `lib/analysis.js` | Pure scoring engine: checks → findings, category scores, coverage, roadmap, diffs |
| `lib/catalog.js` | Every check's meaning: severity, why, impact, steps, code, time, expertise, verification, references |
| `lib/crawler.js` | robots.txt (RFC 9309), sitemaps, URL rules, HTML extraction |
| `lib/domain.js` | Organizational domain, SPF / DMARC / DKIM / MX analysis, DNSSEC, RDAP, TLS certificate |
| `lib/net.js` | SSRF-safe fetching (every redirect hop must resolve to a public address), size caps |
| `lib/providers.js` | PageSpeed Insights, DataForSEO, AI-visibility providers, competitor comparison |
| `lib/ai.js` | Claude calls (structured JSON, budgets, refusal fallbacks) and the AI analysts |
| `lib/db.js` | Turso/libSQL adapter with the D1 API (Vercel + local) |
| `_worker.js` / `api/index.js` | Cloudflare / Vercel entry points (both call `lib/api.js`) |
| `scripts/dev.mjs` | Local server |
| `scripts/seed-demo.mjs` | Demo data (tagged, never counted in real stats) |
| `scripts/make-admin.mjs` | Makes an existing account an admin directly in the database |

## Data model

```
users 1─* sites 1─* scans          every scan result (signup, weekly, manual)
               1─* reports        roll-ups per weekly | monthly | quarterly | half_yearly | yearly period
users 1─* sessions, auth_tokens   logins (only SHA-256 hashes of tokens are stored)
users 1─* payments                verified payments → revenue stats
sites 1─* audits 1─* audit_pages  full-site audits; crawl queue + extracted pages (kept 45 days)
                 1─* findings     problems found by an audit (evidence only; text comes from lib/catalog.js)
sites 1─* finding_status          the owner's done / ignored / verified state per finding, kept across audits
sites 1─* competitors             competitor domains the owner tracks
sites 1─* uptime_checks           daily up-check result per paid site (kept ~13 months)
usage_events                      every paid external call and its cost (AI, keyword/backlink data)
rate_limits, page_views, meta     abuse limits, anonymous daily visit counts, schema version
```

Every scan updates the five reports whose period contains it, so the current week, month,
quarter, half-year and year are always live in the database. A period's report stops changing
when the period ends. Each report stores start/end/average/min/max score, mobile speed, and the issues
fixed, new and still open, compared with the last scan before the period began. Periods are calendar
periods in UTC (weeks run Monday to Sunday).

The schema migrates itself on the first API request. The old `customers`/`reports` tables are renamed
to `legacy_customers`/`legacy_reports`, and their data is copied into users, sites, scans and reports
(`test/migration.test.js`).

## Plans

| Plan | Sites | Weekly email | Period summaries by email | Rescans/day |
|---|---|---|---|---|
| Free | 1 | – | – | 3 |
| 180-Day Pass ($10, charged as ₹849) | 1 | ✓ | ✓ | 10 |
| Lifetime (no longer sold; existing customers keep it) | 3 | ✓ | ✓ | 10 |

Prices live in `PLANS` in `lib/plans.js`: `price` is the advertised USD price in cents, `cashfree_price`
is what Cashfree charges in paise. The landing page copy repeats the $10, so change both.
**We do it for you** (`PRICE_DFY_INR`, ₹4,999 by default) is paid at `/checkout?plan=dfy`. Send that link to a client after
agreeing the list of work in writing. Payment switches on their 180-Day Pass; a full refund takes it away.

New accounts start on Free. A paid plan is switched on by a **Cashfree payment**, by a verified
webhook from another provider (INR at ≥ `cashfree_price`, or USD at ≥ `price`), or by an admin
(Admin → Users → Manage).

- **A full refund removes access automatically.** A refunded 180-Day Pass loses its 180 days, and a refunded
  Lifetime plan returns to Free. Partial refunds don't change access.
- **Full-site audits are paid-plan only** (3 per site per day, 20 per user per month, plus one automatic
  weekly audit per site). The free plan gets the homepage scan.

## Scoring (score_version 4)

Every check is pass (full credit) / warn (partial, usually half) / fail (none) / not measured. Not-measured
checks are left out of every score, never counted as failures. Page-level and link checks earn credit in
proportion to the share of pages or links that pass. A category score is earned ÷ possible points of its measured checks; the overall Website Growth
Health Score weights the nine health categories (AI readiness 20, Technical 15, Performance 15, On-page 10, Content 10,
Conversion 10, Security 8, Email 7, UX 5; `CATEGORIES` in lib/catalog.js). Any critical problem caps the overall score at
59. Each problem is scored once, in one category. Domain expiry doesn't change any category score, but a
domain within 14 days of expiring is critical and so caps the overall score. Keyword,
competitor, backlink and AI-visibility data never change the health score. Coverage (share of check weight
measured) and confidence are shown with every score. Scores from different versions aren't
compared ("since last scan" is hidden across a change). A new scored check needs a new `SCORE_VERSION`, `since` on the
check, and the number of checks the site advertises kept true (a test enforces both).

Email checks use the **organizational domain** (`www.example.co.uk` → `example.co.uk`): SPF and MX are read
there, DMARC at `_dmarc.<organizational domain>` (a record found only at `_dmarc.www…` is reported as
misplaced), SPF on common sending subdomains (`send.`, `bounce.`, `mg.`…) is recognised, and
provider-specific SPF advice is given only when MX or SPF records prove the provider.

## Full-site audits (lib/audit.js)

`POST /api/sites/:id/audits` creates an audit and works on it in the background (`waitUntil`, 240 s per run).
Stages: collect (site-wide evidence, PageSpeed mobile + desktop) → crawl (up to 50 pages: homepage links
first, then sitemap URLs; robots.txt and Crawl-delay respected; same host and its www twin only) → links
(HEAD checks of uncrawled internal links, 30 outbound links, 60 sitemap URLs) → modules (competitors,
keywords, backlinks, AI visibility) → analyze (findings, scores, AI analysts, roadmap, diff). Each stage
saves its progress. One worker at a time: a run claims a 90-second lease with its own token, a heartbeat
renews it every 30 s, and every write requires the token, so a worker that lost its lease (or whose audit
was cancelled) stops without overwriting anything. Crawl-delay is honoured up to 5 s per request.

A run that ends with work left asks for the next run itself (`POST /api/audits/:id/continue`, signed with
HMAC-SHA256 of `CRON_SECRET`, or `ADMIN_SECRET` if that's unset). That needs `SITE_URL` and one of those
secrets; without them an unfinished audit resumes on the next status poll or the daily cron. Starting an
audit while one is running joins it.

## Environment variables

| Name | Required | Purpose |
|---|---|---|
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Vercel | Database (added by the Turso integration) |
| `RESEND_API_KEY` | yes | Email (reports, sign-up codes, resets). Without it, sign-up stops on Vercel |
| `ADMIN_EMAILS` | yes | Comma-separated. These users become admins once they confirm their email |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | optional | "Continue with Google" on login and signup (see *Sign in with Google*). The button only shows when both are set |
| `SITE_URL` | yes | `https://heyranks.com`. Used for links in emails and payment return URLs. Without it, links use `https://heyranks.com` (never the request's Host header) |
| `FREE_SCANS_PER_HOUR` | optional | Site-wide cap on free homepage scans (default 300), on top of 10 per visitor per hour |
| `FREE_SIMULATIONS_PER_DAY` | optional | Site-wide daily limit on Rank Simulator runs (default 40; 3 an hour per visitor). `FREE_SIMULATION_COST_CAP_USD` caps the AI cost of one run (default 0.30) |
| `FREE_COMPARES_PER_HOUR` | optional | Site-wide limit on competitor websites checked for the free comparison table (default 600) |
| `CRON_SECRET` | Vercel | Protects `/api/cron` (Vercel sends it automatically). Also signs audit continuations (with `SITE_URL`) |
| `ADMIN_SECRET` | optional | Manual job run: `POST /api/weekly` with header `X-Admin-Secret`. Signs audit continuations when `CRON_SECRET` isn't set |
| `AUDIT_DAILY_STARTS` | optional | With continuations on, how many due audits the daily cron starts (default 25) |
| `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY` | yes (payments) | Cashfree API keys (merchant.cashfree.com → Developers → API keys) |
| `CASHFREE_ENV` | yes (payments) | `sandbox` for test keys, `production` for live keys |
| `CASHFREE_WEBHOOK_SECRET` | optional | Webhook signing secret, if different from the secret key |
| `DODO_PAYMENTS_API_KEY`, `DODO_PRODUCT_180DAY` | optional | Dodo Payments key and product id. With both set, buyers outside India pay in US dollars through Dodo |
| `DODO_ENV` | with Dodo | `test` (default) or `live` |
| `DODO_WEBHOOK_SECRET` | with Dodo | Signing secret of the webhook (`whsec_…`) |
| `TEST_COUNTRY` | preview only | Country code (e.g. `US`) used instead of the visitor's on Vercel preview deployments, to test the dollar checkout. Ignored in production |
| `PAYMENT_LINK_180DAY`, `PAYMENT_LINK_LIFETIME` | optional | Fallback payment links, used only when Cashfree isn't configured |
| `GA4_MEASUREMENT_ID` | optional | Google Analytics 4 id (`G-…`). Loaded by `assets/track.js` with conversion events `scan_completed`, `generate_lead`, `sign_up`, `begin_checkout`, `purchase` |
| `GOOGLE_ADS_ID`, `GOOGLE_ADS_PURCHASE_LABEL`, `GOOGLE_ADS_FREE_CHECK_LABEL` | optional | Google Ads tag (`AW-…`) and the labels of its Purchase and Free check conversions, to use another Ads account. Loaded alongside GA4 only for visitors in the countries the ads run in (`ADS_COUNTRIES` in `lib/api.js`), never on previews |
| `META_PIXEL_ID` | optional | Meta (Facebook/Instagram) Pixel id, to use another dataset than the HeyRanks one built in. Off on preview deployments and where cookies need consent; the same events are sent as Lead, CompleteRegistration, InitiateCheckout, Purchase |
| `STRIPE_SECRET` / `RAZORPAY_SECRET` / `LEMONSQUEEZY_SECRET` | optional | Signing secrets for other providers' webhooks. Unsigned webhooks are rejected |
| `CURRENCY` | optional | Main currency in the admin revenue view (default `INR`) |
| `ANTHROPIC_API_KEY` | recommended | Claude: executive summary, content suggestions, sentiment, and Claude as an AI-visibility provider. Without it, summaries are written from the findings and those sections say "not configured" |
| `HEYRANKS_CLAUDE_MODEL` | optional | Claude model for all of the above (default `claude-opus-5-5`). `claude-sonnet-5-5` or `claude-haiku-5-5` cost less; see the cost model below |
| `FREE_AI_MODEL` | optional | Claude model for the homepage's free "would AI recommend you?" check only (defaults to `HEYRANKS_CLAUDE_MODEL`). A larger model (e.g. `claude-sonnet-5-5`) knows more real local businesses, so the competitors it lists look right to owners |
| `FREE_AI_CHECK_COST_CAP_USD` | optional | Hard cap on paid calls per free AI check (default 0.20). It covers Claude's answers, one web search, and one call to each other assistant |
| `FREE_AI_WEB` | optional | `0`: the free AI check runs its web search only when Claude names nobody, which is cheaper but leaves made-up names easier to miss |
| `PRICE_180DAY_INR`, `PRICE_180DAY_USD`, `PRICE_DFY_INR`, `PRICE_DFY_USD` | optional | 180-Day Pass price in rupees and dollars, and the "We do it for you" price (defaults 2549 and 30 until the launch offer ends on 31 Dec 2026, then 999 and 30; 4999 and 59; `lib/plans.js`). `PRICE_180DAY_USD_INDIA` (default 12) is the dollar figure shown to visitors who pay in rupees. Redeploy after changing them |
| `PRICE_DISPLAY` | optional | Pages show rupees in India and dollars elsewhere. When the country is unknown: dollars, or rupees with `INR`. Checkout always shows the exact charge |
| `DATAFORSEO_LOGIN`, `DATAFORSEO_PASSWORD` | optional | Keyword volumes/difficulty/rankings, competitor suggestions, keyword overlap and backlinks. Without them those sections say "not configured" (nothing is estimated) |
| `FREE_AI_ENGINES` | optional | Other assistants the free AI check asks besides Claude, such as `openai,gemini,perplexity` (each also needs its key). Empty by default: Claude only |
| `OPENAI_API_KEY` (+ optional `OPENAI_MODEL`, default gpt-6.1-terra) | optional | ChatGPT (OpenAI API) as an AI-visibility provider, also asked once in the free AI check |
| `GEMINI_API_KEY` (`GEMINI_MODEL` optional, default `gemini-3.8-flash`) | optional | Gemini as an AI-visibility provider |
| `PERPLEXITY_API_KEY` (+ optional `PERPLEXITY_MODEL`, default perplexity/sonar) | optional | Perplexity (Agent API with web search and sources) as an AI-visibility provider, also asked once in the free AI check |
| `AI_VISIBILITY_MAX_QUESTIONS` | optional | Questions per audit (default and maximum 5, plus one "what do you know about us" question) |
| `AUDIT_COST_CAP_USD` | optional | Hard cap on paid calls per audit (default 1.50) |
| `USER_MONTHLY_COST_CAP_USD` | optional | Hard cap on paid calls per customer per 30 days (default 1.00). For an agency (Admin, Manage, Websites), per website. Past it, audits still run but skip paid modules |
| `ANALYTICS_SALT` | optional | Any random string, mixed into the daily anonymous visitor ID |
| `PSI_KEY` | recommended | Google PageSpeed Insights API key. Without it Google's shared quota usually refuses, so scans have no speed score (`speed: null`) |
| `GOOGLE_PLACES_API_KEY` | optional | Google Business Profile audit (`lib/gbp.js`), read through Places API (New). Enable "Places API (New)" on the key's Google Cloud project. `GOOGLE_API_KEY` also works. Up to 3 requests per audit, reused for 27 days on weekly audits. `GBP_CALL_USD` sets the cost recorded per request (default 0.035) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` (or `TWILIO_MESSAGING_SERVICE_SID`), `TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID` | optional | Weekly WhatsApp summary to paying users who saved a WhatsApp number and ticked the weekly-summary box. The template SID (HX…) is required outside the Twilio sandbox: see "WhatsApp weekly summary" below. Test with `node --env-file=.env.local scripts/whatsapp-test.mjs +91…` |

## Cost model (per full audit)

Every paid call is recorded in `usage_events` with its cost (Claude: priced from token usage; DataForSEO:
the cost its API returns; other AI providers: a flat $0.01 estimate per answer). Admin → Overview shows
the spend by provider and the average and maximum cost per audit.

Rough cost of one owner-started audit with **every** integration on, at the defaults:

| Part | Calls | Approx. cost |
|---|---|---|
| Crawl, DNS, RDAP, TLS, PageSpeed (with `PSI_KEY`) | ~150 HTTP requests | $0 (function time only) |
| Claude analysts (`claude-opus-5-5`) | 2 + sentiment | $0.10–0.25 |
| AI visibility: Claude | 6 answers | $0.05–0.20 |
| AI visibility: OpenAI / Gemini / Perplexity | 6 answers each | ~$0.06 each (estimate; depends on the models you set) |
| DataForSEO (keywords, competitors, backlinks) | ~10–15 live tasks | roughly $0.15–0.40 (actual cost is recorded) |

So **about $0.45–1.10 per audit with everything on**, and $0.15–0.45 with only Claude. Guards that keep a $10
customer profitable:
- weekly audits reuse keyword, backlink and AI-visibility data, and the AI analysis, for 27 days; audits the
  owner starts reuse provider data for 6 days;
- `AUDIT_COST_CAP_USD` (default $1.50) per audit and `USER_MONTHLY_COST_CAP_USD` (default $1) per customer per
  30 days are hard stops: past them, audits complete with measured findings only;
- 3 owner-started audits per site per day, 20 per user per month.

Setting `HEYRANKS_CLAUDE_MODEL=claude-haiku-5-5` cuts the Claude part by roughly 40x; `claude-sonnet-5-5` by
about half. Whether the cheaper model's output is good enough is a product decision, so the default is the
most capable Opus model.

## Deploy on Vercel (+ Turso)

1. vercel.com → **Add New → Project** → import the repo. Framework preset: **Other** (vercel.json sets the rest).
2. Project → **Storage → Create Database → Turso Cloud** → connect. Tables are created on the first request.
3. Add the environment variables above, then **Redeploy**.
4. **Settings → Domains** → add `heyranks.com` and `www.heyranks.com`.
5. Sign up with an `ADMIN_EMAILS` address (the emailed code confirms it) to unlock `/admin`, then name the CEO in the **Team** tab.

`vercel.json` runs `/api/cron` daily at 06:00 UTC. On the first run each week it sends the weekly
reports. The other days it retries failures and emails monthly, quarterly, half-yearly and yearly
summaries once those periods end. It also settles unpaid Cashfree orders, checks that every paid site is up
(emailing the owner when one goes down or comes back), queues a weekly full audit for every
paid site whose last audit is over 6 days old, works on queued audits for up to ~110 s, and cleans up expired
sessions, tokens and old audit data (crawled pages after 45 days, audits and findings after ~13 months).

After deploying, check that query strings reach the API through the `/api/:route*` rewrite (for example,
`/dashboard` → Monthly tab shows monthly rows).

## Sign in with Google

"Continue with Google" on `/login` and `/signup` uses Google's OAuth 2.0 code flow with PKCE (`googleStart` and
`googleCallback` in `lib/api.js`). A random state in a 10-minute HttpOnly cookie must match on the way back,
so nobody can log a visitor into someone else's account. Only Google-verified email addresses are accepted.
Accounts are found by Google's account id, else by email: a confirmed account is linked and keeps its password;
an account that was opened with that email but never confirmed loses its password and other logins, because
Google has just proved who owns the address. New accounts start confirmed, with the website from the signup
form if one was typed. On an iPhone/iPad home-screen app the button is hidden (Google's page would open in
Safari, whose login the app can't see).

To switch it on:
1. [Google Cloud console](https://console.cloud.google.com/) → APIs & Services → **OAuth consent screen**:
   External, app name HeyRanks, support email, authorised domain `heyranks.com`, scopes `openid`, `email`,
   `profile` only, then **Publish app** (these basic scopes need no Google review).
2. **Credentials → Create credentials → OAuth client ID → Web application.** Authorised redirect URI:
   `https://www.heyranks.com/api/auth/google/callback` (add `http://localhost:8787/api/auth/google/callback` for `npm run dev`).
3. In Vercel set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `SITE_URL=https://www.heyranks.com` (the callback
   address is built from `SITE_URL` and must match step 2 exactly), then redeploy.

Vercel preview deployments use their own address, so Google sign-in only works there if you add that address too.

## Admin access

- **CEO** (one person): everything an admin can do, plus the **Team** tab: add an admin (10 at most), send the link
  again, log out, remove, and hand over the CEO role. The CEO picks from the registered accounts (free or paid) or
  invites an email address. A new admin gets an emailed link to
  choose their own password, so nobody ever shares one. The rules are in `lib/team.js`.
- **Admins** see and do everything else at `/admin`, and can see the team and the activity log. They can't add or
  remove admins, or change another admin's account.

While there is no CEO, any admin can name one in the Team tab, once. The first admin gets in one of two ways.

1. **With email working** (`RESEND_API_KEY` set): add the address to `ADMIN_EMAILS` in Vercel (for example
   `ADMIN_EMAILS=you@example.com`) and redeploy. Sign up with that address. The emailed code proves you own it, which unlocks admin.
   (An older account that never confirmed its email: use “Forgot password?” once.)
2. **Without email:** sign up at `/signup`, then copy `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` from Vercel
   into `.env.local` (it's git-ignored). Run `node --env-file=.env.local scripts/make-admin.mjs you@example.com`.

If the CEO can't get in any more, run the script in step 2 with `--ceo` after the address: that account becomes the CEO
and the old one becomes an admin.

## Visitor analytics (Admin → Visitors)

Modelled on the market_forecast_web analytics page. It shows:
- unique visitors, page views, pages per visit and sign-up rate;
- daily traffic and a visitor → sign-up → checkout → paid funnel;
- top pages, referrers and UTM campaigns;
- devices, browsers and operating systems;
- countries, cities and traffic by hour (IST);
- engagement: average time on screen, bounce rate and scroll depth;
- **Visitor activity**: the latest 100 visits, each with a Hot/Warm/Cold interest score, tags, the website
  they scanned and a timeline (pages with time and scroll, sections reached, clicks, FAQ opens, site events),
  with filters and CSV export;
- what visitors do, how far they read the homepage, most-clicked links, FAQ questions opened and chat questions.

Activity comes from `assets/track.js` (`type: "engage"` posts to `/api/track`), stored in `visit_events`:
- **Nothing typed into a form** is sent. Chat questions are kept with emails and phone numbers removed.
- It's stored only for a page view that was really recorded, with at most 200 events per page view.
- The browser sends updates every 15 s for 2 minutes, then every minute, and none after 30 minutes on a page
  (hiding or leaving the page still sends a final update).
- Google Analytics gets page addresses without query strings (except `utm_*`, `gclid`, `gbraid`, `wbraid`,
  `_gl`, `plan`), and never the chat text (`q`) or the scanned website (`site`).

Unlike market_forecast_web, it's private by design:
- **No IP address is stored.** Unique visitors use a hash of IP + browser that changes every day.
- **No third-party lookup.** Location comes from Vercel/Cloudflare geo headers, not an IP lookup service.
- **Minimal referrers.** Only the referring host name is kept, not the full URL.
- **No cookies** of our own (Google Analytics, when on, sets its own).
- **Limited retention.** Rows (visits and activity) are deleted after about 13 months.

Bots, headless browsers and admins aren't counted. The public pages load `assets/track.js`; the
dashboard and admin pages aren't tracked.

## Agencies and multi-site businesses (white-label.html, business.html)

`/white-label` (agencies reselling to clients) and `/business` (chains, franchises, multi-site brands) explain
what every website gets today and what is set up per partner (branding, one login, combined reports,
invoicing). The second list is marked "Set up with you" and the pages say plainly that it isn't self-serve
yet. Prices are quoted on request. The form (`assets/partners.js`) posts to `POST /api/partners`: requests
are saved in `partner_requests`, emailed to the first `ADMIN_EMAILS` address (else info@heyranks.com; contact messages go to both),
and listed in **Admin → Partners**, where you set a status and a note. Requests are deleted 2 years after
the last update.

The homepage points to both pages from the menu ("For partners"), from a line under the price ("Managing
several websites?") and from the `#partners` section after pricing. Clicks send the GA event `partner_cta`
(`type`: `white_label` or `business`); the requests themselves are in Admin → Partner requests.

## Page speed and weight

Pages are static HTML served from Vercel's edge cache (typically 60-300 ms to first byte), so speed comes down
to what each page pulls in. Rules that keep it light:

- **One web font.** Headings use Fraunces 600, self-hosted at `/assets/fonts/fraunces-600.woff2` (18 KB, SIL Open
  Font License in `assets/fonts/OFL.txt`), preloaded and declared inline in each page's `<head>` with
  `font-display: swap`. Body text uses the device's own interface font (`system-ui`, San Francisco, Segoe UI,
  Roboto) and code uses the device's monospace font, so there are no Google Fonts requests and no
  render-blocking font stylesheet. Before this, every page loaded 7 font files from two Google servers.
- **Caching** (`vercel.json`): `/assets/*` 10 minutes plus a day of stale-while-revalidate (a new deploy shows up
  within minutes); `/assets/fonts/*` a year, immutable (rename the file if the font changes); icons a week.
- **Scripts are `defer`** and small: `track.js` loads Google Analytics after the page, `support.js` (chat and
  WhatsApp) and `pwa.js` run after parsing. Nothing blocks the first paint except the page's own inline CSS.
- **Third-party images** (the partner logos) are `loading="lazy"` and `decoding="async"`, with a text fallback if
  a logo fails to load.

To check a change: open the page in Chrome, DevTools → Network (disable cache) and Performance, or run
`performance.getEntriesByType("resource")` in the console to list every request with its size and timing.

## Search engines and AI crawlers (robots.txt, sitemap.xml, IndexNow)

- `robots.txt` has one `User-agent: *` group, which AI crawlers (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot
  and the rest) follow too. Don't add a named "Allow: /" group for an AI crawler: a named group replaces the `*`
  group for that crawler, so it would be let into `/api/`, `/dashboard` and `/admin`.
- `sitemap.xml` lists every public page. Add new pages there, to every page's footer, and to `llms.txt`.
- After deploying new or changed public pages, run `node scripts/indexnow.mjs`. It sends the sitemap's URLs to
  IndexNow (Bing and others; ChatGPT search and Copilot draw on Bing's index). The key file
  `2a767f4f96146cb01db7929ffc96eb1d.txt` in the root proves we own the host; it isn't a secret.

## llms.txt guide and free generator (llms-txt.html, llms-txt-generator.html)

`/llms-txt` is a plain-English guide: what the file is, the format, how to add it on common platforms, and an
honest answer on whether AI assistants use it (Google has said it doesn't; nobody else has said they do). Keep
its "Updated" date and the "Does it actually work?" section current if that changes.

`/llms-txt-generator` posts to `POST /api/tools/llms-txt` (10 drafts an hour per visitor). `lib/llmstxt.js` reads
the homepage (name, meta description, schema.org business details), robots.txt, the sitemap and up to 10 key
pages (about, services, prices, contact first; logins, carts, archives and noindex pages left out; legal pages
under "Optional"), within about 20 seconds. No AI is used and nothing is stored: where something is missing the
draft says `[write this]`. It also shows the site's current llms.txt and warns if robots.txt blocks AI crawlers.
The scan's "No llms.txt file" fix links to the generator with the site filled in.

## Customer dashboard (dashboard.html)

The main view ("Your plan") is built by `GET /api/sites/:id/journey` (`lib/journey.js`) from stored results only:

- **Header:** business name, domain and "Day 28 of 180". Back-to-back passes add up ("Day 200 of 360").
- **Rings:** website health (latest full audit, else the homepage scan); *AI knows you* (assistants whose answer
  to "What do you know about …?" isn't a "don't know"); *AI recommends you* (assistants that named the business
  for at least one customer question); fixes done (fixed since the plan started, or marked done).
- **Since you started** (`sinceStart`): the plan's first full audit next to the latest. Scores only from the same scoring method, AI
  answers only for the same question to the same assistant, and fixes only when we saw them working on the live site.
- **Monthly checkpoints:** one per 30 days of the plan, each linking to the last full audit inside it.
- **Your next fixes:** the 3 most useful open fixes (the analyst's priorities, then the 26-week plan, then
  severity), each with time, where to do it, why, a step-by-step guide and text to copy. "I've done this"
  re-checks the live site; the fix is ticked off only when it passes (or, for checks we can't re-measure, on
  the owner's word until the next audit). Then the next fix moves up.
- **Work we did for you:** scans, full audits, AI-answer checks, fix re-checks, daily checks and month
  milestones, plus what's next. Each item shows its plan day ("Day 28") and a "Helps:" line saying why it matters.
- **Ask a question** opens the help chat; paid accounts also get a WhatsApp link to a person.

Tabs: **This month** (the above), **Report**, **180 days** and **Progress** (the earlier dashboard: score
history, categories, keywords).

- **Report** is built to be checked, not taken on trust. "Where you stand" is the audit's summary. "What the AI
  assistants said" has one row per assistant HeyRanks can ask, for a customer question (without your name)
  and a by-name question; every verdict opens the exact question, answer, model and date we counted, and
  assistants that weren't asked say why. The "why" bullets quote the answers instead of paraphrasing them.
  "Who AI recommends instead" is read from the answers by Claude (`extractAlternatives` in `lib/ai.js`); a name
  that no answer contains is dropped, and a website is shown only if an answer gives it. "How we measured
  this" states the sample size, the models, the rules and the limits.
- **180 days** is the plan day by day: daily checks (up / down), full audits and month starts, today's check
  in detail (load time, AI crawlers allowed, llms.txt, business details) and what's coming up.
- **Download PDF** prints a progress report from the same data: cover, where you stand, the assistants'
  answers, who they recommend instead, the next fixes (one page each, with steps and text to copy, for
  forwarding to whoever runs the website) and the work log.

The daily check (`lib/uptime.js`) reads the homepage, robots.txt and llms.txt. Besides down / back-up emails it
emails the owner when something that worked at the previous check stops (llms.txt gone, business details gone,
an AI crawler newly blocked). A request that fails counts as "unknown", never as missing.

Free accounts get the same page from their homepage scan and free AI check, with the paid parts marked.

## Mobile app (Android and iOS)

HeyRanks is installable as a Progressive Web App: it opens full-screen from the home screen, with its own
icon, and starts on `/dashboard`. There's no separate codebase: every deploy updates the app.

- **Android (Chrome, Edge, Samsung Internet):** the browser offers "Install app". On the dashboard and report
  pages, phones also get a one-time "Get the HeyRanks app" banner with an Install button.
- **iPhone / iPad (Safari):** Share → Add to Home Screen. The same banner shows these steps, since Safari has
  no install prompt.
- **Offline:** `sw.js` always loads pages from the network (never a stale score or price) and shows
  `offline.html` only when there's no connection. It never touches `/api` or other sites. Bump `CACHE` in
  `sw.js` when `offline.html` changes.
- **iOS login:** a home-screen app on iOS has its own cookies, separate from Safari, so Google login (which opens
  in Safari) is hidden there. People log in with their password ("Forgot password?" sets one).
- **Icons** are drawn from the logo: `assets/icons/icon-192.png` and `icon-512.png` (rounded),
  `maskable-512.png` (full-bleed, for Android's icon shapes) and `apple-touch-icon.png` (180 px, for iOS).

To list it in the Google Play Store later, wrap the same site as a Trusted Web Activity (for example with
PWABuilder or Bubblewrap). That needs a Play Console account and an `/.well-known/assetlinks.json` file.
Selling the ₹849 pass inside a store app may fall under Google Play's and Apple's in-app billing rules, so
check them before listing.

## Deploy on Cloudflare Pages (+ D1)

```
wrangler pages deploy . --project-name heyranks
wrangler pages secret put RESEND_API_KEY      # and the other variables above
```

The D1 binding is in `wrangler.toml`. Tables are created on the first request (no `d1 execute` step).
`_worker.js` serves only public files, so `lib/`, `scripts/` and other source files aren't downloadable.
For scheduled jobs, use a daily trigger (`0 6 * * *`) that calls `/api/weekly` with `X-Admin-Secret`.

## Payments (Cashfree)

Same approach as the market_forecast_web integration: Orders API `2023-08-01` and the JS SDK v3.

1. A logged-in user clicks a plan. `POST /api/checkout` saves a `pending` payment and creates a
   Cashfree order for ₹849 (the $10 pass). Clicking again within 30 minutes reuses the same order.
2. The browser opens Cashfree's checkout (UPI, cards, net banking, wallets).
3. Cashfree sends the user to `/payment?order_id=…` and calls `/api/webhook/cashfree`.
4. Both of these ask Cashfree's API for the order. The plan is granted only when the order is `PAID`
   for the right amount, and only once, however many times webhooks or page loads arrive.
5. A full-refund webhook marks the payment `refunded`, removes it from revenue and takes back the
   plan it paid for. Partial refunds change nothing.
6. Safety net: the daily cron re-checks Cashfree orders from the last 7 days that are still pending
   (the buyer paid but closed the tab, and the webhook never arrived). Whichever path switches a plan
   on also emails the buyer a receipt.

Setup in the Cashfree dashboard: add the webhook URL `https://heyranks.com/api/webhook/cashfree`
(payment success, failed and refund events), whitelist `heyranks.com`, then set the `CASHFREE_*`
variables. Test with sandbox keys and `CASHFREE_ENV=sandbox` first. Locally, Cashfree can't reach
your webhook, so the `/payment` page settles the order instead.

**Dollars outside India (Dodo Payments, `lib/dodo.js`):** off until its variables are set. The flow is the same, with
Dodo's hosted checkout page and `/api/webhook/dodo`. In the Dodo dashboard:

1. Create a one-time product "HeyRanks 180-Day Pass" in USD, with Pay What You Want on (minimum $9), tax-inclusive
   pricing on, and tax category SaaS. Each checkout sends today's price from `lib/plans.js`. Sell only the pass there:
   Dodo doesn't accept done-for-you services.
2. Add the webhook `https://www.heyranks.com/api/webhook/dodo` for the payment and refund events.
3. Set the `DODO_*` variables in Vercel and redeploy (the terms, privacy and pricing pages name Dodo from then on).
   Use `DODO_ENV=test` with a test key only on a preview deployment: test payments grant real passes.

**Other providers:** `/api/webhook` still accepts signed Stripe (`checkout.session.completed`),
Razorpay (`payment.captured`) and Lemon Squeezy (`order_created`) events, with `plan` in the
metadata. These are matched by email and applied once the user has confirmed that email.
If you take a payment some other way, record it in Admin → Users → Manage so revenue stays accurate.

## Still to do before launch

1. Set `SITE_URL=https://heyranks.com` and `RESEND_API_KEY`, and verify `heyranks.com` in Resend (DKIM).
   Until Resend is set, no report is marked as sent; they all go out once it is.
2. Set the `CASHFREE_*` variables, add the Cashfree webhook, and do one sandbox purchase end to end:
   pay, duplicate webhook, full refund (the plan should end) and partial refund (the plan should stay).
3. Set `PSI_KEY` so speed and Core Web Vitals show on every scan and audit (without it, Performance is
   "not measured").
4. Set `ANTHROPIC_API_KEY` for AI summaries and content suggestions; optionally `DATAFORSEO_*` and the
   OpenAI / Gemini / Perplexity keys + models. Each report lists which sources it used.
5. Have a lawyer review `terms.html`, `privacy.html` and `refund.html` for India (privacy now lists the AI
   and data providers that receive site data).
6. Before adding features to the landing page, ship and test them. Keyword, backlink and AI-answer data
   are described as "where those data sources are switched on".


## Final report (PDF)

`lib/finalreport.js` draws one short PDF: where the site stands, the fixes in order, then each fix with its steps and code. The free check offers it as a download (`GET /api/scan/report?id=`, two days) and attaches it to the results email; paid sites get it on the report page (`GET /api/audits/:id/pdf`) and attached to the Monday email. Fonts are in `lib/report-fonts` and shipped with the function through `includeFiles` in `vercel.json`. `scripts/build-sample-report.mjs` also writes `assets/sample-report.pdf`.

## Weekly report email

Each Monday (UTC) the daily job queues a full audit for every paid site, even if its owner ran one last week. The email goes out when that audit completes (`auditFinished` in `lib/core.js`); the next daily run sends anything left, and after 3 days without a finished audit the email goes out with the homepage check only. It links to the report, attaches the PDF and says what was fixed since the last report, what's new, what was marked done but is still there, the first three fixes, and the days left in the pass. A problem that couldn't be measured this time (`summary.unmeasured`) isn't called fixed. `sites.weekly_lease` stops two runs sending the same report. An audit the owner starts themselves is followed by a "Your report is ready" email with the same content.

## WhatsApp weekly summary

Paying users who save a WhatsApp number in Account and tick "Send me a short weekly summary on WhatsApp" (`users.whatsapp_weekly_at`) get a short summary after their weekly email (best effort: a failed WhatsApp never re-sends the email). Numbers saved before the box existed get nothing until the user ticks it: they were saved under "we don't send WhatsApp messages yet".

WhatsApp only delivers free text within 24 hours of the customer's last message to you, so the weekly summary is sent as an approved template:

1. Twilio Console → Messaging → Senders → WhatsApp senders: register your WhatsApp Business sender (needs a Meta Business account; use a number that isn't on the WhatsApp app).
2. Twilio Console → Messaging → Content Template Builder → Create: name `heyranks_weekly`, language English, type Text, category **Utility**, body:

   ```
   Your HeyRanks weekly report for {{1}} is ready. Website score: {{2}}. Fix first: {{3}}. Then: {{4}}. Full report: {{5}} To stop these messages, remove your number in HeyRanks account settings.
   ```

   Sample values: `sunrisedental.in`, `72/100 (up 6)`, `Add opening hours to your Google profile`, `Add a FAQ page`, `https://www.heyranks.com/report?site=sample`. Submit for WhatsApp approval.
3. Set `TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID` to the template's HX… SID, plus `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_WHATSAPP_FROM` (`whatsapp:+…`).
4. Check it: `node --env-file=.env.local scripts/whatsapp-test.mjs +919876543210`.
