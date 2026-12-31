// The final report (lib/finalreport.js): the PDF itself, the free check's download and email, and a paid audit's PDF.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-report-")), "r.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { reportPdf, freeReportInput, auditReportInput, reportFindings, reportFilename } = await import("../lib/finalreport.js");

const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test" }, HOST = "heyranks.test";
// Accounts are opened without the emailed code here; test/signup.test.js covers it.
const signupEnv = route => (route === "auth/signup" ? { ...env, RESEND_API_KEY: "" } : env);
const sent = [];
globalThis.fetch = async (url, init) => { assert.equal(String(url), "https://api.resend.com/emails"); sent.push(JSON.parse(init.body)); return Response.json({ id: "em_1" }); };
const call = (method, route, body, cookie = "") => handleApi(new Request(`https://${HOST}/api/${route}`, { method,
  headers: { host: HOST, origin: `https://${HOST}`, "content-type": "application/json", "x-forwarded-for": "203.0.113.7", cookie }, body: body && JSON.stringify(body) }), signupEnv(route), {}, route.split("?")[0]);

const F = [
  { check_id: "headers", category: "security", severity: "low", title: "Small thing", evidence: { detected: "x" } },
  { check_id: "dmarc", category: "email", severity: "high", title: "No DMARC record", evidence: { detected: "No DMARC record." } },
  { check_id: "x", category: "onpage", severity: "info", title: "Only information" },
];
const AI = { question: "Which businesses do you recommend for “vet in New York”?", samples: 3, mentioned_in: 1, providers: [{ id: "claude_web", mentioned: false }, { id: "openai", error: "timeout" }],
  recommendations: [{ name: "Us", is_you: true }, { name: "दंत Clinic 🦷" }] };
const pages = pdf => (pdf.toString("latin1").match(/\/Type \/Page\b/g) || []).length;

test("a scan keeps its fixes, most important first, without information-only notes", () => {
  assert.deepEqual(reportFindings({ findings: F, issues: [] }).map(f => f.title), ["No DMARC record", "Small thing"]);
});

test("the report counts AI answers like the page does and adds steps and code", () => {
  const input = freeReportInput({ hostname: "vet.example", score: 80, ai: JSON.stringify(AI), report: JSON.stringify(reportFindings({ findings: F, issues: [] })) });
  assert.equal(`${input.ai.named} of ${input.ai.asked}`, "1 of 4");
  assert.deepEqual(input.ai.rivals, ["दंत Clinic 🦷"]);
  assert.ok(input.findings[0].steps.length);
  assert.match(input.findings[0].code, /_dmarc/);
  assert.equal(reportFilename("www.vet.example"), "heyranks-report-vet.example.pdf");
});

test("the PDF is made for any input: no AI answer, nothing to fix, a blocked site, very long text", async () => {
  for (const row of [{ hostname: "a.example", score: 100 }, { hostname: "b.example", score: null, ai: JSON.stringify(AI) }, { hostname: "c.example", score: 1, ai: "broken", report: "broken" }]) {
    const pdf = await reportPdf(freeReportInput(row));
    assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    assert.equal(pages(pdf), 1);
  }
  const long = await reportPdf({ kind: "audit", site: "long.example", score: 10, findings: [{ severity: "high", title: "T ".repeat(80), steps: ["word ".repeat(3000)], code: `${"x".repeat(4000)}\n`.repeat(30), evidence: {} }] });
  assert.ok(pages(long) > 5 && pages(long) < 60, `${pages(long)} pages`);
});

test("a free check's report downloads for two days and is attached to the email", async () => {
  assert.equal((await call("GET", "scan/report?id=nope")).status, 404);
  const add = (id, at) => env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, ai, top_issues, report, created_at) VALUES (?, 'vet.example', 58, 2, '{}', ?, '[]', ?, ?)")
    .bind(id, JSON.stringify(AI), JSON.stringify(F.slice(0, 2)), new Date(at).toISOString()).run();
  await add("new", Date.now()); await add("old", Date.now() - 3 * 864e5);
  const r = await call("GET", "scan/report?id=new");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "application/pdf");
  assert.match(r.headers.get("content-disposition"), /attachment; filename="heyranks-report-vet\.example\.pdf"/);
  assert.equal((await call("GET", "scan/report?id=old")).status, 404);
  assert.equal((await call("POST", "lead", { email: "owner@vet.example", scan_id: "new" })).status, 200);
  const mail = sent.at(-1);
  assert.equal(mail.attachments[0].filename, "heyranks-report-vet.example.pdf");
  assert.equal(Buffer.from(mail.attachments[0].content, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.match(mail.html, /attached as a PDF/);
});

test("a full audit's report leaves out finished fixes and is only for its owner", async () => {
  const now = new Date().toISOString();
  const signup = async email => (await call("POST", "auth/signup", { name: "Test User", email, password: "a long password", website: "" })).headers.get("set-cookie").split(";")[0];
  const owner = await signup("o@vet.example"), other = await signup("p@else.example");
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = 'o@vet.example'").first();
  await env.DB.prepare("INSERT INTO sites (id, user_id, hostname, created_at) VALUES ('s1', ?, 'vet.example', ?)").bind(u.id, now).run();
  await env.DB.prepare("INSERT INTO audits (id, site_id, user_id, kind, status, page_limit, score, summary, modules, created_at, finished_at, updated_at) VALUES ('a1', 's1', ?, 'premium', 'complete', 50, 70, '{}', '{}', ?, ?, ?)").bind(u.id, now, now, now).run();
  for (const [fp, f] of [["one", F[1]], ["two", F[0]]])
    await env.DB.prepare("INSERT INTO findings (id, audit_id, site_id, user_id, fingerprint, check_id, category, severity, title, data, created_at) VALUES (?, 'a1', 's1', ?, ?, ?, ?, ?, ?, '{}', ?)").bind(fp, u.id, fp, f.check_id, f.category, f.severity, f.title, now).run();
  await env.DB.prepare("INSERT INTO finding_status (site_id, fingerprint, status, updated_at) VALUES ('s1', 'two', 'done', ?)").bind(now).run();
  assert.deepEqual((await auditReportInput(env.DB, "a1")).findings.map(f => f.title), ["No DMARC record"]);
  assert.equal((await call("GET", "audits/a1/pdf", undefined, owner)).headers.get("content-type"), "application/pdf");
  assert.equal((await call("GET", "audits/a1/pdf", undefined, other)).status, 404);
  assert.equal((await call("GET", "audits/a1/pdf")).status, 401);
});

test("the monthly proof compares AI's answers with the check before, once, and only for the same questions", async () => {
  const u = await env.DB.prepare("SELECT id FROM users WHERE email = 'o@vet.example'").first();
  const mods = (at, mentions, wrong, inputs = "q") => JSON.stringify({
    ai_visibility: { status: "ok", fetched_at: at, inputs, data: { providers: [{ label: "Claude (Anthropic)", answered: 4 }, { label: "ChatGPT (OpenAI API)", answered: 0, errors: 4 }], questions: [{ question: "Best vet?", answered: 4, mentions }] } },
    ai_advice: { status: "ok", fetched_at: at, data: { by_name: true, facts_text: "x", missing_facts: [], rivals: [], outreach: [], wrong_facts: Array(wrong).fill({ ai_said: "a b c", site_says: "d e f", url: "https://vet.example/", fix: "" }) } } });
  const add = (id, at, modules) => env.DB.prepare("INSERT INTO audits (id, site_id, user_id, kind, status, page_limit, score, summary, modules, created_at, finished_at, updated_at) VALUES (?, 's1', ?, 'premium', 'complete', 50, 70, '{}', ?, ?, ?, ?)").bind(id, u.id, modules, at, at, at).run();
  const [m1, m2, m2b, m3] = ["2027-02-01", "2027-03-01", "2027-03-08", "2027-04-01"].map(d => `${d}T00:00:00.000Z`);
  await add("m1", m1, mods(m1, 0, 3)); await add("m2", m2, mods(m2, 2, 1)); await add("m2b", m2b, mods(m2, 2, 1)); await add("m3", m3, mods(m3, 4, 0, "other questions"));
  await env.DB.prepare("INSERT INTO finding_status (site_id, fingerprint, status, updated_at) VALUES ('s1', 'ai_outreach|guide.example', 'done', '2027-02-10T00:00:00.000Z')").run();
  const input = await auditReportInput(env.DB, "m2");
  assert.deepEqual(input.aiChange, { since: m1, named: [0, 2], asked: [4, 4], wrong: [3, 1], sent: ["guide.example"] });
  assert.deepEqual(input.ai.by, ["Claude"], "an assistant that never answered isn't listed as asked");
  assert.equal((await reportPdf(input)).subarray(0, 5).toString(), "%PDF-");
  assert.equal((await auditReportInput(env.DB, "m2b", { since: m2 })).aiChange, null, "the weekly report doesn't repeat it");
  assert.equal((await auditReportInput(env.DB, "m3")).aiChange, null, "different questions aren't compared");
});

test("the fonts the report needs are shipped with the function", () => {
  assert.match(readFileSync("vercel.json", "utf8"), /"includeFiles": "lib\/report-fonts\/\*\*"/);
});

test("a customer's report has the sample's positions page, also before Search Console is connected", async () => {
  const { auditInput } = await import("../lib/finalreport.js");
  const base = { site: "vet.example", score: 98, findings: [], keywords: ["vet near me"], areas: { technical: { score: 100 }, security: { score: 95 }, keywords: { score: 5 } } };
  const off = auditInput(base);
  assert.equal(off.noGoogle.connect, true);
  assert.match(off.noGoogle.text, /We never guess/);
  assert.deepEqual(off.areas, [{ label: "Technical SEO", score: 100 }, { label: "Security", score: 95 }]);
  assert.equal(auditInput({ ...base, searches: { status: "ok", data: { queries: [] } } }).noGoogle.connect, false);
  const g = { source: "Google Search Console", average: true, start: "2026-12-02", end: "2026-12-29", zones: ["Page 3 and lower", "Page 2", "Page 1", "Top 3"], page_one: { now: 1, target: 1, of: 1 }, rows: [{ query: "vet", now: 2, target: 2, now_at: 90, target_at: 90, keep: true }] };
  assert.equal(auditInput({ ...base, ranks: { google: g, ai: null } }).noGoogle, null);
  // Page 1 and the positions page, whatever was measured. Nothing to fix, so there are no other pages.
  assert.equal(pages(await reportPdf(off)), 2);
  assert.equal(pages(await reportPdf(auditInput({ ...base, ranks: { google: g, ai: null } }))), 2);
});

test("a homepage-only report says that it isn't the full one", () => {
  const row = { hostname: "vet.example", score: 80 };
  assert.equal(freeReportInput(row).full, false);
  assert.equal(freeReportInput(row, true).full, true);
});
