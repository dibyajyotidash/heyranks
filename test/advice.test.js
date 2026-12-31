// What AI says about a business with web search on (lib/advice.js): nothing the model makes up may reach the report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkAdvice, sameNameSite, confirmNumbers, webAnswers, aiAdvice, FACT_PAGE, ADVICE_MODEL } from "../lib/advice.js";
import { monthTasks, mergeSpeed, adviceDone, diffFindings } from "../lib/analysis.js";
import { Budget } from "../lib/ai.js";
import { CHECKS } from "../lib/catalog.js";

const ctx = {
  domain: "example.com",
  sitePages: [{ ref: "P1", url: "https://example.com/pricing", text: "Example Tools. Pro costs ₹489 per month. Call 0674 123456." }],
  answers: [{ kind: "name", answer: "Example Tools starts at ₹333 a month." }, { kind: "customer", answer: "Try Multibagg or Rival Tools." }],
  sources: [{ ref: "S1", url: "https://www.multibagg.ai/best", title: "Best tools" }, { ref: "S2", url: "https://guide.example/tools", title: "Guide" }, { ref: "S3", url: "https://www.example.com/blog", title: "Own" }],
};
const long = "Hello, we make tools for small shops and would like to be on your list. Pro costs ₹489, or ₹99 for a week. [YOUR NAME]";
const raw = {
  wrong_facts: [
    { answer_ref: "A1", ai_said: "starts at ₹333 a month", page_ref: "P1", site_says: "Pro costs ₹489 per month", fix: "Show one price." },
    { answer_ref: "A1", ai_said: "it closed in 2020", page_ref: "P1", site_says: "Pro costs ₹489 per month", fix: "Not in the answer." },
    { answer_ref: "A1", ai_said: "starts at ₹333 a month", page_ref: "P1", site_says: "Pro costs ₹200", fix: "Not on the page." },
    { answer_ref: "A9", ai_said: "starts at ₹333 a month", page_ref: "P9", site_says: "Pro costs ₹489 per month", fix: "Unknown references." }],
  missing_facts: [{ fact: "Refund terms", why: "Buyers ask." }, { fact: "", why: "" }],
  facts_text: "Pro costs ₹489 per month. Founded in 1998 with 1,200 customers.",
  rivals: [{ name: "Multibagg", reason: "Named first.", source_refs: ["S1", "S9"] }, { name: "Invented Ltd", reason: "x", source_refs: [] }],
  outreach: [{ source_ref: "S1", why: "", subject: "Hi", message: long }, { source_ref: "S3", why: "", subject: "Hi", message: long }, { source_ref: "S2", why: "Lists tools.", subject: "Hi", message: long }, { source_ref: "S7", why: "", subject: "Hi", message: long }],
};

test("only facts quoted from both the answer and the website are called wrong", () => {
  const d = checkAdvice(raw, ctx);
  assert.deepEqual(d.wrong_facts.map(w => [w.ai_said, w.site_says, w.url]), [["starts at ₹333 a month", "Pro costs ₹489 per month", "https://example.com/pricing"]]);
  assert.deepEqual(d.missing_facts.map(m => m.fact), ["Refund terms"]);
});

test("rivals must be in an answer; messages never go to a rival, the owner's site or an unknown page", () => {
  const d = checkAdvice(raw, ctx);
  assert.deepEqual(d.rivals.map(r => [r.name, r.sources.map(s => s.host)]), [["Multibagg", ["multibagg.ai"]]]);
  assert.deepEqual(d.outreach.map(o => o.host), ["guide.example"]);
});

test("numbers the website doesn't show are left for the owner to confirm", () => {
  const d = checkAdvice(raw, ctx);
  assert.equal(d.facts_text, "Pro costs ₹489 per month. Founded in [CONFIRM] with [CONFIRM] customers.");
  assert.match(d.outreach[0].message, /₹489, or \[CONFIRM\] for a week/);
  assert.equal(confirmNumbers("From Rs. 1,000 to ₹2000.", "1000 and 2,000"), "From Rs. 1,000 to ₹2000.");
});

test("asking with web search: one search each, no schema, and one failed answer doesn't lose the other", async () => {
  const real = globalThis.fetch, bodies = [];
  globalThis.fetch = async (_u, init) => {
    const b = JSON.parse(init.body); bodies.push(b);
    if (/^Best/.test(b.messages[0].content)) return Response.json({ error: { type: "invalid_request_error", message: "no" } }, { status: 400 });
    return Response.json({ model: b.model, stop_reason: "end_turn", usage: { input_tokens: 9000, output_tokens: 300, server_tool_use: { web_search_requests: 1 } },
      content: [{ type: "web_search_tool_result", content: [{ url: "https://example.com/", title: "Example" }] }, { type: "text", text: "Example Tools sells tools." }] });
  };
  try {
    const budget = new Budget(1), m = await webAnswers({ ANTHROPIC_API_KEY: "k" }, { brand: "Example Tools", domain: "example.com", question: "Best tools?" }, budget);
    assert.equal(m.status, "partial");
    assert.deepEqual(m.data.answers[0].sources.map(s => s.url), ["https://example.com/"]);
    assert.ok(bodies.every(b => b.model === ADVICE_MODEL && b.tools[0].max_uses === 1 && !b.output_config.format));
    assert.ok(budget.spent > 0.01 && budget.spent < 0.05, String(budget.spent));
    assert.equal((await aiAdvice({ ANTHROPIC_API_KEY: "k" }, { domain: "example.com", pages: [], web: m.data })).status, "unavailable");
  } finally { globalThis.fetch = real; }
});

test("this month's tasks: one website fix, the facts text and one message", () => {
  const t = id => ({ check_id: id });
  assert.deepEqual(monthTasks([t("https"), t("dmarc"), t("title"), t("ai_outreach"), t("ai_outreach"), t("ai_facts")]).map(x => x.check_id), ["https", "ai_facts", "ai_outreach"]);
  assert.deepEqual(monthTasks([t("https"), t("dmarc"), t("title"), t("h1")]).map(x => x.check_id), ["https", "dmarc", "title"]);
  assert.deepEqual(monthTasks([]), []);
});

test("a slow main image and a slow phone score are shown as one fix", () => {
  const list = [{ check_id: "lcp", evidence: { detected: "LCP 4 s." }, steps: ["a"] }, { check_id: "dmarc" }, { check_id: "perf_score", evidence: { detected: "78/100." }, steps: ["b"] }];
  const out = mergeSpeed(list);
  assert.deepEqual(out.map(f => f.check_id), ["dmarc", "perf_score"]);
  assert.equal(out[1].evidence.detected, "78/100. LCP 4 s.");
  assert.deepEqual(mergeSpeed([list[0]]), [list[0]]);
});

test("pages that usually hold prices and contact details are recognised", () => {
  for (const p of ["/pricing", "/about-us/", "/contact", "/en/faq"]) assert.ok(FACT_PAGE.test(p), p);
  for (const p of ["/", "/blog/pricing-tips", "/aboutness"]) assert.ok(!FACT_PAGE.test(p), p);
});

test("a sent message stays done; the facts text comes back only when AI was asked again", () => {
  const asked = "2026-12-20T00:00:00Z";
  assert.equal(adviceDone("ai_outreach|guide.example", "2026-11-01T00:00:00Z", asked), true);
  assert.equal(adviceDone("ai_facts", "2026-12-21T00:00:00Z", asked), true, "weekly audits reuse the month's check: still done");
  assert.equal(adviceDone("ai_facts", "2026-11-30T00:00:00Z", asked), false);
  const f = id => ({ check_id: id.split("|")[0], fingerprint: id, title: id, severity: "info" });
  assert.deepEqual(diffFindings([], [f("ai_facts"), f("ai_outreach|guide.example"), f("dmarc")]).resolved.map(r => r.fingerprint), ["dmarc"], "advice that's gone wasn't 'fixed'");
});

test("without the by-name answer the report never says AI got nothing wrong", async () => {
  const d = checkAdvice({ ...raw, wrong_facts: [] }, { ...ctx, answers: [ctx.answers[1]] });
  assert.equal(d.by_name, false);
  assert.equal(checkAdvice(raw, ctx).by_name, true);
});

test("what the website itself says isn't 'wrong', and old text in the page code is named as the source", () => {
  const code = "Enterprise software: incident resolution, crash debugging and zero-downtime legacy migrations.";
  const w = { answer_ref: "A1", ai_said: "They do incident resolution, crash debugging and zero-downtime legacy migrations", page_ref: "P1", site_says: "Pro costs ₹489 per month", fix: "x" };
  const c = { ...ctx, answers: [{ kind: "name", answer: `${w.ai_said}.` }] };
  assert.equal(checkAdvice({ wrong_facts: [w] }, { ...c, codeText: code }).wrong_facts[0].in_code, true);
  assert.equal(checkAdvice({ wrong_facts: [w] }, c).wrong_facts[0].in_code, false);
  assert.deepEqual(checkAdvice({ wrong_facts: [w] }, { ...c, sitePages: [...ctx.sitePages, { ref: "P2", url: "https://example.com/old", text: code }] }).wrong_facts, []);
});

test("a company in the same trade isn't an outreach target, even when its page is a list; a review site is", () => {
  const src = (ref, url) => ({ ref, url, title: "Top 10" });
  const c = { ...ctx, answers: [{ kind: "customer", answer: "Trigma, Intuz and Quytech appear on lists. Clutch has reviews." }],
    sources: [src("S1", "https://trigma.com/top"), src("S2", "https://clutch.co/list"), src("S3", "https://blog.seller.example/top"), src("S4", "https://journal.example/top")] };
  const out = checkAdvice({ outreach: [["S1", "publication"], ["S2", "directory"], ["S3", "seller"], ["S4", "publication"]].map(([source_ref, site_kind]) => ({ source_ref, site_kind, why: "", subject: "Hi", message: long })) }, c).outreach;
  assert.deepEqual(out.map(o => o.host), ["clutch.co", "journal.example"]);
});

test("an answer about another website with the same name isn't called wrong facts", () => {
  const src = url => ({ url, title: "" });
  const name = { kind: "name", answer: "Example Tools is a UK service at example.co.uk. It starts at ₹333 a month.", sources: [src("https://example.co.uk/a"), src("https://news.example.net/b")] };
  const c = { ...ctx, answers: [name, ctx.answers[1]] };
  const d = checkAdvice(raw, c);
  assert.equal(d.namesake, "example.co.uk");
  assert.deepEqual([d.wrong_facts, d.missing_facts], [[], []]);
  assert.deepEqual(d.rivals.map(r => r.name), ["Multibagg"], "the customer's question still counts");
  assert.equal(checkAdvice(raw, { ...c, linked: ["www.example.co.uk"] }).namesake, null, "a site the business links to is probably its own");
  assert.equal(checkAdvice(raw, { ...c, answers: [{ ...name, sources: [...name.sources, src("https://www.example.com/")] }] }).namesake, null, "AI read the right site too");
  assert.equal(checkAdvice(raw, { ...c, answers: [{ ...name, answer: "Example Tools starts at ₹333 a month." }] }).namesake, null, "only one of the pages found, and never named");
  assert.equal(checkAdvice(raw, ctx).namesake, null);
  for (const h of ["example.co.uk", "www.example.in", "example.com.au"]) assert.ok(sameNameSite(h, "www.example.com"), h);
  for (const h of ["example.com", "example.medium.com", "examples.in", "blog.example.com"]) assert.ok(!sameNameSite(h, "example.com"), h);
});

test("the task for a same-name mix-up names the other website", () => {
  const advice = { by_name: true, namesake: "example.co.uk", wrong_facts: [], missing_facts: [], rivals: [], outreach: [], facts_text: "Example at a glance" };
  const f = { check_id: "ai_facts", data: { text: advice.facts_text, namesake: advice.namesake } };
  assert.match(CHECKS.ai_facts.steps({ f }).join(" "), /not connected to example\.co\.uk/);
  assert.doesNotMatch(CHECKS.ai_facts.steps({ f: { data: {} } }).join(" "), /not connected/);
});

test("an answer isn't called wrong when any page of the website says the same, such as the refund policy", async () => {
  const said = "If your first full-site audit report isn't in your dashboard within 7 days of payment, you also get a full refund.";
  const c = { ...ctx, answers: [{ kind: "name", answer: said }], sitePages: [{ ref: "P1", url: "https://example.com/pricing", text: "Full refund if you ask within 14 days of paying." }] };
  const r = { wrong_facts: [{ answer_ref: "A1", ai_said: said, page_ref: "P1", site_says: "Full refund if you ask within 14 days of paying.", fix: "x" }] };
  assert.equal(checkAdvice(r, c).wrong_facts.length, 1);
  assert.deepEqual(checkAdvice(r, { ...c, siteTexts: ["If your first full-site audit report isn't ready within 7 days of your payment, we refund the full amount."] }).wrong_facts, []);
  const { POLICY_PAGE } = await import("../lib/advice.js");
  for (const p of ["/refund", "/terms", "/refund-policy", "/terms-and-conditions", "/pages/shipping-policy", "/policies/refund-policy", "/returns/"]) assert.match(p, POLICY_PAGE);
  for (const p of ["/", "/pricing", "/blog/long-terms-seo/part-two"]) assert.doesNotMatch(p, POLICY_PAGE);
});
