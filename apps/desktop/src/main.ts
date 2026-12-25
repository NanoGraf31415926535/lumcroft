// The desktop entry: the shared boot, with the Tauri window around it.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { bootApp } from "./boot";
import { initLanguage } from "./i18n";
import { applyTheme, storedTheme } from "./theme";
import { startUpdater } from "./updater";
import { isWebviewLost, showWebviewLost } from "./webview-lost";

await initLanguage();

// The last theme paints at once, so a dark theme never opens on white paper.
applyTheme(storedTheme());

const app = document.querySelector<HTMLElement>("#app");

// The Rust side opens this address when macOS ends the web process. Show the
// failed state and wait for Try again; never run the shelf boot in that case.
if (app && isWebviewLost(window.location.search)) {
  showWebviewLost(app);
} else {
  void startUpdater();
  void bootApp({
    onDrop: async (open) => {
      await getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type === "drop" && event.payload.paths.length > 0) {
          const first = event.payload.paths[0];
          if (first) {
            open(first);
          }
        }
      });
    },
    toggleFullscreen: () => {
      void getCurrentWindow()
        .isFullscreen()
        .then((full) => getCurrentWindow().setFullscreen(!full))
        .catch(() => undefined);
    },
  });
}
