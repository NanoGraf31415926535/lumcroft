import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));

/// Vite names the page after its file. A site needs `index.html`, so the one
/// web page is renamed after the build.
function indexHtml() {
  return {
    name: "pagefold-web-index",
    closeBundle() {
      const output = resolve(root, "dist-web");
      if (existsSync(resolve(output, "web.html"))) {
        renameSync(resolve(output, "web.html"), resolve(output, "index.html"));
      }
    },
  };
}

// The web build: one static folder, no Tauri window.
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
        help: resolve(root, "help.html"),
      },
    },
  },
  plugins: [indexHtml()],
});
