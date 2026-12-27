// The Telegram mini app page: it is built with the site, it loads Telegram's
// script under the CSP, it signs in with the signed initData only, and the
// website has a "Read in Telegram" entry that links to the bot.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { installFakeDom } from "./fake-dom.ts";

installFakeDom();
const { landingPage } = await import("../src/site/landing.ts");
const { downloadPage } = await import("../src/site/download.ts");
const { telegramHelpSection } = await import("../src/site/telegram.ts");

const app = fileURLToPath(new URL("..", import.meta.url));
const TELEGRAM_BOT = "https://t.me/lumcroft_shelf_bot";
const clean = (text: string): string => text.replace(/\s+/g, " ").trim();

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

test("the mini app is its own shell with the Telegram theme and the leather fallback", () => {
  const html = read("telegram.html");
  for (const sheet of [
    "/src/styles.css",
    "/src/shell.css",
    "/src/leather.css",
    "/src/rtl.css",
    "/src/telegram.css",
  ]) {
    assert.ok(html.includes(`href="${sheet}"`), `telegram.html loads ${sheet}`);
  }
  for (const sheet of [
    "/src/phone.css",
    "/src/controls.css",
    "/src/account/account.css",
    "/src/account/auth.css",
    "/src/site/site.css",
    "/src/site/whats-new.css",
  ]) {
    assert.ok(!html.includes(sheet), `telegram.html keeps the site sheet ${sheet} out`);
  }
  const source = read("src/telegram-main.ts");
  for (const key of [
    "themeParams",
    "bg_color",
    "secondary_bg_color",
    "text_color",
    "button_color",
    "button_text_color",
    "viewportStableHeight",
    "safeAreaInset",
    "contentSafeAreaInset",
    "BackButton",
  ]) {
    assert.ok(source.includes(key), `telegram-main.ts reads ${key} from Telegram`);
  }
  assert.match(source, /input\.type = "password"/, "the link code starts masked");
  // No link to the website chrome: the brand is not a home link, and the app
  // has no site header, footer or sidebar.
  assert.doesNotMatch(source, /mountFrame|site-top|site-foot|site-nav/);
  const css = read("src/telegram.css");
  for (const name of ["--app-bg", "--app-surface", "--app-ink", "--app-accent", "--app-accent-ink"]) {
    assert.ok(css.includes(`${name}: var(--tg-`), `${name} follows the Telegram colour`);
  }
  assert.match(css, /var\(--tg-bg, var\(--bg\)\)/, "the leather theme is the fallback on the page");
  assert.match(css, /var\(--tg-viewport, 100dvh\)/, "the app fills the Telegram viewport");
  assert.match(css, /var\(--tg-safe-top/, "the app keeps the Telegram safe area");
  // The website cookie bar never opens over the mini app.
  assert.match(css, /html\.tg-page \.cookie-notice\s*\{\s*display:\s*none !important;/);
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

test("the home page has a Read in Telegram section that links to the shelf bot", () => {
  const page = landingPage();
  const section = page.querySelector<HTMLElement>("#telegram");
  assert.ok(section, "the home page has no Read in Telegram section");
  const heading = section.querySelector<HTMLElement>("h2");
  assert.equal(clean(heading?.textContent ?? ""), "Read in Telegram");
  const line = section.querySelector<HTMLElement>("p.site-section-line");
  assert.equal(clean(line?.textContent ?? ""), "Your shelf opens inside Telegram, with no install.");
  const link = section.querySelector<HTMLAnchorElement>("a.site-button");
  assert.ok(link, "the Read in Telegram section has no button");
  assert.equal(clean(link.textContent ?? ""), "Open @lumcroft_shelf_bot");
  assert.equal(link.getAttribute("href"), TELEGRAM_BOT);
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noreferrer");
  assert.doesNotMatch(clean(section.textContent), /artems_ai_assistent_bot/);
});

test("the Download page has a Telegram mini app card next to the other platforms", () => {
  const page = downloadPage();
  const cards = page.querySelectorAll<HTMLElement>(".download-card");
  const platforms = cards.map((card) => clean(card.querySelector<HTMLElement>("h2")?.textContent ?? ""));
  assert.ok(platforms.includes("macOS") && platforms.includes("Windows") && platforms.includes("Linux"));
  assert.ok(platforms.includes("Telegram mini app"), "the download grid has no Telegram card");
  const telegram = cards.find((card) => clean(card.textContent).includes("@lumcroft_shelf_bot"));
  assert.ok(telegram, "the Telegram card does not name the shelf bot");
  const summary = clean(telegram.querySelector<HTMLElement>(".download-summary")?.textContent ?? "");
  assert.match(summary, /@lumcroft_shelf_bot/);
  assert.match(summary, /needs no install/);
  assert.match(summary, /Telegram/);
  const link = telegram.querySelector<HTMLAnchorElement>("a.download-link");
  assert.ok(link, "the Telegram card has no button");
  assert.equal(clean(link.textContent ?? ""), "Open @lumcroft_shelf_bot");
  assert.equal(link.getAttribute("href"), TELEGRAM_BOT);
  assert.equal(link.target, "_blank");
  assert.equal(telegram.querySelector(".download-steps"), null, "the Telegram card has no install steps");
  assert.doesNotMatch(clean(page.textContent), /artems_ai_assistent_bot/);
});

test("the Help page has the Read in Telegram steps and the unlink note", () => {
  const section = telegramHelpSection();
  assert.equal(section.id, "telegram");
  assert.equal(clean(section.querySelector<HTMLElement>("h2")?.textContent ?? ""), "Read in Telegram");
  const steps = section.querySelectorAll<HTMLElement>("ol li").map((step) => clean(step.textContent));
  assert.equal(steps.length, 4);
  assert.match(steps[0]!, /^Open @lumcroft_shelf_bot in Telegram\.$/);
  assert.match(steps[1]!, /Settings/);
  assert.match(steps[1]!, /Get link code/);
  assert.match(steps[2]!, /code/);
  assert.match(steps[3]!, /book/);
  assert.match(clean(section.textContent), /Unlink Telegram is on the same Settings page\./);
  const link = section.querySelector<HTMLAnchorElement>("a.site-button");
  assert.ok(link, "the Help section has no button");
  assert.equal(clean(link.textContent ?? ""), "Open @lumcroft_shelf_bot");
  assert.equal(link.getAttribute("href"), TELEGRAM_BOT);
  assert.equal(link.target, "_blank");
  const help = read("src/help-page.ts");
  assert.match(help, /import \{ telegramHelpSection \} from "\.\/site\/telegram"/);
  assert.match(help, /list\.append\(telegramHelpSection\(\)\)/);
});

test("the What's new page has the Read in Telegram entry", () => {
  const data = JSON.parse(read("src/site/whats-new.json")) as {
    entries: Array<{ date: string; title: string; audience?: string; lines: string[] }>;
  };
  const entry = data.entries.find((one) => one.title === "Read in Telegram");
  assert.ok(entry, "What's new has no Read in Telegram entry");
  assert.equal(entry.date, "2026-12-27");
  assert.equal(entry.audience, "Reader");
  assert.ok(entry.lines.length >= 2);
  const text = entry.lines.join(" ");
  assert.match(text, /@lumcroft_shelf_bot/);
  assert.match(text, /Get link code/);
  assert.match(text, /Unlink Telegram/);
  assert.doesNotMatch(text, /artems_ai_assistent_bot/);
  assert.equal(data.entries[0], entry, "the new entry is not the newest");
});

test("public copy names only the shelf bot, and the home page text is translated", () => {
  for (const file of ["src/site/landing.ts", "src/site/download.ts", "src/site/telegram.ts", "src/site/whats-new.json"]) {
    const source = read(file);
    assert.match(source, /lumcroft_shelf_bot/, `${file} must name the shelf bot`);
    assert.doesNotMatch(source, /artems_ai_assistent_bot/, `${file} must not name the contact bot`);
  }
  for (const file of ["src/help-page.ts", "src/site/frame.ts", "src/site-info.ts"]) {
    assert.doesNotMatch(read(file), /artems_ai_assistent_bot/, `${file} must not name the contact bot`);
  }
  assert.match(read("src/site-info.ts"), /telegram: "https:\/\/t\.me\/lumcroft_shelf_bot"/);
  // The footer and the header keep their links: no Telegram link is added there.
  const frame = read("src/site/frame.ts");
  assert.doesNotMatch(frame, /lumcroft_shelf_bot|t\.me\//);
  const keys = [
    "Read in Telegram",
    "Your shelf opens inside Telegram, with no install.",
    "Open @lumcroft_shelf_bot",
    "Telegram mini app",
    "On Telegram, @lumcroft_shelf_bot opens the same shelf with no install.",
    "Read your shelf inside Telegram with @lumcroft_shelf_bot. It needs no install.",
    "Open @lumcroft_shelf_bot in Telegram.",
    "On the Lumcroft website, open Settings and choose Get link code.",
    "Send the code to the bot to link your account.",
    "Pick a book from your shelf to read it inside Telegram.",
    "Unlink Telegram is on the same Settings page.",
  ];
  const site = JSON.parse(readFileSync(join(app, "../../locales", "site.json"), "utf8")) as Record<
    string,
    Record<string, string>
  >;
  const en = site.en ?? {};
  const uk = site.uk ?? {};
  const de = site.de ?? {};
  for (const key of keys) {
    assert.equal(en[key], key, `locales/site.json en has no key: ${key}`);
    for (const [lang, table] of [["uk", uk], ["de", de]] as const) {
      assert.ok(table[key], `locales/site.json ${lang} has no translation: ${key}`);
      assert.notEqual(table[key], key, `locales/site.json ${lang} keeps the English text: ${key}`);
      if (/Telegram|lumcroft_shelf_bot/.test(key)) {
        assert.match(table[key]!, /Telegram|lumcroft_shelf_bot/, `locales/site.json ${lang} drops the bot name: ${key}`);
      }
    }
  }
  // The language layer loads the site strings with the active language.
  const i18n = read("src/i18n.ts");
  assert.match(i18n, /fetch\("\/locales\/site\.json"/);
  assert.match(i18n, /const site = \(await loadSiteStrings\(\)\)\[code\]/);
  assert.match(i18n, /next = \{ \.\.\.next, \.\.\.site \}/);
  // The first-load budget counts the site strings beside the largest locale.
  assert.match(read("tools/check-web-budget.mjs"), /\/locales\/site\.json/);
});
