// Sends one sample HeyRanks weekly WhatsApp message, to check the Twilio setup end to end.
// Put the TWILIO_* settings in .env.local (git-ignored), then:
//   node --env-file=.env.local scripts/whatsapp-test.mjs +919876543210
// Uses the approved template when TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID is set, otherwise free text
// (free text only arrives in the Twilio sandbox, or within 24 hours of that number messaging you).
const { sendWhatsApp, whatsappWeeklySummary } = await import("../lib/core.js");

const to = process.argv[2];
if (!to) { console.error("Usage: node --env-file=.env.local scripts/whatsapp-test.mjs +919876543210"); process.exit(1); }
const env = process.env;
const msg = whatsappWeeklySummary({ id: "sample", hostname: "example.com" },
  { score: 72, issues: [{ label: "Add opening hours to your Google profile" }, { label: "Add a FAQ page" }] }, 66,
  "Week of 7 Dec", env.SITE_URL || "https://www.heyranks.com", env.TWILIO_WHATSAPP_WEEKLY_TEMPLATE_SID || null);
console.log(msg.contentSid ? `Template ${msg.contentSid} with ${JSON.stringify(msg.variables)}` : `Free text:\n${msg.text}`);
const r = await sendWhatsApp(to, msg, env);
console.log(r.ok ? `Sent. Twilio message ${r.sid}. Check its delivery in Twilio Console → Monitor → Messaging.` : `Not sent: ${JSON.stringify(r)}`);
process.exit(r.ok ? 0 : 1);
