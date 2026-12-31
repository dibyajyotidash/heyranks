// Positions and targets (lib/rankings.js): only measured positions, honest targets, and the sample report's graphs.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { rankings, nextTarget, placeOnScale } from "../lib/rankings.js";

const gsc = queries => ({ google_searches: { status: "ok", fetched_at: "2026-12-31T00:00:00Z", data: { start: "2026-12-02", end: "2026-12-29", queries } } });
const q = (key, position, impressions = 10) => ({ key, position, impressions, clicks: 0, ctr: 0 });

test("the next target is one step up, and the top 3 is kept", () => {
  assert.deepEqual([1, 3, 3.4, 10, 10.2, 20, 21, 88].map(nextTarget), [1, 3, 3, 3, 10, 10, 20, 20]);
});

test("a better position is always further right, and each one is inside its own zone", () => {
  const at = Array.from({ length: 100 }, (_, i) => placeOnScale(i + 1));
  for (let i = 1; i < at.length; i++) assert.ok(at[i] < at[i - 1], `position ${i + 1}`);
  assert.ok(placeOnScale(3) > 75 && placeOnScale(4) < 75 && placeOnScale(10) > 50 && placeOnScale(11) < 50 && placeOnScale(20) > 25 && placeOnScale(21) < 25);
  assert.ok(placeOnScale(250) > 0);
});

test("Search Console comes first, the owner's keywords lead, and page 1 is counted from the rows shown", () => {
  const m = { ...gsc([q("a", 12, 900), q("My Shop", 6.5, 5), q("b", 40, 100), q("c", 2, 50)]), keywords: { status: "ok", source: "DataForSEO", data: { ranked: [{ keyword: "x", position: 1, volume: 9 }] } } };
  const g = rankings(m, [" my  shop "]).google;
  assert.equal(g.source, "Google Search Console");
  assert.deepEqual(g.rows.map(r => r.query), ["My Shop", "a", "b", "c"]);
  assert.deepEqual(g.page_one, { now: 2, target: 3, of: 4 });
  assert.equal(g.rows[3].keep, true);
});

test("without Search Console the provider's positions are used, and with neither there is no graph", () => {
  const kw = { keywords: { status: "ok", source: "DataForSEO Labs", fetched_at: "2026-12-31T00:00:00Z", data: { ranked: [{ keyword: "x", position: 14, volume: 90 }] } } };
  assert.equal(rankings(kw, []).google.average, false);
  assert.deepEqual(rankings({ google_searches: { status: "unavailable", data: null }, keywords: { status: "unavailable", data: null } }, []), { google: null, ai: null });
  assert.deepEqual(rankings(null, null), { google: null, ai: null });
  assert.equal(rankings(gsc([]), []).google, null);
});

test("AI answers: the question that names the business isn't counted, and a full score is kept", () => {
  const vis = { ai_visibility: { status: "partial", data: { competitors: [{ domain: "r" }],
    questions: [{ question: "best?", answered: 2, mentions: 2 }, { question: "open?", answered: 2, mentions: 0 }, { question: "failed?", answered: 0, mentions: 0 }, { question: "know us?", brand_question: true, answered: 2, mentions: 2 }],
    results: [{ question: "best?", brand_mentioned: true, brand_position: 3 }, { question: "best?", brand_mentioned: true, brand_position: 2 }] } } };
  const { ai } = rankings(vis, []);
  assert.deepEqual(ai.rows.map(r => [r.question, r.now, r.target, r.of, r.place]), [["best?", 2, 2, 2, 2], ["open?", 0, 1, 2, null]]);
  assert.deepEqual(ai.total, { now: 2, target: 3, of: 4 });
});

test("the sample shows the graphs, says its positions are made up, and never promises a position", () => {
  const R = JSON.parse(readFileSync("assets/sample-report.json", "utf8")), html = readFileSync("report.html", "utf8");
  assert.ok(R.rankings.google.rows.length >= 5 && R.rankings.ai.rows.length >= 2);
  assert.match(html, /made up for this sample/);
  assert.match(html, /Nobody can guarantee a position on Google/);
});
