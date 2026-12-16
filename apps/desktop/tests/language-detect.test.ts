// Language matching decides when the reader must not translate at all, and
// the small text detector covers a book whose file names no language.

import assert from "node:assert/strict";
import test from "node:test";

import { detectTextLanguage, languageTag, sameLanguage } from "../src/language-detect.ts";

test("language tags and names map to one comparable form", () => {
  assert.equal(languageTag("en"), "en");
  assert.equal(languageTag("en-US"), "en");
  assert.equal(languageTag("eng"), "en");
  assert.equal(languageTag("English"), "en");
  assert.equal(languageTag("de_DE"), "de");
  assert.equal(languageTag("Deutsch"), "de");
  assert.equal(languageTag("zh-Hans"), "zh-cn");
  assert.equal(languageTag("zh-CN"), "zh-cn");
  assert.equal(languageTag("zh-Hant"), "zh-tw");
  assert.equal(languageTag("und"), "");
  assert.equal(languageTag("unknown"), "");
  assert.equal(languageTag(null), "");
  assert.equal(sameLanguage("en-US", "en"), true);
  assert.equal(sameLanguage("en", "de"), false);
  assert.equal(sameLanguage("", ""), false);
  assert.equal(sameLanguage("und", "en"), false);
});

test("the text detector names clear English, German and Arabic paragraphs", () => {
  assert.equal(
    detectTextLanguage(
      "The Minnesota schools were few, and the boy learned at home with his mother and the books of the farm.",
    ),
    "en",
  );
  assert.equal(
    detectTextLanguage(
      "Zu dieser Zeit gab es in Minnesota nur sehr wenige Schulen und die Kindheit meines Vaters verbrachte er hauptsächlich mit Jagen und Angeln.",
    ),
    "de",
  );
  assert.equal(
    detectTextLanguage("في ذلك الوقت لم تكن هناك سوى مدارس قليلة في مينيسوتا، وكان والدي يقضي طفولته في الصيد."),
    "ar",
  );
  assert.equal(detectTextLanguage(""), "");
  assert.equal(detectTextLanguage("12345 !!!"), "");
});
