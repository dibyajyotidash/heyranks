import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const src = readFileSync("assets/support.js", "utf8");
const el = () => ({ style: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener() {}, append() {} });
const mounted = (number, pathname) => {
  const added = [];
  const document = { readyState: "complete", head: el(), body: { style: {}, append: (...e) => added.push(...e) }, createElement: el,
    addEventListener() {}, getElementById: () => null, documentElement: { classList: { toggle() {} } } };
  vm.runInNewContext(src.replace(/const WA_BOT = "\d*";/, `const WA_BOT = "${number}";`), { window: {}, document, location: { pathname }, encodeURIComponent });
  return added.filter(e => /hrs-wa-btn/.test(e.className));
};

test("the WhatsApp assistant button shows only on the home page, and only once it has a number", () => {
  assert.equal(mounted("", "/").length, 0);
  assert.equal(mounted("14155550123", "/pricing").length, 0);
  const [a] = mounted("14155550123", "/");
  assert.equal(a.href, "https://wa.me/14155550123?text=Hi");
  assert.match(a.attrs["aria-label"], /automated/);
});

test("the button never points at our own phone, which a person answers", () => {
  assert.notEqual(src.match(/const WA_BOT = "(\d*)";/)[1], "917325883395");
});
