// The Terms page: plain rules for readers, buyers and publishers.
//
// The rules match the code and the published behaviour: accounts are for
// people aged 13 and over, paid books are one-time Stripe payments, there are
// no subscriptions, and there are no adverts or trackers.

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
    title: "Who can use Pagefold",
    lines: [
      "Pagefold accounts are for people aged 13 and over. You must confirm this when you create an account. Do not create an account if you are under 13.",
      "If you are under 18 and want to publish a book, sell a book or receive a payout, a parent or guardian must agree to these terms and to the publisher terms for you.",
      "Pagefold keeps no adverts and no tracking for anyone. It has no Meta pixel, no Google Analytics and no tag manager.",
    ],
  },
  {
    title: "Your account",
    lines: [
      "Give a real email address that you can use, and keep your password private. You are responsible for what happens through your account.",
      "You can sign out at any time. Signing out ends the session at once and the shelf stays. To remove your data, choose Delete account on the Account page. The Privacy page explains exactly what is erased and what accounting records stay.",
      "Pagefold may close an account that is used for abuse, fraud or illegal content.",
    ],
  },
  {
    title: "Books and the store",
    lines: [
      "The free store lists public domain and freely licensed books from Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks libres et gratuits. Each listing shows its source and licence. The download comes from the source's own address.",
      "Publisher books are uploaded by their publisher. A publisher must own the book or control the rights to sell it. Pagefold reviews each book before it appears in the store and may hold or remove a book for rights or abuse problems.",
      "A paid book is a one-time purchase through Stripe Checkout. Pagefold has no subscriptions, no membership and no recurring charges. There is nothing to cancel after you buy a book.",
      "The price is shown in pounds sterling before you pay. Stripe handles the card payment. Pagefold does not see your full card details.",
    ],
  },
  {
    title: "Refunds and cancelling",
    lines: [
      "There is no subscription to cancel. A book purchase is a single payment and Pagefold does not charge you again.",
      "If a paid book will not open or does not match its listing, write to " + SITE.email + " and Pagefold will look at a refund. A refund is paid through Stripe to the original payment method, and access to the paid book is removed.",
      "Your consumer rights in the UK and the EU still apply. Nothing in these terms takes those rights away.",
    ],
  },
  {
    title: "Publisher terms",
    lines: [
      "By publishing on Pagefold you confirm that you own the book or control the rights to sell it. You allow Pagefold to sell the book and deliver it to buyers. Pagefold and the publisher split net revenue after card fees and refunds 50/50 each month. Pagefold may remove or hold a book for rights or abuse problems.",
      "If you are under 18, a parent or guardian must agree to these publisher terms and to the paid sales for you.",
      "Pagefold records each payout with its month, a reference and the paid date. Pagefold may ask for the details it needs to pay you and to meet tax and accounting rules.",
    ],
  },
  {
    title: "The service",
    lines: [
      "Pagefold is free and open source under the MIT licence. Some features depend on other services, such as translation, search, book descriptions and payments, and may be unavailable at times. Pagefold tries to keep the service working but does not promise it will always be available.",
      "These terms may change as Pagefold changes. The date below shows the last change. If a change matters, it is noted in What's new on the site.",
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
      "Plain rules for using Pagefold, buying a book and publishing a book. Last changed 23 December 2026.",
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
  line.append(document.createTextNode("Artem Sakhniuk keeps Pagefold. Write to "), mail, document.createTextNode(" about these terms or a book purchase."));
  contact.append(line, el("p", undefined, "Read the Privacy page to see what data Pagefold keeps and how to erase it."));
  body.append(contact);

  page.append(body);
  return page;
}
