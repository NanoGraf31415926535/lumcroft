// The desktop entry: the shared boot, with the Tauri window around it.

import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { bootApp } from "./boot";
import { applyTheme, storedTheme } from "./theme";

// The last theme paints at once, so a dark theme never opens on white paper.
applyTheme(storedTheme());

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
