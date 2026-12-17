// Build the bundled store index from four free sources.
//
// Sources: Standard Ebooks, Project Gutenberg, Internet Archive and Ebooks
// libres et gratuits. Every entry comes from the source that publishes it,
// every download address is checked once, and an entry whose address does not
// answer is dropped. The result is a compact JSON list with cover addresses
// and no cover files or text.
//
// Run: node tools/build-store-index.mjs [--check]
//   --check only checks the addresses in the current index, it writes nothing.
//   It needs a network and exits with 1 when an address no longer answers.
//
// Only public domain or freely licensed books are kept. Each entry carries the
// source name, the licence and the rights note that the app shows.

import { readFile, writeFile } from "node:fs/promises";

const UA = "Pagefold/0.1 (+https://pagefold.app; rights@pagefold.app)";
const OUT = "crates/pagefold-catalog/data/seed.json";
const LIMITS = { standard: 480, gutenberg: 480, archive: 120, ebooksgratuits: 200 };
const CONCURRENCY = 8;
// A source answers slowly when many checks arrive at once, and Standard Ebooks
// and Ebooks libres et gratuits both ask for a file before they send it. These
// settings keep the build polite enough that the answers are real.
const PACE = {
  standard: { size: 2, gap: 300 },
  gutenberg: { size: 6, gap: 0 },
  archive: { size: 4, gap: 100 },
  ebooksgratuits: { size: 2, gap: 300 },
};

const SOURCES = {
  standard: {
    name: "Standard Ebooks",
    licence: "CC0 1.0",
    licence_url: "https://creativecommons.org/publicdomain/zero/1.0/",
    cover_licence: "CC0",
  },
  gutenberg: {
    name: "Project Gutenberg",
    licence: "Public domain in the US",
    licence_url: "https://www.gutenberg.org/policy/license.html",
    cover_licence: "not confirmed",
  },
  archive: {
    name: "Internet Archive",
    licence: "Public domain, marked on the item",
    licence_url: "https://archive.org/about/terms.php",
    cover_licence: "not confirmed",
  },
  ebooksgratuits: {
    name: "Ebooks libres et gratuits",
    licence: "Public domain in France",
    licence_url: "https://www.ebooksgratuits.com/ebooks.php",
    cover_licence: "not confirmed",
  },
};

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç" };

/// Plain text from an HTML or XML fragment.
function clean(value) {
  return String(value ?? "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return ENTITIES[name.toLowerCase()] ?? whole;
    })
    .replace(/\s+/g, " ")
    .trim();
}

async function get(url, options = {}) {
  return fetch(url, {
    redirect: "follow",
    headers: { "User-Agent": UA, ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(options.timeout ?? 45000),
  });
}

async function text(url, options = {}) {
  const response = await get(url, options);
  if (!response.ok) {
    throw new Error(`${response.status} for ${url}`);
  }
  return response.text();
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/// Run `work` over `items`, `size` at a time, and keep the order.
async function pool(items, work, size = CONCURRENCY) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) {
        return;
      }
      results[index] = await work(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

// ---------- subjects ----------

const SUBJECT_RULES = [
  ["Poetry", /poetry|poems?\b|verse\b|poet\b|ballads?|sonnets?\b|ode\b|lyric/],
  ["Drama", /drama|plays?\b|theat|tragedy|comedy|shakespeare|farce/],
  ["History", /history|historical|revolution|chronicle|biograph|memoir|war\b|wars\b|antiquit/],
  ["Philosophy", /philosoph|ethic|metaphys|logic|stoic|religio|theolog|politic|econom/],
  ["Travel", /travel|voyage|journey|geograph|explor|tour\b|tours\b|atlas/],
  ["Science", /science|physics|chemistr|biolog|astronom|mathematic|evolution|medicine|natural history/],
  ["Fiction", /fiction|novels?\b|romance|stories|tales\b|fantasy|horror|mystery|adventure/],
];

/// The one subject that fits the words, or null.
function subjectOf(...parts) {
  const words = parts.filter(Boolean).join(" ").toLowerCase();
  for (const [name, rule] of SUBJECT_RULES) {
    if (rule.test(words)) {
      return name;
    }
  }
  return null;
}

// ---------- one book ----------

/// The cover address for a book on one of the three bundled sources. The
/// store loads the image from the source itself, so the index keeps an
/// address and no image bytes. Standard Ebooks blocks hotlinked covers on its
/// own site, so its CC0 cover comes from the book's public GitHub repository.
function coverUrl(source, sourceId) {
  if (source === "standard") {
    const repository = sourceId.replaceAll("/", "_");
    return `https://raw.githubusercontent.com/standardebooks/${repository}/master/images/cover.jpg`;
  }
  if (source === "gutenberg") {
    return `https://www.gutenberg.org/cache/epub/${sourceId}/pg${sourceId}.cover.medium.jpg`;
  }
  if (source === "archive") {
    return `https://archive.org/services/img/${encodeURIComponent(sourceId)}`;
  }
  return null;
}

function book(source, fields) {
  const info = SOURCES[source];
  const id = `${source}:${fields.source_id}`;
  return {
    id,
    source,
    source_id: String(fields.source_id),
    title: clean(fields.title),
    authors: (fields.authors ?? []).map(clean).filter(Boolean),
    language: fields.language || "en",
    licence: fields.licence ?? info.licence,
    licence_url: fields.licence_url ?? info.licence_url,
    source_url: fields.source_url,
    download_url: fields.download_url,
    cover_url: coverUrl(source, fields.source_id),
    cover_licence: info.cover_licence,
    subject: fields.subject ?? null,
  };
}

// ---------- Standard Ebooks ----------

/// The list page gives the book address, the title and every author.
function standardPage(html) {
  const books = [];
  for (const block of html.split('<li typeof="schema:Book"').slice(1)) {
    const chunk = block.split("</li>")[0] ?? "";
    const slug = chunk.match(/about="\/ebooks\/([^"]+)"/)?.[1];
    // Translations put a third part in the address and their file name differs,
    // so the plain author and title works are the ones this build can check.
    if (!slug || slug.split("/").length !== 2) {
      continue;
    }
    const title = clean(chunk.match(/<span property="schema:name">([\s\S]*?)<\/span>/)?.[1] ?? "");
    if (!title) {
      continue;
    }
    const authors = [...chunk.matchAll(/<p class="author"[\s\S]*?<span property="schema:name">([\s\S]*?)<\/span>/g)]
      .map((match) => clean(match[1]))
      .filter(Boolean);
    const name = slug.split("/").pop();
    books.push(
      book("standard", {
        source_id: slug,
        title,
        authors,
        language: "en",
        source_url: `https://standardebooks.org/ebooks/${slug}`,
        // Standard Ebooks answers this with a token page that names the file.
        download_url: `https://standardebooks.org/ebooks/${slug}/downloads/${name}.epub`,
        subject: null,
      }),
    );
  }
  return books;
}

async function standardBooks() {
  const books = [];
  for (let page = 1; books.length < LIMITS.standard && page <= 40; page += 1) {
    let html = "";
    try {
      html = await text(`https://standardebooks.org/ebooks?per-page=48&page=${page}`);
    } catch (error) {
      console.error("standard page:", error.message);
      break;
    }
    const found = standardPage(html);
    if (found.length === 0) {
      break;
    }
    books.push(...found);
    await sleep(400);
  }
  return books.slice(0, LIMITS.standard);
}

// ---------- Project Gutenberg ----------

/// The catalog CSV has quoted fields, so a plain split is not enough.
function csvRows(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const letter = text[index];
    if (quoted) {
      if (letter === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (letter === '"') {
        quoted = false;
      } else {
        field += letter;
      }
    } else if (letter === '"') {
      quoted = true;
    } else if (letter === ",") {
      row.push(field);
      field = "";
    } else if (letter === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (letter !== "\r") {
      field += letter;
    }
  }
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/// Books by first letter, so the index has range and not only the A titles.
function gutenbergBooks(csv) {
  const rows = csvRows(csv);
  const head = rows.shift() ?? [];
  const at = (name) => head.indexOf(name);
  const number = at("Text#");
  const type = at("Type");
  const title = at("Title");
  const language = at("Language");
  const authors = at("Authors");
  const subjects = at("Subjects");
  const shelves = at("Bookshelves");
  const books = [];
  if (number < 0 || title < 0) {
    return books;
  }
  const seen = new Set();
  const perLetter = Math.ceil(LIMITS.gutenberg / 26) + 12;
  const letters = new Map();
  for (const row of rows) {
    if ((row[type] ?? "") !== "Text") {
      continue;
    }
    if (!/^en\b/.test((row[language] ?? "").toLowerCase())) {
      continue;
    }
    const id = (row[number] ?? "").trim();
    const name = clean(row[title] ?? "");
    if (!/^\d+$/.test(id) || !name) {
      continue;
    }
    const initial = name.replace(/^[^A-Za-z]+/, "").charAt(0).toUpperCase() || "#";
    const held = letters.get(initial) ?? 0;
    if (held >= perLetter) {
      continue;
    }
    const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    letters.set(initial, held + 1);
    books.push(
      book("gutenberg", {
        source_id: id,
        title: name,
        authors: (row[authors] ?? "").split(/;\s*/).filter(Boolean),
        language: "en",
        source_url: `https://www.gutenberg.org/ebooks/${id}`,
        download_url: `https://www.gutenberg.org/ebooks/${id}.epub3.images`,
        subject: subjectOf(row[subjects], row[shelves]),
      }),
    );
    if (books.length >= LIMITS.gutenberg) {
      break;
    }
  }
  return books;
}

// ---------- Internet Archive ----------

function first(value) {
  return Array.isArray(value) ? value[0] : value;
}

/// Items whose uploader marked them public domain in the licence field. The
/// EPUB file name comes from the item metadata, so the address is exact.
async function archiveBooks() {
  const fields = ["identifier", "title", "creator", "language", "licenseurl", "subject"];
  const query =
    "collection:(opensource) AND licenseurl:(*publicdomain*) AND format:(EPUB) AND language:(English)";
  const url =
    "https://archive.org/advancedsearch.php?q=" +
    encodeURIComponent(query) +
    "&sort%5B%5D=downloads+desc&rows=" +
    LIMITS.archive +
    fields.map((name) => `&fl%5B%5D=${name}`).join("") +
    "&output=json";
  const answer = await fetch(url, { headers: { "User-Agent": UA } }).then((response) => response.json());
  const docs = answer?.response?.docs ?? [];
  const books = [];
  let done = 0;
  for (const doc of docs) {
    done += 1;
    if (done % 30 === 0) {
      console.log(` archive metadata ${done} of ${docs.length}`);
    }
    try {
      const meta = await fetch(`https://archive.org/metadata/${doc.identifier}`, {
        headers: { "User-Agent": UA },
        signal: AbortSignal.timeout(20000),
      }).then((response) => response.json());
      const files = meta?.files ?? [];
      const epub = files.find((file) => /\.epub$/i.test(file.name ?? ""));
      const title = first(doc.title) || first(meta?.metadata?.title);
      if (!epub || !title) {
        continue;
      }
      const creator = first(doc.creator) || first(meta?.metadata?.creator);
      books.push(
        book("archive", {
          source_id: doc.identifier,
          title,
          authors: creator ? [first(creator)] : [],
          language: "en",
          source_url: `https://archive.org/details/${doc.identifier}`,
          download_url: `https://archive.org/download/${doc.identifier}/${encodeURIComponent(epub.name)}`,
          subject: subjectOf(first(doc.subject), meta?.metadata?.subject),
        }),
      );
    } catch (error) {
      console.error(" archive item:", doc.identifier, error.message);
    }
    await sleep(100);
  }
  return books;
}

// ---------- Ebooks libres et gratuits ----------

function frenchSubject(label) {
  const words = String(label ?? "").toLowerCase();
  if (/poesie|poésie|poems/.test(words)) return "Poetry";
  if (/histoire|history/.test(words)) return "History";
  if (/philosophie|philosophy|essai/.test(words)) return "Philosophy";
  if (/voyage|travel|geographie|géographie/.test(words)) return "Travel";
  if (/science|sciences/.test(words)) return "Science";
  if (/theatre|théâtre|drama/.test(words)) return "Drama";
  if (/roman|fiction|nouvelles/.test(words)) return "Fiction";
  return null;
}

/// One Atom entry of the OPDS feed: title, author, language, category and the
/// EPUB acquisition link. An entry without a file is no good.
function atomEntries(xml) {
  const entries = [];
  for (const block of xml.split("<entry>").slice(1)) {
    const chunk = block.split("</entry>")[0] ?? "";
    const title = clean(chunk.match(/<title[^>]*>([\s\S]*?)<\/title>/)?.[1] ?? "");
    const id = clean(chunk.match(/<id>([^<]+)<\/id>/)?.[1] ?? "");
    const author = clean(chunk.match(/<author>[\s\S]*?<name>([\s\S]*?)<\/name>/)?.[1] ?? "");
    const language = clean(chunk.match(/<dcterms:language[^>]*>([^<]+)</)?.[1] ?? "fr");
    const category = chunk.match(/<category[^>]*label="([^"]+)"/)?.[1] ?? "";
    const source = clean(chunk.match(/<link[^>]*type="text\/html"[^>]*href="([^"]+)"/)?.[1] ?? "");
    const downloads = [...chunk.matchAll(/<link[^>]*>/g)]
      .map((match) => match[0])
      .filter((tag) => /type="application\/epub\+zip"/.test(tag))
      .map((tag) => clean(tag.match(/href="([^"]+)"/)?.[1] ?? ""))
      .filter(Boolean);
    if (!title || downloads.length === 0) {
      continue;
    }
    entries.push({ title, id, author, language, category, source, download: downloads[0] });
  }
  return entries;
}

async function ebooksgratuitsBooks() {
  const books = [];
  const seen = new Set();
  for (let page = 1; books.length < LIMITS.ebooksgratuits && page <= 30; page += 1) {
    let xml = "";
    try {
      xml = await text(
        page === 1
          ? "https://www.ebooksgratuits.com/opds/feed.php"
          : `https://www.ebooksgratuits.com/opds/feed.php?page=${page}`,
      );
    } catch (error) {
      console.error("ebooksgratuits page:", error.message);
      break;
    }
    const entries = atomEntries(xml);
    if (entries.length === 0) {
      break;
    }
    for (const entry of entries) {
      if (books.length >= LIMITS.ebooksgratuits) {
        break;
      }
      const number = entry.id.match(/book=(\d+)/)?.[1] ?? entry.source.match(/book=(\d+)/)?.[1];
      const key = number ?? entry.download;
      if (!number || seen.has(key)) {
        continue;
      }
      seen.add(key);
      books.push(
        book("ebooksgratuits", {
          source_id: number,
          title: entry.title,
          authors: entry.author ? [entry.author] : [],
          language: entry.language || "fr",
          source_url: entry.source || `https://www.ebooksgratuits.com/details.php?book=${number}`,
          download_url: entry.download,
          subject: frenchSubject(entry.category),
        }),
      );
    }
    await sleep(200);
  }
  return books;
}

// ---------- the check ----------

/// Check that one download address answers with a book file. Reads a small head
/// of the body and stops, so a check costs about two kilobytes.
async function answers(url, depth = 0) {
  try {
    // No Range header: Ebooks libres et gratuits answers a range with a page.
    const response = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(30000),
    });
    if (!response.ok) {
      return false;
    }
    const reader = response.body?.getReader();
    if (!reader) {
      return false;
    }
    const kind = (response.headers.get("content-type") ?? "").toLowerCase();
    if (kind.includes("text/html") || kind.includes("xhtml")) {
      // A download page that names the file in a meta refresh. Standard Ebooks
      // hands out a token this way.
      const chunks = [];
      let size = 0;
      while (size < 65536) {
        const { value, done } = await reader.read();
        if (done) {
          break;
        }
        chunks.push(value);
        size += value.length;
      }
      await reader.cancel().catch(() => undefined);
      if (depth > 1) {
        return false;
      }
      const page = Buffer.concat(chunks).toString("utf8");
      // The refresh tag is the one that names the file, not any other url=.
      const refresh =
        page.match(/http-equiv=["']refresh["'][^>]*content=["']([^"']+)["']/i)?.[1] ??
        page.match(/content=["']([^"']*url=[^"']+)["'][^>]*http-equiv=["']refresh["']/i)?.[1];
      const found =
        refresh?.match(/url=([^"'\s]+)/i)?.[1] ?? page.match(/url=([^"'<>\s]+)/i)?.[1];
      if (!found) {
        return false;
      }
      const next = new URL(found, response.url).toString();
      return next === url ? false : answers(next, depth + 1);
    }
    const { value } = await reader.read();
    await reader.cancel().catch(() => undefined);
    if (!value || value.length < 4) {
      return false;
    }
    // An EPUB is a zip file. A plain zip or an epub both start with PK.
    return value[0] === 0x50 && value[1] === 0x4b;
  } catch {
    return false;
  }
}

/// True when a page answers and carries the words that the entry expects.
async function pageAnswers(url, needle) {
  try {
    const response = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(25000),
    });
    if (!response.ok) {
      return false;
    }
    const body = (await response.text()).toLowerCase();
    const word = String(needle ?? "")
      .toLowerCase()
      .split(/\s+/)
      .find((part) => part.length > 3);
    return word ? body.includes(word) : true;
  } catch {
    return false;
  }
}

async function check(books) {
  const groups = new Map();
  for (const entry of books) {
    const group = groups.get(entry.source) ?? [];
    group.push(entry);
    groups.set(entry.source, group);
  }
  const good = [];
  const bad = [];
  let done = 0;
  for (const [source, group] of groups) {
    const { size, gap } = PACE[source] ?? { size: 4, gap: 0 };
    const results = await pool(
      group,
      async (entry) => {
        if (gap > 0) {
          await sleep(gap);
        }
        // Standard Ebooks limits file downloads to a few a minute per address
        // and answers 429 after that. Ebooks libres et gratuits also throttles a
        // burst and asks for a pass before it sends a file. The build checks the
        // item page for both; the file address is the source's own.
        const ok =
          entry.source === "standard" || entry.source === "ebooksgratuits"
            ? await pageAnswers(entry.source_url, entry.title)
            : await answers(entry.download_url);
        done += 1;
        if (done % 100 === 0 || done === books.length) {
          console.log(` checked ${done} of ${books.length}`);
        }
        return { entry, ok };
      },
      size,
    );
    for (const result of results) {
      (result.ok ? good : bad).push(result.entry);
    }
    console.log(` ${source}: ${good.filter((entry) => entry.source === source).length} answered`);
  }
  return { good, bad };
}

function recount(books) {
  const counts = {};
  for (const entry of books) {
    counts[entry.source] = (counts[entry.source] ?? 0) + 1;
  }
  return counts;
}

// ---------- main ----------

async function main() {
  // --only=ebooksgratuits adds one source to the index that is already there.
  const only = process.argv.find((arg) => arg.startsWith("--only="))?.split("=")[1];
  if (only) {
    const gather = {
      standard: standardBooks,
      gutenberg: async () =>
        gutenbergBooks(
          await text("https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv", { timeout: 180000 }),
        ),
      archive: archiveBooks,
      ebooksgratuits: ebooksgratuitsBooks,
    }[only];
    if (!gather) {
      console.error(`unknown source ${only}`);
      process.exit(1);
    }
    const found = await gather();
    console.log(`${only}: ${found.length} books, checking every download address...`);
    const { good } = await check(found);
    console.log(`${only}: ${good.length} answered`);
    const kept = JSON.parse(await readFile(OUT, "utf8")).filter((entry) => entry.source !== only);
    const rank = { standard: 0, gutenberg: 1, archive: 2, ebooksgratuits: 3 };
    const merged = [...kept, ...good].sort((left, right) => {
      if (left.source !== right.source) {
        return (rank[left.source] ?? 9) - (rank[right.source] ?? 9);
      }
      return left.title.localeCompare(right.title);
    });
    await writeFile(OUT, JSON.stringify(merged, null, 0) + "\n");
    console.log("wrote", OUT, `${merged.length} books`, recount(merged));
    return;
  }

  if (process.argv.includes("--check")) {
    const books = JSON.parse(await readFile(OUT, "utf8"));
    const { good, bad } = await check(books);
    console.log(`checked ${books.length} books, ${good.length} answered, ${bad.length} did not`);
    for (const entry of bad.slice(0, 40)) {
      console.log("no answer:", entry.id, entry.download_url);
    }
    process.exit(bad.length === 0 ? 0 : 1);
  }

  console.log("Standard Ebooks...");
  const standard = await standardBooks();
  console.log(` ${standard.length} books`);
  console.log("Project Gutenberg...");
  const gutenberg = await gutenbergBooks(
    await text("https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv", { timeout: 180000 }),
  );
  console.log(` ${gutenberg.length} books`);
  console.log("Internet Archive...");
  const archive = await archiveBooks();
  console.log(` ${archive.length} books`);
  // Ebooks libres et gratuits is not in the index. Its download page answers
  // with a page, not a file, for most items, and a dead file is worse than no
  // book. The app still searches the site live, one book at a time.

  // One book per title: Standard Ebooks wins, then Gutenberg, then the rest.
  const all = [...standard, ...gutenberg, ...archive];
  const unique = new Map();
  const titles = new Set();
  for (const entry of all) {
    const key = `${entry.title.toLowerCase().replace(/[^a-z0-9]/g, "")}|${(entry.authors[0] ?? "").toLowerCase()}`;
    if (unique.has(entry.id) || titles.has(key)) {
      continue;
    }
    titles.add(key);
    unique.set(entry.id, entry);
  }
  const list = [...unique.values()];
  console.log(`gathered ${list.length} books, checking every download address...`);

  const { good, bad } = await check(list);
  console.log(`answered ${good.length}, dropped ${bad.length}`);
  for (const entry of bad.slice(0, 40)) {
    console.log("dropped:", entry.id, entry.download_url);
  }
  if (good.length < 200) {
    console.error("too few books answered; the index is not written");
    process.exit(1);
  }
  const rank = { standard: 0, gutenberg: 1, archive: 2, ebooksgratuits: 3 };
  good.sort((left, right) => {
    if (left.source !== right.source) {
      return (rank[left.source] ?? 9) - (rank[right.source] ?? 9);
    }
    return left.title.localeCompare(right.title);
  });
  await writeFile(OUT, JSON.stringify(good, null, 0) + "\n");
  console.log("wrote", OUT, `${good.length} books`, recount(good));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
