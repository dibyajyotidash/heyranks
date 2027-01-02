# Changelog

## Unreleased (2 January 2027)

### Added
- **Partner referrals:** partners share a link (`?ref=CODE`) and earn a share of each 180-Day Pass (`REFERRAL_PCT` in `lib/plans.js`).
  Admin, Partners adds partners and shows their sales, what is due after the refund period, and what was paid. Terms in section 2b.

### Changed
- **Which AI we ask:** pages, free check, dashboard, reports, PDFs and the API now say "AI assistant", without a company or model name,
  also for results saved earlier. Admin and the privacy policy still name them.

- **AI wording:** the home page title no longer names ChatGPT and Gemini, and the assistant logos say that the free check doesn't ask
  all of them. Pricing and About describe the free check like the FAQ: 3 answers from memory and one with a web search.
- **Guides:** each one names its author, the HeyRanks team, and links to About.
- **Agencies:** pages promise the agency's name and logo on PDF reports only, and say that reports are in English.
- **"We do it for you" price:** outside India the page says that it's charged in rupees.
- **Lifetime Founder:** the 30 days' notice moved from the refund page to the terms.

### Fixed
- **Phones:** every public page has a menu button.
- **Instagram icon:** removed from the footer until HeyRanks has its own account (it opened DexoSoft Solutions').
- **Menu on public pages:** someone who is logged in now sees their account there, linking to the dashboard, instead of "Log in".
- **Buying while logged in:** buy buttons go straight to the payment page, not through sign-up.
- **Pay button:** works again after going back from the payment page (it stayed on "Opening payment…"), and says so when
  Cashfree can't open.
- **Checkout:** "Log out" works (it showed an error), and the page says which account is paying.

## Unreleased (1 January 2027)

### Added
- **Free check:** "Check it yourself" shows the exact question we asked, opens ChatGPT with it filled in, and copies it for Gemini and Claude.
- **Dashboard:** "Since you started" puts the plan's first full report next to the latest: score, AI answers naming the business and fixes
  confirmed on the website. Only like with like is compared, and a drop is shown as a drop.
- **White-label:** an agency's PDF reports carry its own name and logo instead of ours. An admin switches it on (Admin, Manage);
  the agency then adds its logo under Account, Your branding. Emails and the online report still show HeyRanks.
- **Agencies with several websites:** Admin, Manage sets how many websites an account covers, on any paid plan. The monthly limit on
  AI costs then applies to each website, and rescans, audits and re-checks grow with the number. These accounts renew by email, not
  with the single-website pass.
- **Blog:** a directory of open-source SEO, AEO and GEO agent skills (`/open-source-seo-skills`), with every repository and licence checked.
- **White-label page:** a sample PDF with a made-up agency's brand, clearer buttons and a shorter form.

- **Meta Pixel:** on for the HeyRanks dataset (`META_PIXEL_ID` overrides it), with a Meta entry in the privacy policy. Emails, sign-in and
  reset links and the website someone typed are taken off the page address first, and it never loads on the log-in and password pages.

### Changed
- **Prices:** visitors in India see rupees on every page (₹999, ₹4,999), not only at checkout. Everyone else sees dollars.
- **Free check result:** opens with "AI did not name you" when it didn't, then who it named, then one main button to get the fixes with
  its price. A good homepage score no longer hides a missing AI mention.
- **Price outside India:** $30 instead of $29 once the launch offer ends. India stays at ₹999, shown as $12.

## Unreleased (30 December 2026, second change)

### Added
- **Home page story:** "You get simple fixes" now says how often and for how long: a report every Monday for 180 days, up to 5 fixes each.
- **Home page:** a "Chat on WhatsApp" button to our own WhatsApp, where a person replies (`WA_NUMBER` in `assets/support.js`).
- **Home page:** "Recently checked with HeyRanks", a moving strip of real free checks from the last 30 days by kind of business, city
  and score. Never a name or website. Our own websites, big brands and checks we can't place are left out; hidden below 5.
- **Free check:** checking the same website again within 7 days asks for an email or WhatsApp number, then shows how the score changed
  and what is still open. Never asked twice in the same browser. The admin marks these websites "rescanned".
- **Free limits:** a website can be checked free 3 times in 30 days in all, whoever runs the checks. A free account gets 3 checks a
  calendar month for its website, and one before its email is confirmed. Paid plans keep their limits; admin and test accounts have none.
- **Free report:** the free PDF, email and free account list every issue, with the steps and code for the top 3. The rest say "Fix
  included in the 180-Day Pass". A paid plan gets every fix for its own website; admin and test accounts for any.

- **Checkout:** an admin can open the dollar checkout from India to test it (`test_country` on `POST /api/checkout`). Ignored for
  everyone else.

### Added
- **Home page:** a 25-second moving story under the search shows what HeyRanks does in five steps, with the AI assistants people
  ask. It is drawn in HTML and CSS (no video file), can be paused, and stands still for people who turn animations off.

### Fixed
- **Scanner:** analytics started from a site's own script file, or seen loading in the speed test, now counts as found. PostHog added.
- **Scanner:** the speed test runs on the address visitors end up on (example.com -> www.example.com), so its redirect no longer
  lowers the score. Links that redirect twice or more are still reported.
- **Scanner:** software and online shops aren't asked for opening hours, and get review sites that fit them (Trustpilot, G2,
  Capterra, Product Hunt) instead of Google.
- **Home page:** Google's and Meta's scripts start at the first touch, or 4 seconds after loading; at once on checkout and payment.
  Support hours are in the footer. Links in emails go straight to www.heyranks.com.
- **Admin:** a real person who adds one of our websites to their account counts as a sign-up again. Only admins, accounts marked as
  test and our own email addresses are left out.

## Unreleased (30 December 2026)

### Added
- **Free check:** right after the rank, who Claude named and in how many of its 3 answers, with your own website in the same list.
- **Free check:** "Get your full report" takes an email address or a WhatsApp number. An email gets the PDF straight away; a WhatsApp
  number is saved for a person to follow up. Admin → Visitors shows the contact next to the scan, and in the CSV.
- **Admin:** our own accounts, websites and visits are left out of the numbers, unless "Include my own/test data" is ticked. Any
  account can be marked as a test under Manage. Visitors are now counted per person per day, not once per page.
- **Admin:** failed and partial audits are listed with the website, the step and the real cause.

### Fixed
- **Full audit:** a website whose firewall turns our crawler away gets a report on everything that doesn't need its pages (email,
  domain, certificate, speed, AI answers) and how to let us in. It used to get nothing.
- **Full audit:** a website that's down for a moment is tried 3 times, an unexpected error is tried again from the same step, and a
  failed weekly audit runs again the next day instead of the next week.
- **Contact, white-label and business forms:** the sixth message in an hour said "Thanks, we've received your requests" although it wasn't saved or emailed. It now says it was not sent.
- The same forms refuse a name with no letters, a message with no words, and a name or message that is too long. Pasted text used to be cut without a warning.
- Email addresses with an empty part in the domain (`a@mail..com`) are refused on every form.

## Unreleased (branch `claude/project-thread-n18v5a`, 24 December 2026)

### Added
- **Payment for "We do it for you":** clients pay ₹4,999 at `/checkout?plan=dfy`, after confirming the list of work was agreed. The
  180-Day Pass switches on by itself. The page isn't linked anywhere: send it to the client.

### Changed
- **Contact page:** WhatsApp, phone and email first, a message form (saved in Admin and emailed to both our inboxes), hours and a map link.
- **Email address:** the site, our emails and their replies all use info@heyranks.com (a GoDaddy mailbox) instead of hello@dexosoftsolutions.com and reports@heyranks.com.
- **Footers:** the grievance officer line is only in the privacy policy now.
- **Google Ads:** paid orders are reported to the Purchase conversion, for visitors in the six countries the ads run in.
- **Price outside India:** $29 once the launch offer ends and dollar payments are on; India stays at ₹999, shown as $12.
- **Prices:** dollars on every page and rupees at checkout for buyers in India, filled in by one script (`assets/price.js`) on every public page. When the
  launch offer ends on 31 December 2026 the 180-Day Pass is a plain ₹999 ($12), with nothing struck through.
- **Free check:** Claude also answers once from a web search, shown as its own column. A name with no website that the
  search didn't find, given by a minority of the answers, is counted but not listed. Two names for one business are joined.
- **Free check result:** the top three fixes sit under the rank, weak areas show their percentage, sites we couldn't open go
  last, and the page says what isn't measured (Google Business Profile, reviews, listings, mentions).
- **Home page:** the search and the six checks only, each check with a line on what it tells you.
- `USER_MONTHLY_COST_CAP_USD` defaults to $1 (was $3); `FREE_AI_CHECK_COST_CAP_USD` to $0.20 (was $0.15).

### Fixed
- The chat buttons covered "Start free analysis" on phones, and the WhatsApp tip had a white heading on white.
- "Recently audited" listed four preset websites with no saved audit.
- The sample report had no title, description or readable text for search engines, and was marked noindex.
- Unsourced claims on the dentist and restaurant pages.

## Unreleased (branch `claude/report-charts`)

### Added
- Full-site report charts, all drawn from data the audit measured (nothing estimated):
  open issues by severity and by category; crawled pages by HTTP status, click depth and words per
  page; pages with the most issues; Core Web Vitals against Google's good / needs-improvement / poor
  thresholds (real-user p75 where Google has it, lab otherwise, labelled); keyword position
  distribution; homepage score and mobile speed vs competitors; AI share of voice.
- CSV export of all issues, crawled pages and ranked keywords (spreadsheet formula injection escaped).

### Fixed
- The report crashed for a site that never saved AI questions: the NULL column came back as `null`
  and the page called `.join()` on it. `parseJson` now returns the fallback for NULL.


## Unreleased (branch `claude/project-thread-tvxpmy`, 12 December 2026)

### Fixed
- **Free AI check failing with a 503.** The Claude helper now retries once without the refusal-fallback
  beta if the account rejects it, and once with the default model if `FREE_AI_MODEL` /
  `HEYRANKS_CLAUDE_MODEL` names a model the key can't use. Billing and auth errors still fail at once.
- **Admin → Overview** shows a red banner when the free AI check is failing or the key is missing,
  with Anthropic's own error text and the time of the last success.
- **Rate limits could be bypassed on Vercel** by sending a fake `cf-connecting-ip` header. That header
  is now trusted only on Cloudflare.
- Admin coupon routes returned 500 for admins defined by `ADMIN_EMAILS`.
- A request with `Origin: null` got a 500 instead of a 403.
- "No analytics detected" now reads "No analytics found in the page HTML" and says script-injected or
  server-side analytics can't be seen.

### Changed
- **Guarantee:** "Full refund if AI still doesn't name you at day 180" is replaced everywhere by a
  14-day money-back guarantee. Passes bought before 12 December 2026 keep the guarantee they were sold
  with (refund policy and terms). Homepage FAQ explains why no one can guarantee an AI mention.
- The "What's holding you back?" survey appears only 45 s after a free check, and never while a form
  field has focus.
- The live counters appear only once 500+ websites have been checked.

### Added
- `AUDIT_REPORT.md`, `IMPLEMENTATION_PLAN.md`, `TEST_REPORT.md`, `DEPLOYMENT_GUIDE.md`.
- `test/ai-resilience.test.js` (6 tests).

## Branch claude/usd-pricing: configurable prices, optional USD charging
- The 180-Day Pass price is set in one place: `PRICE_180DAY_INR` (rupees) and `PRICE_180DAY_USD` (dollars) in Vercel, defaulting to ₹2,549 / $30 (raised from ₹849 / $10 on 14 Dec 2026). Pages use `{{P180_…}}` tokens that the build and the dev server fill in, so titles, JSON-LD, terms, llms.txt, the chat widget and emails all show the same price. Redeploy after changing a price.
- `CASHFREE_USD=1` charges visitors outside India in US dollars through Cashfree. Set it only after Cashfree has approved international payments on the account. Without it everyone is charged in rupees, as before.
- `/api/config` returns the visitor's `price` {currency, amount}; checkout, signup and coupons use it. An open order is reused only at the same currency and amount.
- "approx. US$10" wording replaced with "$X outside India", since the two prices are set separately.
- `PRICE_DISPLAY=USD` shows every visitor the dollar price (and the launch offer in dollars). Indian cards are still charged the rupee price; checkout says "You'll be charged ₹X (Indian rupees) for $Y USD" before paying.
