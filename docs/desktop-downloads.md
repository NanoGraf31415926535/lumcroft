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
| Linux | `Lumcroft-Linux-x86_64.AppImage` | Portable AppImage for x86_64 |
| Linux | `Lumcroft-Linux-amd64.deb` | Debian package for amd64 |

Each direct link has the form
`https://github.com/NanoGraf31415926535/lumcroft/releases/latest/download/<file>`.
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

The workflow builds macOS, Windows and Linux installers first, then bumps the
version files, commits and tags the release, and publishes the GitHub Release
with the four installers plus the signed updater files and `latest.json`. A
failed build publishes nothing. A shared concurrency group and a tag-exists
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
`PAGEFOLD_API_URL` can point a test or a local build at another service; a
release build leaves it unset and uses the live Worker.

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
