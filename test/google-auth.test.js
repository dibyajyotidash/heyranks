// "Continue with Google": the OAuth flow end to end against fake Google endpoints. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-google-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "g.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");

const DB = d1(process.env);
const off = { ...process.env, DB };
const env = { ...process.env, DB, GOOGLE_CLIENT_ID: "cid.apps.googleusercontent.com", GOOGLE_CLIENT_SECRET: "gsecret", SITE_URL: "https://www.heyranks.com" };
const ctx = { waitUntil: p => p.catch(() => {}) };

// Fake Google: each code maps to a profile; the token endpoint checks the PKCE verifier against the challenge.
const profiles = new Map(), challenges = new Map();
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u === "https://oauth2.googleapis.com/token") {
    const p = new URLSearchParams(init.body);
    const ok = p.get("client_secret") === "gsecret" && p.get("redirect_uri") === "https://www.heyranks.com/api/auth/google/callback"
      && createHash("sha256").update(p.get("code_verifier") || "").digest("base64url") === challenges.get(p.get("code"));
    return ok ? Response.json({ access_token: `at-${p.get("code")}`, token_type: "Bearer" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (u === "https://openidconnect.googleapis.com/v1/userinfo") {
    const code = String(init.headers?.authorization || "").replace("Bearer at-", "");
    return profiles.has(code) ? Response.json(profiles.get(code)) : Response.json({ error: "invalid_token" }, { status: 401 });
  }
  return realFetch(url, init);
};

async function call(method, route, { cookie, body, envOverride } = {}) {
  const headers = { host: "www.heyranks.com", "x-forwarded-proto": "https" };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await handleApi(new Request(`https://www.heyranks.com/api/${route}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }),
    envOverride || env, ctx, route.split("?")[0]);
  const cookies = res.headers.getSetCookie();
  const text = res.status === 302 ? "" : await res.text();
  return { status: res.status, location: res.headers.get("location"), cookies, data: text ? JSON.parse(text) : null,
    cookie: name => cookies.find(c => c.startsWith(`${name}=`)) };
}

let n = 0;
/** Clicks "Continue with Google", "signs in" at Google as `profile`, and follows the redirect back. */
async function googleLogin(profile, query = "", tamper = {}) {
  const start = await call("GET", `auth/google${query}`);
  assert.equal(start.status, 302);
  const to = new URL(start.location);
  const code = `code${++n}`;
  challenges.set(code, to.searchParams.get("code_challenge"));
  profiles.set(code, profile);
  const oauth = start.cookie("hr_oauth").split(";")[0];
  const state = tamper.state ?? to.searchParams.get("state");
  return call("GET", `auth/google/callback?state=${encodeURIComponent(state)}&code=${code}`, { cookie: tamper.noCookie ? undefined : oauth });
}
const session = r => r.cookie("hr_session")?.split(";")[0];

test("switched off: no button, and the route explains", async () => {
  assert.equal((await call("GET", "config", { envOverride: off })).data.google_login, false);
  const r = await call("GET", "auth/google", { envOverride: off });
  assert.deepEqual([r.status, r.location], [302, "/login?error=google_off"]);
  assert.equal((await call("GET", "config")).data.google_login, true);
});

test("the redirect to Google carries state, PKCE and the exact callback address", async () => {
  const r = await call("GET", "auth/google?next=/dashboard");
  const to = new URL(r.location);
  assert.equal(to.origin + to.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(to.searchParams.get("client_id"), "cid.apps.googleusercontent.com");
  assert.equal(to.searchParams.get("redirect_uri"), "https://www.heyranks.com/api/auth/google/callback");
  assert.equal(to.searchParams.get("scope"), "openid email profile");
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.ok(to.searchParams.get("state").length >= 30 && to.searchParams.get("code_challenge").length >= 40);
  assert.match(r.cookie("hr_oauth"), /Path=\/api\/auth\/google; HttpOnly; SameSite=Lax; Max-Age=600; Secure/);
});

test("a new Google account is created verified, with the website from the signup form", async () => {
  const r = await googleLogin({ sub: "g-111", email: "Priya@Example.com", email_verified: true, name: "Priya Sharma" }, "?website=https://Example-Dental.in/about");
  assert.equal(r.location, "/dashboard?welcome=google");
  assert.match(r.cookie("hr_oauth"), /Max-Age=0/, "the one-time cookie is cleared");
  const me = await call("GET", "me", { cookie: session(r) });
  assert.deepEqual([me.data.user.email, me.data.user.name, me.data.user.email_verified], ["priya@example.com", "Priya Sharma", true]);
  const sites = await call("GET", "sites", { cookie: session(r) });
  assert.deepEqual(sites.data.sites.map(s => s.hostname), ["example-dental.in"]);

  const again = await googleLogin({ sub: "g-111", email: "priya@example.com", email_verified: true }, "?next=/dashboard%23account");
  assert.equal(again.location, "/dashboard#account", "returning users go where they were heading");
  assert.equal((await call("GET", "me", { cookie: session(again) })).data.user.email, "priya@example.com");
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'priya@example.com'").first()).n, 1);
});

test("signing up for the paid plan goes on to payment", async () => {
  const r = await googleLogin({ sub: "g-222", email: "buyer@example.com", email_verified: true }, "?plan=180day");
  assert.equal(r.location, "/signup?plan=180day&joined=google");
  const back = await googleLogin({ sub: "g-222", email: "buyer@example.com", email_verified: true }, "?plan=180day");
  assert.equal(back.location, "/signup?plan=180day");
});

test("an unconfirmed account with the same email is taken over safely", async () => {
  // Someone signs up with the owner's address and a password, but never confirms the email.
  const squatter = await call("POST", "auth/signup", { body: { name: "Test User", email: "owner@shop.example", password: "squatter password" } });
  assert.equal(squatter.status, 200);
  const r = await googleLogin({ sub: "g-333", email: "owner@shop.example", email_verified: true }, "?next=/dashboard");
  assert.equal(r.location, "/dashboard");
  assert.equal((await call("GET", "me", { cookie: session(squatter) })).status, 401, "the other person's login stops working");
  const pw = await call("POST", "auth/login", { body: { email: "owner@shop.example", password: "squatter password" } });
  assert.equal(pw.status, 400, "and so does their password");
  assert.equal((await call("GET", "me", { cookie: session(r) })).data.user.email_verified, true);
});

test("a confirmed account is linked and keeps its password", async () => {
  const u = await call("POST", "auth/signup", { body: { name: "Test User", email: "linked@example.com", password: "linked password" } });
  await DB.prepare("UPDATE users SET email_verified_at = ? WHERE email = 'linked@example.com'").bind(new Date().toISOString()).run();
  const r = await googleLogin({ sub: "g-444", email: "linked@example.com", email_verified: true });
  assert.equal(r.location, "/dashboard");
  assert.equal((await call("GET", "me", { cookie: session(u) })).status, 200, "existing logins keep working");
  assert.equal((await call("POST", "auth/login", { body: { email: "linked@example.com", password: "linked password" } })).status, 200);
  assert.equal((await DB.prepare("SELECT google_sub FROM users WHERE email = 'linked@example.com'").first()).google_sub, "g-444");
});

test("refused: wrong or missing state, cancelled, unverified email, disabled account, outside redirects", async () => {
  const p = { sub: "g-555", email: "x@example.com", email_verified: true };
  assert.equal((await googleLogin(p, "", { state: "forged" })).location, "/login?error=google_expired");
  assert.equal((await googleLogin(p, "", { noCookie: true })).location, "/login?error=google_expired", "no login CSRF without our cookie");
  assert.equal((await call("GET", "auth/google/callback?error=access_denied")).location, "/login?error=google_cancelled");
  assert.equal((await googleLogin({ ...p, email_verified: false })).location, "/login?error=google_unverified");
  assert.equal((await DB.prepare("SELECT COUNT(*) AS n FROM users WHERE email = 'x@example.com'").first()).n, 0, "nothing was created");

  await googleLogin({ sub: "g-666", email: "off@example.com", email_verified: true });
  await DB.prepare("UPDATE users SET status = 'disabled' WHERE email = 'off@example.com'").run();
  const disabled = await googleLogin({ sub: "g-666", email: "off@example.com", email_verified: true });
  assert.equal(disabled.location, "/login?error=google_disabled");
  assert.equal(session(disabled), undefined);

  assert.equal((await googleLogin({ sub: "g-777", email: "y@example.com", email_verified: true }, "?next=//evil.example/x")).location, "/dashboard?welcome=google");
  assert.equal((await googleLogin({ sub: "g-777", email: "y@example.com", email_verified: true }, "?next=https://evil.example")).location, "/dashboard", "only same-site paths");
});
