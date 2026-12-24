# Free Books Store for Lumcroft

Research note for a Store section in Lumcroft, a reader app for iOS, Android, Windows and macOS.

Checked on 12 December 2026. All links below point to the source used. Where a fact could not be checked on an official page, the text says "not confirmed".

Scope: free, open and legal books only. The store lets the user add a book to the library with one tap. This note covers the catalogs, the cache and display rules, the smallest working design, the legal rules and quality control.

## 1. Catalog comparison

Short answer: only four of the eight catalogs are a real book source for this app today. Standard Ebooks and Project Gutenberg are the strong two. Internet Archive and Wikisource can follow. Open Library is a metadata layer, not a book source. Wikibooks and LibreTexts carry licences that do not fit a simple store. Feedbooks is closed.

| Catalog | Rough size | Formats | API or bulk feed | Direct fetch by the app | Text licence |
| --- | --- | --- | --- | --- | --- |
| Project Gutenberg | 79,824 ebooks | EPUB3, EPUB without images, Kindle, HTML, plain text, some PDF, some audio | Yes: XML/RDF daily, CSV weekly, MARC weekly, OPDS | Yes, but only via a mirror or your own copy, not from the main site | Public domain in the US, plus the Project Gutenberg trademark licence |
| Standard Ebooks | About 1,500 ebooks | EPUB (compatible, advanced, Kobo), AZW3, HTML | No public API. OPDS and bulk downloads are for patrons only | Yes, one EPUB per book page, per user action | CC0 1.0 for the whole file, including cover and markup |
| Open Library | 20 million editions, 6 million authors | JSON metadata, scans and borrowable books via Internet Archive | Yes: search, works, editions, covers, monthly dumps | Metadata yes, books rarely; low volume only | No new rights asserted; rights may exist in the records |
| Internet Archive | Over 20 million free books and texts, 2.3 million borrowable | PDF, EPUB, plain text, DjVu, JP2 scans | Yes: advanced search, item metadata, item files | Yes, item by item | Per item; uploader declares, the Archive does not guarantee |
| Wikibooks | 3,292 books on English Wikibooks, over 420,000 pages in 120+ languages | HTML, wikitext, PDF export | Yes: MediaWiki API, monthly dumps | Yes, but the app must build the ebook | CC BY-SA 4.0 plus GFDL |
| Wikisource | 644,857 texts in English, over 9 million pages in 80+ languages | HTML, wikitext, EPUB and PDF via WSexport | Yes: MediaWiki API, monthly dumps | Yes, per page | Source text public domain or free; wiki work CC BY-SA 4.0 |
| LibreTexts | Over 2,000 textbooks, also claims 4,000+ published books | HTML, PDF, Common Cartridge, print files | None found, not confirmed | Yes, per book download | Per book and per page, often CC BY-NC-SA 4.0 |
| Feedbooks public domain | Closed in 2024 | None today | None | No | No current licence for the old catalog |

### Details and terms

**Project Gutenberg**

- Size: "a library of 79,824 free eBooks" on the home page, https://www.gutenberg.org/
- Formats: plain text and HTML are the master formats, EPUB and Kindle files are generated. See https://www.gutenberg.org/help/file_formats.html and https://www.gutenberg.org/help/bibliographic_record.html
- Machine access: catalog in XML/RDF, CSV and MARC, plus an OPDS feed. See https://www.gutenberg.org/ebooks/offline_catalogs.html
- The CSV is 21,290,329 bytes and was last changed on 8 November 2026, checked with a HEAD request on 12 December 2026. The same page links the file: https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv
- Direct fetch: no for files on the main site. "When linking to a Project Gutenberg item, link to the main landing page... Do not link to specific files." Large scale deep linking to files is not allowed. See https://www.gutenberg.org/policy/terms_of_use.html
- Automated downloads must come from a mirror: https://www.gutenberg.org/policy/robot_access.html and https://www.gutenberg.org/MIRRORS.ALL
- Licence: the text is not restricted by US copyright. The ebook as a whole also carries the Project Gutenberg name and licence. If you strip the name and licence text, the text is free of US restrictions. See https://www.gutenberg.org/policy/license.html
- Terms: the site is for humans. Automated tools get an IP block. Every OPDS app must send a User-Agent with a contact address, make no more requests than a browser user, and request only one page of search results at a time. See https://www.gutenberg.org/policy/terms_of_use.html
- Attribution: if the app uses the name "Project Gutenberg", it must distribute verbatim copies, must not charge for them without a royalty, and must show the licence sentence with a link to the full terms. If it strips the name, no attribution is required. See https://www.gutenberg.org/policy/license.html
- Catalog metadata: "The catalog data are granted to the public domain." See https://www.gutenberg.org/policy/robot_access.html
- Covers: cover files exist for many books, for example https://www.gutenberg.org/cache/epub/11/pg11.cover.medium.jpg returns 200. There is no separate licence statement for these images, so their reuse terms are not confirmed.
- Watch out: some ebooks are still in copyright and included with permission. The catalogue marks them, but the license page warns that the catalogue is sometimes wrong.

**Standard Ebooks**

- Size: the catalogue shows 130 pages with about 12 entries each, so about 1,500 ebooks. Counted on https://standardebooks.org/ebooks on 12 December 2026.
- Formats: compatible EPUB, advanced EPUB, Kobo EPUB, AZW3, and HTML in the browser. Example: https://standardebooks.org/ebooks/jane-austen/pride-and-prejudice
- API: no public API page exists. The OPDS feed is at https://standardebooks.org/feeds/opds but access is a Patrons Circle benefit. Only the new releases Atom feed is open. See https://standardebooks.org/feeds
- Bulk downloads: also patron only. See https://standardebooks.org/bulk-downloads
- Direct fetch: yes per book. Each book page offers direct EPUB links with no login. The ebooks are CC0. The robots file blocks the download path only for named SEO and AI crawlers, not for general clients: https://standardebooks.org/robots.txt
- Licence: "Standard Ebooks dedicates the entirety of each of our ebook files, including markup, cover art, and everything in between, to the public domain." See https://standardebooks.org/about and https://standardebooks.org/about/standard-ebooks-and-the-public-domain
- Site footer: content produced by Standard Ebooks is dedicated to the public domain via CC0 1.0. See https://standardebooks.org/
- Terms of use: no separate terms page was found. The site asks for donations and gates bulk access. That is a policy signal, not a licence limit. Not confirmed.
- Attribution: none required under CC0. A credit and a link are good practice and keep the welcome.
- Caveat: the books are public domain in the United States. The book page says they may still be under copyright in other countries.
- Watch out: the catalogue is small and grows slowly. Do not present the patron feeds as a free public API.

**Open Library**

- Size: "over 20 million editions and some 6 million authors". See https://openlibrary.org/data
- Formats: metadata only. Readable books are Internet Archive scans. In copyright books are lending only. See https://archive.org/details/texts
- API: search, works, editions, ISBN and covers. See https://openlibrary.org/developers/api and https://openlibrary.org/dev/docs/api/search
- Bulk: monthly dumps, editions dump about 9.2 GB. See https://openlibrary.org/developers/dumps
- Direct fetch: metadata yes. The API guidelines say the APIs are "not intended to serve as a data backend for third-party services" and not for bulk or high traffic. They ask for a User-Agent with an email, caching, and no HTML scraping. Violations may be blocked. See https://openlibrary.org/developers/api
- Licence: "The Internet Archive does not assert any new copyright or other proprietary rights over any of the material in the Open Library database." They warn that rights issues may exist. See https://openlibrary.org/developers/licensing
- Terms: the Internet Archive terms apply, including use at your own risk. See https://archive.org/about/terms.php
- Attribution: a courtesy link to the Open Library record is requested on each book page or in the About page. See https://openlibrary.org/dev/docs/api/covers
- Useful fields for filtering: `public_scan_b` and `ebook_access`, where `public` means a freely readable scan. See https://openlibrary.org/dev/docs/api/search
- Traps: most records are not books you can ship. Many point to borrowable or in copyright items. The catalogue also mixes editions and languages.

**Internet Archive**

- Size: "over 20,000,000 freely downloadable books and texts", plus 2.3 million borrowable modern ebooks. See https://archive.org/details/texts
- Formats: PDF, EPUB, plain text, DjVu, JP2 page images, and audio for some items.
- API: advanced search returns JSON, XML or CSV, https://archive.org/advancedsearch.php. Item metadata is at https://archive.org/metadata/{identifier}, documented at https://archive.org/developers/md-read.html. Files download from https://archive.org/download/{identifier}/{file}
- Direct fetch: yes, item by item.
- Licence: per item. The uploader may set a Creative Commons licence, shown on the item page. The Archive "does not make guarantees as to the copyright status of items". See https://help.archive.org/help/rights
- Terms: access is granted for scholarship and research, use is at your own risk, and you must not infringe copyright. See https://archive.org/about/terms.php
- Attribution: no single rule. Follow the item licence and rights field. A general attribution rule is not confirmed.
- Traps: rights are mixed, OCR quality varies a lot, and some items carry legal risk. The Archive's lending programme was the subject of major publisher litigation, which makes any use of its in copyright items unsafe for a store.
- Covers: item thumbnails come from the item image service, for example https://archive.org/services/img/{identifier}. Many are scans of publisher covers with unknown rights, so cover reuse is not confirmed.

**Wikibooks**

- Size: "3,292 books with 99,253 pages" on English Wikibooks, https://en.wikibooks.org/. Over 420,000 pages in 120+ languages, counted from Wikimedia snapshots: https://enterprise.wikimedia.com/project-data
- Formats: HTML and wikitext. PDF export exists, but there is no EPUB on the site. See https://en.wikibooks.org/wiki/Help:Database_download
- API: MediaWiki API and monthly dumps. See https://dumps.wikimedia.org/ and https://meta.wikimedia.org/wiki/Data_dumps
- Direct fetch: yes, but the app must assemble chapters into an EPUB. That is real work per book.
- Licence: "Most of Wikibooks' text is dual licensed under CC BY-SA 4.0 and the GFDL." See https://en.wikibooks.org/wiki/Wikibooks:Copyrights
- Terms: Wikimedia Terms of Use and the User-Agent policy apply. Requests without a descriptive User-Agent with contact information may get HTTP 403. See https://foundation.wikimedia.org/wiki/Policy:User-Agent_policy and https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use/en
- Attribution: credit the authors by a link to the page or a list of authors, include a CC BY-SA notice with a link to the licence, licence any changes under CC BY-SA, and state that changes were made. See https://en.wikibooks.org/wiki/Wikibooks:Copyrights
- Traps: one book is many pages, so a book entry is not a page. Images may be under other licences or fair use. Covers are mostly absent.

**Wikisource**

- Size: "644,857 texts in English", https://en.wikisource.org/wiki/Main_Page. Over 9.1 million pages in 80+ language editions, https://enterprise.wikimedia.com/project-data/wikisource-api
- Formats: HTML and wikitext. EPUB, PDF, MOBI and RTF export is offered through WSexport, https://wsexport.toolforge.org/, linked from the Wikisource main page.
- API: MediaWiki API and monthly dumps. Same User-Agent policy.
- Direct fetch: yes, one page at a time. WSexport is a separate Toolforge service; its own limits are not confirmed.
- Licence: the source works must be public domain or free. "Unless otherwise noted, all user contributions to Wikisource are released under CC BY-SA 4.0" and the GFDL. See https://en.wikisource.org/wiki/Wikisource:Copyright_policy
- Terms: Wikimedia Terms of Use. See https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use/en
- Attribution: follow CC BY-SA for the page, credit the author of the work, link the source page, and state changes.
- Traps: text quality is uneven, many texts are partial, and page structure is not a book structure. Covers are rare, and scan images have per file licences.

**LibreTexts**

- Size: "over 2,000 textbooks" in 17 libraries, and on the same page "4,000+ published OER books". See https://libretexts.org/about-us
- Formats: HTML, PDF download, Common Cartridge for LMS import, print files. Described in the LibreTexts Academy material: https://academy.libretexts.org/slides/slide/2-4-the-commons-one-catalog-many-ways-out-109
- API: no public API or bulk feed was found. Not confirmed.
- Direct fetch: downloads are allowed "consistent with the licensing of the material". See https://libretexts.org/terms-of-service
- Licence: per book and per page. "LibreTexts only includes materials that are covered by open copyrights including Creative Commons, Public Domain, GNU GPL and similar." Many books use CC BY-NC-SA 4.0. See https://libretexts.org/terms-of-service and https://academy.libretexts.org/slides/slide/1-4-oer-licensing-primer-195
- Attribution: per licence. Author, licence name, licence link and source link are required in practice.
- Traps: the NC term blocks any commercial use, which includes ads or a paid tier. Licences differ per page inside one book. The book may change at any time, so an offline copy is a snapshot, not an edition.

**Feedbooks public domain**

- Status: closed. The old OPDS URL https://feedbooks.com/catalog.atom redirects to https://www.feedbooks.com/, and the site now answers with a bot challenge or the Cantook store. Checked on 12 December 2026.
- The domain is now a paid store for licensed books, under the Cantook name. See https://market.feedbooks.com/ and the terms at https://market.feedbooks.com/termsofuse
- No public domain catalogue, no API and no bulk feed remain.
- There are unofficial backups of the old catalog, for example https://github.com/ManuelFte/Feedbooks-public-domain-books. A backup is not a rights source, and the books inside still need their own rights check.
- Verdict: do not use.

## 2. Caching metadata and covers inside the app

| Catalog | Cache metadata | Cache and show covers | What to display next to a book |
| --- | --- | --- | --- |
| Project Gutenberg | Yes, the catalog data is public domain | Store locally and show; the cover image licence itself is not confirmed | Title, author, "Project Gutenberg", link to the ebook landing page, the Project Gutenberg licence sentence |
| Standard Ebooks | Yes, CC0 | Yes, CC0 | Title, author, "Standard Ebooks", link to the book page, "Public domain (CC0)", US public domain note |
| Open Library | Yes, with rate limits and a User-Agent | Use the covers.openlibrary.org URL or bulk dumps, do not crawl; a courtesy link is requested | Title, author, link to the Open Library record, rights note if the scan is not public |
| Internet Archive | Yes | Thumbnails only; rights unknown for most covers, so treat as not confirmed | Title, author or creator, link to the item, the item rights or licence, "Internet Archive" |
| Wikibooks | Yes, under CC BY-SA | Rare; check each file licence | Title, link to the book page for author credit, CC BY-SA 4.0 notice and licence link, "changed" note |
| Wikisource | Yes | Rare; check each file licence | Title, author, link to the source page, CC BY-SA 4.0 notice, "changed" note |
| LibreTexts | Yes, per the book licence | Not confirmed | Title, authors, exact licence and link, source link |
| Feedbooks | Nothing to cache | Nothing | Nothing |

Rules that follow from this table:

1. Cache is a copy, not a relicense. A cached cover does not become the app's property.
2. Keep the source link and licence fields in the same record as the file. Do not store a book without them.
3. Show the licence and the source on the book page before download, and again in the library.
4. Do not show a cover from Open Library or Internet Archive without the source link. Those covers are often publisher artwork.
5. Standard Ebooks is the only catalog where the cover, the metadata and the text all carry the same clear CC0 statement. That is a strong reason to start there.

## 3. Smallest version that works

### Which catalogs first

Ship two: Standard Ebooks and Project Gutenberg.

- Standard Ebooks gives clean EPUB files, CC0 covers and unambiguous reuse rights. It proves the "one tap to library" flow with almost no legal work. The catalogue is small, about 1,500 books, which is enough for a first Store.
- Project Gutenberg gives range: about 80,000 books in many languages. The catalog is public domain and comes as a single CSV, so search can run on the device.

Do not start with Open Library. It is a metadata catalogue, not a book source, and its API guidelines forbid use as a backend for a third party service. Do not start with Internet Archive. Its rights are per item and it carries more legal noise.

### Fields for a book entry

A book entry is a small record. Keep it stable and versioned.

| Field | Example | Why |
| --- | --- | --- |
| `id` | `gutenberg:11` | One key across sources |
| `source` | `gutenberg` | Drives rules, labels, takedown |
| `sourceId` | `11` | Needed to build links |
| `title` | `The Wonderful Wizard of Oz` | Display and search |
| `authors` | `["L. Frank Baum"]` | Display and search |
| `language` | `en` | Filter, sort, spelling |
| `licence` | `Public domain in the US` | Must be shown |
| `licenceUrl` | link to the licence text | Proof and detail |
| `sourceUrl` | link to the landing page | Attribution and takedown |
| `downloadUrl` | direct EPUB URL | One tap add |
| `format` | `epub` | Reader choice |
| `sizeBytes` | `452113` | Show size, warn on mobile data |
| `coverUrl` | image URL or local asset | Display |
| `coverLicence` | `CC0` or `not confirmed` | Controls whether a cover is shown |
| `sha256` | file hash | Detect duplicates and corruption |
| `updatedAt` | ISO date | Refresh and audit |
| `quality` | `seed` or `checked` | Hide unverified files |

Do not store the book text in the record. Store the file separately, with the record key.

### Search without hammering the source

The app has no server, so search should be local first and remote last.

1. Ship a small index. Build it from the Project Gutenberg CSV, which is updated weekly, and from the Standard Ebooks catalogue. Keep only id, title, author, language, size and links. The full Gutenberg CSV is 21 MB; a trimmed, compressed index is a few MB and fits in the app bundle.
2. Update the index with app releases, not with live crawling. One build step per release is enough.
3. Search on the device. Normalise case and accents, and keep a small alias table for author names. This makes search instant and costs the sources nothing.
4. Use a live source only when the user asks for more results. Debounce the input by about 400 ms, request one page only, and cache the result for the session.
5. Send a User-Agent with the app name, version and a contact email. Project Gutenberg requires a contact address for OPDS clients, Open Library asks for one, and Wikimedia returns 403 without a descriptive User-Agent.
6. Handle rate limits as a normal state. On 403 or 429, stop, show "try later", and back off. Never retry in a loop and never rotate addresses.
7. Do not download a book file until the user taps Add. One tap equals one file request.

If you add more catalogs later, add a scheduled build that fetches their bulk dumps on a server you control. Do not move bulk traffic into the app.

### What to cache on the device

- The index, with a version and a build date. Replace it on update; do not merge blindly.
- Cover thumbnails in a size limited cache, about 50 MB, least recently used first out.
- Book files in the library. Never evict these without asking the user.
- Licence text and source URL per book. Cache the licence page text so the book page still explains itself offline.
- A blocklist of removed book ids, checked at launch and before any download.
- No search history by default. If you keep it, keep it local and let the user clear it.

## 4. Rules the store must follow

**Content**

1. Only public domain or openly licensed text. Each entry needs a licence field and a licence URL.
2. Check the country. Project Gutenberg and Standard Ebooks are public domain in the United States and may still be protected elsewhere. Show the note and, if needed, limit the catalogue by store region.
3. No links to shadow libraries. No LibGen, Z-Library, Anna's Archive, Sci-Hub, or "free PDF" sites of unknown origin. No user generated links to files.
4. No in copyright lending items. Do not show Open Library or Internet Archive records that are borrow only.
5. Do not use "free" to mean "free to read on someone else's site". One tap must add a file the user may keep.

**Display**

6. Show the licence and the source on the book page before the Add button, and in the library entry afterwards.
7. Show the source name and a working link. For Project Gutenberg, keep the licence sentence and link intact in the file and in the app.
8. Do not use a source's name or logo as the app's brand. Project Gutenberg, Standard Ebooks and Wikimedia names are not the app's trademarks.
9. Keep the file verbatim when the Project Gutenberg name stays in it. Reformatting is allowed, editing is not.

**Takedown**

10. Publish a rights contact in the app and in the store listing, and register a DMCA agent if the app is offered in the United States.
11. On a complaint, remove the book from the index and add its id to the blocklist the same day. Do not wait for the next release.
12. Reply to the complainant, record the notice, the date, the action and the source. Tell the source catalogue if the complaint concerns its file.
13. Allow a counter notice, and restore only if the claim is resolved and the licence is clear.
14. Remove the file from users' devices only where the platform and the law allow it. Otherwise block the entry and stop new downloads.

**Terms change**

15. Record the terms URL, the date checked and a copy of the key clauses for each source in the repository.
16. Recheck the terms at each release, and at least every three months. Watch the licence page, the terms page, the API page, the robots file and the feeds page.
17. Keep a per source switch in the app. If a source changes its terms, turn the switch off in a release or in a remote config, and keep the books already in libraries readable.
18. Do not silently relicense. If a source tightens its rules, stop new downloads first and review before any other change.
19. Keep the old index version so a rollback is possible.

## 5. Quality

### Filter out bad OCR

Most bad files come from scanned books, so the checks target scan artifacts.

- Count replacement characters (`U+FFFD`) and control characters. A high rate means a broken conversion.
- Check the ratio of dictionary words to tokens. A low ratio means garbage.
- Check for very long tokens and lines without spaces, which are common in bad OCR.
- Check for page furniture that repeats on every page: running heads, library stamps, "Digitized by".
- Check for broken words at line ends and doubled hyphens.
- Check for mojibake patterns such as `Ã©` and `â€`.
- Compare the text length with the page count or the known word count. A 300 page novel with 20,000 words is incomplete.
- Check the start and the end of the file. A missing final chapter is common.
- Sample ten random passages. A human read of one minute catches what the counters miss.

Use a score, not a single test. Hide or flag a file when two or more checks fail. Keep a "verified" flag for files a person has opened.

### Filter out duplicate copies

- Normalise the key: lowercase title without punctuation and leading articles, main author surname, language.
- Compare the first 5,000 characters with a similarity hash (SimHash or MinHash). Near identical text means the same work.
- Compare the `sha256` of the file. An exact match means the same file.
- Prefer the better copy by a fixed order: Standard Ebooks, then Project Gutenberg, then Internet Archive. Break ties by completeness, then by cover, then by size.
- Keep one entry per work per language in the Store. Other copies can live behind "other editions" on the book page.
- Expect traps: the same title with a different translator, an abridgement, an omnibus, and a volume of a set. Translator and volume belong in the key.

### Why Standard Ebooks is the cleanest source

- Human editing: volunteers proofread, modernise typography and check the text against scans. See https://standardebooks.org/about
- One house style for metadata, chapter structure, accessibility and covers. The result behaves the same in every reader.
- The whole file is CC0, including cover art and markup. Covers can be cached and shown without a separate rights review.
- The catalogue is curated. Bad scans and duplicates are filtered before publication.
- Its texts are checked against a print or scan source, listed on each book page.

### Why it is the smallest

- Production is manual. Each book takes volunteer hours, so the catalogue grows by tens per month, not thousands.
- Only US public domain titles with a usable source scan qualify. That excludes most 20th century work and most non English work.
- The result is about 1,500 books against about 80,000 at Project Gutenberg.
- This is a feature for a first release: a small, clean catalogue hides few quality problems and is cheap to review.

## 6. Ranking for a small app with no server

| Rank | Catalog | Fit | Main reason |
| --- | --- | --- | --- |
| 1 | Standard Ebooks | Best | CC0 text, metadata and covers, direct EPUB links, no server needed |
| 2 | Project Gutenberg | Strong | Largest public domain catalogue, public domain catalog dump, files on mirrors |
| 3 | Internet Archive | Fair | Huge, but rights vary per item and the legal noise is high |
| 4 | Wikisource | Fair | Real public domain texts, but page based, uneven, and EPUB comes from a separate tool |
| 5 | Open Library | Metadata only | Excellent enrichment, not a book source, and its API rules exclude heavy app use |
| 6 | Wikibooks | Weak | CC BY-SA textbooks, no EPUB, few covers, share alike duties |
| 7 | LibreTexts | Weak | Non commercial licences, mixed per page, no API |
| 8 | Feedbooks | None | Closed in 2024, no catalogue left |

### Ship these two first

1. **Standard Ebooks.** Reason: it is the only catalog where the text, the metadata and the cover are all CC0, so one tap add is simple and the rights review is short.
2. **Project Gutenberg.** Reason: it turns a 1,500 book store into an 80,000 book store, and its catalog data is public domain and comes as one file.

Add Internet Archive only after the first release, and only for items with an explicit public domain or Creative Commons mark. Add Wikisource after that, with its own EPUB path.

### The one legal risk that would stop the store

A book that is public domain in the United States but still in copyright in the user's country. The store distributes files worldwide, so the app becomes the distributor. Project Gutenberg says plainly that non US users must check their own law, and Standard Ebooks says its books may still be under copyright outside the United States. One valid claim from a rights holder in such a country can stop downloads in that store region and force a recall. Mitigate with a per country check, a visible rights note, a fast takedown path and a per source switch. If that check is not built, the store should not ship.

## 7. What the store does today

Checked on 13 December 2026. This section describes the code, not a plan.

### Sources in the app

Four public domain sources, each with a key in `lumcroft-catalog`, a name that
the page shows, a licence, a licence address and a rights note.

| Source | Key | Catalogue | File | Licence | Rights note |
| --- | --- | --- | --- | --- | --- |
| Standard Ebooks | `standard` | 480 in the index, about 1,200 on the site | EPUB | CC0 1.0 | Public domain (CC0 1.0). May still be in copyright outside the United States. |
| Project Gutenberg | `gutenberg` | 478 in the index, about 80,000 on the site | EPUB | Public domain in the US | Public domain in the United States. Check the law of your own country. |
| Internet Archive | `archive` | 119 items in the index, marked public domain by the uploader | EPUB | Public domain, marked on the item | The uploader marked this item public domain. Check the law of your own country. |
| Ebooks libres et gratuits | `ebooksgratuits` | search only, the site has about 3,000 French books | EPUB, OPDS feed | Public domain in France | Public domain in France. Check the law of your own country. |

The rule from section 4 still holds: only public domain or openly licensed
text, a rights note per book, a working source link and one download per Add.

The rights address is `rights@pagefold.app`. It is in the Store footer, and the
app opens a mail draft. On a complaint, remove the book from the index, add its
id to the next build, and reply to the person who wrote.

### The bundled index

`crates/lumcroft-catalog/data/seed.json` is the index that ships with the app.
The current one has 1,077 books: 480 from Standard Ebooks, 478 from Project
Gutenberg and 119 from Internet Archive. The file is 624 KiB, because it holds
cover addresses and no cover files or text.
It keeps no cover images and no text: id, source, source id, title, authors,
language, licence, licence address, source address, download address, cover
address, cover licence and subject.

Build it with:

```
node tools/build-store-index.mjs
```

The script reads the Standard Ebooks list pages, the Project Gutenberg catalog
CSV, the Internet Archive search API with the item metadata, and the Ebooks
libres et gratuits OPDS feed. It checks
every download address once and drops an entry whose address does not answer,
so the index has no dead links at the time it is built. The counts of gathered,
answered and dropped entries are printed.

Check the current index without writing it:

```
node tools/build-store-index.mjs --check
```

That check needs a network and may be skipped. It exits with a non zero code
when an address no longer answers.

### What works with no network

Search, the subject filter and reading the list come from the bundled index, so
they work with no network. Add needs the file itself: with no network the card
says what failed and offers Retry. Nothing in the library changes on a failed
Add.

A word also asks the live sources: the Standard Ebooks list page, the Project
Gutenberg search page and the Ebooks libres et gratuits OPDS search. Internet
Archive items come from the bundled index only, so the file address that the
build checked is the one the app uses. The answer
is kept for seven days in `store-cache.json`, next to the shelf.

### One tap add

Add downloads the file once, into `store/` next to the shelf, under a temporary
name. It shows a bar with the bytes that arrived and the share of the whole
file. When the file reads as a book, it is renamed and added to the shelf. When
the source is down, answers with an error, or sends a page instead of a book,
the card says why and the shelf is unchanged. The same card then offers Retry.

### Wikisource was checked and left out

Wikisource works are public domain and the transcription is CC BY-SA 4.0, so
the licence is clean. Its EPUB export service at `ws-export.wmcloud.org`
generates a file per work and rate limited the build: after about two hundred
requests it stopped answering this machine, so no Wikisource address could be
checked. The brief says no dead links, so Wikisource is not a source in the app
yet. Add it when the export request answers during a build, and add a check for
it to `tools/build-store-index.mjs` at the same time.

### The subjects

Every book has one subject where the source gives enough to tell: Fiction,
Poetry, History, Philosophy, Travel, Science or Drama. The filter uses that
field and needs no network. In the current index 477 of the 1,077 books carry
one, and every subject has books. The rest show their licence and their source,
and a word still finds them.
