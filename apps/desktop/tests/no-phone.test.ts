// Lumcroft keeps a phone number off its pages. The developer's email is the
// contact method. No public page may show a phone row or a tel: link.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { CONTACT_ROWS } from "../src/contact-form.ts";
import { SITE } from "../src/site-info.ts";

const PHONE_NUMBER = /(?:\+44\s?|\(?0)\d{2,4}\)?[\s-]?\d{3,4}[\s-]?\d{3,4}/;

test("the site contact details keep no phone value", () => {
  assert.equal(Object.hasOwn(SITE, "phone"), false);
  assert.equal(PHONE_NUMBER.test(JSON.stringify(SITE)), false);
  assert.equal(SITE.email, "artemsakhnyuk33@gmail.com");
});

test("the contact rows have no Phone row and no tel link", () => {
  assert.equal(
    CONTACT_ROWS.some((row) => /phone|telephone|mobile/i.test(row.label)),
    false,
  );
  assert.equal(
    CONTACT_ROWS.some((row) => (row.href ?? "").toLowerCase().startsWith("tel:")),
    false,
  );
  assert.ok(CONTACT_ROWS.some((row) => row.href === `mailto:${SITE.email}`), "email stays the contact method");
});

test("the contact page source has no tel: link", () => {
  const source = readFileSync(join("src", "contact-form.ts"), "utf8");
  assert.equal(/\btel:/i.test(source), false);
  assert.equal(/label:\s*"Phone"/.test(source), false);
});

test("the site and app source files carry no phone number", () => {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (/\.(?:ts|json|html)$/.test(entry.name) && !entry.name.startsWith("whats-new")) {
        files.push(path);
      }
    }
  };
  walk("src/site");
  walk("src/pages");
  files.push(join("src", "contact-form.ts"), join("src", "site-info.ts"));
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    assert.equal(/\btel:/i.test(source), false, `${file} has a tel: link`);
    assert.equal(PHONE_NUMBER.test(source), false, `${file} has a phone number`);
  }
});
