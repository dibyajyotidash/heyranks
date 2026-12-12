# Test report

Date: 12 December 2026 · Branch `claude/project-thread-tvxpmy` · Node 25.7 on Windows 11.

## Automated tests (`npm test`)

| Run | Tests | Passed | Failed |
|---|---|---|---|
| `main` before changes (54fc483) | 259 | 259 | 0 |
| This branch | 265 | 265 | 0 |

New tests in `test/ai-resilience.test.js`:

| Test | What it proves |
|---|---|
| Rejected fallbacks beta is retried as a plain request | A 400 about the beta no longer kills every AI call; the retry sends no beta header |
| Unusable model override falls back to the default model | A wrong `FREE_AI_MODEL` value no longer fails every check in 0.5 s |
| Billing and auth errors fail at once, reason kept | No pointless retries; Anthropic's text reaches the admin page, customers see a neutral message |
| No key means unavailable, without calling the API | No outbound call without a key |
| `clientIp` ignores `cf-connecting-ip` off Cloudflare | A visitor can't pick their own rate-limit bucket on Vercel |
| `assertSameOrigin` blocks `Origin: null` with 403 | Cross-site and opaque origins are rejected cleanly |

The existing suite already covers: signup/login/password reset, Google sign-in, scans and scoring,
SSRF blocking (private IPv4/IPv6, mapped forms, redirect hops), crawler/robots/sitemaps, domain and
email checks, audit job resume, AI schema validation and budgets, Cashfree signature verification,
order settlement idempotency, amount mismatch, refunds and plan revocation, migrations, static pages
(no "today only" claims), PWA files, analytics, WhatsApp.

## Production build (`npm run build`)

Passed: 34 files and `assets/` copied to `public/`, sitemap regenerated.

## Browser check (local dev server, in-app browser)

Homepage at phone and desktop width: no horizontal overflow; guarantee section reads "Useful, or you
get your money back"; FAQ answers updated; survey and live counters hidden on load. One console error
comes from the service-worker registration in the preview browser (caught by the page, pre-existing).

## Not tested

- The live Anthropic API (no key on this machine). The fix is verified against simulated API
  responses; the real cause must be read from Admin → Overview after deploying.
- Cashfree sandbox checkout end to end (no sandbox keys locally); covered by unit tests only.
- Agency isolation and subscriptions: not built yet (see `IMPLEMENTATION_PLAN.md`).
