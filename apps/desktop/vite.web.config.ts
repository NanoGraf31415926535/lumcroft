import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync } from "node:fs";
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


/// Vite names the page after its file. A site needs `index.html`, so the one
/// web page is renamed after the build.
function indexHtml() {
  return {
    name: "lumcroft-web-index",
    closeBundle() {
      const output = resolve(root, "dist-web");
      if (existsSync(resolve(output, "web.html"))) {
        renameSync(resolve(output, "web.html"), resolve(output, "index.html"));
      }
    },
  };
}

// The web build: one static folder, no Tauri window. Every page has its own
// file, so every page has a real address and the Cloudflare Pages project can
// serve a 404 page of its own.
export default defineConfig({
  clearScreen: false,
  resolve: {
    alias: {
      "@desktop-api": resolve(root, "src/platform/desktop-api.stub.ts"),
    },
  },
  server: {
    port: 1421,
    strictPort: true,
    host: "0.0.0.0",
  },
  preview: {
    port: 4173,
    strictPort: true,
    host: "0.0.0.0",
  },
  build: {
    target: "es2022",
    outDir: "dist-web",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        main: resolve(root, "web.html"),
        signin: resolve(root, "signin.html"),
        device: resolve(root, "device.html"),
        shelf: resolve(root, "shelf.html"),
        telegram: resolve(root, "telegram.html"),
        admin: resolve(root, "admin.html"),
        publisher: resolve(root, "publisher.html"),
        studio: resolve(root, "studio.html"),
        author: resolve(root, "author.html"),
        funbase: resolve(root, "funbase.html"),
        funbases: resolve(root, "funbases.html"),
        book: resolve(root, "book.html"),
        community: resolve(root, "community.html"),
        report: resolve(root, "report.html"),
        help: resolve(root, "help.html"),
        contact: resolve(root, "contact.html"),
        privacy: resolve(root, "privacy.html"),
        terms: resolve(root, "terms.html"),
        developer: resolve(root, "developer.html"),
        developers: resolve(root, "developers.html"),
        download: resolve(root, "download.html"),
        whatsNew: resolve(root, "whats-new.html"),
        donate: resolve(root, "donate.html"),
        notfound: resolve(root, "404.html"),
      },
    },
  },
  plugins: [indexHtml(), localesPlugin()],
});
