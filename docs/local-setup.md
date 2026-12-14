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

## Space on your Mac

A checkout from git is small. The build output is what takes space. These
numbers come from a Linux test machine. A Mac uses a similar amount.

### What a checkout and a build take

| What | Size |
| --- | --- |
| Shallow clone, no build output | 19 MB |
| Shallow clone `.git` folder | 4.9 MB |
| `apps/desktop/node_modules` after `npm install` | 65 MB |
| Built frontend in `apps/desktop/dist` | 984 KB, 24 files |
| Fresh debug `target` | 1.6 GB |
| Release `target` with the small profile | 584 MB |
| `apps/desktop/src-tauri/target` after `cargo check` | 238 MB |
| App icon | 1.1 KB |
| `target` after a long run with tests and rebuilds | 8.6 GB |
| Full checkout after that long run | about 8.9 GB |
| Release command line binary | 7.3 MB |

TypeScript takes 23 MB of `node_modules`, the Tauri packages take 22 MB and
esbuild takes 11 MB. The frontend output is 946,736 bytes in total. The fonts
inside it are 668,891 bytes.

The window build also makes one app binary. It is built from the same Rust code
on the Mac. Measure it after `npm run tauri build` with
`du -sh apps/desktop/src-tauri/target/release/bundle`.

The repository in git is small. The space is local build output only. A folder
with a full Rust build is more than 200 MB. The copy you keep, with no build
output, is under 100 MB.

### Get the space back

From the repository root:

```sh
cd ~/Desktop/Work/pagefold
cargo clean
rm -rf apps/desktop/node_modules
rm -rf apps/desktop/src-tauri/target
```

`cargo clean` at the root cleans the workspace `target`. The desktop window has
its own `target`, so the third command removes that one. `npm install` puts the
packages back when you need them.

### Keep a smaller copy

A shallow clone has the files and one commit, without the full history:

```sh
git clone --depth 1 https://github.com/NanoGraf31415926535/pagefold.git pagefold-small
```

The measured shallow clone is 19 MB. Build output is not in git. The
`.gitignore` file keeps `target`, `node_modules` and `dist` out of every commit,
so a clone never brings them.

### Find what is big

On the Mac, start at your home folder:

```sh
du -sh ~/Desktop/Work/pagefold
```

Then look inside the folder:

```sh
cd ~/Desktop/Work/pagefold
du -sh *
du -sh apps/desktop/*
du -sh apps/desktop/node_modules/*
```

Run `du -sh * | sort -hr | head -10` to see the ten largest folders first. The
same command works on any folder. If you use a tool such as `cgx`, it shows the
same sizes in a window.

### Start after a clean

```sh
cd ~/Desktop/Work/pagefold/apps/desktop
npm install
npm run tauri dev
```

The first build after a clean is slow. It compiles every Rust library again.
Later builds reuse the files in `target` and start much faster.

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

When `DATABASE_URL` is set and the database answers, the same shelf lives in
Neon Postgres instead. The section below has the details.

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

**What it is for.** One Postgres database in the cloud, so the same shelf can
be reached from more than one place. The app reads it when `DATABASE_URL` is
set; the section below has the switch.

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

## Storage: the local file or a Neon database

The shelf keeps books, collections, positions, highlights, notes, bookmarks,
saved pages and settings. It has two places to keep them, and the app, the
command line tool and the terminal reader pick one at start.

- `DATABASE_URL` is set and the database answers: the shelf lives in Neon
  Postgres.
- `DATABASE_URL` is not set: the shelf lives in `shelf.json` in the Pagefold
  data folder, as it always did.
- `DATABASE_URL` is set but the database does not answer: the shelf lives in
  `shelf.json`, one clear line says why, and every write still lands in the
  file. The start is never blocked and no window opens.

The address is read from the environment, and from `.env` at the repo root when
it exists. `.env.example` shows the name.

### Tables

The database keeps the same document as the file, under the same schema
version (`pagefold-shelf` `SCHEMA_VERSION`), so a migration reaches both.

| Table | What it holds |
| --- | --- |
| `pagefold_shelf` | One row, `id = 'shelf'`, with the whole shelf in `data jsonb` |
| `pagefold_schema` | One row with the `version` of the shelf document |

The tables are made on the first connect.

### Commands

- `pagefold shelf status` prints the mode, where the data lives, and the reason
  when the local file is used.
- `pagefold shelf sync --to-database` copies the local shelf into the database
  once. The copy goes one way: the database keeps what it already has, and the
  local file is not changed. The database starts empty, so run the command once
  after you set `DATABASE_URL`.

### When the database is down

Nothing stops. Use the app and the terminal as usual; everything is written to
`shelf.json`. `pagefold shelf status` shows the reason, and the Storage card in
Settings shows the same words. When the database answers again, the next start
uses it. Run `pagefold shelf sync --to-database` to copy the work you did while
it was down.
