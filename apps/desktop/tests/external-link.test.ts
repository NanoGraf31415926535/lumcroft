// Links inside a book are written by whoever made the book. Only http and
// https addresses are drawn as anchors or handed to the browser or the window.

import assert from "node:assert/strict";
import test from "node:test";

import { safeExternalUrl } from "../src/external-link.ts";
import { styledTextNode } from "../src/text.ts";
import { installFakeDom } from "./fake-dom.ts";
import type { FakeElement } from "./fake-dom.ts";

test("only http and https addresses leave the reader", () => {
  assert.equal(safeExternalUrl("https://example.com/a"), "https://example.com/a");
  assert.equal(safeExternalUrl("  http://example.com/ "), "http://example.com/");
  assert.equal(safeExternalUrl("HTTPS://Example.com/x"), "https://example.com/x");
  for (const bad of [
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "  javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "mailto:someone@example.com",
    "tel:+441234567890",
    "relative/path",
    "",
    "   ",
    "http://",
    "https://",
  ]) {
    assert.equal(safeExternalUrl(bad), null, `${JSON.stringify(bad)} is refused`);
  }
});

test("a dangerous link in a book is drawn as plain words, never as an anchor", () => {
  installFakeDom();
  const fragment = styledTextNode({
    text: "click me",
    spans: [{ start: 0, end: 8, style: { kind: "link", href: "javascript:alert(1)" } }],
  }) as unknown as FakeElement;
  assert.equal(fragment.tags("A").length, 0);
  assert.equal(fragment.textContent, "click me");
});

test("a web link in a book keeps its anchor and href", () => {
  installFakeDom();
  const fragment = styledTextNode({
    text: "read more",
    spans: [{ start: 0, end: 9, style: { kind: "link", href: "https://example.com/book" } }],
  }) as unknown as FakeElement;
  const anchors = fragment.tags("A");
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0]?.href, "https://example.com/book");
  assert.equal((anchors[0] as unknown as { rel?: string })?.rel, "noreferrer");
});
