// The app language and the translation target move together only when the
// target was following the app language. An explicit target stays put.

import assert from "node:assert/strict";
import test from "node:test";

import { defaultSettings, withAppLanguage } from "../src/settings-defaults.ts";
import { validateContact } from "../src/contact-form.ts";

test("an empty translation target follows the app language", () => {
  const settings = withAppLanguage(
    { ...defaultSettings(), language: "fr", translate_book: true, translate_target: "" },
    "en",
  );
  assert.equal(settings.language, "en");
  assert.equal(settings.translate_target, "");
});

test("a target equal to the old app language follows the new one", () => {
  const settings = withAppLanguage(
    { ...defaultSettings(), language: "fr", translate_book: true, translate_target: "fr" },
    "en",
  );
  assert.equal(settings.language, "en");
  assert.equal(settings.translate_target, "");
});

test("an explicitly chosen different target stays", () => {
  const settings = withAppLanguage(
    { ...defaultSettings(), language: "fr", translate_book: true, translate_target: "ru" },
    "en",
  );
  assert.equal(settings.language, "en");
  assert.equal(settings.translate_target, "ru");
});

test("contact fields are checked in plain words without a browser popup", () => {
  assert.equal(
    validateContact({ name: "Artem", email: "artem@example.com", message: "Hi" }),
    null,
  );
  assert.equal(validateContact({ name: "Artem", email: "", message: "Hi" }), null);
  assert.deepEqual(validateContact({ name: "", email: "", message: "" }), {
    field: "name",
    message: "Enter your name.",
  });
  assert.equal(
    validateContact({ name: "Artem", email: "not-an-email", message: "Hi" })?.field,
    "email",
  );
  assert.equal(
    validateContact({ name: "Artem", email: "a@b.co", message: " " })?.field,
    "message",
  );
  assert.equal(
    validateContact({ name: "Artem", email: "", message: "a".repeat(4001) })?.message,
    "Keep your message under 4000 characters.",
  );
});
