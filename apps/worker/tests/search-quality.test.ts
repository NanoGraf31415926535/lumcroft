// Search result quality: a result card must have a title, a snippet and a
// link, and it must be about what the reader asked for.

import test from "node:test";
import assert from "node:assert/strict";

import { relevantResults, searchKeyTerms } from "../src/index.ts";

test("a cookie query keeps out browser cookie notices and tag pages", () => {
  const terms = searchKeyTerms("how to cook a cookie");
  const results = relevantResults(
    [
      {
        title: "Tracking Cookie Information",
        url: "https://allthingsd.com/trackingcookies",
        snippet:
          "Cookie Policy Sections What is a Cookie? What Cookies do we use? How do third parties use cookies on the site? How can you control cookies? DOW JONES COOK…",
      },
      {
        title: "Cookie",
        url: "https://en.wikipedia.org/wiki/Cookie",
        snippet: "Cookies are cooked with dough and sugar at lower temperatures.",
      },
      {
        title: "Articles tagged \"Putins war\"",
        url: "https://example.com/tag/putins-war",
        snippet: "How to cook a cookie? Articles tagged with these words.",
      },
      {
        title: "No snippet result",
        url: "https://example.com/no-snippet",
        snippet: null,
      },
    ],
    terms,
  );
  assert.deepEqual(results.map((result) => result.url), [
    "https://en.wikipedia.org/wiki/Cookie",
  ]);
  assert.ok(results.every((result) => result.snippet && result.snippet.length > 0));
});

test("a Putin war query drops tag listings and keeps linked articles", () => {
  const terms = searchKeyTerms("putins war");
  const results = relevantResults(
    [
      {
        title: "Putins War – CLAYTOONZ",
        url: "https://claytoonz.com/tag/putins-war-2/",
        snippet: "Tag: Putins War After the Russian warship was struck.",
      },
      {
        title: "How Putin’s war is wrecking Russia - The Economist",
        url: "https://www.economist.com/leaders/how-putins-war-is-wrecking-russia",
        snippet: "A war that Vladimir Putin started and cannot stop.",
      },
    ],
    terms,
  );
  assert.deepEqual(results.map((result) => result.url), [
    "https://www.economist.com/leaders/how-putins-war-is-wrecking-russia",
  ]);
});
