# How the reader finds the article

A web page is not a book. It holds the article, and around it the menu, the
sidebar, the ads, the cookie wall, the share bar, the related links, the
comments and the footer. The reader keeps the article and drops the rest.

The code lives in `crates/lumcroft-web`: `score.rs` picks the blocks, `clean.rs`
marks the furniture inside them, `furniture.rs` holds the word tables, and
`extract.rs` turns what is left into the Lumcroft blocks. The window and the
terminal use the same code, so a page reads the same in both.

The web reader and the in-app browser use `apps/worker/src/article.ts` for the
same job on a saved page or in Reader mode. It keeps the article and removes
cookie walls, menus, infoboxes, navboxes, Edit links, reference markers such as
`[1]`, and the References and External links sections. Real data tables stay,
and a page with only links gets a clear message instead of an empty reader.

## The scorer

The scorer follows the model of Mozilla Readability, with no new dependency:

1. Every leaf block of text (a paragraph, a table cell, a `pre`, a `div` that
   holds no other block) gives a score to its parent. The score is one point,
   plus one for each comma, plus one for each 100 characters, up to three.
2. The parent gets the whole score, the grandparent half, and the blocks above
   them a third, so a wrapper that holds many paragraphs beats one lucky
   paragraph.
3. A candidate starts with a value for its tag: `article` and `main` are
   positive, `li`, `th` and headings are negative.
4. A class name lowers the value when it is a known furniture word (menu,
   comments, share, related, cookie, ad, sidebar, byline and so on) and raises
   it when it is an article word (article, body, content, entry, main, page,
   post, story, text). Words are split at every character that is not a letter
   or a digit, and camelCase is split too, so `navia` is not `nav` and
   `articles-list` still counts as `article` through the plural rule.
5. A candidate that is mostly links loses value in proportion to its link
   density, so a menu cannot win.
6. The best candidate can step up to a parent when the parent scores at least a
   third as much, and it climbs while the parent adds little more text, so a
   chapter title or a byline just above the text comes along and a sidebar does
   not.
7. The neighbours of the best candidate are joined when their own score passes
   the Readability sibling test, up to eight blocks and up to three times the
   text of the candidate.
8. A page that scores nothing falls back to the best block under the body.
9. A page that holds no real paragraph is not readable, and the reader says so
   instead of showing a menu.

## The cleaning

Every block inside the chosen article is checked, in this order:

- hidden: `display: none`, `visibility: hidden`, the `hidden` attribute,
  `aria-hidden="true"`, or a class such as `sr-only` or `visually-hidden`;
- tag and role: `nav`, `aside`, `footer`, `form`, a `header` at the top of the
  page, `role="navigation"` and the like;
- class and id words: menu, nav, ad, share, comments, related, cookie, byline;
- empty blocks, and blocks that hold only punctuation;
- picture credits, such as "Photograph: Sarah Lee/The Guardian";
- site wording that is never the article: "The views expressed in this
  article...", "Follow us on...", "Subscribe to our...", "Want to write?",
  "All rights reserved" and a few more;
- a block whose text is mostly links, or a list whose items are links only.

Two safeguards keep the cleaning honest:

- A class name never deletes the article itself. A block that holds at least a
  quarter of the article text and at least 400 characters stays, even when its
  class says `inline-promos`. This is what keeps a page whose body block has an
  ad name in its class list.
- On a forum thread the comments are the page. When most of the text sits in
  blocks that their names call comments, those names are treated as hints and
  not as facts.

The old rules that still matter are kept: absolute links and images, the
`[ ... words ]` title stub removal, chapter titles from `h1` and `h2`, the
language, the site name, the next part finder, and the chapter split rule.

## The corpus

`crates/lumcroft-web/tests/corpus/` holds 20 real pages from 19 sites, saved as
the HTML that the site served. One folder is one page:

- `page.html`: the page as it was saved;
- `expect.json`: what the page itself says about its body and its furniture.

`expect.json` holds the address, the kind of page, a phrase of the page title,
a floor for the number of characters, phrases that must be in the text, and
phrases that must not be in it. The phrases come from the page, not from the
reader output: the body phrases are the first, a middle and the last real
sentence, and the other phrases are wording from the menu, the sidebar, the
related row, the cookie banner, the comments, the share bar, the newsletter box
or the footer.

The kinds that the corpus covers: a news article, an opinion piece, a long-form
feature, a personal blog, a Substack post, a Wikipedia article, two
documentation pages with a sidebar, a book chapter that links to the next part,
a government service page, a recipe page, a shop product page, a forum
thread, a how-to page whose text sits in nested divs, a page behind a consent
and member gate, and a novel chapter with a chapter list and prev and next
links.

`crates/lumcroft-web/tests/corpus.rs` runs every folder with no network, checks
the title, the floor and the phrases, and prints the characters, the blocks and
the number of dropped blocks for each page.

### Add a page

1. Make a folder under `crates/lumcroft-web/tests/corpus/`, named with a number
   and a slug, for example `22-news-example`.
2. Save the page as `page.html` in that folder. Do not edit the HTML.
3. Write `expect.json` next to it:
   ```json
   {
     "url": "https://example.com/the-page",
     "kind": "news article",
     "title": "a phrase of the page title",
     "min_chars": 1500,
     "must_contain": ["first real sentence", "a phrase from the middle", "last real sentence"],
     "must_not_contain": ["wording from the menu", "wording from the cookie banner"]
   }
   ```
4. Add one line to `scripts/fetch-corpus.sh`, so the page can be fetched again.
5. Run `cargo test -p lumcroft-web --test corpus`.

To refresh every page, run `sh scripts/fetch-corpus.sh` from the repo root. The
tests never use the network, so CI stays offline. A page that refuses a plain
HTTP client, such as the novel chapter, is captured in a browser and saved by
hand; the script says so.

## The report

The terminal has the same report as the window:

    lumcroft-cli web inspect <url or file>
    lumcroft-cli web inspect <url or file> --why
    lumcroft-cli web read <url or file>
    lumcroft-cli web read <url or file> --json

`inspect` prints the title, the address, the block count, the character count,
where the text came from, the number of dropped blocks and the whole text.
`--why` adds one line for each dropped block, with its reason, tag, characters
and first words.

The reason is one word: `menu`, `nav`, `ad`, `share`, `comments`, `related`,
`cookie`, `hidden`, `link-density`, `empty`, `caption`, `byline` or
`boilerplate`.

A target can be a web address or a saved file. A folder that holds `page.html`
also works, which is how the corpus is inspected. For a saved file, the address
that relative links resolve against comes from the page's own `rel="canonical"`
or `og:url`, or from `--base`.

Example:

    lumcroft-cli web inspect crates/lumcroft-web/tests/corpus/18-forum-hacker-news --why

## The reader service

Some pages are built by JavaScript and hold almost no text in the HTML. When
the local pass gives less than 1500 characters, the reader can send the public
address to `https://r.jina.ai/`, which opens the page in a real browser and
answers with clean text. The answer is parsed into the same document model, and
the document says it was read through a reader service, so the reader shows one
line and the terminal prints it.

The service is on by default, so a hard page reads without any setup.

Rules that always hold:

- only public `http` and `https` addresses are sent: localhost, loopback names,
  private ranges and the cloud metadata address are never sent;
- the call has a 12 second timeout;
- if the service fails, is slow or answers with nothing, the local result stays
  and the read never fails because of it;
- a test source never calls the service.

### Turn it off

Two ways, and either one is enough:

- In the app, open the settings panel, find the "Web pages" section and turn
  off "Reader service".
- In the terminal, and for the app when it is started from a shell, set the
  environment variable `PAGEFOLD_READER_SERVICE` to `0`, `off` or `false`:

      PAGEFOLD_READER_SERVICE=off lumcroft-cli web read https://example.com/

A user with no network, or a user who does not want a third party to see the
address, turns it off and keeps the local extractor. The setting is in the
shelf, so the window keeps it between runs.
