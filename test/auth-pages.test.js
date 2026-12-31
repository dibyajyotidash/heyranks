// Login, sign-up and reset show the same close view of the sample report. Its numbers must stay the sample's own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const peek = f => read(f).match(/<figure class="peek">[\s\S]*?<\/figure>/)[0];

test("the sample on the login pages matches the sample report", () => {
  const d = JSON.parse(read("assets/sample-report.json")), html = peek("login.html"), text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  for (const f of ["signup.html", "reset.html"]) assert.equal(peek(f), html, f);
  const g = d.rankings.google.rows[0], ai = d.rankings.ai.total;
  assert.match(text, new RegExp(`${d.settings.brand} ${d.audit.hostname} ${d.audit.score} out of 100`));
  assert.ok(text.includes(`Google place for “${g.query}” ${g.now} now ${g.target} target`));
  assert.ok(text.includes(`${ai.now} now ${ai.target} target, of ${ai.of}`));
  const time = fp => d.findings.find(f => f.fingerprint === fp).time;
  assert.deepEqual([...html.matchAll(/<li>.*?<span>(.*?)<\/span><\/li>/g)].map(m => m[1]), ["dmarc|sunrise-dental.example", "broken_links", "schema"].map(time));
});
