// Google Search Console: connect, find the property, show real numbers, disconnect. No network (fetch is mocked).
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync } from "node:fs";
import { join } from "node:path";

mkdirSync(".data", { recursive: true });
const dir = mkdtempSync(join(process.cwd(), ".data", "test-gsc-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "gsc.db").replace(/\\/g, "/")}`;
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const { pickProperty, sealToken, openToken } = await import("../lib/gsc.js");
const env = { ...process.env, DB: d1(process.env), GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", SITE_URL: "https://heyranks.test" };
const HOST = "heyranks.test";

async function call(method, route, { body, cookie } = {}) {
  const h = { host: HOST, "x-real-ip": "7.7.7.7", origin: `https://${HOST}` };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const req = new Request(`https://${HOST}/api/${route}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: p => p.catch(() => {}) }, route.split("?")[0]);
  const text = await res.text();
  return { status: res.status, location: res.headers.get("location"), setCookie: res.headers.get("set-cookie") || "", data: text && text[0] === "{" ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}

test("the property matching a website: domain property first, then the exact URL prefix; unverified ones ignored", () => {
  const e = (siteUrl, permissionLevel = "siteOwner") => ({ siteUrl, permissionLevel });
  assert.equal(pickProperty([e("https://www.shop.in/"), e("sc-domain:shop.in")], "www.shop.in"), "sc-domain:shop.in");
  assert.equal(pickProperty([e("https://www.shop.in/")], "shop.in"), "https://www.shop.in/");
  assert.equal(pickProperty([e("sc-domain:shop.in")], "blog.shop.in"), "sc-domain:shop.in");
  assert.equal(pickProperty([e("sc-domain:shop.in", "siteUnverifiedUser")], "shop.in"), null);
  assert.equal(pickProperty([e("sc-domain:notshop.in")], "shop.in"), null);
});

test("refresh tokens are stored encrypted", async () => {
  const sealed = await sealToken(env, "1//refresh-token");
  assert.ok(!sealed.includes("refresh-token"));
  assert.equal(await openToken(env, sealed), "1//refresh-token");
  await assert.rejects(openToken({ ...env, GOOGLE_CLIENT_SECRET: "other" }, sealed));
});

let cookie, siteId;
before(async () => {
  cookie = (await call("POST", "auth/signup", { body: { name: "Test User", email: "gsc@example.com", password: "gsc owner password" } })).cookie;
  siteId = (await call("POST", "sites", { cookie, body: { website: "www.shop.in" } })).data.site.id;
});

test("connect → Google → callback → real Search Console numbers → disconnect", async () => {
  assert.deepEqual((await call("GET", `sites/${siteId}/gsc`, { cookie })).data, { connected: false, available: true });

  const start = await call("GET", `sites/${siteId}/gsc/connect`, { cookie });
  assert.equal(start.status, 302);
  const g = new URL(start.location);
  assert.equal(g.searchParams.get("scope"), "https://www.googleapis.com/auth/webmasters.readonly");
  assert.equal(g.searchParams.get("access_type"), "offline");
  assert.equal(g.searchParams.get("redirect_uri"), "https://heyranks.test/api/gsc/callback");
  const state = g.searchParams.get("state");
  const flow = start.cookie;

  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    url = String(url); seen.push(url);
    if (url.includes("oauth2.googleapis.com/token")) {
      const p = new URLSearchParams(init.body);
      if (p.get("grant_type") === "authorization_code") {
        assert.equal(p.get("code"), "the-code");
        assert.ok(p.get("code_verifier"));
        return Response.json({ access_token: "at", refresh_token: "rt-secret", scope: "https://www.googleapis.com/auth/webmasters.readonly" });
      }
      return Response.json({ access_token: "at2" });
    }
    if (url.endsWith("/webmasters/v3/sites")) return Response.json({ siteEntry: [{ siteUrl: "sc-domain:shop.in", permissionLevel: "siteOwner" }] });
    if (url.includes("/searchAnalytics/query")) {
      const dims = JSON.parse(init.body).dimensions[0];
      if (dims === "date") return Response.json({ rows: [{ keys: ["2026-12-01"], clicks: 3, impressions: 100, ctr: .03, position: 8 }, { keys: ["2026-12-02"], clicks: 1, impressions: 300, ctr: .0033, position: 12 }] });
      if (dims === "query") return Response.json({ rows: [{ keys: ["buy shoes bhubaneswar"], clicks: 4, impressions: 250, ctr: .016, position: 6.42 }] });
      return Response.json({ rows: [] });
    }
    if (url.includes("oauth2.googleapis.com/revoke")) return new Response("{}");
    throw new Error(`unexpected ${url}`);
  };
  try {
    assert.match((await call("GET", `gsc/callback?state=wrong&code=the-code`, { cookie: `${cookie}; ${flow}` })).location, /gsc=expired/);
    const back = await call("GET", `gsc/callback?state=${state}&code=the-code`, { cookie: `${cookie}; ${flow}` });
    assert.equal(back.location, "/dashboard?gsc=connected");
    const row = await env.DB.prepare("SELECT gsc_token, gsc_property FROM sites WHERE id = ?").bind(siteId).first();
    assert.ok(!row.gsc_token.includes("rt-secret"), "never stored in plain text");
    assert.equal(row.gsc_property, "sc-domain:shop.in");

    const d = (await call("GET", `sites/${siteId}/gsc`, { cookie })).data;
    assert.equal(d.connected, true);
    assert.deepEqual(d.totals, { clicks: 4, impressions: 400, ctr: 1, position: 11 });
    assert.equal(d.queries[0].key, "buy shoes bhubaneswar");
    assert.equal(d.queries[0].position, 6.4);
    assert.ok(!JSON.stringify(d).includes("rt-secret"));

    const n = seen.length;
    await call("GET", `sites/${siteId}/gsc`, { cookie });
    assert.equal(seen.length, n, "cached: no call to Google on the next visit");

    // Another account can't read or connect this site.
    const other = (await call("POST", "auth/signup", { body: { name: "Test User", email: "other@example.com", password: "other password!" } })).cookie;
    assert.equal((await call("GET", `sites/${siteId}/gsc`, { cookie: other })).status, 404);
    assert.equal((await call("GET", `sites/${siteId}/gsc/connect`, { cookie: other })).status, 404);

    assert.equal((await call("DELETE", `sites/${siteId}/gsc`, { cookie })).status, 200);
    assert.ok(seen.some(u => u.includes("/revoke")), "Google is told to forget the access");
    assert.equal((await call("GET", `sites/${siteId}/gsc`, { cookie })).data.connected, false);
  } finally { globalThis.fetch = real; }
});
