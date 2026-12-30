// The weekly report email (lib/core.js runWeekly, auditFinished): what it says, when it goes out, and that it goes out once.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
process.env.TURSO_DATABASE_URL = `file:${join(mkdtempSync(join(process.cwd(), ".data", "test-weekly-")), "w.db").replace(/\\/g, "/")}`;
const { d1 } = await import("../lib/db.js");
const { ensureSchema } = await import("../lib/schema.js");
const { runWeekly, auditFinished, passLeft } = await import("../lib/core.js");
const { enqueueWeeklyAudits } = await import("../lib/audit.js");
const { auditReportInput } = await import("../lib/finalreport.js");
const { periodRange } = await import("../lib/reports.js");

const SITE = "93.184.216.34", env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test" };
await ensureSchema(env.DB);
const run = (sql, ...a) => env.DB.prepare(sql).bind(...a).run(), one = (sql, ...a) => env.DB.prepare(sql).bind(...a).first();
let sent = [], refuse = false;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("https://api.resend.com/")) { if (refuse) return Response.json({}, { status: 500 }); sent.push(JSON.parse(init.body)); return Response.json({ id: "em" }); }
  if (u === `https://${SITE}/`) return new Response("<title>Sunrise Dental</title><h1>Dentist</h1>", { headers: { "content-type": "text/html" } });
  return new Response("no", { status: 404 });
};
const DAY = 864e5, ago = d => new Date(Date.now() - d * DAY).toISOString();
const week = periodRange("weekly", new Date().toISOString()).start, thisWeek = new Date(Math.max(Date.parse(week), Date.now() - 3600_000)).toISOString();
const lastWeek = new Date(Date.parse(week) - 6 * DAY).toISOString();
let n = 0;
async function customer({ days = 100, weeklyAt = lastWeek } = {}) {
  const id = `u${++n}`, site = `s${n}`;
  await run("INSERT INTO users (id, email, plan, plan_expires_at, created_at, updated_at) VALUES (?, ?, '180day', ?, ?, ?)", id, `${id}@x.example`, new Date(Date.now() + days * DAY - 1000).toISOString(), ago(60), ago(60));
  await run("INSERT INTO sites (id, user_id, hostname, created_at, last_weekly_at) VALUES (?, ?, ?, ?, ?)", site, id, SITE, ago(60), weeklyAt);
  return { id, site };
}
async function audit(c, at, score, titles, { status = "complete", kind = "weekly", summary = {} } = {}) {
  const id = `a${++n}`;
  await run(`INSERT INTO audits (id, site_id, user_id, kind, status, page_limit, score, summary, modules, created_at, finished_at, updated_at) VALUES (?, ?, ?, ?, ?, 50, ?, ?, '{}', ?, ?, ?)`,
    id, c.site, c.id, kind, status, score, JSON.stringify({ score_version: 5, ...summary }), at, status === "complete" ? at : null, at);
  for (const [t, check = "title"] of titles.map(t => [].concat(t)))
    await run("INSERT INTO findings (id, audit_id, site_id, user_id, fingerprint, check_id, category, severity, title, data, created_at) VALUES (?, ?, ?, ?, ?, ?, 'onpage', 'high', ?, '{}', ?)", `${id}-${t}`, id, c.site, c.id, t, check, t, at);
  return id;
}
beforeEach(async () => { sent = []; refuse = false; await run("UPDATE sites SET status = 'removed'"); });

test("the email links to the report, attaches it, and says what changed and how many days are left", async () => {
  const c = await customer();
  await audit(c, new Date(Date.parse(lastWeek) - 1000).toISOString(), 60, ["Broken links", "No reviews", ["Slow page", "perf_score"]]);
  // Fixed in a check the owner ran after the last report: the Monday email still tells them.
  await audit(c, new Date(Date.parse(week) - DAY).toISOString(), 66, ["No reviews"], { kind: "premium" });
  await run("INSERT INTO finding_status (site_id, fingerprint, status, updated_at) VALUES (?, 'No reviews', 'done', ?)", c.site, new Date(Date.parse(week) - DAY).toISOString());
  const id = await audit(c, thisWeek, 72, ["No reviews", "New <b> problem"], { summary: { unmeasured: ["perf_score"] } });
  assert.deepEqual(await runWeekly(env), { week, due: 1, sent: 1, failed: 0, waiting: 0, deferred: 0 });
  const { subject, html, attachments } = sent[0];
  assert.equal(subject, `Your weekly report is ready: ${SITE} scores 72/100, 1 fixed`);
  assert.ok(html.includes(`https://www.heyranks.com/report?audit=${id}`));
  assert.equal(Buffer.from(attachments[0].content, "base64").subarray(0, 5).toString(), "%PDF-");
  assert.match(html, /up 12<\/span> since/);
  assert.match(html, /Fixed since [^<]*\(1\)<\/div><ul[^>]*><li[^>]*>Broken links/);
  assert.doesNotMatch(html, /Slow page/, "a check we couldn't measure isn't called fixed");
  assert.match(html, /still found them \(1\)<\/div><ul[^>]*><li[^>]*>No reviews/);
  assert.match(html, /New problems \(1\)<\/div><ul[^>]*><li[^>]*>New &lt;b&gt; problem/);
  assert.match(html, /<b>100 days left<\/b>/);
  assert.equal((await runWeekly(env)).due, 0, "once a week");
});

test("the report waits for this week's check, then goes out once when it completes", async () => {
  const c = await customer(), id = await audit(c, thisWeek, 80, [], { status: "running" });
  assert.equal((await runWeekly(env)).waiting, 1);
  assert.equal(sent.length, 0);
  await run("UPDATE audits SET status = 'complete', finished_at = ? WHERE id = ?", new Date().toISOString(), id);
  await Promise.all([auditFinished(env, id), runWeekly(env)]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /^Your weekly report is ready/);
});

test("a refused email is tried again", async () => {
  const c = await customer(); await audit(c, thisWeek, 80, ["A"]);
  refuse = true; assert.equal((await runWeekly(env)).failed, 1);
  refuse = false; assert.equal((await runWeekly(env)).sent, 1);
});

test("when the full check failed, the email says so and covers the homepage", async () => {
  const c = await customer(); await audit(c, thisWeek, null, [], { status: "failed" });
  assert.equal((await runWeekly(env)).sent, 1);
  assert.match(sent[0].html, /couldn't finish this week's check/);
  assert.equal(sent[0].attachments, undefined);
});

test("a check the owner runs is followed by a report-ready email", async () => {
  const c = await customer({ weeklyAt: new Date().toISOString() });
  await auditFinished(env, await audit(c, thisWeek, 80, ["A"], { kind: "premium" }));
  assert.match(sent[0].subject, /^Your report is ready/);
  assert.equal(sent[0].attachments.length, 1);
});

test("every due site gets a fresh check each week, even after one its owner ran", async () => {
  const c = await customer(); await audit(c, new Date(Date.parse(week) - DAY / 2).toISOString(), 70, [], { kind: "premium" });
  const done = await customer({ weeklyAt: new Date().toISOString() }); await audit(done, ago(2), 70, []);
  await enqueueWeeklyAudits(env.DB);
  assert.equal((await one("SELECT COUNT(*) AS n FROM audits WHERE site_id = ? AND status = 'queued'", c.site)).n, 1);
  assert.equal((await one("SELECT COUNT(*) AS n FROM audits WHERE site_id = ? AND status = 'queued'", done.site)).n, 0);
});

test("days left, and the last report of a pass offers another one", async () => {
  const now = "2026-12-21T06:00:00.000Z", left = at => passLeft({ plan: "180day", plan_expires_at: at }, now);
  assert.deepEqual(left("2027-01-10T06:00:00.000Z"), { days: 20, until: "10 January 2027", last: false });
  assert.equal(left("2026-12-24T06:00:00.000Z").last, true);
  assert.equal(passLeft({ plan: "lifetime" }, now), null);
  const c = await customer({ days: 0.5 }); await audit(c, thisWeek, 80, []);
  await runWeekly(env);
  assert.match(sent[0].html, /<b>1 day left<\/b>[\s\S]*last Monday report[\s\S]*Get another 180 days/);
});

test("the first report has nothing to compare with", async () => {
  const c = await customer(); assert.equal((await auditReportInput(env.DB, await audit(c, thisWeek, 80, ["A"]))).progress, null);
});
