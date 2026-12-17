// The Reading page renders the merged reading summary, the 30 day chart,
// the pace and the sentence about what counts. The old Stats page is gone.

import assert from "node:assert/strict";
import test from "node:test";

import { installFakeDom } from "./fake-dom.ts";

const dom = installFakeDom();

test("the Reading page shows the cards, the 30 day chart and what counts", async () => {
  dom.document.reset();
  const originalFetch = globalThis.fetch;
  const today = new Date();
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(
    today.getDate(),
  ).padStart(2, "0")}`;
  const start = new Date();
  const sessionStart = Math.floor(start.getTime() / 1000) - 600;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const address = String(input);
    if (address === "/api/v1/stats") {
      return new Response(
        JSON.stringify({
          days: [{ date: key, seconds: 38 * 60, pages: 24, books_finished: 1 }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (address === "/api/v1/shelf") {
      return new Response(JSON.stringify({}), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch ${address}`);
  }) as typeof fetch;
  try {
    const { readingPage } = await import("../src/pages/reading.ts");
    const { defaultSettings } = await import("../src/settings-defaults.ts");
    const { demoBooks } = await import("../src/demo.ts");
    const handlers = new Proxy({}, { get: () => () => undefined }) as never;
    const page = readingPage(
      {
        books: demoBooks(),
        collections: [],
        settings: defaultSettings(),
        appearance: {
          theme: "paper",
          name: "",
          shelf_path: "",
          storage: { mode: "database", place: "Neon Postgres", reason: null },
          storage_sentence: "Neon database, connected",
        },
        notice: null,
        folderOutcome: null,
      },
      handlers,
    );
    dom.document.body.append(page as never);
    for (let tries = 0; tries < 30; tries += 1) {
      if (page.textContent.includes("Last 30 days")) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(page.textContent.includes("Reading"));
    for (const label of [
      "Today",
      "This week",
      "This month",
      "Total",
      "Books finished",
      "In progress",
      "Pages turned",
      "Current streak",
      "Last 30 days",
      "Pace",
    ]) {
      assert.ok(page.textContent.includes(label), `Reading is missing ${label}`);
    }
    assert.ok(page.textContent.includes("38 min"));
    assert.ok(page.textContent.includes("whole seconds"));
    assert.ok(page.textContent.includes("every 30 seconds"));
    const root = page as unknown as {
      withClass(name: string): Array<{ title: string; style: { height: string } }>;
    };
    const bars = root.withClass("reading-day");
    assert.equal(bars.length, 30, "the chart has one bar for each of the last 30 days");
    assert.ok(bars.some((bar) => bar.style.height !== "2%"), "days with reading have taller bars");
    void sessionStart;
  } finally {
    globalThis.fetch = originalFetch;
  }
});
