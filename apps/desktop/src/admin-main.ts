// The developer admin panel at `/admin.html`.
//
// The page asks the Worker who is signed in. A signed out visitor and a normal
// account each get one plain "Not found" page and never see the panel. An
// admin gets the app shell and real numbers from Postgres,
// with a date range picker and a refresh that asks again.

import { currentLanguage } from "./i18n";
import { API_BASE, authMe } from "./account/browser";
import { adminBlockAccount, adminUnblockAccount } from "./account/api-keys";
import type { AdminApiAccount } from "./account/api-keys";
import { askText, toast } from "./controls";
import { initLanguage } from "./i18n";
import { icon, ICON_SIZE } from "./icons";
import type { IconName } from "./icons";
import { ADMIN_NAV_ITEM } from "./navigation";
import { createBellBadge, startUnreadWatch } from "./notification-bell";
import { revealPage } from "./page-ready";
import { applyTheme, storedTheme } from "./theme";

await initLanguage();
applyTheme(storedTheme());

const root = document.querySelector<HTMLElement>("#app");

type RangeKey = "7" | "30" | "90" | "all";

interface RangeChoice {
  key: RangeKey;
  label: string;
  days: number | null;
}

const RANGES: RangeChoice[] = [
  { key: "7", label: "7 days", days: 7 },
  { key: "30", label: "30 days", days: 30 },
  { key: "90", label: "90 days", days: 90 },
  { key: "all", label: "All time", days: null },
];

const TASK_LABELS: Record<string, string> = {
  summarise: "Summarise",
  explain: "Explain",
  translate: "Translate",
  find: "Find",
  recap: "Recap",
};

interface StatsRange {
  from: string | null;
  to: string | null;
  all_time: boolean;
}

interface SignupDay {
  date: string;
  count: number;
}

interface BookSource {
  source: string;
  label: string;
  count: number;
}

interface AiTask {
  task: string;
  calls: number;
  tokens: number;
}

interface StreakRow {
  user_id: string;
  email: string;
  days: number;
  last_day: string;
}

interface AdminStats {
  range: StatsRange;
  accounts: { total: number; signed_in: number };
  signups: { total: number; days: SignupDay[] };
  books: { total: number; added: number; store_added: number; sources: BookSource[] };
  ai: { calls: number; tokens: number; tasks: AiTask[] };
  reading: {
    minutes: number;
    minutes_per_day: number;
    average_minutes_per_active_reader: number;
    active_readers: number;
  };
  streaks: StreakRow[];
}

class LeaveError extends Error {}

class DeniedError extends Error {}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

let currentRange: RangeKey = "30";
let bodyHost: HTMLElement | null = null;
let refreshButton: HTMLButtonElement | null = null;
let loadTicket = 0;

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function rangeQuery(key: RangeKey): string {
  const choice = RANGES.find((item) => item.key === key) ?? RANGES[1]!;
  if (choice.days === null) {
    return "";
  }
  const now = new Date();
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const from = new Date(
    Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate() - (choice.days - 1)),
  );
  const params = new URLSearchParams();
  params.set("from", utcDay(from));
  params.set("to", utcDay(to));
  return `?${params.toString()}`;
}

async function fetchStats(key: RangeKey): Promise<AdminStats> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/v1/admin/stats${rangeQuery(key)}`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
  } catch {
    throw new Error("Lumcroft cannot be reached. Check your connection and try again.");
  }
  if (response.status === 401) {
    window.location.replace("/signin.html");
    throw new LeaveError();
  }
  if (response.status === 403 || response.status === 404) {
    throw new DeniedError();
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const sentence =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : "The admin numbers could not be loaded. Try again.";
    throw new Error(sentence);
  }
  return body as unknown as AdminStats;
}

interface AdminFunbaseComment {
  id: string;
  post_id: string;
  post_title: string;
  body: string;
  status: string;
  link_count: number;
  commenter_name: string;
  commenter_id: string;
  created_at: string;
}

interface AdminFunbaseReport {
  id: string;
  fanbase_slug: string;
  fanbase_name: string;
  reason: string;
  detail: string;
  status: string;
  resolution: string;
  created_at: string;
  comment: { id: string; body: string; status: string; user_id: string; commenter_name: string; post_title: string } | null;
}

interface AdminFunbaseLock {
  user_id: string;
  reason: string;
  created_at: string;
  email: string | null;
  name: string;
}

interface AdminFunbaseQueue {
  pending: AdminFunbaseComment[];
  reports: AdminFunbaseReport[];
  locked: AdminFunbaseLock[];
}

async function fetchFunbaseQueue(): Promise<AdminFunbaseQueue> {
  const empty: AdminFunbaseQueue = { pending: [], reports: [], locked: [] };
  try {
    const response = await fetch(`${API_BASE}/v1/funbase/queue`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return empty;
    const body = (await response.json().catch(() => null)) as { queue?: Partial<AdminFunbaseQueue> } | null;
    const queue = body?.queue ?? {};
    return {
      pending: Array.isArray(queue.pending) ? queue.pending : [],
      reports: Array.isArray(queue.reports) ? queue.reports : [],
      locked: Array.isArray(queue.locked) ? queue.locked : [],
    };
  } catch {
    return empty;
  }
}

async function funbasePost(path: string, payload: Record<string, unknown>): Promise<string | null> {
  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      credentials: "include",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    if (!response.ok) {
      return typeof body?.error === "string" && body.error.trim() ? body.error.trim() : "That action could not be saved.";
    }
    return null;
  } catch {
    return "Lumcroft cannot be reached. Check your connection and try again.";
  }
}

function funbaseCard(queue: AdminFunbaseQueue): HTMLElement {
  const note = "Fanbase comments reported by readers, comments waiting for review, and accounts with commenting locked.";
  const open = queue.reports.filter((report) => report.status === "open");
  if (open.length === 0 && queue.pending.length === 0 && queue.locked.length === 0) {
    return card("Fanbases", note, emptyNote(), true);
  }
  const list = el("div", "admin-api-list");
  const refresh = (): void => {
    void load();
  };
  const act = async (report: AdminFunbaseReport, action: string, title: string, confirm: string): Promise<void> => {
    const answer = await askText({
      title,
      text: `Report for ${report.reason} in ${report.fanbase_name}. Give the reason for the record.`,
      label: "Reason",
      value: action === "dismiss" ? "No action needed" : "",
      placeholder: "Why this action is taken",
      confirm,
    });
    if (answer === null) return;
    const failure = await funbasePost(`/v1/funbase/admin/reports/${encodeURIComponent(report.id)}/act`, {
      action,
      reason: answer.trim(),
    });
    if (failure) toast(failure, { tone: "danger" });
    else {
      toast(`Report handled: ${action}.`);
      refresh();
    }
  };
  for (const report of open) {
    const box = el("section", "admin-api-account");
    const top = el("header", "admin-api-account-head");
    const who = el("div", "admin-api-account-who");
    who.append(
      el("h3", "admin-api-account-name", `${report.fanbase_name} · ${report.reason}`),
      el("p", "admin-api-account-role", `/f/${report.fanbase_slug} · ${formatWhen(report.created_at)}`),
    );
    top.append(who);
    box.append(top);
    if (report.comment) {
      box.append(
        el("p", "admin-api-block-note", `${report.comment.commenter_name} on ${report.comment.post_title}: ${report.comment.body}`),
      );
    }
    if (report.detail) box.append(el("p", "admin-api-block-note", `Reporter note: ${report.detail}`));
    const actions = el("div", "admin-api-actions");
    const hide = el("button", "ctl-button", "Hide comment");
    hide.type = "button";
    hide.addEventListener("click", () => void act(report, "hide", "Hide fanbase comment", "Hide"));
    const restore = el("button", "ctl-button", "Restore comment");
    restore.type = "button";
    restore.addEventListener("click", () => void act(report, "restore", "Restore fanbase comment", "Restore"));
    const remove = el("button", "ctl-button", "Delete comment");
    remove.type = "button";
    remove.addEventListener("click", () => void act(report, "delete", "Delete fanbase comment", "Delete"));
    const dismiss = el("button", "ctl-button", "Dismiss report");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => void act(report, "dismiss", "Dismiss fanbase report", "Dismiss"));
    actions.append(hide, restore, remove, dismiss);
    if (report.comment?.user_id) {
      const banUser = report.comment.user_id;
      const ban = el("button", "ctl-button", "Ban account from commenting");
      ban.type = "button";
      ban.addEventListener("click", () => {
        void (async () => {
          const answer = await askText({
            title: "Ban account from commenting",
            text: "Commenting is locked on this account in every fanbase.",
            label: "Reason",
            value: "",
            placeholder: "Why commenting is locked",
            confirm: "Ban",
          });
          if (answer === null) return;
          const failure = await funbasePost("/v1/funbase/admin/lock", {
            user_id: banUser,
            locked: true,
            reason: answer.trim(),
          });
          if (failure) toast(failure, { tone: "danger" });
          else {
            toast("Commenting is locked on the account.");
            refresh();
          }
        })();
      });
      actions.append(ban);
    }
    box.append(actions);
    list.append(box);
  }
  for (const item of queue.pending) {
    const box = el("section", "admin-api-account");
    const top = el("header", "admin-api-account-head");
    const who = el("div", "admin-api-account-who");
    who.append(
      el("h3", "admin-api-account-name", `Waiting for review · ${item.post_title}`),
      el("p", "admin-api-account-role", `${item.commenter_name} · ${formatWhen(item.created_at)}`),
    );
    top.append(who);
    box.append(top, el("p", "admin-api-block-note", item.body));
    const actions = el("div", "admin-api-actions");
    const approve = el("button", "ctl-button", "Approve");
    approve.type = "button";
    approve.addEventListener("click", () => {
      void (async () => {
        const failure = await funbasePost(`/v1/funbase/comments/${encodeURIComponent(item.id)}/moderate`, {
          action: "approve",
          reason: "Approved by an admin",
        });
        if (failure) toast(failure, { tone: "danger" });
        else {
          toast("Comment approved.");
          refresh();
        }
      })();
    });
    const remove = el("button", "ctl-button", "Delete");
    remove.type = "button";
    remove.addEventListener("click", () => {
      void (async () => {
        const failure = await funbasePost(`/v1/funbase/comments/${encodeURIComponent(item.id)}/moderate`, {
          action: "delete",
          reason: "Deleted by an admin",
        });
        if (failure) toast(failure, { tone: "danger" });
        else {
          toast("Comment deleted.");
          refresh();
        }
      })();
    });
    actions.append(approve, remove);
    box.append(actions);
    list.append(box);
  }
  for (const account of queue.locked) {
    const box = el("section", "admin-api-account");
    const top = el("header", "admin-api-account-head");
    const who = el("div", "admin-api-account-who");
    who.append(
      el("h3", "admin-api-account-name", account.email || account.name || account.user_id),
      el("p", "admin-api-account-role", `Commenting locked · ${formatWhen(account.created_at)} · ${account.reason}`),
    );
    top.append(who);
    box.append(top);
    const actions = el("div", "admin-api-actions");
    const unlock = el("button", "ctl-button", "Unlock commenting");
    unlock.type = "button";
    unlock.addEventListener("click", () => {
      void (async () => {
        const failure = await funbasePost("/v1/funbase/admin/lock", { user_id: account.user_id, locked: false });
        if (failure) toast(failure, { tone: "danger" });
        else {
          toast("Commenting is unlocked on the account.");
          refresh();
        }
      })();
    });
    actions.append(unlock);
    box.append(actions);
    list.append(box);
  }
  return card("Fanbases", note, list, true);
}

async function fetchApiKeys(): Promise<AdminApiAccount[]> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/v1/admin/api-keys`, {
      credentials: "include",
      headers: { accept: "application/json" },
    });
  } catch {
    throw new Error("Lumcroft cannot be reached. Check your connection and try again.");
  }
  if (response.status === 401) {
    window.location.replace("/signin.html");
    throw new LeaveError();
  }
  if (response.status === 403 || response.status === 404) {
    throw new DeniedError();
  }
  const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok) {
    const sentence =
      typeof body?.error === "string" && body.error.trim()
        ? body.error.trim()
        : "The account API keys could not be loaded. Try again.";
    throw new Error(sentence);
  }
  return Array.isArray(body?.accounts) ? (body.accounts as AdminApiAccount[]) : [];
}

function formatWhen(value: string | null): string {
  if (!value) {
    return "Never";
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleString(currentLanguage(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function displayNotFound(): void {
  if (!root) {
    return;
  }
  document.title = "Page not found - Lumcroft";
  const main = el("main", "admin-denied");
  const box = el("div", "admin-denied-box");
  box.append(el("p", "admin-denied-mark", "404"), el("h1", "admin-denied-title", "Not found"));
  main.append(box);
  root.replaceChildren(main);
  revealPage();
}

function formatNumber(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  return value.toLocaleString("en-US");
}

function formatAmount(value: number): string {
  if (!Number.isFinite(value)) {
    return "0";
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function formatDay(day: string): string {
  if (!day) {
    return "";
  }
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return day;
  }
  return date.toLocaleDateString(currentLanguage(), { day: "numeric", month: "short", timeZone: "UTC" });
}

function rangeLabel(stats: AdminStats): string {
  if (stats.range.all_time) {
    return "All time";
  }
  const from = stats.range.from ? formatDay(stats.range.from) : "";
  const to = stats.range.to ? formatDay(stats.range.to) : "";
  return `${from} to ${to}`;
}

function emptyNote(): HTMLElement {
  return el("p", "admin-empty", "No data yet");
}

function metric(label: string, value: string, note: string): HTMLElement {
  const card = el("div", "admin-metric");
  card.append(
    el("p", "admin-metric-label", label),
    el("p", "admin-metric-value", value),
    el("p", "admin-metric-note", note),
  );
  return card;
}

function metricsGrid(items: HTMLElement[]): HTMLElement {
  const grid = el("div", "admin-metrics");
  grid.append(...items);
  return grid;
}

function card(
  title: string,
  note: string,
  content: HTMLElement | HTMLElement[],
  wide = false,
): HTMLElement {
  const section = el("article", `admin-card${wide ? " is-wide" : ""}`);
  const head = el("header", "admin-card-head");
  head.append(el("h2", "admin-card-title", title));
  if (note) {
    head.append(el("p", "admin-card-note", note));
  }
  section.append(head);
  if (Array.isArray(content)) {
    section.append(...content);
  } else {
    section.append(content);
  }
  return section;
}

function accountsCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.accounts.total === 0) {
    return card("Accounts", note, emptyNote());
  }
  return card(
    "Accounts",
    note,
    metricsGrid([
      metric("Total accounts", formatNumber(stats.accounts.total), "All time"),
      metric(
        "Signed in",
        formatNumber(stats.accounts.signed_in),
        `Accounts with a sign in during ${note.toLowerCase()}`,
      ),
    ]),
  );
}

function signupsCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.signups.total === 0) {
    return card("Sign-ups", note, emptyNote(), true);
  }
  const days = stats.signups.days;
  const summary = el(
    "p",
    "admin-inline-note",
    `${formatNumber(stats.signups.total)} new ${
      stats.signups.total === 1 ? "account" : "accounts"
    } in this range. Each bar is one day.`,
  );

  const chart = el("div", "admin-chart");
  if (days.length > 31) {
    chart.classList.add("is-dense");
  }
  chart.setAttribute("role", "img");
  chart.setAttribute(
    "aria-label",
    days
      .map((day) => `${formatDay(day.date)}: ${formatNumber(day.count)} new ${day.count === 1 ? "account" : "accounts"}`)
      .join(". "),
  );

  const bars = el("div", "admin-chart-bars");
  bars.style.gridTemplateColumns = `repeat(${Math.max(days.length, 1)}, minmax(0, 1fr))`;
  if (days.length > 60) {
    bars.style.minWidth = `${days.length * 4}px`;
  }
  const max = Math.max(...days.map((day) => day.count), 1);
  const today = utcDay(new Date());
  for (const day of days) {
    const slot = el("div", "admin-chart-day");
    slot.classList.toggle("is-empty", day.count <= 0);
    slot.classList.toggle("is-today", day.date === today);
    const bar = el("span", "admin-chart-bar");
    bar.style.height = `${day.count > 0 ? Math.max(6, (day.count / max) * 100) : 2}%`;
    bar.title = `${formatDay(day.date)}: ${formatNumber(day.count)} new ${
      day.count === 1 ? "account" : "accounts"
    }`;
    slot.append(bar);
    bars.append(slot);
  }
  chart.append(bars);

  const axis = el("div", "admin-chart-axis");
  axis.append(
    el("span", "", days[0] ? formatDay(days[0].date) : ""),
    el("span", "", days[days.length - 1] ? formatDay(days[days.length - 1]!.date) : ""),
  );
  const wrap = el("div", "admin-chart-wrap");
  wrap.append(chart, axis);
  return card("Sign-ups", note, [summary, wrap], true);
}

function sourcesList(stats: AdminStats): HTMLElement {
  const block = el("div", "admin-sources-block");
  block.append(el("p", "admin-subhead", "Top sources in range"));
  if (stats.books.added === 0) {
    block.append(emptyNote());
    return block;
  }
  const list = el("div", "admin-sources");
  const max = Math.max(...stats.books.sources.map((source) => source.count), 1);
  for (const source of stats.books.sources) {
    const row = el("div", "admin-source");
    const label = el("span", "admin-source-label", source.label);
    const track = el("span", "admin-source-track");
    const fill = el("span", "admin-source-fill");
    fill.style.width = `${source.count > 0 ? Math.max(4, (source.count / max) * 100) : 0}%`;
    track.append(fill);
    const count = el("span", "admin-source-count", formatNumber(source.count));
    row.append(label, track, count);
    list.append(row);
  }
  block.append(list);
  return block;
}

function booksCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.books.total === 0) {
    return card("Books added", note, emptyNote());
  }
  const metrics = metricsGrid([
    metric("Total books", formatNumber(stats.books.total), "All time"),
    metric("Added in range", formatNumber(stats.books.added), note),
  ]);
  return card("Books added", note, [metrics, sourcesList(stats)]);
}

function storeCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.books.total === 0) {
    return card("Store use", note, emptyNote());
  }
  return card(
    "Store use",
    note,
    metricsGrid([metric("Store books added", formatNumber(stats.books.store_added), note)]),
  );
}

function aiCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.ai.calls === 0) {
    return card("AI use", note, emptyNote());
  }
  const totals = metricsGrid([
    metric("Calls", formatNumber(stats.ai.calls), note),
    metric("Tokens", formatNumber(stats.ai.tokens), "Across all five tasks"),
  ]);
  const list = el("div", "admin-task-list");
  list.append(el("p", "admin-subhead", "By task"));
  for (const task of stats.ai.tasks) {
    const row = el("div", "admin-task-row");
    row.append(
      el("span", "admin-task-name", TASK_LABELS[task.task] ?? task.task),
      el("span", "admin-task-count", `${formatNumber(task.calls)} ${task.calls === 1 ? "call" : "calls"}`),
      el("span", "admin-task-tokens", `${formatNumber(task.tokens)} tokens`),
    );
    list.append(row);
  }
  return card("AI use", note, [totals, list]);
}

function readingCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.reading.active_readers === 0) {
    return card("Reading time", note, emptyNote());
  }
  return card(
    "Reading time",
    note,
    metricsGrid([
      metric("Total minutes", formatAmount(stats.reading.minutes), "From reading sessions"),
      metric("Minutes per day", formatAmount(stats.reading.minutes_per_day), "Across the range"),
      metric(
        "Average per active reader",
        formatAmount(stats.reading.average_minutes_per_active_reader),
        "Minutes per reader",
      ),
    ]),
  );
}

function readersCard(stats: AdminStats): HTMLElement {
  const note = rangeLabel(stats);
  if (stats.reading.active_readers === 0) {
    return card("Active readers", note, emptyNote(), true);
  }
  const top = metricsGrid([
    metric(
      "Active readers",
      formatNumber(stats.reading.active_readers),
      `With a reading session in ${note.toLowerCase()}`,
    ),
  ]);
  const block = el("div", "admin-streaks");
  block.append(el("p", "admin-subhead", "Current streak · top 10"));
  if (stats.streaks.length === 0) {
    block.append(emptyNote());
    return card("Active readers", note, [top, block], true);
  }
  const list = el("ol", "admin-leaderboard");
  stats.streaks.forEach((entry, index) => {
    const row = el("li", "admin-leader-row");
    row.append(
      el("span", "admin-leader-rank", String(index + 1)),
      el("span", "admin-leader-name", entry.email || entry.user_id),
      el(
        "span",
        "admin-leader-days",
        `${formatNumber(entry.days)} ${entry.days === 1 ? "day" : "days"}`,
      ),
    );
    list.append(row);
  });
  block.append(list);
  return card("Active readers", note, [top, block], true);
}

function apiKeysCard(accounts: AdminApiAccount[]): HTMLElement {
  const note = "Per account, with 30-day usage. Blocking stops every key and MCP at once.";
  if (accounts.length === 0) {
    return card("API keys", note, emptyNote(), true);
  }
  const list = el("div", "admin-api-list");
  for (const account of accounts) {
    const box = el("section", "admin-api-account");
    const top = el("header", "admin-api-account-head");
    const who = el("div", "admin-api-account-who");
    who.append(
      el("h3", "admin-api-account-name", account.email || account.id),
      el("p", "admin-api-account-role", `${account.role}${account.is_admin ? " · admin" : ""}`),
    );
    const blocked = account.api_blocked_at !== null && account.api_blocked_at !== undefined;
    const badge = el("span", `admin-api-badge${blocked ? " is-blocked" : ""}`, blocked ? "API blocked" : "API open");
    top.append(who, badge);
    box.append(top);
    if (blocked) {
      box.append(
        el(
          "p",
          "admin-api-block-note",
          `Blocked ${formatWhen(account.api_blocked_at)} by ${account.api_blocked_by ?? "an admin"}: ${account.api_blocked_reason ?? ""}`,
        ),
      );
    }

    const keys = Array.isArray(account.keys) ? account.keys : [];
    if (keys.length === 0) {
      box.append(el("p", "admin-api-empty", "No API keys."));
    } else {
      const keyList = el("div", "admin-api-keys");
      for (const key of keys) {
        const row = el("div", "admin-api-key-row");
        const head = el("div", "admin-api-key-head");
        const name = el("span", "admin-api-key-name", key.name || "Unnamed key");
        const status = el(
          "span",
          `admin-api-key-status is-${key.status}`,
          key.status === "revoked" && key.revoked_reason === "exposed" ? "revoked · exposed" : key.status,
        );
        head.append(name, status);
        const prefix = el("code", "admin-api-key-prefix", key.key_prefix);
        const meta = el("div", "admin-api-key-meta");
        meta.append(
          el("span", "", `Scopes: ${key.scopes.join(", ") || "none"}`),
          el("span", "", `Expires: ${formatWhen(key.expires_at)}`),
          el("span", "", `Last used: ${formatWhen(key.last_used_at)}`),
          el("span", "admin-api-key-usage", `${formatNumber(Number(key.usage_30d ?? 0))} requests in 30 days`),
        );
        if (key.revoked_at) {
          meta.append(
            el(
              "span",
              "",
              `Revoked: ${formatWhen(key.revoked_at)}${key.revoked_reason ? ` (${key.revoked_reason})` : ""}`,
            ),
          );
        }
        row.append(head, prefix, meta);
        keyList.append(row);
      }
      box.append(keyList);
    }

    if (!account.is_admin) {
      const actionRow = el("div", "admin-api-actions");
      const toggleButton = el("button", "ctl-button", blocked ? "Unblock API access" : "Block API access");
      toggleButton.type = "button";
      toggleButton.dataset.tone = blocked ? "quiet" : "danger";
      toggleButton.addEventListener("click", () => {
        void (async () => {
          const answer = await askText({
            title: blocked ? "Unblock API access" : "Block API access",
            text: blocked
              ? "The account can use its API keys and MCP again after this change. Give the reason for the record."
              : "Every API key and MCP request for this account stops at once. Give the reason for the record.",
            label: "Reason",
            value: account.api_blocked_reason ?? "",
            placeholder: "Why this change is made",
            confirm: blocked ? "Unblock" : "Block",
          });
          if (answer === null) {
            return;
          }
          const reason = answer.trim();
          if (!reason) {
            toast("Give a reason for this change.", { tone: "danger" });
            return;
          }
          toggleButton.disabled = true;
          try {
            if (blocked) {
              await adminUnblockAccount(account.id, reason);
              toast("API access unblocked.");
            } else {
              await adminBlockAccount(account.id, reason);
              toast("API access blocked.");
            }
            await load();
          } catch (error) {
            toggleButton.disabled = false;
            toast(error instanceof Error && error.message ? error.message : "The account could not be changed.", {
              tone: "danger",
            });
          }
        })();
      });
      actionRow.append(toggleButton);
      box.append(actionRow);
    }
    list.append(box);
  }
  return card("API keys", note, list, true);
}

function drawLoading(target: HTMLElement): void {
  target.setAttribute("aria-busy", "true");
  const loading = el("div", "admin-loading");
  loading.setAttribute("role", "status");
  loading.append(el("p", "admin-loading-line", "Reading the numbers from the database…"));
  const skeleton = el("div", "admin-skeleton");
  for (let index = 0; index < 3; index += 1) {
    const box = el("div", "admin-skeleton-card");
    box.append(el("span", "admin-skeleton-line is-short"), el("span", "admin-skeleton-line"));
    skeleton.append(box);
  }
  loading.append(skeleton);
  target.replaceChildren(loading);
}

function drawStats(
  target: HTMLElement,
  stats: AdminStats,
  accounts: AdminApiAccount[],
  funbase: AdminFunbaseQueue,
): void {
  target.removeAttribute("aria-busy");
  target.replaceChildren(
    accountsCard(stats),
    storeCard(stats),
    signupsCard(stats),
    booksCard(stats),
    aiCard(stats),
    readingCard(stats),
    readersCard(stats),
    apiKeysCard(accounts),
    funbaseCard(funbase),
  );
}

function drawFailed(target: HTMLElement, sentence: string, retry: () => void): void {
  target.removeAttribute("aria-busy");
  const box = el("section", "admin-failed");
  box.setAttribute("role", "alert");
  const again = el("button", "ctl-button", "Try again");
  again.type = "button";
  again.dataset.tone = "primary";
  again.addEventListener("click", retry);
  box.append(
    el("h2", "admin-failed-title", "The numbers could not be loaded"),
    el("p", "admin-failed-line", sentence),
    again,
  );
  target.replaceChildren(box);
}

async function load(): Promise<void> {
  const target = bodyHost;
  if (!target) {
    return;
  }
  loadTicket += 1;
  const ticket = loadTicket;
  if (refreshButton) {
    refreshButton.disabled = true;
  }
  drawLoading(target);
  try {
    const [stats, accounts, funbase] = await Promise.all([
      fetchStats(currentRange),
      fetchApiKeys(),
      fetchFunbaseQueue(),
    ]);
    if (ticket !== loadTicket) {
      return;
    }
    drawStats(target, stats, accounts, funbase);
  } catch (error) {
    if (ticket !== loadTicket) {
      return;
    }
    if (error instanceof LeaveError) {
      return;
    }
    if (error instanceof DeniedError) {
      displayNotFound();
      return;
    }
    drawFailed(
      target,
      error instanceof Error && error.message
        ? error.message
        : "The numbers could not be loaded. Try again.",
      () => {
        void load();
      },
    );
  } finally {
    if (refreshButton && ticket === loadTicket) {
      refreshButton.disabled = false;
    }
  }
}

function mountAdmin(): void {
  if (!root) {
    return;
  }
  document.title = "Admin - Lumcroft";

  const shell = el("div", "shell");
  const appTop = el("header", "app-top");
  const menuButton = el("button", "app-menu-button");
  menuButton.type = "button";
  menuButton.setAttribute("aria-label", "Open menu");
  menuButton.setAttribute("aria-controls", "app-sidebar");
  menuButton.setAttribute("aria-expanded", "false");
  menuButton.append(icon("menu", { size: ICON_SIZE.inline }));
  const topTitle = el("h1", "app-top-title", "Admin");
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
  const brand = el("p", "rail-brand", "Lumcroft");
  const closeButton = el("button", "rail-close");
  closeButton.type = "button";
  closeButton.setAttribute("aria-label", "Close menu");
  closeButton.append(icon("close", { size: ICON_SIZE.inline }));
  railHead.append(brand, closeButton);
  rail.append(railHead);

  const setNavOpen = (open: boolean) => {
    shell.classList.toggle("is-nav-open", open);
    menuButton.setAttribute("aria-expanded", String(open));
  };
  menuButton.addEventListener("click", () => {
    setNavOpen(!shell.classList.contains("is-nav-open"));
  });
  closeButton.addEventListener("click", () => setNavOpen(false));

  const addRail = (
    label: string,
    iconName: IconName,
    href: string,
    active = false,
  ): HTMLAnchorElement => {
    const link = el("a", "rail-item");
    link.href = href;
    if (active) {
      link.setAttribute("aria-current", "page");
    }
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
  addRail(ADMIN_NAV_ITEM.label, ADMIN_NAV_ITEM.icon, ADMIN_NAV_ITEM.href, true);
  addRail("Publisher", "store", "/publisher.html");
  rail.append(el("div", "rail-divider rail-group-divider"));
  addRail("Settings", "settings", "/?page=settings");
  addRail("Themes", "themes", "/?page=themes");
  addRail("Account", "person", "/shelf.html");
  rail.append(el("div", "rail-spacer"));
  rail.append(el("div", "rail-divider rail-end-divider"));
  startUnreadWatch([
    { bell: topBell, badge: topBellBadge },
    { bell: notificationsLink, badge: notificationsBadge },
  ]);

  const scrim = el("div", "rail-scrim");
  scrim.addEventListener("click", () => setNavOpen(false));

  const main = el("main");
  main.id = "main";
  main.tabIndex = -1;
  const page = el("div", "page admin-page");

  const head = el("header", "page-head");
  const words = el("div", "page-title");
  const titleRow = el("div", "title-row");
  titleRow.append(
    icon("ai", { size: ICON_SIZE.header, className: "page-icon" }),
    el("h1", "greeting", "Admin"),
  );
  words.append(
    titleRow,
    el("p", "subtle", "Accounts, books, AI use and reading time, straight from the database."),
  );

  const controls = el("div", "pill-row admin-controls");
  const range = el("div", "segmented admin-range");
  range.setAttribute("role", "group");
  range.setAttribute("aria-label", "Date range");
  const rangeButtons: HTMLButtonElement[] = [];
  for (const choice of RANGES) {
    const button = el("button", "", choice.label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(choice.key === currentRange));
    button.addEventListener("click", () => {
      if (currentRange === choice.key) {
        return;
      }
      currentRange = choice.key;
      for (const other of rangeButtons) {
        other.setAttribute(
          "aria-pressed",
          String(other.dataset.range === choice.key),
        );
      }
      void load();
    });
    button.dataset.range = choice.key;
    rangeButtons.push(button);
    range.append(button);
  }
  const refresh = el("button", "ctl-button admin-refresh");
  refresh.type = "button";
  refresh.title = "Refresh the numbers";
  refresh.append(icon("refresh", { size: ICON_SIZE.inline }), document.createTextNode("Refresh"));
  refresh.addEventListener("click", () => {
    void load();
  });
  refreshButton = refresh;
  controls.append(range, refresh);
  head.append(words, controls);

  bodyHost = el("div", "admin-body");
  page.append(head, bodyHost);
  main.append(page);
  shell.append(appTop, rail, scrim, main);
  root.replaceChildren(shell);
  revealPage();
}

async function start(): Promise<void> {
  if (!root) {
    return;
  }
  const me = await authMe().catch(() => null);
  if (!me || !me.signed_in || !me.is_admin) {
    displayNotFound();
    return;
  }
  mountAdmin();
  await load();
}

void start();
