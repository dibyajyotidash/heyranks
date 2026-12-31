/**
 * Where the business stands in each search now, and the next target, for the graphs in the report and its PDF.
 * Rules for this file:
 *  - Positions are only ever measured ones: the owner's Google Search Console, else the keyword data provider. None is estimated.
 *  - A target is the next realistic step (the next page of results up), not a forecast. Texts must never promise it.
 */

/** Google's results as people see them, worst first. `from` and `to` are the positions in each. */
export const ZONES = [
  { id: "far", label: "Page 3 and lower", from: 21, to: 100 },
  { id: "two", label: "Page 2", from: 11, to: 20 },
  { id: "one", label: "Page 1", from: 4, to: 10 },
  { id: "top", label: "Top 3", from: 1, to: 3 },
];
const WIDTH = 100 / ZONES.length;

/** The next step up for a position: page 2, then page 1, then the top 3. In the top 3 already: keep it. */
export const nextTarget = p => (p <= 3 ? p : p <= 10 ? 3 : p <= 20 ? 10 : 20);

/** Where a position sits on the graph, in percent from the left. The zones are equally wide, so the axis isn't linear. */
export function placeOnScale(p) {
  const i = p <= 3 ? 3 : p <= 10 ? 2 : p <= 20 ? 1 : 0, z = ZONES[i];
  // Room on both sides of each zone, so the last place on a page and the first on the next don't sit on top of each other.
  const inside = 0.2 + 0.6 * Math.min(1, Math.max(0, (z.to - p) / (z.to - z.from)));
  return Math.round((i + inside) * WIDTH * 10) / 10;
}

const ROWS = 10;
const words = s => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

function google(modules, keywords) {
  const g = modules.google_searches, k = modules.keywords;
  const from = g?.status === "ok" && g.data.queries?.length ? {
    source: "Google Search Console", average: true, start: g.data.start, end: g.data.end, at: g.fetched_at,
    rows: g.data.queries.map(q => ({ query: q.key, now: q.position, size: q.impressions })),
  } : k?.status === "ok" && k.data.ranked?.length ? {
    source: k.source, average: false, start: null, end: null, at: k.fetched_at,
    rows: k.data.ranked.map(r => ({ query: r.keyword, now: r.position, size: r.volume })),
  } : null;
  if (!from) return null;
  const main = new Set((keywords || []).map(words));
  const rows = from.rows.filter(r => r.query && Number.isFinite(r.now) && r.now >= 1)
    .map(r => ({ ...r, main: main.has(words(r.query)), target: nextTarget(r.now) }))
    // The owner's own keywords first, then the searches that show the site most often.
    .sort((a, b) => b.main - a.main || (b.size || 0) - (a.size || 0)).slice(0, ROWS)
    .map(r => ({ ...r, now_at: placeOnScale(r.now), target_at: placeOnScale(r.target), keep: r.target === r.now }));
  if (!rows.length) return null;
  const pageOne = key => rows.filter(r => r[key] <= 10).length;
  return { ...from, zones: ZONES.map(z => z.label), rows, page_one: { now: pageOne("now"), target: pageOne("target"), of: rows.length } };
}

function assistants(modules) {
  const m = modules.ai_visibility;
  if (!["ok", "partial"].includes(m?.status)) return null;
  const rows = (m.data.questions || []).filter(q => !q.brand_question && q.answered).map(q => {
    const places = (m.data.results || []).filter(r => r.question === q.question && !r.error && r.brand_mentioned && Number.isFinite(r.brand_position)).map(r => r.brand_position);
    return { question: q.question, now: q.mentions, of: q.answered, target: Math.min(q.answered, q.mentions + 1), place: m.data.competitors?.length && places.length ? Math.min(...places) : null };
  });
  if (!rows.length) return null;
  const sum = key => rows.reduce((n, r) => n + r[key], 0);
  return { rows, at: m.fetched_at, total: { now: sum("now"), target: sum("target"), of: sum("of") } };
}

/** { google, ai }, each null when it wasn't measured in this audit. `modules` is the audit's, `keywords` the owner's own list. */
export const rankings = (modules, keywords) => ({ google: google(modules || {}, keywords), ai: assistants(modules || {}) });
