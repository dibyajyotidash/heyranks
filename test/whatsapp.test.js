// WhatsApp weekly summary (lib/core.js) against a fake Twilio. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { whatsappE164, whatsappWeeklySummary, sendWhatsApp } from "../lib/core.js";

const TW = { TWILIO_ACCOUNT_SID: "AC123", TWILIO_AUTH_TOKEN: "tok", TWILIO_WHATSAPP_FROM: "+14155238886" };
async function withFetch(handler, fn) {
  const real = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init, params: new URLSearchParams(init.body) }); return handler(); };
  try { return await fn(calls); } finally { globalThis.fetch = real; }
}

test("numbers: what people type becomes E.164", () => {
  assert.equal(whatsappE164("+91 98765 43210"), "+919876543210");
  assert.equal(whatsappE164("98765-43210"), "+919876543210");
  assert.equal(whatsappE164("09876543210"), "+919876543210");
  assert.equal(whatsappE164("919876543210"), "+919876543210");
  assert.equal(whatsappE164("0014155550100"), "+14155550100");
  assert.equal(whatsappE164("12345"), null);
  assert.equal(whatsappE164(""), null);
});

test("summary: issue labels, change, and template variables without line breaks", () => {
  const site = { id: "s1", hostname: "sunrisedental.in" }, scan = { score: 72, issues: [{ label: "Add hours\nto your profile" }, { label: "Add a FAQ page" }] };
  const t = whatsappWeeklySummary(site, scan, 66, "Week of 7 Dec", "https://www.heyranks.com/");
  assert.match(t.text, /sunrisedental\.in: 72\/100 \(up 6\)/);
  assert.match(t.text, /Fix first: Add hours to your profile/);
  assert.ok(!/undefined/.test(t.text));
  assert.match(t.text, /https:\/\/www\.heyranks\.com\/report\?site=s1/);
  const m = whatsappWeeklySummary(site, { score: 50, issues: [] }, null, "w", null, "HX1");
  assert.equal(m.contentSid, "HX1");
  assert.deepEqual(Object.keys(m.variables), ["1", "2", "3", "4", "5"]);
  assert.ok(Object.values(m.variables).every(v => v && !/[\n\t]/.test(v)));
});

test("send: template uses ContentSid/ContentVariables; free text uses Body; bad numbers and missing settings don't call Twilio", async () => {
  await withFetch(() => Response.json({ sid: "SM1" }, { status: 201 }), async calls => {
    const r = await sendWhatsApp("98765 43210", { contentSid: "HX1", variables: { 1: "a" } }, TW);
    assert.equal(r.ok, true);
    assert.equal(calls[0].params.get("To"), "whatsapp:+919876543210");
    assert.equal(calls[0].params.get("From"), "whatsapp:+14155238886");
    assert.equal(calls[0].params.get("ContentSid"), "HX1");
    assert.equal(calls[0].params.get("Body"), null);
    await sendWhatsApp("+919876543210", { text: "hi" }, { ...TW, TWILIO_WHATSAPP_FROM: "", TWILIO_MESSAGING_SERVICE_SID: "MG1" });
    assert.equal(calls[1].params.get("MessagingServiceSid"), "MG1");
    assert.equal(calls[1].params.get("Body"), "hi");
    assert.equal((await sendWhatsApp("123", "x", TW)).error, "invalid_number");
    assert.equal((await sendWhatsApp("+919876543210", "x", {})).dry, true);
    assert.equal(calls.length, 2);
  });
  const fail = await withFetch(() => Response.json({ code: 63016, message: "outside window" }, { status: 400 }), () => sendWhatsApp("+919876543210", "x", TW));
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 63016);
});
