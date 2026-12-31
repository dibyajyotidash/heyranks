// Fixes found by reading a real customer report: a site served at both www and non-www, code that ignored the host,
// AI text with internal references, and a 26-week plan instead of a 30-day one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { otherSpelling, onMainHost, detectHosting, extractPage } from "../lib/crawler.js";
import { titleShortener, buildRoadmap, planWeek, planStage } from "../lib/analysis.js";
import { presentFinding } from "../lib/catalog.js";
import { noRefs } from "../lib/ai.js";

const ctx = { host: "example.com", org: "example.com" };
const finding = (check_id, category, extra = {}) => presentFinding({ fingerprint: check_id, check_id, category, severity: "medium", title: check_id, items: [], ...extra }, ctx);

test("www and non-www are the same site, other subdomains aren't", () => {
  assert.equal(otherSpelling("www.example.com", "example.com"), true);
  assert.equal(otherSpelling("example.com", "WWW.example.com"), true);
  assert.equal(otherSpelling("example.com", "example.com"), false);
  assert.equal(otherSpelling("shop.example.com", "example.com"), false);
  assert.equal(onMainHost("https://www.example.com/about?x=1", "example.com"), "https://example.com/about?x=1", "crawled once, at the main address");
  assert.equal(onMainHost("https://example.com/about", "www.example.com"), "https://www.example.com/about");
  assert.equal(onMainHost("https://example.com/about", "example.com"), "https://example.com/about");
  assert.equal(onMainHost("https://shop.example.com/", "example.com"), "https://shop.example.com/");
});

test("hosting is read from response headers", () => {
  assert.equal(detectHosting({ server: "Vercel" }), "vercel");
  assert.equal(detectHosting({ "x-vercel-id": "bom1::abc" }), "vercel");
  assert.equal(detectHosting({ server: "Netlify" }), "netlify");
  assert.equal(detectHosting({ server: "cloudflare", "cf-ray": "x" }), "cloudflare");
  assert.equal(detectHosting({ server: "nginx/1.25" }), "nginx");
  assert.equal(detectHosting({ server: "Apache" }), "apache");
  assert.equal(detectHosting({}), null);
});

test("header and redirect code match the hosting", () => {
  const xcto = h => finding("x_cto", "security", { data: { hosting: h } }).code;
  assert.match(xcto("vercel"), /vercel\.json/);
  assert.doesNotMatch(xcto("vercel"), /add_header/);
  assert.match(xcto("nginx"), /add_header X-Content-Type-Options "nosniff" always;/);
  assert.match(xcto("apache"), /Header always set X-Content-Type-Options/);
  assert.match(xcto(null), /add_header/, "unknown hosting shows the common options");
  assert.match(xcto(null), /vercel\.json/);
  const hv = finding("host_variant", "technical", { data: { from: "www.example.com", to: "example.com", hosting: "vercel" } });
  assert.match(hv.code, /"value": "www\.example\.com"/);
  assert.match(hv.code, /"destination": "https:\/\/example\.com\/:path\*"/);
  assert.ok(hv.steps.some(s => /example\.com/.test(s)));
  const wix = finding("host_variant", "technical", { data: { from: "www.example.com", to: "example.com", builder: "Wix" } });
  assert.match(wix.code, /Wix's domain settings/);
});

test("long titles get a shorter version built from the site's own titles", () => {
  const titles = ["Cloud Migration and DevOps Services for Growing Companies in India | Acme Tech", "About Us | Acme Tech", "Contact | Acme Tech", "Blog | Acme Tech"];
  const short = titleShortener(titles);
  assert.equal(short(titles[0]), "Cloud Migration and DevOps Services for Growing Companies in India", "topic alone when topic + brand is too long");
  assert.equal(short("Contact | Acme Tech"), null, "nothing to shorten");
  const t = finding("title", "onpage", { items: [{ url: "https://example.com/cloud", actual: titles[0], suggest: "Cloud Migration Services for Growing Companies in India" }] });
  assert.match(t.code, /Cloud Migration Services for Growing Companies in India/);
  assert.doesNotMatch(t.code || "", /dent/i, "no sample business in the code");
});

test("form label code uses the real field", () => {
  const f = finding("form_labels", "ux", { items: [{ url: "https://example.com/", fields: [{ tag: "input", type: "email", id: "", name: "newsletter", placeholder: "Your email" }] }] });
  assert.match(f.code, /newsletter/);
  assert.match(f.code, /aria-label|<label/);
});

test("a heading shown twice is deleted, not turned into an H2", () => {
  const twice = finding("h1", "onpage", { items: [{ url: "https://example.com/blog/a", h1s: ["A guide", "A guide"] }] });
  assert.match(twice.steps[0], /same H1 appears twice/);
  assert.match(twice.code, /Keep one and delete the other/);
  assert.doesNotMatch(twice.code, /<h2>/);
  const two = finding("h1", "onpage", { items: [{ url: "https://example.com/b", h1s: ["Main", "Other"] }] });
  assert.match(two.code, /<h2>Other<\/h2>/);
});

test("spam-trap fields hidden from everyone don't need a label", () => {
  const p = extractPage(`<html><body><form><input name="website" tabindex="-1" class="hidden" aria-hidden="true"><input name="trap" hidden><input type="email" placeholder="Your email"></form></body></html>`, "https://example.com/", {});
  assert.equal(p.forms.unlabelled, 1);
  assert.equal(p.forms.unlabelled_fields[0].placeholder, "Your email");
});

test("F-references are removed from AI text", () => {
  assert.equal(noRefs("Fix the duplicate titles (F2) and the pairs (F3, F4), then F1 with a developer."), "Fix the duplicate titles and the pairs, then with a developer.");
  assert.equal(noRefs("No references here."), "No references here.");
});

test("plan week runs 1-26 and starts again on a second pass", () => {
  assert.equal(planWeek(1), 1);
  assert.equal(planWeek(7), 1);
  assert.equal(planWeek(8), 2);
  assert.equal(planWeek(182), 26);
  assert.equal(planWeek(183), 1);
});

test("the plan puts open work from past steps first and adds writing and habits", () => {
  const f = (id, severity, category) => ({ fingerprint: id, check_id: id, severity, category, title: id, items: [] });
  const findings = [f("https", "critical", "security"), f("title", "medium", "onpage"), f("cta", "medium", "conversion"), f("h1", "low", "onpage")];
  const content = { article_ideas: [{ title: "How much does a website cost", target_query: "website cost", why: "Asked often." }], content_improvements: [], words_to_add: [{ phrase: "x", added: false }, { phrase: "y", added: true }] };
  const plan = buildRoadmap(findings, x => presentFinding(x, ctx), { week: 4, content });
  assert.deepEqual(plan.map(s => s.status), ["past", "current", "upcoming", "upcoming", "upcoming", "upcoming"]);
  assert.deepEqual(plan[3].tasks.map(t => t.title), ["Add 1 sentence that answers what customers ask", "Write: How much does a website cost"]);
  assert.ok(plan[4].tasks.every(t => t.kind === "habit" && !t.fingerprint));
  assert.equal(planStage(f("x", "low", "security")), 5, "small security fixes wait for the last step");
  assert.equal(planStage(f("x", "critical", "content")), 0, "anything critical comes first");
  assert.equal(planStage(f("host_variant", "low", "technical")), 0, "which address is read comes first, even when low");
  const noAi = buildRoadmap(findings, x => presentFinding(x, ctx), { week: 1 });
  assert.deepEqual(noAi[3].tasks.map(t => t.kind), ["write"], "the writing step keeps its weekly job without AI");
});

test("a competitor's hyphenated domain matches its name in AI answers", async () => {
  const { nameTerms } = await import("../lib/providers.js");
  assert.ok(nameTerms(null, "clinic-a.example").includes("clinic a"));
  assert.ok(nameTerms(null, "smile-care-dental.in").includes("smile care dental"));
  assert.deepEqual(nameTerms(null, "acmeclinic.in"), ["acmeclinic.in", "acmeclinic"]);
});

test("the public sample report is current and only about the made-up business", async () => {
  const { readFileSync } = await import("node:fs");
  const { SCORE_VERSION } = await import("../lib/analysis.js");
  const text = readFileSync("assets/sample-report.json", "utf8"), r = JSON.parse(text);
  assert.equal(r.sample, true);
  assert.equal(r.summary.score_version, SCORE_VERSION, "re-run: node scripts/build-sample-report.mjs");
  assert.equal(r.summary.roadmap.length, 6);
  const hosts = new Set([...text.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map(m => m[1].toLowerCase()));
  const allowed = /(^|\.)(example|arxiv\.org|schema\.org|googletagmanager\.com|google\.com|developers\.google\.com|web\.dev|w3\.org|mozilla\.org|owasp\.org|cloudflare\.com|vercel\.com|netlify\.com|letsencrypt\.org|search\.google\.com|support\.google\.com|blogs\.bing\.com|pagespeed\.web\.dev|llmstxt\.org|ietf\.org|rfc-editor\.org|dmarc\.org|business\.google\.com|wa\.me|justdial\.com|facebook\.com|instagram\.com|linkedin\.com|ogp\.me|heyranks\.com)$/;
  assert.deepEqual([...hosts].filter(h => !allowed.test(h) && !/^(www\.)?your-/.test(h)), [], "no real business's website in the public sample");
});
