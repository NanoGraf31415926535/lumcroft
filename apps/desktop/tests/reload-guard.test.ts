// G15: the desktop window never reloads or reopens on its own.
//
// Proves with the real Vite dev server that shelf, settings, theme and cache
// writes inside folders that used to be watched do not send a reload or update
// to the window, while a source edit still hot reloads. The Tauri dev watcher
// ignore file is checked too so a Rust/crate data write cannot restart the app.

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import test from "node:test";

import viteConfig from "../vite.config.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("G15: the Vite watcher ignores the Rust window and runtime data", () => {
  const ignored = viteConfig.server?.watch?.ignored;
  assert.ok(Array.isArray(ignored), "server.watch.ignored is set");
  const patterns = ignored as string[];
  for (const pattern of [
    "**/src-tauri/**",
    "**/shelf.json",
    "**/settings.json",
    "**/store-cache.json",
    "**/account.json",
    "**/covers/**",
    "**/store/**",
    "**/logs/**",
    "**/web-cache/**",
  ]) {
    assert.ok(patterns.includes(pattern), `the watcher ignores ${pattern}`);
  }
  const included = viteConfig.optimizeDeps?.include ?? [];
  for (const name of [
    "@tauri-apps/api/core",
    "@tauri-apps/api/event",
    "@tauri-apps/api/webview",
    "@tauri-apps/api/window",
    "@tauri-apps/plugin-dialog",
  ]) {
    assert.ok(
      included.includes(name),
      `${name} is optimized before the window opens, so a later discovery cannot reload it`,
    );
  }
  assert.equal(viteConfig.server?.port, 1420, "the Tauri dev port is kept");
  assert.equal(viteConfig.server?.strictPort, true, "the Tauri dev port stays fixed");
});

test("G15: the Tauri watcher ignores data and keeps source files watched", () => {
  const lines = readFileSync("../../.taurignore", "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  assert.ok(lines.length > 0, "the root .taurignore exists");
  const toRegExp = (pattern: string) => {
    let out = "^";
    for (let i = 0; i < pattern.length; i += 1) {
      const char = pattern[i];
      if (char === "*" && pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else if (char === "*") {
        out += "[^/]*";
      } else if (char === "?") {
        out += "[^/]";
      } else if (".+^${}()|[]\\".includes(char)) {
        out += `\\${char}`;
      } else {
        out += char;
      }
    }
    if (pattern.endsWith("/")) out += ".*";
    return new RegExp(`${out}$`);
  };
  const ignored = (path: string) =>
    lines.some((line) =>
      line.endsWith("/")
        ? line === path || toRegExp(`**/${line}`).test(path) || toRegExp(line).test(path)
        : toRegExp(line).test(path),
    );
  for (const path of [
    "shelf.json",
    "apps/desktop/shelf.json",
    "apps/desktop/src-tauri/settings.json",
    "crates/pagefold-shelf/store-cache.json",
    "Library/Application Support/Pagefold/account.json",
    "apps/desktop/covers/book.jpg",
    "apps/desktop/store/book.epub",
    "apps/desktop/logs/webview.log",
    "crates/pagefold-app/web-cache/page.html",
    "crates/pagefold-app/src/tauri.log",
  ]) {
    assert.equal(ignored(path), true, `${path} must not restart the window`);
  }
  for (const path of [
    "Cargo.toml",
    "crates/pagefold-app/src/lib.rs",
    "crates/pagefold-app/Cargo.toml",
    "apps/desktop/src-tauri/src/lib.rs",
    "apps/desktop/src-tauri/tauri.conf.json",
    "apps/desktop/src/main.ts",
    "apps/desktop/src/themes.json",
    "docs/themes.csv",
  ]) {
    assert.equal(ignored(path), false, `${path} must stay watched for dev changes`);
  }
});

test("G15: shelf, settings, theme and cache writes never reload; a source edit still hot reloads", async () => {
  const root = process.cwd();
  const files: string[] = [];
  const createdDirs: string[] = [];
  const write = (path: string, body: string) => {
    const full = `${root}/${path}`;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, body);
    files.push(full);
  };
  for (const dir of ["covers", "logs", "store", "web-cache"]) {
    const full = `${root}/${dir}`;
    mkdirSync(full, { recursive: true });
    createdDirs.push(full);
  }
  const { createServer } = await import("vite");
  const server = await createServer({
    logLevel: "silent",
    configFile: `${root}/vite.config.ts`,
    server: { port: 0, strictPort: false, host: "127.0.0.1" },
  });
  let socket: WebSocket | null = null;
  try {
    await server.listen();
    const address = server.httpServer?.address();
    assert.ok(address && typeof address === "object", "Vite listens on a port");
    const port = address.port;
    const messages: { type?: string; path?: string; triggeredBy?: string; updates?: { path?: string }[] }[] = [];
    socket = new WebSocket(`ws://127.0.0.1:${port}/?token=g15`, "vite-hmr");
    socket.addEventListener("message", (event) => {
      messages.push(JSON.parse(String(event.data)));
    });
    await new Promise<void>((resolve, reject) => {
      socket!.addEventListener("open", () => resolve());
      socket!.addEventListener("error", () => reject(new Error("Vite HMR socket failed")));
    });
    await sleep(100);
    const hot = () =>
      messages.filter(
        (message) => message.type === "full-reload" || message.type === "update",
      );
    const describes = (line: string | undefined, needle: string) =>
      typeof line === "string" && line.includes(needle);
    const waitFor = async (
      predicate: (message: (typeof messages)[number]) => boolean,
      label: string,
    ) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const hit = messages.find(predicate);
        if (hit) return hit;
        await sleep(50);
      }
      throw new Error(`no ${label} within 5s; saw ${JSON.stringify(messages)}`);
    };

    // Data writes: shelf save, settings save, store cache, cover/theme files,
    // logs and caches. The .html and .css extensions would force a reload or
    // update if the watcher saw them, so this covers ignored data files and
    // files Vite reloads only when they are in the watched tree.
    messages.length = 0;
    for (const [path, body] of [
      ["shelf.json", '{"books":[]}\n'],
      ["settings.json", '{"theme":"dark"}\n'],
      ["store-cache.json", '{"query":"x"}\n'],
      ["src-tauri/shelf.json", '{"books":[]}\n'],
      ["src-tauri/data-page.html", "<p>data</p>\n"],
      ["covers/book.json", '{"theme":"dark"}\n'],
      ["covers/cover.html", "<p>cover</p>\n"],
      ["logs/webview.log", "webview lost\n"],
      ["logs/page.html", "<p>log</p>\n"],
      ["store/page.html", "<p>store</p>\n"],
      ["web-cache/page.html", "<p>cache</p>\n"],
    ] as const) {
      write(path, body);
    }
    await sleep(900);
    assert.deepEqual(
      hot(),
      [],
      `data writes must not reload or hot update the window: ${JSON.stringify(hot())}`,
    );

    // A source CSS edit still hot updates.
    write("src/__g15_probe.css", ".g15-probe {\n  color: inherit;\n}\n");
    await sleep(150);
    const cssResponse = await fetch(`http://127.0.0.1:${port}/src/__g15_probe.css`);
    assert.equal(cssResponse.status, 200);
    write("src/__g15_probe.css", ".g15-probe {\n  color: currentColor;\n}\n");
    const update = await waitFor(
      (message) =>
        message.type === "update" &&
        (message.updates ?? []).some((part) =>
          describes(part.path, "__g15_probe.css"),
        ),
      "hot update for a source CSS edit",
    );
    assert.ok(update, "the source edit hot updates");

    // A source page edit still reloads the page through Vite.
    write("__g15_probe.html", "<p>first</p>\n");
    await sleep(150);
    write("__g15_probe.html", "<p>second</p>\n");
    const reload = await waitFor(
      (message) =>
        message.type === "full-reload" &&
        (describes(message.path, "__g15_probe.html") ||
          describes(message.triggeredBy, "__g15_probe.html")),
      "full reload for a source page edit",
    );
    assert.ok(reload, "the source page edit still reloads");
  } finally {
    socket?.close();
    await server.close();
    for (const full of files) rmSync(full, { force: true });
    for (const dir of createdDirs) rmSync(dir, { recursive: true, force: true });
  }
});
