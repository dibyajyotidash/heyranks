import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const R = JSON.parse(read("assets/sample-report.json"));
const kindOf = f => (f.opportunity ? "opportunity" : f.severity);
const tally = (list, key) => list.reduce((m, f) => ({ ...m, [key(f)]: (m[key(f)] || 0) + 1 }), {});
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test("sample report: the six kinds add up to every finding, and the categories to every issue", () => {
  const kinds = tally(R.findings, kindOf);
  assert.deepEqual(Object.keys(kinds).filter(k => !["critical", "high", "medium", "low", "opportunity", "info"].includes(k)), []);
  assert.equal(sum(kinds), R.findings.length);
  const issues = R.findings.filter(f => !["opportunity", "info"].includes(kindOf(f)));
  const cats = tally(issues, f => f.category);
  assert.equal(sum(cats), issues.length);
  assert.equal(cats.email, 1, "Email Security has an issue and must be counted");
  // every category with an issue is one of the scored ones, so the page's chart has a row for it
  for (const c of Object.keys(cats)) assert.ok(R.categories[c], c);
});

test("report page: the findings panel shows every kind and never cuts the category list", () => {
  const html = read("report.html"), panel = html.slice(html.indexOf("function findingsPanel"), html.indexOf("function aiAnswersStrip"));
  assert.ok(panel.length > 200);
  assert.doesNotMatch(panel, /\.slice\(0, ?\d+\)/);
  for (const k of ["critical", "high", "medium", "low", "opportunity", "info"]) assert.match(html, new RegExp(`\\b${k}\\b`));
});

test("a missing DMARC record is never written as the policy \"none\"", () => {
  const f = R.findings.find(x => /DMARC/.test(x.title));
  assert.equal(f.evidence.actual, "No DMARC record published");
  assert.doesNotMatch(JSON.stringify(R.findings.map(x => x.evidence)), /"actual":"none"/);
});
