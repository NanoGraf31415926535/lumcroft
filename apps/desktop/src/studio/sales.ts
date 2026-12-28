// Sales: live earnings read from the immutable ledger, per book, over time,
// transactions and closed statements. A separate card shows simulated money
// only when PAYMENTS_MODE=simulated, always with the simulation label.

import {
  getEarnings,
  getEarningsTransactions,
  getSimSummary,
  getStatements,
  type BookEarnings,
  type EarningsTotals,
  type EarningsTransaction,
  type PublisherEarnings,
  type SimSummary,
  type Statement,
} from "./api";
import {
  card,
  dateText,
  dateTimeText,
  el,
  emptyState,
  errorState,
  loadingState,
  money,
  pill,
} from "./dom";
import type { StudioActions } from "./types";

function statGrid(totals: EarningsTotals): HTMLElement {
  const grid = el("div", "studio-stat-grid");
  const item = (label: string, value: string, note = "") => {
    const node = el("div", "studio-stat");
    node.append(el("span", "studio-stat-value", value), el("span", "studio-stat-label", label));
    if (note) node.append(el("span", "studio-note", note));
    return node;
  };
  grid.append(
    item("Paid copies", String(totals.sales_count), "Live sales only"),
    item("Gross sales", money(totals.gross_pence)),
    item("Processing fees", money(totals.processing_pence), "Card and Stripe fees"),
    item("Refunds", money(totals.refunds_pence)),
    item("Net distributable", money(totals.net_pence), "After processing fees and refunds"),
    item("Your 50% share", money(totals.author_share_pence), "Stored when each sale is recorded"),
    item("Lumcroft share", money(totals.platform_share_pence)),
    item("Paid out", money(totals.paid_pence)),
    item("Pending", money(totals.pending_pence), "Your share not yet paid out"),
  );
  return grid;
}

function bookRows(books: BookEarnings[]): HTMLElement {
  const list = el("div", "studio-book-list");
  for (const book of books) {
    const row = el("div", "studio-book-row is-static");
    const text = el("span", "studio-book-text");
    text.append(
      el("span", "studio-book-title", book.title || "(removed book)"),
      el(
        "span",
        "studio-book-meta",
        `${book.sales_count} paid · Gross ${money(book.gross_pence)} · Fees ${money(book.processing_pence)} · Refunds ${money(book.refunds_pence)} · Net ${money(book.net_pence)} · Your share ${money(book.author_share_pence)}`,
      ),
    );
    row.append(text, pill(money(book.author_share_pence), "is-good"));
    list.append(row);
  }
  return list;
}

function kindLabel(kind: string): string {
  switch (kind) {
    case "sale": return "Sale";
    case "refund": return "Refund";
    case "dispute_open": return "Dispute hold";
    case "dispute_close": return "Dispute closed";
    case "payout": return "Payout";
    default: return kind;
  }
}

function transactionRow(row: EarningsTransaction): HTMLElement {
  const node = el("div", "studio-book-row is-static");
  const text = el("span", "studio-book-text");
  const ref = row.provider_reference ? ` · Ref ${row.provider_reference}` : "";
  text.append(
    el("span", "studio-book-title", row.book_title || "(removed book)"),
    el(
      "span",
      "studio-book-meta",
      `${kindLabel(row.kind)} · ${dateTimeText(row.created_at)}${ref} · Net ${money(row.net_pence)} · Your share ${money(row.author_share_pence)}`,
    ),
  );
  const marks = el("span", "studio-book-marks");
  marks.append(pill(row.status, row.kind === "sale" ? "is-good" : row.kind === "payout" ? "is-quiet" : "is-wait"));
  if (row.simulated) marks.append(pill("Simulated — no real money", "is-wait"));
  node.append(text, marks);
  return node;
}

function statementRow(row: Statement): HTMLElement {
  const node = el("div", "studio-book-row is-static");
  const text = el("span", "studio-book-text");
  text.append(
    el("span", "studio-book-title", row.month),
    el(
      "span",
      "studio-book-meta",
      `${row.sales_count} paid · Gross ${money(row.gross_pence)} · Refunds ${money(row.refunds_pence)} · Net ${money(row.net_pence)} · Your share ${money(row.author_share_pence)} · Closed ${dateText(row.closed_at)}`,
    ),
  );
  const marks = el("span", "studio-book-marks");
  marks.append(pill(row.environment === "simulated" ? "Simulated — no real money" : "Live", row.environment === "simulated" ? "is-wait" : "is-good"));
  node.append(text, marks);
  return node;
}

function renderSim(host: HTMLElement, sim: SimSummary): void {
  const { wrap, body } = card(
    "Simulation — no real money",
    "Separate test money. Simulated sales, refunds and payouts are never counted in live earnings.",
  );
  wrap.classList.add("studio-sim");
  body.append(pill(sim.label, "is-wait"));
  const totals = sim.totals as EarningsTotals;
  body.append(statGrid(totals));
  if (!Array.isArray(sim.books) || sim.books.length === 0) {
    body.append(emptyState("No simulated sales yet", "Simulated sales appear here only when PAYMENTS_MODE=simulated."));
  } else {
    body.append(bookRows(sim.books));
  }
  host.append(wrap);
}

export function renderSales(actions: StudioActions): HTMLElement {
  const host = el("div", "studio-section");
  const intro = el("div", "studio-intro");
  const words = el("div");
  words.append(
    el("h2", "studio-heading", "Sales"),
    el(
      "p",
      "studio-lead",
      "Live sales from the ledger. Every sale stores its 50/50 split of net revenue after processing fees and refunds when it happens; refunds and disputes add reversing entries and never edit history. These numbers are private to you.",
    ),
  );
  intro.append(words);
  host.append(intro);
  const slot = el("div");
  host.append(slot);

  async function paint(): Promise<void> {
    slot.replaceChildren(loadingState("earnings"));
    let earnings: PublisherEarnings;
    let transactions: EarningsTransaction[];
    let statements: Statement[];
    let sim: SimSummary | null = null;
    try {
      const [nextEarnings, nextTransactions, nextStatements] = await Promise.all([
        getEarnings(),
        getEarningsTransactions(),
        getStatements(),
      ]);
      earnings = nextEarnings;
      transactions = nextTransactions.transactions;
      statements = nextStatements.statements;
      if (earnings.simulated_mode) {
        try {
          sim = await getSimSummary();
        } catch {
          sim = null;
        }
      }
    } catch (error) {
      slot.replaceChildren(
        errorState(error instanceof Error ? error.message : "Earnings could not be loaded. Try again.", () => {
          void paint();
        }),
      );
      return;
    }

    const nodes: HTMLElement[] = [];
    const live = card("Live earnings", "Real money only. Simulated rows never appear here.");
    live.body.append(statGrid(earnings.totals));
    const note = el("p", "studio-note", earnings.payout_note || "Real payouts wait for Stripe Connect approval and author KYC.");
    live.body.append(pill("Real payouts blocked: Stripe Connect and KYC", "is-wait"), note);
    if (earnings.books.length === 0) {
      live.body.append(emptyState("No paid sales yet", "When a reader buys one of your books, the sale, its fees and your 50% share appear here."));
    } else {
      const perBook = el("div");
      perBook.append(el("h3", "studio-card-title", "By book"), bookRows(earnings.books));
      live.body.append(perBook);
    }
    if (earnings.months.length > 0) {
      const months = el("div");
      months.append(el("h3", "studio-card-title", "Over time"));
      const list = el("div", "studio-book-list");
      for (const row of earnings.months) {
        const node = el("div", "studio-book-row is-static");
        const text = el("span", "studio-book-text");
        text.append(
          el("span", "studio-book-title", row.month),
          el(
            "span",
            "studio-book-meta",
            `${row.sales_count} paid · Gross ${money(row.gross_pence)} · Refunds ${money(row.refunds_pence)} · Net ${money(row.net_pence)} · Your share ${money(row.author_share_pence)} · Paid out ${money(row.paid_pence)}`,
          ),
        );
        node.append(text, pill(money(row.author_share_pence), "is-good"));
        list.append(node);
      }
      months.append(list);
      live.body.append(months);
    }
    nodes.push(live.wrap);

    const tx = card("Transactions", "Sales, refunds, dispute holds and payouts from the ledger. History is append only.");
    if (transactions.length === 0) {
      tx.body.append(emptyState("No transactions yet", "Ledger lines appear after your first paid sale."));
    } else {
      const list = el("div", "studio-book-list");
      for (const row of transactions) list.append(transactionRow(row));
      tx.body.append(list);
    }
    nodes.push(tx.wrap);

    const st = card("Statements", "Closed monthly statements are fixed snapshots of the ledger.");
    if (statements.length === 0) {
      st.body.append(emptyState("No statements yet", "A statement appears after an admin closes the month."));
    } else {
      const list = el("div", "studio-book-list");
      for (const row of statements) list.append(statementRow(row));
      st.body.append(list);
    }
    nodes.push(st.wrap);

    if (sim) renderSim(slot, sim);
    slot.replaceChildren(...nodes);
    void actions;
  }

  void paint();
  return host;
}
