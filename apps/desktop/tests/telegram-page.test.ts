// The Telegram mini app page: it is built with the site, it loads Telegram's
// script under the CSP, it signs in with the signed initData only, and the
// website has a "Read in Telegram" entry that links to the bot.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));

function read(path: string): string {
  return readFileSync(join(app, path), "utf8");
}

test("the Telegram mini app page is a built page that fills the Telegram window", () => {
  const html = read("telegram.html");
  assert.match(html, /<div id="app"><\/div>/);
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /src="https:\/\/telegram\.org\/js\/telegram-web-app\.js"/);
  assert.match(html, /src="\/src\/telegram-main\.ts"/);
  assert.match(html, /href="\/src\/telegram\.css"/);
  assert.match(read("vite.web.config.ts"), /telegram: resolve\(root, "telegram\.html"\)/);
});

test("the CSP allows the Telegram script and keeps the page unframeable", () => {
  for (const file of ["public/_headers", "public/_worker.js"]) {
    const text = read(file);
    const policy =
      file.endsWith("_worker.js")
        ? /const SECURITY_CSP =\s*"([^"]+)"/.exec(text)?.[1] ?? ""
        : /Content-Security-Policy:\s*([^\n]+)/i.exec(text)?.[1] ?? "";
    const script = policy
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith("script-src")) ?? "";
    assert.ok(script.includes("https://telegram.org"), `${file} script-src must allow https://telegram.org`);
    assert.ok(script.includes("'self'"), `${file} script-src must keep 'self'`);
    assert.ok(policy.includes("frame-ancestors 'none'"), `${file} must keep frame-ancestors 'none'`);
    assert.ok(policy.includes("connect-src 'self'"), `${file} must keep connect-src 'self'`);
  }
});

test("the mini app signs in with initData and opens books through the site reader", () => {
  const source = read("src/telegram-main.ts");
  assert.match(source, /init_data/);
  assert.match(source, /\/v1\/telegram\/session/);
  assert.match(source, /\/v1\/telegram\/link/);
  assert.match(source, /\/\?page=library&open=/);
  // The mini app never names the store content or file routes: paid books keep
  // the same lock as on the website, inside the reader.
  assert.doesNotMatch(source, /store\/books/);
  // No native browser dialogs or controls.
  assert.doesNotMatch(source, /\balert\(|\bconfirm\(|\bprompt\(/);
  assert.doesNotMatch(source, /<dialog/);
  const css = read("src/telegram.css");
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test("the website has a Read in Telegram entry in the app style", () => {
  for (const file of ["src/shelf-main.ts", "src/pages/settings.ts"]) {
    const source = read(file);
    assert.match(source, /Read in Telegram/, `${file} needs the entry`);
    assert.match(source, /https:\/\/t\.me\/lumcroft_shelf_bot/, `${file} needs the shelf bot link`);
    assert.doesNotMatch(source, /artems_ai_assistent_bot/, `${file} must not link the contact bot`);
  }
  for (const file of ["src/telegram-main.ts", "src/account/browser.ts"]) {
    const source = read(file);
    assert.match(source, /lumcroft_shelf_bot/, `${file} must name the shelf bot`);
    assert.doesNotMatch(source, /artems_ai_assistent_bot/, `${file} must not name the contact bot`);
  }
});
