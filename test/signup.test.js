// Sign-up with an emailed 6-digit code, and what login does with older accounts. Emails are caught, not sent.
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-test-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "test.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const db = d1(process.env);

const env = { ...process.env, DB: db, RESEND_API_KEY: "re_test", ADMIN_EMAILS: "boss@example.com" };
const mails = [];
let mailWorks = true;
globalThis.fetch = async (url, init) => {
  assert.match(String(url), /^https:\/\/api\.resend\.com\//);
  if (!mailWorks) return new Response("{}", { status: 500 });
  mails.push(JSON.parse(init.body));
  return Response.json({ id: "m" });
};
const call = async (route, body, { cookie = "", use = env } = {}) => {
  const r = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method: body ? "POST" : "GET", headers: { host: "heyranks.test", "content-type": "application/json", cookie }, body: body && JSON.stringify(body) }), use, { waitUntil: p => p.catch(() => {}) }, route);
  return { status: r.status, data: await r.json(), cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
};
const form = email => ({ name: "Asha", email, password: "blue kettle 42" });
const lastCode = () => mails.at(-1).subject.match(/^\d{6}/)[0];
const exists = email => db.prepare("SELECT * FROM users WHERE email = ?").bind(email).first();
const wrong = code => String((Number(code) + 1) % 1e6).padStart(6, "0");

test("an account is created only with the code from the email, and its email is then confirmed", async () => {
  const r = await call("auth/signup", form("Asha@Example.com"));
  assert.deepEqual(r.data, { code_sent: true, email: "asha@example.com" });
  assert.equal(r.cookie, "", "nobody is logged in yet");
  assert.equal(await exists("asha@example.com"), null);
  const code = lastCode(), row = await db.prepare("SELECT * FROM signup_codes").first();
  assert.ok(!JSON.stringify(row).includes(code), "only a hash of the code is kept");

  const bad = await call("auth/signup", { ...form("asha@example.com"), code: wrong(code) });
  assert.equal(bad.status, 400);
  assert.equal(await exists("asha@example.com"), null);
  assert.equal((await call("auth/signup", { ...form("other@example.com"), code })).status, 400, "a code is for one address");

  const ok = await call("auth/signup", { ...form("asha@example.com"), code });
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  const me = (await call("me", null, { cookie: ok.cookie })).data.user;
  assert.equal(me.email_verified, true);
  assert.equal(await db.prepare("SELECT * FROM signup_codes WHERE email = 'asha@example.com'").first(), null);
  assert.equal((await call("auth/signup", form("asha@example.com"))).status, 409);
  assert.equal((await call("auth/login", { email: "asha@example.com", password: "blue kettle 42" })).status, 200);
});

test("five wrong tries, 15 minutes or a newer code end a code", async () => {
  await call("auth/signup", form("tries@example.com"));
  let code = lastCode();
  for (let i = 0; i < 5; i++) assert.equal((await call("auth/signup", { ...form("tries@example.com"), code: wrong(code) })).status, 400);
  assert.equal((await call("auth/signup", { ...form("tries@example.com"), code })).status, 400, "the right code no longer works");

  await call("auth/signup", form("tries@example.com"));
  code = lastCode();
  await db.prepare("UPDATE signup_codes SET expires_at = ? WHERE email = 'tries@example.com'").bind(new Date(Date.now() - 1000).toISOString()).run();
  assert.equal((await call("auth/signup", { ...form("tries@example.com"), code })).status, 400);

  await call("auth/signup", form("tries@example.com"));
  const old = lastCode();
  await call("auth/signup", form("tries@example.com"));
  if (old !== lastCode()) assert.equal((await call("auth/signup", { ...form("tries@example.com"), code: old })).status, 400);
  assert.equal((await call("auth/signup", { ...form("tries@example.com"), code: lastCode() })).status, 200);
});

test("one address gets 5 codes an hour", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await call("auth/signup", form("many@example.com"))).status, 200);
  assert.equal((await call("auth/signup", form("many@example.com"))).status, 429);
});

test("when the email can't be sent, no account is opened", async () => {
  mailWorks = false;
  assert.equal((await call("auth/signup", form("nomail@example.com"))).status, 502);
  mailWorks = true;
  assert.ok((await call("auth/signup", form("nokey@example.com"), { use: { ...env, RESEND_API_KEY: "", VERCEL_ENV: "production" } })).status >= 500, "on Vercel a missing key doesn't skip the code");
  assert.equal(await exists("nomail@example.com"), null);
  assert.equal(await exists("nokey@example.com"), null);
});

test("an account without a password is told how to set one; an older password hash is renewed at login", async () => {
  await db.prepare("DELETE FROM rate_limits").run();
  const at = new Date().toISOString();
  await db.prepare("INSERT INTO users (id, email, created_at, updated_at) VALUES ('np', 'np@example.com', ?, ?)").bind(at, at).run();
  const r = await call("auth/login", { email: "np@example.com", password: "whatever it is" });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Forgot password/);

  const b64 = b => Buffer.from(b).toString("base64url"), salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("blue kettle 42"), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 100000 }, key, 256);
  await db.prepare("UPDATE users SET password_hash = ? WHERE id = 'np'").bind(`pbkdf2$100000$${b64(salt)}$${b64(bits)}`).run();
  assert.equal((await call("auth/login", { email: "np@example.com", password: "blue kettle 42" })).status, 200);
  assert.match((await exists("np@example.com")).password_hash, /^pbkdf2\$600000\$/);
  assert.equal((await call("auth/login", { email: "np@example.com", password: "blue kettle 42" })).status, 200);
});
