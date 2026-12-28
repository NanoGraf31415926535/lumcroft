// The page fetch endpoint and its reader mode, tested on the real saved pages
// of the corpus. No network is used: the Worker's fetch is a stand-in that
// returns the saved HTML that the site served.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";

import worker, {
  buildDocument,
  parseBingHtml,
  parseMwmblResults,
  parseRssResults,
  parseWikipediaResults,
  relevantResults,
  searchKeyTerms,
  searchQueryOf,
} from "../src/index.ts";
import type { Env } from "../src/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const corpus = join(here, "..", "..", "..", "crates", "lumcroft-web", "tests", "corpus");
const realFetch = globalThis.fetch;

beforeEachFetch();
function beforeEachFetch(): void {
  // Each test sets the answer it needs; after every test the real fetch is back.
}
after(() => {
  globalThis.fetch = realFetch;
});

function normalize(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function page(folder: string): Promise<{ html: string; url: string; expect: Record<string, unknown> }> {
  const html = await readFile(join(corpus, folder, "page.html"), "utf8");
  const expect = JSON.parse(await readFile(join(corpus, folder, "expect.json"), "utf8")) as Record<string, unknown>;
  return { html, url: String(expect.url), expect };
}

function textOf(document: ReturnType<typeof buildDocument>): string {
  return document.chapters
    .flatMap((chapter) => chapter.blocks)
    .map((block) => {
      if (block.type === "list") {
        return block.items.map((item) => item.text).join(" ");
      }
      if (block.type === "image") {
        return block.alt ?? "";
      }
      if ("content" in block) {
        return block.content.text;
      }
      return "";
    })
    .join("\n");
}

const env = (): Env => ({
  PAGEFOLD_ALLOWED_ORIGIN: "",
} as Env);

test("five real sites give reader text, metadata and no menu items", async () => {
  const wanted: Array<[string, string, string | null, string | null]> = [
    ["01-news-bbc", "bbc.com", "Jaroslav Lukiv", "2026-12-12"],
    ["06-blog-jvns", "Julia Evans", "Julia Evans", "2024-02-16"],
    ["10-wiki-boilerplate", "en.wikipedia.org", null, null],
    ["11-docs-python", "Python documentation", null, null],
    ["14-gov-vehicle-tax", "GOV.UK", null, "2011-11-09"],
  ];
  for (const [folder, site, author, published] of wanted) {
    const { html, url, expect } = await page(folder);
    const document = buildDocument(html, new URL(url));
    assert.equal(document.reader_found, true, `${folder}: reader mode found the main text`);
    assert.equal(document.metadata.site, site, `${folder}: site`);
    if (author) {
      assert.equal(document.metadata.author, author, `${folder}: author`);
    }
    if (published) {
      assert.ok(
        (document.metadata.published ?? "").startsWith(published),
        `${folder}: date ${document.metadata.published ?? ""}`,
      );
    }
    const body = normalize(textOf(document));
    assert.ok(
      body.includes(normalize(String(expect.title))),
      `${folder}: title in the document`,
    );
    for (const phrase of (expect.must_contain as string[]) ?? []) {
      assert.ok(body.includes(normalize(phrase)), `${folder}: the article is missing ${phrase}`);
    }
    for (const phrase of (expect.must_not_contain as string[]) ?? []) {
      assert.ok(!body.includes(normalize(phrase)), `${folder}: menu or advert kept: ${phrase}`);
    }
  }
});

test("the news article keeps its own pictures and drops placeholders and icons", async () => {
  const { html, url } = await page("01-news-bbc");
  const document = buildDocument(html, new URL(url));
  const images = document.chapters
    .flatMap((chapter) => chapter.blocks)
    .filter((block) => block.type === "image");
  assert.ok(images.length > 0, "the article pictures are kept");
  for (const image of images) {
    if (image.type !== "image") {
      continue;
    }
    assert.match(image.src, /^https:\/\//);
    assert.ok(!/placeholder|logo|icon|1x1/i.test(image.src), `kept a chrome image: ${image.src}`);
  }
});

test("a page cover is a real picture from the page, never its author link", async () => {
  const { html, url } = await page("01-news-bbc");
  const document = buildDocument(html, new URL(url));
  assert.equal(
    document.metadata.cover?.src,
    "https://ichef.bbci.co.uk/news/1024/branded_news/3991/live/2af04c00-f64a-11f1-a177-cdd300155b36.jpg",
  );
  assert.equal(document.metadata.cover?.media_type, "image/jpeg");

  const social = buildDocument(
    '<!doctype html><html><head><title>BBC Story</title>' +
      '<meta property="og:site_name" content="BBC News">' +
      '<meta property="article:author" content="https://www.facebook.com/bbcnews">' +
      '<meta property="og:image" content="/images/story.jpg">' +
      '</head><body><main><article><h1>BBC Story</h1>' +
      '<p>This is a real article with enough words for the reader to find the main text of the page and keep it.</p>' +
      "</article></main></body></html>",
    new URL("https://www.bbc.co.uk/news/articles/real"),
  );
  assert.notEqual(social.metadata.author, "https://www.facebook.com/bbcnews");
  assert.equal(social.metadata.author, "BBC News");
  assert.equal(social.metadata.source.url, "https://www.bbc.co.uk/news/articles/real");
  assert.equal(social.metadata.cover?.src, "https://www.bbc.co.uk/images/story.jpg");

  const firstPicture = buildDocument(
    '<!doctype html><html><head><title>No shared picture</title></head>' +
    '<body><main><article><h1>No shared picture</h1>' +
    '<p>This is a real article with enough words for the reader to find the main text of the page and keep it.</p>' +
    '<img src="/photos/first.jpg" alt="The first picture">' +
    '</article></main></body></html>',
    new URL("https://example.com/story"),
  );
  assert.equal(firstPicture.metadata.cover?.src, "https://example.com/photos/first.jpg");
});

test("a plain page with no article element still gets its main text", async () => {
  const { html, url } = await page("14-gov-vehicle-tax");
  const document = buildDocument(html, new URL(url));
  assert.equal(document.reader_found, true);
  assert.match(normalize(textOf(document)), /use this service to tax your car/);
});

test("a page with no main text says so and carries the plain page for the fallback", async () => {
  const html =
    '<!doctype html><html><head><title>Sign in</title><meta property="og:site_name" content="Example"></head>' +
    '<body><nav><a href="/">Home</a></nav><div class="app-shell">Sign in to continue</div></body></html>';
  const document = buildDocument(html, new URL("https://example.com/sign-in"));
  assert.equal(document.reader_found, false);
  assert.equal(document.chapters.length, 0);
  assert.ok((document.plain ?? []).length > 0, "the plain page is there to show instead");
});

test("the endpoint returns the page as JSON for the browser screen", async () => {
  const { html, url } = await page("06-blog-jvns");
  globalThis.fetch = (async () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
  const answer = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent(url)}`),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  assert.equal(body.reader_found, true);
  assert.equal(body.metadata.title, "Popular git config options");
  assert.equal(body.metadata.author, "Julia Evans");
  assert.equal(body.metadata.site, "Julia Evans");
  assert.ok(body.chapters[0]?.blocks.length > 0);
});

test("the endpoint returns the plain page when no main text is found", async () => {
  const html =
    '<!doctype html><html><head><title>Sign in</title></head><body><nav>Home</nav><div>Sign in to continue</div></body></html>';
  globalThis.fetch = (async () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html" } })) as typeof fetch;
  const answer = await worker.fetch(
    new Request("https://worker.test/?url=https://example.com/sign-in"),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  assert.equal(body.reader_found, false);
  assert.equal(body.chapters.length, 0);
  assert.ok((body.plain ?? []).length > 0);
});

test("a failed fetch says why in one plain sentence", async () => {
  globalThis.fetch = (async () => new Response("missing", { status: 404 })) as typeof fetch;
  const answer = await worker.fetch(
    new Request("https://worker.test/?url=https://example.com/missing"),
    env(),
  );
  assert.equal(answer.status, 502);
  const words = (await answer.text()).trim();
  assert.match(words, /answered 404/);
  assert.doesNotMatch(words, /Error:|at /);
});

test("L4: page fetch has a per-visitor rate limit", async () => {
  const { html, url } = await page("06-blog-jvns");
  globalThis.fetch = (async () =>
    new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } })) as typeof fetch;
  const limited: Env = {
    PAGEFOLD_ALLOWED_ORIGIN: "",
    PAGE_RATE_PER_MINUTE: "1",
    PAGE_RATE_PER_HOUR: "100",
    PAGE_DAILY_CAP: "1000",
  };
  const request = () =>
    new Request(`https://worker.test/?url=${encodeURIComponent(url)}`, {
      headers: { "cf-connecting-ip": "203.0.113.91" },
    });
  const first = await worker.fetch(request(), limited);
  assert.equal(first.status, 200);
  const second = await worker.fetch(request(), limited);
  assert.equal(second.status, 429);
  assert.match(await second.text(), /Too many page fetches/);
});

test("Bing and other search engine addresses are search queries", () => {
  assert.equal(searchQueryOf(new URL("https://www.bing.com/search?q=How%20to")), "How to");
  assert.equal(searchQueryOf(new URL("https://bing.com/search?q=tea")), "tea");
  assert.equal(searchQueryOf(new URL("https://www.google.com/search?q=wind")), "wind");
  assert.equal(searchQueryOf(new URL("https://search.brave.com/search?q=fire")), "fire");
  assert.equal(searchQueryOf(new URL("https://www.bing.com/")), null);
  assert.equal(searchQueryOf(new URL("https://example.com/search?q=rain")), null);
});

test("a search address returns linked results instead of the JavaScript shell", async () => {
  const rss = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>` +
    `<item><title>How to boil an egg &amp; more</title>` +
    `<link>https://example.com/egg</link>` +
    `<description>Put the egg in hot water &lt;b&gt;gently&lt;/b&gt;.</description></item>` +
    `<item><title>Second result</title><link>https://example.org/second</link>` +
    `<description>Another useful page.</description></item>` +
    `</channel></rss>`;
  let asked = "";
  let headers: Headers | null = null;
  globalThis.fetch = (async (input, init) => {
    asked = String(input);
    headers = new Headers(init?.headers);
    return new Response(rss, { status: 200, headers: { "content-type": "text/xml" } });
  }) as typeof fetch;
  const search = "https://www.bing.com/search?q=How%20to";
  const answer = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent(search)}`),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  assert.equal(body.reader_found, true);
  assert.equal(body.metadata.source?.url, search);
  assert.equal(body.metadata.title, "Search results for How to");
  const blocks = body.chapters[0]?.blocks ?? [];
  assert.equal(blocks[0]?.type, "heading");
  const first = blocks[0];
  assert.equal(first?.type, "heading");
  if (first?.type !== "heading") return;
  assert.equal(first.content.text, "How to boil an egg & more");
  assert.equal(first.content.spans[0]?.style.kind, "link");
  assert.equal(first.content.spans[0]?.style.href, "https://example.com/egg");
  const second = blocks[1];
  assert.equal(second?.type, "paragraph");
  if (second?.type === "paragraph") {
    assert.equal(second.content.text, "Put the egg in hot water gently.");
  }
  assert.ok(asked.startsWith("https://www.bing.com/search?format=rss"), asked);
  assert.match(asked, /q=How%20to/);
  assert.match(headers?.get("user-agent") ?? "", /Mozilla\/5\.0/);
  assert.ok((body.plain ?? []).length === blocks.length);
});

test("the Bing HTML answer is read when the RSS answer gives no results", () => {
  const target = Buffer.from("https://example.com/story").toString("base64url");
  const link = `https://www.bing.com/ck/a?!&&p=abc&u=a1${target}&ntb=1`;
  const html = `<html><body><ol id="b_results"><li class="b_algo"><h2><a href="${link.replace(/&/g, "&amp;")}">A story</a></h2><p class="b_lineclamp2">A useful summary.</p></li></ol></body></html>`;
  const results = parseBingHtml(html);
  assert.deepEqual(results, [
    { title: "A story", url: "https://example.com/story", snippet: "A useful summary." },
  ]);
  assert.equal(parseRssResults("<rss><channel></channel></rss>").length, 0);
});

test("search results must hold the query words, so unrelated lists are dropped", () => {
  const terms = searchKeyTerms("how to cook a cookie");
  assert.deepEqual(terms, ["cook", "cookie"]);
  assert.deepEqual(searchKeyTerms("putins war"), ["putins", "war"]);
  const unrelated = [
    { title: "DUNE ORIGINAL 1984 FLEER TRADING CARD - eBay", url: "https://www.ebay.com/itm/1", snippet: "Paul and Stilgar watch the Fremen charge." },
    { title: "Cook Medical", url: "https://www.cookmedical.com/", snippet: "Medical devices for minimally invasive procedures." },
  ];
  assert.equal(relevantResults(unrelated, terms).length, 0);
  const cookie = [
    { title: "Best Cookie Recipes", url: "https://example.com/cookies", snippet: "How to cook cookies at home with butter." },
    { title: "Cookie", url: "https://en.wikipedia.org/wiki/Cookie", snippet: "Cookies are cooked at lower temperatures." },
    { title: "0 cookies - Cookie Clicker", url: "https://example.com/game", snippet: "Click the big cookie." },
  ];
  assert.deepEqual(relevantResults(cookie, terms).map((result) => result.url), [
    "https://example.com/cookies",
    "https://en.wikipedia.org/wiki/Cookie",
  ]);
});

test("a confused Bing answer falls back to a clean result list from the other sources", async () => {
  const unrelated = `<?xml version="1.0" encoding="utf-8" ?><rss version="2.0"><channel>` +
    `<item><title>DUNE ORIGINAL 1984 FLEER TRADING CARD - eBay</title>` +
    `<link>https://www.ebay.com/itm/1</link>` +
    `<description>Paul and Stilgar watch the Fremen charge.</description></item>` +
    `</channel></rss>`;
  const mwmbl = JSON.stringify([
    {
      url: "https://www.economist.com/leaders/putins-war",
      title: [{ value: "How " }, { value: "Putin's", is_bold: true }, { value: " war is wrecking Russia - The Economist" }],
      extract: [{ value: "A war that Vladimir Putin started and cannot stop." }],
    },
  ]);
  const wiki = JSON.stringify({
    query: {
      search: [
        { title: "Russo-Ukrainian war", snippet: "The <span class=\"searchmatch\">war</span> began in 2014 after Vladimir <span class=\"searchmatch\">Putin</span> ordered the invasion." },
      ],
    },
  });
  globalThis.fetch = (async (input) => {
    const url = String(input);
    if (url.includes("api.mwmbl.org")) {
      return new Response(mwmbl, { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.includes("wikipedia.org")) {
      return new Response(wiki, { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(unrelated, { status: 200, headers: { "content-type": "text/xml" } });
  }) as typeof fetch;
  const search = "https://www.bing.com/search?q=putins%20war";
  const answer = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent(search)}`),
    env(),
  );
  assert.equal(answer.status, 200);
  const body = (await answer.json()) as ReturnType<typeof buildDocument>;
  const titles = (body.chapters[0]?.blocks ?? [])
    .filter((block) => block.type === "heading")
    .map((block) => (block.type === "heading" ? block.content.text : ""));
  assert.ok(titles.some((title) => title.includes("Putin")), "a clean result is shown");
  assert.ok(!titles.some((title) => title.includes("DUNE")), "the unrelated result is gone");
  assert.ok(parseMwmblResults(mwmbl).length === 1);
  assert.equal(parseWikipediaResults(wiki)[0]?.url, "https://en.wikipedia.org/wiki/Russo-Ukrainian_war");
});

test("a search with no results answers one clear sentence", async () => {
  globalThis.fetch = (async () =>
    new Response("<html><title>No results</title></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as typeof fetch;
  const answer = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://www.bing.com/search?q=zzzz")}`),
    env(),
  );
  assert.equal(answer.status, 502);
  assert.match(await answer.text(), /did not return any results/);
});

test("a page request uses browser headers, and a bot check gets a clear answer", async () => {
  const seen: Headers[] = [];
  globalThis.fetch = (async (_input, init) => {
    seen.push(new Headers(init?.headers));
    return new Response(
      '<!doctype html><html><head><title>Example</title></head><body><main><article><h1>Example</h1><p>This is a real article with enough words for the reader to find the main text of the page and keep it.</p></article></main></body></html>',
      { status: 200, headers: { "content-type": "text/html" } },
    );
  }) as typeof fetch;
  const ok = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://en.wikipedia.org/wiki/Apple")}`),
    env(),
  );
  assert.equal(ok.status, 200);
  assert.match(seen[0]?.get("user-agent") ?? "", /Mozilla\/5\.0/);
  assert.match(seen[0]?.get("accept") ?? "", /text\/html/);
  assert.match(seen[0]?.get("accept-language") ?? "", /en/);

  globalThis.fetch = (async () =>
    new Response("<html><head><title>Just a moment...</title></head><body>cf-chl</body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    })) as typeof fetch;
  const blocked = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://example.com/blocked")}`),
    env(),
  );
  assert.equal(blocked.status, 502);
  assert.match(await blocked.text(), /blocked the page reader/);
});

test("a humanity check, a JavaScript shell and a 419 refusal give clear answers", async () => {
  globalThis.fetch = (async () =>
    new Response(
      "<html><head><title>Reddit - Prove your humanity</title></head><body><p>Prove your humanity</p></body></html>",
      { status: 200, headers: { "content-type": "text/html" } },
    )) as typeof fetch;
  const check = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://www.reddit.com/")}`),
    env(),
  );
  assert.equal(check.status, 502);
  assert.match(await check.text(), /blocked the page reader/);

  globalThis.fetch = (async () =>
    new Response(
      "<html><head><title>X. It is what is happening</title></head><body><main><h1>Happening now.</h1><p>Continue with phone</p><p>Sign in to X</p></main></body></html>",
      { status: 200, headers: { "content-type": "text/html" } },
    )) as typeof fetch;
  const shell = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://x.com/")}`),
    env(),
  );
  assert.equal(shell.status, 502);
  assert.match(await shell.text(), /needs JavaScript or a sign in/);

  globalThis.fetch = (async () =>
    new Response("blocked", { status: 419, headers: { "content-type": "text/html" } })) as typeof fetch;
  const refused = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("https://news.ycombinator.com/")}`),
    env(),
  );
  assert.equal(refused.status, 502);
  assert.match(await refused.text(), /does not allow Lumcroft/);
});

test("a wiki page loses its citation markers, edit links, boxes and back matter but keeps its data table", () => {
  const html =
    '<!doctype html><html><body><div class="mw-parser-output">' +
    '<table class="infobox"><tr><th>Infobox clutter</th></tr><tr><td>Infobox value</td></tr></table>' +
    '<p>Atoms are the basic particles of matter.<sup class="reference"><a href="#cite_note-1">[1]</a></sup> They join to form molecules.<sup class="reference">[2]</sup> The lead paragraph has enough words, and commas, to stay.</p>' +
    '<div class="mw-heading"><h2>History<span class="mw-editsection"><a href="?action=edit">Edit</a></span></h2></div>' +
    '<p>The history paragraph has enough words, and commas, to keep this section in the article text for the reader.</p>' +
    '<table class="wikitable"><tr><th>Name</th><th>Value</th></tr><tr><td>Hydrogen</td><td>1</td></tr></table>' +
    '<div class="navbox">Navbox clutter</div>' +
    '<div class="mw-heading"><h2>References</h2></div>' +
    '<ol class="references"><li>Reference clutter</li></ol>' +
    '<div class="mw-heading"><h2>External links</h2></div>' +
    '<ul><li><a href="https://example.com/">External link clutter</a></li></ul>' +
    '</div></body></html>';
  const document = buildDocument(html, new URL("https://en.wikipedia.org/wiki/Atom"));
  assert.equal(document.reader_found, true);
  const text = textOf(document);
  assert.match(text, /Atoms are the basic particles of matter\. They join to form molecules\./);
  assert.doesNotMatch(text, /\[1\]|\[2\]/);
  assert.doesNotMatch(text, /Infobox clutter|Infobox value/);
  assert.doesNotMatch(text, /Edit/);
  assert.doesNotMatch(text, /Navbox clutter/);
  assert.doesNotMatch(text, /Reference clutter/);
  assert.doesNotMatch(text, /External link clutter/);
  const headings = document.chapters[0]?.blocks.filter((block) => block.type === "heading") ?? [];
  assert.ok(!headings.some((block) => block.type === "heading" && /^(References|External links)$/i.test(block.content.text)));
  const tables = document.chapters[0]?.blocks.filter((block) => block.type === "table") ?? [];
  assert.equal(tables.length, 1);
  const table = tables[0];
  assert.equal(table?.type, "table");
  if (table?.type !== "table") return;
  assert.deepEqual(table.header.map((cell) => cell.text), ["Name", "Value"]);
  assert.deepEqual(table.rows[0]?.map((cell) => cell.text), ["Hydrogen", "1"]);
});

test("a page that is only a list of links is not an article", () => {
  const html =
    '<!doctype html><html><head><title>Search</title></head><body><main>' +
    '<ul><li><a href="https://example.com/a">One result page with a link</a></li>' +
    '<li><a href="https://example.com/b">Another result page with a link</a></li>' +
    '<li><a href="https://example.com/c">A third result page with a link</a></li></ul>' +
    '</main></body></html>';
  const document = buildDocument(html, new URL("https://example.com/search?q=test"));
  assert.equal(document.reader_found, false);
  assert.equal(document.chapters.length, 0);
  assert.ok((document.plain ?? []).length > 0);
});

test("IPv4-mapped IPv6 addresses in hex form are refused before any fetch", async () => {
  let calls = 0;
  globalThis.fetch = (async () => {
    calls += 1;
    return new Response("<html><body>ok</body></html>", {
      status: 200,
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch;
  for (const target of [
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[::ffff:c0a8:101]/",
    "http://[::ffff:0a00:0001]/",
    "http://[64:ff9b::7f00:1]/",
    "http://[ff02::1]/",
  ]) {
    const answer = await worker.fetch(
      new Request(`https://worker.test/?url=${encodeURIComponent(target)}`),
      env(),
    );
    assert.equal(answer.status, 403, `${target} is refused`);
  }
  assert.equal(calls, 0, "no refused address reaches the network");

  const allowed = await worker.fetch(
    new Request(`https://worker.test/?url=${encodeURIComponent("http://[2606:4700:4700::1111]/")}`),
    env(),
  );
  assert.equal(allowed.status, 200);
  assert.equal(calls, 1);
});
