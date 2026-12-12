# Changelog

## Unreleased (branch `claude/project-thread-tvxpmy`, 12 December 2026)

### Fixed
- **Free AI check failing with a 503.** The Claude helper now retries once without the refusal-fallback
  beta if the account rejects it, and once with the default model if `FREE_AI_MODEL` /
  `HEYRANKS_CLAUDE_MODEL` names a model the key can't use. Billing and auth errors still fail at once.
- **Admin → Overview** shows a red banner when the free AI check is failing or the key is missing,
  with Anthropic's own error text and the time of the last success.
- **Rate limits could be bypassed on Vercel** by sending a fake `cf-connecting-ip` header. That header
  is now trusted only on Cloudflare.
- Admin coupon routes returned 500 for admins defined by `ADMIN_EMAILS`.
- A request with `Origin: null` got a 500 instead of a 403.
- "No analytics detected" now reads "No analytics found in the page HTML" and says script-injected or
  server-side analytics can't be seen.

### Changed
- **Guarantee:** "Full refund if AI still doesn't name you at day 180" is replaced everywhere by a
  14-day money-back guarantee. Passes bought before 12 December 2026 keep the guarantee they were sold
  with (refund policy and terms). Homepage FAQ explains why no one can guarantee an AI mention.
- The "What's holding you back?" survey appears only 45 s after a free check, and never while a form
  field has focus.
- The live counters appear only once 500+ websites have been checked.

### Added
- `AUDIT_REPORT.md`, `IMPLEMENTATION_PLAN.md`, `TEST_REPORT.md`, `DEPLOYMENT_GUIDE.md`.
- `test/ai-resilience.test.js` (6 tests).
