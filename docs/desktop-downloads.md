# Desktop downloads

Lumcroft ships free desktop apps for macOS, Windows and Linux. The installers
are built in CI and attached to a GitHub Release. They are unsigned, and there
is no App Store or Play Store listing. There is no phone app to download; on a
phone, open the site in a browser.

## Where the files are

- Download page: <https://pagefold-23p.pages.dev/download.html>
- Latest release: <https://github.com/NanoGraf31415926535/pagefold/releases/latest>

| Platform | File | Bundle |
| --- | --- | --- |
| macOS | `Lumcroft-macOS-universal.dmg` | Universal .dmg for Apple silicon and Intel, app id `dev.lumcroft.app` |
| Windows | `Lumcroft-Windows-x64-setup.exe` | NSIS .exe installer for 64-bit Windows 10 and 11 |
| Linux | `Lumcroft-Linux-x86_64.AppImage` | Portable AppImage for x86_64 |
| Linux | `Lumcroft-Linux-amd64.deb` | Debian package for amd64 |

Each direct link has the form
`https://github.com/NanoGraf31415926535/pagefold/releases/latest/download/<file>`.
The download page asks the GitHub API for the live file sizes and falls back to
the sizes written in `apps/desktop/src/site/releases.ts`.

## Build and release

The workflow is `.github/workflows/release.yml`. It runs when a tag that starts
with `v` is pushed, for example:

```sh
git tag v0.1.0
git push origin v0.1.0
```

It builds on `macos-latest`, `windows-latest` and `ubuntu-latest`, uploads the
files as workflow artifacts, and then attaches them to the GitHub Release for
the tag. It uses the repository's built-in `GITHUB_TOKEN` only. No secret is
needed. The Tauri v2 config stays at `apps/desktop/src-tauri/tauri.conf.json`
with the bundle id `dev.lumcroft.app`.

The macOS build uses the ad-hoc signing identity `-`, because Apple silicon
needs at least an ad-hoc signature to start an app. It is not signed with an
Apple Developer ID and it is not notarized. The Windows and Linux files are not
signed. Every system shows a warning the first time the app opens.

Builds are cached with `Swatinem/rust-cache` for the Rust target folder and the
npm cache of `actions/setup-node`.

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
