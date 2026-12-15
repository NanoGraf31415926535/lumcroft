// G33: the Admin item in the app menu is shown only to a live admin account.
//
// The rule reads the live `/v1/auth/me` answer, never local storage or an old
// cached value. The Admin page keeps its own guard, so this item is only the
// way in.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { ADMIN_NAV_ITEM, adminNavVisible, libraryMenuItems } from "../src/navigation.ts";
import { ICON_PATHS } from "../src/icons.ts";

test("G33: only the live admin account sees the Admin item", () => {
  assert.equal(adminNavVisible(null), false);
  assert.equal(adminNavVisible(undefined), false);
  assert.equal(adminNavVisible({ signed_in: false, is_admin: false }), false);
  assert.equal(adminNavVisible({ signed_in: false, is_admin: true }), false);
  assert.equal(adminNavVisible({ signed_in: true, is_admin: false }), false);
  assert.equal(adminNavVisible({ signed_in: true }), false);
  assert.equal(adminNavVisible({ signed_in: true, is_admin: true }), true);
});

test("G33: the Admin item opens the admin page and uses the app icon set", () => {
  assert.equal(ADMIN_NAV_ITEM.label, "Admin");
  assert.equal(ADMIN_NAV_ITEM.href, "/admin.html");
  assert.ok(
    Object.prototype.hasOwnProperty.call(ICON_PATHS, ADMIN_NAV_ITEM.icon),
    "the Admin item uses an icon from the app's own icon set",
  );
});

test("G33: the Library menu also adds Admin only for a live admin", () => {
  const normal = libraryMenuItems(false).map((item) => item.label);
  const admin = libraryMenuItems(true).map((item) => item.label);
  assert.equal(normal.includes("Admin"), false);
  assert.equal(admin.includes("Admin"), true);
  assert.equal(admin.length, normal.length + 1);
});

test("G33: the menu reads the account live and never checks local storage", () => {
  const shell = readFileSync("src/shell.ts", "utf8");
  const api = readFileSync("src/platform/web-api.ts", "utf8");
  const browser = readFileSync("src/account/browser.ts", "utf8");
  assert.match(shell, /api\s*\n?\s*\.account\(\)/);
  assert.match(shell, /const admin = adminNavVisible\(next\);[\s\S]*?showAdminItem\(admin\);/);
  assert.match(shell, /showAdminItem\(false\)/);
  assert.doesNotMatch(
    shell,
    /admin[^\n]*localStorage|localStorage[^\n]*admin/i,
    "the Admin item never trusts local storage",
  );
  assert.match(api, /is_admin:\s*me\.signed_in === true && me\.is_admin === true/);
  assert.match(browser, /\/v1\/auth\/me/);
  assert.match(browser, /cache:\s*"no-store"/);
});

test("G33: the admin page and worker still guard the panel themselves", () => {
  const admin = readFileSync("src/admin-main.ts", "utf8");
  assert.match(admin, /if \(!me \|\| !me\.signed_in \|\| !me\.is_admin\)\s*\{\s*displayNotFound\(\);/);
  assert.match(admin, /["']Not found["']/);
  const worker = readFileSync("../../apps/worker/src/auth.ts", "utf8");
  assert.match(worker, /select is_admin from pagefold_users where id = auth\.user_id\(\)/);
});
