import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

// Language files live at the repo root in `locales/`. The dev server serves
// them at `/locales/`, and every build copies them beside the pages.
function localesPlugin() {
  const source = fileURLToPath(new URL("../../locales/", import.meta.url));
  let outDir = "";
  const serve = (req, res, next) => {
    const path = (req.url ?? "").split("?")[0] ?? "";
    const match = /^\/locales\/([A-Za-z-]+)\.json$/.exec(path);
    if (!match) return next();
    const file = resolve(source, `${match[1]}.json`);
    if (!existsSync(file)) return next();
    res.statusCode = 200;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("cache-control", "no-cache");
    res.end(readFileSync(file));
  };
  return {
    name: "pagefold-locales",
    configResolved(config) { outDir = config.build.outDir; },
    configureServer(server) { server.middlewares.use(serve); },
    configurePreviewServer(server) { server.middlewares.use(serve); },
    closeBundle() {
      if (!outDir) return;
      const target = resolve(root, outDir, "locales");
      mkdirSync(target, { recursive: true });
      for (const name of readdirSync(source)) {
        if (name.endsWith(".json") && name !== "overrides.json") copyFileSync(resolve(source, name), resolve(target, name));
      }
    },
  };
}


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
  plugins: [localesPlugin()],
});
