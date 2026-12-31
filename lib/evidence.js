/**
 * What each fix helps, and how strong the proof is that it does. Shown on every finding, so an owner can tell a
 * documented requirement from a sensible habit. Rules for this file:
 *  - "official": the company that runs the search engine, assistant or mail service documents it (the finding's refs link to it).
 *  - "study": published research found it, in a test or a comparison. Say what was tested; never call it a guarantee.
 *  - "practice": it helps visitors or keeps the site in order; nobody has shown that it moves rankings. Say so.
 */
export const GOALS = {
  google: { label: "Found on Google", about: "Search engines can read, understand and show your pages" },
  ai: { label: "Named by AI", about: "Assistants like ChatGPT, Claude and Gemini can read and quote you" },
  visitors: { label: "More enquiries", about: "Visitors understand you, trust you and get in touch" },
  safety: { label: "Safe and trusted", about: "Your website and email are hard to misuse" },
};
export const PROOF = {
  official: { label: "Official guidance", rank: 0 },
  study: { label: "Research", rank: 1 },
  practice: { label: "Good practice", rank: 2 },
};

const BY_CATEGORY = {
  technical: "google", onpage: "google", content: "google", performance: "visitors", ai: "ai", security: "safety", email: "safety",
  ux: "visitors", conversion: "visitors", domain: "safety", keywords: "google", competitors: "google", ai_visibility: "ai", local: "google",
};
const GEO = { label: "GEO: Generative Engine Optimization (KDD 2024)", url: "https://arxiv.org/abs/2311.09735" };
const CITED = { label: "What Gets Cited (SIGIR 2026)", url: "https://arxiv.org/html/2605.25517" };
const CAPSULE = { label: "Search Engine Land: what cited posts have in common", url: "https://searchengineland.com/how-to-get-cited-by-chatgpt-the-content-traits-llms-quote-most-464868" };

const official = text => ({ level: "official", text });
const practice = text => ({ level: "practice", text });
const study = (text, ...refs) => ({ level: "study", text, refs });

const SPEED = official("Google says fast, steady pages match what its ranking systems reward. A good score alone won't put you on top.");
const RULES = practice("This protects your website and visitors. It isn't known to change your place in Google or AI answers.");
const EMAIL = official("The email standard linked below requires it, and mail services check it. It doesn't change your place in Google.");
const FOUND = official("Google documents this: it affects whether your pages are found and shown.");
const DUPES = official("Google picks one of several similar pages to show. It isn't a penalty, but it may not pick the one you want.");
const USEFUL = practice("It helps your visitors. It isn't known to change your place in Google.");

/** check id -> { goal?, proof }. A check that isn't here gets its category's goal and "good practice". */
const PROOFS = {
  https: { proof: official("Google uses HTTPS as a ranking signal, a light one.") },
  http_redirect: { proof: FOUND }, tls_cert: { proof: practice("Browsers stop visitors with a full-page warning until this is fixed.") },
  spf: { proof: EMAIL }, spf_multiple: { proof: EMAIL }, spf_syntax: { proof: EMAIL }, spf_lookups: { proof: EMAIL }, spf_include: { proof: EMAIL },
  spf_permissive: { proof: EMAIL }, spf_root: { proof: EMAIL }, spf_provider_missing: { proof: EMAIL }, dmarc: { proof: official("DMARC is the email standard for this, and Gmail and Yahoo ask bulk senders for it. It doesn't change your place in Google.") },
  dmarc_misplaced: { proof: EMAIL }, dmarc_invalid: { proof: EMAIL }, dmarc_policy: { proof: EMAIL }, dkim_unverified: { proof: EMAIL }, mx_missing: { proof: EMAIL },
  domain_expiry: { proof: practice("If the domain runs out, your website and email stop working.") },

  robots_blocked: { proof: official("Google can't read pages that robots.txt blocks.") }, noindex_home: { proof: official("Google leaves out pages marked noindex.") },
  noindex_pages: { proof: official("Google leaves out pages marked noindex.") }, google_index: { proof: official("This comes from your own Google Search Console. A page Google doesn't have can't rank or appear in its AI answers.") },
  robots_missing: { proof: practice("Google reads a site without robots.txt normally. This is housekeeping.") },
  sitemap: { proof: official("Google says a sitemap helps it find pages. It doesn't raise a page's place.") }, sitemap_errors: { proof: FOUND },
  sitemap_dates: { proof: official("Bing says it uses these dates to decide what to read again. Google uses them when they are reliably right.") },
  canonical: { proof: DUPES }, canonical_conflict: { proof: DUPES }, duplicate_content: { proof: DUPES }, host_variant: { proof: DUPES },
  cannibalization: { proof: practice("We compare titles and headings, so these are pages to check, not a proven loss.") },
  broken_links: { proof: official("Google finds pages through links. A broken link leads it, and your visitors, nowhere.") },
  server_errors: { proof: FOUND }, redirect_chains: { proof: practice("Google follows several redirects, so this mostly saves visitors time.") },
  duplicate_titles: { proof: official("Google asks for a title on every page that is unique to it.") }, duplicate_descriptions: { proof: official("Google asks for a description that is unique to each page. It affects clicks, not your place.") },
  orphan_pages: { proof: official("Google finds pages mainly through links from other pages.") }, deep_pages: { proof: practice("Google has no fixed limit on clicks. Fewer clicks help visitors.") },
  url_structure: { proof: official("Google suggests words that help people in web addresses. The effect is small.") },
  broken_external: { goal: "visitors", proof: USEFUL }, js_rendered: { goal: "ai", proof: official("Google can run JavaScript, later and with limits. Many AI crawlers read only the page's own HTML.") },
  script_links: { proof: official("Google can only follow links written as a normal <a href>.") }, page_too_big: { proof: official("Google reads only the first 2 MB of a page.") },
  soft_404: { proof: FOUND }, hreflang: { proof: FOUND },

  title: { proof: official("Google mostly uses your page title as the headline of your search result.") }, title_stuffed: { proof: official("Google may replace a title that repeats words.") },
  desc: { proof: official("Google may show this text under your link. It affects clicks, not your place.") },
  h1: { proof: practice("Google says more than one main heading isn't a problem for it. A single clear one helps readers.") },
  heading_order: { goal: "visitors", proof: practice("Google says heading order doesn't matter to it. It helps people who use screen readers.") },
  img_alt: { proof: official("Google uses this text to understand a picture, and screen readers read it out.") },
  og: { goal: "visitors", proof: practice("It changes how your link looks in WhatsApp and social apps, not your place in Google.") },
  headline_clear: { proof: official("Google asks for titles and headings that say what a page is about.") },
  location_named: { proof: practice("People and machines can only match you with a place your page names.") },
  subheadings: { goal: "visitors", proof: USEFUL }, link_text: { proof: official("Google uses the words of a link to understand the page behind it.") },
  favicon: { proof: official("Google shows this icon beside your result. It doesn't change your place.") },

  thin_content: { proof: practice("Google has no minimum number of words. We use 300 as a sign that a page may leave questions unanswered.") },
  stale_content: { proof: official("Google asks you to keep facts current. Changing only the date doesn't help.") },
  service_pages: { proof: practice("A page about one service can answer a question about it fully.") }, about_page: { goal: "visitors", proof: USEFUL },
  placeholder_text: { goal: "visitors", proof: practice("Visitors and AI tools read it as if it were true.") },
  expert_named: { proof: official("Google's advice for health, money and legal topics is to show who wrote or stands behind the page.") },
  article_author: { proof: official("Google asks for an author name where readers expect one. It isn't a ranking factor by itself.") }, copyright_old: { goal: "visitors", proof: USEFUL },
  answers_short: { goal: "ai", proof: study("In a review of 15 websites, 72% of the blog posts ChatGPT cited had a short answer right under the title or question. That is a pattern, not proof. Google says no special format is needed.", CAPSULE) },
  facts_backed: { goal: "ai", proof: study("In a university test, adding figures, quotes or named sources made a page 28 to 41% more visible in a test AI engine. Real assistants may react differently.", GEO) },

  ai: { proof: official("OpenAI says a site that blocks its search crawler isn't shown in ChatGPT's search answers.") },
  ai_snippets: { proof: official("Google's AI answers only use pages that may be shown with a snippet.") }, bing_copilot: { proof: official("Microsoft documents these rules for Bing and Copilot.") },
  llms: { proof: official("Google says it ignores this file. That's why it's optional and doesn't count.") },
  readable_without_js: { proof: official("Google can run JavaScript, later and with limits. Many AI crawlers read only the page's own HTML.") },
  schema: { goal: "google", proof: official("Google uses it for richer search results. It says AI answers don't require it.") }, schema_identity: { goal: "google", proof: official("Google uses it to tell which business a website belongs to.") },
  schema_contact: { goal: "google", proof: official("Google lists these details for local businesses.") }, schema_errors: { goal: "google", proof: official("Google can't use code that has errors.") },
  site_name: { goal: "google", proof: official("Google uses it to choose the name beside your result.") }, facts_match: { goal: "google", proof: official("Google asks for code that matches what visitors see.") },
  rating_unsupported: { goal: "google", proof: official("Google's rules say a rating in the code must be visible on the page.") }, product_schema: { goal: "google", proof: official("Google uses it to show price and stock in results.") },
  profiles_linked: { proof: official("Google documents this way of connecting a business with its profiles. Nobody has shown that it brings AI mentions by itself.") },
  faq: { proof: practice("An assistant can only repeat an answer that exists somewhere. Google says no special format is needed.") },

  perf_score: { proof: SPEED }, lcp: { proof: SPEED }, cls: { proof: SPEED }, inp: { proof: SPEED },
  tbt: { proof: practice("A lab warning. Google ranks with data from real visitors, not this number.") }, slow_server: { proof: official("Google reads fewer pages from a server that answers slowly.") },
  viewport: { proof: official("Google reads the phone version of your website.") },
  prices_shown: { goal: "ai", proof: study("In a 2026 lab test with six AI models, pages that gave a price were cited first much more often. It used product articles, so services may differ.", CITED) },
  location_shown: { proof: practice("People choose a business they can place on the map. AI can only repeat a place it can find.") },

  kw_striking: { proof: practice("These are measured positions. Moving up isn't guaranteed.") }, kw_gap: { proof: practice("People search for these words. Ranking for them isn't guaranteed.") },
  competitor_gap: { proof: practice("Your competitors pass these checks. That doesn't prove it's why they rank.") },
  ai_visibility_gap: { proof: practice("We asked the assistants ourselves. No fix can guarantee a mention.") },
  ai_facts: { proof: practice("We compared AI's answer with your website. AI can take weeks to pick up a change.") },
  ai_outreach: { proof: practice("The assistant read this website before answering. Being listed doesn't guarantee a mention.") },
  gbp_gaps: { proof: official("Google says a complete, accurate profile is more likely to show in local results, and that it can help you appear in its AI answers.") },
};
const ACCESS = official("The web accessibility standard asks for this. It isn't known to change your place in Google.");
for (const id of ["a11y_score", "form_labels", "zoom_blocked", "lang"]) PROOFS[id] = { proof: ACCESS };
for (const id of ["mixed_content", "hsts", "x_frame", "x_cto", "csp", "dnssec"]) PROOFS[id] = { proof: RULES };

/** { goal, goal_label, proof: { level, label, text, refs } } for a check. */
export function evidenceFor(id, category) {
  const e = PROOFS[id] || {}, goal = e.goal || BY_CATEGORY[category] || "visitors", p = e.proof || USEFUL;
  return { goal, goal_label: GOALS[goal].label, proof: { level: p.level, label: PROOF[p.level].label, text: p.text, refs: p.refs || [] } };
}

/** How many of these findings help each goal, in the order of GOALS: [{ id, label, about, count }]. */
export const goalCounts = findings => Object.entries(GOALS).map(([id, g]) => ({ id, ...g, count: findings.filter(f => f.goal === id).length })).filter(g => g.count);
