import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

// Tauri expects a fixed port and keeps the terminal output.
export default defineConfig({
  clearScreen: false,
  resolve: {
    alias: {
      "@desktop-api": `${root}src/desktop-api.ts`,
    },
  },
  // The Tauri window loads the desktop file on its first call. Listing its
  // packages here keeps Vite from finding them later and reloading the page
  // while the window is in use.
  optimizeDeps: {
    include: [
      "@tauri-apps/api/core",
      "@tauri-apps/api/event",
      "@tauri-apps/api/webview",
      "@tauri-apps/api/window",
      "@tauri-apps/plugin-dialog",
    ],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: "0.0.0.0",
    watch: {
      // Only frontend source takes part in hot reload. The Rust window, its
      // build output and any runtime data (shelf, settings, covers, store
      // cache, logs) never reload the page.
      ignored: [
        "**/src-tauri/**",
        "**/dist/**",
        "**/dist-web/**",
        "**/shelf.json",
        "**/settings.json",
        "**/store-cache.json",
        "**/account.json",
        "**/covers/**",
        "**/store/**",
        "**/logs/**",
        "**/web-cache/**",
      ],
    },
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
});
