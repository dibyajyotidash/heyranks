// Every fix says what it helps and how strong the proof is, and the two content ideas judge only what they can be sure of.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CHECKS, presentFinding } from "../lib/catalog.js";
import { GOALS, PROOF, evidenceFor, goalCounts } from "../lib/evidence.js";
import { extractPage } from "../lib/crawler.js";
import { runChecks, scoreChecks } from "../lib/analysis.js";
import { readFileSync } from "node:fs";

const words = n => Array.from({ length: n }, (_, i) => `word${"abcdefghij"[i % 10]}`).join(" ");
const page = (body, path = "/") => { const url = `https://example.com${path}`; return { url, final_url: url, status: 200, redirects: 0, headers: {}, isHome: path === "/", page: extractPage(`<html lang="en"><head><title>Acme plumbing</title></head><body>${body}</body></html>`, url) }; };
const audit = (...others) => { const home = page(`<h1>Plumber in Pune</h1><p>${words(80)}</p><a href="https://maker.example/">Site by Maker</a>`);
  return runChecks({ host: "example.com", org: "example.com", origin: "https://example.com", home, pages: [home, ...others], robots: null, sitemap: null, llms: null, httpRedirect: null, email: null, rdap: null, dnssec: null, tls: null, psi: null }, "audit"); };
const find = (id, ...others) => audit(...others).find(c => c.id === id);

test("every check says what it helps and how strong the proof is", () => {
  for (const [id, c] of Object.entries(CHECKS)) {
    const e = evidenceFor(id, c.category);
    assert.ok(GOALS[e.goal] && PROOF[e.proof.level] && e.proof.text, id);
    // "Official" is a claim about somebody's documentation, so the finding must link to it.
    if (e.proof.level === "official") assert.ok(c.refs.length, `${id}: official proof without a link`);
    if (e.proof.level === "study") assert.ok(e.proof.refs.every(r => /^https:/.test(r.url)) && e.proof.refs.length, `${id}: research without a link`);
    assert.doesNotMatch(e.proof.text, /\bwill (rank|get you)|guaranteed to\b/i, id);
  }
  assert.equal(presentFinding({ check_id: "https", category: "security" }, { host: "a.example" }).proof.level, "official");
  assert.deepEqual(goalCounts([{ goal: "ai" }, { goal: "ai" }, { goal: "google" }]).map(g => [g.id, g.count]), [["google", 1], ["ai", 2]]);
});

test("the page uses the same goal words as the engine", () => {
  const html = readFileSync(new URL("../report.html", import.meta.url), "utf8");
  for (const [id, g] of Object.entries(GOALS)) assert.ok(html.includes(`["${id}", "${g.label}", "${g.about}"]`), id);
});

test("a question with a long first paragraph is an idea; short answers, lists and plain headings aren't", () => {
  const q = inner => page(`<h1>Services</h1><h2>How long does a repair take?</h2>${inner}`, "/services");
  assert.equal(find("answers_short", q(`<p>${words(75)}</p>`)).items[0].question, "How long does a repair take?");
  for (const ok of [`<p>About two hours.</p><p>${words(90)}</p>`, `<ul><li>Two hours</li></ul><p>${words(90)}</p>`, "", `<div>${words(90)}</div>`]) assert.equal(find("answers_short", q(ok)), undefined, ok.slice(0, 40));
  assert.equal(find("answers_short", page(`<h1>Services</h1><h2>Our services</h2><p>${words(90)}</p>`, "/services")), undefined);
});

test("an article is only called unsupported when it has neither a figure nor a source", () => {
  const post = extra => page(`<h1>Fixing a leaking tap</h1><p>By Asha Rao, 12 March 2026. Call 98765 43210.</p><p>${words(160)}</p>${extra}`, "/blog/how-to-fix-a-tap");
  assert.ok(find("facts_backed", post("")), "a date and a phone number aren't figures");
  assert.ok(find("facts_backed", post('<a href="https://maker.example/">Site by Maker</a>')), "a footer link that's on every page isn't a source");
  assert.equal(find("facts_backed", post("<p>It costs ₹500 and takes 2 hours.</p>")), undefined);
  assert.equal(find("facts_backed", post('<a href="https://standards.example/taps">the standard</a>')), undefined);
});

test("ideas never change the score", () => {
  const post = page(`<h1>Fixing a leaking tap</h1><p>${words(160)}</p>`, "/blog/how-to-fix-a-tap"), checks = audit(post);
  assert.ok(checks.some(c => c.id === "facts_backed"));
  assert.equal(scoreChecks(checks).overall, scoreChecks(checks.filter(c => c.id !== "facts_backed")).overall);
});
