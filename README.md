# Pagefold

Pagefold is a universal reader. The target app opens any file type and any web
page and shows it as a book: one page at a time, a real page turn, and layout
settings for phone and desktop.

This repository holds the Rust core, the local state store and the desktop
reader.

## Current state

| Part | What it does |
| --- | --- |
| `crates/pagefold-core` | Turns a file into one document model |
| `crates/pagefold-store` | Settings, library and reading position |
| `crates/pagefold-cli` | Prints the model or the plain text from the shell |
| `apps/desktop` | Tauri 2 desktop reader |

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

Not supported yet: MOBI and AZW3. These files are detected and return a clear
error. DOCX images are not extracted yet.

## Document model

`Document` has a `schema_version`, metadata, and chapters. Metadata holds the
title, author, language, source path or URL, and an optional cover image. A
chapter holds blocks: heading, paragraph, list, quote, code, image, table,
footnote and divider. Each text block keeps plain text and optional inline
spans for bold, italic, code and links.

The model is serializable with serde. Images are embedded as base64 up to 4 MB
per image. A bigger image keeps only its source path and a note.

## Desktop reader

The desktop app is a Tauri 2 window. Rust opens files, parses them with
`pagefold-core`, keeps the library, the settings and the reading position with
`pagefold-store`, and sends the document to the web view. The web view only
draws the book: pages, page turns, panels and the start screen.

Features: native open dialog, drag and drop, chapter list, page turns with CSS
3D, typography panel, themes, two page spread, reading position per book, and a
start screen with recent books.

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

## CLI

```sh
cargo run -p pagefold-cli -- dump book.epub
cargo run -p pagefold-cli -- text book.epub
```

`dump` prints the document model as JSON. `text` prints plain text.

## Build and test

```sh
cargo build --workspace
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
cargo fmt --all --check
```

CI runs these checks on Linux and macOS, builds the web view on Linux, and runs
`cargo check` on the desktop app on both systems.

## License

MIT. See `LICENSE`.
