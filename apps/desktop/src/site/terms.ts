// The Terms page: plain rules for readers, buyers and publishers.
//
// The rules match the code and the published behaviour: accounts are for
// people aged 13 and over, paid books are one-time Stripe payments, there are
// no subscriptions, no adverts, and Google Analytics 4 only after consent.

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
    title: "Who can use Lumcroft",
    lines: [
      "Lumcroft accounts are for people aged 13 and over. You must confirm this when you create an account. Do not create an account if you are under 13.",
      "If you are under 18 and want to publish a book, sell a book or receive a payout, a parent or guardian must agree to these terms and to the publisher terms for you.",
      "Lumcroft shows no adverts and has no ad tracking. It uses Google Analytics 4 to count visits and clicks only after you choose Allow analytics in the cookie notice. It has no Meta pixel and no tag manager. The Privacy page explains what Google Analytics collects and how to change your choice.",
    ],
  },
  {
    title: "Your account",
    lines: [
      "Give a real email address that you can use, and keep your password private. You are responsible for what happens through your account.",
      "You can sign out at any time. Signing out ends the session at once and the shelf stays. To remove your data, choose Delete account on the Account page. The Privacy page explains exactly what is erased and what accounting records stay.",
      "Lumcroft may close an account that is used for abuse, fraud or illegal content.",
    ],
  },
  {
    title: "Books and the store",
    lines: [
      "The free store lists public domain and freely licensed books from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits. Each listing shows its source and licence. The download comes from the source's own address.",
      "Publisher books are uploaded by their publisher. A publisher must own the book or control the rights to sell it. Lumcroft reviews each book before it appears in the store and may hold or remove a book for rights or abuse problems.",
      "A paid book is a one-time purchase through Stripe Checkout. Lumcroft has no subscriptions, no membership and no recurring charges. There is nothing to cancel after you buy a book.",
      "The price is shown in pounds sterling before you pay. Stripe handles the card payment. Lumcroft does not see your full card details.",
    ],
  },
  {
    title: "Refunds and cancelling",
    lines: [
      "There is no subscription to cancel. A book purchase is a single payment and Lumcroft does not charge you again.",
      "If a paid book will not open or does not match its listing, write to " + SITE.email + " and Lumcroft will look at a refund. A refund is paid through Stripe to the original payment method, and access to the paid book is removed.",
      "Your consumer rights in the UK and the EU still apply. Nothing in these terms takes those rights away.",
    ],
  },
  {
    title: "Publisher terms",
    lines: [
      "By publishing on Lumcroft you confirm that you own the book or control the rights to sell it. You allow Lumcroft to sell the book and deliver it to buyers. Lumcroft and the publisher split net revenue after card fees and refunds 50/50 each month. Lumcroft may remove or hold a book for rights or abuse problems.",
      "If you are under 18, a parent or guardian must agree to these publisher terms and to the paid sales for you.",
      "Lumcroft records each payout with its month, a reference and the paid date. Lumcroft may ask for the details it needs to pay you and to meet tax and accounting rules.",
    ],
  },
  {
    title: "Fanbases and user content",
    lines: [
      "A fanbase is an author's public page on Lumcroft. Only the fanbase author creates posts. Any signed in reader can comment; reading is public. Fanbases are for book talk and friendly discussion.",
      "Fanbases do not allow image or file uploads. Do not post spam, adverts, abuse, threats, hate, private information, nudity or sexual content, or links to such content. Links in comments are limited, and a comment with links goes to the author for review first.",
      "An account must have a verified email address before it can comment. Comments are rate limited per account and per connection. New accounts have tighter limits. A built-in filter blocks spam, slurs and nudity before a comment is posted.",
      "Comments from new or flagged accounts wait in a review queue for the fanbase author. Every comment has a Report button with the reasons spam, abuse, nudity or sexual content, and other. Reports go to the fanbase author and to the Lumcroft admin.",
      "The fanbase author can delete comments and ban accounts from their fanbase. An admin can hide comments, ban accounts from commenting and see every report. Repeated fanbase bans lock commenting on the account. A moderator records the reason when a comment is hidden or removed.",
    ],
  },
  {
    title: "The service",
    lines: [
      "Lumcroft is free and open source under the MIT licence. Some features depend on other services, such as translation, search, book descriptions and payments, and may be unavailable at times. Lumcroft tries to keep the service working but does not promise it will always be available.",
      "These terms may change as Lumcroft changes. The date below shows the last change. If a change matters, it is noted in What's new on the site.",
      "Questions about these terms go to " + SITE.email + ".",
    ],
  },
];

export function termsPage(): HTMLElement {
  const page = el("main", "site-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "Terms"),
    el(
      "p",
      "page-lead",
      "Plain rules for using Lumcroft, buying a book and publishing a book. Last changed 2 January 2027.",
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
  line.append(document.createTextNode("Artem Sakhniuk keeps Lumcroft. Write to "), mail, document.createTextNode(" about these terms or a book purchase."));
  contact.append(line, el("p", undefined, "Read the Privacy page to see what data Lumcroft keeps and how to erase it."));
  body.append(contact);

  page.append(body);
  return page;
}
