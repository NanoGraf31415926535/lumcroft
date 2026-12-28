// API keys in Settings: the masked key format, the expired state, the copy
// path and the revoke confirmation.

import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const dom = installFakeDom();
const { keyStatusLabel, maskApiKey, maskKeyPrefix } = await import("../src/api-key-view.ts");
const { apiKeysSection, copyKeyText } = await import("../src/pages/api-keys.ts");

const SECRET_TAIL = "9c2d";
const FULL_KEY = `lum_live_7f3a123456789abc_${"A".repeat(39)}${SECRET_TAIL}`;

test("a full key is masked to a short prefix and the last four characters", () => {
  const masked = maskApiKey(FULL_KEY);
  assert.equal(masked, "lum_live_7f3a...9c2d");
  assert.equal(masked.includes(SECRET_TAIL), true);
  assert.equal(masked.includes("A".repeat(10)), false, "the secret never shows in full");
  assert.equal(maskKeyPrefix("lum_live_7f3a123456789abc_"), "lum_live_7f3a...");
});

test("an expired key reads as expired even when the status says active", () => {
  const base = {
    id: "key_1",
    name: "Old tool",
    key_prefix: "lum_live_7f3a123456789abc_",
    scopes: ["shelf:read"],
    created_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2026-01-02T00:00:00.000Z",
    last_used_at: null,
    revoked_at: null,
    revoked_reason: null,
    rotated_at: null,
    replaced_by: null,
  };
  assert.equal(keyStatusLabel({ ...base, status: "expired" }, Date.parse("2026-01-03T00:00:00.000Z")), "Expired");
  assert.equal(keyStatusLabel({ ...base, status: "active" }, Date.parse("2026-01-03T00:00:00.000Z")), "Expired");
  assert.equal(
    keyStatusLabel({ ...base, expires_at: "2026-02-01T00:00:00.000Z", status: "active" }, Date.parse("2026-01-03T00:00:00.000Z")),
    "Active",
  );
});

test("copy uses the app clipboard path first, then the fallback, and reports failure", async () => {
  let appText = "";
  let fallbackText = "";
  const ok = await copyKeyText(FULL_KEY, {
    appWrite: async (text) => {
      appText = text;
      return true;
    },
    fallback: async (text) => {
      fallbackText = text;
      return true;
    },
  });
  assert.equal(ok, true);
  assert.equal(appText, FULL_KEY);
  assert.equal(fallbackText, "");

  const afterFail = await copyKeyText(FULL_KEY, {
    appWrite: async () => false,
    fallback: async (text) => {
      fallbackText = text;
      return true;
    },
  });
  assert.equal(afterFail, true);
  assert.equal(fallbackText, FULL_KEY);

  const failed = await copyKeyText(FULL_KEY, {
    appWrite: async () => {
      throw new Error("no app clipboard");
    },
    fallback: async () => false,
  });
  assert.equal(failed, false);
});

test("revoke asks for confirmation and only then calls the revoke route", async () => {
  dom.document.reset();
  const calls: { url: string; method: string }[] = [];
  const originalFetch = globalThis.fetch;
  const rows = [
    {
      id: "key_active",
      name: "Claude Desktop",
      key_prefix: "lum_live_7f3a123456789abc_",
      scopes: ["shelf:read", "shelf:write"],
      created_at: "2026-01-01T00:00:00.000Z",
      expires_at: "2099-01-02T00:00:00.000Z",
      last_used_at: null,
      revoked_at: null,
      revoked_reason: null,
      rotated_at: null,
      replaced_by: null,
      status: "active",
    },
    {
      id: "key_expired",
      name: "Old tool",
      key_prefix: "lum_live_9b2c123456789abc_",
      scopes: ["shelf:read"],
      created_at: "2025-01-01T00:00:00.000Z",
      expires_at: "2025-01-02T00:00:00.000Z",
      last_used_at: null,
      revoked_at: null,
      revoked_reason: null,
      rotated_at: null,
      replaced_by: null,
      status: "expired",
    },
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    if (url === "/api/v1/auth/me") {
      return new Response(JSON.stringify({ signed_in: true, user: { role: "reader" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/v1/api-keys" && method === "GET") {
      return new Response(JSON.stringify({ keys: rows }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url === "/api/v1/api-keys/key_active/revoke") {
      rows[0]!.status = "revoked";
      rows[0]!.revoked_at = "2026-12-28T00:00:00.000Z";
      return new Response(JSON.stringify({ key: { id: "key_active", status: "revoked" } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  }) as typeof fetch;
  try {
    const panel = apiKeysSection();
    dom.document.body.append(panel);
    for (let tries = 0; tries < 30; tries += 1) {
      if (panel.textContent.includes("Claude Desktop")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.match(panel.textContent, /lum_live_7f3a\.\.\./);
    assert.equal(panel.textContent.includes("lum_live_7f3a123456789abc_"), false);
    assert.ok(panel.textContent.includes("Expired"), "an expired key reads as expired");
    assert.ok(panel.textContent.includes("Active"), "an active key reads as active");

    const revoke = [...panel.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent.trim() === "Revoke",
    );
    assert.ok(revoke, "the row has a Revoke button");
    revoke.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(dom.document.body.textContent.includes("Revoke this API key?"), "the app dialog asks first");
    assert.equal(
      calls.some((call) => call.url.endsWith("/key_active/revoke")),
      false,
      "nothing is revoked before the answer",
    );
    const confirm = [...dom.document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (node) => node.textContent.trim() === "Revoke key",
    );
    assert.ok(confirm, "the dialog has a confirm button");
    confirm.click();
    for (let tries = 0; tries < 30; tries += 1) {
      if (calls.some((call) => call.url.endsWith("/key_active/revoke"))) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(
      calls.some((call) => call.url === "/api/v1/api-keys/key_active/revoke" && call.method === "POST"),
      "the key is revoked after the answer",
    );
    for (let tries = 0; tries < 30; tries += 1) {
      if (!panel.textContent.includes("Claude Desktop")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(panel.textContent.includes("Claude Desktop"), false, "the revoked key leaves the list");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
