# Lumcroft

Lumcroft is a universal reader. The target app opens any file type and any web
page and shows it as a book: one page at a time, a real page turn, and layout
settings for phone and desktop.

This repository holds the Rust core, the web extractor, the shelf, and one Tauri
2 app that runs on the desktop and on the iPhone. The shelf lives in Neon
Postgres and belongs to an account with our own sign in; [docs/accounts.md](docs/accounts.md)
has the setup.

On a Mac, start here: [docs/local-setup.md](docs/local-setup.md), then run
`sh scripts/dev.sh`.

## Download the desktop app

Free desktop apps for macOS, Windows and Linux are built in CI on a `v*` tag
and attached to the GitHub Release. The download page is
[/download.html](https://lumcroft.pages.dev/download.html) and the latest
release is
[GitHub Releases](https://github.com/NanoGraf31415926535/lumcroft/releases/latest).

The apps are unsigned free downloads. No Apple, Microsoft or Google developer
certificate is used, and there is no App Store or Play Store listing. There is
no phone app to download; on a phone, open the site in a browser. Your system
shows a warning the first time you open the app.

Each installer also brings the terminal app, `lumcroft`, with no second
download. It reads the same Lumcroft account and shelf as the desktop app and
the web reader: sign in once in the app, then use it in a terminal. The plain
CLI binaries (`Lumcroft-CLI-macOS-universal`, `Lumcroft-CLI-Windows-x64.exe` and
`Lumcroft-CLI-Linux-x86_64`) are attached to the same release for people who
want only the tool.

- **macOS**: the tool is inside `Lumcroft.app/Contents/Resources/lumcroft`.
  Run `ln -sf /Applications/Lumcroft.app/Contents/Resources/lumcroft ~/.local/bin/lumcroft`
  to put it on your PATH. Then run `lumcroft read book.epub` or
  `lumcroft shelf list`. The app and the tool are unsigned: Control-click
  Lumcroft in Applications and choose Open the first time. If macOS blocks
  `lumcroft`, open System Settings, then Privacy & Security, and choose Open
  Anyway for lumcroft.
- **Windows**: the installer puts `lumcroft.exe` next to Lumcroft and adds its
  folder to your PATH. Open a new terminal and run `lumcroft read book.epub` or
  `lumcroft shelf list`.
- **Linux**: the `.deb` installs `/usr/bin/lumcroft`, so run
  `lumcroft read book.epub` or `lumcroft shelf list`. The AppImage carries it
  too: run `./Lumcroft-Linux-x86_64.AppImage --appimage-extract`, then
  `./squashfs-root/usr/bin/lumcroft read book.epub`.

- **macOS** (`Lumcroft-macOS-universal.dmg`, universal, app id
  `dev.lumcroft.app`): open the .dmg, drag Lumcroft to Applications, then
  right-click the app and choose Open the first time. If the dialog has no Open
  button, open System Settings, then Privacy & Security, and choose Open Anyway.
- **Windows** (`Lumcroft-Windows-x64-setup.exe`): run the .exe. If SmartScreen
  appears, click More info, then Run anyway.
- **Linux** (`Lumcroft-Linux-x86_64.AppImage` or
  `Lumcroft-Linux-amd64.deb`): make the AppImage executable and run it, or
  install the .deb with `sudo apt install ./Lumcroft-Linux-amd64.deb`.

The desktop app uses the same live Worker, Neon shelf and sign in as the
website. The release workflow is `.github/workflows/release.yml`, and
[docs/desktop-downloads.md](docs/desktop-downloads.md) has the file names,
release steps and install steps. Self-hosting from source is unchanged: see
[docs/local-setup.md](docs/local-setup.md).

## Current state

| Part | What it does |
| --- | --- |
| `crates/lumcroft-core` | Turns a file into one document model |
| `crates/lumcroft-web` | Turns a web page into the same document |
| `crates/lumcroft-shelf` | One shelf: library, positions, marks, settings, saved pages |
| `crates/lumcroft-app` | The bridge from the window and the terminal to the shelf |
| `crates/lumcroft-store` | Reads the state files of the app before the shelf |
| `crates/lumcroft-cli` | Reads books and uses the shelf from the shell |
| `apps/desktop` | Tauri 2 reader for desktop and iPhone |

## Formats

EPUB, PDF, DOCX, Markdown, HTML, plain text and comics in the core; EPUB and PDF
in the browser. The desktop app and the CLI also read other file types the Rust
core understands; `cargo run -p lumcroft-cli -- formats` prints the full list with
endings. Old Office files (`.doc`, `.xls`, `.ppt`) and RAR comics are not
supported yet and answer with what to do instead.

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

`lumcroft-web` downloads a page over rustls with a 30 second timeout and a 10 MB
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
with `lumcroft-core`, keeps the library, the settings and the reading position
with the shelf, and sends the document to the web view. The web view only draws
the book: pages, page turns, panels and the start screen.

A web page is typed or pasted into the start screen or the Website panel of the
reader. The page is kept in the shelf as saved blocks, so a saved web book opens
again without a connection. Refresh fetches the page again.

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

Settings, the library, positions and saved pages are in the shelf: Neon
Postgres, owned by an account (`docs/accounts.md`). With no database
address or no account, the shelf falls back to a `shelf.json` file in the data
folder of the platform, for example `~/.local/share/lumcroft` on Linux. An old
Pagefold data folder is still found when the new folder does not exist yet. The
first start reads the files of the older app, `library.json`, `settings.json`
and `web-cache`, one time and then leaves them alone.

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
`dev.lumcroft.app`. Books arrive through the Files app, through the system file
picker, or with "Open in Lumcroft".

The build guide is written for a Mac with Xcode and no terminal habit:
[docs/ios.md](docs/ios.md).

## CLI

The installed app brings `lumcroft` with it. To run the CLI from source:

```sh
cargo run -p lumcroft-cli -- read book.epub
cargo run -p lumcroft-cli -- read
cargo run -p lumcroft-cli -- dump book.epub
cargo run -p lumcroft-cli -- text book.epub
cargo run -p lumcroft-cli -- formats
cargo run -p lumcroft-cli -- web https://example.com/article
cargo run -p lumcroft-cli -- web https://example.com/article --json
```

`read` opens the reading screen, `dump` prints the document model as JSON,
`text` prints plain text, `formats` lists every format with its endings, and
`web` fetches a page before printing. The `web` command needs no window, so the
extraction can be checked on its own.

### Reading screen

`lumcroft read <file or book id>` opens the book on the terminal. With no
argument it opens the shelf as a picker list. The text is centred with a
readable line length, chapter headings are strong with a blank line above and
below, and an image shows as one line with its alt text. A status line holds the
title, the chapter, the share read and the time, and a line under it lists a few
keys.

The place, the highlights, the notes and the settings live on the shelf, so a
mark or a position made here shows in the app too. The installed `lumcroft`
reads the account that the desktop app keeps in the system keychain and talks
to the same Worker shelf as the app and the web reader. From source, sign in
in the desktop app first, or use `--shelf <path>` for a shelf file, or set
`DATABASE_URL` and `PAGEFOLD_USER_ID` for a development database. The place is saved on every
chapter change, when the window loses focus and on quit. When the output is not
a terminal, the text is printed plainly and the command exits.

| Key | What it does |
| --- | --- |
| `space`, `j`, `down`, `pagedown` | Forward |
| `k`, `up`, `pageup` | Back |
| `h`, `l` | One line back or forward |
| `g` | Go to a percent |
| `G` | Go to the end |
| `n`, `p` | Next or previous chapter |
| `/` | Search in the book |
| `n`, `N` | Next or previous hit, while a search is on |
| `m` | Highlight the current block |
| `M` | Highlight the chosen range |
| `v` | Start or end a selection |
| `2` to `5` | Pick the highlight colour |
| `H` | List the highlights |
| `a` | Add a note |
| `N` | List the notes, when no search is on |
| `b`, `B` | Bookmark this spot, or list the bookmarks |
| `Tab` | Cycle the sidebar: contents, highlights, notes, bookmarks |
| `c` | Chapter list |
| `t`, `f` | Theme and font pickers |
| `+`, `-` | Bigger or smaller text |
| `w`, `o`, `i`, `s` | Open an address, back, forward, save the page |
| `F1`, `?` | Show or hide the key line |
| `q`, `Esc` | Quit |
| `Ctrl-C` | Quit |

The sidebar hides itself below 80 columns, and the text takes the full width.
Below 40 columns the layout narrows to one column with a small margin.

### Shelf

The shelf holds the library, the reading position, highlights, notes, bookmarks,
settings and saved pages. Every subcommand takes `--json` and prints one JSON
value, so a script can pipe it to `jq`. The global `--shelf <path>` flag points
at another shelf file.

| Command | What it does |
| --- | --- |
| `shelf list [--collection NAME] [--sort added\|title\|last-read]` | List the books |
| `shelf add <path or URL> [--collection NAME]` | Add a file or a web page |
| `shelf search <words>` | Find a title, an author, a highlight or a note |
| `shelf show <id>` | Show one book with its position and mark counts |
| `shelf remove <id> [--yes]` | Remove a book and its marks |
| `shelf position <id> [--chapter N] [--block N] [--percent N]` | Read or set the position |
| `shelf highlight <id> --chapter N --block N --text "..." [--colour NAME]` | Add a highlight |
| `shelf highlight <id> --list` or `--remove <id>` | List or remove highlights |
| `shelf note <id> --chapter N --block N --text "..."` or `--list` | Add or list notes |
| `shelf settings [--set key=value]` | Read or change the settings |
| `shelf collections` | List the collections |
| `collection add <name>` or `collection remove <name>` | Make or remove a collection |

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
