// Customers never see which company's AI HeyRanks asks: not on a page, in an API answer, a report or a saved older result.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { hideAi, publicAnswer, publicLabel, publicText } from "../lib/ai-names.js";

const NAMES = /claude|anthropic|openai|gpt-|chatgpt|gemini|perplexity|sonar/i;

test("a result saved with names and models is shown without them, and the saved one is not changed", () => {
  const saved = { model: "claude-opus-5-5", source: "Claude (claude-opus-5-5), ChatGPT (OpenAI API) (gpt-6.1-terra)", message: "Claude didn't answer.",
    providers: [{ id: "anthropic", label: "Claude", model: "claude-opus-5-5", rank: 2 }, { id: "claude_web", label: "Claude + web search" }, { provider: "perplexity", label: "Perplexity", model: "sonar" }],
    alternatives: [{ name: "Clinic A", named_by: ["Claude", "Gemini (Google AI)"] }],
    results: [{ provider: "openai", provider_label: "ChatGPT (OpenAI API)", model: "gpt-6.1-terra", answer: "I'm ChatGPT, made by OpenAI. Try Clinic A." }] };
  const before = JSON.stringify(saved), out = hideAi(saved);
  assert.doesNotMatch(JSON.stringify(out), NAMES);
  assert.deepEqual([out.source, out.providers[0].rank, out.providers[1].label, out.alternatives[0].named_by[1]], ["AI", 2, "AI + web search", "AI assistant 3"]);
  assert.equal(out.results[0].answer, "I'm an AI assistant. Try Clinic A.");
  assert.equal(JSON.stringify(saved), before);
});

test("words that say nothing about us stay: crawler names, other sources and a customer's own text", () => {
  assert.equal(publicText("robots.txt (PerplexityBot, Claude-SearchBot)"), "robots.txt (PerplexityBot, Claude-SearchBot)");
  assert.equal(publicLabel("Google Search Console"), "Google Search Console");
  assert.equal(publicAnswer("Dexo Soft builds ChatGPT plugins."), "Dexo Soft builds ChatGPT plugins.");
  assert.deepEqual(hideAi({ id: "f1", label: "Gemini Dental", title: "Gemini" }), { id: "f1", label: "Gemini Dental", title: "Gemini" });
});

test("no page says which AI we ask, and the sample report doesn't either", () => {
  for (const f of ["index.html", "about.html", "pricing.html", "how-it-works.html", "dashboard.html", "report.html", "open-source-seo-skills.html", "assets/support.js", "lib/catalog.js"])
    assert.doesNotMatch(readFileSync(f, "utf8"), /(we|check|then|today we) asks? (claude|chatgpt|gemini|perplexity)|asked claude|claude (is|was) asked|claude (mentioned|named|read|compared|lists)|by claude\b|value="anthropic"|claude_web/i, f);
  assert.doesNotMatch(readFileSync("assets/sample-report.json", "utf8"), NAMES);
});
