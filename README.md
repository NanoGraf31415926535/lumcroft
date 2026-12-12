# Pagefold

Pagefold is a universal reader. The target app opens any file type and any web
page and shows it as a book: one page at a time, a real page turn, and layout
settings for phone and desktop.

This repository holds the Rust core, the web extractor, the local state store,
and one Tauri 2 app that runs on the desktop and on the iPhone.

## Current state

| Part | What it does |
| --- | --- |
| `crates/pagefold-core` | Turns a file into one document model |
| `crates/pagefold-web` | Turns a web page into the same document |
| `crates/pagefold-store` | Settings, library and reading position |
| `crates/pagefold-cli` | Prints the model or the plain text from the shell |
| `apps/desktop` | Tauri 2 reader for desktop and iPhone |

Supported now:

| Format | Notes |
| --- | --- |
| Plain text | Encoding detection, then length based chapters |
| Markdown | CommonMark, headings become chapters |
| HTML | Chapters from h1 to h3, title, author and language |
| EPUB | Spine items become chapters, cover image, metadata |
| DOCX | Headings, paragraphs, lists, quotes, tables, hyperlinks |
| PDF | Text per page, one chapter per page |
| Images | One page document with the image |
| Web pages | Article extraction, images, up to five pages per article |

Not supported yet: MOBI and AZW3. These files are detected and return a clear
error. DOCX images are not extracted yet.

## Document model

`Document` has a `schema_version`, metadata, and chapters. Metadata holds the
title, author, language, source path or URL, an optional cover image, and for
web pages the time the page was fetched. A chapter holds blocks: heading,
paragraph, list, quote, code, image, table, footnote and divider. Each text
block keeps plain text and optional inline spans for bold, italic, code and
links.

The model is serializable with serde. Images are embedded as base64 up to 4 MB
per image. A bigger image keeps only its source path and a note.

## Web pages

`pagefold-web` downloads a page over rustls with a 30 second timeout and a 10 MB
cap, removes scripts, styles, forms, navigation, headers, footers, cookie
banners, share bars, comments, sidebars and ads, then scores the remaining
containers by the text of their paragraphs against the text of their links. The
best container becomes the book. Chapters start at h1 to h3, relative links and
images are made absolute, images up to 4 MB are embedded, and a clear
`rel="next"` link on the same article joins up to five pages into one book.

A failed image keeps a placeholder with its alt text, so a broken picture never
fails the page.

## Desktop reader

The desktop app is a Tauri 2 window. Rust opens files and web pages, parses them
with `pagefold-core`, keeps the library, the settings and the reading position
with `pagefold-store`, and sends the document to the web view. The web view only
draws the book: pages, page turns, panels and the start screen.

A web page is typed or pasted into the start screen or the Website panel of the
reader. The page model is kept as JSON in a `web-cache` folder in the app data
folder, so a saved web book opens again without a connection. Refresh fetches
the page again.

Features: native open dialog, drag and drop, website field with paste, chapter
list, page turns with CSS 3D, typography panel, themes, two page spread, reading
position per book, and a start screen with recent books.

### Run it

Needs Rust, Node 20 or newer, and the Tauri 2 system packages for your platform.
On Linux install `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `librsvg2-dev` and
`libayatana-appindicator3-dev`.

```sh
cd apps/desktop
npm install
npm run tauri dev
```

Settings, the library and reading positions are JSON files in the app data
folder of the platform, for example `~/.local/share/dev.pagefold.reader` on
Linux. Remove that folder to start fresh.

### Frontend checks

```sh
cd apps/desktop
npm run check
npm run build
```

## iPhone

The same app builds for iOS. On a phone it shows one page at a time, turns the
page with a swipe or a tap near the edge, hides the header while you read, and
uses full screen sheets for the contents and the type panel. The app id is
`dev.pagefold.app`. Books arrive through the Files app, through the system file
picker, or with "Open in Pagefold".

The build guide is written for a Mac with Xcode and no terminal habit:
[docs/ios.md](docs/ios.md).

## CLI

```sh
cargo run -p pagefold-cli -- dump book.epub
cargo run -p pagefold-cli -- text book.epub
cargo run -p pagefold-cli -- web https://example.com/article
cargo run -p pagefold-cli -- web https://example.com/article --json
```

`dump` prints the document model as JSON, `text` prints plain text, and `web`
fetches a page before printing. The `web` command needs no window, so the
extraction can be checked on its own.

## Build and test

```sh
cargo build --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
```

CI runs these checks on Linux and macOS, builds the web view on Linux, and runs
`cargo check` on the desktop app on both systems. The multi page and image tests
use local fixtures, and the one test that needs the internet is marked ignored.

## License

MIT. See `LICENSE`.
