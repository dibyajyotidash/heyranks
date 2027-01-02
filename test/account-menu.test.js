// Someone who is logged in sees their account in the menu of the public pages, not "Log in".
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-account-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { createSession } = await import("../lib/auth.js");
const { d1 } = await import("../lib/db.js");
const db = d1(process.env), env = { ...process.env, DB: db };
const request = cookie => new Request("https://heyranks.test/api/auth/session", { headers: { host: "heyranks.test", cookie } });
const ask = async (cookie = "") => { const r = await handleApi(request(cookie), env, {}, "auth/session"); return { status: r.status, data: await r.json() }; };

test("every public page with a Log in link in its menu loads the account script", () => {
  const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  const pages = readdirSync(new URL("..", import.meta.url)).filter(f => f.endsWith(".html") && /<a href="\/login" class="(nav-login|keep)">/.test(read(f)));
  assert.ok(pages.includes("index.html") && pages.length > 20);
  for (const f of pages) assert.match(read(f), /<script src="\/assets\/account\.js" defer><\/script>/, f);
});

test("a visitor gets no user and no error; a logged-in person gets only their own name and email", async () => {
  assert.deepEqual(await ask(), { status: 200, data: { user: null } });
  assert.deepEqual(await ask("hr_session=made-up"), { status: 200, data: { user: null } });
  const now = new Date().toISOString();
  await db.prepare("INSERT INTO users (id, email, name, created_at, updated_at) VALUES ('u1', 'asha@example.com', 'Asha Rao', ?, ?)").bind(now, now).run();
  const cookie = (await createSession(db, request(""), "u1")).split(";")[0];
  assert.deepEqual(await ask(cookie), { status: 200, data: { user: { name: "Asha Rao", email: "asha@example.com" } } });
});

test("for someone logged in, sign-up links lead to payment or the dashboard; visitors keep sign-up", async () => {
  const code = readFileSync(new URL("../assets/account.js", import.meta.url), "utf8");
  const clickOn = async (href, user) => {
    const on = {}, a = { href: new URL(href, "https://www.heyranks.com/").href }, location = new URL("https://www.heyranks.com/");
    const document = { querySelectorAll: () => [], addEventListener: (type, fn) => { on[type] = fn; } };
    new Function("document", "location", "fetch", "localStorage", "addEventListener", code)(document, location,
      async () => Response.json({ user }), { setItem() {}, removeItem() {} }, () => {});
    await new Promise(r => setTimeout(r, 5));
    on.click({ target: { closest: () => a } });
    return a.href.replace("https://www.heyranks.com", "");
  };
  const user = { name: "Asha", email: "asha@example.com" };
  assert.equal(await clickOn("/signup?plan=180day&website=a.com", user), "/checkout?plan=180day&website=a.com");
  assert.equal(await clickOn("/signup?plan=dfy", user), "/checkout?plan=dfy");
  assert.equal(await clickOn("/signup?website=a.com", user), "/dashboard?website=a.com");
  assert.equal(await clickOn("/pricing", user), "/pricing");
  assert.equal(await clickOn("https://other.example/signup?plan=180day", user), "https://other.example/signup?plan=180day");
  assert.equal(await clickOn("/signup?plan=180day", null), "/signup?plan=180day");
});
test("checkout logs out with a POST, the only way the server allows", () => {
  assert.doesNotMatch(readFileSync(new URL("../checkout.html", import.meta.url), "utf8"), /href="\/api\/auth\/logout"/);
});

test("every page that opens the payment page resets its button when the buyer comes back", () => {
  const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  for (const f of ["checkout.html", "dashboard.html", "payment.html"]) assert.match(read(f), /HR\.onReturn\(/, f);
  assert.match(read("assets/app.js"), /await window\.Cashfree\([^]*?r\?\.error\) throw/, "a Cashfree error reaches the buyer");
});

test("no page names a script version by hand: the build adds one, so a new page never runs an old cached script", () => {
  const root = new URL("..", import.meta.url);
  for (const f of readdirSync(root).filter(f => f.endsWith(".html"))) assert.doesNotMatch(readFileSync(new URL(f, root), "utf8"), /\/assets\/[\w./-]+\.(js|css)\?v=/, f);
});
