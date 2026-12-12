# HeyRanks implementation plan

Last updated: 12 December 2026. Branch: `claude/project-thread-tvxpmy`.

This plan maps the "complete SaaS transformation" brief onto what already exists. Much of the brief
is already built (see `AUDIT_REPORT.md` → "Verified as working"). The rest is ordered by what gets a
paying customer soonest. Anything that changes prices, payment flows or production data waits for
the owner's go-ahead.

## Done on this branch

- [x] Phase 1 audit → `AUDIT_REPORT.md`
- [x] Free AI check: self-healing for rejected beta / unusable model override; failure reason shown in Admin
- [x] Results guarantee replaced by a 14-day money-back guarantee (old buyers keep theirs)
- [x] Survey no longer interrupts visitors who haven't run a check; never while typing
- [x] Live counters hidden until 500+ websites checked
- [x] Analytics finding worded honestly (HTML-only detection)
- [x] Rate-limit IP no longer spoofable on Vercel
- [x] Admin coupon routes fixed; CSRF `Origin: null` returns 403
- [x] Tests for all of the above (`test/ai-resilience.test.js`)

## Owner actions (no code)

1. **Deploy and read Admin → Overview.** If the red "free AI check is failing" banner shows a
   billing or auth error, top up / replace the Anthropic key in Vercel. If it shows a model error,
   remove or fix `FREE_AI_MODEL` / `HEYRANKS_CLAUDE_MODEL`.
2. Approve the 14-day money-back wording (refund page, terms, homepage) before merging.
3. Add `PERPLEXITY_API_KEY` (live web search) and optionally `OPENAI_API_KEY` so the free check
   answers per assistant, including one that searches the web.
4. Distribution: 5–10 local businesses free in exchange for publishable before/after results; pitch
   the white-label plan to local agencies.

## Already implemented before this work (brief phase → where)

| Brief item | Status | Where |
|---|---|---|
| Technical SEO checks (status, HTTPS, canonical, robots, sitemap, title/description, headings, alt, broken links, redirects, duplicates, indexability, schema, internal links) | Built | `lib/scan.js`, `lib/audit.js`, `lib/analysis.js`, `lib/catalog.js`, `lib/crawler.js` |
| PageSpeed / Core Web Vitals (LCP, INP field data, CLS, FCP, TBT, mobile/desktop) | Built (`PSI_KEY` recommended) | `lib/providers.js` |
| Security headers, TLS, mixed content, SPF/DMARC/DKIM/MX, DNSSEC, RDAP expiry, nameservers | Built | `lib/domain.js`, `lib/scan.js` |
| Status / severity / evidence / URL / fix per check; "not measured" distinct from "failed" | Built | `lib/analysis.js` (`na()`), `lib/catalog.js` |
| Premium report: executive summary, categories, page-by-page, competitors, keywords/backlinks (DataForSEO), AI visibility, roadmap | Built | `report.html`, `lib/audit.js` |
| AI layer: structured output, validation, budgets, retries, cost tracking, caching | Built | `lib/ai.js` |
| Cashfree checkout + verified webhook + idempotency + refunds | Built | `lib/cashfree.js`, `lib/api.js` |
| Pricing config in one place, coupons, public offer | Built | `lib/plans.js` |
| Admin: revenue, users, plan mix, visitors, API cost | Built | `admin.html`, `lib/analytics.js` |
| Funnel events (scan_completed, ai_check, begin_checkout, generate_lead…) | Built (GA4) | `index.html`, `assets/track.js` |
| White-label / agency enquiry flow | Built (enquiry, not self-serve) | `white-label.html`, `business.html` |
| SSRF protection with per-hop revalidation | Built | `lib/net.js` |

## Pending, in priority order

### 1. Live-search AI check (P1, ~1 day, needs Perplexity key)
Make a web-searching assistant the headline result of the free check when configured, so the result
can actually change when the customer fixes things. Code path exists (`extraProviders`).

### 2. Pricing proposal (needs owner decision before any code ships)
The brief proposes Free / ₹799 single audit / ₹1,499 Pro monthly / ₹4,999 Agency / ₹9,999 Agency
Plus. Today one plan is sold (180-Day Pass, ₹849, LAUNCH70 coupon). `lib/plans.js` already holds
`pro` and `agency` definitions with 30-day terms. Steps once approved:
- Add `single_audit` (one-time, no weekly) and `agency_plus` to `PLANS`; move display prices to
  `/api/config` so pages render them instead of hard-coding ₹849 (currently repeated in ~15 places).
- Sell 30-day passes first (one-time Cashfree orders, same verified flow). True auto-renewing
  subscriptions need Cashfree Subscriptions (mandates, `SUBSCRIPTION_*` webhooks, failed-charge
  handling); that is a new payment integration and must be tested in sandbox end to end.
- Billing history page from the `payments` table; GST invoice PDF (needs GSTIN decision).

### 3. Agency workspace (P2, ~1–2 weeks)
Schema change (append-only migration): `workspaces` (id, owner_user_id, brand_name, logo_url,
brand_color), `workspace_members`, `sites.workspace_id`. Every site query scoped by
`workspace_id` from the session, never from the request body. Client dashboard list, per-client
history (already per site), white-label PDF (report.html print with workspace branding),
client-facing read-only report links (signed token, expiring), scheduled email to client address.
Tests: cross-tenant access returns 404 for every site/audit/report route.

### 4. Conversion dashboard (P2, ~2 days)
Server-side funnel counts (no personal data): visits → scans → signups → checkout started →
paid, by week; MRR (once monthly plans exist), churn, ARPU, plan mix. Data is already in
`page_views`, `free_scans`, `users`, `payments`; add `checkout_started` rows (payments with
status `pending` already record this).

### 5. Landing pages (P3, one per week, only with distinct content)
`/website-seo-audit`, `/technical-seo-audit`, `/seo-audit-for-agencies`, `/website-performance-checker`,
`/competitor-seo-analysis`, `/ai-visibility-checker`. Add each to `scripts/build-static.mjs` PAGES and
run `scripts/indexnow.mjs` after deploy. No templated bulk pages.

### 6. Hardening (P2/P3)
- Pin outbound connections to the validated IP (DNS-rebinding window, AUDIT P2-04).
- Webhook timestamp age check; constant-time `x-admin-secret` compare.
- Alert email to `ADMIN_EMAILS` when the AI check fails N times in an hour (meta row exists).
