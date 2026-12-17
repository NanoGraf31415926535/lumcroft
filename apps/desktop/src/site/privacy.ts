// The Privacy page: what Pagefold stores, who processes it, and how to erase it.
//
// Every sentence here matches what the code does: the shelf lives in Neon
// Postgres behind the Worker, the session belongs to our own sign in, and the site is
// served by Cloudflare Pages. There are no adverts and no trackers.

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
    title: "What Pagefold stores",
    lines: [
      "Your shelf, in a database: the books you added, their title and author, where you stopped, your reading sessions, your collections, your ratings and your reader settings. The shelf is kept in Neon Postgres, not on your computer.",
      "Your sign-in session, kept as a hashed token in our own database. Your password is stored only as a slow hash with a salt, and the session cookie is not readable by scripts on the page.",
      "A theme choice and a few interface choices, kept in your browser. These stay on your device.",
    ],
  },
  {
    title: "Who processes it",
    lines: [
      "Pagefold signs you in itself, with your email address and a password. The account and its hashed password live in the same database.",
      "Neon keeps the shelf database, with one row set for each account, separated by row level security.",
      "Cloudflare serves the site and runs the small service that reads and writes the shelf.",
      "No other company receives your books or your reading.",
    ],
  },
  {
    title: "What leaves Pagefold",
    lines: [
      "Translated text goes to a translation service. Pagefold sends the chapter through its own service first, which passes it to Google Translate; if that is unavailable, the browser asks Google Translate directly.",
      "Dictionary words go to dictionaryapi.dev, and the answer is kept on your device for next time.",
      "Reddit comments load only when you allow them: on a public-domain store book when reader talk loads, and for a publisher book only when the publisher allowed Reddit feedback.",
      "The Ask AI panel sends the passage or question you give it through Pagefold's AI service.",
      "A pasted web page is fetched by Pagefold's fetch service. A store download comes from the book's public source.",
    ],
  },
  {
    title: "What Pagefold does not do",
    lines: [
      "There are no adverts and no trackers, and no data is sold or shared for marketing. Cloudflare, the host, may count visits without cookies.",
      "No tracker follows you from another site. The page loads its own files and the fonts that come with it.",
      "A book you open from your own files is kept on the device where you opened it and is not copied to another device. Store books and saved pages live with your account.",
    ],
  },
  {
    title: "How to erase it",
    lines: [
      "Open Account in the app and choose Delete account. It calls DELETE /v1/me, which erases your shelf, your sign in and every session from the database.",
      "Signing out deletes the session at once and clears the cookie.",
      "Signing out ends the session at once. The shelf stays until you delete the account.",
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
      "Plain words about the data Pagefold keeps, who keeps it, and how to remove it. Last changed 17 December 2026.",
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

  const contact = el("section", "prose-part");
  contact.append(el("h2", undefined, "Who to ask"));
  const line = el("p");
  const mail = el("a", undefined, SITE.email);
  mail.href = `mailto:${SITE.email}`;
  line.append(document.createTextNode("Artem Sakhniuk keeps Pagefold. Write to "), mail, document.createTextNode(" about anything on this page."));
  contact.append(line, el("p", undefined, "Pagefold is free and open source. The code is public, so you can check each sentence above."));
  body.append(contact);

  page.append(body);
  return page;
}
