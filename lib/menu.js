// The phone menu of every public page except the home page and How it works, which have their own. {{MENU_BTN}} is the
// button in the bar and {{MENU}} the links it opens; the build and the dev server fill them in, like {{SOCIAL}}.
// assets/menu.js opens and closes it, and the look is in assets/theme.css.
const LINKS = [["/how-it-works", "How it works"], ["/pricing", "Pricing"], ["/how-it-works#faq", "FAQ"], ["/white-label", "For agencies"],
  ["/business", "For multi-site businesses"], ["/blog", "Blog"], ["/about", "About us"], ["/contact", "Contact us"], ["/login", "Log in"]];

const BUTTON = `<button type="button" class="menu-btn" id="menu-btn" aria-expanded="false" aria-controls="menu" aria-label="Menu"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button>`;
const MENU = `<div class="menu" id="menu" hidden><div class="menu-in">
    <a href="/sample-report" class="menu-hl"><span class="dot" aria-hidden="true"></span>See a full sample report →</a>
    ${LINKS.map(([href, text]) => `<a href="${href}">${text}</a>`).join("\n    ")}
  </div></div><script src="/assets/menu.js" defer></script>`;

export const fillMenu = html => html.replaceAll("{{MENU_BTN}}", BUTTON).replaceAll("{{MENU}}", MENU);
