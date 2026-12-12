# Pagefold security review

Date: 12 December 2026
Reviewed commit: fb1cd56 (branch main, public repo NanoGraf31415926535/pagefold)
Scope: crates/pagefold-core, crates/pagefold-store, crates/pagefold-web, crates/pagefold-cli, apps/desktop (Tauri 2 + iOS).
Not reviewed: Android. The repo has no Android project. Android rules below are requirements, not findings.

The `crates/pagefold-core` parsers are being edited in another chat. Line numbers are for commit fb1cd56 and may move.

## Threat model

The attacker is the author of a file or a web page that the user opens. The file arrives by download, email, AirDrop, a share sheet, a cloud drive, or a link in the address field.

What the attacker wants:

- Run code on the device through a parser or through the web view.
- Read files the reader can reach: documents, keys, browser data, app state.
- Make the app send requests to hosts the user cannot reach: localhost, the local network, the cloud metadata service.
- Break the app so it cannot be used, or so a file cannot be read.
- Once accounts and connectors exist: steal OAuth tokens or a session, and read the user's cloud files.

What the attacker can reach today:

- Every file the user opens, plus every file the app process can read on desktop.
- The network, through the page and image fetcher.
- The Tauri commands, if the attacker can run script in the app web view. The renderer builds the DOM with `textContent`, so no script injection path is known today. A missing CSP means that one mistake becomes a full local file read.

Out of scope: a local attacker with the device unlocked, a compromised OS, and a malicious update channel.

## Findings

How I grade:

- High: reads data the attacker should not have, runs code, or makes any untrusted file crash the app.
- Medium: a missing control that needs a second step to cause harm, or a weakness the new features will turn into a high.
- Low: hardening, defence in depth, supply chain.

Count: 3 high, 5 medium, 6 low.

### H1. Server side request forgery in the web fetcher

Where:

- `crates/pagefold-web/src/lib.rs:142` `parse_url`
- `crates/pagefold-web/src/fetch.rs:46` and `:54` (client builders), `:49` and `:57` (`Policy::limited(10)`)
- `crates/pagefold-web/src/images.rs:56` (image fetch)

What it is. Any `http` or `https` URL is accepted. The host is never resolved and the IP is never checked. Redirects are followed up to 10 times, and each hop is not checked. So Pagefold will fetch `http://127.0.0.1:8080/admin`, `http://192.168.1.1/`, `http://169.254.169.254/latest/meta-data/`, `http://[::1]:9200/`, and any hostname that resolves to a private address.

Why high. A page the user opens decides which internal URLs the app calls, with GET and with the app's network position. This reaches router admin pages, local dev servers, Docker and Ollama APIs, and cloud metadata on a desktop VM. The response is stored in the app cache, so a redirect to metadata also writes the metadata body to disk. The impact is blind today, but the connectors in feature 2 will reuse this client with tokens attached, and then it becomes token theft.

Fix:

1. Before the request, resolve every host name, keep the IPs, and connect to the IP you checked. Reject any address in 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.0.0.0/24, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/4, 240.0.0.0/4, ::1, fc00::/7, fe80::/10, and ::ffff:0:0/96 mapped IPv4. Reject the names `localhost`, `*.localhost`, `*.local`, and `*.internal`.
2. Replace `Policy::limited(10)` with `Policy::custom`. In the policy, call the same check on every hop. Cap at 5 hops. Drop `Authorization`, `Cookie`, and `Proxy-Authorization` on a host change.
3. Apply the same check to `image()` and to every image URL in `images::attach`.
4. Add a test that opens `http://169.254.169.254/` and expects an error, and a redirect test from a public host to `http://127.0.0.1/`.
5. Do not add a user override. A reader does not need to fetch loopback addresses. If a developer needs it, gate it on a debug build.

### H2. Unbounded decompression and allocation from untrusted files

Where:

- `crates/pagefold-core/src/parsers/epub.rs:213` `read_bytes`, `:220` `read_to_end`
- `crates/pagefold-core/src/parsers/docx.rs:394` `read_text`, `:400` `read_to_string`
- `crates/pagefold-core/src/detect.rs:111` opens the archive, `:114` reads the `mimetype` entry
- `crates/pagefold-core/src/parsers/mod.rs:20` `fs::read` on the whole file
- `crates/pagefold-core/src/split.rs:43` calls `block.plain_text()` twice per block

What it is. Every byte of the file is read into memory first. Then each zip entry is read to the end with no cap. The zip crate trusts the size in the central directory, and this code does not use `entry.size()` or a limited reader. A 1 MB zip can declare and produce many GB. The `mimetype` probe in `detect` runs before any format decision, so it also runs on a hostile zip.

The text path multiplies memory. A 200 MB log becomes a `String`, then paragraph strings, then a chapter model, then JSON for the cache, then UTF-16 in the web view. Each stage is a full copy. A 200 MB file can need more than 1 GB.

Why high. Any file the user opens can kill the app. On iOS the system kills it for memory, and the user sees a crash with no message. The start screen lists files from the Files folder, so a shared file is one tap away. This is reachable by accident, not only by an attacker.

Fix:

1. Add `MAX_INPUT_BYTES = 64 * 1024 * 1024` in `parsers::parse_path` and `parse_bytes`. Stat the file first. Read with `File::take(MAX_INPUT_BYTES + 1)` and reject when the extra byte is present. Return `Error::InvalidDocument` with a message that names the limit.
2. Add a zip budget: `MAX_ENTRIES = 512`, `MAX_ENTRY_BYTES = 8 * 1024 * 1024`, `MAX_TOTAL_BYTES = 32 * 1024 * 1024`, `MAX_RATIO = 100`. Check `entry.size()` and then read with `entry.take(MAX_ENTRY_BYTES + 1)`. Sum the bytes read across entries and stop at the total. Reject when the declared size is larger than the cap, and reject when the bytes read exceed it even if the declaration said otherwise.
3. Use one helper `read_entry_capped(archive, name, budget)` in a new `parsers/limits.rs`, and use it in epub, docx, and detect. Do not change the format logic.
4. Reject entry names that start with `/`, contain `..`, or contain a backslash. `resolve_path` at `epub.rs:239` already keeps lookups inside the archive, but this must be explicit and tested.
5. In `split.rs`, count words without cloning the text. `block_words` calls `plain_text()`, which allocates the whole paragraph. Count on `&str` slices instead, and call it once per block.
6. Cap text input at 32 MB and return a clear message for a large log, for example `"This file is larger than 32 MB. It was not opened."`
7. Cap the document model: 200,000 blocks and 50 MB of text in total. Stop with an error, not a panic.

### H3. Arbitrary local file read through an image source

Where:

- `crates/pagefold-core/src/parsers/mod.rs:70` `resolve_href`, `:105` `fs::read`
- `crates/pagefold-core/src/parsers/html.rs:185` image source
- `crates/pagefold-core/src/parsers/markdown.rs:257` image source

What it is. When an HTML or Markdown file is parsed from disk, `<img src>` and `![]()` are joined to the folder of the document. `resolve_href` only blocks `http`, `https`, `data`, and `mailto`. It accepts an absolute path such as `/etc/passwd` or `~` style traversal such as `../../../../home/user/.ssh/id_rsa`. `Path::join` with an absolute path replaces the base. Then `fs::read` reads the target and `ImageAsset::from_bytes` base64 encodes it into the document, up to 4 MB.

Impact. A downloaded `.md` or `.html` file reads any file the app can read and shows it inside the book. On desktop the app runs as the user, so this reaches documents, keys, and browser profile files. On a phone it reaches the app container and the shared Documents folder. The bytes also go to `library.json` when the file happens to be the cover, and they will travel with a share or a connector later.

Fix:

1. Canonicalise the document folder once. Canonicalise the candidate. Require `candidate.starts_with(&folder)` after canonicalisation, and reject symlinks that leave the folder. Use `std::fs::canonicalize` and compare components.
2. Reject any href that is absolute, starts with `~`, contains a `..` component after percent decoding, or has a scheme other than none. Keep the existing remote and `data` skip.
3. Allow only image extensions: png, jpg, jpeg, gif, webp, bmp, tif, tiff, avif, svg. Do not read a file just because its name was in an image tag.
4. Check the size with `metadata()` before `fs::read`. Do not read more than 4 MB.
5. Add a test with `![x](/etc/passwd)` and `![x](../../secret.txt)` and expect an empty image with a note.

### M1. The 4 MB image cap does not cap pixels

Where: `crates/pagefold-core/src/model.rs:12` and `:196`, `crates/pagefold-web/src/images.rs:86` and `:104`

The cap is on base64 bytes, not on decoded pixels. A 4 MB PNG can declare 30000 x 30000 pixels. The bytes pass the cap and go into an `<img>` element in the web view, and WebKit allocates about 3.6 GB for the bitmap. The app dies.

Fix: read the image header only, in Rust, before embedding. For PNG read IHDR, for JPEG walk to SOF0 to SOF3, for GIF read the logical screen, for WebP read VP8X, VP8, or VP8L. Reject width or height above 12000, or width x height above 40,000,000. Reject when the header cannot be read. Also cap the base64 decode input in `images.rs:119` before decoding, not after.

### M2. No content security policy in the Tauri web view

Where: `apps/desktop/src-tauri/tauri.conf.json:26` `"csp": null`

The web view has no policy. It also has IPC access to `open_book` with any path (`apps/desktop/src-tauri/src/lib.rs:110`) and to `read_clipboard` (`:197`). No script injection path is known today, because `render.ts` and `text.ts` build nodes with `createElement` and `textContent`. The policy is the control that keeps it that way.

Fix: set a policy. Keep `default-src 'none'`, `script-src 'self'`, `style-src 'self'`, `img-src 'self' data: blob:`, `font-src 'self'`, `connect-src 'self' ipc: http://ipc.localhost`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-ancestors 'none'`. Add the Tauri IPC origins from the Tauri 2 guide. Do not add `'unsafe-inline'` or `'unsafe-eval'`. Test the start screen, a book with images, and the settings panel after the change.

### M3. Broad IPC: any file path and the clipboard

Where: `apps/desktop/src-tauri/src/lib.rs:110` `open_book`, `:197` `read_clipboard`, `apps/desktop/src-tauri/capabilities/default.json:7` to `:11`

`open_book` accepts any string path from the front end and reads it. `read_clipboard` reads the clipboard with no user gesture. Any script in the web view gets both. The clipboard often holds passwords and one time codes. Today the front end is trusted, so this is defence in depth.

Fix: keep an allow list of opened paths in Rust. `open_book` accepts a path only when it was returned by the dialog plugin, came from the recent list, came from `phone_files`, or came from a drag and drop event. Canonicalise and check that the extension is openable. Record the clipboard read behind a user gesture: pass a flag set by the paste button and invalidate it after one use. If the clipboard is only needed for the address field, replace the command with a Rust side paste into the field and keep the text out of the web view. Remove `clipboard-manager:allow-read-text` from the capability if the command is not needed. Keep `core:default`, but replace it with the exact core permissions the window uses.

### M4. Link schemes from documents are not allow listed

Where: `crates/pagefold-core/src/parsers/html.rs:227` to `:235`, `crates/pagefold-core/src/parsers/markdown.rs:165`, `apps/desktop/src/text.ts:35`, `apps/desktop/src/reader.ts:659`

`Style::Link` keeps any href, including `javascript:` and `data:`. `text.ts` assigns it to `anchor.href`. The only thing that stops execution is the click handler at `reader.ts:659`, which calls `preventDefault` and sends the href to `open_external`, and that rejects non `http` and `https`. This is one refactor away from script execution inside an app that can read any file.

Fix: validate at parse time in both parsers. Keep a link only when the scheme is `http`, `https`, `mailto`, or no scheme at all, and keep relative links only as display text. Validate again in `text.ts` before setting `href`, and do not set `href` at all: store the target in a data attribute and let the click handler read it. Then `javascript:` cannot be a live href.

### M5. Deep nesting recurses on the stack

Where: `crates/pagefold-core/src/parsers/html.rs:74` and `:215`, `crates/pagefold-web/src/extract.rs:320` and `:430`

`walk`, `collect`, and `collect_inline` are recursive and follow the DOM depth. A page or file with 50,000 nested elements overflows the stack. A Rust stack overflow aborts the process, so this is a crash, not an error.

Fix: add a depth counter with a limit of 512. Stop descending past the limit and keep the text already collected. Add a test with 10,000 nested `div` elements.

### L1. Plain HTTP is allowed and ignores iOS App Transport Security

Where: `crates/pagefold-web/src/lib.rs:157`

`http` is accepted. iOS ATS applies to URLSession, not to rustls in reqwest, so the app fetches cleartext pages and images even with ATS on. This is a design choice for a reader, but it must never apply to accounts or connectors.

Fix: keep `http` for page reading and show a warning in the loading screen. Force `https` for every auth, token, and API call. Do not add an ATS exception. Only accept `http` for the page itself, never for images from an `https` page (mixed content).

### L2. The web cache key is a predictable hash and the URL is not checked

Where: `apps/desktop/src-tauri/src/lib.rs:365` `cache_file`, `:372` `DefaultHasher`

The file name is `DefaultHasher` of the URL, which is SipHash with fixed keys, so it is predictable. A collision returns another URL's document. `read_cache` does not check that the stored `metadata.source` matches the requested URL.

Fix: use SHA-256 of the URL for the name and store the URL inside the file. On read, compare the stored URL and ignore a mismatch. Also cap the cache: 200 files or 200 MB, delete oldest first.

### L3. No lock files and unpinned CI actions

Where: repo root has no `Cargo.lock` and no `package-lock.json`. `.github/workflows/ci.yml:18`, `:34`, `:50` use `actions/checkout@v4`, `:38` and `:66` run `npm install`.

Every build resolves new transitive versions. A compromised crate or npm package reaches the app. This is an app, so the lock files belong in the repo.

Fix: commit `Cargo.lock` and `package-lock.json`. Use `npm ci`. Pin each action to a full commit SHA. Add `cargo audit` and `npm audit --omit=dev` to CI as a non blocking first step, then make them blocking.

### L4. Image media types are not allow listed

Where: `crates/pagefold-core/src/model.rs` `ImageAsset`, `apps/desktop/src/render.ts:12`, `apps/desktop/src/start.ts:38`

`media_type` comes from the document, for an EPUB from the OPF `media-type` attribute, and it is put straight into a `data:` URL. A value of `image/svg+xml` is accepted. Scripts do not run in an `<img>`, so this is not a vulnerability today, but the value is unvalidated.

Fix: allow only `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `image/bmp`, `image/tiff`, and `image/avif`, both when storing a cover and when building the `src`. Default to `image/png` otherwise.

### L5. Local state files have no protection class or permissions

Where: `crates/pagefold-store/src/lib.rs:167` `write_json`, `:173` `fs::write`, `apps/desktop/src-tauri/Info.ios.plist:12`

`settings.json`, `library.json`, and `web-cache/*.json` hold book titles, file paths, reading history, page text, and base64 images. They are written with the default permissions, which is often 0644 on desktop. There is no iOS data protection class and no exclusion from iCloud backup. The cache is on disk in plain text.

Fix: write with mode 0600 on Unix, and set `NSFileProtectionComplete` for the store and the cache on iOS, or the app wide default in the entitlements. Exclude `web-cache` from backup. Keep tokens out of these files, always. On Android use app private storage, not external storage.

### L6. Small hardening items

- `apps/desktop/src-tauri/src/lib.rs:312` `open_external` checks only the string prefix. Parse with `Url`, require the `http` or `https` scheme and a host, and reject `http://user:pass@host` and `http://host` with control characters. Low.
- `crates/pagefold-cli/src/main.rs:55` `pagefold-cli web` is a ready made SSRF tool for scripts. Share the URL policy from H1 with the CLI, and document that the CLI trusts its arguments.
- `crates/pagefold-cli/src/main.rs:44` `dump` prints base64 images to stdout. Keep it, but note that it writes document content to a pipe or a file.
- `apps/desktop/src-tauri/gen/apple/project.yml` sets `RUST_LOG: info` and `RUST_BACKTRACE: full` in the scheme. Keep these in debug only, and never enable a log target that prints request headers.
- No privacy manifest (`PrivacyInfo.xcprivacy`) in the iOS project. Required for the store if the app uses required reason APIs. Add one before submission.
- `UIFileSharingEnabled` is true at `Info.ios.plist:12`. This is intended, but it means any file can be placed in the reader's folder. It makes the parser limits in H2 and H3 more important, not less.

## Rules for feature 1: accounts

The local account must work with no server. A local account is a local profile. It is not an identity and it must not unlock anything remote. It must not be described to the user as protection for cloud data.

### OAuth

1. Use the authorization code flow with PKCE, S256 only. Generate the verifier with 32 random bytes from the OS CSPRNG. Never use `plain`.
2. Send a `state` of 32 random bytes. Compare it in constant time on return. Reject a missing or different state.
3. Send a `nonce` for OpenID Connect providers. Verify it in the ID token.
4. No client secret in the app, ever. Not in the binary, not in a plist, not in a config file, not in the repo. Google: iOS client with the bundle id and Android client with the package name and signing certificate. Microsoft: public client with PKCE. Dropbox: the PKCE flow with the app key only.
5. Apple: use `ASAuthorizationAppleIDProvider` and the native sheet. Send the identity token and code to the server. The server verifies the signature against Apple's keys, then exchanges the code with its own key. Do not put an Apple secret in the app.
6. Do the token exchange in Rust. The front end must never see a code, an access token, an ID token, or a refresh token. Commands take an opaque connection id.
7. Open the provider page in the system browser, never in the app web view. On iOS use `ASWebAuthenticationSession`. On Android use Custom Tabs. On desktop use the system browser with a loopback redirect.
8. Desktop loopback: bind to `127.0.0.1` on a random port, accept one request, require the exact path, check `state`, close the listener, and time out after 5 minutes.
9. Register exact redirect URIs. No wildcard, no open redirect on the server side. Reject any callback whose URI does not match byte for byte.
10. Verify the ID token: signature, `iss`, `aud`, `exp`, `iat`, `nonce`, and the email verification claim when email is used.
11. Request the smallest scope. Google Drive: `drive.file`. Microsoft: `Files.ReadWrite.AppFolder` and `offline_access`. Dropbox: `files.content.read` with app folder access. Do not ask for full drive access at sign in.
12. If a provider supports a claimed HTTPS redirect on mobile (iOS Associated Domains, Android App Links), use it. A bare custom scheme can be claimed by another app.

### Token storage

1. iOS: Keychain only, `kSecClassGenericPassword`, one item per provider and account, `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`, `kSecAttrSynchronizable` false. Never `kSecAttrAccessibleAlways`.
2. Android: Android Keystore only. Hold an AES-256-GCM key with alias `pagefold.tokens`, encrypt the token JSON, and store only the ciphertext in app private storage. Set `android:allowBackup="false"`, or exclude the file. StrongBox when the device has it, otherwise TEE.
3. Never store a token in `settings.json`, `library.json`, the web cache, `localStorage`, `sessionStorage`, `IndexedDB`, UserDefaults, SharedPreferences, a plist, a temp file, an environment variable, or a log.
4. Never put a token in a URL, a query string, a fragment, a file name, or a deep link.
5. Never send a token to the web view. The front end asks for a file; Rust uses the token.
6. Refresh in Rust, on demand, with a single flight per connection. On 401 refresh once, then mark the connection as needing sign in. Do not retry in a loop.
7. Clear tokens from memory with `zeroize` on sign out, on provider revoke, and on drop of the connection object.
8. Never log a header map. Never log a request or a response body from an auth endpoint.
9. On jailbreak or root detection, do not change behaviour silently. The Keychain and Keystore are the boundary.

### Refresh token rotation

1. Treat each refresh token as one time use. Rotate on every refresh.
2. Revoke the old refresh token at the provider after the new one is stored.
3. If the provider reports a reused or invalid refresh token, revoke the whole connection, delete the Keychain item, and ask the user to sign in again. Do not fall back to the old token.
4. Store the access token in memory only. Do not write it to disk.
5. Keep access token lifetimes short: use the provider value, never longer than 60 minutes.

### Logging

1. Log: connection added, connection removed, provider name, HTTP status class, duration in ms, byte counts, error kind, and a random connection id.
2. Never log: access tokens, refresh tokens, ID tokens, authorization codes, PKCE verifiers, passwords, cookies, `Authorization` headers, client ids with a secret, file contents, file names, full URLs with a query string, email addresses, or account ids.
3. Redact at the call site, not at the sink. Have one `redact` module and one log macro. Do not pass a `reqwest::Request` to a logger.
4. Strip the query string from every URL before it reaches a log, an error message, or a crash report.
5. Release builds: no debug or trace level for the auth and connector modules. Remove `RUST_LOG: info` from the iOS scheme, or scope it to debug.

### Session revoke and account deletion

1. Store sessions server side as a hash of a 32 byte random token. Never store the token itself.
2. Session lifetime: 30 days idle, 90 days absolute. Rotate the session id after sign in and after a password change.
3. Offer `"Sign out this device"` and `"Sign out all devices"`. Revoking all devices must revoke every session and every refresh token at every provider.
4. Changing the password revokes all sessions except the current one.
5. Account deletion must delete: the user row, sessions, identity links, provider tokens, files in the app folder, and any derived data. Call each provider's revoke endpoint before deleting the token. Finish provider revocation within 24 hours, and local deletion immediately.
6. Account deletion must remove local data in the same run: `settings.json`, `library.json`, `web-cache/`, connector caches, downloaded files the app created, temp files, all Keychain items, and all Keystore entries.
7. Provide deletion in the app, not only by email. Apple requires it (guideline 5.1.1(v)), and Google Play requires it.
8. Provide a web page for deletion for users who cannot sign in, and link it from the privacy policy and the store listing.
9. Confirm deletion once, then sign out. Do not keep a `"deleted"` account that can be restored by signing in again.

### Minimum for password accounts, if a server exists

1. Hash with Argon2id. Parameters: 64 MiB memory, 3 iterations, 1 lane, 16 byte salt from the OS CSPRNG, 32 byte output. Store the PHC string. Rehash on sign in when the parameters change.
2. Do a dummy Argon2 verify for an unknown email, so the response time does not reveal whether the account exists. Return the same message for a wrong password and an unknown email.
3. Password length 12 to 256 characters. Allow every character. Normalise with NFKC. Do not truncate. Do not impose composition rules. Reject a password equal to the email.
4. Rate limit per account and per IP. Suggested: 5 failures per account per 15 minutes, 20 per IP per hour, with exponential backoff. Log the limit event, not the password.
5. Email verification: 32 random bytes, hashed at rest, single use, 24 hour expiry.
6. Password reset: 32 random bytes, hashed at rest, single use, 30 minute expiry. Revoke all sessions on success. Never send a password by email.
7. All auth endpoints are POST over TLS 1.2 or later, with HSTS. No credentials in a query string.
8. Cookie sessions: `HttpOnly`, `Secure`, `SameSite=Lax`, `__Host-` prefix, and CSRF protection. Bearer sessions for the app: hash at rest, no cookies.
9. One generic error for every auth failure. No stack traces, no provider errors, no SQL errors to the client.
10. Do not log the email in full. Hash it or mask it.
11. A local account with no server is not authentication. If the local account protects local files, derive a key with Argon2id from the password and a random 16 byte salt, wrap a random data key with it, and keep the wrapped key in the Keychain or Keystore. Never put the derived key or the data key in a file.

## Rules for feature 2: storage connectors

1. Read only. Do not upload, rename, move, or delete a remote file unless the user asks in that moment. No background sync by default.
2. Request the narrowest scope. Prefer per file grants (Google `drive.file`) over whole drive access. Do not ask for write scope at sign in.
3. One Keychain or Keystore item per provider account. Never share a token between providers, and never reuse a connection id across accounts.
4. Do not list a whole drive unless the user chooses to browse. Open the system file picker for the provider when one exists.
5. iCloud Drive is not OAuth. Use the iCloud entitlement and the ubiquity container URL. Do not build paths by hand. Ask for the container, not the whole home folder.
6. Treat file names, ids, and paths from a provider as untrusted. Sanitise for display. Never use a remote name as a local file name or a local path.
7. Download to a temp file with a cap enforced while writing. Apply the same limits as a local file: 64 MB, and the per format limits below. Delete the temp file on failure.
8. Verify the content type and the magic bytes. Do not trust the extension from the provider.
9. Never pass a provider token to the parser, the web view, the store, or the cache.
10. On sign out, revoke at the provider, delete the Keychain item, and delete the connector cache.
11. Show the account and the granted scope in the UI, with a disconnect button that revokes.
12. Do not store a refresh token for a provider that does not issue one. Use the short lived token and ask again.
13. Never send a request to a host you did not get from the provider's discovery document or a fixed allow list (`www.googleapis.com`, `oauth2.googleapis.com`, `graph.microsoft.com`, `login.microsoftonline.com`, `api.dropboxapi.com`, `content.dropboxapi.com`).
14. Do not follow a redirect from an API call to another host.
15. Apply the H1 URL policy to any URL that comes from a file listing (thumbnail URLs, download URLs).

## Parsing untrusted files

The parser must never:

1. Allocate from a length field in the file. No `Vec::with_capacity(n)` with `n` from input. No `read_to_end` and no `read_to_string` without a cap.
2. Trust the size in a zip central directory. Enforce the cap on the bytes actually read.
3. Write an archive entry to a path built from its name. Never accept `..`, an absolute path, a drive letter, or a backslash. If extraction is ever added for comics, write to a random temp name and keep the mapping in memory.
4. Read a file outside the document folder for an image or a linked resource. No absolute paths. No `..`.
5. Expand XML entities or fetch an external DTD. Keep `roxmltree` `allow_dtd: false`. Set `nodes_limit`.
6. Let recursion depth follow the input. Use a depth counter or an explicit stack.
7. Decode an image to find its size. Read the header only.
8. Run a parser on the UI thread. Keep `spawn_blocking`, add a wall clock budget, and on desktop run PDF parsing in a child process so it can be killed.
9. Keep several full copies of the same content. Drop the raw bytes before the model is built, and stream the JSON cache.
10. Panic on bad input. Return an error. A panic in a parser is a bug.

Limits to enforce, per format. Values are the recommendation. Put them in one module so the next format cannot drift.

| Input | Limit |
| --- | --- |
| Any local file | 64 MB read cap, checked with metadata before reading |
| Plain text and log | 32 MB, 100,000 blocks, a clear message when too large |
| Markdown | 16 MB, 512 nesting levels, 100,000 blocks |
| HTML | 16 MB local, 10 MB web, DOM depth 512, 100,000 elements, 2,000 chapters |
| EPUB and DOCX (zip) | 512 entries, 8 MB per entry, 32 MB total uncompressed, 100:1 ratio per entry |
| EPUB XML (container, OPF) | 4 MB per file, `nodes_limit` set, `allow_dtd` false |
| PDF | 2,000 pages, 64 MB, 20 MB extracted text, 60 s desktop, 30 s mobile |
| Image | 4 MB embedded, 12,000 px per side, 40 megapixels, 512 KB cover |
| Web page | 10 MB, 5 parts, 40 images, 5 redirects (H1) |
| Comic (CBZ, future) | Same as EPUB, plus 500 images, 200 MB total image bytes |
| Document model | 200,000 blocks, 50 MB of text total |

## Store checklist

- No secret, key, or token in the repo or the app bundle. Run a secret scanner and grep the built app.
- `Cargo.lock` and `package-lock.json` are committed. CI uses `npm ci` and pinned action SHAs.
- A strict CSP is set and `security.csp` is not null.
- No remote content is loaded in the app web view. All remote work is in Rust.
- The app renders text with `textContent`. No `innerHTML` with data. The one static template is documented as static.
- Every link href is allow listed at parse time and checked before opening.
- The URL policy blocks loopback, private, link local, and metadata addresses, on the first request and on every redirect.
- Input limits are in one module and covered by tests: zip bomb, 200 MB log, 5,000 page PDF, 10,000 nested divs, 30000 x 30000 PNG.
- A 10 MB gzip page and a 4 MB image are both rejected cleanly when they exceed a cap after decompression.
- Fuzzers or a corpus run for EPUB, DOCX, PDF, HTML, and Markdown in CI.
- Tokens live in the Keychain and the Keystore only. Verify by dumping the app container and the logs after sign in, refresh, and sign out.
- No token or URL query string in a log, a crash report, or an analytics event.
- Account deletion works in the app, removes local data, and revokes provider access.
- All auth traffic is HTTPS. No ATS exception. No cleartext for tokens.
- iOS: privacy manifest present, data protection class set, the cache excluded from backup, `ITSAppUsesNonExemptEncryption` still correct, entitlements minimal, no `get-task-allow` in release.
- Android: `allowBackup` false or excluded, no token in external storage, network security config blocks cleartext for auth hosts, exported components reviewed.
- macOS: hardened runtime, no `com.apple.security.get-task-allow`, no unnecessary entitlement, notarized.
- Release build has no devtools, no debug logging, and no `RUST_BACKTRACE`.
- Privacy policy names every provider, the scope, what is stored, and how to delete it.
- A final manual test with the network off, with a hostile EPUB, and with a page that redirects to `169.254.169.254`.

## Summary

Worst finding: H1, the web fetcher. It accepts any host and any redirect target, so a page the user opens can make the app call localhost, the local network, and the cloud metadata service. It is the gap that the connector feature will turn into token theft if it is not fixed first.

High findings: 3. H1 web fetcher SSRF, H2 unbounded decompression and allocation, H3 arbitrary local file read through an image source.

Fix before Artem tests the app this evening:

1. H1, the URL policy. It lives in `crates/pagefold-web`, not in `pagefold-core`, so it will not collide with the other chat. It is the change with the clearest attack and it is isolated.
2. H2, at least the top level cap in `parsers::parse_path` and the zip entry cap. This touches `crates/pagefold-core`, so send it to the other chat or land it after their push. Without it, one large log or one zip bomb ends the test session.
3. H3, the path check in `resolve_href`. Small change, same file as H2, so land it with H2.
4. M1, the pixel cap. A comic page with a large image kills the app on a phone even when the file is under 4 MB.
5. M2, the CSP. One config line. Do it now, before the account and connector code adds more IPC surface.

M3 and M4 do not block a test tonight, but they must land before the account feature, because they decide how much a single rendering bug costs.
