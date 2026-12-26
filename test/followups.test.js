// Emailed free check, the follow-up series, unsubscribe, and the unpaid-checkout reminder. Resend is stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-followups-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "followups.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { runFollowUps, sendCheckoutReminders, enrollLead, freeCheckEmail } = await import("../lib/core.js");

const env = { ...process.env, DB: d1(process.env), RESEND_API_KEY: "re_test", SITE_URL: "https://www.heyranks.com" };
const db = env.DB;
const HOST = "heyranks.test";
const DAY = 864e5;
const iso = ms => new Date(ms).toISOString();

// Every Resend call is recorded; `resendStatus` decides the answer.
const sent = [];
let resendStatus = 200;
globalThis.fetch = async (url, init = {}) => {
  if (String(url) !== "https://api.resend.com/emails") throw new Error(`unexpected fetch ${url}`);
  const body = JSON.parse(init.body);
  if (resendStatus !== 200) return new Response(JSON.stringify({ message: "nope" }), { status: resendStatus });
  sent.push(body);
  return new Response(JSON.stringify({ id: `em_${sent.length}` }), { status: 200 });
};

async function call(method, route, body) {
  const req = new Request(`https://${HOST}/api/${route}`, {
    method, headers: { host: HOST, origin: `https://${HOST}`, "content-type": "application/json", "x-forwarded-for": "203.0.113.9" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route.split("?")[0]);
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

const AI = { status: "ok", question: "Best dentist in Pune?", samples: 3, mentioned_in: 0, mentioned: false,
  recommendations: [{ name: "Smile <b>Care</b>", count: 3 }, { name: "Pune Dental", count: 2 }] };
const TOP = [{ label: "AI crawlers are blocked", fix: "Allow GPTBot in robots.txt.", severity: "high" }];

async function freeScan(id, hostname, ageMs = 0) {
  await db.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, ai, top_issues, created_at) VALUES (?, ?, 58, 9, '{}', ?, ?, ?)")
    .bind(id, hostname, JSON.stringify(AI), JSON.stringify(TOP), iso(Date.now() - ageMs)).run();
}

test("emailing a free check validates input, sends the saved results and starts the series", async () => {
  assert.equal((await call("POST", "lead", { email: "x@y.in", scan_id: "none" })).status, 404); // also creates the schema
  await freeScan("fs1", "dentist.example");
  await freeScan("fs-old", "old.example", 3 * DAY);
  assert.equal((await call("POST", "lead", { email: "not-an-email", scan_id: "fs1" })).status, 400);
  assert.equal((await call("POST", "lead", { email: "a@b.in", scan_id: "fs-old" })).status, 404);

  const r = await call("POST", "lead", { email: "Owner@Dentist.Example", scan_id: "fs1" });
  assert.equal(r.status, 200);
  const lead = await db.prepare("SELECT * FROM leads WHERE email = 'owner@dentist.example'").first();
  assert.equal(lead.source, "scan");
  assert.equal(lead.step, 0);
  assert.equal(lead.hostname, "dentist.example");
  assert.ok(Math.abs(Date.parse(lead.next_at) - Date.now() - 2 * DAY) < 60_000);

  const mail = sent.at(-1);
  assert.deepEqual(mail.to, ["owner@dentist.example"]);
  assert.match(mail.subject, /dentist\.example scores 58\/100/);
  assert.match(mail.html, /Allow GPTBot in robots\.txt\./);
  assert.match(mail.html, /didn't name you in any of the 3 answers/);
  assert.match(mail.html, /Smile &lt;b&gt;Care&lt;\/b&gt;/); // AI output is escaped
  assert.match(mail.html, /four short emails/);
  assert.equal(mail.reply_to, "hello@dexosoftsolutions.com");
  assert.equal(mail.headers["List-Unsubscribe"], `<https://www.heyranks.com/api/lead/unsubscribe?id=${lead.id}>`);
  assert.equal(mail.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});

test("asking again keeps the series where it is and is capped per address", async () => {
  await freeScan("fs2", "dentist2.example");
  const before = await db.prepare("SELECT * FROM leads WHERE email = 'owner@dentist.example'").first();
  await db.prepare("UPDATE leads SET step = 2 WHERE id = ?").bind(before.id).run();
  assert.equal((await call("POST", "lead", { email: "owner@dentist.example", scan_id: "fs2" })).status, 200);
  const after = await db.prepare("SELECT * FROM leads WHERE email = 'owner@dentist.example'").first();
  assert.equal(after.id, before.id);
  assert.equal(after.step, 2);
  assert.equal(after.hostname, "dentist2.example");
  assert.doesNotMatch(sent.at(-1).html, /four short emails/); // not promised again mid-series
  assert.equal((await call("POST", "lead", { email: "owner@dentist.example", scan_id: "fs2" })).status, 200);
  assert.equal((await call("POST", "lead", { email: "owner@dentist.example", scan_id: "fs2" })).status, 429); // 3 per day
  await db.prepare("UPDATE leads SET step = 0 WHERE id = ?").bind(before.id).run();
});

test("unsubscribe: GET only shows a button, POST (also from mail apps, cross-site) stops the series", async () => {
  const lead = await db.prepare("SELECT * FROM leads WHERE email = 'owner@dentist.example'").first();
  const unknown = await call("GET", "lead/unsubscribe?id=nope");
  assert.equal(unknown.status, 404);
  assert.match(unknown.data, /Link not recognised/);
  const page = await call("GET", `lead/unsubscribe?id=${lead.id}`);
  assert.equal(page.status, 200);
  assert.match(page.data, /<form method="post">/);
  assert.equal((await db.prepare("SELECT unsubscribed_at FROM leads WHERE id = ?").bind(lead.id).first()).unsubscribed_at, null);

  const req = new Request(`https://${HOST}/api/lead/unsubscribe?id=${lead.id}`, {
    method: "POST", headers: { host: HOST, origin: "https://mail.example", "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click",
  });
  const res = await handleApi(req, env, {}, "lead/unsubscribe");
  assert.equal(res.status, 200);
  const row = await db.prepare("SELECT * FROM leads WHERE id = ?").bind(lead.id).first();
  assert.ok(row.unsubscribed_at);
  assert.equal(row.next_at, null);
  assert.match((await call("GET", `lead/unsubscribe?id=${lead.id}`)).data, /You're unsubscribed/);
});

test("the series sends each follow-up when due, in order, then finishes", async () => {
  const lead = await enrollLead(db, { email: "cafe@owner.example", source: "signup", hostname: "cafe.example" });
  const backdate = days => db.prepare("UPDATE leads SET created_at = ?, next_at = ? WHERE id = ?")
    .bind(iso(Date.now() - days * DAY), iso(Date.now() - 1000), lead.id).run();
  const subjects = [];
  for (let i = 0; i < 4; i++) {
    await backdate(15);
    const r = await runFollowUps(env, { paceMs: 0 });
    assert.equal(r.follow_ups_sent, 1);
    const mail = sent.at(-1);
    assert.deepEqual(mail.to, ["cafe@owner.example"]);
    assert.match(mail.html, /Unsubscribe<\/a>/);
    subjects.push(mail.subject);
  }
  assert.match(subjects[0], /Why AI assistants skip/);
  assert.match(subjects[1], /Google Business Profile/);
  assert.match(subjects[2], /cafe\.example/);
  assert.match(subjects[3], /Last email/);
  assert.match(sent.at(-2).html, /utm_campaign=follow_up_3/);
  const done = await db.prepare("SELECT step, next_at FROM leads WHERE id = ?").bind(lead.id).first();
  assert.equal(done.step, 4);
  assert.equal(done.next_at, null);
  assert.equal((await runFollowUps(env, { paceMs: 0 })).follow_ups_sent, 0);
});

test("next follow-up is scheduled from the join date, not the send date", async () => {
  const lead = await enrollLead(db, { email: "timing@owner.example", source: "scan", hostname: "t.example" });
  const joined = Date.now() - 2 * DAY - 1000;
  await db.prepare("UPDATE leads SET created_at = ?, next_at = ? WHERE id = ?").bind(iso(joined), iso(joined + 2 * DAY), lead.id).run();
  await runFollowUps(env, { paceMs: 0 });
  const row = await db.prepare("SELECT step, next_at FROM leads WHERE id = ?").bind(lead.id).first();
  assert.equal(row.step, 1);
  assert.equal(Date.parse(row.next_at), joined + 5 * DAY);
});

test("the series stops for paying customers and for addresses Resend rejects; a rate limit just pauses it", async () => {
  const now = new Date().toISOString();
  await db.prepare(`INSERT INTO users (id, email, plan, plan_expires_at, created_at, updated_at) VALUES ('u-paid', 'paid@owner.example', '180day', ?, ?, ?)`)
    .bind(iso(Date.now() + 100 * DAY), now, now).run();
  const paid = await enrollLead(db, { email: "paid@owner.example", source: "signup" });
  const bad = await enrollLead(db, { email: "bounce@owner.example", source: "scan" });
  const slow = await enrollLead(db, { email: "later@owner.example", source: "scan" });
  for (const l of [paid, bad, slow]) await db.prepare("UPDATE leads SET next_at = ? WHERE id = ?").bind(iso(Date.now() - 1000), l.id).run();
  await db.prepare("UPDATE leads SET next_at = ? WHERE id = ?").bind(iso(Date.now() + DAY), slow.id).run();

  const count = sent.length;
  resendStatus = 422;
  const r = await runFollowUps(env, { paceMs: 0 });
  assert.equal(r.follow_ups_sent, 0);
  assert.equal(r.follow_ups_stopped, 2); // paid: finished without an email; bounce: rejected
  assert.equal((await db.prepare("SELECT next_at FROM leads WHERE id = ?").bind(paid.id).first()).next_at, null);
  assert.equal((await db.prepare("SELECT next_at FROM leads WHERE id = ?").bind(bad.id).first()).next_at, null);

  await db.prepare("UPDATE leads SET next_at = ? WHERE id = ?").bind(iso(Date.now() - 1000), slow.id).run();
  resendStatus = 429;
  assert.equal((await runFollowUps(env, { paceMs: 0 })).follow_ups_sent, 0);
  assert.ok((await db.prepare("SELECT next_at FROM leads WHERE id = ?").bind(slow.id).first()).next_at); // still due
  resendStatus = 200;
  assert.equal(sent.length, count);
});

test("one reminder for an unpaid checkout; none after paying, for demo users, or twice", async () => {
  const t = Date.now(), now = iso(t);
  const user = (id, email, role = "user") => db.prepare(`INSERT INTO users (id, email, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).bind(id, email, role, now, now).run();
  const pay = (userId, email, status, ageMs) => db.prepare(`INSERT INTO payments (id, user_id, email, provider, provider_ref, plan, amount, currency, status, created_at)
    VALUES (?, ?, ?, 'cashfree', ?, '180day', 84900, 'INR', ?, ?)`).bind(crypto.randomUUID(), userId, email, crypto.randomUUID(), status, iso(t - ageMs)).run();
  await user("u-abandon", "abandon@owner.example");
  await pay("u-abandon", "abandon@owner.example", "pending", DAY);
  await user("u-recent", "recent@owner.example");
  await pay("u-recent", "recent@owner.example", "pending", 30 * 60_000); // too soon: may still be paying
  await user("u-retried", "retried@owner.example");
  await pay("u-retried", "retried@owner.example", "failed", DAY);
  await pay("u-retried", "retried@owner.example", "paid", DAY / 2);
  await user("u-demo", "demo@owner.example", "demo");
  await pay("u-demo", "demo@owner.example", "failed", DAY);

  // An unpaid "we do it for you" order isn't about the pass, so it gets no "finish buying the pass" email.
  await user("u-dfy", "dfy@owner.example");
  await pay("u-dfy", "dfy@owner.example", "failed", DAY);
  await db.prepare("UPDATE payments SET plan = 'dfy' WHERE user_id = 'u-dfy'").run();

  const count = sent.length;
  assert.equal((await sendCheckoutReminders(env)).checkout_reminders, 1);
  assert.deepEqual(sent.at(-1).to, ["abandon@owner.example"]);
  assert.match(sent.at(-1).html, /dashboard\?plan=180day/);
  assert.equal(sent.length, count + 1);
  assert.equal((await sendCheckoutReminders(env)).checkout_reminders, 0);
});

test("the emailed check works without AI results or fixes", () => {
  const m = freeCheckEmail(env, { id: "l1", step: 0, next_at: iso(Date.now()), hostname: "blocked.example" },
    { hostname: "blocked.example", score: null, issues: null, ai: null, top_issues: null });
  assert.match(m.subject, /Your free AI check for blocked\.example/);
  assert.doesNotMatch(m.html, /homepage health/);
  assert.match(m.html, /signup\?website=blocked\.example&amp;utm_source=heyranks/);
});

test("replies to any email reach the team, unless the email sets its own reply address", async () => {
  const { sendEmail } = await import("../lib/core.js");
  const env = { RESEND_API_KEY: "re_test" };
  await sendEmail("a@example.com", "Log in", "<p>Hi</p>", env);
  await sendEmail("team@example.com", "Contact form", "<p>Hi</p>", env, { reply_to: "customer@example.com" });
  assert.deepEqual(sent.slice(-2).map(m => m.reply_to), ["hello@dexosoftsolutions.com", "customer@example.com"]);
});
