import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const src = readFileSync("assets/support.js", "utf8");
const el = () => ({ style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append() {} });
const mounted = (code, pathname) => {
  const added = [];
  const document = { readyState: "complete", head: el(), body: { style: {}, append: (...e) => added.push(...e) }, createElement: el,
    addEventListener() {}, getElementById: () => null, documentElement: { classList: { toggle() {} } } };
  vm.runInNewContext(code, { window: {}, document, location: { pathname }, encodeURIComponent });
  return added.filter(e => /hrs-wa-btn/.test(e.className));
};

test("the WhatsApp button opens our own WhatsApp from the home page only", () => {
  const [a] = mounted(src, "/");
  assert.equal(a.href, "https://wa.me/917325883395?text=Hi%2C%20I%20have%20a%20question%20about%20HeyRanks.");
  assert.equal(a.attrs["aria-label"], "Chat on WhatsApp"); // a person answers: never called automated
  assert.equal(mounted(src, "/pricing").length, 0);
});

test("without a number there is no WhatsApp button", () => {
  assert.equal(mounted(src.replace(/const WA_NUMBER = "\d*";/, 'const WA_NUMBER = "";'), "/").length, 0);
});
