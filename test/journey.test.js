// Dashboard journey (lib/journey.js) and the daily up-check (lib/uptime.js). No network: fetch is passed in.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-journey-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "j.db").replace(/\\/g, "/")}`;
const { d1 } = await import("../lib/db.js");
const { ensureSchema } = await import("../lib/schema.js");
const J = await import("../lib/journey.js");
const { checkUp, runUptimeChecks, downReason, lostSince } = await import("../lib/uptime.js");

const DAY = 864e5;
const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const iso = t => new Date(t).toISOString();
const db = d1(process.env);

before(() => ensureSchema(db));

// ─── plan window ──────────────────────────────────────────────────────────────

test("plan day: one 180-day pass, back-to-back passes, lifetime, free and expired", () => {
  const site = { created_at: "2026-10-01T00:00:00.000Z" };
  const one = J.journeyWindow({ plan: "180day", plan_expires_at: iso(NOW + 153 * DAY) }, site, NOW);
  assert.equal(one.plan, "180day");
  assert.equal(one.total, 180);
  assert.equal(one.day, 28, "27 days in → day 28");

  // Renewed on day 170: the new 180 days stack on the old end, and the count carries on.
  const stacked = J.journeyWindow({ plan: "180day", plan_expires_at: iso(NOW + 190 * DAY) }, site, NOW);
  assert.equal(stacked.total, 360);
  assert.equal(stacked.day, 171);

  const life = J.journeyWindow({ plan: "lifetime" }, site, NOW);
  assert.equal(life.total, null);
  assert.equal(life.day, 62);

  assert.equal(J.journeyWindow({ plan: "free" }, site, NOW).plan, "free");
  assert.equal(J.journeyWindow({ plan: "180day", plan_expires_at: iso(NOW - DAY) }, site, NOW).plan, "free", "an expired pass is Free");
});

test("checkpoints: six for a 180-day pass, each with the last audit inside it", () => {
  const win = J.journeyWindow({ plan: "180day", plan_expires_at: iso(NOW + 130 * DAY) }, {}, NOW); // day 51
  const start = Date.parse(win.start);
  const audits = [
    { id: "a1", score: 50, finished_at: iso(start + 2 * DAY), score_version: 2 },
    { id: "a2", score: 58, finished_at: iso(start + 20 * DAY), score_version: 2 },
    { id: "a3", score: 66, finished_at: iso(start + 40 * DAY), score_version: 2 },
  ];
  const cps = J.checkpoints(win, audits, NOW);
  assert.equal(cps.length, 6);
  assert.deepEqual(cps.map(c => c.status), ["done", "current", "upcoming", "upcoming", "upcoming", "upcoming"]);
  assert.deepEqual(cps.map(c => c.day), [1, 31, 61, 91, 121, 151]);
  assert.equal(cps[0].audit_id, "a2", "the month's last audit");
  assert.equal(cps[0].audits, 2);
  assert.equal(cps[1].score, 66);
  assert.equal(cps[1].change, 8);
  assert.equal(cps[2].score, null);

  // A new scoring method in between: no change is shown across it.
  const mixed = J.checkpoints(win, [{ ...audits[0], score_version: 1 }, audits[2]], NOW);
  assert.equal(mixed[1].change, null);
  assert.deepEqual(J.checkpoints({ plan: "free" }, audits, NOW), []);
});

test("next cron run is the next 06:00 UTC", () => {
  assert.equal(J.nextCronRun(Date.parse("2026-12-01T05:00:00Z")), "2026-12-01T06:00:00.000Z");
  assert.equal(J.nextCronRun(Date.parse("2026-12-01T06:00:00Z")), "2026-12-02T06:00:00.000Z");
  assert.equal(J.nextCronRun(Date.parse("2026-12-31T23:00:00Z")), "2027-01-01T06:00:00.000Z");
});

// ─── tasks ────────────────────────────────────────────────────────────────────

test("task labels: where the work happens, and short times", () => {
  assert.equal(J.whereLabel("email", "DNS access"), "Domain settings");
  assert.equal(J.whereLabel("security", "Developer or hosting panel"), "Hosting settings");
  assert.equal(J.whereLabel("onpage", "Website editor or developer"), "On your website");
  assert.equal(J.whereLabel("competitors", ""), "Outside your website");
  assert.equal(J.shortTime("15–30 minutes"), "~15–30 min");
  assert.equal(J.shortTime("1–3 hours"), "~1–3 h");
  assert.equal(J.shortTime(null), null);
});

test("audit tasks: analyst priorities first, then the roadmap, then severity; ignored and info left out", () => {
  const row = (fingerprint, check_id, category, severity) => ({ id: fingerprint, fingerprint, check_id, category, severity, title: `T ${fingerprint}`, subject: null, data: JSON.stringify({ items: [{ url: "https://x.com/a" }] }) });
  const findings = [
    row("dmarc_missing", "dmarc_missing", "email", "high"),
    row("broken_links", "broken_links", "technical", "high"),
    row("meta_desc_missing", "meta_desc_missing", "onpage", "medium"),
    row("orphan_pages", "orphan_pages", "technical", "low"),
    row("some_info", "some_info", "technical", "info"),
  ];
  const summary = {
    top_priorities: [{ fingerprint: "meta_desc_missing", why_first: "Every page lacks one." }],
    roadmap: [{ week: 1, tasks: [{ fingerprint: "broken_links", outcome: "Crawlable." }] }, { week: 2, tasks: [] }],
  };
  const statuses = [{ fingerprint: "orphan_pages", status: "ignored" }, { fingerprint: "broken_links", status: "done", verified_at: "2026-11-30T00:00:00Z", verified_result: JSON.stringify({ passing: true }) }];
  const tasks = J.auditTasks({ summary, findings, statuses, ctx: { host: "x.com", org: "x.com", origin: "https://x.com" } });
  assert.deepEqual(tasks.map(t => t.fingerprint), ["meta_desc_missing", "broken_links", "dmarc_missing"]);
  assert.equal(tasks[0].why, "Every page lacks one.");
  assert.equal(tasks[1].progress, "done");
  assert.equal(tasks[1].verified.passing, true);
  assert.deepEqual(tasks[1].affected, ["https://x.com/a"]);
  assert.equal(tasks[2].progress, "open");
});

test("scan tasks: worst first, with the copy-paste fix", () => {
  const scan = { issues: JSON.stringify([{ id: "og", label: "Social preview", w: 5, fix: "Add og tags" }, { id: "spf", label: "SPF record", w: 15, fix: "Add SPF" }]), details: null };
  const t = J.scanTasks(scan, "x.com");
  assert.deepEqual(t.map(x => x.fingerprint), ["scan:spf", "scan:og"]);
  assert.equal(t[0].where, "Domain settings");
  assert.equal(t[0].severity, "high");
  assert.deepEqual(J.scanTasks(null, "x.com"), []);
});

// ─── AI rings ─────────────────────────────────────────────────────────────────

test("'AI knows you' doesn't count answers that say they don't know", () => {
  assert.equal(J.knowsBrand("FutureGain is an Indian AI-powered stock research platform offering swing-trade ideas."), true);
  for (const no of [
    "I don't have specific information about FutureGain (futuregain.in). It may be a small company.",
    "I'm not familiar with Example Dental. You could check their website for details about services.",
    "There is no reliable information about this business in the sources I was trained on, sorry.",
    "Short.",
  ]) assert.equal(J.knowsBrand(no), false, no);
});

test("AI rings from an audit, and from the free check", () => {
  const mod = { status: "ok", fetched_at: "2026-11-30T00:00:00Z", data: {
    providers: [{ provider: "anthropic", label: "Claude", answered: 4, mentioned: 1 }, { provider: "openai", label: "ChatGPT (OpenAI API)", answered: 4, mentioned: 0 }],
    results: [
      { provider: "anthropic", brand_question: true, answer: "Example Dental is a family dental clinic in Bhubaneswar offering implants." },
      { provider: "openai", brand_question: true, answer: "I don't have information about Example Dental (example.com) in my training data." },
    ],
    questions: [{ question: "Best dentist?", brand_question: false, answered: 2, mentions: 1, competitors_mentioned: ["rival.com"] }, { question: "What do you know", brand_question: true, answered: 2 }],
  } };
  const ai = J.aiFromAudit(mod);
  assert.deepEqual([ai.knows.yes, ai.knows.of], [1, 2]);
  assert.deepEqual(ai.knows.providers.map(p => p.label), ["AI assistant", "AI assistant 2"]);
  assert.deepEqual([ai.recommends.yes, ai.recommends.of, ai.recommends.named_in, ai.recommends.answers], [1, 2, 1, 8]);
  assert.equal(ai.questions.length, 1, "the brand question isn't a recommendation question");
  assert.equal(J.aiFromAudit({ status: "unavailable", message: "Not switched on." }).knows, null);

  const free = J.aiFromFreeCheck({ created_at: "2026-11-29T00:00:00Z", ai: JSON.stringify({ status: "ok", samples: 3, mentioned_in: 0, question: "Best cinema app in India?", recommendations: [{ name: "Rival", is_you: false }] }) });
  assert.deepEqual([free.recommends.yes, free.recommends.of, free.recommends.answers], [0, 1, 3]);
  assert.equal(free.knows, null);
  assert.equal(J.aiFromFreeCheck({ ai: JSON.stringify({ status: "error" }) }), null);
});

// ─── work log ─────────────────────────────────────────────────────────────────

test("work log: what's next first, then real work newest first", () => {
  const win = { plan: "180day" };
  const feed = J.buildFeed({
    win, now: NOW,
    audits: [{ id: "a1", kind: "weekly", score: 64, created_at: "2026-11-28T06:00:00.000Z", finished_at: "2026-11-28T06:04:00.000Z", pages: 12,
      counts: JSON.stringify({ critical: 0, high: 2, medium: 3, low: 1, info: 4 }), resolved: 2, new_count: 1,
      ai_status: "ok", ai_reused: 0, ai_providers: JSON.stringify([{ label: "Claude", answered: 4, mentioned: 1 }, { label: "ChatGPT (OpenAI API)", answered: 4, mentioned: 0 }]) }],
    scans: [{ kind: "weekly", score: 70, created_at: "2026-11-30T06:00:00.000Z", v: 2 }, { kind: "first", score: 62, created_at: "2026-11-23T06:00:00.000Z", v: 2 }],
    statuses: [{ title: "Broken links", status: "done", verified_at: "2026-11-29T00:00:00Z", verified_result: JSON.stringify({ passing: true }) },
      { title: "No DMARC", status: "done", updated_at: "2026-11-27T00:00:00Z" }, { title: "Ignored one", status: "ignored", updated_at: "2026-11-27T00:00:00Z" }],
    uptime: { latest: { up: 1, status: 200, ms: 420, checked_at: "2026-12-01T06:00:10.000Z" }, days: 9, down: 1 },
  });
  assert.deepEqual(feed.slice(0, 2).map(f => [f.state, f.title]), [["next", "Next weekly full audit"], ["next", "Next daily site check"]]);
  assert.equal(feed[0].at, "2026-12-05T06:00:00.000Z", "the first daily run 6 days after the last audit was created");
  const titles = feed.slice(2).map(f => f.title);
  assert.deepEqual(titles, ["Daily site check", "Weekly homepage scan", "Checked your fix: Broken links", "Weekly full audit", "AI answers check", "You marked a fix done: No DMARC", "First homepage scan"]);
  const text = Object.fromEntries(feed.map(f => [f.title, f.text]));
  assert.equal(text["Daily site check"], "9 days checked. Latest: your site is up (answered in 0.4 s). It was down on 1 day.");
  assert.equal(text["Weekly homepage scan"], "Homepage score 70/100 (+8).");
  assert.equal(text["Weekly full audit"], "Score 64/100. 12 pages checked, 6 problems open. 2 fixed and 1 new since the previous audit.");
  assert.equal(text["AI answers check"], "Asked 2 AI assistants your customers' questions: you were named in 1 of 8 answers.");
  assert.equal(feed.find(f => f.title === "Weekly full audit").href, "/report?audit=a1");

  const same = J.buildFeed({ win, now: NOW, audits: [{ id: "a2", kind: "premium", score: 64, created_at: iso(NOW), finished_at: iso(NOW), pages: 1, counts: "{}", resolved: 0, new_count: 0 }] });
  assert.equal(same.find(f => f.title === "Full audit").text, "Score 64/100. 1 page checked, 0 problems open. No change since the previous audit.");

  const running = J.buildFeed({ win, now: NOW, current: { status: "running", stage: "crawl", pages_crawled: 7, page_limit: 50, created_at: iso(NOW) } });
  assert.equal(running[0].title, "Full audit running now");
  assert.match(running[0].text, /^Crawling your pages \(7 of up to 50 pages\)/);

  const down = J.buildFeed({ win, now: NOW, uptime: { latest: { up: 0, status: null, error: "timeout", checked_at: iso(NOW) }, days: 3, down: 1 } });
  assert.equal(down.find(f => f.title === "Daily site check").state, "warn");
  assert.match(down.find(f => f.title === "Daily site check").text, /didn't answer within 10 seconds/);

  const free = J.buildFeed({ win: { plan: "free" }, now: NOW, scans: [{ kind: "first", score: 50, created_at: iso(NOW), v: 2 }] });
  assert.deepEqual(free.map(f => f.title), ["First homepage scan"], "Free plans get no up-check or weekly audit");
});

test("assistant grid: each verdict carries its question, answer and model; skipped assistants say why", () => {
  const mod = { status: "ok", data: {
    providers: [{ provider: "anthropic", label: "Claude", model: "claude-x", answered: 2, mentioned: 1 }],
    results: [
      { provider: "anthropic", brand_question: false, question: "Best dentist?", answer: "Try Rival Clinic.", brand_mentioned: false, asked_at: "2026-11-30T06:01:00Z" },
      { provider: "anthropic", brand_question: false, question: "Implants?", answer: "Example Dental does implants.", brand_mentioned: true, asked_at: "2026-11-30T06:02:00Z" },
      { provider: "anthropic", brand_question: true, question: "What do you know about Example Dental?", answer: "Example Dental is a family clinic in Bhubaneswar with implants.", asked_at: "2026-11-30T06:03:00Z" },
    ],
    alternatives: [{ name: "Rival Clinic", website: "", reason: "Named first.", answers: 1, named_by: ["Claude"] }],
  } };
  const ai = J.aiFromAudit(mod);
  const claude = ai.matrix.find(r => r.label === "AI assistant");
  assert.deepEqual(["model" in claude, claude.without.state, claude.without.named_in, claude.without.answers], [false, "recommended", 1, 2]);
  assert.equal(claude.without.question, "Implants?", "the sample shown is an answer that named you");
  assert.equal(claude.with.state, "knows");
  assert.match(claude.with.answer, /family clinic/);
  const gpt = ai.matrix.find(r => r.label === "AI assistant 2");
  assert.deepEqual([gpt.without.state, gpt.without.why], ["not_checked", "Not switched on in HeyRanks yet."]);
  assert.deepEqual(ai.matrix.map(r => r.label), ["AI assistant", "AI assistant 2", "AI assistant 3", "AI assistant 4"]);
  assert.equal(ai.alternatives[0].name, "Rival Clinic");
  assert.equal(J.aiFromAudit({ status: "ok", data: { providers: [], results: [] } }).alternatives, null, "an older AI check: no list yet, not an empty one");

  const free = J.aiFromFreeCheck({ created_at: "2026-11-29T00:00:00Z", ai: JSON.stringify({ status: "ok", samples: 3, mentioned_in: 1, question: "Best cinema app?", model: "claude-y",
    recommendations: [{ name: "Rival", website: "https://www.rival.in/", count: 3 }, { name: "Us", is_you: true, count: 1 }], answers: [[{ name: "Rival" }, { name: "Us" }]] }) });
  assert.deepEqual(free.alternatives, [{ name: "Rival", website: "rival.in", reason: "", answers: 3, named_by: ["AI assistant"] }]);
  assert.equal(free.matrix[0].without.answer, "First answer, in order: Rival, Us.");
  assert.equal(free.matrix[0].with.state, "not_checked");
});

test("work log: plan days, why each item matters, and month milestones", () => {
  const win = J.journeyWindow({ plan: "180day", plan_expires_at: iso(NOW + 130 * DAY) }, {}, NOW); // day 51
  const start = Date.parse(win.start);
  const cps = J.checkpoints(win, [{ id: "a1", score: 60, finished_at: iso(start + 25 * DAY) }, { id: "a2", score: 66, finished_at: iso(start + 45 * DAY) }], NOW);
  const feed = J.buildFeed({ win, cps, now: NOW, scans: [{ kind: "weekly", score: 70, created_at: iso(start + 44 * DAY), v: 2 }] });
  const by = t => feed.find(f => f.title === t);
  assert.ok(feed.every(f => f.helps), "every item says why it matters");
  assert.equal(by("Month 2 wraps up").state, "next");
  assert.equal(by("Month 2 wraps up").day, 61);
  assert.equal(by("Month 1 wrapped up").text, "Ended at 60/100, from 1 full audit.");
  assert.equal(by("Month 1 wrapped up").href, "/report?audit=a1");
  assert.equal(by("Weekly homepage scan").day, 45);
  assert.equal(by("Your 180 days started").day, 1);
  assert.equal(feed.at(-1).title, "Your 180 days started", "oldest last");
  assert.ok(J.buildFeed({ win: { plan: "free" }, now: NOW, scans: [{ kind: "first", score: 50, created_at: iso(NOW) }] }).every(f => f.day === null), "Free plans have no plan days");
});

// ─── daily up-check ───────────────────────────────────────────────────────────

// A fake web for the up-check: `home` answers the homepage in order (a number is an HTTP status, a string a
// network error); robots.txt and llms.txt answer from `extra` (default: no robots.txt, no llms.txt).
const HOME_HTML = `<html><head><script type="application/ld+json">{"@type":"Dentist"}</script></head></html>`;
const answer = (home, extra = {}) => {
  const calls = [];
  const fetchImpl = async url => {
    calls.push(url);
    const path = new URL(url).pathname;
    const r = path === "/robots.txt" ? extra.robots ?? 404 : path === "/llms.txt" ? extra.llms ?? 404 : home.shift();
    if (typeof r === "object") return { status: 200, ok: true, text: r.text, finalUrl: url };
    if (typeof r === "number") return { status: r, ok: r < 400, text: r < 400 ? extra.html ?? HOME_HTML : "", finalUrl: url };
    return { status: 0, ok: false, error: r, text: "" };
  };
  return { fetchImpl, calls, homeCalls: () => calls.filter(u => !/robots\.txt|llms\.txt/.test(u)).length, wait: async () => {} };
};

test("up-check: any answer below 500 is up, failures are retried once", async () => {
  assert.equal((await checkUp("x.com", answer([200]))).up, true);
  assert.equal((await checkUp("x.com", answer([403]))).up, true, "bot protection means the site is there");
  const blip = answer([503, 200]);
  assert.equal((await checkUp("x.com", blip)).up, true);
  assert.equal(blip.homeCalls(), 2);
  const down = await checkUp("x.com", answer([503, 502]));
  assert.deepEqual([down.up, down.status, down.error, down.details], [false, 502, "http-502", null]);
  const plain = answer(["tls", 200]);
  const p = await checkUp("x.com", plain);
  assert.equal(p.up, true);
  assert.deepEqual(plain.calls.slice(0, 2), ["https://x.com/", "http://x.com/"], "an HTTP-only site is still up");
  assert.equal(plain.calls[2], "http://x.com/robots.txt", "the extra files come from the same origin");
  const dns = await checkUp("x.com", answer(["dns", "dns"]));
  assert.deepEqual([dns.up, dns.error], [false, "dns"]);
  assert.match(downReason("dns", null), /didn't resolve/);
  assert.match(downReason("http-503", 503), /HTTP 503/);
});

test("up-check: what AI assistants need — speed, AI crawlers, llms.txt, business details", async () => {
  const good = await checkUp("x.com", answer([200], { robots: { text: "User-agent: *\nAllow: /" }, llms: { text: "# X\n> A clinic." } }));
  assert.deepEqual([good.details.schema, good.details.bots_blocked, good.details.llms], [true, [], true]);
  assert.equal(typeof good.details.ms, "number");
  const bad = await checkUp("x.com", answer([200], { html: "<html><body>Hi</body></html>", robots: { text: "User-agent: OAI-SearchBot\nDisallow: /\n\nUser-agent: GPTBot\nDisallow: /" }, llms: { text: "<!doctype html><html>Not found</html>" } }));
  assert.deepEqual([bad.details.schema, bad.details.bots_blocked, bad.details.llms], [false, ["OAI-SearchBot"], false], "a blocked training crawler (GPTBot) isn't a fault; an HTML page at /llms.txt isn't an llms.txt");
  const unknown = await checkUp("x.com", answer([403], { robots: "timeout", llms: 503 }));
  assert.deepEqual([unknown.details.schema, unknown.details.bots_blocked, unknown.details.llms], [null, null, null], "couldn't tell isn't the same as missing");

  assert.deepEqual(lostSince({ llms: true, schema: true, bots_blocked: [] }, { llms: false, schema: true, bots_blocked: ["OAI-SearchBot"] }).length, 2);
  assert.deepEqual(lostSince({ bots_blocked: ["OAI-SearchBot"] }, { bots_blocked: ["OAI-SearchBot", "Claude-SearchBot"] }), [], "a crawler older checks didn't look at isn't newly blocked");
  assert.deepEqual(lostSince({ llms: true, schema: true, bots_blocked: [] }, { llms: null, schema: null, bots_blocked: null }), [], "unknowns never count as lost");
  assert.deepEqual(lostSince(null, { llms: false }), []);
});

test("daily up-check: paying sites once a day, an alert only when the state changes", async () => {
  const add = async (email, plan, role = "user") => {
    const id = crypto.randomUUID(), sid = crypto.randomUUID(), t = iso(NOW - 30 * DAY);
    await db.prepare("INSERT INTO users (id, email, plan, plan_expires_at, role, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, email, plan, plan === "180day" ? iso(NOW + 100 * DAY) : null, role, t, t).run();
    await db.prepare("INSERT INTO sites (id, user_id, hostname, created_at) VALUES (?, ?, ?, ?)").bind(sid, id, `${email.split("@")[0]}.com`, t).run();
    return sid;
  };
  const paid = await add("paid@example.com", "180day");
  await add("free@example.com", "free");
  await add("demo@example.com", "lifetime", "demo");

  const alerts = [];
  const LIVE = { llms: { text: "# Paid\n> A shop." } };
  const run = async (day, home, extra = LIVE) => {
    const a = answer(home, extra);
    const r = await runUptimeChecks(db, { now: new Date(NOW + day * DAY), fetchImpl: a.fetchImpl, wait: a.wait,
      notify: async (site, c, change, lost) => alerts.push([site.hostname, change, ...(lost?.length ? [lost.length] : [])]) });
    return { ...r, calls: a.calls.length };
  };
  const d0 = await run(0, [200]);
  assert.equal(d0.uptime_checked, 1, "only the paying site; Free and demo accounts are skipped");
  assert.equal((await run(0, [200])).calls, 0, "already checked today");
  await run(1, [503, 503]);
  await run(2, ["timeout", "timeout"]);
  await run(3, [200]);
  await run(4, [200], {});        // llms.txt gone
  await run(5, [200], {});        // still gone: no second alert
  assert.deepEqual(alerts, [["paid.com", "down"], ["paid.com", "up"], ["paid.com", "lost", 1]], "down, back up, then a fix that went missing; each once");
  const rows = (await db.prepare("SELECT day, up, error, details FROM uptime_checks WHERE site_id = ? ORDER BY day").bind(paid).all()).results;
  assert.deepEqual(rows.map(r => [r.up, r.error]), [[1, null], [0, "http-503"], [0, "timeout"], [1, null], [1, null], [1, null]]);
  assert.equal(JSON.parse(rows[0].details).llms, true);
  assert.equal(rows[1].details, null, "nothing to record while the site is down");
});

test("journey for a Free account: homepage-scan tasks, no plan checkpoints", async () => {
  const site = await db.prepare("SELECT s.*, u.id AS uid FROM sites s JOIN users u ON u.id = s.user_id WHERE u.email = 'free@example.com'").first();
  const user = await db.prepare("SELECT * FROM users WHERE id = ?").bind(site.uid).first();
  await db.prepare("INSERT INTO scans (id, site_id, user_id, kind, score, checks_count, issues_count, passed, issues, created_at) VALUES (?, ?, ?, 'first', 60, 10, 2, '[]', ?, ?)")
    .bind(crypto.randomUUID(), site.id, user.id, JSON.stringify([{ id: "llms", label: "No llms.txt", w: 5, fix: "Add one" }, { id: "dmarc", label: "No DMARC", w: 15, fix: "Add DMARC" }]), iso(NOW - DAY)).run();
  const j = await J.loadJourney(db, user, site, NOW);
  assert.equal(j.journey.plan, "free");
  assert.deepEqual(j.checkpoints, []);
  assert.equal(j.tasks.source, "scan");
  assert.deepEqual(j.tasks.next.map(t => t.fingerprint), ["scan:dmarc", "scan:llms"]);
  assert.deepEqual(j.rings.progress, { kind: "checks", done: 8, total: 10 });
  assert.equal(j.rings.health.score, 60);
  assert.equal(j.rings.knows, null);
  assert.deepEqual(j.feed.map(f => f.title), ["First homepage scan"]);
});

test("the next weekly report: Monday's run for a real plan, and never promised to an account without one", () => {
  const thu = Date.parse("2026-12-31T08:40:00Z"), site = { status: "active", last_weekly_at: "2026-12-28T06:03:00.000Z" };
  const life = { plan: "lifetime" }, pass = end => ({ plan: "180day", plan_expires_at: end });
  assert.deepEqual(J.weeklyStatus(life, site, thu), { state: "on", next: "2027-01-04T06:00:00.000Z" });
  // This week's report hasn't gone out yet: the next daily run sends it.
  assert.equal(J.weeklyStatus(life, { ...site, last_weekly_at: "2026-12-21T06:03:00.000Z" }, thu).next, "2027-01-01T06:00:00.000Z");
  assert.equal(J.weeklyStatus(pass("2027-03-01T00:00:00.000Z"), site, thu).state, "on");
  assert.deepEqual(J.weeklyStatus(pass("2027-01-02T00:00:00.000Z"), site, thu), { state: "ending", next: null });
  assert.equal(J.weeklyStatus(life, { ...site, status: "paused" }, thu).state, "paused");
  assert.equal(J.weeklyStatus({ plan: "free", role: "admin" }, site, thu).state, "free");
});

test("since you started: like with like only, worse shown as worse, marked fixes not counted", () => {
  const audit = (id, score, day, v = 4) => ({ id, score, finished_at: iso(NOW + day * DAY), score_version: v });
  const ans = (provider, question, brand_mentioned, more = {}) => ({ provider, provider_label: provider, question, brand_mentioned, ...more });
  const ai = (day, results) => ({ fetched_at: iso(NOW + day * DAY), data: { results } });
  assert.equal(J.sinceStart({ audits: [] }), null);

  const one = J.sinceStart({ audits: [audit("a", 60, 0)], firstAi: ai(0, []) });
  assert.equal(one.waiting, true); assert.deepEqual(one.score, { before: 60, after: null }); assert.equal(one.ai, null);

  const first = ai(0, [ans("Claude", "q1", true), ans("Claude", "q2", false), ans("Gemini", "q1", false), ans("Claude", "about you", true, { brand_question: true })]);
  const last = ai(30, [ans("Claude", "q1", false), ans("Claude", "new question", true), ans("Gemini", "q1", false, { error: "No answer this time." }), ans("ChatGPT", "q1", true)]);
  const r = J.sinceStart({ audits: [audit("a", 60, 0), audit("b", 55, 30)], firstAi: first, lastAi: last, done: [{ how: "audit" }, { how: "verified" }, { how: "marked" }] });
  assert.deepEqual(r.score, { before: 60, after: 55 });
  assert.deepEqual([r.ai.answers, r.ai.before, r.ai.after], [1, 1, 0], "only Claude's q1 was asked and answered both times");
  assert.equal(r.confirmed, 2);

  const reused = J.sinceStart({ audits: [audit("a", 60, 0, 3), audit("b", 90, 7)], firstAi: first, lastAi: first });
  assert.equal(reused.ai, null, "the same answers aren't a second measurement"); assert.equal(reused.ai_waiting, true);
  assert.equal(reused.score, null, "another scoring method isn't comparable");
});
