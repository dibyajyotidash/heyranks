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
