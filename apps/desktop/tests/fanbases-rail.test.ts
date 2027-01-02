// The Fanbases row of the app rail and the session-aware site header.
//
// The rail row sits with the public places in the Reading group, opens the
// public directory and uses the app's icon set. The site header reads the real
// session: a signed in reader sees their account link, a visitor sees the two
// sign in buttons.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ICON_PATHS } from "../src/icons.ts";
import { RAIL_ITEMS, railGroupForRoute } from "../src/navigation.ts";
import { installFakeDom } from "./fake-dom.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string): string => readFileSync(join(root, path), "utf8");
const { document } = installFakeDom();

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("Fanbases sits in the Reading group of the rail with an app icon", () => {
  const index = RAIL_ITEMS.findIndex((item) => item.route === "fanbases");
  assert.ok(index >= 0, "the rail has a Fanbases row");
  const item = RAIL_ITEMS[index]!;
  assert.equal(item.label, "Fanbases");
  assert.equal(item.group, "reading");
  assert.equal(railGroupForRoute("fanbases"), "reading");
  assert.ok(Object.prototype.hasOwnProperty.call(ICON_PATHS, item.icon), "the icon is in the app set");
  assert.ok(
    index > RAIL_ITEMS.findIndex((row) => row.route === "store"),
    "Fanbases follows Store with the other public place",
  );
  assert.ok(
    index < RAIL_ITEMS.findIndex((row) => row.route === "settings"),
    "Fanbases stays outside the More group",
  );
  for (const kept of ["Help", "Contact", "About", "What's new"]) {
    assert.equal(
      RAIL_ITEMS.some((row) => row.label === kept),
      false,
      `${kept} must stay in the footer only`,
    );
  }
});

test("the app shells draw Fanbases as a link to the directory in the Reading group", () => {
  const shell = read("src/shell.ts");
  assert.match(shell, /link\.href = SITE\.fanbases/);
  assert.match(shell, /link\.dataset\.route = name/);
  assert.match(read("src/rail-groups-enhance.ts"), /"fanbases"/);
  assert.match(read("src/rail-groups-enhance.ts"), /url\.pathname === "\/funbases\.html"/);
  for (const path of ["src/admin-main.ts", "src/publisher-main.ts"]) {
    assert.match(read(path), /addRail\("Fanbases", "users", "\/funbases\.html"\)/, `${path} lists Fanbases`);
  }
});

test("the site header shows the signed in account and the signed out buttons follow the session", async () => {
  const { mountFrame } = await import("../src/site/frame.ts");
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          signed_in: true,
          user: { id: "u1", email: "reader@example.com", display_name: "Ada Reader", is_admin: false, role: "reader" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as typeof fetch;
    document.body.replaceChildren();
    mountFrame({ active: "fanbases" });
    await tick();
    const auth = document.body.querySelector(".site-auth");
    assert.ok(auth);
    assert.equal(auth.querySelectorAll(".site-account").length, 1, "the account link is shown");
    assert.equal(auth.textContent.includes("Sign in"), false, "no SIGN IN button for a signed in reader");
    assert.equal(auth.textContent.includes("Create account"), false, "no CREATE ACCOUNT button");
    const account = auth.querySelector("a");
    assert.equal(account?.href, "/shelf.html");

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "Sign in first." }), { status: 401 })) as typeof fetch;
    document.body.replaceChildren();
    mountFrame({ active: "fanbases" });
    await tick();
    const visitor = document.body.querySelector(".site-auth");
    assert.ok(visitor);
    assert.equal(visitor.querySelectorAll(".site-account").length, 0);
    assert.ok(visitor.textContent.includes("Sign in"));
    assert.ok(visitor.textContent.includes("Create account"));
  } finally {
    globalThis.fetch = original;
  }
});
