// Public report page at `/report.html`.
//
// Any reader can report a review, a comment or an author update from here, and
// anyone can send a copyright or abuse report about a book with a contact
// address. Every report is recorded in Postgres; this page also says where
// reports go. All text is written with textContent.

import { initLanguage } from "./i18n";
import { revealPage } from "./page-ready";
import { mountFrame } from "./site/frame";
import { SITE } from "./site-info";
import { applyTheme, storedTheme } from "./theme";

const TYPES = [
  ["review", "A review"],
  ["comment", "A comment on a review"],
  ["author_update", "An author update"],
  ["copyright", "Copyright notice about a book"],
  ["abuse", "Abuse report about a book"],
] as const;

type ReportType = (typeof TYPES)[number][0];

await initLanguage();
applyTheme(storedTheme());
document.body.classList.add("site-doc");

const root = document.querySelector<HTMLElement>("#app");
const params = new URLSearchParams(window.location.search);
const askedType = params.get("type") ?? "";
const askedId = params.get("id") ?? "";
const askedBook = params.get("book") ?? "";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function isType(value: string): value is ReportType {
  return TYPES.some(([key]) => key === value);
}

function note(text: string, isError = false): HTMLElement {
  const line = el("p", isError ? "public-review-note is-error" : "public-review-note", text);
  line.setAttribute("role", isError ? "alert" : "status");
  return line;
}

function build(): void {
  if (!root) return;
  mountFrame({ active: "report" });
  const page = el("main", "site-main site-narrow public-page");
  page.id = "main";
  root.replaceChildren(page);

  const head = el("header", "page-intro");
  head.append(
    el("p", "hero-kicker", "Community"),
    el("h1", "page-title", "Report abuse or copyright"),
    el(
      "p",
      "page-lead",
      "Tell the Lumcroft team about a review, a comment or an author update that breaks the community rules, or send a copyright or abuse notice about a book. Every report is recorded and nothing is removed silently.",
    ),
  );
  page.append(head);

  const formBox = el("section", "site-section public-report-form");
  formBox.id = "report";
  formBox.append(el("h2", "site-section-title", "Send a report"));

  const form = el("form");
  const typeLabel = el("label", "public-review-label", "What are you reporting?");
  const typeSelect = el("select", "public-review-select");
  typeSelect.name = "type";
  for (const [key, label] of TYPES) {
    const option = el("option", "", label);
    option.value = key;
    typeSelect.append(option);
  }
  if (isType(askedType)) typeSelect.value = askedType;
  typeLabel.append(typeSelect);

  const idLabel = el("label", "public-review-label", "What is it about? (review, comment or update id, or book id)");
  const idInput = el("input", "public-review-select");
  idInput.type = "text";
  idInput.name = "target_id";
  idInput.maxLength = 200;
  idInput.placeholder = "Paste the id from the item or the book address";
  idInput.value = askedId || askedBook;
  idLabel.append(idInput);

  const reasonLabel = el("label", "public-review-label", "Reason");
  const reasonSelect = el("select", "public-review-select");
  reasonSelect.name = "reason";
  for (const [key, label] of [
    ["spam", "Spam or advertising"],
    ["abuse", "Abuse, threats or hate"],
    ["harassment", "Harassment of a person"],
    ["copyright", "Copyright"],
    ["other", "Something else"],
  ] as const) {
    const option = el("option", "", label);
    option.value = key;
    reasonSelect.append(option);
  }
  reasonLabel.append(reasonSelect);

  const detailLabel = el("label", "public-review-label", "What happened?");
  const detail = el("textarea", "public-review-text");
  detail.rows = 5;
  detail.maxLength = 1000;
  detail.placeholder = "Describe the problem. For a copyright notice, name the work that was copied and where.";
  detailLabel.append(detail);

  const contactLabel = el("label", "public-review-label", "Your email address (needed for copyright and abuse reports)");
  const contact = el("input", "public-review-select");
  contact.type = "email";
  contact.name = "contact";
  contact.maxLength = 254;
  contact.placeholder = "you@example.com";
  contactLabel.append(contact);

  const submit = el("button", "site-button", "Send report");
  submit.type = "submit";
  const notes = el("div", "public-review-notes");

  const contactRow = el("p", "public-muted");
  const rightsLink = el("a", "", SITE.rightsEmail);
  rightsLink.href = `mailto:${SITE.rightsEmail}`;
  contactRow.append("Copyright notices also go by email to ", rightsLink, ".");

  form.append(typeLabel, idLabel, reasonLabel, detailLabel, contactLabel, submit, notes, contactRow);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    notes.replaceChildren();
    const kind = typeSelect.value;
    const target = idInput.value.trim();
    const isNotice = kind === "copyright" || kind === "abuse";
    const send = async (): Promise<void> => {
      try {
        const response = await fetch("/api/v1/community/reports", {
          method: "POST",
          credentials: "include",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({
            target_type: kind,
            target_id: isNotice ? target || "book" : target,
            reason: reasonSelect.value,
            detail: detail.value,
            contact: contact.value,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
        if (!response.ok) {
          notes.append(note(String(data.error ?? "The report could not be sent."), true));
          return;
        }
        const report = (data.report as Record<string, unknown> | undefined) ?? {};
        const id = String(report.id ?? "");
        const line = data.already_open === true
          ? `You already have an open report about this item. Its reference is ${id}.`
          : `Your report is recorded as ${id}. It is now in the moderation queue.`;
        notes.append(note(line));
        detail.value = "";
      } catch {
        notes.append(note("Lumcroft cannot be reached. Check your connection and try again.", true));
      }
    };
    void send();
  });
  formBox.append(form);
  page.append(formBox);

  const where = el("section", "site-section public-report-where");
  where.append(el("h2", "site-section-title", "Where reports go"));
  const list = el("ul", "public-report-list");
  for (const line of [
    "Reports on a review, a comment or an author update go to the admin moderation queue. A moderator can hide, restore or remove the item, and must record a reason for every action.",
    "Every moderation action is written to the admin audit trail with the reason, the item, and whether it was visible, hidden or removed before and after. Nothing is removed silently.",
    "When a moderator hides, restores or removes a post, the author of that post is told in their Lumcroft notifications, with the reason.",
    "Copyright notices and abuse reports are recorded with your contact address and read by the developer. Copyright notices also go to rights@pagefold.app.",
    "Reports are stored in the Lumcroft database. A signed-in reporter can see their own reports, and the ids of their reports, through the community page.",
  ]) {
    list.append(el("li", "", line));
  }
  where.append(list);
  page.append(where);

  const back = el("div", "hero-actions");
  const community = el("a", "site-button quiet", "Community rules and pages");
  community.href = SITE.community;
  const home = el("a", "site-button quiet", "Open Lumcroft");
  home.href = "/";
  back.append(community, home);
  page.append(back);
  revealPage();
}

build();
