# HeyRanks audit report

Date: 12 December 2026. Branch: `claude/project-thread-tvxpmy` (from `main` at 54fc483).

Scope: the whole repository (static pages, `lib/*` API, scanner, audit job, AI layer, payments,
auth, deployment config) plus the live-site findings from the conversion audit of the same day.
Severity: **P0** critical security / payment / data, **P1** conversion-blocking, **P2** product
quality, **P3** enhancement.

## Summary

HeyRanks is not a prototype. It already has a 40-check free scan, a resumable 50-page full-site
audit with evidence per finding, PageSpeed, DNS/email/TLS/RDAP checks, an SSRF-safe fetcher,
Claude analysts with schema-validated JSON and cost budgets, Cashfree checkout with server-side
verification, weekly → yearly reports, an admin dashboard with visitor analytics and API costs,
and 259 passing tests. The main problems are commercial, not technical:

1. The free AI check, which the homepage sells, failed on the live site (P1-01).
2. The paid guarantee measured something the product's fixes can't change (P1-02).
3. Almost no traffic reaches the site (27 scans in total), which no code change fixes alone.

Several items in the brief (monthly subscriptions, agency multi-tenancy, new price points) are new
products rather than fixes. They are planned in `IMPLEMENTATION_PLAN.md` and need the owner's
decisions on pricing and payment flows before they go live.

## Issues

| ID | Sev | File | Issue | Business impact | Technical impact | Fix | Status |
|---|---|---|---|---|---|---|---|
| P1-01 | P1 | `lib/ai.js`, `lib/api.js` | Free AI check returns 503 in ~0.5 s with "The AI service didn't respond". The fast failure means Anthropic answered with a non-retryable 4xx: invalid key, no credit, or a request the key can't make (most likely a `FREE_AI_MODEL` / `HEYRANKS_CLAUDE_MODEL` value the key can't use, or the refusal-fallback beta). The reason was only in server logs. | The homepage's main hook shows an error to every visitor. | Silent production failure; no alert. | Helper now retries once without the fallback beta if it is rejected, and once with the default model if a model override 404s. Anthropic's error text is stored and shown as a red banner in Admin → Overview. **Owner still needs to read that banner (or Vercel logs) and fix the key/credit if that is the cause.** | Fixed in code; root cause to confirm in production |
| P1-02 | P1 | `index.html`, `refund.html`, `terms.html`, pricing/checkout/signup/vertical pages, `assets/support.js`, `lib/core.js`, `llms.txt` | "Full refund if AI still doesn't name you at day 180". The check asks Claude without web search, so the answer comes from training data the weekly fixes can't change within 180 days. Most buyers would qualify for a refund; careful buyers spot that the promise is hollow. | Trust and refund liability. | Guarantee untestable against the product's own actions. | Replaced by a 14-day money-back guarantee across every page, email and the chat guide. Passes bought before 12 Dec 2026 keep the old guarantee (refund policy and terms say so). | Fixed (owner to approve wording before deploy) |
| P1-03 | P1 | `index.html` | Objection survey floated in 20 s into every visit and could open over the URL field, swallowing typing. | Lost first scans. | — | Shows once, 45 s after a free check, and waits while any field has focus. | Fixed |
| P1-04 | P1 | `index.html` | Live counter showed "27 websites checked". | Signals nobody uses the product. | — | Strip appears only at 500+ websites. | Fixed |
| P1-05 | P1 | — | No distribution: 27 scans ever, no blog, brand search returns nothing. | No customers regardless of product quality. | — | Not a code fix. See plan: local outreach, agency partners, a small number of distinct landing pages. | Pending (owner) |
| P0-01 | P0 | `lib/http.js` | `clientIp()` trusted `cf-connecting-ip` first, but production is served directly by Vercel, so any client could send that header and choose its own rate-limit bucket (unlimited free scans / AI checks / login attempts per IP). | API cost abuse (AI checks cost money). | Rate limits bypassable. | Trust `cf-connecting-ip` only when `request.cf` exists (Cloudflare); on Vercel use `x-vercel-forwarded-for` / `x-real-ip` / `x-forwarded-for`, which Vercel overwrites. Test added. | Fixed |
| P2-01 | P2 | `lib/api.js` | Admin coupon routes called `requireAdmin(db, request)` without `env`; for admins defined by `ADMIN_EMAILS` this threw (500). Fails closed, so not a hole. | Admins can't manage coupons. | 500 errors. | Pass `env`. | Fixed |
| P2-02 | P2 | `lib/http.js` | `assertSameOrigin` threw a 500 on `Origin: null`. | — | Noise in logs. | Returns 403. Test added. | Fixed |
| P2-03 | P2 | `lib/catalog.js` | "No analytics detected" was wrong on heyranks.com, whose GA loads from a script. The check can only see the HTML the server sends. | A wrong finding on our own site hurts trust in the rest. | — | Renamed "No analytics found in the page HTML" and explains script-injected/server-side analytics aren't visible. | Fixed |
| P2-04 | P2 | `lib/net.js` | DNS is checked before each hop, then `fetch` resolves again; a rebinding domain with a 0 TTL could in theory switch to a private IP between the two. Every hop (including redirects) is re-validated, which already blocks the common attacks. | Low. | Residual SSRF window. | Pin the connection to the checked IP (undici `Agent` with a custom `lookup`) once `undici` is acceptable as a dependency. | Pending |
| P2-05 | P2 | `index.html`, hero | The page names ChatGPT, Gemini, Claude and Perplexity but the free check asks Claude (plus any of OpenAI/Gemini/Perplexity whose keys are set). | Result feels irrelevant to users of other assistants. | — | Set `PERPLEXITY_API_KEY` (live web search) and `OPENAI_API_KEY` in Vercel; the per-assistant display already exists. | Pending (owner: API keys) |
| P3-01 | P3 | `lib/api.js` (`cashfreeWebhook`) | Webhook timestamp age isn't checked. Harmless today because settlement always re-reads the order from Cashfree and is idempotent. | — | Replay of an old signed event is a no-op. | Optionally reject timestamps older than 1 hour. | Pending |
| P3-02 | P3 | `lib/api.js` (`manualDaily`) | `x-admin-secret` compared with `!==`, not constant-time. | — | Theoretical timing leak. | Use `safeEqual`. | Pending |

## Verified as working (no change needed)

- **Payments (Cashfree):** order created server-side with the price from `lib/plans.js`; the plan is
  granted only after `GET /orders/{id}` from Cashfree says PAID with the matching amount and
  currency, via an atomic `pending → paid` update (duplicate webhooks and return-page reloads can't
  grant twice). Webhook HMAC verified with constant-time compare. Full refunds revoke the plan.
  Daily job settles orders whose webhook never arrived. No card data is stored.
- **Legacy webhooks (Stripe/Razorpay/LemonSqueezy):** signature required; unsigned events rejected;
  amount checked against plan price; idempotent on provider reference.
- **SSRF:** every hop of every outbound fetch is checked: scheme, IPv4 private/CGNAT/link-local/
  metadata, IPv6 loopback/ULA/link-local and IPv4-mapped/NAT64 forms, DNS answers (all of them),
  max 5 redirects, 600 KB body cap (2.5 MB for web pages), text only.
- **Auth:** PBKDF2-SHA256 (100k), constant-time verification with a dummy hash for unknown users,
  HttpOnly SameSite=Lax session cookie, only token hashes stored, login rate limits.
- **AI layer:** no API key in frontend code; website content wrapped as untrusted data; analysts have
  no tools; JSON schema validated; per-check and per-audit USD budgets; usage events recorded with
  cost; 7-day reuse of free AI results per hostname; per-IP and global daily caps.
- **Database:** append-only, idempotent migrations in `lib/schema.js`, covered by `test/migration.test.js`.
- **Honesty rules:** public counters are real DB numbers; demo data is tagged and excluded.
