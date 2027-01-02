/**
 * Customers see "AI assistant", never which company's AI HeyRanks asks or which model. Admin, logs and the saved
 * rows keep the real names, so this runs on what is shown or sent: results saved before this rule are covered too.
 * Crawler names (PerplexityBot...) and general text about ChatGPT or Gemini are not touched: they say nothing about us.
 */
const PUBLIC = {
  anthropic: { id: "ai1", label: "AI assistant" },
  claude_web: { id: "web", label: "AI + web search" },
  openai: { id: "ai2", label: "AI assistant 2" },
  gemini: { id: "ai3", label: "AI assistant 3" },
  perplexity: { id: "ai4", label: "AI assistant 4" },
};
export const publicEngine = id => PUBLIC[id]?.id || id;

/** The public name for a provider's label ("ChatGPT (OpenAI API)") or id. Anything else comes back as it was. */
export function publicLabel(label) {
  const s = String(label ?? "").replace(/\s*\(.*\)\s*$/, "").trim();
  if (PUBLIC[s]) return PUBLIC[s].label;
  if (/^claude (\+|with) web search$/i.test(s)) return PUBLIC.claude_web.label;
  const id = { claude: "anthropic", chatgpt: "openai", gemini: "gemini", perplexity: "perplexity" }[s.toLowerCase()];
  return id ? PUBLIC[id].label : label;
}

const MODEL = /\s*\((?:claude|gpt|chatgpt|gemini|sonar|o\d)[\w.-]*\)/gi;
const COMPANY = /\b(?:Anthropic Claude|Claude(?: \(Anthropic\))?|ChatGPT(?: \(OpenAI API\))?|Gemini(?: \(Google AI\))?|Perplexity)(?![\w-])/g;
/** For our own short texts (a source, a note): "Claude (model), ChatGPT (OpenAI API) (model)" → "AI". */
export const publicText = s => String(s).replace(MODEL, "").replace(COMPANY, "AI").replace(/\bAI(?:(?:, | and |, and | or )AI\b)+/g, "AI");

/** An assistant that introduces itself in its answer: "I'm Claude, made by Anthropic". The rest stays word for word. */
export const publicAnswer = s => String(s).replace(
  /\b(I['’]m|I am|As) (?:Claude|ChatGPT|Gemini|Perplexity)\b(?:,? (?:an AI (?:assistant|model) )?(?:made|created|developed|trained|built) by (?:Anthropic|OpenAI|Google|Perplexity)(?: AI)?)?/g, "$1 an AI assistant");

const TEXT = new Set(["source", "executive_summary_source", "message"]);
/** A copy of an API result without the names and models of the assistants behind it. */
export function hideAi(v, key = "") {
  if (typeof v === "string") {
    if (TEXT.has(key)) return publicText(v);
    if (key === "answer" || key === "contexts") return publicAnswer(v);
    return key === "named_by" || key === "provider_label" ? publicLabel(v) : v;
  }
  if (Array.isArray(v)) return v.map(x => hideAi(x, key));
  if (!v || typeof v !== "object") return v;
  const engine = PUBLIC[v.provider] || PUBLIC[v.id], out = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "model") continue;
    out[k] = engine && (k === "provider" || k === "id") ? publicEngine(x) : engine && k === "label" ? engine.label : hideAi(x, k);
  }
  return out;
}
