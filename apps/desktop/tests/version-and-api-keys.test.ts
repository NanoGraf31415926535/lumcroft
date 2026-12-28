// The About card reads the real release version from package.json, the same
// value the Tauri window and the web build use. The web Settings page loads
// the API key stylesheet too.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { APP_VERSION, versionLine } from "../src/version.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

test("Settings shows the package version, and the Tauri version matches it", () => {
  const pkg = JSON.parse(read("../package.json")) as { version: string };
  const tauri = JSON.parse(read("../src-tauri/tauri.conf.json")) as { version: string };
  assert.equal(APP_VERSION, pkg.version);
  assert.equal(tauri.version, pkg.version);
  assert.equal(versionLine(), `Lumcroft ${pkg.version}`);
  const settings = read("../src/pages/settings.ts");
  assert.ok(settings.includes("versionLine()"), "Settings reads the version helper");
  assert.equal(/Lumcroft \d+\.\d+\.\d+/.test(settings), false, "Settings has no hardcoded version");
});

test("the API key stylesheet loads in the app, the admin page and on web Settings", () => {
  for (const file of ["../index.html", "../admin.html"]) {
    const html = read(file);
    assert.ok(html.includes('href="/src/api-keys.css"'), `${file} loads api-keys.css`);
  }
  const web = read("../web.html");
  assert.equal(web.includes('href="/src/api-keys.css"'), false, "the web first load stays inside the budget");
  const page = read("../src/pages/api-keys.ts");
  assert.match(page, /import\("\.\.\/api-keys\.css"\)/, "the card loads its stylesheet when Settings opens");
  const css = read("../src/api-keys.css");
  assert.match(css, /\.api-keys-panel/);
  assert.match(css, /\.api-key-reveal-value/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  assert.ok(web.includes('href="/src/controls.css"'), "the web build loads the control kit");
});
