// Books: the list of the author's works and the editor for one book. The
// editor edits metadata, cover, file, price, discount and the free sample.
// Publishing always sends the book to review first.

import { parseEpub, parsePdf } from "../platform/web-parse";
import {
  deleteBook,
  exportBook,
  getPricing,
  requestRemoval,
  saveBook,
  savePricing,
  submitBook,
  unpublishBook,
  type PriceRow,
  type PricingPayload,
  type SaveBookPayload,
  type StudioBook,
} from "./api";
import {
  button,
  bytesOfFile,
  bytesToBase64,
  card,
  dateText,
  dateTimeText,
  el,
  emptyState,
  field,
  link,
  messageHost,
  money,
  penceOfPounds,
  pill,
  poundsOfPence,
  say,
  splitList,
  statusClass,
  statusLabel,
  validationLabel,
} from "./dom";
import type { SectionContext } from "./types";

const LANGUAGES = ["en", "fr", "de", "es", "it", "pt", "nl", "ru", "uk", "pl", "ar", "hi", "ja", "zh"];
const MAX_FILE = 16 * 1024 * 1024;
const MAX_COVER = 1024 * 1024;

let filter = "all";

function coverThumb(book: StudioBook): HTMLElement {
  const box = el("span", "studio-cover");
  if (book.cover_url) {
    const image = el("img");
    image.src = book.cover_url;
    image.alt = "";
    image.loading = "lazy";
    image.addEventListener("error", () => {
      image.remove();
      box.textContent = (book.title || "?").slice(0, 2).toUpperCase();
    });
    box.append(image);
  } else {
    box.textContent = (book.title || "?").slice(0, 2).toUpperCase();
  }
  return box;
}

function priceLine(book: StudioBook): string {
  if (book.is_free && !book.on_sale) return "Free";
  const current = book.is_free ? "Free" : money(book.price_pence);
  if (book.sale_price_pence !== null && book.on_sale) {
    return `${money(book.sale_price_pence)} for a limited time (usually ${money(book.list_price_pence)})`;
  }
  if (book.sale_price_pence !== null) return `${current} · sale scheduled or ended`;
  return current;
}

export function renderBooks(ctx: SectionContext, selectedId: string): HTMLElement {
  if (selectedId === "new") return renderEditor(ctx, null);
  if (selectedId) {
    const found = ctx.overview.books.find((book) => book.id === selectedId);
    if (found) return renderEditor(ctx, found);
  }
  return renderList(ctx);
}

function renderList(ctx: SectionContext): HTMLElement {
  const { overview, actions } = ctx;
  const host = el("div", "studio-section");
  const head = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", "Books"),
    el("p", "studio-lead", "Drafts, books in review, published books, unpublished books and removed books. Only you see this list."),
  );
  const add = button("Add a book", "is-primary", () => actions.go("books", "new"));
  head.append(words, add);
  host.append(head);

  const filters = el("div", "studio-filters");
  const options: [string, string][] = [
    ["all", `All ${String(overview.counts.total)}`],
    ["draft", `Drafts ${String(overview.counts.draft)}`],
    ["pending", `In review ${String(overview.counts.pending)}`],
    ["approved", `Published ${String(overview.counts.approved)}`],
    ["unpublished", `Unpublished ${String(overview.counts.unpublished)}`],
    ["removed", `Removed ${String(overview.counts.removed)}`],
    ["rejected", `Not approved ${String(overview.counts.rejected)}`],
  ];
  for (const [key, label] of options) {
    const chip = button(label, "studio-chip", () => {
      filter = key;
      actions.refresh().catch(() => {});
    });
    chip.setAttribute("aria-pressed", String(filter === key));
    filters.append(chip);
  }
  host.append(filters);

  const shown = overview.books.filter((book) => filter === "all" || book.status === filter);
  if (shown.length === 0) {
    host.append(
      emptyState(
        filter === "all" ? "No books yet" : "No books in this state",
        filter === "all"
          ? "Upload an EPUB or PDF, set a price or make it free, and send it for review."
          : "Choose another filter or add a book.",
        filter === "all" ? button("Add your first book", "is-primary", () => actions.go("books", "new")) : undefined,
      ),
    );
    return host;
  }

  const list = el("div", "studio-book-list");
  for (const book of shown) {
    const row = button("", "studio-book-row");
    row.append(coverThumb(book));
    const text = el("span", "studio-book-text");
    text.append(
      el("span", "studio-book-title", book.title || "Untitled"),
      el("span", "studio-book-meta", `${book.pen_name || book.author || "No author yet"} · ${book.format.toUpperCase()} · ${priceLine(book)}`),
      el("span", "studio-book-meta", `Updated ${dateText(book.updated_at)} · ${String(book.word_count)} words · ${book.file_name}`),
      ...(book.reject_reason ? [el("span", "studio-book-warn", `Review note: ${book.reject_reason}`)] : []),
      ...(book.validation_status !== "passed" ? [el("span", "studio-book-warn", `${validationLabel(book.validation_status)}: ${book.validation_note || "No note."}`)] : []),
    );
    const marks = el("span", "studio-book-marks");
    marks.append(
      pill(statusLabel(book.status), statusClass(book.status)),
      pill(book.is_free ? "Free" : money(book.price_pence)),
    );
    row.append(text, marks);
    row.addEventListener("click", () => actions.go("books", book.id));
    list.append(row);
  }
  host.append(list);
  return host;
}

function isoToLocalInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function localInputToIso(value: string): string | null {
  if (!value.trim()) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

function renderEditor(ctx: SectionContext, existing: StudioBook | null): HTMLElement {
  const { overview, actions, licence } = ctx;
  const host = el("div", "studio-section");
  const top = el("div", "studio-intro");
  const back = link("← All books", "/studio.html?tab=books", "is-quiet");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", existing ? `Edit “${existing.title || "Untitled"}”` : "New book"),
    el(
      "p",
      "studio-lead",
      existing
        ? "Changes to the title, author, file, price or sample send a published book back to review. Other details stay live."
        : "Save the book as a draft first. Nothing appears in the store until you send it for review and it is approved.",
    ),
  );
  top.append(back, words);
  host.append(top);

  if (existing) {
    const marks = el("div", "studio-marks-row");
    marks.append(
      pill(statusLabel(existing.status), statusClass(existing.status)),
      pill(validationLabel(existing.validation_status), statusClass(existing.validation_status)),
      pill(`Sample: ${existing.sample_type === "first_chapter" ? "first chapter free" : existing.sample_type === "percent" ? `first ${String(existing.sample_percent)}% free` : "no free sample"}`),
    );
    if (existing.validation_note) marks.append(el("span", "studio-note", existing.validation_note));
    host.append(marks);
    if (existing.status === "approved" && existing.share_url) {
      const row = el("p", "studio-note");
      const share = link(`Share link ${existing.share_url}`, existing.share_url, "is-quiet");
      row.append(share);
      host.append(row);
    }
    if (existing.reject_reason) host.append(el("p", "studio-book-warn", `Not approved: ${existing.reject_reason}`));
  }
  if (!licence.accepted) {
    host.append(el("p", "studio-book-warn", "Accept the distribution terms in Overview before you send this book for review."));
  }

  const message = messageHost("studio-message");
  message.hidden = true;
  host.append(message);
  const setMessage = (text: string, isError = false) => {
    say(message, text, isError);
    actions.setStatus(text, isError);
  };

  // ---- Metadata, cover and file ----
  const metaCard = card(existing ? "Details, cover and file" : "Book details, cover and file", "Title and author from the file come from the file itself when it carries them.");
  const grid = el("div", "studio-form-grid");

  const title = el("input", "studio-input");
  title.type = "text";
  title.maxLength = 200;
  title.value = existing?.title ?? "";
  title.placeholder = "The title readers will see";
  grid.append(field("Title", title));

  const penSelect = el("select", "studio-input");
  const nonePen = el("option", "", "Type an author name below");
  nonePen.value = "";
  penSelect.append(nonePen);
  for (const pen of overview.author.pen_names) {
    const option = el("option", "", pen.is_default ? `${pen.name} (default pen name)` : pen.name);
    option.value = pen.id;
    penSelect.append(option);
  }
  penSelect.value = existing?.pen_name_id ?? overview.author.pen_names.find((pen) => pen.is_default)?.id ?? "";
  grid.append(field("Publish under", penSelect, "A pen name keeps this book separate from your other writing."));

  const author = el("input", "studio-input");
  author.type = "text";
  author.maxLength = 200;
  author.value = existing?.author ?? "";
  author.placeholder = "Author name";
  grid.append(field("Author name", author, "Used when no pen name is chosen. A name inside the file takes priority."));

  const description = el("textarea", "studio-textarea");
  description.maxLength = 5000;
  description.value = existing?.description ?? "";
  description.placeholder = "What is this book about?";
  const descField = field("Description", description);
  descField.classList.add("is-full");
  grid.append(descField);

  const language = el("select", "studio-input");
  for (const code of LANGUAGES) {
    const option = el("option", "", code.toUpperCase());
    option.value = code;
    language.append(option);
  }
  language.value = existing?.language ?? "en";
  grid.append(field("Language", language));

  const categories = el("input", "studio-input");
  categories.type = "text";
  categories.value = (existing?.categories ?? []).join(", ");
  categories.placeholder = "Fiction, History";
  grid.append(field("Categories", categories, "Comma separated, up to 8."));

  const tags = el("input", "studio-input");
  tags.type = "text";
  tags.value = (existing?.tags ?? []).join(", ");
  tags.placeholder = "short stories, london";
  grid.append(field("Tags", tags, "Comma separated, up to 12."));

  // Cover
  let cover: { type: string; data_base64: string } | null = existing?.has_cover ? { type: "image/jpeg", data_base64: "" } : null;
  let coverChanged = false;
  const coverInput = el("input");
  coverInput.type = "file";
  coverInput.accept = "image/jpeg,image/png,image/webp";
  coverInput.hidden = true;
  const coverButton = button("Choose cover image");
  const coverRemove = button("Remove cover", "is-quiet");
  coverRemove.hidden = !existing?.has_cover;
  const coverPreview = el("div", "studio-cover-preview");
  const coverImg = el("img");
  coverImg.alt = "";
  coverImg.hidden = true;
  const coverNote = el("span", "studio-note", "Optional JPEG, PNG or WebP up to 1 MB.");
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
      coverNote.textContent = `${picked.name} (${String(Math.round(picked.size / 1024))} KB).`;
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
  const coverRow = el("div", "studio-actions-row");
  coverRow.append(coverButton, coverRemove, coverInput);
  const coverField = el("div", "studio-field is-full");
  coverField.append(el("span", "studio-label", "Cover image"), coverRow, coverPreview);
  grid.append(coverField);

  // Book file
  let chosenFile: File | null = null;
  const fileInput = el("input");
  fileInput.type = "file";
  fileInput.accept = ".epub,application/epub+zip,.pdf,application/pdf";
  fileInput.hidden = true;
  const fileButton = button(existing ? "Replace EPUB or PDF" : "Choose EPUB or PDF");
  const fileNote = el(
    "span",
    "studio-note",
    existing
      ? `Current file: ${existing.file_name} (${String(Math.round(existing.file_size / 1024))} KB). Leave it to keep this file.`
      : "EPUB or PDF, up to 16 MB. The server checks the file before the book can be published.",
  );
  fileButton.addEventListener("click", () => fileInput.click());
  fileInput.addEventListener("change", () => {
    const picked = fileInput.files?.[0] ?? null;
    if (!picked) return;
    const lower = picked.name.toLowerCase();
    if (!lower.endsWith(".epub") && !lower.endsWith(".pdf")) {
      fileNote.textContent = "Choose a file that ends in .epub or .pdf.";
      chosenFile = null;
      return;
    }
    if (picked.size > MAX_FILE) {
      fileNote.textContent = "That file is larger than 16 MB. Choose a smaller EPUB or PDF.";
      chosenFile = null;
      return;
    }
    chosenFile = picked;
    fileNote.textContent = `Chosen: ${picked.name} (${String(Math.round(picked.size / 1024))} KB). It is checked and uploaded when you save.`;
  });
  const fileRow = el("div", "studio-actions-row");
  fileRow.append(fileButton, fileInput);
  const fileField = el("div", "studio-field is-full");
  fileField.append(el("span", "studio-label", "Book file"), fileRow, fileNote);
  grid.append(fileField);

  metaCard.body.append(grid);

  const saveRow = el("div", "studio-actions-row");
  const save = button(existing ? "Save details" : "Save draft", "is-primary");
  saveRow.append(save);
  metaCard.body.append(saveRow);
  host.append(metaCard.wrap);

  // ---- Price, discount and sample ----
  const priceCard = card("Price, discount and free sample", "Free or paid from £0.99 to £99.99. A short sample or the first chapter can be free for readers.");
  const priceGrid = el("div", "studio-form-grid");
  let isFree = existing ? existing.is_free : true;
  const modeRow = el("div", "studio-toggle-row");
  const freeBtn = button("Free", "studio-chip");
  const paidBtn = button("Paid in GBP", "studio-chip");
  const priceInput = el("input", "studio-input");
  priceInput.type = "text";
  priceInput.inputMode = "decimal";
  priceInput.placeholder = "4.99";
  priceInput.value = existing && !existing.is_free ? poundsOfPence(existing.list_price_pence ?? existing.price_pence) : "4.99";
  const priceWrap = field("Regular price in pounds", priceInput, "Between £0.99 and £99.99.");
  const paintMode = () => {
    freeBtn.setAttribute("aria-pressed", String(isFree));
    paidBtn.setAttribute("aria-pressed", String(!isFree));
    priceWrap.hidden = isFree;
  };
  freeBtn.addEventListener("click", () => {
    isFree = true;
    paintMode();
  });
  paidBtn.addEventListener("click", () => {
    isFree = false;
    paintMode();
  });
  paintMode();
  modeRow.append(freeBtn, paidBtn);
  const priceField = el("div", "studio-field");
  priceField.append(el("span", "studio-label", "Price"), modeRow, priceWrap);
  priceGrid.append(priceField);

  const sampleSelect = el("select", "studio-input");
  for (const [value, label] of [
    ["percent", "Short sample (a percent of the book)"],
    ["first_chapter", "First chapter free"],
    ["none", "No free sample"],
  ]) {
    const option = el("option", "", label);
    option.value = value;
    sampleSelect.append(option);
  }
  sampleSelect.value = existing?.sample_type && existing.sample_type !== "none" ? existing.sample_type : existing ? existing.sample_type : "percent";
  const samplePercent = el("input", "studio-input");
  samplePercent.type = "number";
  samplePercent.min = "1";
  samplePercent.max = "50";
  samplePercent.value = String(existing?.sample_percent && existing.sample_percent > 0 ? existing.sample_percent : 10);
  const samplePercentWrap = field("Sample size in percent", samplePercent, "1 to 50 percent of the book.");
  const paintSample = () => {
    samplePercentWrap.hidden = sampleSelect.value !== "percent";
  };
  sampleSelect.addEventListener("change", paintSample);
  paintSample();
  priceGrid.append(field("Free sample", sampleSelect), samplePercentWrap);

  const discountToggle = el("input");
  discountToggle.type = "checkbox";
  discountToggle.checked = existing?.sale_price_pence !== null && existing?.sale_price_pence !== undefined;
  const discountWrap = el("label", "studio-check");
  discountWrap.append(discountToggle, el("span", "", "Run a discount for a limited time"));
  const salePrice = el("input", "studio-input");
  salePrice.type = "text";
  salePrice.inputMode = "decimal";
  salePrice.placeholder = "2.99";
  salePrice.value = existing?.sale_price_pence !== null && existing?.sale_price_pence !== undefined ? poundsOfPence(existing.sale_price_pence) : "";
  const salePriceField = field("Sale price in pounds", salePrice, "Must be lower than the regular price and at least £0.99.");
  const saleStart = el("input", "studio-input");
  saleStart.type = "datetime-local";
  saleStart.value = isoToLocalInput(existing?.sale_starts_at ?? null);
  const saleEnd = el("input", "studio-input");
  saleEnd.type = "datetime-local";
  saleEnd.value = isoToLocalInput(existing?.sale_ends_at ?? null);
  const saleFields = el("div", "studio-form-grid is-nested");
  saleFields.append(salePriceField, field("Starts", saleStart), field("Ends", saleEnd));
  const paintDiscount = () => {
    saleFields.hidden = !discountToggle.checked;
  };
  discountToggle.addEventListener("change", paintDiscount);
  paintDiscount();
  const discountField = el("div", "studio-field is-full");
  discountField.append(el("span", "studio-label", "Discount"), discountWrap, saleFields);
  priceGrid.append(discountField);
  priceCard.body.append(priceGrid);

  const priceRow = el("div", "studio-actions-row");
  const savePrice = button(existing ? "Save price and sample" : "Save price and sample with draft", "is-primary");
  priceRow.append(savePrice, el("span", "studio-note", existing?.on_sale ? `Sale is live until ${dateTimeText(existing.sale_ends_at)}.` : ""));
  priceCard.body.append(priceRow);
  if (existing) {
    const historyHost = el("div", "studio-history");
    historyHost.append(el("p", "studio-note", "Loading price history…"));
    priceCard.body.append(historyHost);
    void getPricing(existing.id)
      .then((answer) => paintHistory(historyHost, answer.history))
      .catch(() => {
        historyHost.replaceChildren(el("p", "studio-note", "Price history is not available right now."));
      });
  }
  host.append(priceCard.wrap);

  // ---- Actions ----
  const actionCard = card("Publishing actions", "Free and paid books both go through review before they appear in the store.");
  const actionRow = el("div", "studio-actions-row");
  if (existing) {
    if (["draft", "rejected", "unpublished"].includes(existing.status)) {
      actionRow.append(
        button("Send for review", "is-primary", () => {
          void run(submitBook(existing.id), "Sent for review. The store shows it only after approval.");
        }),
      );
    }
    if (["approved", "pending"].includes(existing.status)) {
      actionRow.append(
        button("Unpublish", "", () => {
          void run(unpublishBook(existing.id), "The book is unpublished and hidden from the store. Buyers keep access.");
        }),
      );
    }
    actionRow.append(button("Export book and metadata", "", () => {
      void exportBook(existing.id, existing.title).catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : "The export could not be made. Try again.", true);
      });
    }));
    if (["draft", "rejected"].includes(existing.status)) {
      actionRow.append(button("Delete draft", "is-danger", () => {
        void run(deleteBook(existing.id), "Draft deleted.").then(() => actions.go("books"));
      }));
    }
  }
  actionCard.body.append(actionRow);

  if (existing && existing.status !== "removed") {
    const removalBox = el("div", "studio-removal-box");
    removalBox.append(
      el("h3", "studio-subhead", "Request removal"),
      el("p", "studio-note", "Removal hides the book from the store and stops sales. Buyers who already paid keep access to their copy."),
    );
    const reason = el("input", "studio-input");
    reason.type = "text";
    reason.maxLength = 1000;
    reason.placeholder = "Why should this book be removed? (optional)";
    const removeBook = button("Request removal", "is-danger", () => {
      void run(requestRemoval(existing.id, reason.value.trim()), "Removal requested. The book is hidden from the store.");
    });
    const removalRow = el("div", "studio-actions-row");
    removalRow.append(reason, removeBook);
    removalBox.append(removalRow);
    actionCard.body.append(removalBox);
  }
  host.append(actionCard.wrap);

  function run(task: Promise<unknown>, okText: string): Promise<void> {
    return task
      .then(async () => {
        setMessage(okText);
        await actions.refresh();
      })
      .catch((error: unknown) => {
        setMessage(error instanceof Error ? error.message : "That action failed. Try again.", true);
      });
  }

  function pricingPayload(): PricingPayload | string {
    let listPence = 0;
    if (!isFree) {
      const parsed = penceOfPounds(priceInput.value);
      if (parsed === null || parsed < 99 || parsed > 9999) return "A paid book must cost between £0.99 and £99.99.";
      listPence = parsed;
    }
    let salePence: number | null = null;
    let starts: string | null = null;
    let ends: string | null = null;
    if (discountToggle.checked) {
      salePence = penceOfPounds(salePrice.value);
      if (salePence === null || salePence < 99 || salePence > 9999) return "A sale price must be between £0.99 and £99.99.";
      if (isFree) return "A free book needs no discount.";
      if (salePence >= listPence) return "The sale price must be lower than the regular price.";
      starts = localInputToIso(saleStart.value);
      ends = localInputToIso(saleEnd.value);
      if (saleStart.value && !starts) return "Give a real start date for the discount.";
      if (saleEnd.value && !ends) return "Give a real end date for the discount.";
      if (starts && ends && new Date(ends).getTime() <= new Date(starts).getTime()) return "The discount must end after it starts.";
    }
    const sampleType = sampleSelect.value === "first_chapter" || sampleSelect.value === "none" ? sampleSelect.value : "percent";
    let sampleValue = 10;
    if (sampleType === "percent") {
      sampleValue = Math.round(Number(samplePercent.value));
      if (!Number.isInteger(sampleValue) || sampleValue < 1 || sampleValue > 50) return "Give a sample size from 1 to 50 percent.";
    }
    return {
      price_pence: listPence,
      sale_price_pence: salePence,
      sale_starts_at: starts,
      sale_ends_at: ends,
      sample_type: sampleType,
      sample_percent: sampleValue,
    };
  }

  function readPricing(): PricingPayload | string {
    return pricingPayload();
  }

  savePrice.addEventListener("click", () => {
    void (async () => {
      if (!existing) {
        void save.click();
        return;
      }
      const pricing = readPricing();
      if (typeof pricing === "string") {
        setMessage(pricing, true);
        return;
      }
      savePrice.disabled = true;
      savePrice.textContent = "Saving…";
      try {
        await savePricing(existing.id, pricing);
        setMessage("Price, discount and sample saved.");
        await actions.refresh();
      } catch (error) {
        savePrice.disabled = false;
        savePrice.textContent = "Save price and sample";
        setMessage(error instanceof Error ? error.message : "The price could not be saved. Try again.", true);
      }
    })();
  });

  save.addEventListener("click", () => {
    void (async () => {
      const cleanTitle = title.value.trim();
      const chosenPen = overview.author.pen_names.find((pen) => pen.id === penSelect.value) ?? null;
      const cleanAuthor = chosenPen ? chosenPen.name : author.value.trim();
      if (!cleanTitle) {
        setMessage("Give the book a title.", true);
        title.focus();
        return;
      }
      if (!cleanAuthor) {
        setMessage("Give the book an author or choose a pen name.", true);
        author.focus();
        return;
      }
      const pricing = readPricing();
      if (typeof pricing === "string") {
        setMessage(pricing, true);
        return;
      }
      if (!existing && !chosenFile) {
        setMessage("Choose an EPUB or PDF file for the book.", true);
        return;
      }
      const payload: SaveBookPayload = {
        title: cleanTitle,
        author: cleanAuthor,
        description: description.value.trim(),
        language: language.value,
        categories: splitList(categories.value),
        tags: splitList(tags.value),
        is_free: pricing.price_pence === 0,
        price_pence: pricing.price_pence,
        pen_name_id: penSelect.value || undefined,
      };
      if (coverChanged) payload.cover = cover;
      save.disabled = true;
      save.textContent = "Saving…";
      try {
        if (chosenFile) {
          const lower = chosenFile.name.toLowerCase();
          const bytes = await bytesOfFile(chosenFile);
          payload.file_name = chosenFile.name;
          payload.file_base64 = bytesToBase64(bytes);
          if (lower.endsWith(".pdf")) {
            payload.document = await parsePdf(bytes, cleanTitle);
          } else {
            payload.document = await parseEpub(bytes);
          }
        }
        const saved = await saveBook(payload, existing?.id);
        let pricingSaved = true;
        try {
          await savePricing(saved.book.id, pricing);
        } catch (error) {
          pricingSaved = false;
          setMessage(
            `Details saved, but the price or sample could not be saved: ${error instanceof Error ? error.message : "Try again."}`,
            true,
          );
        }
        if (pricingSaved) setMessage(existing ? "Saved." : "Draft saved.");
        await actions.go("books", saved.book.id);
      } catch (error) {
        save.disabled = false;
        save.textContent = existing ? "Save details" : "Save draft";
        setMessage(error instanceof Error ? error.message : "The book could not be saved. Try again.", true);
      }
    })();
  });

  return host;
}

function paintHistory(host: HTMLElement, history: PriceRow[]): void {
  host.replaceChildren();
  if (!history || history.length === 0) {
    host.append(el("p", "studio-note", "No price changes recorded yet."));
    return;
  }
  host.append(el("p", "studio-note", "Price history"));
  const list = el("div", "studio-price-history");
  for (const row of history.slice(0, 8)) {
    const line = el("div", "studio-price-row");
    line.append(
      el("span", "", `${row.kind === "sale" ? "Sale" : "Regular"} · ${money(row.price_pence)}`),
      el(
        "span",
        "studio-note",
        `${row.starts_at ? dateTimeText(row.starts_at) : "Always"}${row.ends_at ? ` to ${dateTimeText(row.ends_at)}` : ""}${row.active ? "" : " · ended"} · added ${dateText(row.created_at)}`,
      ),
    );
    list.append(line);
  }
  host.append(list);
}
