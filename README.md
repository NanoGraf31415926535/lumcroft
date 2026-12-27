# Lumcroft

Lumcroft is a free, open-source reading app by Artem Sakhniuk, released under
the [MIT licence](LICENSE). It opens your files and web pages and sets them on
a quiet page.

The app was called Pagefold before. Some old links, environment names and
database tables still use the old name.

## What it does

- Reads plain text, Markdown, HTML, EPUB, DOCX, PDF and image files, plus web
  pages you paste in. The Rust core also reads MOBI, AZW3, FB2, RTF, ODT, ODS,
  XLSX, PPTX, CSV, subtitles and CBZ comics; `lumcroft formats` prints the full
  list.
- Uses a leather desk look with cream paper, two-page spreads on a wide
  window, 16 fonts, 24 themes and your own choice of size, margins and
  alignment.
- Reads aloud with the voice of your computer.
- Keeps one shelf across the web, desktop, terminal and Telegram: library,
  reading position, highlights, notes, bookmarks, collections, saved pages and
  settings.
- Opens your shelf inside Telegram with the @lumcroft_shelf_bot mini app at
  `/telegram.html`, with no install. Open Settings on the website and choose Get
  link code to link your account. The code is a read-only masked field with
  Show, Hide and Copy, and a new code always starts masked.
- Searches the web in the in-app browser with Bing.
- Keeps only the article from a web page, in Reader mode and in a saved page.
  Cookie walls, menus, infoboxes, navboxes, Edit links, reference markers like
  [1], and References and External links sections are removed. Real data tables
  stay, and a page with only links shows a clear message instead of an empty
  reader.
- Has a store with free public-domain books from Standard Ebooks, Project
  Gutenberg and Internet Archive, and paid books from publishers. Publishers
  can upload an EPUB or PDF, and each book is reviewed before it appears.
- Uses an account with email sign in. Your shelf lives in Neon Postgres under
  your account.
- Has Ask AI, a reading helper that answers questions about the book you have
  open. The panel sends only the passage or question you give it.
- Translates a book into 16 languages, including English, Ukrainian and German,
  and translates the interface too.
- Shows reading stats: minutes read, pages turned, books finished, your current
  streak, a 30-day chart and your pace.

## Try it

- **Web reader**: open <https://lumcroft.pages.dev>. No install is needed. The
  browser reads EPUB and PDF; the desktop app reads every format above.
- **Desktop app**: for macOS, Windows and Linux. Download it from
  <https://lumcroft.pages.dev/download.html> or from the latest
  [GitHub Release](https://github.com/NanoGraf31415926535/lumcroft/releases/latest).
- **Terminal app**: the `lumcroft` command line tool comes inside every
  installer and is also attached to each release as a separate download for
  macOS, Windows and Linux.
- **Telegram mini app**: open <https://lumcroft.pages.dev/telegram.html> in
  Telegram, or open [@lumcroft_shelf_bot](https://t.me/lumcroft_shelf_bot). The
  shelf opens inside Telegram with no install. Open Settings on the website and
  choose Get link code to link your account.
- **iPhone**: the same app builds for iOS from source. There is no App Store
  listing and no phone app to download; on a phone, use the web reader or the
  Telegram mini app. The build guide is in [docs/ios.md](docs/ios.md).

## Download and install

The apps are free and unsigned. There is no App Store or Play Store listing, so
your system shows a warning the first time you open one. That is expected, and
the steps below show how to open the app safely.

| System | File | Steps |
| --- | --- | --- |
| macOS | `Lumcroft-macOS-universal.dmg` | Open the .dmg, drag Lumcroft to Applications, then Control-click Lumcroft in Applications and choose Open. If the dialog has no Open button, open System Settings, then Privacy & Security, and choose Open Anyway. The app is universal: Apple silicon and Intel. |
| Windows | `Lumcroft-Windows-x64-setup.exe` | Run the installer. If Microsoft Defender SmartScreen appears, click More info, then Run anyway. It is for 64-bit Windows 10 and 11. |
| Windows | `Lumcroft-Windows-X64-portable.zip` | No install needed: unzip it and run `Lumcroft.exe`. |
| Linux | `Lumcroft-Linux-x86_64.AppImage` | Make it executable with `chmod +x Lumcroft-Linux-x86_64.AppImage`, then run it. |
| Linux | `Lumcroft-Linux-amd64.deb` | Run `sudo apt install ./Lumcroft-Linux-amd64.deb`, or open the file with your package manager. |

The Linux AppImage also carries AppImage update information, and each release
includes `Lumcroft-Linux-x86_64.AppImage.zsync`. AppImageUpdate and similar
tools can update the app with them (issue #2 from xmha97).

The download page follows the newest release on its own. [docs/desktop-downloads.md](docs/desktop-downloads.md)
has the file names, release steps and the same install steps.

## The terminal app

Every installer brings the `lumcroft` command. Run `lumcroft login` in a
terminal: it prints a link and a short code, you approve the code on the website
while signed in, and the terminal keeps its own session in the system keychain
(or in a private 0600 file when no keychain works). The tool then talks to the
same Worker shelf as the app and the web reader. A reading position, a mark, a
reading session or the chosen theme made in one front end shows in the others.
No second shelf is made. `lumcroft logout` ends the session, `lumcroft whoami`
shows the account, and `--shelf <path>` keeps a local shelf file that works
offline.

The release page also carries three plain binaries for people who want only the
tool: `Lumcroft-CLI-macOS-universal`, `Lumcroft-CLI-Windows-x64.exe` and
`Lumcroft-CLI-Linux-x86_64`.

- **macOS**: the tool is inside the app at
  `/Applications/Lumcroft.app/Contents/Resources/lumcroft`. Run
  `ln -sf /Applications/Lumcroft.app/Contents/Resources/lumcroft ~/.local/bin/lumcroft`
  to put it on your PATH. Then run `lumcroft read book.epub` or
  `lumcroft shelf list`. The app and the tool are unsigned: if macOS blocks
  `lumcroft`, allow Lumcroft first, then open System Settings, then Privacy &
  Security, and choose Open Anyway for lumcroft.
- **Windows**: the installer puts `lumcroft.exe` next to Lumcroft and adds that
  folder to your user PATH. Open a new terminal and run `lumcroft read book.epub`
  or `lumcroft shelf list`.
- **Linux**: the `.deb` installs `/usr/bin/lumcroft`, so it is on your PATH. The
  AppImage carries it too: run
  `./Lumcroft-Linux-x86_64.AppImage --appimage-extract`, then
  `./squashfs-root/usr/bin/lumcroft read book.epub`.

```sh
lumcroft login              # sign in from the terminal with a link and code
lumcroft whoami             # show the signed in account
lumcroft logout             # end the terminal session
lumcroft read book.epub     # open a book in the terminal reader
lumcroft read               # open the shelf as a picker list
lumcroft shelf list         # list the books on your shelf
lumcroft shelf settings --set theme=leather   # change the account theme
lumcroft shelf sync         # show the account shelf and its theme
lumcroft formats            # list every format with its endings
lumcroft help               # list the manual topics
```

The Help page inside the app has a `Command line tool` topic with the same
commands and the macOS Gatekeeper step. To run the CLI from source, use
`cargo run -p lumcroft-cli -- read book.epub`. For a shelf file on its own, pass
`--shelf <path>`. An older development database still works with `DATABASE_URL`
and `PAGEFOLD_USER_ID`.

## One shelf

The web reader, desktop app, terminal and Telegram mini app share one account
and one shelf. The web app, the desktop app and the mini app sign in through
the same Cloudflare Worker, and the shelf lives in Neon Postgres. Sign in with an email address and a password; the
Worker also supports a six-digit email sign-in code and password reset through
email. [docs/accounts.md](docs/accounts.md) has the account and database setup.

## Releases

Releases are automatic. A push to `main` runs CI. When a push changes desktop
app inputs, the Release workflow runs after CI is green and builds a new patch
version: a macOS universal disk image, a Windows installer and a portable
Windows zip, a Linux AppImage and `.deb`, the `lumcroft` CLI inside every
installer, and the three plain CLI binaries. The Linux AppImage carries update
metadata and a matching `.zsync` file for AppImageUpdate and similar tools. It
then commits the version bump, tags the release and publishes the GitHub Release
with the signed updater files, the AppImage `.zsync` file and `latest.json`.

Changes to docs, the website, the Worker or helper tools do not bump the app
version. The desktop app checks for updates on launch and from its menu, shows
a notice with the version and changes, and installs the update when you choose
to restart.

The workflow is [.github/workflows/release.yml](.github/workflows/release.yml).
The apps themselves stay unsigned; only the updater packages are signed with the
repository's Tauri signing key. [docs/desktop-downloads.md](docs/desktop-downloads.md)
covers the release details.

## Project layout

| Part | What it does |
| --- | --- |
| `crates/lumcroft-core` | Document model and parsers for every file format |
| `crates/lumcroft-web` | Turns a web page into the same document |
| `crates/lumcroft-shelf` | One shelf: library, positions, marks, collections and settings |
| `crates/lumcroft-store` | Reads the state files of the older app once |
| `crates/lumcroft-account` | Account sign in and the keychain session shared with the CLI |
| `crates/lumcroft-app` | Bridge from the window and the terminal to the shelf |
| `crates/lumcroft-catalog` | The bundled store index and public-domain sources |
| `crates/lumcroft-wasm` | EPUB parser for the web build, compiled to WebAssembly |
| `crates/lumcroft-cli` | The `lumcroft` terminal reader and shelf tool |
| `apps/desktop` | Tauri 2 desktop app and the web reader frontend |
| `apps/worker` | Cloudflare Worker for the shelf, accounts, store, AI calls, translation and web page reading |
| `tools/ai-proxy` | Cloudflare Worker AI proxy: Groq first, free Cloudflare Workers AI as fallback |
| `db/migrations` | Neon Postgres tables and row level security |

The stack is Rust, Tauri 2, TypeScript and Vite. Cloudflare Workers and Pages
run the site and API, Neon Postgres holds the shelf, Brevo sends account and
notification email, and Stripe handles one-time payments for paid books.

## Local setup

You need Rust stable, Node 20 or newer (CI uses Node 22) and the Tauri 2 system
packages for your platform. On Linux install `libwebkit2gtk-4.1-dev`,
`libgtk-3-dev`, `librsvg2-dev`, `libayatana-appindicator3-dev` and `patchelf`.
On macOS install the Xcode command line tools first.

From the repository root, this script checks your tools, installs the frontend
packages, copies `.env.example` to `.env` if it is missing, and starts the
frontend at <http://localhost:1420> plus the terminal shelf picker:

```sh
sh scripts/dev.sh
```

To see what it would do without changing anything, run
`sh scripts/dev.sh --dry-run`. The full guide, including connectors, is in
[docs/local-setup.md](docs/local-setup.md). Deployment is in
[docs/web-deploy.md](docs/web-deploy.md).

Run the desktop app from source:

```sh
cd apps/desktop
npm install
npm run tauri dev
```

Run the CLI from source:

```sh
cargo run -p lumcroft-cli -- read book.epub
```

These sizes come from a Linux test machine in [docs/local-setup.md](docs/local-setup.md).
A checkout from git is small; the build output is what takes space.

| What | Size |
| --- | --- |
| Shallow clone, no build output | 19 MB |
| `apps/desktop/node_modules` after `npm install` | 65 MB |
| Built frontend in `apps/desktop/dist` | 984 KB, 24 files |
| Fresh debug `target` | 1.6 GB |
| Release `target` with the small profile | 584 MB |
| `apps/desktop/src-tauri/target` after `cargo check` | 238 MB |
| Release command line binary | 7.3 MB |

## Tests and checks

Rust checks, from the repository root:

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
```

One test in `lumcroft-web` needs the internet and is marked ignored. The other
tests use local fixtures.

Desktop frontend, from `apps/desktop`:

```sh
npm run check
npm test
npm run build
npm run build:web
```

`npm run build:web` builds the web reader, including the WebAssembly parser
and the site checks. Worker checks, from `apps/worker`:

```sh
npm ci
npm run check
npm test
```

The Worker tests use PGlite, a Postgres in WebAssembly, so they need no
database. `npm run migrate` applies the files in `db/migrations` to a database
named by `DATABASE_URL`.

CI runs on Linux for every push to `main` and for pull requests. It checks Rust
formatting, clippy and tests; the desktop frontend check, tests and build; the
Worker check and tests; the theme CSV and contrast; a secret scan; the web
build with its first-load budget and site link check; and a desktop `cargo
check`. The macOS Rust and desktop checks also run when CI is started by hand.

## How to help

Pull requests are welcome. Feedback is welcome too. For a bug or a small
annoyance, open an issue at
<https://github.com/NanoGraf31415926535/lumcroft/issues>.

Join the community on Reddit at <https://www.reddit.com/r/Lumcroft>, and try the
live site at <https://lumcroft.pages.dev>.

## Licence

MIT. See [LICENSE](LICENSE).
