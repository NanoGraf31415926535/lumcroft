# Pagefold

Pagefold is a universal reader. The target app opens any file type and any web
page and shows it as a book: one page at a time, a real page turn, and layout
settings for phone and desktop.

This repository holds the Rust core that the readers will sit on. The desktop
app, the mobile app and the web page to book reader are not here yet.

## Current state

`pagefold-core` turns a file into one document model. `pagefold-cli` prints that
model, so the core can be checked from the shell.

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

CI runs these checks on Linux and macOS.

## License

MIT. See `LICENSE`.
