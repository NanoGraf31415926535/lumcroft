// The Privacy page: what Pagefold stores, who processes it, and how to erase it.
//
// Every sentence here matches what the code does: the shelf lives in Neon
// Postgres behind the Worker, the session belongs to Clerk, and the site is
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
      "Your sign-in session, kept by Clerk. Pagefold never sees your password, and it does not keep a copy of the session on your device.",
      "A theme choice and a few interface choices, kept in your browser. These stay on your device.",
    ],
  },
  {
    title: "Who processes it",
    lines: [
      "Clerk signs you in, with your email address or with Apple, GitHub or Google. Clerk keeps the account.",
      "Neon keeps the shelf database, with one row set for each account, separated by row level security.",
      "Cloudflare serves the site and runs the small service that reads and writes the shelf.",
      "No other company receives your books or your reading.",
    ],
  },
  {
    title: "What Pagefold does not do",
    lines: [
      "There are no adverts and no trackers, and no data is sold or shared for marketing. Cloudflare, the host, may count visits without cookies.",
      "No tracker follows you from another site. The page loads its own files and the fonts that come with it.",
      "A book you open from your own files is sent to the shelf service only when you add it there.",
    ],
  },
  {
    title: "How to erase it",
    lines: [
      "Open Account in the app and choose Delete account. It calls DELETE /v1/me, which erases your shelf from the database and asks Clerk to delete the account.",
      "If Clerk cannot delete the account, the page says so and the shelf is still erased. Write to the address below and the account is removed by hand.",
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
      "Plain words about the data Pagefold keeps, who keeps it, and how to remove it. Last changed 14 December 2026.",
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
