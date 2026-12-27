// The "Read in Telegram" block of the Help page: the shelf bot, the code in
// Settings, the link and the first book. The same steps sit in the What's new
// entry and the Download page card.

import "./telegram.css";
import { SITE } from "../site-info";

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

/// The steps to read a shelf inside Telegram, with the unlink note.
export function telegramHelpSection(): HTMLElement {
  const section = el("section", "help-topic help-web-telegram");
  section.id = "telegram";
  section.dataset.topic = "telegram";
  section.append(
    el("h2", undefined, "Read in Telegram"),
    el("p", undefined, "Your shelf opens inside Telegram, with no install."),
  );
  const steps = el("ol");
  for (const step of [
    "Open @lumcroft_shelf_bot in Telegram.",
    "On the Lumcroft website, open Settings and choose Get link code.",
    "Send the code to the bot to link your account.",
    "Pick a book from your shelf to read it inside Telegram.",
  ]) {
    steps.append(el("li", undefined, step));
  }
  section.append(
    steps,
    el(
      "p",
      undefined,
      "The link code sits in a read-only field and starts masked. Choose Show or Hide, and choose Copy to copy it.",
    ),
    el("p", undefined, "Unlink Telegram is on the same Settings page."),
  );
  const open = el("a", "site-button quiet", "Open @lumcroft_shelf_bot");
  open.href = SITE.telegram;
  open.target = "_blank";
  open.rel = "noreferrer";
  section.append(open);
  return section;
}
