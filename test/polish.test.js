// Small things that make the pages feel steady: they are easy to lose in an edit, so they are checked here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
const read = f => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const pages = readdirSync(new URL("..", import.meta.url)).filter(f => f.endsWith(".html"));
const styles = ["assets/app.css", "assets/home.css", "assets/partners.css", "assets/theme.css"];

test("every page menu has a Log in link", () => {
  for (const f of pages) if (read(f).includes('<nav class="top"')) assert.match(read(f), /<a href="\/login" class="nav-login">Log in<\/a>/, f);
});
test("the Google button is on the login pages from the start, so the form doesn't jump", () => {
  for (const f of ["login.html", "signup.html"]) assert.doesNotMatch(read(f), /class="[^"]*hidden[^"]*" id="google/, f);
});
test("transitions name what they change, and nothing pulses in the menu", () => {
  for (const f of styles) {
    assert.doesNotMatch(read(f), /transition: ?(all|\.\d+s)/, f);
    assert.doesNotMatch(read(f), /sample-dot/, f);
  }
});
test("tables and code that scroll sideways can be reached with the keyboard", () => {
  for (const f of pages) for (const [tag] of read(f).matchAll(/<div class="table-wrap"[^>]*>|<pre class="file"[^>]*>/g)) assert.match(tag, /tabindex="0"/, f);
});
