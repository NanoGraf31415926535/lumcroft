// Overview: the author's first screen. Counts of works by state, the licence
// reminder when it is not accepted, and the next step for each draft.

import { button, card, dateText, el, emptyState, link, money, pill, say, statusClass, statusLabel, validationLabel } from "./dom";
import type { SectionContext } from "./types";

/// The full distribution terms, shown before an author accepts them.
export function licencePanel(ctx: SectionContext, onAccepted?: () => void): HTMLElement {
  const { licence, actions } = ctx;
  const { wrap, body } = card(
    "Distribution terms",
    licence.accepted
      ? `Accepted ${dateText(licence.accepted_at)} · version ${licence.accepted_version ?? licence.version}`
      : "Read and accept these terms before you publish a book.",
  );
  body.append(el("p", "studio-licence-sentence", licence.sentence));
  const list = el("ul", "studio-licence-points");
  for (const point of licence.points) list.append(el("li", "", point));
  body.append(list);
  const details = el("details", "studio-licence-full");
  details.append(el("summary", "", "Read the full terms"));
  for (const paragraph of licence.text.split(/\n\n+/)) {
    if (paragraph.trim()) details.append(el("p", "", paragraph.trim()));
  }
  body.append(details);
  const message = el("p", "studio-message");
  message.hidden = true;
  if (licence.accepted) {
    body.append(pill("Terms accepted", "is-good"));
  } else {
    const accept = button("I have read and accept the distribution terms", "is-primary", () => {
      accept.disabled = true;
      accept.textContent = "Recording acceptance…";
      void actions
        .acceptLicence()
        .then(() => {
          say(message, "Terms accepted. You can now send books for review.");
          onAccepted?.();
        })
        .catch((error: unknown) => {
          accept.disabled = false;
          accept.textContent = "I have read and accept the distribution terms";
          say(message, error instanceof Error ? error.message : "The terms could not be saved. Try again.", true);
        });
    });
    const row = el("div", "studio-actions-row");
    row.append(accept, message);
    body.append(row);
  }
  return wrap;
}

function countCard(label: string, value: number, tab: string, actions: SectionContext["actions"]): HTMLElement {
  const node = button("", "studio-count");
  node.append(el("span", "studio-count-value", String(value)), el("span", "studio-count-label", label));
  node.addEventListener("click", () => actions.go(tab));
  return node;
}

export function renderOverview(ctx: SectionContext): HTMLElement {
  const { overview, actions } = ctx;
  const host = el("div", "studio-section");
  const intro = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", `Welcome, ${overview.author.profile.display_name || overview.profile.display_name || "author"}`),
    el(
      "p",
      "studio-lead",
      "Write under your own name or a pen name. Every book goes through review before it appears in the store. You keep your rights and can unpublish at any time.",
    ),
  );
  const actionsRow = el("div", "studio-actions-row");
  actionsRow.append(
    button("Add a book", "is-primary", () => actions.go("books", "new")),
    link("Edit profile and pen names", "/studio.html?tab=settings", "is-quiet"),
  );
  intro.append(words, actionsRow);
  host.append(intro);

  if (!ctx.licence.accepted) {
    host.append(licencePanel(ctx));
  }

  const counts = el("div", "studio-counts");
  counts.append(
    countCard("All books", overview.counts.total, "books", actions),
    countCard("Drafts", overview.counts.draft, "books", actions),
    countCard("In review", overview.counts.pending, "books", actions),
    countCard("Published", overview.counts.approved, "books", actions),
    countCard("Unpublished", overview.counts.unpublished, "books", actions),
    countCard("Removed", overview.counts.removed, "books", actions),
  );
  host.append(counts);

  const recent = card("Your books", "Drafts and books in review are visible only to you.");
  if (overview.books.length === 0) {
    recent.body.append(
      emptyState(
        "No books yet",
        "Upload an EPUB or PDF, set a price or make it free, and send it for review.",
        button("Add your first book", "is-primary", () => actions.go("books", "new")),
      ),
    );
  } else {
    const list = el("div", "studio-book-list");
    for (const book of overview.books.slice(0, 5)) {
      const row = button("", "studio-book-row");
      const text = el("span", "studio-book-text");
      text.append(
        el("span", "studio-book-title", book.title || "Untitled"),
        el(
          "span",
          "studio-book-meta",
          `${book.pen_name || book.author || "No author yet"} · ${book.is_free ? "Free" : money(book.price_pence)} · ${book.format.toUpperCase()}`,
        ),
      );
      const marks = el("span", "studio-book-marks");
      marks.append(
        pill(statusLabel(book.status), statusClass(book.status)),
        pill(validationLabel(book.validation_status), statusClass(book.validation_status)),
      );
      row.append(text, marks);
      row.addEventListener("click", () => actions.go("books", book.id));
      list.append(row);
    }
    recent.body.append(list);
  }
  host.append(recent.wrap);
  return host;
}

export function renderStats(ctx: SectionContext): HTMLElement {
  const { overview } = ctx;
  const host = el("div", "studio-section");
  host.append(el("h2", "studio-heading", "Stats"));
  host.append(
    el(
      "p",
      "studio-lead",
      "These numbers are private to you. They cover your books in the store and never appear on your public author page.",
    ),
  );
  const grid = el("div", "studio-stat-grid");
  const totals = overview.books.reduce(
    (sum, book) => ({
      shelf: sum.shelf + (book.stats?.shelf_adds ?? 0),
      bought: sum.bought + (book.stats?.copies_bought ?? 0),
      finished: sum.finished + (book.stats?.readers_finished ?? 0),
      reading: sum.reading + (book.stats?.still_reading ?? 0),
      previews: sum.previews + (book.stats?.preview_reads ?? 0),
      ratings: sum.ratings + (book.stats?.rating_count ?? 0),
    }),
    { shelf: 0, bought: 0, finished: 0, reading: 0, previews: 0, ratings: 0 },
  );
  const item = (label: string, value: string, note = "") => {
    const node = el("div", "studio-stat");
    node.append(el("span", "studio-stat-value", value), el("span", "studio-stat-label", label));
    if (note) node.append(el("span", "studio-note", note));
    return node;
  };
  grid.append(
    item("Shelf adds", String(totals.shelf), "Readers who added a book to their shelf"),
    item("Copies bought", String(totals.bought), "Paid copies across all books"),
    item("Readers finished", String(totals.finished)),
    item("Still reading", String(totals.reading)),
    item("Preview reads", String(totals.previews)),
    item("Ratings", String(totals.ratings)),
  );
  host.append(grid);
  const perBook = card("By book", "Stats for each of your books.");
  if (overview.books.length === 0) {
    perBook.body.append(emptyState("No stats yet", "Stats appear after your first book is published."));
  } else {
    const list = el("div", "studio-book-list");
    for (const book of overview.books) {
      const row = el("div", "studio-book-row is-static");
      const text = el("span", "studio-book-text");
      text.append(
        el("span", "studio-book-title", book.title || "Untitled"),
        el(
          "span",
          "studio-book-meta",
          `Shelf adds ${book.stats?.shelf_adds ?? 0} · Bought ${book.stats?.copies_bought ?? 0} · Finished ${book.stats?.readers_finished ?? 0} · Preview reads ${book.stats?.preview_reads ?? 0}`,
        ),
      );
      row.append(text, pill(statusLabel(book.status), statusClass(book.status)));
      list.append(row);
    }
    perBook.body.append(list);
  }
  host.append(perBook.wrap);
  return host;
}
