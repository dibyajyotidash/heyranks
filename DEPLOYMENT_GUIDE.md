# Deployment guide

Production: **https://www.heyranks.com** on Vercel, database on Turso (libSQL). Merging into `main`
deploys to production. The full environment-variable list is in `README.md` → "Environment variables".

## Deploying this branch

1. Review the diff: `git diff origin/main...claude/project-thread-tvxpmy`. Check the guarantee wording on
   `/refund`, `/terms` and the homepage.
2. Open a pull request into `main`, check the Vercel preview, then merge.
3. No database migration is needed. The AI health status uses the existing `meta` table.
4. After the deploy:
   - Run a free check on the homepage.
   - Open **Admin → Overview**. If a red "free AI check is failing" banner shows:
     - `authentication_error` → replace `ANTHROPIC_API_KEY` in Vercel → Settings → Environment Variables.
     - `credit balance is too low` → add credit in the Anthropic Console (Billing).
     - a model error → remove or correct `FREE_AI_MODEL` / `HEYRANKS_CLAUDE_MODEL`.
     Then redeploy (environment variable changes apply to new deployments only).
   - Run `node scripts/indexnow.mjs` because public pages changed.

## Environment variables touched by this work

| Variable | Needed | Note |
|---|---|---|
| `ANTHROPIC_API_KEY` | Yes, for the free AI check | Server only, never sent to the browser |
| `FREE_AI_MODEL` | Optional | If it names a model the key can't use, the check now falls back to `claude-opus-5-5` |
| `HEYRANKS_CLAUDE_MODEL` | Optional | Same fallback |
| `FREE_AI_CHECKS_PER_DAY` | Optional, default 150 | Global daily cap on free AI checks |
| `FREE_AI_CHECK_COST_CAP_USD` | Optional, default 0.1 | Per-check spend cap |
| `PERPLEXITY_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` | Recommended | Adds per-assistant results; Perplexity searches the live web |

## Rollback

Revert the merge commit on `main` (or promote the previous deployment in Vercel). No data changes
need undoing.

## Estimated running costs

| Item | Cost |
|---|---|
| Vercel (Hobby/Pro) and Turso (free tier) | Unchanged |
| Free AI check | Capped at `FREE_AI_CHECK_COST_CAP_USD` (US$0.10) per new hostname, reused for 7 days, at most 150 a day by default: worst case about US$15/day |
| Full audit AI analysts | Per-audit budget; see README → "Cost model" |
| PageSpeed Insights | Free with `PSI_KEY` |
