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
  server: {
    port: 1420,
    strictPort: true,
    host: "0.0.0.0",
  },
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: true,
  },
});
