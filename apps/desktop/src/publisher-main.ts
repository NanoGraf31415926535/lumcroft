// The hidden Publisher page at `/publisher.html`.
//
// A signed out visitor, a reader and any account that is not a publisher or
// admin get the same plain "Not found" page as `/admin.html`. A publisher
// sees only their own books, real numbers from Postgres and their read-only
// monthly statement. An admin sees every publisher, the approval queue, the
// purchases and the split/payout view on the same page.

import { authMe, type WebAccount } from "./account/browser";
import { initLanguage } from "./i18n";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import { ADMIN_NAV_ITEM, PUBLISHER_NAV_ITEM } from "./navigation";
import { createBellBadge, startUnreadWatch } from "./notification-bell";
import { revealPage } from "./page-ready";
import { mountFrame } from "./site/frame";
import { SITE } from "./site-info";
import { openShareSheet } from "./share-book";
import { applyTheme, storedTheme } from "./theme";
import { parseEpub, parsePdf } from "./platform/web-parse";
import {
  PublisherApiError,
  acceptPublisherTerms,
  adminAudit,
  approvePublisherBook,
  deletePublisherBook,
  ensureStripeProduct,
  fetchPublisherBook,
  isPublisherRole,
  markPayoutPaid,
  publisherDashboard,
  publisherMe,
  refundPurchase,
  rejectPublisherBook,
  savePublisherBook,
  submitPublisherBook,
  unpublishPublisherBook,
  type AuditEntry,
  type Dashboard,
  type DashboardBook,
  type DashboardPurchase,
  type DashboardStatement,
  type PendingBook,
  type PublisherMe,
  type SaveBookPayload,
} from "./publisher-api";
import type { Document } from "./types";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");
const LANGUAGES = ["en", "fr", "de", "es", "it", "pt", "nl", "ru", "uk", "pl", "ar", "hi", "ja", "zh"];
const MAX_FILE = 16 * 1024 * 1024;
const MAX_COVER = 1024 * 1024;

let account: WebAccount | null = null;
let me: PublisherMe | null = null;
let isAdmin = false;
let selectedPublisherId = "";
let selectedMonth = new Date().toISOString().slice(0, 7);
let dashboard: Dashboard | null = null;
let audit: AuditEntry[] = [];
let bodyHost: HTMLElement | null = null;
let scopeHost: HTMLElement | null = null;
let noticeHost: HTMLElement | null = null;
let monthLabel: HTMLElement | null = null;
let refreshButton: HTMLButtonElement | null = null;
let loadTicket = 0;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function money(pence: number): string {
  const value = Number.isFinite(pence) ? pence : 0;
  return `£${(value / 100).toFixed(2)}`;
}

function numberText(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString("en-GB") : "0";
}

function dateText(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 10);
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function monthText(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return month;
  return date.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
}

function shortMonth(month: string): string {
  const date = new Date(`${month}-01T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return month;
  return date.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
}

function plainError(error: unknown, fallback = "Something went wrong. Try again."): string {
  if (error instanceof PublisherApiError) return error.message;
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "string" && error.trim()) return error;
  return fallback;
}

function stepMonth(delta: number): void {
  const [year, month] = selectedMonth.split("-").map(Number);
  if (!year || !month) return;
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  selectedMonth = `${String(date.getUTCFullYear())}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
  if (monthLabel) monthLabel.textContent = monthText(selectedMonth);
  void load();
}

function setNotice(text: string, isError = false): void {
  if (!noticeHost) return;
  noticeHost.textContent = text;
  noticeHost.className = `pub-notice${isError ? " is-error" : ""}`;
  noticeHost.setAttribute("role", isError ? "alert" : "status");
}

function displayNotFound(): void {
  if (!root) return;
  document.title = "Page not found - Lumcroft";
  const main = el("main", "admin-denied pub-denied");
  const box = el("div", "admin-denied-box");
  box.append(el("p", "admin-denied-mark", "404"), el("h1", "admin-denied-title", "Not found"));
  main.append(box);
  root.replaceChildren(main);
  revealPage();
}

// ---------------------------------------------------------------------------
// The money in plain words: one worked example and the rules around it
// ---------------------------------------------------------------------------

const EXAMPLE_ROWS: [string, string][] = [
  ["Book price", "£9.99"],
  ["Stripe fee (UK card, 1.5% + 20p)", "£0.35"],
  ["Refunds in the month", "£0.00"],
  ["Net revenue (price minus fee minus refunds)", "£9.64"],
  ["Writer's 50% share", "£4.82"],
  ["Lumcroft's 50% share", "£4.82"],
];

const MONEY_POINTS = [
  "Non-exclusive. You can publish the same book elsewhere.",
  "You keep your rights. Lumcroft only gets the right to sell and deliver the book on Lumcroft.",
  "You can unpublish at any time. Buyers keep access to what they already bought.",
  "Payouts are manual, once a month, after the calendar month ends. The writer's share is sent by bank transfer, and the month is marked paid with a reference and date. Lumcroft does not send automatic Stripe payouts.",
  "Net revenue is the book price minus Stripe fees minus refunds. Lumcroft and the writer split it 50/50.",
  "Lumcroft may remove a book or hold it from the store for rights or abuse problems.",
];

function exampleList(): HTMLElement {
  const list = el("dl", "pub-example");
  for (const [name, value] of EXAMPLE_ROWS) {
    const row = el("div", "pub-example-row");
    row.append(el("dt", "", name), el("dd", "", value));
    list.append(row);
  }
  return list;
}

function examplePoints(): HTMLElement {
  const list = el("ul", "pub-example-points");
  for (const point of MONEY_POINTS) list.append(el("li", "", point));
  return list;
}

/// The signed-in publisher and admin see the same worked example at the top.
function publisherGuideCard(): HTMLElement {
  const wrap = el("div", "pub-guide");
  wrap.append(
    el(
      "p",
      "admin-inline-note",
      "Worked example: a £9.99 book sold once in a month with no refunds. Stripe's fee depends on the card and the country. Refunds are taken off before the split.",
    ),
    exampleList(),
    examplePoints(),
  );
  return card("Publishing and the money", "Non-exclusive, you keep your rights, payouts are manual each month", wrap);
}

/// The public Publish on Lumcroft page. Signed-out visitors and readers see
/// this page instead of a 404, so the writer path is visible from the site.
function displayPublisherPublic(): void {
  if (!root) return;
  document.title = "Publish on Lumcroft";
  document.body.classList.add("site-doc");
  mountFrame({});
  const page = el("main", "site-main site-narrow publisher-public");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("p", "hero-kicker", "For writers"),
    el("h1", "page-title", "Publish on Lumcroft"),
    el(
      "p",
      "page-lead",
      "Sell an EPUB or PDF on Lumcroft, or give it away free. Publishing is non-exclusive, you keep your rights, and you can unpublish at any time.",
    ),
  );
  const actions = el("div", "hero-actions");
  const create = el("a", "site-button site-button-large", "Create a publisher account");
  create.href = "/signin.html?create=1";
  const signin = el("a", "site-button quiet", "Sign in");
  signin.href = "/signin.html";
  actions.append(create, signin);
  head.append(actions);
  page.append(head);

  const how = el("section", "site-section");
  how.append(el("h2", "site-section-title", "How publishing works"));
  const steps = el("div", "step-grid");
  const stepData: [string, string, string][] = [
    ["1", "Make a publisher account", "Choose Publisher when you create your account, then accept the plain-English publisher terms."],
    ["2", "Upload your book", "An EPUB or PDF up to 16 MB, free or priced from £0.99 to £99.99 in GBP."],
    ["3", "Review, then the store", "Lumcroft reviews new books and changes. Approved books appear in the store, including the New from writers shelf."],
  ];
  for (const [number, title, line] of stepData) {
    const item = el("div", "step");
    item.append(el("span", "step-number", number), el("h3", "step-title", title), el("p", "step-line", line));
    steps.append(item);
  }
  how.append(steps);
  page.append(how);

  const money = el("section", "site-section publisher-money");
  money.append(
    el("h2", "site-section-title", "The money in plain words"),
    el(
      "p",
      "site-section-line",
      "Worked example: a £9.99 book sold once in a month with no refunds.",
    ),
    exampleList(),
    el(
      "p",
      "site-section-line",
      "Example only. The Stripe fee depends on the card and the country. Refunds are taken off before the split.",
    ),
    examplePoints(),
  );
  page.append(money);

  const need = el("section", "site-section");
  need.append(
    el("h2", "site-section-title", "What you need"),
    el(
      "p",
      "site-section-line",
      "An EPUB or PDF file up to 16 MB, a title, an author name and a price. The store already has free public-domain classics from Standard Ebooks, Project Gutenberg and Internet Archive, and approved books from writers sit on the New from writers shelf. Library borrowing is not connected yet.",
    ),
    el(
      "p",
      "site-section-line",
      "Reddit feedback is off unless you allow it for a book. The monthly statement in your publisher dashboard shows sales, Stripe fees, refunds, net revenue and the 50/50 split.",
    ),
  );
  page.append(need);

  const call = el("section", "site-call");
  call.append(
    el("h2", "site-call-title", "Ready to publish?"),
    el("p", "site-call-line", "Create a publisher account, or sign in if you already have one."),
  );
  const callActions = el("div", "hero-actions");
  const createAgain = el("a", "site-button site-button-large", "Create a publisher account");
  createAgain.href = "/signin.html?create=1";
  const signinAgain = el("a", "site-button quiet", "Sign in");
  signinAgain.href = "/signin.html";
  callActions.append(createAgain, signinAgain);
  call.append(callActions);
  const contact = el("p", "site-call-help");
  const mail = el("a", undefined, SITE.email);
  mail.href = `mailto:${SITE.email}`;
  contact.append(document.createTextNode("Questions? Write to "), mail, document.createTextNode(". Artem usually replies within one day."));
  call.append(contact);
  page.append(call);

  root.replaceChildren(page);
  revealPage();
}

function badge(status: string): HTMLElement {
  return el("span", `pub-badge is-${status}`, status.replace(/_/g, " "));
}

function metric(label: string, value: string, note: string): HTMLElement {
  const card = el("div", "admin-metric");
  card.append(el("p", "admin-metric-label", label), el("p", "admin-metric-value", value), el("p", "admin-metric-note", note));
  return card;
}

function card(title: string, note: string, content: HTMLElement | HTMLElement[], wide = true): HTMLElement {
  const section = el("article", `admin-card${wide ? " is-wide" : ""}`);
  const head = el("header", "admin-card-head");
  head.append(el("h2", "admin-card-title", title));
  if (note) head.append(el("p", "admin-card-note", note));
  section.append(head);
  if (Array.isArray(content)) section.append(...content);
  else section.append(content);
  return section;
}

function emptyNote(text: string): HTMLElement {
  return el("p", "admin-empty", text);
}

function statCell(label: string, value: string): HTMLElement {
  const cell = el("div", "pub-stat");
  cell.append(el("span", "pub-stat-label", label), el("span", "pub-stat-value", value));
  return cell;
}

function tableCell(label: string, value: string, strong = false): HTMLElement {
  const cell = el("p", "pub-cell");
  cell.append(el("span", "pub-cell-label", label));
  if (strong) {
    const strongNode = el("strong", "", value);
    cell.append(strongNode);
  } else {
    cell.append(document.createTextNode(value));
  }
  return cell;
}

function coverThumb(url: string | null, title: string): HTMLElement {
  const cover = el("div", "pub-cover");
  if (url) {
    const image = el("img");
    image.src = url;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      image.remove();
      cover.textContent = title.slice(0, 2).toUpperCase();
    });
    cover.append(image);
  } else {
    cover.textContent = title.slice(0, 2).toUpperCase();
  }
  return cover;
}

// ---------------------------------------------------------------------------
// Load and draw
// ---------------------------------------------------------------------------

async function load(): Promise<void> {
  const target = bodyHost;
  if (!target) return;
  loadTicket += 1;
  const ticket = loadTicket;
  if (refreshButton) refreshButton.disabled = true;
  target.setAttribute("aria-busy", "true");
  const loading = el("div", "admin-loading");
  loading.setAttribute("role", "status");
  loading.append(el("p", "admin-loading-line", "Reading publisher books, sales and statements from the database…"));
  target.replaceChildren(loading);
  try {
    const options = {
      month: selectedMonth,
      publisherId: isAdmin ? selectedPublisherId : undefined,
      admin: isAdmin,
    };
    const next = await publisherDashboard(options);
    const entries = isAdmin ? await adminAudit().catch(() => []) : [];
    if (ticket !== loadTicket) return;
    dashboard = next;
    audit = entries;
    if (monthLabel) monthLabel.textContent = monthText(next.month || selectedMonth);
    drawScope();
    drawBody();
  } catch (error) {
    if (ticket !== loadTicket) return;
    if (error instanceof PublisherApiError) {
      if (error.status === 401) {
        window.location.replace("/signin.html");
        return;
      }
      if (error.status === 403 || error.status === 404) {
        displayNotFound();
        return;
      }
    }
    const failed = el("section", "admin-failed");
    failed.setAttribute("role", "alert");
    const again = el("button", "ctl-button", "Try again");
    again.type = "button";
    again.dataset.tone = "primary";
    again.addEventListener("click", () => void load());
    failed.append(
      el("h2", "admin-failed-title", "The publisher numbers could not be loaded"),
      el("p", "admin-failed-line", plainError(error)),
      again,
    );
    target.removeAttribute("aria-busy");
    target.replaceChildren(failed);
  } finally {
    if (refreshButton && ticket === loadTicket) refreshButton.disabled = false;
  }
}

function drawScope(): void {
  if (!scopeHost) return;
  scopeHost.replaceChildren();
  scopeHost.hidden = !isAdmin || !dashboard || dashboard.publishers.length === 0;
  if (!isAdmin || !dashboard) return;
  scopeHost.append(el("span", "pub-scope-label", "Publishers"));
  const all = el("button", "pub-chip", "All publishers");
  all.type = "button";
  all.setAttribute("aria-pressed", String(selectedPublisherId === ""));
  all.addEventListener("click", () => {
    selectedPublisherId = "";
    const url = new URL(window.location.href);
    url.searchParams.delete("publisher");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    drawScope();
    void load();
  });
  scopeHost.append(all);
  for (const publisher of dashboard.publishers) {
    const chip = el("button", "pub-chip", `${publisher.display_name} (${String(publisher.book_count)})`);
    chip.type = "button";
    chip.title = `${publisher.email} · ${String(publisher.published_count)} published · ${String(publisher.pending_count)} pending`;
    chip.setAttribute("aria-pressed", String(selectedPublisherId === publisher.id));
    chip.addEventListener("click", () => {
      selectedPublisherId = publisher.id;
      const url = new URL(window.location.href);
      url.searchParams.set("publisher", publisher.id);
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      drawScope();
      void load();
    });
    scopeHost.append(chip);
  }
}

function drawBody(): void {
  const target = bodyHost;
  const data = dashboard;
  if (!target || !data) return;
  target.removeAttribute("aria-busy");
  target.replaceChildren();

  if (me && !me.terms.current) {
    target.append(termsCard());
  }
  if (isAdmin && data.stripe && (data.stripe.secret_key !== "set" || data.stripe.webhook_secret !== "set")) {
    const body = el(
      "p",
      "admin-inline-note",
      `Paid books need two Worker secrets. STRIPE_SECRET_KEY is ${data.stripe.secret_key === "set" ? "set" : "not set"}. ` +
        `STRIPE_WEBHOOK_SECRET is ${data.stripe.webhook_secret === "set" ? "set" : "not set"}. ` +
        "Until both are set, moderation works but Checkout stays off. No payment is ever faked; a purchase is recorded only from a signed Stripe webhook.",
    );
    target.append(card("Stripe payments", "Worker secrets", body));
  }
  target.append(publisherGuideCard());
  target.append(totalsCard(data));
  target.append(chartCard(data));
  target.append(booksCard(data));
  target.append(statementsCard(data));
  if (isAdmin) {
    target.append(queueCard(data));
    target.append(purchasesCard(data));
    target.append(auditCard());
  }
}

function termsCard(): HTMLElement {
  const wrap = el("div");
  const sentence = el("p", "pub-terms-note", me?.terms.sentence ?? "");
  const list = el("ul", "pub-terms-list");
  for (const point of me?.terms.points ?? []) list.append(el("li", "", point));
  const form = el("div", "pub-terms-form");
  const field = el("label", "pub-field");
  field.append(el("span", "", "Publisher display name"));
  const nameInput = el("input", "pub-input");
  nameInput.type = "text";
  nameInput.placeholder = "The name readers will see";
  nameInput.maxLength = 80;
  nameInput.value = me?.profile.display_name ?? "";
  field.append(nameInput);
  const accept = el("button", "pub-btn is-primary", "Accept terms");
  accept.type = "button";
  const error = el("p", "pub-form-error");
  error.setAttribute("role", "alert");
  accept.addEventListener("click", () => {
    if (!me) return;
    accept.disabled = true;
    error.textContent = "";
    void acceptPublisherTerms(me.terms.version, nameInput.value.trim())
      .then(async () => {
        me = await publisherMe();
        setNotice("Publisher terms accepted. You can upload your first book now.");
        await load();
      })
      .catch((failure: unknown) => {
        accept.disabled = false;
        error.textContent = plainError(failure);
      });
  });
  form.append(field, accept);
  const changed = me?.terms.accepted && !me.terms.current;
  wrap.append(
    el(
      "p",
      "pub-terms-note",
      changed
        ? `The publisher terms changed since version ${me?.terms.accepted_version ?? "you accepted"}. Read and accept version ${me?.terms.version ?? ""} to keep uploading.`
        : `Plain-English publisher terms, version ${me?.terms.version ?? ""}. You accept them once before your first upload; Lumcroft saves the time and version.`,
    ),
    sentence,
    list,
    form,
    error,
  );
  return card("Before your first upload", "Publisher terms", wrap);
}

function totalsCard(data: Dashboard): HTMLElement {
  const t = data.totals;
  const grid = el("div", "admin-metrics");
  grid.append(
    metric("Books", numberText(t.books), `${numberText(t.published)} published`),
    metric("Shelf adds", numberText(t.shelf_adds), "Times books were added to a shelf"),
    metric("Copies bought", numberText(t.copies_bought), "Paid copies across all books"),
    metric("Revenue", money(t.revenue_pence), "Gross paid sales"),
    metric("Readers finished", numberText(t.readers_finished), "Reached the end of the book"),
    metric("Still reading", numberText(t.still_reading), "Started and active in the last 30 days"),
    metric(
      "Average rating",
      t.rating_count > 0 ? t.average_rating.toFixed(1) : "—",
      t.rating_count > 0 ? `${numberText(t.rating_count)} ratings` : "No Lumcroft ratings yet",
    ),
    metric("Preview reads", numberText(t.preview_reads), "Times a paid preview was opened"),
  );
  const note = data.publisher
    ? `${data.publisher.display_name} · ${monthText(data.month)}`
    : isAdmin && !data.scope
      ? "All publishers"
      : isAdmin
        ? "Selected publisher"
        : "Your books";
  return card("Your numbers", note, grid);
}

function chartCard(data: Dashboard): HTMLElement {
  const months = data.charts ?? [];
  if (months.length === 0 || months.every((item) => item.gross_pence === 0)) {
    return card(
      "Publisher share, last six months",
      monthText(data.month),
      emptyNote("No sales in these six months yet. The chart fills in after the first paid sale."),
    );
  }
  const max = Math.max(...months.map((item) => item.publisher_share_pence), 1);
  const wrap = el("div", "pub-chart");
  const bars = el("div", "pub-chart-bars");
  bars.setAttribute("role", "img");
  bars.setAttribute(
    "aria-label",
    months
      .map((item) => `${monthText(item.month)}: ${money(item.publisher_share_pence)} publisher share from ${String(item.sales_count)} sales`)
      .join(". "),
  );
  const labels = el("div", "pub-chart-labels");
  for (const item of months) {
    const col = el("div", `pub-chart-col${item.publisher_share_pence <= 0 ? " is-empty" : ""}`);
    const value = el("span", "pub-chart-value", item.publisher_share_pence > 0 ? money(item.publisher_share_pence) : "");
    const bar = el("span", "pub-chart-bar");
    bar.style.height = `${item.publisher_share_pence > 0 ? Math.max(6, (item.publisher_share_pence / max) * 100) : 2}%`;
    bar.title = `${monthText(item.month)}: ${money(item.publisher_share_pence)} publisher share, ${numberText(item.sales_count)} sales`;
    col.append(value, bar);
    bars.append(col);
    labels.append(el("span", "", shortMonth(item.month)));
  }
  wrap.append(bars, labels);
  return card(
    "Publisher share, last six months",
    `Net sales after Stripe fees and refunds, split 50/50 · ${monthText(data.month)}`,
    wrap,
  );
}

// ---------------------------------------------------------------------------
// Books and actions
// ---------------------------------------------------------------------------

function booksCard(data: Dashboard): HTMLElement {
  const wrap = el("div");
  const intro = el("div", "pub-actions");
  const introNote = el(
    "p",
    "admin-inline-note",
    "EPUB or PDF up to 16 MB. New books and changes to a published book's title, author, price or file go to review. Drafts stay private.",
  );
  introNote.style.margin = "var(--space-md) 0 0";
  const upload = el("button", "pub-btn is-primary", "Upload a book");
  upload.type = "button";
  upload.prepend(icon("plus", { size: ICON_SIZE.inline }));
  upload.disabled = !(me?.terms.current === true);
  if (upload.disabled) upload.title = "Accept the publisher terms before the first upload.";
  upload.addEventListener("click", () => {
    if (!me?.terms.current) {
      setNotice("Accept the publisher terms before the first upload.", true);
      return;
    }
    openBookForm(null);
  });
  intro.append(upload);
  wrap.append(intro, introNote);

  if (data.books.length === 0) {
    wrap.append(emptyNote("No books yet. Upload an EPUB or PDF to start your first draft."));
    return card("Books", isAdmin ? `${numberText(data.books.length)} books` : `${numberText(data.books.length)} books`, wrap);
  }
  const list = el("div", "pub-books");
  for (const book of data.books) list.append(bookCard(book));
  wrap.append(list);
  const pending = data.books.filter((book) => book.status === "pending").length;
  return card(
    "Books",
    `${numberText(data.books.length)} ${data.books.length === 1 ? "book" : "books"} · ${numberText(pending)} waiting for review`,
    wrap,
  );
}

function bookCard(book: DashboardBook): HTMLElement {
  const cardNode = el("article", "pub-book");
  cardNode.append(coverThumb(book.cover_url, book.title));
  const main = el("div", "pub-book-main");

  const head = el("div", "pub-book-head");
  head.append(el("h3", "pub-book-title", book.title), badge(book.status));
  if (!book.is_free) head.append(el("span", "pub-badge is-paid", money(book.price_pence)));
  main.append(head);
  main.append(el("p", "pub-book-author", `${book.author} · ${book.format.toUpperCase()} · ${book.word_count.toLocaleString("en-GB")} words`));
  const metaParts = [
    isAdmin ? `${book.publisher_name} (${book.publisher_email})` : null,
    `Updated ${dateText(book.updated_at)}`,
    book.submitted_at ? `Submitted ${dateText(book.submitted_at)}` : null,
    book.published_at ? `Published ${dateText(book.published_at)}` : null,
    book.feedback_consent_reddit ? "Reddit feedback: allowed" : "Reddit feedback: not allowed",
    book.status === "approved" && book.share_code ? `Share code ${book.share_code}` : null,
  ].filter(Boolean);
  main.append(el("p", "pub-meta", metaParts.join(" · ")));
  if (book.reject_reason) {
    main.append(el("p", "pub-reject", `Reviewer note: ${book.reject_reason}`));
  }
  if (!book.is_free) {
    const stripeNote =
      book.stripe_product_id && book.stripe_price_id
        ? `Stripe product ${book.stripe_product_id} · price ${book.stripe_price_id}`
        : "No Stripe product yet. It is created when the book is approved or checked by an admin.";
    main.append(el("p", "pub-meta", stripeNote));
  }

  const stats = book.stats;
  const grid = el("div", "pub-stats-grid");
  grid.append(
    statCell("Shelf adds", numberText(stats.shelf_adds)),
    statCell("Copies bought", numberText(stats.copies_bought)),
    statCell("Revenue", money(stats.revenue_pence)),
    statCell("Finished", numberText(stats.readers_finished)),
    statCell("Still reading", numberText(stats.still_reading)),
    statCell("Rating", stats.rating_count > 0 ? `${stats.average_rating.toFixed(1)} (${String(stats.rating_count)})` : "—"),
    statCell("Reader talk", numberText(stats.reader_talk_count)),
    statCell("Preview reads", numberText(stats.preview_reads)),
  );
  main.append(grid);

  const actions = el("div", "pub-actions");
  const status = el("p", "pub-action-status");
  status.setAttribute("role", "status");
  const own = account?.user_id === book.publisher_id;

  const run = async (button: HTMLButtonElement, task: () => Promise<string>, reload = true): Promise<void> => {
    button.disabled = true;
    status.className = "pub-action-status";
    status.textContent = "Working…";
    try {
      const done = await task();
      status.classList.add("is-good");
      status.textContent = done;
      setNotice(done);
      if (reload) await load();
    } catch (error) {
      button.disabled = false;
      status.classList.add("is-error");
      status.textContent = plainError(error);
      setNotice(plainError(error), true);
    }
  };

  const button = (label: string, className = "pub-btn"): HTMLButtonElement => {
    const made = el("button", className, label);
    made.type = "button";
    return made;
  };

  if (book.status === "approved" && book.share_code) {
    const share = button("Share");
    share.prepend(icon("share", { size: ICON_SIZE.inline }));
    share.addEventListener("click", () => {
      openShareSheet({ title: book.title, author: book.author, code: book.share_code ?? "" });
    });
    actions.append(share);
  }

  if (own) {
    const edit = button("Edit");
    edit.addEventListener("click", () => {
      edit.disabled = true;
      status.textContent = "Opening the book…";
      void fetchPublisherBook(book.id)
        .then((full) => {
          edit.disabled = false;
          status.textContent = "";
          openBookForm(full);
        })
        .catch((error: unknown) => {
          edit.disabled = false;
          status.classList.add("is-error");
          status.textContent = plainError(error);
        });
    });
    actions.append(edit);

    if (["draft", "rejected", "unpublished"].includes(book.status)) {
      const submit = button("Submit for review", "pub-btn is-primary");
      submit.addEventListener("click", () => void run(submit, async () => {
        await submitPublisherBook(book.id);
        return book.status === "unpublished" ? "Sent for review again." : "Sent for review.";
      }));
      actions.append(submit);
    }
    if (["approved", "pending"].includes(book.status)) {
      const unpublish = button("Unpublish", "pub-btn is-quiet");
      unpublish.addEventListener("click", () => void run(unpublish, async () => {
        await unpublishPublisherBook(book.id);
        return "Removed from the store. Buyers keep access to any copy they bought.";
      }));
      actions.append(unpublish);
    }
    if (book.status === "approved") {
      const view = el("a", "pub-btn", "View book page");
      view.href = `/?page=store&book=pub-${encodeURIComponent(book.id)}`;
      actions.append(view);
    }
    if (["draft", "rejected"].includes(book.status)) {
      const remove = button("Delete", "pub-btn is-danger");
      const confirmRow = el("div", "pub-inline-form");
      confirmRow.hidden = true;
      confirmRow.append(el("p", "pub-meta", "Delete this draft permanently? This cannot be undone."));
      const yes = button("Delete permanently", "pub-btn is-danger");
      const no = button("Keep it", "pub-btn is-quiet");
      yes.addEventListener("click", () => void run(yes, async () => {
        await deletePublisherBook(book.id);
        return "Draft deleted.";
      }));
      no.addEventListener("click", () => {
        confirmRow.hidden = true;
      });
      confirmRow.append(yes, no);
      remove.addEventListener("click", () => {
        confirmRow.hidden = !confirmRow.hidden;
      });
      actions.append(remove);
      main.append(confirmRow);
    }
  }

  if (isAdmin) {
    if (book.status === "pending") {
      const approve = button("Approve", "pub-btn is-primary");
      approve.addEventListener("click", () => void run(approve, async () => {
        const result = await approvePublisherBook(book.id);
        const stripe = result.stripe ?? {};
        if (stripe.ok === true) return "Approved. The book is in the store and its Stripe product and price are ready.";
        if (stripe.missing === "STRIPE_SECRET_KEY") return "Approved and in the store. Stripe is not set up yet, so no product was created (STRIPE_SECRET_KEY is missing).";
        if (typeof stripe.error === "string") return `Approved and in the store, but Stripe answered: ${stripe.error}`;
        return "Approved and in the store.";
      }));
      actions.append(approve);

      const reject = button("Reject", "pub-btn is-danger");
      const form = el("div", "pub-inline-form");
      form.hidden = true;
      const field = el("label", "pub-field");
      field.append(el("span", "", "Reason for the publisher"));
      const reason = el("input", "pub-input");
      reason.type = "text";
      reason.maxLength = 500;
      reason.placeholder = "What must be fixed before sale?";
      field.append(reason);
      const confirm = button("Send rejection", "pub-btn is-danger");
      const cancel = button("Cancel", "pub-btn is-quiet");
      confirm.addEventListener("click", () => {
        if (!reason.value.trim()) {
          status.className = "pub-action-status is-error";
          status.textContent = "Give the publisher a reason for the rejection.";
          reason.focus();
          return;
        }
        void run(confirm, async () => {
          await rejectPublisherBook(book.id, reason.value.trim());
          return "Rejected. The publisher can see the reason and resubmit after fixing it.";
        });
      });
      cancel.addEventListener("click", () => {
        form.hidden = true;
      });
      form.append(field, confirm, cancel);
      reject.addEventListener("click", () => {
        form.hidden = !form.hidden;
        if (!form.hidden) reason.focus();
      });
      actions.append(reject);
      main.append(form);
    }
    if (!book.is_free && book.status === "approved") {
      const stripe = button(book.stripe_product_id && book.stripe_price_id ? "Check Stripe product" : "Create Stripe product");
      stripe.addEventListener("click", () => void run(stripe, async () => {
        const result = await ensureStripeProduct(book.id);
        return result.created_product === true
          ? "Stripe product and price created and saved."
          : "Existing Stripe product and price reused. No duplicate was made.";
      }));
      actions.append(stripe);
    }
  }

  main.append(actions, status);
  cardNode.append(main);
  return cardNode;
}

// ---------------------------------------------------------------------------
// Upload / edit form
// ---------------------------------------------------------------------------

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x8000;
  for (let index = 0; index < bytes.length; index += step) {
    binary += String.fromCharCode(...bytes.subarray(index, index + step));
  }
  return btoa(binary);
}

function bytesOfFile(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}

function openBookForm(existing: DashboardBook | null): void {
  document.querySelector(".pub-form-card")?.remove();
  if (!bodyHost) return;
  const wrap = el("article", "admin-card is-wide pub-form-card");
  const head = el("header", "admin-card-head");
  head.append(el("h2", "admin-card-title", existing ? `Edit “${existing.title}”` : "Upload a book"));
  head.append(
    el(
      "p",
      "admin-card-note",
      existing
        ? existing.status === "approved"
          ? "Changing title, author, price or file sends an approved book back to pending review. Other changes stay live."
          : `Current status: ${existing.status}`
        : "Saved as a draft first. Nothing appears in the store until an admin approves it.",
    ),
  );
  wrap.append(head);

  const grid = el("div", "pub-form-grid");
  const field = (label: string, control: HTMLElement, full = false): HTMLElement => {
    const labelNode = el("label", `pub-field${full ? " is-full" : ""}`);
    labelNode.append(el("span", "", label), control);
    return labelNode;
  };
  const group = (label: string, control: HTMLElement, full = false): HTMLElement => {
    const groupNode = el("div", `pub-field${full ? " is-full" : ""}`);
    groupNode.append(el("span", "", label), control);
    return groupNode;
  };

  const title = el("input", "pub-input");
  title.type = "text";
  title.maxLength = 200;
  title.placeholder = "The title readers will see";
  title.value = existing?.title ?? "";
  grid.append(field("Title", title));

  const author = el("input", "pub-input");
  author.type = "text";
  author.maxLength = 200;
  author.placeholder = "Author name";
  author.value = existing?.author ?? "";
  grid.append(field("Author", author));

  const description = el("textarea", "pub-textarea");
  description.maxLength = 5000;
  description.placeholder = "What is this book about?";
  description.value = existing?.description ?? "";
  grid.append(field("Description", description, true));

  let language = existing?.language ?? "en";
  const languageRow = el("div", "pub-toggle-row");
  for (const code of LANGUAGES) {
    const chip = el("button", "pub-chip", code.toUpperCase());
    chip.type = "button";
    chip.setAttribute("aria-pressed", String(code === language));
    chip.addEventListener("click", () => {
      language = code;
      for (const node of languageRow.querySelectorAll<HTMLButtonElement>("button")) {
        node.setAttribute("aria-pressed", String(node.textContent?.toLowerCase() === language));
      }
    });
    languageRow.append(chip);
  }
  grid.append(group("Language", languageRow));

  const categories = el("input", "pub-input");
  categories.type = "text";
  categories.placeholder = "Fiction, History (comma separated)";
  categories.value = (existing?.categories ?? []).join(", ");
  grid.append(field("Categories", categories));

  const tags = el("input", "pub-input");
  tags.type = "text";
  tags.placeholder = "short stories, london (comma separated)";
  tags.value = (existing?.tags ?? []).join(", ");
  grid.append(field("Tags", tags));

  // Price: Free or Paid in GBP.
  let isFree = existing ? existing.is_free : true;
  const priceField = el("div");
  const priceModes = el("div", "pub-toggle-row");
  const freeBtn = el("button", "pub-chip", "Free");
  const paidBtn = el("button", "pub-chip", "Paid in GBP");
  freeBtn.type = "button";
  paidBtn.type = "button";
  const priceInput = el("input", "pub-input");
  priceInput.type = "text";
  priceInput.inputMode = "decimal";
  priceInput.placeholder = "4.99";
  priceInput.value = existing && !existing.is_free ? (existing.price_pence / 100).toFixed(2) : "4.99";
  const priceWrap = el("label", "pub-field");
  priceWrap.append(el("span", "", "Price in pounds"));
  priceWrap.append(priceInput, el("span", "pub-meta", "£0.99 to £99.99, one-time card payment in GBP. Lumcroft and you split net revenue 50/50."));
  const paintPrice = () => {
    freeBtn.setAttribute("aria-pressed", String(isFree));
    paidBtn.setAttribute("aria-pressed", String(!isFree));
    priceWrap.hidden = isFree;
  };
  freeBtn.addEventListener("click", () => {
    isFree = true;
    paintPrice();
  });
  paidBtn.addEventListener("click", () => {
    isFree = false;
    paintPrice();
  });
  priceModes.append(freeBtn, paidBtn);
  priceField.append(priceModes, priceWrap);
  grid.append(group("Price", priceField));
  paintPrice();

  // Reddit feedback consent: off by default.
  let consent = existing?.feedback_consent_reddit === true;
  const consentButton = el("button", "pub-check");
  consentButton.type = "button";
  consentButton.setAttribute("role", "checkbox");
  const checkBox = el("span", "pub-check-box", "");
  const checkText = el("span", "pub-check-text");
  checkText.append(
    el("span", "pub-check-title", "Allow Lumcroft to pull public feedback about this book from Reddit"),
    el("span", "pub-check-note", "Off by default. When off, Lumcroft skips Reddit for this book and shows readers that you did not allow it. You can change this any time."),
  );
  consentButton.append(checkBox, checkText);
  const paintConsent = () => {
    consentButton.setAttribute("aria-checked", String(consent));
    checkBox.textContent = consent ? "✓" : "";
  };
  consentButton.addEventListener("click", () => {
    consent = !consent;
    paintConsent();
  });
  paintConsent();
  const consentField = el("div", "pub-field is-full");
  consentField.append(el("span", "", "Reddit feedback consent"), consentButton);
  grid.append(consentField);

  // Book file.
  let chosenFile: File | null = null;
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".epub,application/epub+zip,.pdf,application/pdf";
  fileInput.hidden = true;
  fileInput.tabIndex = -1;
  const fileButton = el("button", "pub-btn", existing ? "Replace EPUB or PDF" : "Choose EPUB or PDF");
  fileButton.type = "button";
  const fileNote = el(
    "span",
    "pub-meta",
    existing ? `Current file: ${existing.file_name} (${Math.round(existing.file_size / 1024)} KB). Leave it to keep this file.` : "EPUB or PDF, up to 16 MB.",
  );
  fileButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const picked = fileInput.files?.[0] ?? null;
    if (!picked) return;
    const lower = picked.name.toLowerCase();
    if (!lower.endsWith(".epub") && !lower.endsWith(".pdf")) {
      fileNote.textContent = "Choose a file that ends in .epub or .pdf.";
      fileNote.classList.add("pub-action-status", "is-error");
      chosenFile = null;
      return;
    }
    if (picked.size > MAX_FILE) {
      fileNote.textContent = "That file is larger than 16 MB. Choose a smaller EPUB or PDF.";
      chosenFile = null;
      return;
    }
    chosenFile = picked;
    fileNote.classList.remove("pub-action-status", "is-error");
    fileNote.textContent = `Chosen: ${picked.name} (${Math.round(picked.size / 1024)} KB). It is parsed and uploaded when you save.`;
  });
  const fileField = group("Book file", fileInput, true);
  fileField.append(fileButton, fileNote);
  grid.append(fileField);

  // Cover image.
  let cover: { type: string; data_base64: string } | null = existing?.cover_url
    ? { type: "image/jpeg", data_base64: "" }
    : null;
  let coverChanged = false;
  const coverInput = el("input");
  coverInput.type = "file";
  coverInput.accept = "image/jpeg,image/png,image/webp";
  coverInput.hidden = true;
  coverInput.tabIndex = -1;
  const coverButton = el("button", "pub-btn", "Choose cover image");
  coverButton.type = "button";
  const coverRemove = el("button", "pub-btn is-quiet", "Remove cover");
  coverRemove.type = "button";
  coverRemove.hidden = !existing?.cover_url;
  const coverPreview = el("div", "pub-cover-preview");
  const coverImg = el("img");
  coverImg.alt = "";
  coverImg.hidden = true;
  const coverNote = el("span", "pub-meta", "Optional JPEG, PNG or WebP up to 1 MB.");
  coverPreview.append(coverImg, coverNote);
  if (existing?.cover_url) {
    coverImg.src = existing.cover_url;
    coverImg.hidden = false;
  }
  coverButton.addEventListener("click", () => coverInput.click());
  coverInput.addEventListener("change", () => {
    const picked = coverInput.files?.[0] ?? null;
    if (!picked) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(picked.type)) {
      coverNote.textContent = "A cover must be a JPEG, PNG or WebP image.";
      return;
    }
    if (picked.size > MAX_COVER) {
      coverNote.textContent = "That cover image is larger than 1 MB. Choose a smaller image.";
      return;
    }
    void bytesOfFile(picked).then((bytes) => {
      cover = { type: picked.type, data_base64: bytesToBase64(bytes) };
      coverChanged = true;
      coverRemove.hidden = false;
      coverImg.src = URL.createObjectURL(picked);
      coverImg.hidden = false;
      coverNote.textContent = `${picked.name} (${Math.round(picked.size / 1024)} KB).`;
    });
  });
  coverRemove.addEventListener("click", () => {
    cover = null;
    coverChanged = true;
    coverImg.hidden = true;
    coverImg.removeAttribute("src");
    coverRemove.hidden = true;
    coverNote.textContent = "Cover removed. The book will use its title initials.";
  });
  const coverActions = el("div", "pub-toggle-row");
  coverActions.append(coverButton, coverRemove, coverInput);
  const coverField = group("Cover image", coverActions, true);
  coverField.append(coverPreview);
  grid.append(coverField);

  const formError = el("p", "pub-form-error");
  formError.setAttribute("role", "alert");
  const actions = el("div", "pub-form-actions");
  const save = el("button", "pub-btn is-primary", existing ? "Save changes" : "Save draft");
  save.type = "button";
  const cancel = el("button", "pub-btn is-quiet", "Cancel");
  cancel.type = "button";
  cancel.addEventListener("click", () => wrap.remove());
  actions.append(save, cancel, formError);
  wrap.append(grid, actions);

  save.addEventListener("click", () => {
    formError.textContent = "";
    const cleanTitle = title.value.trim();
    const cleanAuthor = author.value.trim();
    if (!cleanTitle) {
      formError.textContent = "Give the book a title.";
      title.focus();
      return;
    }
    if (!cleanAuthor) {
      formError.textContent = "Give the book an author.";
      author.focus();
      return;
    }
    let pricePence = 0;
    if (!isFree) {
      const rawPrice = priceInput.value.trim();
      if (!/^\d+(\.\d{1,2})?$/.test(rawPrice)) {
        formError.textContent = "Give a price in pounds and pence, such as 4.99.";
        priceInput.focus();
        return;
      }
      pricePence = Math.round(Number(rawPrice) * 100);
      if (!Number.isFinite(pricePence) || pricePence < 99 || pricePence > 9999) {
        formError.textContent = "A paid book must cost between £0.99 and £99.99.";
        priceInput.focus();
        return;
      }
    }
    if (!existing && !chosenFile) {
      formError.textContent = "Choose an EPUB or PDF file for the book.";
      return;
    }
    if ((languageRow.querySelectorAll("button").length > 0) && !LANGUAGES.includes(language)) {
      formError.textContent = "Choose a language.";
      return;
    }
    const splitList = (value: string) =>
      value.split(",").map((item) => item.trim()).filter(Boolean);
    const payload: SaveBookPayload = {
      title: cleanTitle,
      author: cleanAuthor,
      description: description.value.trim(),
      language,
      categories: splitList(categories.value),
      tags: splitList(tags.value),
      is_free: isFree,
      price_pence: pricePence,
      feedback_consent_reddit: consent,
    };
    if (coverChanged) {
      payload.cover = cover ? { type: cover.type, data_base64: cover.data_base64 } : null;
    }
    save.disabled = true;
    formError.textContent = "";
    save.textContent = chosenFile ? "Reading the book file…" : "Saving…";
    void (async () => {
      try {
        if (chosenFile) {
          const lower = chosenFile.name.toLowerCase();
          const bytes = await bytesOfFile(chosenFile);
          let document: Document;
          if (lower.endsWith(".pdf")) {
            document = await parsePdf(bytes, cleanTitle);
          } else {
            document = await parseEpub(bytes);
          }
          payload.document = document;
          payload.file_name = chosenFile.name;
          payload.file_base64 = bytesToBase64(bytes);
        }
        save.textContent = "Saving…";
        const saved = await savePublisherBook(payload, existing?.id);
        wrap.remove();
        const message =
          saved.status === "pending"
            ? "Saved and sent for review."
            : saved.status === "approved"
              ? "Changes saved. The book stays live in the store."
              : "Saved as a draft.";
        setNotice(message);
        await load();
      } catch (error) {
        save.disabled = false;
        save.textContent = existing ? "Save changes" : "Save draft";
        formError.textContent = plainError(error, "The book could not be saved. Try again.");
      }
    })();
  });

  bodyHost.replaceChildren(wrap, ...Array.from(bodyHost.childNodes));
  wrap.scrollIntoView({ behavior: "smooth", block: "start" });
}

// ---------------------------------------------------------------------------
// Monthly statements, payout and admin panels
// ---------------------------------------------------------------------------

function statementsCard(data: Dashboard): HTMLElement {
  const wrap = el("div");
  if (!isAdmin) {
    wrap.append(
      el(
        "p",
        "admin-inline-note",
        `Read-only statement for ${monthText(data.month)}. Lumcroft marks a payout as paid after sending the publisher share. Net revenue is gross sales minus Stripe fees minus refunds, split 50/50.`,
      ),
    );
  }
  if (data.statements.length === 0) {
    wrap.append(emptyNote("No publisher statement for this month yet."));
    return card("Monthly split · 50/50", monthText(data.month), wrap);
  }
  const table = el("div", "pub-table");
  if (isAdmin) {
    const head = el("div", "pub-row pub-row-head");
    head.append(
      el("span", "", "Publisher"),
      el("span", "", "Sales"),
      el("span", "", "Gross"),
      el("span", "", "Stripe fees"),
      el("span", "", "Refunds"),
      el("span", "", "Net"),
      el("span", "", "Publisher 50%"),
      el("span", "", "Lumcroft 50%"),
    );
    table.append(head);
  }
  for (const statement of data.statements) table.append(statementRow(statement));
  wrap.append(table);
  return card("Monthly split · 50/50", monthText(data.month), wrap);
}

function statementRow(statement: DashboardStatement): HTMLElement {
  const row = el("div", "pub-row");
  const main = el("div", "pub-row-main");
  main.append(el("p", "pub-row-title", statement.publisher_name));
  main.append(el("p", "pub-row-sub", `${statement.publisher_email} · ${monthText(statement.month)}`));
  row.append(main);
  row.append(
    tableCell("Sales", numberText(statement.sales_count), true),
    tableCell("Gross", money(statement.gross_pence)),
    tableCell("Stripe fees", money(statement.fees_pence)),
    tableCell("Refunds", money(statement.refunds_pence)),
    tableCell("Net", money(statement.net_pence)),
    tableCell("Publisher 50%", money(statement.publisher_share_pence), true),
    tableCell("Lumcroft 50%", money(statement.pagefold_share_pence)),
  );
  const actions = el("div", "pub-row-actions");
  const statusLine = el("p", "pub-action-status");
  statusLine.setAttribute("role", "status");
  const paidText =
    statement.payout_status === "paid"
      ? `Paid${statement.payout_reference ? ` · ref ${statement.payout_reference}` : ""}${statement.paid_at ? ` · ${dateText(statement.paid_at)}` : ""}`
      : "Payout pending";
  statusLine.textContent = paidText;
  actions.append(statusLine);
  if (isAdmin) {
    const form = el("div", "pub-inline-form");
    const refField = el("label", "pub-field");
    refField.append(el("span", "", "Payment reference"));
    const ref = el("input", "pub-input");
    ref.type = "text";
    ref.maxLength = 120;
    ref.placeholder = "Bank transfer reference";
    ref.value = statement.payout_reference ?? "";
    refField.append(ref);
    const dateField = el("label", "pub-field");
    dateField.append(el("span", "", "Date paid (YYYY-MM-DD)"));
    const paidOn = el("input", "pub-input");
    paidOn.type = "text";
    paidOn.inputMode = "numeric";
    paidOn.placeholder = "2026-12-16";
    paidOn.value = statement.paid_at ? String(statement.paid_at).slice(0, 10) : todayUtc();
    dateField.append(paidOn);
    const mark = el("button", "pub-btn is-primary", statement.payout_status === "paid" ? "Update payout" : "Mark as paid");
    mark.type = "button";
    mark.addEventListener("click", () => {
      const reference = ref.value.trim();
      const day = paidOn.value.trim();
      if (!reference) {
        statusLine.className = "pub-action-status is-error";
        statusLine.textContent = "Give a payment reference.";
        ref.focus();
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        statusLine.className = "pub-action-status is-error";
        statusLine.textContent = "Give the date as YYYY-MM-DD.";
        paidOn.focus();
        return;
      }
      mark.disabled = true;
      statusLine.className = "pub-action-status";
      statusLine.textContent = "Saving the payout…";
      void markPayoutPaid({
        publisher_id: statement.publisher_id,
        month: statement.month,
        reference,
        paid_on: day,
      })
        .then(async () => {
          setNotice(`Payout marked as paid for ${statement.publisher_name} (${monthText(statement.month)}).`);
          await load();
        })
        .catch((error: unknown) => {
          mark.disabled = false;
          statusLine.className = "pub-action-status is-error";
          statusLine.textContent = plainError(error);
        });
    });
    form.append(refField, dateField, mark);
    actions.append(form);
  }
  row.append(actions);
  return row;
}

function queueCard(data: Dashboard): HTMLElement {
  const wrap = el("div");
  const summary = el(
    "p",
    "admin-inline-note",
    data.pending_count === 0
      ? "Nothing is waiting for review."
      : `${numberText(data.pending_count)} ${data.pending_count === 1 ? "book is" : "books are"} waiting for review. Approve to put a book in the store, or reject with a reason the publisher can read.`,
  );
  wrap.append(summary);
  if (data.pending_queue.length === 0) {
    wrap.append(emptyNote("The approval queue is empty."));
    return card("Approval queue", `${numberText(data.pending_count)} pending`, wrap);
  }
  const list = el("div", "pub-list");
  for (const book of data.pending_queue) list.append(queueItem(book));
  wrap.append(list);
  return card("Approval queue", `${numberText(data.pending_count)} pending`, wrap);
}

function queueItem(book: PendingBook): HTMLElement {
  const item = el("article", "pub-list-item");
  const head = el("div", "pub-list-head");
  head.append(el("h3", "pub-list-title", book.title), badge(book.status));
  if (book.price_pence > 0) head.append(el("span", "pub-badge is-paid", money(book.price_pence)));
  head.append(el("span", "pub-meta", `${book.publisher_name} · ${book.format.toUpperCase()} · submitted ${dateText(book.submitted_at ?? book.updated_at)}`));
  item.append(head);
  if (book.description) item.append(el("p", "pub-list-desc", book.description));
  const actions = el("div", "pub-actions");
  const status = el("p", "pub-action-status");
  status.setAttribute("role", "status");
  const approve = el("button", "pub-btn is-primary", "Approve");
  approve.type = "button";
  const reject = el("button", "pub-btn is-danger", "Reject");
  reject.type = "button";
  const view = el("a", "pub-btn is-quiet", "Open publisher page");
  view.href = `/publisher.html?publisher=${encodeURIComponent(book.publisher_id)}`;
  actions.append(approve, reject, view);

  const run = async (button: HTMLButtonElement, task: () => Promise<string>): Promise<void> => {
    button.disabled = true;
    status.className = "pub-action-status";
    status.textContent = "Working…";
    try {
      const done = await task();
      status.classList.add("is-good");
      status.textContent = done;
      setNotice(done);
      await load();
    } catch (error) {
      button.disabled = false;
      status.classList.add("is-error");
      status.textContent = plainError(error);
      setNotice(plainError(error), true);
    }
  };
  approve.addEventListener("click", () => void run(approve, async () => {
    const result = await approvePublisherBook(book.id);
    const stripe = result.stripe ?? {};
    if (stripe.ok === true) return `Approved “${book.title}”. Stripe product and price are ready.`;
    if (stripe.missing === "STRIPE_SECRET_KEY") return `Approved “${book.title}”. Stripe is not set up yet, so no product was created.`;
    if (typeof stripe.error === "string") return `Approved “${book.title}”, but Stripe answered: ${stripe.error}`;
    return `Approved “${book.title}”.`;
  }));

  const rejectForm = el("div", "pub-inline-form");
  rejectForm.hidden = true;
  const field = el("label", "pub-field");
  field.append(el("span", "", "Reason shown to the publisher"));
  const reason = el("input", "pub-input");
  reason.type = "text";
  reason.maxLength = 500;
  reason.placeholder = "What must be fixed?";
  field.append(reason);
  const confirm = el("button", "pub-btn is-danger", "Send rejection");
  confirm.type = "button";
  const cancel = el("button", "pub-btn is-quiet", "Cancel");
  cancel.type = "button";
  confirm.addEventListener("click", () => {
    if (!reason.value.trim()) {
      status.className = "pub-action-status is-error";
      status.textContent = "Give the publisher a reason for the rejection.";
      reason.focus();
      return;
    }
    void run(confirm, async () => {
      await rejectPublisherBook(book.id, reason.value.trim());
      return `Rejected “${book.title}”. The publisher can read the reason and resubmit.`;
    });
  });
  cancel.addEventListener("click", () => {
    rejectForm.hidden = true;
  });
  reject.addEventListener("click", () => {
    rejectForm.hidden = !rejectForm.hidden;
    if (!rejectForm.hidden) reason.focus();
  });
  rejectForm.append(field, confirm, cancel);
  item.append(actions, rejectForm, status);
  return item;
}

function purchasesCard(data: Dashboard): HTMLElement {
  const wrap = el("div");
  if (data.purchases.length === 0) {
    wrap.append(emptyNote("No paid purchases yet. A purchase appears here only after a signed Stripe webhook records it."));
    return card("Purchases and refunds", "Recent purchases", wrap);
  }
  const table = el("div", "pub-table");
  for (const purchase of data.purchases) table.append(purchaseRow(purchase));
  wrap.append(table);
  return card("Purchases and refunds", `${numberText(data.purchases.length)} recent`, wrap);
}

function purchaseRow(purchase: DashboardPurchase): HTMLElement {
  const row = el("div", "pub-row is-purchase");
  const main = el("div", "pub-row-main");
  main.append(el("p", "pub-row-title", purchase.book_title));
  main.append(el("p", "pub-row-sub", `${purchase.buyer_email || purchase.buyer_id} · ${purchase.publisher_name}`));
  row.append(main);
  row.append(
    tableCell("Amount", money(purchase.amount_pence), true),
    tableCell("Stripe fee", money(purchase.stripe_fee_pence)),
    tableCell("Date", dateText(purchase.paid_at ?? purchase.created_at)),
    tableCell("Status", purchase.status),
  );
  const actions = el("div", "pub-row-actions");
  const status = el("p", "pub-action-status");
  status.setAttribute("role", "status");
  status.textContent =
    purchase.status === "refunded"
      ? `Refunded${purchase.refunded_at ? ` ${dateText(purchase.refunded_at)}` : ""}${purchase.refund_note ? ` · ${purchase.refund_note}` : ""}`
      : purchase.status === "disputed"
        ? "Disputed"
        : "";
  actions.append(status);
  if (purchase.status === "paid") {
    const refund = el("button", "pub-btn is-danger", "Mark refund");
    refund.type = "button";
    const form = el("div", "pub-inline-form");
    form.hidden = true;
    const field = el("label", "pub-field");
    field.append(el("span", "", "Refund note (optional)"));
    const note = el("input", "pub-input");
    note.type = "text";
    note.maxLength = 500;
    note.placeholder = "Why is this being refunded?";
    field.append(note);
    const confirm = el("button", "pub-btn is-danger", "Confirm refund");
    confirm.type = "button";
    const cancel = el("button", "pub-btn is-quiet", "Cancel");
    cancel.type = "button";
    confirm.addEventListener("click", () => {
      confirm.disabled = true;
      status.className = "pub-action-status";
      status.textContent = "Refunding…";
      void refundPurchase(purchase.id, note.value.trim())
        .then(async () => {
          setNotice(`Purchase refunded for “${purchase.book_title}”.`);
          await load();
        })
        .catch((error: unknown) => {
          confirm.disabled = false;
          status.className = "pub-action-status is-error";
          status.textContent = plainError(error);
        });
    });
    cancel.addEventListener("click", () => {
      form.hidden = true;
    });
    refund.addEventListener("click", () => {
      form.hidden = !form.hidden;
      if (!form.hidden) note.focus();
    });
    form.append(field, confirm, cancel);
    actions.append(refund, form);
  }
  row.append(actions);
  return row;
}

function auditCard(): HTMLElement {
  const wrap = el("div");
  if (audit.length === 0) {
    wrap.append(emptyNote("No admin actions recorded yet."));
    return card("Admin audit trail", "Last 100 actions", wrap);
  }
  const labels: Record<string, string> = {
    approve_book: "Approved book",
    reject_book: "Rejected book",
    refund_purchase: "Marked purchase refunded",
    mark_payout_paid: "Marked payout paid",
    stripe_product: "Created or linked Stripe product",
  };
  const list = el("div");
  for (const entry of audit.slice(0, 30)) {
    const row = el("div", "pub-audit-entry");
    const detail = Object.entries(entry.detail ?? {})
      .slice(0, 4)
      .map(([key, value]) => `${key}: ${typeof value === "object" ? JSON.stringify(value) : String(value)}`)
      .join(" · ");
    const left = el("span");
    left.append(el("span", "pub-audit-action", labels[entry.action] ?? entry.action));
    if (entry.target) left.append(document.createTextNode(` · ${entry.target}`));
    row.append(left, el("span", "pub-audit-detail", `${detail ? `${detail} · ` : ""}${dateText(entry.created_at)}`));
    list.append(row);
  }
  wrap.append(list);
  return card("Admin audit trail", `${numberText(audit.length)} recorded actions`, wrap);
}

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function mountShell(): void {
  if (!root) return;
  document.title = "Publisher - Lumcroft";
  const shell = el("div", "shell");
  const appTop = el("header", "app-top");
  const menuButton = el("button", "app-menu-button");
  menuButton.type = "button";
  menuButton.setAttribute("aria-label", "Open menu");
  menuButton.setAttribute("aria-controls", "app-sidebar");
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.append(icon("menu", { size: ICON_SIZE.inline }));
  const topTitle = el("h1", "app-top-title", "Publisher");
  const topAction = el("div", "app-top-action");
  const topBell = el("a", "app-bell");
  topBell.href = "/?page=notifications";
  topBell.setAttribute("aria-label", "Notifications");
  const topBellBadge = createBellBadge("app-bell-badge");
  topBell.append(icon("bell", { size: ICON_SIZE.inline }), topBellBadge);
  appTop.append(menuButton, topTitle, topBell, topAction);

  const rail = el("nav", "rail");
  rail.id = "app-sidebar";
  rail.setAttribute("aria-label", "Lumcroft");
  const railHead = el("div", "rail-head");
  railHead.append(el("p", "rail-brand", "Lumcroft"));
  const closeButton = el("button", "rail-close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close menu");
  closeButton.append(icon("close", { size: ICON_SIZE.inline }));
  railHead.append(closeButton);
  rail.append(railHead);

  const setNavOpen = (open: boolean) => {
    shell.classList.toggle("is-nav-open", open);
    menuButton.setAttribute("aria-expanded", String(open));
  };
  menuButton.addEventListener("click", () => setNavOpen(!shell.classList.contains("is-nav-open")));
  closeButton.addEventListener("click", () => setNavOpen(false));

  const addRail = (label: string, iconName: IconName, href: string, active = false): HTMLAnchorElement => {
    const link = el("a", "rail-item");
    link.href = href;
    if (active) link.setAttribute("aria-current", "page");
    link.append(icon(iconName, { size: ICON_SIZE.rail }), document.createTextNode(label));
    link.addEventListener("click", () => setNavOpen(false));
    rail.append(link);
    return link;
  };
  addRail("Home", "home", "/");
  addRail("Library", "library", "/?page=library");
  addRail("Store", "store", "/?page=store");
  addRail("Fanbases", "users", "/funbases.html");
  addRail("Browser", "globe", "/?page=browser");
  addRail("Reading", "chart", "/?page=reading");
  const notificationsLink = addRail("Notifications", "bell", "/?page=notifications");
  const notificationsBadge = createBellBadge("rail-badge");
  notificationsLink.append(notificationsBadge);
  addRail(PUBLISHER_NAV_ITEM.label, PUBLISHER_NAV_ITEM.icon, PUBLISHER_NAV_ITEM.href, true);
  if (isAdmin) addRail(ADMIN_NAV_ITEM.label, ADMIN_NAV_ITEM.icon, ADMIN_NAV_ITEM.href);
  rail.append(el("div", "rail-divider rail-group-divider"));
  addRail("Settings", "settings", "/?page=settings");
  addRail("Themes", "themes", "/?page=themes");
  addRail("Account", "person", "/shelf.html");
  rail.append(el("div", "rail-spacer"), el("div", "rail-divider rail-end-divider"));
  startUnreadWatch([
    { bell: topBell, badge: topBellBadge },
    { bell: notificationsLink, badge: notificationsBadge },
  ]);

  const scrim = el("div", "rail-scrim");
  scrim.addEventListener("click", () => setNavOpen(false));

  const main = el("main");
  main.id = "main";
  main.tabIndex = -1;
  const page = el("div", "page admin-page publisher-page");

  const head = el("header", "page-head");
  const words = el("div", "page-title");
  const titleRow = el("div", "title-row");
  titleRow.append(
    icon(PUBLISHER_NAV_ITEM.icon, { size: ICON_SIZE.header, className: "page-icon" }),
    el("h1", "greeting", "Publisher"),
  );
  words.append(
    titleRow,
    el(
      "p",
      "subtle",
      isAdmin
        ? "Every publisher, every book, the approval queue, purchases and the monthly 50/50 split."
        : `${me?.profile.display_name ?? "Publisher"} · your books, real readership numbers and your monthly statement.`,
    ),
  );

  const controls = el("div", "pill-row pub-controls");
  const month = el("div", "pub-month");
  month.setAttribute("role", "group");
  month.setAttribute("aria-label", "Statement month");
  const prev = el("button", "", "‹");
  prev.type = "button";
  prev.setAttribute("aria-label", "Previous month");
  monthLabel = el("span", "pub-month-label", monthText(selectedMonth));
  monthLabel.setAttribute("aria-live", "polite");
  const next = el("button", "", "›");
  next.type = "button";
  next.setAttribute("aria-label", "Next month");
  prev.addEventListener("click", () => stepMonth(-1));
  next.addEventListener("click", () => stepMonth(1));
  month.append(prev, monthLabel, next);
  const refresh = el("button", "ctl-button admin-refresh");
  refresh.type = "button";
  refresh.title = "Refresh from the database";
  refresh.append(icon("refresh", { size: ICON_SIZE.inline }), document.createTextNode("Refresh"));
  refresh.addEventListener("click", () => void load());
  refreshButton = refresh;
  controls.append(month, refresh);
  head.append(words, controls);

  noticeHost = el("p", "pub-notice");
  noticeHost.hidden = false;
  scopeHost = el("div", "pub-scope");
  scopeHost.hidden = true;
  bodyHost = el("div", "pub-body");
  page.append(head, noticeHost, scopeHost, bodyHost);
  main.append(page);
  shell.append(appTop, rail, scrim, main);
  root.replaceChildren(shell);
  revealPage();
}

async function start(): Promise<void> {
  if (!root) return;
  const found = await authMe().catch(() => null);
  if (!found || !found.signed_in || !isPublisherRole(found.role, found.is_admin)) {
    // The page is public now: visitors and readers see what publishing offers
    // and how the money works, instead of a 404.
    displayPublisherPublic();
    return;
  }
  account = found;
  try {
    me = await publisherMe();
  } catch (error) {
    if (error instanceof PublisherApiError && [401, 403, 404].includes(error.status)) {
      displayNotFound();
      return;
    }
    displayNotFound();
    return;
  }
  isAdmin = me.admin === true || found.is_admin === true;
  const fromUrl = new URLSearchParams(window.location.search).get("publisher");
  if (isAdmin && fromUrl) selectedPublisherId = fromUrl;
  mountShell();
  await load();
}

void start();
