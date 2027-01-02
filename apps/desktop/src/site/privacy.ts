// The Privacy page: what Lumcroft stores, who processes it, and how to erase it.
//
// Every sentence here matches what the code does: the shelf and sign in live
// in Neon Postgres behind the Cloudflare Worker, the site is served by
// Cloudflare Pages, there are no adverts, and Google Analytics 4 runs only
// after the visitor allows analytics cookies.

import { analyticsChoiceControl } from "../analytics";
import { SITE } from "./frame";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

interface Part {
  title: string;
  lines: string[];
}

const PARTS: Part[] = [
  {
    title: "What Lumcroft stores",
    lines: [
      "Your account: your email address, a slow hash of your password with a salt, your account type (reader or publisher), a publisher display name if you set one, your email notification switch, and the times of your account creation and last sign in. The live site is https://lumcroft.pages.dev.",
      "Your sign in: a hash of your session token, hashes of any six digit sign in code, and hashes of any password reset link. Lumcroft never keeps the raw token or code.",
      "Your shelf: the books you add (id, title, author, format, location, source, dates, cover address, collections and store data), collections, reading positions, highlights and notes (including their text and character range), bookmarks, ratings and rating notes, reading sessions, saved web pages (address, title and text), reader settings, chosen copies, and daily reading stats (day, seconds, pages and books finished).",
      "If you publish books: the book details, the EPUB or PDF file, the cover image, the extracted text and preview, the word count, the price in pence, your Reddit feedback consent, and the date you accepted the publisher terms.",
      "Purchases and payouts: for a paid book, the Stripe Checkout session and payment ids, amount, currency, card fee, refund id, status and dates, with a snapshot of the book title and publisher name. For a publisher payout, the month, status, reference and paid date.",
      "Notifications: your notices, their read state, and the time they were emailed.",
      "API keys and MCP: each key's name, prefix, a SHA-256 hash of the key (never the key itself), scopes, expiry, creation, rotation, last used time and IP address, revocation time and reason, daily request counts per key and route group, and an append-only audit record of key and publishing actions. The full key is shown once when it is made and is never emailed or logged.",
      "Rate limit counters: your IP address and a counter, kept in Postgres for at most two days. Lumcroft does not store your user agent. The IP address is used only to stop abuse and to keep the free services inside their limits.",
      "On your device only: your theme choice, your language choice and your analytics choice in browser storage. Your own EPUB or PDF files stay on the device where you opened them.",
    ],
  },
  {
    title: "Fanbases and comments",
    lines: [
      "Your fanbase: if you are an author, the fanbase name, short description, public address and dates. Membership: the fanbases you join and when. Posts: the author's post title, text and pin state.",
      "Your comments: the comment text, the post, one level of reply, the time, whether it is visible, waiting for review, hidden or removed, and whether it had links. Reactions: which comment you reacted to and whether it was like or love.",
      "Moderation: reports you send or receive (the reason, any note, the status and the outcome), bans from a fanbase (who banned, the reason and the date), and an account comment lock set by an admin. Moderators record the reason for a hidden or removed comment.",
      "Email check: the time your email address was verified. The six digit check code is stored as a hash only, like a sign in code.",
      "Public view: your comment display name is your public reader profile name when you have made that profile public, otherwise the display name on your account, otherwise 'A Lumcroft reader'. Fanbase posts and visible comments are public. Pending, hidden and removed comments are not shown publicly.",
      "Rate limits: comment counts are kept per account and per connection address in the same counter table as sign in limits. Fanbases have no image or file uploads in this version.",
    ],
  },
  {
    title: "Caches that are not tied to your account",
    lines: [
      "Translation cache: the hash of a paragraph, its source and target language, the translated text, and the detected language.",
      "AI cache: the hash of a task, model name and text, the answer, and the time it was made.",
      "Book caches: Open Library book descriptions and edition language counts, and public reader talk posts from Reddit and Hacker News, kept with the book title, author and language for up to seven days.",
      "Store index: public book details and cover addresses from the free book sources, shipped with the site. No account data is in these caches or in the store index.",
    ],
  },
  {
    title: "Who processes data, and what each one receives",
    lines: [
      "Cloudflare Pages and Cloudflare Workers: serve the site and run the shelf, fetch, email and AI service. Cloudflare sees each request: your IP address, browser details and the address you open. The Pages proxy passes your IP address to the shelf Worker for rate limits.",
      "Neon Postgres: keeps the database described above. The database address is a Worker secret and never reaches a browser.",
      "Brevo, with Resend as a fallback: send account and notification emails (welcome, sign in code, password reset, new sign in or password change notice, and notifications). They receive your email address and the email content.",
      "Stripe: handles paid book payments and refunds. Stripe receives your email address and payment details for the Checkout, and sends Lumcroft the payment status, ids, amount, currency and fee. Lumcroft never sees your full card number. Book purchases are one-time payments. There is no subscription and no recurring charge.",
      "Telegram: if you choose Telegram on the Contact page, the Worker sends your name, reply email if you give one, and your message to the developer's private Telegram chat. Telegram and the developer then hold that message.",
      "Formspree: if you choose email on the Contact page, your name, reply email if you give one, and your message go to Formspree, which forwards them to the developer's mailbox.",
      "Google Translate and MyMemory: receive the book text you ask to translate, with language codes, through the Lumcroft Worker. If the Worker translation is unavailable, the browser can ask Google Translate directly, and then Google also sees your IP address.",
      "Groq, through Lumcroft's own AI proxy: receives the text and task you send to Ask AI (for example summarise or explain). The request carries no account email. The proxy is a Cloudflare Worker and holds the Groq key.",
      "Open Library: receives the book title and author searched for the About section and edition language count. Reddit and Hacker News (Algolia): receive the book title and author searched for reader talk. None of these lookups include your account email.",
      "Project Gutenberg, Internet Archive, Standard Ebooks and Ebooks libres et gratuits: when you download a free store book, the Lumcroft Worker asks the source for the file. The source sees the Worker, not your IP address.",
      "Bing, Mwmbl and Wikipedia: receive the words you type in the Lumcroft web search, through the fetch Worker. A web page you paste is fetched by the same Worker; the site you open sees the Worker, not your IP address.",
      "dictionaryapi.dev: receives the word you look up from your browser, and the answer is kept on your device for next time.",
      "GitHub: Lumcroft links to its public repository and licence. No personal data is sent to GitHub by those links.",
      "Read aloud uses the voices that your browser or device provides. Lumcroft has no speech service of its own.",
    ],
  },
  {
    title: "What Lumcroft does not do",
    lines: [
      "There are no adverts, and no data is sold or shared for marketing. Lumcroft has no Meta pixel and no tag manager. It uses Google Analytics 4 for site analytics only after you allow it, as the section below explains.",
      "Apart from the Google Analytics cookies that are set only after you allow them, the only cookie Lumcroft sets is the sign in cookie, pagefold_session. It is HttpOnly, Secure and SameSite=Lax, and scripts on the page cannot read it. Your analytics choice is kept in your browser storage, not in a cookie.",
      "Lumcroft accounts are for people aged 13 and over. Lumcroft shows no ads to anyone, including adults.",
      "If a publisher is under 18, a parent or guardian must agree to the publisher terms and the paid book sales on their behalf.",
    ],
  },
  {
    title: "Paying for books and cancelling",
    lines: [
      "A paid book is a one-time purchase through Stripe Checkout. Lumcroft has no subscriptions and no recurring charges, so there is nothing to cancel after a purchase.",
      "Before you pay, Stripe Checkout shows the price in pounds sterling. The purchase is complete when Stripe confirms the payment.",
      "If a paid book will not open or does not match its listing, write to " + SITE.email + " and Lumcroft will look at a refund. A refund goes back through Stripe to the original payment method, and the paid book is then locked again.",
      "Publisher sales are split 50/50 of net revenue after card fees and refunds, each month, as the publisher terms say.",
    ],
  },
  {
    title: "How to erase your account",
    lines: [
      "Open Account in the app and choose Delete account. It calls DELETE /api/v1/me and asks you to confirm first.",
      "Deleting the account erases your shelf, saved pages, highlights, notes, bookmarks, ratings, reading sessions, reading stats, collections, settings, chosen copies, notifications, publisher terms acceptance and sign in sessions. It deletes your email address, password hash, publisher display name and notification setting, and any sign in codes or reset links.",
      "A publisher book with no purchase history is deleted with its file, cover and text. A book with a purchase history stays unpublished for accounting, with its file, cover and extracted text removed.",
      "Purchases and payouts that Stripe and tax rules need are kept without your personal details: amount, currency, dates, Stripe ids, status, book title, an anonymous random account id, and the publisher name replaced with Lumcroft publisher. Your email address, name, password and book files are gone.",
      "If you have paid sales or an unsettled payout as a publisher, Lumcroft asks you to settle or refund them first so the accounting record stays correct.",
      "Signing out deletes the session at once and clears the cookie. The shelf stays until you delete the account.",
    ],
  },
];

export function privacyPage(): HTMLElement {
  const page = el("main", "site-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "Privacy"),
    el(
      "p",
      "page-lead",
      "Plain words about the data Lumcroft keeps, who receives it, and how to remove it. Last changed 26 December 2026.",
    ),
  );
  page.append(head);

  const body = el("div", "prose");
  for (const part of PARTS) {
    const section = el("section", "prose-part");
    section.append(el("h2", undefined, part.title));
    for (const line of part.lines) {
      section.append(el("p", undefined, line));
    }
    body.append(section);
  }

  const analytics = el("section", "prose-part");
  analytics.id = "analytics";
  analytics.append(
    el("h2", undefined, "Analytics and cookies"),
    el(
      "p",
      undefined,
      "Lumcroft uses Google Analytics 4 (measurement ID G-TZNCH80HQ) to understand real traffic and see which buttons people click. It collects the pages you view, the buttons and links you click (the event name and simple details such as a book title or a platform), an approximate location taken from your IP address, and details of your device and browser.",
    ),
    el(
      "p",
      undefined,
      "Google Analytics sets first-party cookies such as _ga and _ga_TZNCH80HQ to tell visits apart. The Google tag does not load and these cookies are not set until you choose Allow analytics in the cookie notice. If you choose Only essential, or do not choose, Google Analytics never loads. The tag loads only on the live site, never on localhost or a preview.",
    ),
  );
  const googleLine = el("p");
  const googleLink = el("a", undefined, "Google's privacy policy");
  googleLink.href = "https://policies.google.com/privacy";
  googleLink.target = "_blank";
  googleLink.rel = "noreferrer";
  googleLine.append(
    document.createTextNode("Google processes this analytics data as a service provider for Lumcroft. Read "),
    googleLink,
    document.createTextNode("."),
  );
  analytics.append(
    googleLine,
    el("p", undefined, "Lumcroft sends no email address, password, book contents or contact message to Google Analytics. You can change your choice at any time:"),
    analyticsChoiceControl(),
  );
  body.append(analytics);

  const contact = el("section", "prose-part");
  contact.append(el("h2", undefined, "Who to ask"));
  const line = el("p");
  const mail = el("a", undefined, SITE.email);
  mail.href = `mailto:${SITE.email}`;
  line.append(document.createTextNode("Artem Sakhniuk keeps Lumcroft. Write to "), mail, document.createTextNode(" about anything on this page, including a privacy question or a deletion request."));
  contact.append(line, el("p", undefined, "Lumcroft is free and open source. The code is public, so you can check each sentence above. Read the Terms for the rules of use."));
  body.append(contact);

  page.append(body);
  return page;
}
