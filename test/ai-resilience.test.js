// The free AI check failed in production in half a second with a 503 ("The AI service didn't respond").
// These tests pin down how the Claude helper behaves on the setup mistakes that cause that, and that the
// rate-limit IP can't be chosen by the visitor. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeRequest, DEFAULT_MODEL } from "../lib/ai.js";
import { clientIp } from "../lib/http.js";

async function withFetch(handler, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), headers: init.headers, body: init.body ? JSON.parse(init.body) : null }); return handler(calls.length, calls.at(-1)); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}
const res = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const OK = { model: DEFAULT_MODEL, content: [{ type: "text", text: "hello" }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 2 } };
const env = { ANTHROPIC_API_KEY: "test-key" };

test("AI: a rejected fallbacks beta is retried once as a plain request", async () => {
  await withFetch((n, call) => call.body.fallbacks
    ? res(400, { type: "error", error: { type: "invalid_request_error", message: "fallbacks: beta not enabled for this organization" } })
    : res(200, OK), async calls => {
    const r = await claudeRequest(env, { prompt: "hi", maxTokens: 50 });
    assert.equal(r.status, "ok");
    assert.equal(calls.length, 2);
    assert.ok(calls[0].headers["anthropic-beta"]);
    assert.equal(calls[1].headers["anthropic-beta"], undefined, "no beta header without fallbacks");
  });
});

test("AI: a model override the key can't use falls back to the default model", async () => {
  await withFetch((n, call) => call.body.model === "claude-typo-9"
    ? res(404, { type: "error", error: { type: "not_found_error", message: "model: claude-typo-9" } })
    : res(200, OK), async calls => {
    const r = await claudeRequest(env, { prompt: "hi", maxTokens: 50, model: "claude-typo-9" });
    assert.equal(r.status, "ok");
    assert.deepEqual(calls.map(c => c.body.model), ["claude-typo-9", DEFAULT_MODEL]);
  });
});

test("AI: billing and auth errors fail at once, with Anthropic's reason kept for the admin page", async () => {
  await withFetch(() => res(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }), async calls => {
    const r = await claudeRequest(env, { prompt: "hi", maxTokens: 50 });
    assert.equal(r.status, "error");
    assert.equal(calls.length, 1, "not retried: it can't succeed");
    assert.match(r.detail, /credit balance is too low/);
    assert.doesNotMatch(r.message, /credit/, "customers see a neutral message");
  });
  await withFetch(() => res(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), async calls => {
    const r = await claudeRequest(env, { prompt: "hi", maxTokens: 50 });
    assert.equal(r.status, "error");
    assert.equal(calls.length, 1);
    assert.match(r.detail, /authentication_error/);
  });
});

test("AI: no key means unavailable, without calling the API", async () => {
  await withFetch(() => res(200, OK), async calls => {
    const r = await claudeRequest({}, { prompt: "hi" });
    assert.equal(r.status, "unavailable");
    assert.equal(calls.length, 0);
  });
});

test("clientIp: cf-connecting-ip is ignored off Cloudflare, so visitors can't pick their rate-limit bucket", () => {
  const req = (headers, cf) => { const r = new Request("https://x.test/", { headers }); if (cf) Object.defineProperty(r, "cf", { value: {} }); return r; };
  assert.equal(clientIp(req({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9" })), "9.9.9.9");
  assert.equal(clientIp(req({ "cf-connecting-ip": "1.1.1.1", "x-vercel-forwarded-for": "8.8.8.8", "x-forwarded-for": "9.9.9.9" })), "8.8.8.8");
  assert.equal(clientIp(req({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9" }, true)), "1.1.1.1");
  assert.equal(clientIp(req({})), "unknown");
});

test("assertSameOrigin: an opaque 'null' origin is blocked with 403, not a 500", async () => {
  const { assertSameOrigin } = await import("../lib/http.js");
  const req = origin => new Request("https://www.heyranks.com/api/x", { method: "POST", headers: { origin, host: "www.heyranks.com" } });
  assert.throws(() => assertSameOrigin(req("null")), e => e.status === 403);
  assert.throws(() => assertSameOrigin(req("https://evil.test")), e => e.status === 403);
  assert.doesNotThrow(() => assertSameOrigin(req("https://www.heyranks.com")));
});

test("AI: a key pasted with a newline, spaces or quotes is cleaned before it is sent", async () => {
  const { cleanApiKey, apiKeyHint } = await import("../lib/ai.js");
  const real = "sk-ant-api03-" + "a".repeat(80) + "-xyzAA";
  for (const pasted of [real + "\n", ` ${real} `, `"${real}"`, `'${real}'\r\n`, `﻿${real}`, `ANTHROPIC_API_KEY=${real}`, `ANTHROPIC_API_KEY="${real}"`])
    assert.equal(cleanApiKey(pasted), real, JSON.stringify(pasted));
  assert.equal(cleanApiKey(real), real);
  const h = apiKeyHint(`"${real}"\n`);
  assert.equal(h.length, real.length);
  assert.equal(h.cleaned, true);
  assert.equal(h.looks_valid, true);
  assert.ok(!h.hint.includes("a".repeat(20)), "the hint never shows the key");
  assert.equal(apiKeyHint("oops").looks_valid, false);
  assert.equal(apiKeyHint(undefined), null);
});

test("AI: handleApi sends the cleaned key to Anthropic", async () => {
  const { handleApi } = await import("../lib/api.js");
  const { cleanApiKey } = await import("../lib/ai.js");
  // The cleaning happens once at the entry point, so every AI call (free check, audits, emails) gets it.
  const src = handleApi.toString();
  assert.match(src, /cleanApiKey\(env\.ANTHROPIC_API_KEY\)/);
  assert.equal(cleanApiKey("sk-ant-x\n"), "sk-ant-x");
});
