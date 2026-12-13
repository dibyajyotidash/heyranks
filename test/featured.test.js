// "Feature my site": a website appears on the homepage only after its owner asks and an admin approves. No network.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-feat-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "feat.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const env = { ...process.env, DB: d1(process.env) };
const HOST = "heyranks.test";

async function call(method, route, { body, cookie, ip = "9.9.9.9" } = {}) {
  const h = { host: HOST, "x-real-ip": ip };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const req = new Request(`https://${HOST}/api/${route}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
const scan = async (id, host, { score = 80, ageMs = 0 } = {}) => env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, created_at) VALUES (?, ?, ?, 5, '{}', ?)")
  .bind(id, host, score, new Date(Date.now() - ageMs).toISOString()).run();

let admin, user;
before(async () => {
  user = (await call("POST", "auth/signup", { body: { email: "u@example.com", password: "user password" } })).cookie;
  admin = (await call("POST", "auth/signup", { body: { email: "a@example.com", password: "admin password" } })).cookie;
  await env.DB.prepare("UPDATE users SET role = 'admin' WHERE email = 'a@example.com'").run();
  await scan("s-owner", "www.owner.example");
  await scan("s-old", "old.example", { ageMs: 2 * 86400_000 });
  await scan("s-unscored", "pending.example", { score: null });
  await scan("s-bystander", "www.bystander.example");
});

test("a scanned site is never listed on its own", async () => {
  assert.deepEqual((await call("GET", "featured")).data.sites, []);
});

test("asking needs the owner's confirmation and a fresh, finished scan", async () => {
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-owner" } })).status, 400);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "nope", owner: true } })).status, 404);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-unscored", owner: true } })).status, 404);
  assert.equal((await call("POST", "scan/feature", { body: { scan_id: "s-old", owner: true } })).status, 410);
  const r = await call("POST", "scan/feature", { body: { scan_id: "s-owner", owner: true } });
  assert.equal(r.status, 200);
  assert.equal(r.data.status, "pending");
  assert.deepEqual((await call("GET", "featured")).data.sites, [], "pending requests aren't shown");
});

test("only an admin can approve, and only approved sites are shown", async () => {
  assert.equal((await call("GET", "admin/featured", { cookie: user })).status, 403);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: user, body: { status: "approved" } })).status, 403);
  const list = await call("GET", "admin/featured", { cookie: admin });
  assert.deepEqual(list.data.sites.map(s => [s.hostname, s.status, s.score]), [["www.owner.example", "pending", 80]]);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "maybe" } })).status, 400);
  assert.equal((await call("PATCH", "admin/featured/unknown.example", { cookie: admin, body: { status: "approved" } })).status, 404);
  assert.equal((await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "approved" } })).status, 200);
  assert.deepEqual((await call("GET", "featured")).data.sites, ["www.owner.example"]);
  // Removing it takes it off the page, and asking again doesn't put it back in the queue.
  await call("PATCH", "admin/featured/www.owner.example", { cookie: admin, body: { status: "rejected" } });
  assert.deepEqual((await call("GET", "featured")).data.sites, []);
  await call("POST", "scan/feature", { body: { scan_id: "s-owner", owner: true }, ip: "8.8.8.8" });
  const again = await env.DB.prepare("SELECT status FROM featured_sites WHERE hostname = 'www.owner.example'").first();
  assert.equal(again.status, "rejected");
});

test("the homepage strip says what it is and lists no scanned sites", () => {
  const html = readFileSync("index.html", "utf8");
  assert.match(html, /listed with the owner's permission/);
  assert.match(html, /\/api\/featured/);
  for (const brand of ["kiit.ac.in", "google.com\"", "instagram.com\""]) assert.ok(!html.includes(`>${brand.replace('"', "")}<`), brand);
  assert.match(html, /<div class="featured" id="featured" hidden>/, "hidden until an approved site exists");
});

test("recent checks are anonymous, real, one per site, and hidden until there are 5", async () => {
  const ai = (type, country, mentioned = false) => JSON.stringify({ status: "ok", brand: "Secret Brand", business_type: type, city: "Bhubaneswar", country, mentioned });
  const add = (id, host, json, ageMs = 0) => env.DB.prepare("INSERT INTO free_scans (id, hostname, score, issues, context, ai, created_at) VALUES (?, ?, 80, 5, '{}', ?, ?)")
    .bind(id, host, json, new Date(Date.now() - ageMs).toISOString()).run();
  await add("r1", "www.clinic.example.in", ai("dental clinic", "India", true));
  await add("r2", "cafe.co.uk", ai("cafe", "United Kingdom"));
  await add("r2b", "global.io", ai("search engine", "Global"), 2000);
  await add("r3", "www.heyranks.com", ai("AI visibility service", "India"), 1000);
  assert.deepEqual((await call("GET", "recent-checks")).data.checks, [], "fewer than 5: nothing shown");
  await add("r4", "a.in", ai("accounting firm", "India"));
  await add("r5", "b.in", ai("bakery", "India"));
  await add("r6", "c.in", ai("yoga studio", "India"));
  await add("r7", "c.in", ai("yoga studio", "India"), 5000); // same site again
  await add("r8", "old.in", ai("old shop", "India"), 40 * 86400_000);
  const r = await call("GET", "recent-checks");
  const kinds = r.data.checks.map(c => c.kind).sort();
  assert.deepEqual(kinds, ["accounting firm", "bakery", "cafe", "dental clinic", "search engine", "yoga studio"]);
  assert.equal(r.data.checks.find(c => c.kind === "search engine").country, null, "\"Global\" isn't shown as a place");
  const text = JSON.stringify(r.data);
  for (const leak of ["clinic.example", "cafe.co.uk", "Secret Brand", "Bhubaneswar", "heyranks", "hostname"]) assert.ok(!text.includes(leak), leak);
  assert.equal(r.data.checks.find(c => c.kind === "dental clinic").named, true);
});
