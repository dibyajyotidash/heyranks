// The team on the About page: every person has a photo that is in the project, a name and a role.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

test("every team card has a photo, a name and a role", () => {
  const html = readFileSync(new URL("../about.html", import.meta.url), "utf8").match(/<ul class="team">[\s\S]*?<\/ul>/)[0];
  const cards = [...html.matchAll(/<li><img src="([^"]+)" width="112" height="112" alt="([^"]+)" loading="lazy"><b>([^<]+)<\/b><span>([^<]+)<\/span><\/li>/g)];
  assert.equal(cards.length, 9);
  assert.equal(html.match(/<li>/g).length, cards.length);
  for (const [, src, alt, name] of cards) { assert.equal(alt, name); assert.ok(existsSync(new URL(`..${src}`, import.meta.url)), src); }
});
