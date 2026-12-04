// Mention position (detectMentions). Share of voice is checked end to end in audit-job.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectMentions, nameTerms } from "../lib/providers.js";

test("mention position: 1 = the business is named first among tracked names", () => {
  const brand = nameTerms("Sunrise Dental", "sunrisedental.in");
  const comps = [{ domain: "smileclinic.in", terms: nameTerms(null, "smileclinic.in") }];
  const a = detectMentions("Try Smileclinic first, or Sunrise Dental in Patia.", brand, comps);
  assert.equal(a.brand, true);
  assert.equal(a.brand_position, 2);
  const b = detectMentions("Sunrise Dental is popular. Smileclinic is also good.", brand, comps);
  assert.equal(b.brand_position, 1);
  assert.equal(detectMentions("Smileclinic only.", brand, comps).brand_position, null);
});
