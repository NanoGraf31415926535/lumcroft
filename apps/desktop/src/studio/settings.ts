// Settings: author profile, pen names, licence and consent history, account
// export, removal requests and book series.

import {
  addPenName,
  deletePenName,
  deleteSeries,
  exportAccount,
  saveAuthorProfile,
  saveSeries,
  updatePenName,
  type StudioBook,
} from "./api";
import {
  button,
  card,
  dateText,
  dateTimeText,
  el,
  emptyState,
  field,
  messageHost,
  pill,
  say,
} from "./dom";
import { licencePanel } from "./overview";
import type { SectionContext } from "./types";

export function renderSettings(ctx: SectionContext): HTMLElement {
  const { overview, actions } = ctx;
  const host = el("div", "studio-section");
  const head = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", "Settings"),
    el("p", "studio-lead", "Your public author page, pen names, recorded terms acceptances, exports and removal requests."),
  );
  head.append(words);
  host.append(head);

  const message = messageHost("studio-message");
  message.hidden = true;
  host.append(message);
  const setMessage = (text: string, isError = false) => say(message, text, isError);
  const run = (task: Promise<unknown>, okText: string) =>
    task
      .then(async () => {
        setMessage(okText);
        await actions.refresh();
      })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : "That change could not be saved. Try again.", true);
      });

  // ---- Author profile ----
  const profileCard = card(
    "Public author page",
    `Readers see your published works at /authors/${overview.author.profile.slug || "your-slug"}. Drafts and stats never appear there.`,
  );
  const profileGrid = el("div", "studio-form-grid");
  const displayName = el("input", "studio-input");
  displayName.type = "text";
  displayName.maxLength = 80;
  displayName.value = overview.author.profile.display_name;
  const slug = el("input", "studio-input");
  slug.type = "text";
  slug.maxLength = 40;
  slug.value = overview.author.profile.slug;
  slug.placeholder = "your-name";
  const website = el("input", "studio-input");
  website.type = "text";
  website.maxLength = 200;
  website.value = overview.author.profile.website_url;
  website.placeholder = "https://example.com";
  const bio = el("textarea", "studio-textarea");
  bio.maxLength = 2000;
  bio.value = overview.author.profile.bio;
  bio.placeholder = "A short note about you and your writing.";
  const bioField = field("Bio", bio);
  bioField.classList.add("is-full");
  profileGrid.append(
    field("Public name", displayName, "3 to 40 characters for the address: a-z, 0-9 and single dashes."),
    field("Author address", slug, "Your public page uses this address. Reserved words are refused."),
    field("Website", website, "Optional. Start with http:// or https://."),
    bioField,
  );
  profileCard.body.append(profileGrid);
  const profileRow = el("div", "studio-actions-row");
  const saveProfile = button("Save author profile", "is-primary", () => {
    saveProfile.disabled = true;
    void run(
      saveAuthorProfile({
        display_name: displayName.value.trim(),
        slug: slug.value.trim(),
        bio: bio.value.trim(),
        website_url: website.value.trim(),
      }),
      "Author profile saved.",
    ).then(() => {
      saveProfile.disabled = false;
    });
  });
  const viewPublic = el("a", "studio-btn is-quiet", "View public author page");
  viewPublic.href = `/authors/${encodeURIComponent(overview.author.profile.slug)}`;
  viewPublic.target = "_blank";
  viewPublic.rel = "noopener";
  profileRow.append(saveProfile, viewPublic);
  profileCard.body.append(profileRow);
  host.append(profileCard.wrap);

  // ---- Pen names ----
  const penCard = card("Pen names", "Publish under another name. Each pen name has its own address. Its own public page shows its published books.");
  const penList = el("div", "studio-pen-list");
  for (const pen of overview.author.pen_names) {
    const row = el("div", "studio-pen-row");
    const name = el("input", "studio-input");
    name.type = "text";
    name.maxLength = 80;
    name.value = pen.name;
    const penSlug = el("input", "studio-input");
    penSlug.type = "text";
    penSlug.maxLength = 40;
    penSlug.value = pen.slug;
    const penBio = el("input", "studio-input");
    penBio.type = "text";
    penBio.maxLength = 2000;
    penBio.value = pen.bio;
    penBio.placeholder = "Short pen name bio";
    const top = el("div", "studio-pen-head");
    top.append(el("strong", "", pen.name), pen.is_default ? pill("Default", "is-good") : pill("Pen name"));
    const grid = el("div", "studio-form-grid");
    grid.append(field("Name", name), field("Address", penSlug), field("Bio", penBio));
    const actionsRow = el("div", "studio-actions-row");
    actionsRow.append(
      button("Save pen name", "", () => {
        void run(
          updatePenName(pen.id, { name: name.value.trim(), slug: penSlug.value.trim(), bio: penBio.value.trim() }),
          "Pen name saved.",
        );
      }),
    );
    if (!pen.is_default) {
      actionsRow.append(
        button("Make default", "is-quiet", () => {
          void run(updatePenName(pen.id, { is_default: true }), "Default pen name updated.");
        }),
        button("Delete", "is-danger", () => {
          void run(deletePenName(pen.id), "Pen name deleted.");
        }),
      );
    }
    row.append(top, grid, actionsRow);
    penList.append(row);
  }
  penCard.body.append(penList);

  const addBox = el("div", "studio-pen-add");
  addBox.append(el("h3", "studio-subhead", "Add a pen name"));
  const newName = el("input", "studio-input");
  newName.type = "text";
  newName.maxLength = 80;
  newName.placeholder = "Pen name";
  const newSlug = el("input", "studio-input");
  newSlug.type = "text";
  newSlug.maxLength = 40;
  newSlug.placeholder = "Leave empty to make it from the name";
  const newBio = el("input", "studio-input");
  newBio.type = "text";
  newBio.maxLength = 2000;
  newBio.placeholder = "Short bio (optional)";
  const newDefault = el("input");
  newDefault.type = "checkbox";
  const defaultLabel = el("label", "studio-check");
  defaultLabel.append(newDefault, el("span", "", "Use as default pen name"));
  const addGrid = el("div", "studio-form-grid");
  addGrid.append(field("Name", newName), field("Address", newSlug), field("Bio", newBio));
  const addRow = el("div", "studio-actions-row");
  addRow.append(
    button("Add pen name", "is-primary", () => {
      if (!newName.value.trim()) {
        setMessage("Give the pen name a name.", true);
        newName.focus();
        return;
      }
      void run(
        addPenName({ name: newName.value.trim(), slug: newSlug.value.trim(), bio: newBio.value.trim(), is_default: newDefault.checked }),
        "Pen name added.",
      );
    }),
    defaultLabel,
  );
  addBox.append(addGrid, addRow);
  penCard.body.append(addBox);
  host.append(penCard.wrap);

  // ---- Licence and consent history ----
  host.append(licencePanel(ctx));
  const consentCard = card("Consent history", "Every acceptance is recorded and cannot be edited or deleted. It is kept with your account history.");
  if (!overview.licence.history || overview.licence.history.length === 0) {
    consentCard.body.append(emptyState("No acceptances recorded yet", "Accept the distribution terms to publish."));
  } else {
    const list = el("div", "studio-history");
    for (const entry of overview.licence.history) {
      const row = el("div", "studio-price-row");
      const kind =
        entry.kind === "distribution_licence"
          ? "Distribution terms"
          : entry.kind === "publisher_terms"
            ? "Publisher terms"
            : entry.kind === "privacy_notice"
              ? "Privacy notice"
              : entry.kind;
      row.append(el("span", "", `${kind} · version ${entry.version}`), el("span", "studio-note", dateTimeText(entry.accepted_at)));
      list.append(row);
    }
    consentCard.body.append(list);
  }
  host.append(consentCard.wrap);

  // ---- Account export ----
  const exportCard = card("Export your account", "Download a copy of your account, author profile, books, consent records and entitlements as JSON.");
  const exportRow = el("div", "studio-actions-row");
  exportRow.append(
    button("Export account data", "", () => {
      void exportAccount()
        .then(() => setMessage("Export downloaded."))
        .catch((error: unknown) => setMessage(error instanceof Error ? error.message : "The export could not be made. Try again.", true));
    }),
    el("span", "studio-note", "Each book can also be exported from its editor, with its original file."),
  );
  exportCard.body.append(exportRow);
  host.append(exportCard.wrap);

  // ---- Removal requests ----
  const removalCard = card("Removal requests", "A removal hides the book from the store and stops sales. Paid readers keep access.");
  if (overview.removal_requests.length === 0) {
    removalCard.body.append(emptyState("No removal requests", "You can request removal from a book's editor."));
  } else {
    const list = el("div", "studio-book-list");
    for (const request of overview.removal_requests) {
      const row = el("div", "studio-book-row is-static");
      const text = el("span", "studio-book-text");
      text.append(
        el("span", "studio-book-title", request.book_title || request.book_id),
        el("span", "studio-book-meta", `${request.reason || "No reason given"} · requested ${dateText(request.requested_at)}`),
      );
      row.append(text, pill(request.status === "completed" ? "Completed" : request.status === "rejected" ? "Declined" : "Requested", request.status === "completed" ? "is-good" : "is-wait"));
      list.append(row);
    }
    removalCard.body.append(list);
  }
  host.append(removalCard.wrap);

  // ---- Series ----
  const seriesCard = card("Series", "Group your works in reading order. A series listing shows only published works to readers.");
  const seriesList = el("div", "studio-series-list");
  if (overview.series.length === 0) {
    seriesList.append(emptyState("No series yet", "Make a series to link books that belong together."));
  }
  for (const series of overview.series) {
    const row = el("div", "studio-series-row");
    const top = el("div", "studio-pen-head");
    top.append(el("strong", "", series.title), el("span", "studio-note", `/series/${series.slug}`));
    const titles = series.items.map((item, index) => `${String(index + 1)}. ${item.title}`).join(" · ") || "No books in this series yet.";
    row.append(top, el("p", "studio-book-meta", titles));
    const rowActions = el("div", "studio-actions-row");
    rowActions.append(
      button("Delete series", "is-danger", () => {
        void run(deleteSeries(series.id), "Series deleted.");
      }),
    );
    row.append(rowActions);
    seriesList.append(row);
  }
  seriesCard.body.append(seriesList);

  const works = new Map<string, StudioBook>();
  for (const book of overview.books) {
    if (book.work_id && !works.has(book.work_id)) works.set(book.work_id, book);
  }
  const addSeriesBox = el("div", "studio-pen-add");
  addSeriesBox.append(el("h3", "studio-subhead", "New series"));
  const seriesTitle = el("input", "studio-input");
  seriesTitle.type = "text";
  seriesTitle.maxLength = 200;
  seriesTitle.placeholder = "Series title";
  const seriesDescription = el("input", "studio-input");
  seriesDescription.type = "text";
  seriesDescription.maxLength = 2000;
  seriesDescription.placeholder = "What connects these books? (optional)";
  const seriesGrid = el("div", "studio-form-grid");
  seriesGrid.append(field("Title", seriesTitle), field("Description", seriesDescription));
  const workChoices = el("div", "studio-work-choices");
  const boxes: { id: string; input: HTMLInputElement }[] = [];
  if (works.size === 0) {
    workChoices.append(el("p", "studio-note", "Add a book first. Its work can then join a series."));
  } else {
    workChoices.append(el("p", "studio-label", "Books in reading order (tick each book that belongs in the series)"));
    for (const book of works.values()) {
      const box = el("input");
      box.type = "checkbox";
      boxes.push({ id: book.work_id as string, input: box });
      const label = el("label", "studio-check");
      label.append(box, el("span", "", book.title || "Untitled"));
      workChoices.append(label);
    }
  }
  const seriesActions = el("div", "studio-actions-row");
  seriesActions.append(
    button("Create series", "is-primary", () => {
      if (!seriesTitle.value.trim()) {
        setMessage("Give the series a title.", true);
        seriesTitle.focus();
        return;
      }
      void run(
        saveSeries({
          title: seriesTitle.value.trim(),
          description: seriesDescription.value.trim(),
          work_ids: boxes.filter((item) => item.input.checked).map((item) => item.id),
        }),
        "Series created.",
      );
    }),
  );
  addSeriesBox.append(seriesGrid, workChoices, seriesActions);
  seriesCard.body.append(addSeriesBox);
  host.append(seriesCard.wrap);

  return host;
}
