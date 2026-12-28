// The Notifications list is a real page in the app: the rail, the header bell
// and the command palette reach it, and the page lists, reads and marks
// notifications with the signed in account's routes. A toast alone is not the
// list.

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(app, path), "utf8");

test("the notification list page is wired into the app shell and the rail", () => {
  const shell = read("src/shell.ts");
  const navigation = read("src/navigation.ts");
  const pages = read("src/pages/mod.ts");

  // The route is known, the rail holds it, and the header bell opens it.
  assert.match(shell, /"notifications"/);
  assert.match(shell, /topBell\.addEventListener\("click", \(\) => go\("notifications"\)\)/);
  assert.match(shell, /if \(route === "notifications"\) \{\s*return notificationsView\(\);/);
  assert.match(shell, /import\("\.\/pages\/notifications"\)/);
  assert.match(shell, /Go to Notifications/);
  assert.match(navigation, /\{ route: "notifications", label: "Notifications", icon: "bell", group: "reading" \}/);
  assert.match(pages, /\| "notifications"/);
});

test("the notification list calls the private list and read routes, not a toast", () => {
  const page = read("src/pages/notifications.ts");
  assert.match(page, /export function notificationsPage/);
  assert.match(page, /api\.notificationsList\(\)/);
  assert.match(page, /api\.notificationRead\(/);
  assert.match(page, /notificationsReadAll\(\)/);
  assert.match(page, /announceUnread\(/);
  assert.match(page, /NOTIFICATIONS_CHANGED/);
  assert.match(page, /\/src\/notifications\.css|\.\.\/notifications\.css/);
  // The list has its loading, empty, failed and unread states.
  for (const words of ["Opening your notifications", "No notifications yet", "Try again", "Mark all as read"]) {
    assert.ok(page.includes(words), `the page has the ${words} state`);
  }
  // Links are local only, and the page never uses raw markup or native dialogs.
  assert.match(page, /!trimmed\.startsWith\("\/"\) \|\| trimmed\.startsWith\("\/\/"\)/);
  assert.doesNotMatch(page, /\.innerHTML\b/);
  assert.doesNotMatch(page, /\balert\(|\bconfirm\(|\bprompt\(/);
});

test("every in-app notification link points at an app route", () => {
  const worker = read("../worker/src/notifications.ts");
  assert.match(worker, /notificationsUrl = `\$\{base\}\/\?page=notifications`/);
  // The worker sends the recipient to the list as well as the specific item.
  const sql = read("../../db/migrations/0015_notifications.sql");
  const links = [...sql.matchAll(/'(\/\?page=[a-z-]+)'/g)].map((match) => match[1]);
  assert.ok(links.length > 0, "notification rows carry in-app links");
  const knownPages = new Set([
    "/?page=home",
    "/?page=library",
    "/?page=store",
    "/?page=settings",
    "/?page=notifications",
    "/?page=publishing",
    "/?page=publisher",
    "/publisher.html",
  ]);
  for (const link of links) {
    assert.ok(knownPages.has(link ?? ""), `${String(link)} reaches an app page`);
  }
});

test("the notification page has its own built stylesheet and test entry", () => {
  const files = readdirSync(join(app, "src"));
  assert.ok(files.includes("notifications.css"));
  const css = read("src/notifications.css");
  assert.match(css, /\.notif-item/);
  assert.match(css, /\.notif-unread/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
});
