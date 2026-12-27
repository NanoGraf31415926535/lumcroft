# Desktop downloads

Lumcroft ships free desktop apps for macOS, Windows and Linux. The installers
are built in CI and attached to a GitHub Release. They are unsigned, and there
is no App Store or Play Store listing. There is no phone app to download; on a
phone, open the site in a browser.

## Where the files are

- Download page: <https://lumcroft.pages.dev/download.html>
- Latest release: <https://github.com/NanoGraf31415926535/lumcroft/releases/latest>

| Platform | File | Bundle |
| --- | --- | --- |
| macOS | `Lumcroft-macOS-universal.dmg` | Universal .dmg for Apple silicon and Intel, app id `dev.lumcroft.app` |
| Windows | `Lumcroft-Windows-x64-setup.exe` | NSIS .exe installer for 64-bit Windows 10 and 11 |
| Windows | `Lumcroft-Windows-X64-portable.zip` | Portable zip with the bare `Lumcroft.exe`; no installation, unzip and run |
| Linux | `Lumcroft-Linux-x86_64.AppImage` | Portable AppImage for x86_64 |
| Linux | `Lumcroft-Linux-x86_64.AppImage.zsync` | Update file for the AppImage |
| Linux | `Lumcroft-Linux-amd64.deb` | Debian package for amd64 |
| macOS | `Lumcroft-CLI-macOS-universal` | Plain CLI binary for Apple silicon and Intel |
| Windows | `Lumcroft-CLI-Windows-x64.exe` | Plain CLI binary for 64-bit Windows |
| Linux | `Lumcroft-CLI-Linux-x86_64` | Plain CLI binary for x86_64 |

Each direct link has the form
`https://github.com/NanoGraf31415926535/lumcroft/releases/latest/download/<file>`.

The AppImage carries AppImage update information that points at the release
`.zsync` file. AppImageUpdate and similar tools can check for and install a new
AppImage with it (issue #2 from xmha97). The in-app updater is unchanged and
still uses `latest.json`.
The download page asks the GitHub API for the live file sizes, the current
version and the release date, and falls back to the sizes written in
`apps/desktop/src/site/releases.ts` when GitHub cannot be reached.

## Build and release

The workflow is `.github/workflows/release.yml`. It runs automatically after
CI succeeds on a push to `main`, and it still accepts a manual tag push that
starts with `v`.

On an automatic run, the workflow releases only when commits since the last
`v*` tag touch desktop app inputs: `apps/desktop/src-tauri`, `apps/desktop/src`
(except `src/site`), the desktop entry and build files, `crates`, `locales`, or
`docs/themes.csv`. Website-only pages, docs, tests, the Worker, workflows and
helper tools do not bump the app version. When an app change is present, the
patch version is bumped from the latest tag (`v0.1.0` becomes `v0.1.1`).

Each platform job builds the `lumcroft` command line tool first, checks that
`lumcroft --version` names the release version and that `lumcroft read` reads a
small test book, and bundles the binary in the installer. It then checks the
installer really carries the tool: the macOS dmg at
`Lumcroft.app/Contents/Resources/lumcroft` (universal), the `.deb` and AppImage
at `/usr/bin/lumcroft`, and the Windows installer by installing silently and
checking `lumcroft.exe` next to the app and its folder on the user PATH.

The workflow builds macOS, Windows and Linux installers first, then bumps the
version files, commits and tags the release, and publishes the GitHub Release
with the four installers, the Windows portable zip, the AppImage `.zsync` file,
the three plain CLI binaries, the signed updater files and `latest.json`. For the
AppImage, it embeds the update information in the `.upd_info` section and writes
the matching `.zsync` file with `zsyncmake` before publishing. A failed build or a missing CLI publishes nothing. A shared concurrency group and a tag-exists
check stop two runs from publishing the same version. Release notes come from
the commit subjects since the last tag.

Updater signing uses the `TAURI_SIGNING_PRIVATE_KEY` repository secret. The
matching public key is in `apps/desktop/src-tauri/tauri.conf.json` and the
private key is only in GitHub Actions secrets. The updater endpoint is
`https://github.com/NanoGraf31415926535/lumcroft/releases/latest/download/latest.json`.
It uses the repository's built-in `GITHUB_TOKEN` for the release. The Tauri v2
config stays at `apps/desktop/src-tauri/tauri.conf.json` with the bundle id
`dev.lumcroft.app`.

The macOS build uses the ad-hoc signing identity `-`, because Apple silicon
needs at least an ad-hoc signature to start an app. It is not signed with an
Apple Developer ID and it is not notarized. The Windows and Linux files are not
signed. Every system shows a warning the first time the app opens.

Builds are cached with `Swatinem/rust-cache` for the Rust target folder and the
npm cache of `actions/setup-node`.

## In-app updates

The desktop app checks the updater endpoint on launch and from the Library menu
(`Check for updates`) and the macOS app menu (`Check for Updates…`). A newer
version opens a calm in-app notice in the leather style with the version,
changes and an Update button. The notice shows download progress and offers a
restart after install; it never restarts while the person is reading. A check
while offline fails quietly and tries again later.

## Command line tool

Every installer includes the terminal reader, `lumcroft`, so installing the app
gives the tool with no second download. The release also attaches the three
plain binaries for people who want only the CLI.

| Platform | Inside the installer | How to run it |
| --- | --- | --- |
| macOS | `Lumcroft.app/Contents/Resources/lumcroft` (universal, ad-hoc signed) | Run `ln -sf /Applications/Lumcroft.app/Contents/Resources/lumcroft ~/.local/bin/lumcroft` to put it on your PATH. Then `lumcroft read book.epub` or `lumcroft shelf list`. |
| Windows | `lumcroft.exe` next to the app; the installer adds the folder to the user PATH | Open a new terminal and run `lumcroft read book.epub` or `lumcroft shelf list`. |
| Linux `.deb` | `/usr/bin/lumcroft` | Run `lumcroft read book.epub` or `lumcroft shelf list`. |
| Linux AppImage | `/usr/bin/lumcroft` inside the image | Run `./Lumcroft-Linux-x86_64.AppImage --appimage-extract`, then `./squashfs-root/usr/bin/lumcroft read book.epub`. |

The Help page inside the app has a `Command line tool` topic with the same
commands and the macOS Gatekeeper step.

The terminal uses the same signed in account and shelf as the desktop app and
the web reader. It reads the account that the app keeps in the system keychain
and reaches the same Neon shelf through the Worker, so a position, highlight,
note or setting made in one front end shows in the other. No second shelf is
made. Sign in once in the desktop app, then use `lumcroft` from a terminal. For
a test shelf file, pass `--shelf <path>`. For a development database set
`DATABASE_URL` and `PAGEFOLD_USER_ID` as before.

macOS Gatekeeper applies to unsigned tools. If macOS blocks `lumcroft`, allow
the app first with Control-click on Lumcroft in Applications and Open, then
open System Settings, Privacy & Security, and choose Open Anyway for lumcroft.
The app reports the same step in its Help page and on the download page.

## Install steps

These are the same steps the download page shows.

### macOS

1. Open the .dmg file.
2. Drag Lumcroft to the Applications folder.
3. In Applications, press and hold the Control key and click Lumcroft (or
   right-click it), then choose Open.
4. Click Open in the dialog. macOS remembers this choice for the next time.

The app is unsigned. If the dialog has no Open button, open System Settings,
then Privacy & Security, and choose Open Anyway for Lumcroft.

### Windows

1. Run the .exe file you downloaded.
2. If Microsoft Defender SmartScreen appears, click More info.
3. Click Run anyway.

Or use the portable zip: unzip `Lumcroft-Windows-X64-portable.zip` and run
`Lumcroft.exe`. No installation is needed.

### Linux

1. AppImage: make the file executable. In a terminal, run
   `chmod +x Lumcroft-Linux-x86_64.AppImage`. Or open Files, then Properties,
   then Permissions, and turn on Allow executing file as a program.
2. Double-click the AppImage to run it.
3. Or install the .deb package: in a terminal, run
   `sudo apt install ./Lumcroft-Linux-amd64.deb`, or open the file with your
   package manager.
4. Open Lumcroft from your applications menu.

## Same account, Worker and shelf

The desktop app talks to the same live service as the website. The default
address is the deployed Worker
`https://pagefold-fetch.artemsakhnyuk33.workers.dev`, set in
`crates/lumcroft-account/src/lib.rs`. Sign in uses the same Worker routes and
the same Neon Postgres shelf. The session token is kept in the system keychain.
The installed `lumcroft` reads that same keychain entry (`dev.pagefold.app`,
account `account`) and opens the remote shelf with the same token, so the
app, the terminal and the web reader share one shelf. `PAGEFOLD_API_URL` can
point a test or a local build at another service; a release build leaves it
unset and uses the live Worker.

## Self-hosting

The self-hosting route is unchanged. To run the app from source, follow
[docs/local-setup.md](local-setup.md) and `scripts/dev.sh` for the web app and
Worker, or run the desktop app from source:

```sh
cd apps/desktop
npm install
npm run tauri dev
```

The CLI, the local shelf file and the local development Worker still work as
described in the README and the other docs.
