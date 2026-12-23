// The Notifications screen: the private updates of the signed in account.
//
// A positive item and a negative item look different at a glance. An item is
// marked read when it is opened, Mark all as read clears the rest, and the
// list asks for new rows every 20 seconds so a new event appears without a
// full reload. The bell in the header follows the same unread count.

import { api, errorMessage } from "../api";
import { currentLanguage } from "../i18n";
import { icon, ICON_SIZE } from "../icons";
import { announceUnread } from "../notification-bell";
import { NOTIFICATIONS_CHANGED } from "../notification-bell";
import type { AppNotification } from "../types";
import { element } from "./mod";
import { wireSwipe } from "../transitions";
import type { PageHandlers, PageState } from "./mod";
import "../notifications.css";

const POLL_MS = 20_000;

function safeLink(link: string | null): string | null {
  if (typeof link !== "string") {
    return null;
  }
  const trimmed = link.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) {
    return null;
  }
  return trimmed;
}

function timeText(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toLocaleString(currentLanguage(), {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function toneText(tone: AppNotification["tone"]): string {
  return tone === "negative" ? "Negative" : "Positive";
}

function skeleton(): HTMLElement {
  const loading = element("div", "notifications-loading notifications-skeleton");
  loading.setAttribute("role", "status");
  loading.setAttribute("aria-label", "Opening your notifications.");
  for (let line = 0; line < 4; line += 1) {
    const row = element("div", "notifications-skeleton-row");
    row.append(
      element("span", "skeleton-line notifications-skel-mark"),
      element("span", "skeleton-line notifications-skel-line"),
    );
    loading.append(row);
  }
  return loading;
}

export function notificationsPage(state: PageState, handlers: PageHandlers): HTMLElement {
  void state;
  void handlers;
  const page = element("div", "page notifications-page");

  const head = element("header", "page-head");
  const words = element("div", "page-title");
  const title = element("div", "title-row");
  title.append(
    icon("bell", { size: ICON_SIZE.header, className: "page-icon" }),
    element("h1", "greeting", "Notifications"),
  );
  words.append(
    title,
    element("p", "subtle", "Updates about your books, sales and account."),
  );
  const controls = element("div", "pill-row notifications-controls");
  const markAll = element("button", "ctl-button", "Mark all as read");
  markAll.type = "button";
  markAll.dataset.tone = "quiet";
  markAll.disabled = true;
  controls.append(markAll);
  head.append(words, controls);
  page.append(head);

  const body = element("div", "notifications-body");
  const notice = element("p", "page-notice notifications-notice");
  notice.setAttribute("role", "alert");
  notice.hidden = true;
  const summary = element("p", "notifications-summary");
  summary.setAttribute("aria-live", "polite");
  const list = element("div", "notifications-list");
  body.append(notice, summary, list);
  page.append(body);

  let items: AppNotification[] = [];
  let unread = 0;
  let busy = false;
  let loading = true;
  let loadedOnce = false;
  let view: "list" | "empty" | "failed" | "loading" = "loading";
  let failedMessage = "";

  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = !text;
  };

  const signature = () =>
    `${String(unread)}|${items.map((item) => `${item.id}:${item.read ? "1" : "0"}`).join(",")}`;

  const paintControls = () => {
    markAll.disabled = busy || loading || !loadedOnce || unread <= 0;
  };

  const markOne = async (item: AppNotification): Promise<boolean> => {
    if (busy) {
      return false;
    }
    busy = true;
    paintControls();
    try {
      const result = await api.notificationRead(item.id);
      for (const row of items) {
        if (row.id === item.id) {
          row.read = true;
          row.read_at = new Date().toISOString();
        }
      }
      unread =
        typeof result.unread === "number"
          ? result.unread
          : items.filter((row) => !row.read).length;
      announceUnread(unread);
      say("");
      paint();
      return true;
    } catch (error) {
      say(errorMessage(error));
      return false;
    } finally {
      busy = false;
      paintControls();
    }
  };

  markAll.addEventListener("click", () => {
    if (busy || unread <= 0) {
      return;
    }
    busy = true;
    paintControls();
    void api
      .notificationsReadAll()
      .then(() => {
        const now = new Date().toISOString();
        items = items.map((item) => (item.read ? item : { ...item, read: true, read_at: now }));
        unread = 0;
        announceUnread(0);
        say("");
        paint();
      })
      .catch((error: unknown) => {
        say(errorMessage(error));
      })
      .finally(() => {
        busy = false;
        paintControls();
      });
  });

  const painted = (): void => {
    paintControls();
    if (view === "loading") {
      list.replaceChildren(skeleton());
      summary.textContent = "";
      summary.hidden = true;
      return;
    }
    if (view === "failed") {
      const failed = element("div", "empty-state is-inline notifications-failed");
      const drawing = element("div", "empty-drawing");
      drawing.setAttribute("aria-hidden", "true");
      drawing.append(icon("bell", { size: ICON_SIZE.feature, className: "empty-drawing-icon" }));
      const retry = element("button", "ctl-button", "Try again");
      retry.type = "button";
      retry.dataset.tone = "primary";
      retry.addEventListener("click", () => void load(false));
      failed.append(
        drawing,
        element("h2", undefined, "Your notifications could not be loaded"),
        element("p", undefined, failedMessage),
        retry,
      );
      list.replaceChildren(failed);
      summary.textContent = "";
      summary.hidden = true;
      return;
    }
    if (view === "empty" || items.length === 0) {
      const empty = element("div", "empty-state is-inline notifications-empty");
      const drawing = element("div", "empty-drawing");
      drawing.setAttribute("aria-hidden", "true");
      drawing.append(icon("bell", { size: ICON_SIZE.feature, className: "empty-drawing-icon" }));
      empty.append(
        drawing,
        element("h2", undefined, "No notifications yet"),
        element(
          "p",
          undefined,
          "When something happens with your books, sales or account, it will appear here.",
        ),
      );
      list.replaceChildren(empty);
      summary.textContent = "";
      summary.hidden = true;
      return;
    }

    summary.hidden = false;
    summary.textContent =
      unread > 0 ? `${String(unread)} unread` : "You are all caught up.";

    const rows: HTMLElement[] = [];
    for (const item of items) {
      const link = safeLink(item.link);
      const row: HTMLElement = link ? element("a", "notif-item") : element("button", "notif-item");
      if (link) {
        (row as HTMLAnchorElement).href = link;
      } else {
        (row as HTMLButtonElement).type = "button";
      }
      row.dataset.tone = item.tone === "negative" ? "negative" : "positive";
      row.classList.add(item.read ? "is-read" : "is-unread");

      const mark = element("span", "notif-mark");
      mark.setAttribute("aria-hidden", "true");
      const content = element("span", "notif-content");
      const top = element("span", "notif-top");
      const tone = element("span", "notif-tone", toneText(item.tone));
      top.append(tone);
      if (!item.read) {
        top.append(element("span", "notif-unread", "Unread"));
      }
      const time = timeText(item.created_at);
      if (time) {
        const stamp = element("time", "notif-time", time);
        stamp.dateTime = item.created_at;
        top.append(stamp);
      }
      content.append(top, element("span", "notif-title", item.title));
      if (item.body) {
        content.append(element("span", "notif-body", item.body));
      }
      if (link) {
        content.append(element("span", "notif-open", "Open"));
      }
      row.append(mark, content);

      if (link) {
        row.addEventListener("click", (event) => {
          if (item.read) {
            return;
          }
          event.preventDefault();
          void markOne(item).then((done) => {
            if (done) {
              window.location.assign(link);
            }
          });
        });
      } else {
        row.addEventListener("click", () => {
          if (!item.read) {
            void markOne(item);
          }
        });
      }
      const host = element("div", "swipe-host");
      host.append(row);
      if (!item.read) {
        wireSwipe(host, row, [{ label: "Mark read", run: () => { void markOne(item); } }]);
      }
      rows.push(host);
    }
    list.replaceChildren(...rows);
  };

  const paint = () => {
    painted();
  };

  const load = async (quiet: boolean): Promise<void> => {
    if (!quiet) {
      loading = true;
      view = "loading";
      paint();
    }
    try {
      const data = await api.notificationsList();
      if (!page.isConnected) {
        return;
      }
      const before = signature();
      const nextUnread = typeof data.unread === "number" ? data.unread : 0;
      const changed =
        before !==
        `${String(nextUnread)}|${data.notifications
          .map((item) => `${item.id}:${item.read ? "1" : "0"}`)
          .join(",")}`;
      items = data.notifications;
      unread = nextUnread;
      loadedOnce = true;
      loading = false;
      view = items.length === 0 ? "empty" : "list";
      if (!quiet || changed) {
        // Only announce a real change. The page also listens for that event,
        // so announcing every quiet poll would start another poll at once.
        announceUnread(unread);
        paint();
      }
    } catch (error) {
      if (!page.isConnected) {
        return;
      }
      if (!quiet) {
        loading = false;
        view = "failed";
        failedMessage = errorMessage(error);
        paint();
      }
    }
  };

  const timer = window.setInterval(() => {
    if (!page.isConnected) {
      window.clearInterval(timer);
      return;
    }
    void load(true);
  }, POLL_MS);

  const onChanged = () => {
    if (!page.isConnected) {
      window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
      return;
    }
    void load(true);
  };
  window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);

  // First paint shows the skeleton; the list follows as soon as the answer is in.
  view = "loading";
  paint();
  void load(false);

  return page;
}
