// What isn't paid for: every problem is listed, the steps and code come with the 3 most important ones only.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-free-report-")), "r.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { freeReportInput, scanReportInput, reportPdf } = await import("../lib/finalreport.js");
const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test", ADMIN_EMAILS: "boss@mail.example" }, db = env.DB;
// Accounts are opened without the emailed code here; test/signup.test.js covers it.
const signupEnv = route => (route === "auth/signup" ? { ...env, RESEND_API_KEY: "" } : env);
const sent = [];
globalThis.fetch = async (url, init) => { sent.push(JSON.parse(init.body)); return Response.json({ id: "em" }); };

// Six problems, worst first, as a scan saves them.
const found = [["robots_blocked", "critical", 30], ["title", "high", 20], ["dmarc", "high", 15], ["schema", "medium", 10], ["llms", "medium", 8], ["og", "low", 5]]
  .map(([check_id, severity, w]) => ({ check_id, category: "technical", severity, weight: w, title: `Problem ${check_id}`, evidence: { detected: `Found ${check_id}` }, items: null, data: null }));
const issues = found.map(f => ({ id: f.check_id, label: f.title, w: f.weight, fix: `About ${f.check_id}`, severity: f.severity }));
const row = { hostname: "shop.example", created_at: new Date().toISOString(), score: 40, ai: null, report: JSON.stringify(found) };

async function call(method, route, { body, cookie } = {}) {
  const jobs = [], res = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers: { host: "heyranks.test", "user-agent": "Mozilla/5.0", "content-type": "application/json", ...(cookie ? { cookie } : {}) }, body: body && JSON.stringify(body) }), signupEnv(route), { waitUntil: p => jobs.push(p) }, route.split("?")[0]);
  await Promise.all(jobs);
  return { status: res.status, type: res.headers.get("content-type"), buf: Buffer.from(await res.arrayBuffer()), cookie: (res.headers.get("set-cookie") || "").split(";")[0], get data() { return JSON.parse(this.buf); } };
}
const users = {};
before(async () => {
  for (const name of ["boss", "free", "paid", "tester"]) {
    const r = await call("POST", "auth/signup", { body: { name: "Test User", email: `${name}@mail.example`, password: "a long password", website: `${name}.example` } });
    const { id } = await db.prepare("SELECT id FROM users WHERE email = ?").bind(`${name}@mail.example`).first();
    const site = (await db.prepare("SELECT id FROM sites WHERE user_id = ?").bind(id).first()).id;
    users[name] = { cookie: r.cookie, site };
    await db.prepare("UPDATE users SET email_verified_at = ?, plan = ?, plan_expires_at = ?, is_test = ? WHERE id = ?")
      .bind(row.created_at, name === "paid" ? "180day" : "free", name === "paid" ? "2099-01-01T00:00:00.000Z" : null, name === "tester" ? 1 : 0, id).run();
    await db.prepare("INSERT INTO scans (id, site_id, user_id, kind, score, issues, details, created_at) VALUES (?, ?, ?, 'first', 40, ?, ?, ?)")
      .bind(`scan-${name}`, site, id, JSON.stringify(issues), JSON.stringify({ findings: found }), row.created_at).run();
    await db.prepare("DELETE FROM rate_limits").run();
  }
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, report, created_at) VALUES ('free-scan', 'shop.example', 40, 6, '{}', ?, ?)").bind(row.report, row.created_at).run();
});

test("the free report lists everything, with steps and code for the first 3", async () => {
  const free = freeReportInput(row).findings, all = freeReportInput(row, true).findings;
  assert.deepEqual(free.map(f => f.title), all.map(f => f.title));
  assert.deepEqual(free.map(f => !!f.locked), [false, false, false, true, true, true]);
  assert.deepEqual(free.slice(0, 3), all.slice(0, 3));
  for (const f of free.slice(3)) assert.deepEqual([f.steps, f.code, f.verify], [[], null, null]);
  assert.ok(all.slice(3).some(f => f.code) && all.slice(3).every(f => f.steps.length), "there was something to leave out");
  assert.ok(free.slice(3).every(f => f.evidence.detected && f.title), "what's wrong is still explained");
  const pdf = (await reportPdf(freeReportInput(row))).toString("latin1");
  assert.equal(pdf.split("signup?plan=180day&website=shop.example").length - 1, 3, "each of the other 3 links to the pass");
  assert.ok(!(await reportPdf(freeReportInput(row, true))).toString("latin1").includes("signup?plan=180day"));
});

test("fewer than 4 problems: nothing is left out", () => {
  assert.ok(freeReportInput({ ...row, report: JSON.stringify(found.slice(0, 3)) }).findings.every(f => !f.locked && f.steps.length));
});

test("the API gives a free account code for the same 3 only; paid, admin and test accounts get all of it", async () => {
  const codes = async u => {
    const site = (await call("GET", `sites/${users[u].site}`, { cookie: users[u].cookie })).data.latest.issues;
    const tasks = (await call("GET", `sites/${users[u].site}/journey`, { cookie: users[u].cookie })).data.tasks;
    return { site: site.filter(i => i.snippet).map(i => i.id), locked: site.filter(i => i.locked).map(i => i.id), all: site.length,
      tasks: [...tasks.next, ...tasks.later].filter(t => t.code).map(t => t.fingerprint.slice(5)) };
  };
  const top = found.slice(0, 3).map(f => f.check_id), rest = found.slice(3).map(f => f.check_id), free = await codes("free");
  assert.equal(free.all, 6);
  assert.deepEqual(free.locked, rest);
  for (const id of [...free.site, ...free.tasks]) assert.ok(top.includes(id), id);
  for (const u of ["paid", "boss", "tester"]) {
    const x = await codes(u);
    assert.deepEqual(x.locked, [], u);
    assert.ok(x.site.some(id => rest.includes(id)) && x.tasks.some(id => rest.includes(id)), u);
  }
  assert.deepEqual(scanReportInput("free.example", { issues: JSON.stringify(issues), details: JSON.stringify({ findings: found }) }, null).findings.filter(f => !f.locked).map(f => f.check_id), top, "the PDF opens the same 3");
});

test("downloads and the email follow the same rule", async () => {
  const locked = r => r.buf.toString("latin1").includes("signup?plan=180day");
  assert.equal(locked(await call("GET", "scan/report?id=free-scan")), true);
  assert.equal(locked(await call("GET", "scan/report?id=free-scan", { cookie: users.free.cookie })), true);
  assert.equal(locked(await call("GET", "scan/report?id=free-scan", { cookie: users.paid.cookie })), true, "a pass covers its own website, not any website");
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, report, created_at) VALUES ('paid-scan', 'www.paid.example', 40, 6, '{}', ?, ?)").bind(row.report, row.created_at).run();
  assert.equal(locked(await call("GET", "scan/report?id=paid-scan", { cookie: users.paid.cookie })), false);
  assert.equal(locked(await call("GET", "scan/report?id=free-scan", { cookie: users.boss.cookie })), false);
  assert.equal(locked(await call("GET", "scan/report?visitor=1&id=free-scan", { cookie: users.boss.cookie })), true, "the file we send on WhatsApp is the visitor's");
  for (const [u, want] of [["free", true], ["paid", false]]) assert.equal(locked(await call("GET", `sites/${users[u].site}/pdf`, { cookie: users[u].cookie })), want, u);
  sent.length = 0;
  await call("POST", "lead", { body: { contact: "me@mail.example", scan_id: "free-scan" } });
  const mail = sent.find(m => m.attachments);
  assert.ok(Buffer.from(mail.attachments[0].content, "base64").toString("latin1").includes("signup?plan=180day"));
  assert.match(mail.html, /steps and the code for the top 3 fixes/);
});

test("nothing free still promises every fix", () => {
  for (const [file, gone] of [["index.html", /see all \$\{[^}]+\} fixes|each with a fix\.<|full report and fixes on email/], ["signup.html", /exactly what to fix/], ["login.html", /code for every fix/i]])
    assert.doesNotMatch(readFileSync(file, "utf8"), gone, file);
});
