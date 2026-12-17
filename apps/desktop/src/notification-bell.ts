// The bell, its unread badge, and the small polling loop behind them.
//
// The bell asks the signed in account's notifications for the unread count,
// every 30 seconds and when the window comes back into view. A page that marks
// a notification read sends `pagefold:notifications-changed` with the new
// count, so every bell in the app updates at once.

import { api } from "./api";

export const NOTIFICATIONS_CHANGED = "pagefold:notifications-changed";

export interface BellBinding {
  /// The bell control itself. Its aria-label carries the unread count.
  bell: HTMLElement;
  /// The badge inside the bell, or beside the rail label.
  badge: HTMLElement;
  /// A second place for the same count, such as a folded group header. It
  /// paints the badge only and leaves the host's own label alone.
  decorative?: boolean;
}

/// Make the badge element of one bell. It stays hidden until there is unread
/// mail to count.
export function createBellBadge(className: string): HTMLElement {
  const badge = document.createElement("span");
  badge.className = className;
  badge.hidden = true;
  return badge;
}

/// Write one unread count on a badge and on the aria-label of its bell.
export function paintBell(binding: BellBinding, unread: number): void {
  const count = Math.max(0, Math.trunc(unread));
  binding.badge.hidden = count <= 0;
  binding.badge.textContent = count > 99 ? "99+" : String(count);
  if (binding.decorative === true) {
    return;
  }
  binding.bell.setAttribute(
    "aria-label",
    count > 0 ? `Notifications (${count} unread)` : "Notifications",
  );
  binding.bell.dataset.unread = String(count);
}

/// Tell every bell on the page that the unread count changed.
export function announceUnread(unread: number): void {
  window.dispatchEvent(new CustomEvent(NOTIFICATIONS_CHANGED, { detail: { unread } }));
}

/// Start watching the unread count for one or more bells. Returns a stop
/// function, called when the shell that owns the bells goes away.
export function startUnreadWatch(
  bindings: BellBinding[],
  intervalMs = 30_000,
): () => void {
  let stopped = false;
  let busy = false;
  let timer = 0;

  const paintAll = (unread: number) => {
    for (const binding of bindings) {
      paintBell(binding, unread);
    }
  };

  const refresh = async () => {
    if (stopped || busy) {
      return;
    }
    busy = true;
    try {
      const list = await api.notificationsList();
      if (!stopped) {
        paintAll(list.unread);
      }
    } catch {
      // A missed poll leaves the last real count in place.
    } finally {
      busy = false;
    }
  };

  const onChanged = (event: Event) => {
    if (stopped) {
      return;
    }
    const detail = (event as CustomEvent<{ unread?: unknown }>).detail;
    if (detail && typeof detail.unread === "number" && Number.isFinite(detail.unread)) {
      paintAll(detail.unread);
      return;
    }
    void refresh();
  };

  const onFocus = () => void refresh();

  const onVisible = () => {
    if (document.visibilityState === "visible") {
      void refresh();
    }
  };

  window.addEventListener(NOTIFICATIONS_CHANGED, onChanged);
  window.addEventListener("focus", onFocus);
  document.addEventListener("visibilitychange", onVisible);
  timer = window.setInterval(() => void refresh(), intervalMs);
  void refresh();

  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener(NOTIFICATIONS_CHANGED, onChanged);
    window.removeEventListener("focus", onFocus);
    document.removeEventListener("visibilitychange", onVisible);
  };
}
