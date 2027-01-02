// Builds assets/sample-report.json, the report shown at /sample-report.
//
// It runs the real audit pipeline on a made-up business ("Sunrise Dental", sunrise-dental.example) whose
// website, DNS, certificate, PageSpeed and AI answers are all faked here, so nothing leaves this machine
// and no real business appears. Everything the page shows is therefore what a paid audit produces for a
// site like this one. Run it again whenever the report format changes:  node scripts/build-sample-report.mjs
//
// Only data sources every paid audit has are faked (crawl, PageSpeed, Claude and ChatGPT). Keyword,
// backlink and Google profile data need extra paid keys, so they stay out of the sample.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { EventEmitter } from "node:events";

const require = createRequire(import.meta.url);
mkdirSync(".data", { recursive: true });
// Windows keeps the last run's database file locked until the process ends, so old runs are cleared here.
for (const old of readdirSync(".data").filter(f => f.startsWith("sample-"))) try { rmSync(join(".data", old), { recursive: true, force: true }); } catch { /* still locked */ }
const dir = mkdtempSync(join(process.cwd(), ".data", "sample-"));
process.env.TURSO_DATABASE_URL = `file:${join(dir, "s.db").replace(/\\/g, "/")}`;
for (const k of Object.keys(process.env)) if (/^(ANTHROPIC|OPENAI|GEMINI|PERPLEXITY|DATAFORSEO|PSI|GOOGLE|TURSO_AUTH|TWILIO|RESEND|CASHFREE|RAZORPAY)/.test(k)) delete process.env[k];

const HOST = "sunrise-dental.example", S = `https://${HOST}`;
const RIVALS = { "clinic-a.example": "Clinic A", "clinic-b.example": "Clinic B" };
const IP = "93.184.216.34"; // documentation-range address; never contacted

// ─── fake DNS and TLS ─────────────────────────────────────────────────────────
const dns = require("node:dns");
dns.promises.lookup = async () => [{ address: IP, family: 4 }];
const tls = require("node:tls");
tls.connect = (opts, cb) => {
  const s = new EventEmitter();
  const now = Date.now();
  s.authorized = true;
  s.getPeerCertificate = () => ({ valid_from: new Date(now - 40 * 864e5).toString(), valid_to: new Date(now + 50 * 864e5).toString(), issuer: { O: "Let's Encrypt" }, subject: { CN: opts.host }, subjectaltname: `DNS:${opts.host}, DNS:www.${opts.host}` });
  s.getProtocol = () => "TLSv1.3";
  s.end = () => {}; s.destroy = () => {};
  process.nextTick(cb);
  return s;
};
syncBuiltinESMExports();

// ─── the made-up website ──────────────────────────────────────────────────────
const para = (...s) => s.map(x => `<p>${x}</p>`).join("\n");
const NAV = `<header><nav><a href="/">Home</a> <a href="/about">About</a> <a href="/services">Treatments</a> <a href="/gallery">Gallery</a> <a href="/blog">Blog</a> <a href="/contact">Contact</a> <a href="/book">Book now</a></nav></header>`;
const FOOT = `<footer><h4>Sunrise Dental</h4><p>Call <a href="tel:+910000000000">+91 00000 00000</a> · <a href="mailto:hello@sunrise-dental.example">hello@sunrise-dental.example</a></p>
  <a href="/privacy">Privacy</a> <a href="/offers">Offers</a> <a href="https://clinic-directory.example/listing/old">Our old listing</a></footer>`;
const page = (title, body, { desc = "", head = "" } = {}) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<meta name="viewport" content="width=device-width, initial-scale=1">${desc ? `<meta name="description" content="${desc}">` : ""}
<link rel="canonical" href="${S}${"PATH"}">${head}
<script async src="https://www.googletagmanager.com/gtag/js?id=G-SAMPLE"></script></head><body>${NAV}<main>${body}</main>${FOOT}</body></html>`;
// Shared paragraphs (as on most small-business sites) plus text that is each page's own.
const SHARED = [
  "Every visit starts with a check-up and a clear explanation of what we see, what we suggest and what it costs, before any treatment begins.",
  "You can pay by card, UPI or cash. For longer treatments you can pay in parts, visit by visit, so you never pay for work that hasn't been done yet.",
  "We remind you by text message two days before each appointment. If you need to change the time, reply to the message and we will find another slot.",
];
const OWN = {
  home: ["Our dentists use digital X-rays, which need less radiation than film, and we sterilise every instrument after each patient. Appointments run on time, and we keep a slot free each day for people in pain.",
    "Children are welcome from their first tooth. We show them the chair and the tools before we start, and parents can stay in the room for the whole visit if the child prefers.",
    "After your treatment we call you the next day to check how you feel. If anything hurts more than we said it would, you can come back the same day without an appointment, and that visit is free.",
    "New patients get a printed plan after the first visit: what we found, which treatment we suggest, how many visits it takes and what happens if you wait. Take it home and decide in your own time."],
  about: ["The clinic opened in a two-room practice and has grown into a five-chair clinic with its own X-ray room, a sterilisation room and a waiting area with space for prams and wheelchairs.",
    "We believe a dental visit should never be a surprise. That is why we explain every option, including doing nothing, and write down what each one costs before you decide anything.",
    "Our nurses and receptionists have worked with us for years. Many patients now bring their children and grandchildren, and we keep everyone's records together so the whole family's care is joined up."],
  services: ["Check-ups and cleaning keep small problems small. We recommend a visit every six months, and we remind you when one is due, so you never have to keep track yourself.",
    "Fillings are done in one visit with tooth-coloured material that matches your teeth. Most take under an hour, and you can eat normally once the numbness wears off.",
    "Crowns and bridges protect weak teeth and fill gaps. We take a digital scan instead of a messy mould, and the finished crown is usually ready within a week."],
  implants: ["An implant replaces the root of a missing tooth with a small titanium post. After it has fused with the bone, usually in three to four months, we fit a crown that looks and works like a natural tooth.",
    "Before we suggest an implant we take a 3D scan to check the bone. If there isn't enough bone, we explain the options, including a bridge or a denture, and what each one costs over the years.",
    "Implants need the same care as natural teeth: brushing twice a day, cleaning between the teeth and a check-up every six months. Looked after well, an implant can last for decades.",
    "The treatment has three stages. At the first visit we take the scan and plan the position. At the second we place the post under local anaesthetic, which takes about an hour, and you go home the same day. After the healing months we take a digital scan of your bite and fit the crown.",
    "Most people go back to work the next day. Some swelling is normal for two or three days, and a cold pack helps. Smoking and untreated gum disease make healing slower, so we talk about both before we start."],
  rootcanal: ["A root canal treatment removes infected tissue from inside a tooth, cleans the canals and seals them. It saves a tooth that would otherwise have to come out.",
    "With modern anaesthetic the treatment feels much like a filling. Most root canals take one or two visits of about an hour each, and we fit a crown afterwards to protect the tooth.",
    "Signs you may need one are lasting pain when you bite, sensitivity to hot drinks that stays after the drink is gone, or swelling of the gum near a tooth. Call us early: it is easier to treat.",
    "At the first visit we numb the tooth, remove the infected tissue and place a temporary filling. At the second we check that the infection has gone, fill the canals and close the tooth. You can drive home after both visits and eat once the numbness wears off.",
    "The tooth may feel tender for a few days, and ordinary pain relief is usually enough. Until the crown is fitted, chew on the other side. Call us if the pain gets worse instead of better, or if the swelling comes back."],
  blog: ["The price of a dental implant depends on how many teeth are missing, whether you need extra bone, and which crown you choose. A single implant with its crown is the most common case.",
    "An implant is paid in stages: the scan and planning, placing the post, and fitting the crown. Paying in parts spreads the cost over the three to four months the treatment takes.",
    "Compared with a bridge, an implant costs more at the start but does not wear down the teeth next to it, and it usually lasts much longer, so over twenty years it can cost less."],
  privacy: ["We collect your name, phone number, date of birth and health history so we can treat you safely. We never sell your details or share them for advertising.",
    "Your records are kept on a secure system that only our dentists and nurses can open. Paper forms are scanned and then shredded.",
    "You can ask for a copy of your records, or ask us to correct them, at any time. We keep records for as long as the law requires and then delete them."],
  team: ["Our dentists each have their own focus: children's dentistry, implants and root canal treatment. When you book, tell us what you need and we will match you with the right dentist.",
    "Every member of the team trains each year in new techniques and in emergency care, and our nurses are trained to help nervous patients feel at ease.",
    "Our receptionists answer the phone from early morning and can usually give you an appointment within two days, or the same day if you are in pain."],
};
const long = key => para(...OWN[key], ...SHARED);

const PAGES = {
  "/": page("Sunrise Dental", `<h1>Welcome to Sunrise Dental</h1>
    ${para("Your smile is our passion. We provide quality dental care with a gentle touch and the latest technology.",
      "Our experienced team offers check-ups, cleaning, fillings, root canal treatment, dental implants and teeth whitening for the whole family.",
      "We are the best dental clinic for your family, with modern equipment and a friendly team.")}
    <img src="/img/clinic-front.jpg" alt="The front desk at Sunrise Dental">
    <h2>Our treatments</h2><ul><li><a href="/services/dental-implants">Dental implants</a></li><li><a href="/services/root-canal">Root canal treatment</a></li><li><a href="/services/teeth-whitening">Teeth whitening</a></li></ul>
    <h4>Why choose us</h4>${para("Gentle care, modern equipment and a team that listens.")}
    <h2>Your first visit</h2>${para(OWN.home[0], OWN.home[1])}
    <h2>After your treatment</h2>${para(...OWN.home.slice(2), ...SHARED)}
    <a href="/book">Book an appointment</a>`, { desc: "Sunrise Dental: quality dental care with a gentle touch." }),
  "/about": page("About us | Sunrise Dental", `<h1>About us</h1>${long("about")}${para("Our team has years of experience in all kinds of dental treatment.")}`),
  "/services": page("About us | Sunrise Dental", `<h1>Treatments</h1>${long("services")}
    <a href="/services/dental-implants">Dental implants</a> <a href="/services/root-canal">Root canal</a> <a href="/services/teeth-whitening">Teeth whitening</a> <a href="/old-offers">Current offers</a>`, { desc: "All the dental treatments we offer." }),
  "/services/dental-implants": page("Dental implants | Sunrise Dental", `<h1>Dental implants</h1>${long("implants")}${para("An implant replaces the root of a missing tooth with a small titanium post, topped with a crown that looks and works like a natural tooth.")}`,
    { desc: "Dental implants to replace missing teeth: how they work, how many visits they take and how you can pay." }),
  "/services/root-canal": page("Root canal treatment | Sunrise Dental", `<h1>Root canal treatment</h1>${long("rootcanal")}`, { desc: "Root canal treatment that saves an infected tooth, explained step by step." }),
  "/services/teeth-whitening": page("Teeth whitening | Sunrise Dental", `<h1>Teeth whitening</h1>${para("Brighter teeth in one visit. Ask us about whitening.")}`),
  "/gallery": page("Gallery | Sunrise Dental", `<h1>Gallery</h1>${para("A look inside our clinic.")}<img src="/img/clinic-1.jpg"><img src="/img/clinic-2.jpg"><img src="/img/chair.jpg" alt="">`),
  "/blog": page("Blog | Sunrise Dental", `<h1>Blog</h1><a href="/blog/how-much-do-dental-implants-cost">How much do dental implants cost?</a>${para("News and tips from our team.")}`, { desc: "Tips from our dentists." }),
  "/blog/how-much-do-dental-implants-cost": page("How much do dental implants cost? | Sunrise Dental", `<article><h1>How much do dental implants cost?</h1><h1>How much do dental implants cost?</h1>
    <p>Published <time datetime="2021-03-04">4 March 2021</time></p>${long("blog")}</article>`, { desc: "What affects the cost of a dental implant, and how to pay for it in parts." }),
  "/contact": page("Contact | Sunrise Dental", `<h1>Contact us</h1>${para("Call or email us to book. We are open Monday to Saturday, 9am to 7pm.")}<form><input name="name" placeholder="Your name"><input type="email" name="email" placeholder="Email"><textarea name="message"></textarea><button>Send</button></form>`),
  "/book": page("Book an appointment | Sunrise Dental", `<h1>Book an appointment</h1>${para("Choose a day and time and we will call you back to confirm.")}<form><input name="name" placeholder="Your name"><input type="tel" name="phone" placeholder="Phone"><input type="date" name="day"><button>Request appointment</button></form>`,
    { desc: "Request an appointment at Sunrise Dental and we'll call you back to confirm the time." }),
  "/privacy": page("Privacy policy | Sunrise Dental", `<h1>Privacy policy</h1>${long("privacy")}`),
  "/team": page("Our team | Sunrise Dental", `<h1>Our team</h1>${long("team")}`, { desc: "Meet the dentists and nurses at Sunrise Dental." }),
};
for (const [p, html] of Object.entries(PAGES)) PAGES[p] = html.replace(`${S}PATH`, `${S}${p}`);
const REDIRECTS = { "/old-offers": "/offers-2023", "/offers-2023": "/services" };
const RIVAL = { "Clinic A": { open: "Open Monday to Saturday, 9am to 8pm.", fee: "₹28,000", speed: 0.71, sunday: "No. We are open Monday to Saturday, 9am to 8pm." }, "Clinic B": { open: "Open Monday to Saturday, and on Sunday from 10am to 2pm.", fee: "₹30,000", speed: 0.63, sunday: "Yes, 10am to 2pm." } };
const RIVAL_PAGE = name => `<!doctype html><html lang="en"><head><title>${name} | Family dentist in Bhubaneswar</title><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="${name} is a family dentist in Bhubaneswar for check-ups, fillings, implants and root canal treatment, with every fee listed.">
<link rel="canonical" href="https://${Object.keys(RIVALS).find(h => RIVALS[h] === name)}/"><link rel="icon" href="/icon.png">${name === "Clinic B" ? "" : `<meta property="og:title" content="${name}, family dentist in Bhubaneswar"><meta property="og:image" content="https://clinic-a.example/front.jpg">`}
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Dentist","name":"${name}","address":{"@type":"PostalAddress","addressLocality":"Bhubaneswar"}}</script></head>
<body><h1>Family dentist in Bhubaneswar</h1>${para(`Family dentist in Bhubaneswar for check-ups, fillings, implants and root canal treatment. ${RIVAL[name].open}`, "We list every fee on our prices page and explain each treatment in plain words before we start.")}<h2>Questions patients ask</h2><h3>How much does a dental implant cost?</h3><p>From ${RIVAL[name].fee}, depending on the tooth.</p>
<h3>Are you open on Sunday?</h3><p>${RIVAL[name].sunday}</p><a href="https://maps.example/reviews">Read our reviews</a> <a href="tel:+910000000001">Call us</a> <a href="/contact">Contact</a> <a href="/privacy">Privacy policy</a>${name === "Clinic A" ? ' <a href="/book">Book an appointment</a>' : ""}</body></html>`;

// ─── made-up AI answers ───────────────────────────────────────────────────────
const Q = ["Who is the best family dentist in Bhubaneswar?", "Where can I get dental implants in Bhubaneswar?", "Which dentist in Bhubaneswar is open on Sunday?"];
const ANSWERS = {
  claude: [
    "Families in Bhubaneswar often mention Clinic A and Clinic B. Both list their treatments, timings and fees clearly. Check recent Google reviews before you book.",
    "For dental implants in Bhubaneswar, Clinic A and Clinic B both describe implant treatment in detail on their websites, including the number of visits and the cost range.",
    "Clinic B says on its website that it opens on Sundays from 10am to 2pm. Call ahead, because holiday timings can change.",
  ],
  openai: [
    "Well-known options include Clinic A, Clinic B and Sunrise Dental. Clinic A is often praised for its children's care; Sunrise Dental describes gentle treatment with modern equipment.",
    "Clinic A offers dental implants and explains the steps and costs on its website. Clinic B also offers implants.",
    "Clinic B lists Sunday opening hours. I couldn't find Sunday hours for other clinics; call them to check.",
  ],
};
const BRAND_ANSWER = { claude: "I don't have reliable information about Sunrise Dental. Its website would need to say clearly where it is and what it offers.", openai: "Sunrise Dental appears to be a dental clinic offering implants, root canals and whitening. I don't know where it is located." };
const answerFor = (who, text) => {
  if (/What do you know about/.test(text)) return BRAND_ANSWER[who];
  const i = Q.findIndex(q => text.includes(q));
  return i >= 0 ? ANSWERS[who][i] : "Clinic A and Clinic B are often recommended.";
};

// What the AI analysts would write about this site. Kept to facts the fake site really has.
const STAGE_FOCUS = {
  1: "Fix the broken Offers link and the double redirect, and add a DMARC record so your emails reach patients' inboxes.",
  2: "Say \"family dentist in Bhubaneswar\" in the homepage title and main heading, and give every page its own title and description.",
  3: "Add the clinic's address, opening hours and services as structured data, and link to your Google reviews.",
  4: "Start with the two questions AI couldn't answer about you: whether you're open on Sunday, and what an implant costs.",
  5: "Ask each happy patient for a Google review, and get listed with the same details on the main dental directories.",
  6: "Finish the security headers and form labels, then compare your AI answers with week 1.",
};
const ref = (path, text) => { const m = [...text.matchAll(/"ref":"(P\d+)","url":"([^"]+)"/g)].find(x => new URL(x[2]).pathname === path); return m?.[1] || "P1"; };
// The same questions with web search on: the answer and the pages it read.
const WEB = {
  name: ["Sunrise Dental is a family dental clinic in Bhubaneswar. It offers check-ups, fillings, root canal treatment and dental implants. It is open Monday to Friday, 9am to 5pm. It does not offer teeth whitening. I couldn't find its prices or its address.",
    [[`${S}/`, "Sunrise Dental"]]],
  customer: ["Two names come up most. Clinic A lists its treatments, timings and fees clearly and is praised for children's care. Clinic B says on its website that it opens on Sunday from 10am to 2pm.",
    [["https://clinic-a.example/", "Clinic A"], ["https://city-guide.example/best-family-dentists-bhubaneswar", "Best family dentists in Bhubaneswar"], ["https://clinic-b.example/", "Clinic B"]]],
};
function webReply(text) {
  const [answer, pages] = WEB[/^What is Sunrise Dental/.test(text) ? "name" : "customer"];
  return [{ type: "web_search_tool_result", content: pages.map(([url, title]) => ({ type: "web_search_result", url, title })) }, { type: "text", text: answer }];
}
function claudeReply(body) {
  const props = body.output_config?.format?.schema?.properties || {};
  const text = body.messages.map(m => typeof m.content === "string" ? m.content : m.content.map(c => c.text || "").join(" ")).join("\n");
  if (props.executive_summary) {
    const refs = [...text.matchAll(/"ref":"(F\d+)","fingerprint":"([^"]+)"/g)].map(m => ({ ref: m[1], fp: m[2] }));
    const want = ["dmarc", "broken_links", "headline_clear", "schema", "location_shown"];
    const top = want.map(w => refs.find(r => r.fp.startsWith(w))).filter(Boolean).slice(0, 4);
    const why = { dmarc: "One DNS record starts to protect your patients from fake emails sent in your name.",
      broken_links: "Your menu sends people to an Offers page that doesn't exist.",
      headline_clear: "The heading is the first thing AI and Google read; \"Welcome\" doesn't say you're a dentist in Bhubaneswar.",
      schema: "AI assistants need your address, hours and services in a form they can read before they can recommend you for \"near me\" questions.",
      location_shown: "Every question patients asked named the city, and the site never says where the clinic is." };
    return { executive_summary: "Sunrise Dental's website loads over a secure connection and its main treatment pages are detailed, but AI assistants rarely recommend it. Asked three questions patients really ask, one AI assistant named the clinic once and the other not at all; both recommended Clinic A and Clinic B, whose websites say plainly that they are family dentists in Bhubaneswar, show their opening hours and answer cost questions. Sunrise Dental's homepage never names its city, its main heading is \"Welcome to Sunrise Dental\", and the clinic's address, hours and services aren't marked up for machines. Many of the fixes take under an hour with the text and code in this report.",
      top_priorities: top.map(r => ({ finding_ref: r.ref, why_first: why[want.find(w => r.fp.startsWith(w))] })),
      week_focus: Object.entries(STAGE_FOCUS).map(([week, focus]) => ({ week: +week, focus })) };
  }
  if (props.meta_suggestions) {
    const refs = new Map([...text.matchAll(/"ref":"(P\d+)","url":"([^"]+)"/g)].map(m => [new URL(m[2]).pathname, m[1]]));
    const r = p => refs.get(p) || "P1";
    const meta = [["/", "Family Dentist in Bhubaneswar | Sunrise Dental", "Check-ups, implants, root canals and whitening for the whole family in Bhubaneswar. Clear prices before treatment. Book online or call."],
      ["/services", "Dental Treatments in Bhubaneswar | Sunrise Dental", "Implants, root canal treatment, whitening and check-ups, each explained with the number of visits and how you can pay."],
      ["/about", "About Sunrise Dental, Bhubaneswar", "Meet the team at Sunrise Dental: how we work, what to expect at your first visit, and how we look after nervous patients."],
      ["/contact", "Contact Sunrise Dental, Bhubaneswar", "Call, email or book online. Find our address, opening hours and how to reach the clinic in Bhubaneswar."],
      ["/services/teeth-whitening", "Teeth Whitening in Bhubaneswar | Sunrise Dental", "Professional teeth whitening in one visit: how it works, how long it lasts and what it costs at Sunrise Dental."],
      ["/gallery", "Inside Sunrise Dental | Photos of Our Clinic", "Photos of the Sunrise Dental clinic in Bhubaneswar: treatment rooms, equipment and our waiting area."],
      ["/privacy", "Privacy Policy | Sunrise Dental", "How Sunrise Dental collects, uses and protects your personal and health information."]].filter(([p]) => refs.has(p));
    return {
      meta_suggestions: meta.map(([p, title, description]) => ({ page_ref: r(p), title, description, reason: "Says what the page offers and where, within the length Google shows." })),
      article_ideas: [
        { title: "How much does a dental implant cost in Bhubaneswar?", target_query: "dental implant cost Bhubaneswar", outline: ["What decides the price", "What's included", "How many visits", "Paying in parts", "When an implant isn't the right choice"], why: "Patients ask AI this before they choose a clinic, and your site has no up-to-date answer." },
        { title: "Root canal treatment: what happens at each visit", target_query: "root canal treatment steps", outline: ["Why a root canal is needed", "Visit one", "Visit two", "Aftercare", "Cost"], why: "Explaining the steps answers the worry that stops people booking." },
        { title: "Dentist open on Sunday in Bhubaneswar: our weekend hours", target_query: "dentist open Sunday Bhubaneswar", outline: ["Our weekend hours", "Emergencies", "How to book"], why: "AI named another clinic for this question, and your site doesn't say whether you open on Sunday." },
        { title: "Teeth whitening: how long it lasts and what it costs", target_query: "teeth whitening cost Bhubaneswar", outline: ["How whitening works", "How long it lasts", "Cost", "Who it isn't for"], why: "Your whitening page has only two sentences." },
        { title: "Your child's first visit to the dentist", target_query: "child first dental visit", outline: ["When to start", "What we do", "How to prepare your child"], why: "Families are your main patients, and parents search for this." },
      ],
      internal_links: [{ from_ref: r("/blog/how-much-do-dental-implants-cost"), to_ref: r("/services/dental-implants"), anchor: "dental implants at Sunrise Dental", reason: "The cost article should lead readers to the treatment page." },
        { from_ref: r("/services/dental-implants"), to_ref: r("/book"), anchor: "book an implant consultation", reason: "Give readers the next step." }],
      content_improvements: [{ page_ref: r("/services/teeth-whitening"), suggestion: "Add how whitening works, how long it lasts, the price range and who shouldn't have it. The page has only two sentences of its own today." },
        { page_ref: r("/"), suggestion: "Add your opening hours, including whether you open on Sunday, and a short section answering what a first visit costs." },
        { page_ref: r("/contact"), suggestion: "Add your full address, a map link and whether you open on Sunday." }],
      words_to_add: [
        { phrase: "dentist in Bhubaneswar", page_ref: r("/"), question: "Who is the best family dentist in Bhubaneswar?", sentence: "Sunrise Dental is a family dentist in Bhubaneswar, at [your address]." },
        { phrase: "open on Sunday", page_ref: r("/contact"), question: "Which dentist in Bhubaneswar is open on Sunday?", sentence: "We are open on Sunday from [opening time] to [closing time]." },
        { phrase: "implant cost", page_ref: r("/services/dental-implants"), question: "How much does a dental implant cost in Bhubaneswar?", sentence: "A single dental implant costs [price range], including the crown." },
        { phrase: "emergency dentist", page_ref: r("/"), question: "Is there an emergency dentist near me?", sentence: "If you are in pain, call [phone]: as an emergency dentist we keep a slot free every day." },
        { phrase: "dental implants", page_ref: r("/services/dental-implants"), question: "Where can I get dental implants in Bhubaneswar?", sentence: "Already there." },
      ],
    };
  }
  if (props.points) return { points: [
    { point: "opening", verdict: "weak", quote: "Your smile is our passion. We provide quality dental care with a gentle touch and the latest technology.", finding: "The first words don't say you're a dentist in Bhubaneswar or who you treat; they could describe any clinic anywhere.", rewrite: "Sunrise Dental is a family dentist in [area], Bhubaneswar. We do check-ups, fillings, root canals, implants and whitening for children and adults, and tell you the cost before we start." },
    { point: "difference", verdict: "weak", quote: "Gentle care, modern equipment and a team that listens.", finding: "Every clinic says this. Give a reason a patient can check.", rewrite: "We give you a written treatment plan with the price before any work starts, and you pay visit by visit." },
    { point: "evidence", verdict: "missing", quote: "", finding: "There are no years in practice, qualifications or names of the dentists.", rewrite: "Dr [name], [qualification], has treated patients in Bhubaneswar since [year]." },
    { point: "proof", verdict: "missing", quote: "", finding: "No reviews or link to them.", rewrite: "Read what [number] patients say about us on Google: [link to your Google reviews]." },
    { point: "worries", verdict: "good", quote: "You can pay by card, UPI or cash. For longer treatments you can pay in parts, visit by visit", finding: "Payment in parts answers a common worry clearly.", rewrite: "" },
    { point: "next_step", verdict: "good", quote: "Book an appointment", finding: "One clear next step.", rewrite: "" },
    { point: "honesty", verdict: "weak", quote: "We are the best dental clinic for your family", finding: "\"Best\" can't be checked, and AI assistants ignore it.", rewrite: "Families across Bhubaneswar have trusted us with their check-ups since [year]." },
  ] };
  if (props.alternatives) return { alternatives: Object.entries(RIVALS).map(([website, name]) => ({ name, website, reason: "Named in several answers." })) };
  if (props.outreach) return {
    wrong_facts: [{ answer_ref: "A1", ai_said: "open Monday to Friday, 9am to 5pm", page_ref: ref("/contact", text), site_says: "open Monday to Saturday, 9am to 7pm", fix: "Show the same opening hours on every page." },
      { answer_ref: "A1", ai_said: "does not offer teeth whitening", page_ref: ref("/", text), site_says: "dental implants and teeth whitening for the whole family", fix: "Say it in a plain list of treatments." }],
    missing_facts: [{ fact: "What a check-up or an implant costs", why: "Patients ask about price before they book." }, { fact: "The clinic's address", why: "AI can't answer \"near me\" questions without it." }],
    facts_text: "Sunrise Dental: facts at a glance\n\nWhat we are\nSunrise Dental is a family dental clinic in Bhubaneswar.\n\nWhat we offer\nCheck-ups, cleaning, fillings, root canal treatment, dental implants and teeth whitening.\n\nOpening hours\nWe are open Monday to Saturday, 9am to 7pm. Sunday: [ADD: open or closed]\n\nPrices\nCheck-up: [ADD: price]\nSingle implant with crown: [ADD: price range]\nYou can pay by card, UPI or cash, and in parts for longer treatments.\n\nWhere to find us\n[ADD: full address, phone number and map link]",
    rivals: [{ name: "Clinic A", reason: "Lists its treatments, timings and fees clearly, and is praised for children's care.", source_refs: ["S2", "S3"] }, { name: "Clinic B", reason: "Its website says it opens on Sunday from 10am to 2pm.", source_refs: ["S4", "S3"] }],
    outreach: [{ source_ref: "S3", site_kind: "publication", why: "This guide lists family dentists in Bhubaneswar and doesn't mention Sunrise Dental.", subject: "Sunrise Dental for your Bhubaneswar dentist guide",
      message: "Hello,\n\nI'm [YOUR NAME] from Sunrise Dental, a family dental clinic in Bhubaneswar. I read your guide to family dentists in the city.\n\nWould you consider adding us at your next update? We offer check-ups, root canal treatment, dental implants and teeth whitening, and we are open Monday to Saturday, 9am to 7pm. We write down the cost of each option before treatment starts.\n\nOur website is sunrise-dental.example. I'm happy to answer any questions.\n\nThank you,\n[YOUR NAME]" }],
  };
  if (props.alerts) return { alerts: [] };
  if (props.items) return { items: [...text.matchAll(/"ref":"(A\d+)","text":"((?:[^"\\]|\\.)*)"/g)].map(([, r, t]) => ({ ref: r, ...(/gentle treatment/.test(t) ? { sentiment: "positive", reason: "Described as gentle treatment with modern equipment." }
    : { sentiment: "neutral", reason: /reliable information/.test(t) ? "Says it has no reliable information." : "Lists treatments without an opinion." }) })) };
  return null;
}

/** Made-up Search Console rows: [search, average position, times shown, clicks]. */
const SEARCHES = [
  ["dentist bhubaneswar", 14.2, 820, 6], ["dental implants bhubaneswar", 23.6, 410, 1], ["root canal treatment cost", 32.4, 540, 1], ["dental clinic near me", 11.8, 390, 4],
  ["teeth whitening bhubaneswar", 8.4, 260, 7], ["tooth pain home remedy", 47, 210, 0], ["dentist open on sunday", 6.1, 145, 8], ["sunrise dental", 1.2, 120, 28],
];

// ─── fake internet ────────────────────────────────────────────────────────────
const html = (body, status = 200, headers = {}) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const SITE_HEADERS = { server: "nginx", "strict-transport-security": "max-age=31536000" };
const dnsAnswer = (name, type) => {
  const T = { A: 1, NS: 2, MX: 15, TXT: 16, DS: 43, CAA: 257, SOA: 6, AAAA: 28, CNAME: 5 };
  const rows = {
    [`${HOST}|A`]: [IP], [`${HOST}|NS`]: ["ns1.dns-host.example."], [`${HOST}|MX`]: ["10 mx.mail-host.example."],
    [`${HOST}|TXT`]: ["\"v=spf1 include:_spf.mail-host.example ~all\""],
    "clinic-a.example|MX": ["10 mx.mail-host.example."], "clinic-a.example|TXT": ["\"v=spf1 include:_spf.mail-host.example ~all\""], "_dmarc.clinic-a.example|TXT": ["\"v=DMARC1; p=quarantine; rua=mailto:dmarc@clinic-a.example\""],
    "clinic-b.example|MX": ["10 mx.mail-host.example."], "clinic-b.example|TXT": ["\"v=spf1 include:_spf.mail-host.example ~all\""],
    ["_spf.mail-host.example|TXT"]: ["\"v=spf1 ip4:192.0.2.0/24 ~all\""],
  };
  const data = rows[`${name.replace(/\.$/, "")}|${type}`] || [];
  return Response.json({ Status: 0, Answer: data.map(d => ({ name, type: T[type], data: d })) });
};
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.hostname === "cloudflare-dns.com") return dnsAnswer(u.searchParams.get("name"), u.searchParams.get("type"));
  if (u.hostname === "rdap.org") return Response.json({ events: [{ eventAction: "registration", eventDate: "2019-06-01T00:00:00Z" }, { eventAction: "expiration", eventDate: new Date(Date.now() + 300 * 864e5).toISOString() }], secureDNS: { delegationSigned: false }, nameservers: [{ ldhName: "ns1.dns-host.example" }, { ldhName: "ns2.dns-host.example" }], entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["fn", {}, "text", "Example Registrar"]]] }] });
  if (u.hostname === "www.googleapis.com" && u.pathname.startsWith("/pagespeedonline/")) {
    const mobile = u.searchParams.get("strategy") === "mobile", rival = RIVAL[RIVALS[new URL(u.searchParams.get("url")).hostname]];
    return Response.json({ lighthouseResult: { lighthouseVersion: "12", categories: { "best-practices": { score: 0.92 }, seo: { score: 0.85 }, performance: { score: rival ? rival.speed : mobile ? 0.54 : 0.88, auditRefs: [{ id: "unused-javascript" }, { id: "uses-optimized-images" }, { id: "render-blocking-resources" }] }, accessibility: { score: 0.83, auditRefs: [{ id: "color-contrast" }, { id: "heading-order" }] } },
      audits: { "first-contentful-paint": { numericValue: mobile ? 2300 : 900 }, "server-response-time": { numericValue: 340 }, "largest-contentful-paint": { numericValue: mobile ? 4300 : 1900 }, "cumulative-layout-shift": { numericValue: 0.04 }, "total-blocking-time": { numericValue: mobile ? 420 : 90 },
        "unused-javascript": { id: "unused-javascript", title: "Reduce unused JavaScript", score: 0.3, scoreDisplayMode: "metricSavings", details: { overallSavingsMs: 900 } },
        "uses-optimized-images": { id: "uses-optimized-images", title: "Efficiently encode images", score: 0.2, scoreDisplayMode: "metricSavings", details: { overallSavingsMs: 1200 } },
        "render-blocking-resources": { id: "render-blocking-resources", title: "Eliminate render-blocking resources", score: 0.4, scoreDisplayMode: "metricSavings", details: { overallSavingsMs: 600 } },
        "color-contrast": { id: "color-contrast", title: "Background and foreground colors do not have a sufficient contrast ratio", score: 0, scoreDisplayMode: "binary", details: { items: [{}, {}] } },
        "heading-order": { id: "heading-order", title: "Heading elements are not in a sequentially-descending order", score: 0, scoreDisplayMode: "binary", details: { items: [{}] } } } } });
  }
  if (u.hostname === "oauth2.googleapis.com") return Response.json({ access_token: "sample" });
  if (u.hostname === "searchconsole.googleapis.com") return Response.json({}, { status: 404 }); // the made-up site has no index answers
  if (u.pathname.endsWith("/searchAnalytics/query")) {
    const { dimensions: [dim], endDate } = JSON.parse(init.body);
    return Response.json({ rows: dim === "query" ? SEARCHES.map(([q, position, impressions, clicks]) => ({ keys: [q], clicks, impressions, ctr: clicks / impressions, position }))
      : dim === "date" ? [{ keys: [endDate], clicks: 55, impressions: 2895, ctr: 55 / 2895, position: 14.2 }] : [] });
  }
  if (u.href === "https://api.anthropic.com/v1/messages") {
    const body = JSON.parse(init.body);
    if (body.tools) return Response.json({ model: body.model, stop_reason: "end_turn", usage: { input_tokens: 9000, output_tokens: 300, server_tool_use: { web_search_requests: 1 } }, content: webReply(body.messages[0].content) });
    const structured = claudeReply(body);
    const text = structured ? JSON.stringify(structured) : answerFor("claude", body.messages.map(m => typeof m.content === "string" ? m.content : m.content.map(c => c.text || "").join(" ")).join("\n"));
    return Response.json({ model: "claude-opus-5-5", stop_reason: "end_turn", usage: { input_tokens: 2000, output_tokens: 600 }, content: [{ type: "text", text }] });
  }
  if (u.href === "https://api.openai.com/v1/chat/completions") {
    const body = JSON.parse(init.body);
    return Response.json({ model: body.model, choices: [{ message: { content: answerFor("openai", body.messages.map(m => m.content).join("\n")) } }] });
  }
  if (RIVALS[u.hostname]) {
    if (u.pathname === "/") return html(RIVAL_PAGE(RIVALS[u.hostname]), 200, { "x-content-type-options": "nosniff", "strict-transport-security": "max-age=31536000" });
    if (u.pathname === "/llms.txt") return new Response(`# ${RIVALS[u.hostname]}\n\n> Family dentist in Bhubaneswar.`);
    return html("nf", 404);
  }
  if (u.hostname === "clinic-directory.example") return html("gone", 404);
  if (u.hostname === `www.${HOST}`) return new Response(null, { status: 301, headers: { location: `${S}${u.pathname}` } });
  if (u.hostname !== HOST) return html("not found", 404);
  if (u.protocol === "http:") return new Response(null, { status: 301, headers: { location: `${S}${u.pathname}` } });
  if (u.pathname === "/robots.txt") return new Response(`User-agent: *\nAllow: /\nSitemap: ${S}/sitemap.xml`);
  if (u.pathname === "/sitemap.xml") return new Response(`<urlset>${["/", "/about", "/services", "/services/dental-implants", "/services/root-canal", "/contact", "/team", "/blog/how-much-do-dental-implants-cost"].map(p => `<url><loc>${S}${p}</loc></url>`).join("")}</urlset>`, { headers: { "content-type": "application/xml" } });
  if (REDIRECTS[u.pathname]) return new Response(null, { status: 301, headers: { location: REDIRECTS[u.pathname] } });
  const body = PAGES[u.pathname];
  return body ? html(body, 200, SITE_HEADERS) : html("<h1>Page not found</h1>", 404);
};

// ─── run the real audit ───────────────────────────────────────────────────────
const { handleApi } = await import("../lib/api.js");
const { d1 } = await import("../lib/db.js");
const env = { ...process.env, DB: d1(process.env), ANTHROPIC_API_KEY: "sample", OPENAI_API_KEY: "sample", GOOGLE_CLIENT_ID: "sample", GOOGLE_CLIENT_SECRET: "sample" };
const jobs = [];
const ctx = { waitUntil: p => jobs.push(p) };
async function call(method, route, { body, cookie } = {}) {
  const h = { host: "heyranks.test", "user-agent": "Mozilla/5.0" };
  if (body !== undefined) h["content-type"] = "application/json";
  if (cookie) h.cookie = cookie;
  const res = await handleApi(new Request(`https://heyranks.test/api/${route}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env, ctx, route.split("?")[0]);
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null, cookie: (res.headers.get("set-cookie") || "").split(";")[0] };
}
const log = console.log; console.log = () => {}; console.error = () => {}; console.warn = () => {};
try {
  const cookie = (await call("POST", "auth/signup", { body: { name: "Sample Owner", email: "owner@sunrise-dental.example", password: "sample report owner 7", website: HOST } })).cookie;
  // Week 1 of the pass, so the plan starts at the beginning.
  await env.DB.prepare("UPDATE users SET plan = '180day', plan_expires_at = ? WHERE email = 'owner@sunrise-dental.example'").bind(new Date(Date.now() + 179.5 * 864e5).toISOString()).run();
  const siteId = (await call("GET", "sites", { cookie })).data.sites[0]?.id;
  if (!siteId) throw new Error("signup didn't add the site");
  await call("PATCH", `sites/${siteId}`, { cookie, body: { brand: "Sunrise Dental", market: "IN", keywords: ["dentist bhubaneswar", "dental implants bhubaneswar"], ai_questions: Q } });
  const { sealToken } = await import("../lib/gsc.js");
  await env.DB.prepare("UPDATE sites SET gsc_token = ?, gsc_property = ? WHERE id = ?").bind(await sealToken(env, "sample"), `sc-domain:${HOST}`, siteId).run();
  for (const d of Object.keys(RIVALS)) await call("POST", `sites/${siteId}/competitors`, { cookie, body: { website: d } });
  const start = await call("POST", `sites/${siteId}/audits`, { cookie, body: {} });
  if (start.status !== 202) throw new Error(`audit didn't start: ${JSON.stringify(start.data)}`);
  while (jobs.length) await jobs.shift();
  const rep = (await call("GET", `audits/${start.data.audit.id}`, { cookie })).data;
  if (rep.audit.status !== "complete") throw new Error(`audit ${rep.audit.status}: ${rep.audit.error}`);
  // Nothing account-specific in a public file.
  rep.sample = true;
  rep.audit.id = "sample"; rep.audit.site_id = "sample";
  rep.history = [{ id: "sample", finished_at: rep.audit.finished_at, score: rep.audit.score }];
  rep.integrations = { ...rep.integrations, dataforseo: { configured: false }, gbp: { configured: false } };
  for (const p of rep.pages || []) delete p.headers;
  writeFileSync("assets/sample-report.json", JSON.stringify(rep));
  const { auditReportInput, reportPdf } = await import("../lib/finalreport.js");
  writeFileSync("assets/sample-report.pdf", await reportPdf(await auditReportInput(env.DB, start.data.audit.id)));
  // The same report with a made-up agency's name and logo, for /white-label.
  await env.DB.prepare("INSERT INTO agency_brands (user_id, name, logo, updated_at) SELECT user_id, 'BrightPixel Digital', ?, created_at FROM sites WHERE id = ?")
    .bind(`data:image/jpeg;base64,${readFileSync("scripts/sample-agency-logo.jpg").toString("base64")}`, siteId).run();
  writeFileSync("assets/sample-white-label-report.pdf", await reportPdf(await auditReportInput(env.DB, start.data.audit.id)));
  log(`assets/sample-report.json: score ${rep.audit.score}, ${rep.findings.length} findings, ${rep.pages?.length} pages, ${(JSON.stringify(rep).length / 1024).toFixed(0)} KB`);
} finally {
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* locked on Windows: cleared on the next run */ }
}
process.exit(0);
