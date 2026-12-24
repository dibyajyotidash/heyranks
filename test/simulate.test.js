// The Rank Simulator: places are measured on real rankings, a rewrite can't invent facts, and a result that isn't
// better is reported as it is. Claude, DNS and every website are mocked; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import dns from "node:dns";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { simulateRank, unsupportedClaims, testOrder, SIM_TESTS } from "../lib/simulate.js";
import { Budget } from "../lib/ai.js";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-simulate-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "sim.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const DB = d1(process.env), env = { ...process.env, DB, ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "", GEMINI_API_KEY: "", PERPLEXITY_API_KEY: "" };
async function post(body, { ip = "9.9.9.1", e = env } = {}) {
  const r = await handleApi(new Request("https://heyranks.test/api/scan/simulate", { method: "POST", headers: { host: "heyranks.test", "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body) }), e, { waitUntil: p => p.catch(() => {}) }, "scan/simulate");
  // A new run is one JSON object per line; a saved result or a refusal is plain JSON.
  const lines = (await r.text()).trim().split("\n").map(l => JSON.parse(l)), end = lines.at(-1);
  return { status: r.status, data: end.result || end, steps: lines.map(l => l.step).filter(Boolean) };
}
const TEXT = "Sunrise Dental is a family dental clinic in Bhubaneswar, open since 2009. We treat children and adults and offer cleaning, braces and implants.";
const GOOD = { fits: true, keywords: ["dentist in Bhubaneswar"], title: "Family dental clinic in Bhubaneswar", description: "Cleaning, braces and implants.", opening: "NEWTEXT Sunrise Dental treats children and adults in Bhubaneswar.", missing: ["Opening hours"] };
const page = (host, text = `${host} is a dental clinic that treats patients and has appointments on most days of the week.`) => ({ host, title: host, description: "", text });
const PAGES = [page("sunrise.example", TEXT), page("a.example"), page("b.example"), page("c.example")];

/** Claude mock. rank(ids by host, changed) gives the order of hosts; write(n) gives the nth rewrite. */
async function mocked({ rank, write = () => GOOD }, fn) {
  const real = globalThis.fetch, lookup = dns.promises.lookup, calls = { rank: [], write: 0, sites: [] };
  dns.promises.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).includes("api.anthropic.com")) {
      const host = new URL(url).hostname; calls.sites.push(host);
      return host.startsWith("closed") ? new Response("no", { status: 403 }) : new Response(`<html><head><title>${host}</title></head><body><h1>${host}</h1><p>${page(host).text}</p></body></html>`, { headers: { "content-type": "text/html" } });
    }
    const prompt = JSON.parse(init.body).messages[0].content;
    let out;
    if (/Rank every page/.test(prompt)) {
      const ids = Object.fromEntries([...prompt.matchAll(/\[([A-Z])\] (\S+)/g)].map(m => [m[2], m[1]]));
      calls.rank.push(prompt); out = { ranking: rank(Object.keys(ids), prompt.includes("NEWTEXT")).map(h => ids[h]) };
    } else out = write(++calls.write);
    return new Response(JSON.stringify({ model: "claude-test", stop_reason: typeof out === "symbol" ? "max_tokens" : "end_turn", usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: "text", text: JSON.stringify(out) || "{" }] }), { headers: { "content-type": "application/json" } });
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; dns.promises.lookup = lookup; }
}
const last = hosts => [...hosts.filter(h => h !== "sunrise.example"), "sunrise.example"], first = hosts => last(hosts).reverse();
const K = { ANTHROPIC_API_KEY: "k" };

test("before and after are the average places AI gave, with the pages in the same orders both times", async () => {
  await mocked({ rank: (h, changed) => (changed ? first(h) : last(h)) }, async calls => {
    const r = await simulateRank(K, { question: "Best dentist in Bhubaneswar?", pages: PAGES });
    assert.deepEqual([r.status, r.before, r.after, r.of, r.tests], ["ok", 4, 1, 4, SIM_TESTS]);
    assert.equal(r.title, GOOD.title);
    const orders = set => set.map(p => [...p.matchAll(/\] (\S+)/g)].map(m => m[1]).join()).sort();
    const isNew = p => p.includes("NEWTEXT");
    assert.deepEqual(orders(calls.rank.filter(isNew)), orders(calls.rank.filter(p => !isNew(p))));
    assert.equal(new Set(orders(calls.rank.filter(isNew))).size, SIM_TESTS, "every test reads the pages in a different order");
    for (const p of calls.rank) assert.doesNotMatch(p, /customer|yours|rewritten|changed|after/i, "the ranking isn't told whose page it is");
  });
  for (let i = 0; i < SIM_TESTS; i++) assert.deepEqual([...testOrder(6, i)].sort(), [0, 1, 2, 3, 4, 5]);
});

test("a keyword for something the business doesn't offer isn't tested, and fitting ones are suggested", async () => {
  const write = () => ({ ...GOOD, fits: false, keywords: ["family dentist", "<b>braces</b> clinic", "family dentist", ""] });
  await mocked({ rank: last, write }, async calls => {
    const r = await simulateRank(K, { question: "Best trading app?", pages: PAGES });
    assert.deepEqual([r.status, r.fits, r.before, r.after, r.title], ["ok", false, 4, undefined, undefined]);
    assert.equal(r.keywords.length, 2); assert.doesNotMatch(r.keywords.join(), /[<>]/);
    assert.equal(calls.rank.length, SIM_TESTS, "no second round is paid for");
  });
});

test("no improvement is reported as none, never dressed up", async () => {
  await mocked({ rank: last }, async () => { const r = await simulateRank(K, { question: "Q?", pages: PAGES }); assert.deepEqual([r.before, r.after], [4, 4]); });
  await mocked({ rank: (h, changed) => (changed ? last(h) : first(h)) }, async () => { const r = await simulateRank(K, { question: "Q?", pages: PAGES }); assert.deepEqual([r.before, r.after], [1, 4]); });
});

test("incomplete rankings and invented facts give no result", async () => {
  await mocked({ rank: h => h.filter(x => x !== "sunrise.example") }, async () => assert.equal((await simulateRank(K, { question: "Q?", pages: PAGES })).status, "error"));
  await mocked({ rank: (h, changed) => (changed ? first(h) : first(h).slice(0, 3)) }, async () => { const r = await simulateRank(K, { question: "Q?", pages: PAGES }); assert.deepEqual([r.before, r.after], [1, 1], "a weak page AI leaves out counts as last"); });
  assert.deepEqual(unsupportedClaims("Open since 2009, 500 happy patients, the best clinic", TEXT), ["500", "best"]);
  assert.deepEqual(unsupportedClaims("Dental clinic open since 2009", TEXT), []);
  const lie = { ...GOOD, opening: "NEWTEXT 25 years of trusted care." };
  await mocked({ rank: last, write: () => lie }, async calls => {
    assert.equal((await simulateRank(K, { question: "Q?", pages: PAGES })).status, "error");
    assert.equal(calls.write, 3, "asked twice more, then given up");
  });
  await mocked({ rank: last, write: n => (n === 1 ? lie : GOOD) }, async () => assert.equal((await simulateRank(K, { question: "Q?", pages: PAGES })).opening, GOOD.opening));
  await mocked({ rank: last }, async calls => {
    assert.equal((await simulateRank(K, { question: "Q?", pages: PAGES }, new Budget(0))).status, "error");
    assert.equal(calls.rank.length + calls.write, 0, "nothing is spent without a budget");
  });
});

test("the endpoint tests only competitors AI named, saves the result and limits visitors", async () => {
  assert.equal((await post({ scan_id: "nope" })).status, 404);
  const rec = (...h) => h.map(x => ({ name: x, website: x, is_you: x === "sunrise.example" }));
  const add = (id, ai, context = { title: "Sunrise", text: TEXT }) => DB.prepare("INSERT INTO free_scans (id, hostname, ai, context, created_at) VALUES (?, ?, ?, ?, ?)")
    .bind(id, "sunrise.example", ai && JSON.stringify(ai), JSON.stringify(context), new Date().toISOString()).run();
  const ai = { question: "Best dentist?", recommendations: rec("sunrise.example", "closed.example", "a.example", "b.example", "localhost") };
  await add("s-noai", null); await add("s-ok", ai); await add("s-empty", ai, {}); await add("s-few", { ...ai, recommendations: rec("a.example") });
  await mocked({ rank: (h, changed) => (changed ? first(h) : last(h)) }, async calls => {
    assert.equal((await post({ scan_id: "s-noai" })).status, 404);
    assert.equal((await post({ scan_id: "s-empty" })).status, 422);
    assert.equal((await post({ scan_id: "s-few" }, { ip: "9.9.9.2" })).status, 422);
    const r = await post({ scan_id: "s-ok", url: "evil.example" });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.deepEqual([r.data.before, r.data.after, r.data.of], [3, 1, 3]);
    assert.deepEqual([r.steps[0], r.steps.slice(1, 5).sort(), r.steps.slice(5)], ["read", ["before", "before", "before", "write"], ["after", "after", "after"]], "each step is reported once it's done");
    assert.ok(!calls.sites.includes("evil.example") && !calls.sites.includes("localhost"));
    const n = calls.rank.length;
    assert.equal((await post({ scan_id: "s-ok" })).data.after, 1);
    assert.equal(calls.rank.length, n, "the saved result is reused");
    const saved = JSON.parse((await DB.prepare("SELECT ai FROM free_scans WHERE id = 's-ok'").bind().first()).ai);
    assert.equal(saved.question, ai.question, "the AI answer is kept");
    for (const i of [1, 2, 3, 4]) { await add(`s-l${i}`, ai); const s = (await post({ scan_id: `s-l${i}` }, { ip: "9.9.9.3" })).status; assert.equal(s, i < 4 ? 200 : 429); }
  });
});

test("an answer cut off for length is tried again, and a failed run says why", async () => {
  const cut = Symbol("cut");
  await mocked({ rank: (h, changed) => (changed ? first(h) : last(h)), write: n => (n === 1 ? cut : GOOD) }, async calls => {
    assert.equal((await simulateRank(K, { question: "Q?", pages: PAGES })).after, 1);
    assert.equal(calls.write, 2);
  });
  await DB.prepare("INSERT INTO free_scans (id, hostname, ai, context, created_at) VALUES ('s-cut', 'sunrise.example', ?, ?, ?)")
    .bind(JSON.stringify({ question: "Q?", recommendations: [{ name: "A", website: "a.example" }, { name: "B", website: "b.example" }] }), JSON.stringify({ text: TEXT }), new Date().toISOString()).run();
  await mocked({ rank: last, write: () => cut }, async () => {
    const r = await post({ scan_id: "s-cut" }, { ip: "9.9.9.4" });
    assert.equal(r.data.code, "truncated"); assert.match(r.data.error, /didn't finish/);
    assert.match((await DB.prepare("SELECT value FROM meta WHERE key = 'ai_simulator_last_error'").bind().first()).value, /token limit/);
  });
});

test("the page has a real progress bar, two Back buttons and says a simulation is not a promise", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /role="progressbar"/);
  assert.equal(html.match(/<button type="button" class="again">/g).length, 2);
  assert.match(html, /A simulation, not a promise/);
});

test("pages ask for the exact version of each style and script they were built with", () => {
  const build = readFileSync("scripts/build-static.mjs", "utf8"), re = build.match(/text\.replace\((\/.*\/g), \(m, q, p\)/)[1];
  const swap = new Function("s", `return s.replace(${re}, (m, q, p) => q + p + "?v=1" + q)`);
  assert.equal(swap(`<link href="/assets/theme.css"><script>s.src='/assets/support.js'</script><img src="/assets/logo-mark.svg">`),
    `<link href="/assets/theme.css?v=1"><script>s.src='/assets/support.js?v=1'</script><img src="/assets/logo-mark.svg">`);
  assert.ok(build.indexOf("versionOf(p)") < build.indexOf('copyFileSync("public/report.html"'), "the sample report is a copy of the finished page");
});
