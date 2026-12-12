# Pagefold on your iPhone

This guide builds Pagefold for your iPhone and for your MacBook. It uses only
free tools. You do not need a paid Apple account.

You need: a MacBook with Xcode, an iPhone, a cable to connect them, and your
Apple ID.

Open **Terminal** first: press Command and Space, type `Terminal`, press Return.
Keep this window open. Copy one command at a time, paste it, and press Return.

## 1. Install Rust

```sh
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
```

Press Return to accept the default. Then close Terminal and open it again, so it
knows where Rust is.

Check it:

```sh
cargo --version
```

## 2. Add the iPhone target

```sh
rustup target add aarch64-apple-ios
```

## 3. Install the Tauri command

This takes a few minutes.

```sh
cargo install tauri-cli --version "^2" --locked
```

Check it:

```sh
cargo tauri --version
```

## 4. Install Homebrew and the iOS helpers

If you do not have Homebrew yet:

```sh
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

Then:

```sh
brew install cocoapods xcodegen
```

## 5. Get the Pagefold code

```sh
cd ~
git clone https://github.com/NanoGraf31415926535/pagefold.git
cd pagefold/apps/desktop
npm install
```

## 6. Make the Xcode project

This is needed once. It writes the Xcode project into
`src-tauri/gen/apple` and takes a few minutes.

```sh
cargo tauri ios init
```

Then make the app icon for the phone:

```sh
cargo tauri icon src-tauri/icons/icon.png
```

This uses the icon that is already in the repo and writes the picture sizes
that iOS needs into `src-tauri/gen/apple/Assets.xcassets`. You run it once.

## 7. Connect the iPhone

1. Connect the iPhone to the MacBook with the cable.
2. Unlock the iPhone.
3. If the iPhone asks to trust the computer, tap **Trust**.

## 8. Run Pagefold on the iPhone

```sh
cargo tauri ios dev
```

Pick your iPhone from the list. The first build takes 5 to 15 minutes. Pagefold
then opens on the phone.

If the build stops with a signing error, do the next step.

## 9. Sign with your own Apple ID

You do this in Xcode, once.

1. Open Xcode.
2. Choose **File → Open** and open
   `pagefold/apps/desktop/src-tauri/gen/apple/Pagefold.xcodeproj`.
3. Click the **Pagefold** project in the left column, then the **Pagefold_iOS**
   target.
4. Open **Signing & Capabilities**.
5. Tick **Automatically manage signing**.
6. In **Team**, choose your name. If your name is not there, choose
   **Add an Account**, sign in with your Apple ID, and come back. A free account
   is enough; it is called a **Personal Team**.
7. If Xcode says the bundle identifier is already used, change
   `dev.pagefold.app` to `dev.pagefold.app1` (or any other ending).

Now run `cargo tauri ios dev` again.

On the iPhone, the first time only: open **Settings → General → VPN & Device
Management**, tap your Apple ID, and tap **Trust**.

### The free build stops after 7 days

A free Personal Team signs the app for 7 days. After that the app does not open
until you install it again. Connect the phone and run:

```sh
cargo tauri ios dev
```

The paid Apple Developer Program ($99 a year) signs for a year instead.

## 10. Put books on the phone

Two ways, both without a cable:

* Open the **Files** app, open **On My iPhone → Pagefold**, and copy EPUB, PDF,
  HTML, Markdown or text files there. They appear on the Pagefold start screen
  under **In Pagefold's folder**.
* Share a file to the phone from another app and choose **Pagefold**. The file
  is copied into Pagefold and appears on the start screen.

Web pages work the same as on the Mac: paste a link into the field on the start
screen.

## Run the Mac app

From the same folder:

```sh
cd ~/pagefold/apps/desktop
```

To develop with live reload:

```sh
cargo tauri dev
```

To build the app you keep:

```sh
cargo tauri build
```

The built app is in `src-tauri/target/release/bundle/macos/Pagefold.app`.

## If something goes wrong

* `command not found: cargo` — close Terminal, open it again, and try again.
* The iPhone does not show in the list — unlock it, replug the cable, and open
  Xcode → **Window → Devices and Simulators** once.
* The Xcode project is missing or broken — delete
  `src-tauri/gen/apple` and run `cargo tauri ios init` again, then
  `cargo tauri icon src-tauri/icons/icon.png`.
* Xcode says the app icon is missing — run
  `cargo tauri icon src-tauri/icons/icon.png` from
  `~/pagefold/apps/desktop`.
* A file does not show under **In Pagefold's folder** — check the ending. The
  reader opens `.txt`, `.md`, `.markdown`, `.html`, `.htm`, `.epub`, `.docx`,
  `.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif` and `.bmp`.
