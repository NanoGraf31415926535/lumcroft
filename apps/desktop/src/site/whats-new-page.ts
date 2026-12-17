// The What's new page: site updates for readers and publishers, newest first,
// and a short note about partners. The entries live in `whats-new.json`, so a
// new update is one small edit to data and no change to this file.

import data from "./whats-new.json" with { type: "json" };
import { initLanguage } from "../i18n";
import { revealPage } from "../page-ready";
import { mountFrame } from "./frame";

export interface WhatsNewEntry {
  date: string;
  title: string;
  audience?: string;
  lines: string[];
}

export interface WhatsNewPartners {
  title: string;
  lines: string[];
}

export interface WhatsNewData {
  intro: string;
  entries: WhatsNewEntry[];
  partners: WhatsNewPartners;
}

export const WHATS_NEW = data as WhatsNewData;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/// A plain date such as `17 December 2026` from an ISO day.
export function formatUpdateDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) {
    return iso;
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const name = MONTHS[month - 1];
  if (!name || !Number.isFinite(year) || !Number.isFinite(day)) {
    return iso;
  }
  return `${String(day)} ${name} ${String(year)}`;
}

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

export function whatsNewPage(): HTMLElement {
  const page = el("main", "site-main whats-new-main");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(el("h1", "page-title", "What's new"), el("p", "page-lead", WHATS_NEW.intro));
  page.append(head);

  const list = el("ol", "updates-list");
  const entries = [...WHATS_NEW.entries].sort((first, second) =>
    second.date.localeCompare(first.date),
  );
  entries.forEach((entry, index) => {
    const item = el("li", "update-entry");
    item.style.setProperty("--update-index", String(index));

    const top = el("div", "update-top");
    const date = el("time", "update-date", formatUpdateDate(entry.date));
    date.dateTime = entry.date;
    top.append(date);
    if (entry.audience) {
      top.append(el("span", "update-tag", entry.audience));
    }

    item.append(top, el("h2", "update-title", entry.title));
    const lines = el("div", "update-lines");
    for (const line of entry.lines) {
      lines.append(el("p", "update-line", line));
    }
    item.append(lines);
    list.append(item);
  });
  page.append(list);

  const partners = el("aside", "whats-new-partners");
  partners.setAttribute("aria-labelledby", "whats-new-partners-title");
  const partnersTitle = el("h2", "whats-new-partners-title", WHATS_NEW.partners.title);
  partnersTitle.id = "whats-new-partners-title";
  partners.append(partnersTitle);
  for (const line of WHATS_NEW.partners.lines) {
    partners.append(el("p", "whats-new-partners-line", line));
  }
  page.append(partners);

  return page;
}

await initLanguage();

const root = document.querySelector<HTMLElement>("#site");
if (root) {
  document.body.classList.add("site-doc");
  mountFrame({ active: "whats-new", portal: false });
  root.append(whatsNewPage());
  revealPage();
}
