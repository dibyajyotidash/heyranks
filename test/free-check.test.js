// The free AI check has to give every visitor a real answer. Fixes from Dec 2026: ChatGPT and Gemini
// failing for a week after one bad minute, "the AI named nobody" caused by our own city filter, and prices in dollars
// for Indian visitors. Every provider is mocked; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { aiRecommendationCheck, sameBusiness, askedCity, askEngines, webRivals, claudeCost, cleanApiKey, Budget, CHECK_VERSION, fitsQuestion, rankedNames, cleanKeyword, keywordQuestion, realPlace } from "../lib/ai.js";
import { AI_PROVIDERS } from "../lib/providers.js";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-freecheck-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "freecheck.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const DB = d1(process.env);
const HOST = "heyranks.test";
const base = { ...process.env, DB, ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "", GEMINI_API_KEY: "", PERPLEXITY_API_KEY: "", FREE_AI_ENGINES: "openai,gemini,perplexity", FREE_AI_SAMPLES: "1" };
async function call(method, route, body, { env = base, ip = "1.2.3.4", cookie } = {}) {
  const [path, qs] = route.split("?");
  const req = new Request(`https://${HOST}/api/${path}${qs ? `?${qs}` : ""}`, { method, headers: { host: HOST, "content-type": "application/json", "x-real-ip": ip, ...(cookie ? { cookie } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, path);
  return { status: res.status, data: await res.json(), cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}

const PROFILE = { business_name: "Dexo Soft", business_type: "software company", city: "Bhubaneswar, Odisha", country: "India", customer_question: "Best software companies in India?" };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const claude = (content, extra = {}) => json(200, { model: "claude-test", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 10, ...extra }, content });
const text = v => [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }];
const WEB = [
  { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "software companies" } },
  { type: "web_search_tool_result", tool_use_id: "s1", content: [{ type: "web_search_result", url: "https://list.example/a", title: "List" }] },
  { type: "text", text: "- Alpha Soft | https://www.alphasoft.in/\n", citations: [{ type: "web_search_result_location", url: "https://list.example/a", title: "List", cited_text: "x" }] },
  { type: "text", text: "- Beta Labs | \n- Dexo Soft | dexosoftsolutions.com\nSome other sentence." },
];

/** Mocks every provider by URL. handlers: profile, reco, web (Claude, by kind of call), openai, gemini. */
async function mocked(handlers, fn) {
  const real = globalThis.fetch, calls = [];
  const h = { profile: () => claude(text(PROFILE)), reco: () => claude(text({ recommendations: [] })), web: () => claude(WEB, { server_tool_use: { web_search_requests: 1 } }), ...handlers };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url), body = init.body ? JSON.parse(init.body) : null;
    const kind = u.includes("anthropic") ? (body.tools ? "web" : /From this homepage, give/.test(JSON.stringify(body.messages)) ? "profile" : "reco") : u.includes("openai") ? "openai" : u.includes("googleapis") ? "gemini" : "other";
    calls.push({ kind, body, headers: init.headers });
    if (!h[kind]) throw new Error(`unexpected request to ${u}`);
    return h[kind](calls.filter(c => c.kind === kind).length);
  };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
const reco = (...names) => () => claude(text({ recommendations: names.map(([name, location]) => ({ name, website: "", location, fits: true })) }));
const chat = t => json(200, { model: "gpt-test", choices: [{ message: { content: t }, finish_reason: t ? "stop" : "length" }] });

test("askedCity: the business's city counts only when the question names it", () => {
  assert.equal(askedCity("Best dental clinics in Bhubaneswar?", "Bhubaneswar, Odisha"), "Bhubaneswar");
  assert.equal(askedCity("Best software companies in India?", "Bhubaneswar, Odisha"), "");
  assert.equal(askedCity("Best web agencies in Bangalore?", "Bengaluru"), "Bengaluru", "another spelling of the same city");
  assert.equal(askedCity("Best salon in New Delhi?", "Delhi"), "Delhi");
  assert.equal(askedCity("Which go app is best?", "Goa"), "", "whole words only");
  assert.equal(askedCity("Best tutors in Cuttack?", "Bhubaneswar and Cuttack"), "Cuttack");
  assert.equal(askedCity("Best app?", ""), "");
  assert.equal(fitsQuestion({ name: "X", location: "Cuttack", fits: true }, "Bhubaneswar and Cuttack"), true);
});

test("a national question keeps businesses from other cities (it used to say the AI named nobody)", async () => {
  await mocked({ reco: reco(["Big Soft", "Bengaluru"], ["Other Soft", "Pune"]) }, async calls => {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: "dexosoftsolutions.com" });
    assert.deepEqual(r.recommendations.map(x => x.name), ["Big Soft", "Other Soft"]);
    assert.equal(r.left_out, 0);
    assert.equal(r.city, "", "the result doesn't claim the question was about the city");
    assert.doesNotMatch(JSON.stringify(calls.find(c => c.kind === "reco").body.messages), /based outside/);
    assert.equal(calls.filter(c => c.kind === "web").length, 1, "one web search next to the answers from memory");
  });
});

test("when Claude names nobody, one web search shows who customers find, kept apart from the AI's answers", async () => {
  await mocked({}, async calls => {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: "dexosoftsolutions.com" });
    assert.deepEqual(r.web_names, [{ name: "Alpha Soft", website: "www.alphasoft.in", is_you: false }, { name: "Beta Labs", website: "", is_you: false }, { name: "Dexo Soft", website: "dexosoftsolutions.com", is_you: true }]);
    assert.deepEqual(r.web_sources, [{ url: "https://list.example/a", title: "List" }]);
    assert.equal(r.recommendations.length, 0);
    assert.equal(r.mentioned, false, "being found by a web search isn't being named by the AI");
    const web = calls.filter(c => c.kind === "web");
    assert.equal(web.length, 1);
    assert.deepEqual(web[0].body.tools, [{ type: "web_search_20260318", name: "web_search", max_uses: 1, allowed_callers: ["direct"] }]);
    assert.ok(!web[0].body.output_config.format, "citations and a JSON schema can't be combined");
  });
});

test("names nothing backs up are left out, and one business under two names is joined", async () => {
  const env = { ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "3" }, host = "dexosoftsolutions.com";
  const answers = [reco(["Alpha Soft", ""], ["Made Up One", ""], ["Steady Systems", ""]), reco(["Alpha Soft Pvt Ltd", ""], ["Steady Systems", ""]), reco(["Steady Systems", ""], ["Dexo Soft", ""])];
  await mocked({ reco: n => answers[n - 1]() }, async () => {
    const r = await aiRecommendationCheck(env, { host });
    assert.deepEqual(r.recommendations.map(x => [x.name, x.website, x.count]), [["Steady Systems", "", 3], ["Alpha Soft", "www.alphasoft.in", 2], ["Dexo Soft", "dexosoftsolutions.com", 1]]);
    assert.equal(r.unverified, 1, "Made Up One");
    assert.deepEqual(r.providers.map(p => [p.id, p.rank, p.grounded]), [["anthropic", 3, false], ["claude_web", 3, true]]);
  });
  // FREE_AI_WEB=0: the search runs only when Claude names nobody.
  await mocked({ reco: reco(["Big Soft", ""]) }, async calls => {
    const r = await aiRecommendationCheck({ ...env, FREE_AI_WEB: "0" }, { host });
    assert.ok(!calls.some(c => c.kind === "web"));
    assert.deepEqual(r.providers.map(p => p.id), ["anthropic"]);
  });
  assert.ok(sameBusiness("Apollo Hospitals", "Apollo Hospitals, Bhubaneswar", "Bhubaneswar"));
  assert.ok(sameBusiness("Smile Dental", "Smile Dental Care"));
  assert.ok(!sameBusiness("City Dental", "City Smile"));
  assert.ok(!sameBusiness("Apollo", "Apollo Clinic"), "one shared word isn't enough");
});

test("a failed web search leaves the rest of the result intact", async () => {
  const who = { brand: "Dexo Soft", host: "dexosoftsolutions.com" }, q = { question: "Q?", kind: "software company", city: "", who };
  for (const web of [
    () => json(400, { type: "error", error: { type: "invalid_request_error", message: "web search is not enabled for this organization" } }),
    () => claude([{ type: "web_search_tool_result", tool_use_id: "s", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }, ...text("- Made Up | x.com")]),
  ]) await mocked({ web }, async () => {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: who.host });
    assert.equal(r.status, "ok");
    assert.deepEqual([r.web_names, r.web_sources], [[], []]);
    const health = r.engine_health.find(e => e.id === "web_search");
    assert.equal(health.ok, false);
    assert.match(health.detail, /not enabled|unavailable/);
  });
  // Names without a page behind them are the model's own ideas, not search results.
  await mocked({ web: () => claude(text("- Made Up | madeup.com")) }, async () => assert.deepEqual((await webRivals({ ANTHROPIC_API_KEY: "k" }, q)).names, []));
  // A bare list often carries no citations: the pages the search returned are then its sources.
  await mocked({ web: () => claude([WEB[1], ...text("- Alpha Soft | alphasoft.in")]) }, async () => {
    const r = await webRivals({ ANTHROPIC_API_KEY: "k" }, q);
    assert.deepEqual([r.names.map(n => n.name), r.sources], [["Alpha Soft"], [{ url: "https://list.example/a", title: "List" }]]);
  });
  // No budget left: skipped, and not reported as a failure.
  await mocked({}, async calls => {
    const r = await webRivals({ ANTHROPIC_API_KEY: "k" }, q, new Budget(0.001));
    assert.deepEqual([r.names, r.error, r.skipped, calls.length], [[], null, true, 0]);
  });
  assert.equal(claudeCost("claude-opus-5-5", { server_tool_use: { web_search_requests: 2 } }), 0.02, "searches are priced");
});

test("an assistant's empty answer or error is reported as not asked, never as 'did not name you'", async () => {
  const openai = AI_PROVIDERS.filter(p => p.id === "openai"), q = { question: "Q?", brand: "Dexo Soft", host: "dexosoftsolutions.com" };
  await mocked({ openai: () => chat("") }, async () => {
    const [r] = await askEngines({ OPENAI_API_KEY: "k" }, q, openai);
    assert.equal(r.error, "failed");
    assert.match(r.detail, /Empty answer \(length\)/);
  });
  await mocked({ openai: () => json(401, { error: { message: "Incorrect API key provided" } }) }, async () => {
    const [r] = await askEngines({ OPENAI_API_KEY: "k" }, q, openai);
    assert.deepEqual([r.error, r.detail], ["failed", "Incorrect API key provided"]);
  });
  const slow = { id: "openai", label: "ChatGPT", configured: () => true, ask: async () => { throw Object.assign(new Error("aborted"), { name: "TimeoutError" }); } };
  assert.equal((await askEngines({}, q, [slow]))[0].error, "timeout");
});

test("keys pasted with a label are cleaned for every provider", () => {
  assert.equal(cleanApiKey(' OPENAI_API_KEY="sk-proj-abc"\n'), "sk-proj-abc");
  assert.equal(cleanApiKey("GEMINI_API_KEY=AIzaXyz"), "AIzaXyz");
  assert.equal(cleanApiKey("Bearer sk-proj-abc"), "sk-proj-abc");
  assert.equal(cleanApiKey("Authorization: Bearer pplx-1"), "pplx-1");
  assert.equal(cleanApiKey("bearerlike-key"), "bearerlike-key", "only a label before a real key is removed");
});

const addScan = (id, host, at = new Date()) => DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, 60, 7, '{}', ?)").bind(id, host, at.toISOString()).run();

test("a saved result is completed by asking only the assistants that failed, and Admin sees why they failed", async () => {
  await call("GET", "config"); // creates nothing, but makes sure the API is up
  await call("POST", "scan/ai", { scan_id: "none" }); // creates the schema
  const env = { ...base, OPENAI_API_KEY: ' OPENAI_API_KEY="sk-live"\n' };
  await addScan("a1", "dexosoftsolutions.com");
  const bad = { reco: reco(["Big Soft", "Pune"]), openai: () => json(429, { error: { message: "You exceeded your current quota" } }) };
  await mocked(bad, async calls => {
    const r = await call("POST", "scan/ai", { scan_id: "a1" }, { env });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.version, CHECK_VERSION);
    assert.equal(calls.find(c => c.kind === "openai").headers.authorization, "Bearer sk-live", "the label and quotes are removed");
    assert.equal(r.data.providers.find(p => p.id === "openai").error, "failed");
    assert.doesNotMatch(JSON.stringify(r.data), /quota|engine_health/, "the provider's reason isn't shown to visitors");
  });

  const admin = (await call("POST", "auth/signup", { name: "Test User", email: "boss@example.com", password: "boss password" })).cookie;
  await DB.prepare("UPDATE users SET role = 'admin' WHERE email = 'boss@example.com'").run();
  const engine = async () => (await call("GET", "admin/overview?days=30", null, { env, cookie: admin })).data.ai_check.engines.find(e => e.id === "openai");
  const failing = await engine();
  assert.equal(failing.failing, true);
  assert.match(failing.last_error.detail, /exceeded your current quota/);

  // Straight away: the saved result, without asking again.
  const good = { openai: () => chat("1. Dexo Soft (dexosoftsolutions.com)") };
  await addScan("a2", "dexosoftsolutions.com");
  await mocked(good, async calls => {
    assert.equal((await call("POST", "scan/ai", { scan_id: "a2" }, { env })).data.providers.find(p => p.id === "openai").error, "failed");
    assert.equal(calls.length, 0);
  });
  // Later: only ChatGPT is asked, Claude's part is kept, and the completed result is what gets saved.
  const old = JSON.parse((await DB.prepare("SELECT ai FROM free_scans WHERE id = 'a2'").first()).ai);
  old.providers.find(p => p.id === "openai").asked_at = new Date(Date.now() - 3600e3).toISOString();
  await DB.prepare("UPDATE free_scans SET ai = ?").bind(JSON.stringify(old)).run();
  await addScan("a3", "dexosoftsolutions.com", new Date(Date.now() + 1000));
  await mocked(good, async calls => {
    const r = await call("POST", "scan/ai", { scan_id: "a3" }, { env });
    assert.deepEqual(calls.map(c => c.kind), ["openai"]);
    assert.deepEqual(r.data.providers.map(p => [p.id, p.mentioned, p.error ?? null]), [["anthropic", false, null], ["claude_web", true, null], ["openai", true, null]]);
    assert.deepEqual(r.data.recommendations.map(x => x.name), ["Big Soft"]);
  });
  assert.equal((await engine()).failing, false, "a later success clears the warning");
  assert.match((await DB.prepare("SELECT ai FROM free_scans WHERE id = 'a3'").first()).ai, /"mentioned":true/);
});

test("results from the older check are asked again, not reused", async () => {
  await addScan("b1", "old.example");
  await DB.prepare("UPDATE free_scans SET ai = ?, ai_mentioned = 0 WHERE id = 'b1'").bind(JSON.stringify({ country: "India", question: "Q?", recommendations: [], providers: [] })).run();
  await addScan("b2", "old.example", new Date(Date.now() + 1000));
  await mocked({ reco: reco(["New Name", ""]) }, async () => {
    const r = await call("POST", "scan/ai", { scan_id: "b2" }, { ip: "7.7.7.7" });
    assert.deepEqual(r.data.recommendations.map(x => x.name), ["New Name"]);
  });
});

test("the CSV export has every visit, not just the latest 100, and only admins can open it", async () => {
  const day = new Date().toISOString().slice(0, 10);
  for (let k = 0; k < 250; k++) await DB.prepare("INSERT INTO visits (visitor, session_id, path, day, at) VALUES (?, ?, '/', ?, ?)")
    .bind(`u${k}`, `sess${k}`, day, new Date(Date.now() - k * 1000).toISOString()).run();
  await DB.prepare("INSERT INTO visit_events (session_id, path, kind, label, day, at) VALUES ('sess249', '/', 'event', 'whatsapp_click · from: dfy_result', ?, ?)").bind(day, new Date().toISOString()).run();
  assert.equal((await call("GET", "admin/analytics/sessions?days=30")).status, 401);
  const login = await call("POST", "auth/login", { email: "boss@example.com", password: "boss password" });
  const r = await call("GET", "admin/analytics/sessions?days=30", null, { cookie: login.cookie });
  assert.equal(r.status, 200);
  assert.equal(r.data.sessions.length, 250);
  assert.match(r.data.sessions.find(s => s.session_id === "sess249").timeline[0].label, /dfy_result/);
  assert.equal((await call("GET", "admin/analytics?days=30", null, { cookie: login.cookie })).data.sessions.length, 100, "the page itself stays light");
});

test("assistants that aren't switched on for the free check are never asked, offered or mentioned", async () => {
  const env = { ...base, OPENAI_API_KEY: "o", GEMINI_API_KEY: "g", PERPLEXITY_API_KEY: "p", FREE_AI_ENGINES: "" };
  assert.deepEqual((await call("GET", "config", null, { env })).data.ai_check, ["anthropic"]);
  await addScan("quiet", "quiet.example");
  await mocked({ reco: reco(["Big Soft", "Pune"]) }, async calls => {
    const r = await call("POST", "scan/ai", { scan_id: "quiet" }, { env, ip: "7.7.7.9" });
    assert.deepEqual(r.data.providers.map(p => p.id), ["anthropic", "claude_web"]);
    assert.ok(calls.every(c => ["profile", "reco", "web"].includes(c.kind)));
  });
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /id="engines" hidden>/, "the choice stays hidden until the server offers more than one");
  assert.doesNotMatch(readFileSync("how-it-works.html", "utf8"), /assistants you tick|the ones you tick/);
});

test("the page is told which assistants the free check can ask, never the keys", async () => {
  const { handleApi } = await import("../lib/api.js");
  const get = async env => (await handleApi(new Request("https://heyranks.test/api/config"), env, { waitUntil() {} }, "config")).json();
  const c = await get({ ANTHROPIC_API_KEY: "sk-secret-a", GEMINI_API_KEY: "secret-g", FREE_AI_ENGINES: "openai, Gemini" });
  assert.deepEqual(c.ai_check, ["anthropic", "gemini"]);
  assert.doesNotMatch(JSON.stringify(c), /secret-/);
  assert.deepEqual((await get({})).ai_check, []);
});

test("the homepage: two separate results, the done-for-you offer, and no zeros for AI tools to read as our numbers", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /AI answers that mention you/);
  assert.match(html, /Homepage health<\/small>/);
  assert.doesNotMatch(html, /id="live-[a-z]+">0</);
  for (const f of ["index.html", "pricing.html", "terms.html", "refund.html", "llms.txt", "assets/support.js"]) {
    const page = readFileSync(f, "utf8");
    if (f !== "refund.html") assert.match(page, /\{\{P180_DFY\}\}/, `${f} uses the price token`);
    assert.match(page.replace(/<[^>]+>/g, ""), /7 days/, f);
    assert.doesNotMatch(page, /₹4,999/, `${f} hard-codes the price`);
  }
});

test("a keyword becomes the question, with the business's place when the keyword names none", () => {
  const here = { city: "Bhubaneswar, Odisha", country: "India" };
  assert.equal(keywordQuestion("dentist in Pune", here), "Which businesses do you recommend for “dentist in Pune”?");
  assert.equal(keywordQuestion("teeth whitening", here), "Which businesses do you recommend for “teeth whitening” in Bhubaneswar?");
  assert.equal(keywordQuestion("dentist bhubaneswar", here), "Which businesses do you recommend for “dentist bhubaneswar”?");
  assert.equal(keywordQuestion("dentist near me", here), "Which businesses do you recommend for “dentist in Bhubaneswar”?");
  assert.equal(keywordQuestion("billing software", { city: "", country: "India" }), "Which businesses do you recommend for “billing software” in India?");
  assert.equal(keywordQuestion("Who is the best dentist in Pune?", here), "Who is the best dentist in Pune?", "a full question is asked as typed");
  assert.equal(cleanKeyword("  best\n dentist <b>“Pune”</b> "), "best dentist b Pune /b");
  assert.equal(cleanKeyword("दाँत का डॉक्टर"), "दाँत का डॉक्टर");
  assert.equal(cleanKeyword("x".repeat(300)).length, 80);
});

test("a country the AI couldn't tell is never put in the question", async () => {
  for (const s of ["Unknown", "unknown (online)", "N/A", "Not specified", "Global", "", null]) assert.equal(realPlace(s), "", String(s));
  for (const s of ["India", "Nashik", "Norway", "Oman"]) assert.equal(realPlace(s), s);
  await mocked({ profile: () => claude(text({ ...PROFILE, city: "", country: "Unknown" })), reco: reco(["Big Soft", ""]) }, async () => {
    const r = await aiRecommendationCheck({ ANTHROPIC_API_KEY: "k", FREE_AI_SAMPLES: "1" }, { host: "dexosoftsolutions.com", keyword: "seo tool" });
    assert.equal(r.question, "Which businesses do you recommend for “seo tool”?");
    assert.equal(r.country, "");
  });
});

test("the rank is for the keyword asked: every assistant gets it, and one keyword's answer is never shown for another", async () => {
  const at = new Date().toISOString();
  for (const id of ["kw-1", "kw-2"]) await DB.prepare("INSERT INTO free_scans (id, hostname, context, created_at) VALUES (?, 'keyword-test.example', '{}', ?)").bind(id, at).run();
  const env = { ...base, OPENAI_API_KEY: "o" };
  const ask = (scan_id, keyword) => call("POST", "scan/ai", { scan_id, keyword }, { env, ip: "7.7.7.7" });
  await mocked({ reco: reco(["Big Soft", "Pune"], ["Dexo Soft", "Bhubaneswar"]), openai: () => chat("1. Dexo Soft | keyword-test.example\n2. Big Soft | bigsoft.example") }, async calls => {
    const asked = () => calls.filter(c => c.kind === "openai").length;
    const a = (await ask("kw-1", "payroll software in Pune")).data;
    assert.equal(a.question, "Which businesses do you recommend for “payroll software in Pune”?");
    for (const kind of ["reco", "openai"]) assert.match(JSON.stringify(calls.find(c => c.kind === kind).body.messages), /payroll software in Pune/, kind);
    assert.deepEqual(a.providers.map(p => [p.id, p.rank]), [["anthropic", 2], ["claude_web", 3], ["openai", 1]]);
    assert.equal(asked(), 1);
    const plain = (await ask("kw-2", "")).data;
    assert.equal(plain.question, PROFILE.customer_question, "no keyword: the homepage decides the question");
    assert.equal(asked(), 2);
    assert.equal((await ask("kw-2", "Payroll Software in Pune")).data.question, a.question, "the same keyword again uses the saved answer");
    assert.equal(asked(), 2);
    const own = await ask("kw-1", "Dexo Soft reviews");
    assert.equal(own.status, 400, "your own name in the question would hand you the rank");
    assert.match(own.data.error, /without your business name/);
    assert.equal(asked(), 2);
  });
});

test("Compare: your place among the competitors comes only from measured results", () => {
  const html = readFileSync("index.html", "utf8").replace(/\r/g, "");
  assert.ok(html.indexOf('id="compare-go"') > 0 && html.indexOf('id="compare-go"') < html.indexOf('id="scan-go"'), "Compare sits before Start free analysis");
  const code = html.match(/const avgRank=[\s\S]*?\nfunction compareRanks[\s\S]*?\n}\n/)[0];
  const ranks = new Function(`${code}return compareRanks`)();
  const site = (a, b, score) => ({ ranks: { a, b, c: null }, facts: score === null ? null : { score } });
  const me = site(0, 4, 60), first = site(1, 2, 60), unnamed = site(0, 0, 95), closed = site(2, 3, null), mention = site("named", 0, 40), cut = site(3, 0, null);
  const r = ranks({ engines: ["a", "b", "c"], me, rivals: [first, unnamed, closed, mention], pool: [me, first, unnamed, closed, mention, cut] });
  assert.deepEqual([first, closed, cut, me].map(r.place), [1, 2, 3, 4], "a business the table has no room for still counts");
  assert.deepEqual([unnamed, mention].map(r.place), [null, null], "no position in a list, no rank");
  assert.equal(r.named, 4);
  assert.deepEqual([unnamed, me, first, mention].map(r.scorePlace), [1, 2, 2, 4], "equal scores share a place");
  assert.equal(r.scorePlace(closed), null, "a site we couldn't open gets no score and no place");
  assert.equal(r.scored, 4);
});

test("a rank is read only from a real list, whatever style the assistant writes it in", () => {
  const who = { brand: "Sunrise Dental", host: "sunrise.example" };
  const styles = [
    "Here are some:\n1. Clinic A | https://www.a.example/\n2. Sunrise Dental | sunrise.example\n3. Clinic C |",
    "1. **Clinic A** - a.example. Good reviews.\n   - open late\n2. **[Sunrise Dental](https://sunrise.example/x)** – family clinic [1]\n3) Clinic C: city centre",
    "- **Clinic A** (a.example)\n- Sunrise Dental Pvt Ltd\n- Clinic C",
  ];
  for (const t of styles) {
    const r = rankedNames(t, who);
    assert.equal(r.length, 3, t);
    assert.deepEqual(r.map(x => x.is_you), [false, true, false], t);
    assert.equal(r[0].name, "Clinic A"); assert.equal(r[2].name, "Clinic C");
  }
  assert.equal(rankedNames(styles[0], who)[0].website, "a.example");
  assert.deepEqual(rankedNames("Try Sunrise Dental, or Clinic A.", who), [], "no position is guessed from prose");
});

test("each assistant asked reports your position in its own list", async () => {
  const prov = (id, text) => ({ id, label: id, configured: () => true, ask: async () => ({ text, model: "m" }) });
  const q = { question: "Best dentist?", brand: "Sunrise Dental", host: "sunrise.example" };
  const [a, b, c] = await askEngines({}, q, [prov("x", "1. A Clinic | a.example\n2. Sunrise Dental | sunrise.example"), prov("y", "1. A Clinic | a.example"), prov("z", "Sunrise Dental is good.")]);
  assert.deepEqual([a.mentioned, a.rank, a.names.length], [true, 2, 2]);
  assert.deepEqual([b.mentioned, b.rank], [false, null]);
  assert.deepEqual([c.mentioned, c.rank], [true, null], "named, but in no list");
});

test("the result says plainly that AI didn't name you, and leads to one button with the price", () => {
  const html = readFileSync("index.html", "utf8").replace(/\r/g, "");
  const at = id => html.indexOf(`id="${id}"`);
  assert.ok(at("rank-line") < at("named") && at("named") < at("next-step") && at("next-step") < at("top-fixes"), "verdict, competitors, button, fixes");
  const code = html.match(/const avgRank=[\s\S]*?\nconst pct=/)[0].replace(/\nconst pct=$/, "");
  const box = { hidden: true, innerHTML: "" };
  const { rankLine, nextStep } = new Function("esc", "AI_NAME", "document", "priceHtml", `${code}return {rankLine,nextStep}`)(
    String, { anthropic: "Claude", claude_web: "Claude + web search" }, { getElementById: () => box }, () => "₹999");
  const site = (host, rank, score) => ({ host, ranks: { anthropic: rank }, facts: score === null ? null : { score } });
  const result = (rank, score, more = {}) => {
    const me = site("my.example", rank, score), rival = { ...site("a.example", 1, 50), name: "Clinic A" };
    return { want: ["ai", "gap"], read: true, engines: ["anthropic"], keyword: "dentist", me, rivals: [rival], pool: [me, rival], ...more };
  };
  const missing = result(0, 88);
  assert.match(rankLine(missing), /AI did not name you<\/em> for “dentist”.*We asked Claude\. 1 other business was named instead, first Clinic A\./);
  nextStep(missing);
  assert.equal(box.hidden, false);
  assert.match(box.innerHTML, /help AI name you/); assert.match(box.innerHTML, /scores 88\/100, but AI still didn't name you/);
  assert.equal(box.innerHTML.match(/class="btn primary"/g).length, 1); assert.match(box.innerHTML, /Get my fixes for ₹999/);
  assert.match(box.innerHTML, /No one can guarantee/);
  nextStep(result(2, 88));
  assert.doesNotMatch(box.innerHTML, /didn't name you/, "never said to a business AI did name");
  nextStep(result(null, null));
  assert.equal(box.hidden, true, "no answer and no score: nothing to sell");
  nextStep(result(0, 88, { read: false, me: { ...site("my.example", 0, null) } }));
  assert.equal(box.hidden, true, "nothing while it is still checking");
});

test("check it yourself: the exact question we asked, prefilled for ChatGPT, and nothing when there was no answer", () => {
  const html = readFileSync("index.html", "utf8").replace(/\r/g, "");
  const code = html.match(/const avgRank=[\s\S]*?\nconst pct=/)[0].replace(/\nconst pct=$/, "");
  const box = { hidden: true, innerHTML: "", querySelectorAll: () => [] };
  const escape = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const selfCheck = new Function("esc", "AI_NAME", "document", "inQuotes", `${code}return selfCheck`)(escape, {}, { getElementById: () => box }, String);
  const c = (rank, more = {}) => ({ want: ["ai"], read: true, engines: ["anthropic"], question: "Best A&B dentist in Pune?", me: { ranks: { anthropic: rank } }, ...more });
  selfCheck(c(null)); assert.equal(box.hidden, true, "AI didn't answer");
  selfCheck(c(0, { read: false })); assert.equal(box.hidden, true, "still checking");
  selfCheck(c(0));
  assert.equal(box.hidden, false);
  assert.ok(box.innerHTML.includes("https://chatgpt.com/?q=Best%20A%26B%20dentist%20in%20Pune%3F"));
  assert.match(box.innerHTML, /Best A&amp;B dentist/); assert.match(box.innerHTML, /may not match ours/);
});
