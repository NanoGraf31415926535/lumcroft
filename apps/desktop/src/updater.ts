// The in-app updater notice.
//
// It uses the app's own dialog and controls, never a native alert. A check on
// launch is quiet: when the app is offline or the update server cannot be
// reached, nothing is shown and the next check tries again. A manual check from
// the menu shows the same calm notice.

import { listen } from "@tauri-apps/api/event";
import { relaunch } from "@tauri-apps/plugin-process";
import { check } from "@tauri-apps/plugin-updater";
import type { DownloadEvent, Update } from "@tauri-apps/plugin-updater";
import { button } from "./controls";
import { live } from "./platform";

let started = false;
let checking: Promise<void> | null = null;
let closeNotice: (() => void) | null = null;
let nextTitle = 0;

/// The short list of changes shown in the notice.
export function updateNotes(body: string | undefined): string[] {
  const lines = (body ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter(Boolean);
  return lines.length > 0 ? lines : ["Bug fixes and improvements."];
}

/// Percent downloaded when the total size is known.
export function downloadPercent(downloaded: number, total: number | null): number | null {
  if (!total || total <= 0) {
    return null;
  }
  return Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
}

/// A small size line while the total size is unknown, for example "12.4 MB".
export function formatMegabytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return "0 MB";
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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

function noticeScrim(): HTMLElement | null {
  return document.querySelector<HTMLElement>(".updater-scrim");
}

function dismiss(): void {
  const close = closeNotice;
  closeNotice = null;
  close?.();
}

/// Show the calm notice for one available update.
function showUpdateNotice(update: Update): void {
  // A menu click can arrive while a notice is already open. Keep one notice.
  dismiss();
  noticeScrim()?.remove();

  const previous = document.activeElement as HTMLElement | null;
  const scrim = el("div", "ctl-scrim updater-scrim");
  const dialog = el("div", "ctl-dialog updater-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  nextTitle += 1;
  const titleId = `updater-title-${nextTitle}`;
  dialog.setAttribute("aria-labelledby", titleId);

  const title = el("h2", "ctl-dialog-title updater-title", `Lumcroft ${update.version} is ready`);
  title.id = titleId;
  const lead = el(
    "p",
    "ctl-dialog-text updater-lead",
    `You are using ${update.currentVersion}. The update installs in the app and keeps your shelf, settings and reading place.`,
  );

  const what = el("div", "updater-notes");
  what.append(el("p", "updater-kicker", "What changed"));
  const list = el("ul", "updater-list");
  for (const line of updateNotes(update.body)) {
    list.append(el("li", undefined, line));
  }
  what.append(list);

  const progress = el("div", "updater-progress");
  progress.hidden = true;
  progress.setAttribute("role", "progressbar");
  progress.setAttribute("aria-valuemin", "0");
  progress.setAttribute("aria-valuemax", "100");
  progress.setAttribute("aria-valuenow", "0");
  progress.setAttribute("aria-label", "Update download progress");
  const track = el("div", "updater-track");
  const bar = el("span", "updater-bar");
  bar.style.width = "0%";
  track.append(bar);
  const progressText = el("p", "updater-status", "Preparing the download…");
  progress.append(track, progressText);

  const status = el("p", "updater-status updater-result");
  status.setAttribute("role", "status");
  status.hidden = true;

  const actions = el("div", "ctl-dialog-actions updater-actions");
  dialog.append(title, lead, what, progress, status, actions);
  scrim.append(dialog);
  document.body.append(scrim);

  let downloading = false;
  let installed = false;
  let closed = false;

  const later = button("Not now", { tone: "quiet", onClick: () => close() });
  const primary = button("Update", { tone: "primary" });
  actions.append(later, primary);

  const close = () => {
    if (closed || downloading) {
      return;
    }
    closed = true;
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    if (!installed) {
      void update.close().catch(() => undefined);
    }
    if (previous?.isConnected) {
      previous.focus();
    }
    if (closeNotice === close) {
      closeNotice = null;
    }
  };
  closeNotice = close;

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  scrim.addEventListener("pointerdown", (event) => {
    if (event.target === scrim) {
      close();
    }
  });

  const showResult = (text: string, tone?: "danger") => {
    status.textContent = text;
    status.hidden = false;
    if (tone) {
      status.dataset.tone = tone;
    } else {
      delete status.dataset.tone;
    }
  };

  const paintProgress = (downloaded: number, total: number | null) => {
    const percent = downloadPercent(downloaded, total);
    if (percent !== null) {
      progress.setAttribute("aria-valuenow", String(percent));
      bar.style.width = `${percent}%`;
      progressText.textContent = `Downloading… ${percent}%`;
    } else {
      progressText.textContent = `Downloading… ${formatMegabytes(downloaded)}`;
    }
  };

  const offerRestart = () => {
    installed = true;
    downloading = false;
    progress.hidden = true;
    status.hidden = true;
    dialog.classList.add("is-installed");
    title.textContent = "Lumcroft is ready to restart";
    lead.textContent = `Lumcroft ${update.version} is installed. Restart now to use it, or keep reading and it will open next time.`;
    actions.replaceChildren();
    const restart = button("Restart now", {
      tone: "primary",
      onClick: () => {
        void relaunch().catch(() => {
          showResult("Lumcroft could not restart. Close and open it to use the update.", "danger");
        });
      },
    });
    const laterButton = button("Later", { tone: "quiet", onClick: () => close() });
    actions.append(laterButton, restart);
    restart.focus();
  };

  const startDownload = () => {
    if (downloading || installed) {
      return;
    }
    downloading = true;
    status.hidden = true;
    progress.hidden = false;
    progress.setAttribute("aria-valuenow", "0");
    bar.style.width = "0%";
    progressText.textContent = "Preparing the download…";
    later.disabled = true;
    primary.disabled = true;
    primary.textContent = "Downloading…";
    let downloaded = 0;
    let total: number | null = null;

    void update
      .downloadAndInstall(
        (event: DownloadEvent) => {
          if (event.event === "Started") {
            total = event.data.contentLength && event.data.contentLength > 0 ? event.data.contentLength : null;
            paintProgress(downloaded, total);
          } else if (event.event === "Progress") {
            downloaded += event.data.chunkLength;
            paintProgress(downloaded, total);
          } else if (event.event === "Finished") {
            bar.style.width = "100%";
            progress.setAttribute("aria-valuenow", "100");
            progressText.textContent = "Finishing the installation…";
          }
        },
        // Never restart on its own while the person is reading. After install
        // the notice offers a restart button.
        { restartAfterInstall: false },
      )
      .then(() => {
        if (closed) {
          return;
        }
        offerRestart();
      })
      .catch(() => {
        if (closed) {
          return;
        }
        downloading = false;
        progress.hidden = true;
        later.disabled = false;
        primary.disabled = false;
        primary.textContent = "Try again";
        showResult(
          "The update could not be installed. Check your connection and try again.",
          "danger",
        );
      });
  };
  primary.addEventListener("click", startDownload);

  window.setTimeout(() => primary.focus(), 0);
}

/// A calm notice when a manual check finds no newer version.
function showUpToDateNotice(): void {
  dismiss();
  noticeScrim()?.remove();
  const previous = document.activeElement as HTMLElement | null;
  const scrim = el("div", "ctl-scrim updater-scrim");
  const dialog = el("div", "ctl-dialog updater-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  nextTitle += 1;
  const titleId = `updater-title-${nextTitle}`;
  dialog.setAttribute("aria-labelledby", titleId);
  const title = el("h2", "ctl-dialog-title updater-title", "Lumcroft is up to date");
  title.id = titleId;
  const lead = el(
    "p",
    "ctl-dialog-text updater-lead",
    "You are using the newest version of Lumcroft. When a newer version is ready, a notice like this one will show it here.",
  );
  const actions = el("div", "ctl-dialog-actions updater-actions");
  const closeButton = button("Close", { tone: "primary" });
  actions.append(closeButton);
  dialog.append(title, lead, actions);
  scrim.append(dialog);
  document.body.append(scrim);

  const close = () => {
    scrim.remove();
    document.removeEventListener("keydown", onKey, true);
    if (previous?.isConnected) {
      previous.focus();
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };
  closeButton.addEventListener("click", close);
  scrim.addEventListener("pointerdown", (event) => {
    if (event.target === scrim) {
      close();
    }
  });
  document.addEventListener("keydown", onKey, true);
  window.setTimeout(() => closeButton.focus(), 0);
}

/// Check for an update. Errors, including being offline, stay quiet.
export function checkForUpdates(options: { interactive?: boolean } = {}): Promise<void> {
  if (!live) {
    return Promise.resolve();
  }
  if (checking) {
    return checking;
  }
  const interactive = options.interactive === true;
  checking = (async () => {
    try {
      const update = await check({ timeout: 15000 });
      if (update) {
        showUpdateNotice(update);
      } else if (interactive) {
        showUpToDateNotice();
      }
    } catch {
      // Offline or the update server is unavailable. Do not show an error:
      // the next launch or menu check tries again.
    } finally {
      checking = null;
    }
  })();
  return checking;
}

/// Start the launch check and listen for the app menu item.
export async function startUpdater(): Promise<void> {
  if (!live || started) {
    return;
  }
  started = true;
  try {
    await listen("lumcroft:check-updates", () => {
      void checkForUpdates({ interactive: true });
    });
  } catch {
    // Without the menu event the launch check and Library menu still work.
  }
  window.setTimeout(() => {
    void checkForUpdates();
  }, 1200);
}
