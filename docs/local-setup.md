# Pagefold on your MacBook

This guide sets up Pagefold on one MacBook for one person. It uses free tools.
The local folder works with no account. Cloud connectors and a database are
optional.

The examples use the folder `~/pagefold`. Change the path if your copy lives
somewhere else.

```sh
cd ~/pagefold
```

## One command

From the repository root:

```sh
sh scripts/dev.sh
```

The script checks the tools below, installs the frontend packages, copies
`.env.example` to `.env` when `.env` is missing, and opens two Terminal windows:
one for the frontend and one for the backend. It never overwrites `.env`.

To see what it would do and change nothing:

```sh
sh scripts/dev.sh --dry-run
```

The rest of this guide does the same steps by hand, and then covers the
connectors.

## 1. Xcode command line tools

```sh
xcode-select --install
```

A window opens. Click Install and wait. Check it:

```sh
xcode-select -p
```

## 2. Rust with the stable toolchain

```sh
curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh
```

Press Return to accept the default. Then close Terminal and open it again. Set
the stable toolchain:

```sh
rustup default stable
```

Check it:

```sh
rustc --version
cargo --version
```

## 3. Node 20 or newer

If you have Homebrew:

```sh
brew install node
```

Otherwise download the installer from nodejs.org. Check it:

```sh
node --version
npm --version
```

`node --version` must print v20 or a larger number.

## 4. The tauri command

This takes a few minutes:

```sh
cargo install tauri-cli --version "^2" --locked
```

Check it:

```sh
cargo tauri --version
```

The window folder also has the Tauri command in its own packages, so
`npm run tauri dev` works after `npm install` even without this step. The
command above is still useful for `cargo tauri build`.

## 5. Build and run the app window

```sh
cd apps/desktop
npm install
npm run tauri dev
```

The first build takes a few minutes. The Pagefold window opens when it is
ready. Press Control and C in the Terminal window to stop it.

## 6. Build the terminal reader

From the repository root:

```sh
cargo build -p pagefold-cli
```

Read a book:

```sh
cargo run -p pagefold-cli -- read book.epub
```

With no file, `read` shows the shelf as a list:

```sh
cargo run -p pagefold-cli -- read
```

## Where the shelf lives

The shelf is one file on macOS:

```
~/Library/Application Support/Pagefold/shelf.json
```

Books, reading positions, highlights, notes, bookmarks, settings and saved
pages are in that file. The window and the terminal use the same file, so a
position set in one shows in the other. Cover images sit in a folder next to it.

The `--shelf <path>` flag points the terminal at another shelf file. The
`PAGEFOLD_SHELF` environment variable does the same for the window.

## Connectors

Every connector reads the same `.env` file in the repository root. The names
are in `.env.example`. Copy it once:

```sh
cp .env.example .env
```

Sign in, saved tokens and the account screen belong to a later piece. These
steps only prepare the keys and the folder, so the connector can be added
without a second trip to the console.

### Local folder

This is the default. A local folder needs no setup and no keys.

Books are plain files: EPUB, PDF, Markdown, text and the other formats Pagefold
reads. Put them anywhere you like and open them with the window or the terminal.

### Google Drive

**What it is for.** Open books from your Google Drive, and add a file you pick
in the Google Picker.

**What it needs on your machine.** A Google account, a browser, and a project
in the Google Cloud console. The keys stay on this Mac.

**The environment names it reads.** `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET`.

The app asks for the narrow `drive.file` scope and shows the Google Picker. The
app then reaches only the files you choose in the Picker. The wider Drive scope
is restricted, and a restricted scope brings a yearly security review that
costs money. `drive.file` is not restricted, so this guide stays on it.

**Steps.**

1. Open <https://console.cloud.google.com> and sign in.
2. Make a project. Name it Pagefold and click Create.
3. Open **APIs and services**, then **Library**, search for Google Drive API,
   and click Enable.
4. Open **APIs and services**, then **OAuth consent screen**. Choose External,
   fill in the app name and your email, and add your own address as a test
   user.
5. Open **APIs and services**, then **Credentials**, click **Create
   credentials**, and choose **OAuth client ID**.
6. Choose the application type **Desktop app**. Add
   `http://localhost:1420/callback` as an authorized redirect URI. Click
   Create.
7. Copy the client ID into `.env` as `GOOGLE_CLIENT_ID`.
8. Copy the client secret into `.env` as `GOOGLE_CLIENT_SECRET`.

A Desktop client is a public client. Google's own guide says the client secret
for an installed app is not treated as a secret, so it can sit in `.env` on
your Mac. Google still asks for it when the app trades the login code for a
token, so keep both names.

For the Picker, the type **Web application** also works. Then the redirect URI
above is required, and the secret is a real secret that stays local.

### OneDrive

**What it is for.** Open books from your OneDrive app folder.

**What it needs on your machine.** A Microsoft account and a browser. The keys
stay on this Mac.

**The environment names it reads.** `ONEDRIVE_CLIENT_ID` and
`ONEDRIVE_CLIENT_SECRET`.

The app asks for `Files.ReadWrite.AppFolder` and `offline_access`. It reaches
its own folder in your OneDrive, not the whole drive.

**Steps.**

1. Open <https://entra.microsoft.com> and sign in.
2. Open **App registrations** and click **New registration**.
3. Name it Pagefold. Under supported account types, choose the personal
   Microsoft accounts option, with work accounts too if you need them.
4. Click **Register**.
5. Open **Authentication**, then **Add a platform**, and choose **Mobile and
   desktop applications**.
6. Add `http://localhost:1420/callback` as a redirect URI. Tick **Allow public
   client flows**. Save.
7. Open **API permissions**, then **Add a permission**, then **Microsoft
   Graph**, then **Delegated permissions**. Add `Files.ReadWrite.AppFolder` and
   `offline_access`. Click Add permissions.
8. Open **Certificates and secrets**, click **New client secret**, and copy the
   value at once. It is shown one time.
9. Copy the application (client) ID into `.env` as `ONEDRIVE_CLIENT_ID`.
10. Copy the client secret value into `.env` as `ONEDRIVE_CLIENT_SECRET`.

### Dropbox

**What it is for.** Open books from the Pagefold folder in your Dropbox.

**What it needs on your machine.** A Dropbox account and a browser. The keys
stay on this Mac.

**The environment names it reads.** `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`.
Dropbox calls these the app key and the app secret.

The app uses the App folder access type, so it sees one folder that Dropbox
makes for it. It asks for `files.content.read` and `files.content.write`.

**Steps.**

1. Open <https://www.dropbox.com/developers/apps> and sign in.
2. Click **Create app**.
3. Choose **Scoped access**.
4. Choose **App folder**. Name the app Pagefold. Click Create app.
5. Open the **Permissions** tab. Tick `files.content.read` and
   `files.content.write`. Click Submit.
6. Open the **Settings** tab. Add `http://localhost:1420/callback` as a
   redirect URI.
7. Copy the app key into `.env` as `DROPBOX_APP_KEY`.
8. Copy the app secret into `.env` as `DROPBOX_APP_SECRET`.

While the app is in development mode, only you can link it. That is enough for
one person.

### iCloud Drive

**What it is for.** Open books that sit in your iCloud Drive.

**What it needs on your machine.** A Mac with iCloud Drive turned on in System
Settings. No keys and no login: the folder belongs to your macOS account.

**The environment names it reads.** None.

**Steps.**

1. Open Finder.
2. Open the Go menu, choose **Go to Folder**, and paste
   `~/Library/Mobile Documents/com~apple~CloudDocs`.
3. Put your books in that folder, or in a folder inside it.
4. Open the book from Pagefold with the file dialog, or add it with
   `cargo run -p pagefold-cli -- shelf add <path>`.

This connector is macOS only. A Windows or Linux build cannot use this path.

### Neon Postgres

**The app does not read the database yet.** This section prepares the ground.
Nothing in the window or the terminal opens this connection today.

The database is meant to hold the reading positions, the highlights, the notes
and the library list, so a second device can pick up where you stopped.

**What it is for.** One Postgres database in the cloud, for those four things.

**What it needs on your machine.** A Neon account and a browser.

**The environment names it reads.** `DATABASE_URL`, and `DATABASE_SSL` if your
client reads a separate flag.

**Steps.**

1. Open <https://neon.tech> and sign in.
2. Click **New Project**. Name it pagefold and pick the region closest to you.
3. Open the project dashboard and click **Connect**.
4. Copy the pooled connection string. Its host contains `-pooler`.
5. Put it in `.env` as `DATABASE_URL`.
6. If your client reads a separate flag, set `DATABASE_SSL=require`. The string
   itself usually ends with `sslmode=require`, which is enough.

The connection string contains the database password. `.env` is ignored by git
for that reason, so keep it out of commits. `.env.example` holds the same names
with empty values, and that file is safe to commit.

## Left out on purpose

This guide leaves out organisations, single sign on, an admin console, team
roles, billing and the yearly security review.

It is one person and one machine, so the parts a company needs are a choice
left for later, not a gap.
