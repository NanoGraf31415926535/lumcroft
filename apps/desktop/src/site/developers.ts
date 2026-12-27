// The Developers page: the Lumcroft public API and the MCP server.
//
// Every address, path, scope, limit and error code matches the Worker in
// `apps/worker/src/public-api.ts`, `mcp.ts` and `api-keys.ts`. No real or
// example key appears here: a key exists only in the account that made it.

import { SITE } from "./frame";

const WORKER = "https://pagefold-fetch.artemsakhnyuk33.workers.dev";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function section(title: string, children: (HTMLElement | string)[]): HTMLElement {
  const part = el("section", "dev-part");
  part.append(el("h2", "dev-part-title", title));
  for (const child of children) {
    part.append(typeof child === "string" ? el("p", "dev-text", child) : child);
  }
  return part;
}

function code(lines: string[], label?: string): HTMLElement {
  const block = el("div", "dev-code-block");
  if (label) {
    block.append(el("p", "dev-code-label", label));
  }
  const pre = el("pre", "dev-code");
  pre.tabIndex = 0;
  pre.append(el("code", undefined, lines.join("\n")));
  block.append(pre);
  return block;
}

function bulletList(items: string[]): HTMLElement {
  const list = el("ul", "dev-list");
  for (const item of items) {
    list.append(el("li", undefined, item));
  }
  return list;
}

function table(head: string[], rows: string[][]): HTMLElement {
  const wrap = el("div", "dev-table-wrap");
  const node = el("table", "dev-table");
  const thead = el("thead");
  const headRow = el("tr");
  for (const label of head) {
    headRow.append(el("th", undefined, label));
  }
  thead.append(headRow);
  const body = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    for (const cell of row) {
      tr.append(el("td", undefined, cell));
    }
    body.append(tr);
  }
  node.append(thead, body);
  wrap.append(node);
  return wrap;
}

/// The Developers page for the public site.
export function developersPage(): HTMLElement {
  const page = el("main", "site-main developers-page");
  page.id = "main";

  const head = el("div", "page-intro");
  head.append(
    el("h1", "page-title", "Developers"),
    el(
      "p",
      "page-lead",
      "The Lumcroft public API and MCP server: read and change your shelf, and publish your books, from your own tools.",
    ),
  );
  page.append(head);

  const warning = el("div", "dev-warning");
  warning.setAttribute("role", "note");
  warning.append(
    el("p", "dev-warning-title", "Keep your API keys private"),
    el(
      "p",
      "dev-warning-text",
      "Never put a key in public code, a website, a shared repository, a screenshot or a chat message. A key is a password for your account: anyone who has it can do what its scopes allow until you revoke it. Keep keys in environment variables or your tool's own secret store. If a key is exposed, open Settings, API keys and choose This key is exposed to revoke it at once.",
    ),
  );
  page.append(warning);

  const body = el("div", "dev-body");

  body.append(
    section("What the API does", [
      "Lumcroft has one public API on its Cloudflare Worker, plus an MCP server on the same Worker. Both use the same API key, the same scopes and the same limits. A key belongs to one account and can never do more than its owner's account can.",
      bulletList([
        "Read your shelf and a page of its books.",
        "Add a book from the Lumcroft store to your shelf, and remove it again. Paid books keep their lock: a key can never read or add paid content without a purchase.",
        "Publish and unpublish your own publisher books. Free books can go live after the checks; paid books go to review first.",
        "Use the same actions from Claude, Cursor or another MCP client through the /mcp endpoint.",
      ]),
      "Accounts are still required. The API does not open books, accounts or pages to visitors without a key. A blocked account stops every key and MCP request at once.",
    ]),
  );

  body.append(
    section("Base address", [
      "The API lives on the Lumcroft Worker. The website also passes /api/v1 to the same Worker for the app, but call the Worker address directly for the public API and MCP:",
      code([WORKER], "Worker origin"),
    ]),
  );

  body.append(
    section("API keys", [
      "Create a key in the Lumcroft app: open Settings, then API keys. The full key starts with lum_live_ and looks like this:",
      code(["lum_live_<key id>_<secret>"], "Key format"),
      bulletList([
        "The key id is 16 hexadecimal characters. The secret is 32 random bytes written in base64url.",
        "The full key is shown once, in the answer that creates or rotates it. Copy it then. Lumcroft stores only a SHA-256 hash of the key, never the key itself, and cannot show it again.",
        "Lumcroft never sends a key by email and never writes a key to its logs.",
        "Expiry is required on every key. Choose 1, 7, 30, 90 or 365 days, or a custom end date. A new key defaults to 7 days. A custom end date lasts until 23:59:59 UTC on that day. There is no option that never expires.",
        "Rotation creates a new key and keeps the old one alive for up to 24 hours, then the old key stops.",
        "Revoke, This key is exposed, and Revoke all keys take effect on the next request.",
        "A key with an expired date answers 401 key_expired. A revoked key answers 401 key_revoked. An account whose API access an admin blocked answers 403 account_blocked, for REST and MCP together.",
      ]),
    ]),
  );

  body.append(
    section("Scopes", [
      "Each key has one or more scopes. A new key starts with shelf:read only. Ask for only the scopes a tool needs.",
      table(
        ["Scope", "Allows", "Notes"],
        [
          ["shelf:read", "GET /v1/me, GET /v1/shelf and the browse_shelf MCP tool.", "Default scope for a new key."],
          ["shelf:write", "POST /v1/shelf/items, DELETE /v1/shelf/items/{bookId} and the add_book_to_shelf and remove_book_from_shelf MCP tools.", "Does not include reading the shelf."],
          ["books:publish", "POST /v1/books/{bookId}/publish, POST /v1/books/{bookId}/unpublish and the publish_book and unpublish_book MCP tools.", "Only a publisher or admin account can hold it."],
        ],
      ),
      "A key never exceeds its owner's account. If the account is demoted or blocked, the key stops doing what the account can no longer do.",
    ]),
  );

  body.append(
    section("REST endpoints", [
      "Send the key on every request as Authorization: Bearer <your key>. Bodies are JSON with Content-Type: application/json. Limits for limit and cursor are checked, and every input is cleaned.",
      table(
        ["Method and path", "Scope", "What it does"],
        [
          ["GET /v1/me", "any valid key", "Returns the account and the key prefix, scopes and expiry. No secret."],
          ["GET /v1/shelf?limit=20&cursor=...", "shelf:read", "Returns one page of the shelf as { data, has_more, next_cursor }. limit is 1 to 100, default 20. Pass next_cursor back as cursor for the next page."],
          ["POST /v1/shelf/items", "shelf:write", "Body {\"book_id\":\"<publisher book id>\"}. Adds a store book to your shelf. A paid book needs a purchase (403 purchase_required)."],
          ["DELETE /v1/shelf/items/{bookId}", "shelf:write", "Removes a book from your shelf by its shelf id, for example store:pub-<publisher book id>.epub."],
          ["POST /v1/books/{bookId}/publish", "books:publish", "Body {\"access\":\"free\"} or {\"access\":\"paid\",\"price_minor\":499}. price_minor is whole pence, from 99 to 9999. Free publish goes live after checks (status live). Paid publish returns status pending_review and creates a review row."],
          ["POST /v1/books/{bookId}/unpublish", "books:publish", "Takes your approved or pending book out of the store (status unpublished)."],
        ],
      ),
      "bookId for publish and unpublish is the id of your own publisher book. Another account's book answers 404.",
      code(
        [
          "POST /v1/books/<book id>/publish",
          "Content-Type: application/json",
          "Idempotency-Key: publish-my-book-1",
          "",
          "{\"access\":\"paid\",\"price_minor\":499}",
        ],
        "Paid publish example body and header",
      ),
      "Idempotency: every POST accepts an Idempotency-Key header. Lumcroft stores the response for 24 hours and replays it for the same key and the same body. If the body differs, it answers 422 idempotency_conflict. Use a new key for each different action.",
    ]),
  );

  body.append(
    section("Call it with curl", [
      "Set your key in an environment variable first, so it never sits in your shell history or in a file that is committed:",
      code(
        [
          "export LUMCROFT_API_KEY='<your key from Settings>'",
          "",
          "# Who is this key?",
          `curl -s ${WORKER}/v1/me \\`,
          '  -H "Authorization: Bearer $LUMCROFT_API_KEY"',
          "",
          "# Read the first page of the shelf",
          `curl -s "${WORKER}/v1/shelf?limit=20" \\`,
          '  -H "Authorization: Bearer $LUMCROFT_API_KEY"',
          "",
          "# Add a store book to the shelf",
          `curl -s -X POST ${WORKER}/v1/shelf/items \\`,
          '  -H "Authorization: Bearer $LUMCROFT_API_KEY" \\',
          '  -H "Content-Type: application/json" \\',
          `  -d '{"book_id":"<publisher book id>"}'`,
          "",
          "# Publish your book for free, safely retryable",
          `curl -s -X POST ${WORKER}/v1/books/<book id>/publish \\`,
          '  -H "Authorization: Bearer $LUMCROFT_API_KEY" \\',
          '  -H "Content-Type: application/json" \\',
          '  -H "Idempotency-Key: publish-my-book-1" \\',
          `  -d '{"access":"free"}'`,
        ],
        "Shell example",
      ),
      "The addresses above are the real Worker origin. Never paste a real key into a public shell snippet or a support message.",
    ]),
  );

  body.append(
    section("MCP server for Claude and Cursor", [
      "The MCP endpoint is on the same Worker at /mcp. It uses the same Bearer key, the same scopes and the same limits. It speaks the Model Context Protocol over Streamable HTTP, so the client sends POST requests with a JSON-RPC body and accepts application/json and text/event-stream.",
      code([`${WORKER}/mcp`], "MCP server URL"),
      "In a client that takes a URL and headers, add the URL above and this header:",
      code(['Authorization: Bearer <your key from Settings>'], "Header"),
      "For Claude Desktop, add this to the MCP servers in the configuration file, replacing the placeholder with your key:",
      code(
        [
          "{",
          '  "mcpServers": {',
          '    "lumcroft": {',
          '      "url": "https://pagefold-fetch.artemsakhnyuk33.workers.dev/mcp",',
          '      "headers": {',
          '        "Authorization": "Bearer <your key from Settings>"',
          "      }",
          "    }",
          "  }",
          "}",
        ],
        "Claude Desktop style configuration",
      ),
      "For Cursor, open Settings, MCP and add a server with the same URL and Authorization header, or put the same entry in the MCP configuration file. Other MCP clients that support Streamable HTTP with custom headers work the same way.",
      "Only the tools the key's scopes allow are listed. Calling a known tool that the key's scopes do not allow answers 403 insufficient_scope.",
      table(
        ["MCP tool", "Scope", "Side effect"],
        [
          ["browse_shelf", "shelf:read", "Read-only. Lists a page of your shelf and changes nothing."],
          ["add_book_to_shelf", "shelf:write", "Writes to your shelf: adds a store book. Paid books need a purchase."],
          ["remove_book_from_shelf", "shelf:write", "Deletes a book from your shelf."],
          ["publish_book", "books:publish", "Makes your book public. Free publishing can go live after checks; paid publishing makes a pending_review entry for review. It never publishes paid content without review."],
          ["unpublish_book", "books:publish", "Removes your book from the public store."],
        ],
      ),
      "Browser callers: Origin is checked against an allowlist. The Lumcroft site, Claude and Cursor origins are allowed; any other browser origin answers 403 origin_not_allowed. Clients that send no Origin, such as local MCP clients, are allowed. GET and DELETE on /mcp answer 405; use POST.",
    ]),
  );

  body.append(
    section("Rate limits", [
      "Limits are counted on the Worker and shared by REST and MCP:",
      table(
        ["Limit", "Size", "What counts"],
        [
          ["Per key requests", "120 per minute", "Every API or MCP request made with that key."],
          ["Per key writes", "20 per minute", "POST, DELETE and publish requests with that key."],
          ["Per account requests", "600 per minute", "Every request across all keys of the account."],
          ["Publishing", "10 per hour", "Publish requests across the account, including paid review submissions."],
        ],
      ),
      "When a limit is reached the answer is 429 rate_limited with a Retry-After header (seconds) and X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset headers. Wait for Retry-After before trying again.",
      "Usage is also recorded as a daily count per key and route group, and as last-used time and IP. last_used_at is updated at most every 5 minutes, so a busy key does not write on every request.",
    ]),
  );

  body.append(
    section("Errors", [
      "Errors carry Content-Type: application/problem+json. Every error has a stable code and a request_id to quote when reporting a problem. The same request_id is in the X-Request-Id response header.",
      code(
        [
          "{",
          '  "type": "about:blank",',
          '  "title": "Forbidden",',
          '  "status": 403,',
          '  "detail": "This key does not have the scope for this action.",',
          '  "code": "insufficient_scope",',
          '  "request_id": "req_..."',
          "}",
        ],
        "Problem JSON shape",
      ),
      table(
        ["Status and code", "Meaning"],
        [
          ["400 validation_error / invalid_cursor", "The body, query or cursor is not valid. Check the fields and try again."],
          ["401 invalid_key", "No key, a malformed key, or a key that does not match any stored hash."],
          ["401 key_expired", "The key is past its required expiry date. Create a new key."],
          ["401 key_revoked", "The key was revoked, reported as exposed, or covered by Revoke all keys."],
          ["403 insufficient_scope", "The key does not hold the scope for this endpoint or MCP tool."],
          ["403 account_blocked", "An admin blocked API access for the account. All keys and MCP stop."],
          ["403 purchase_required", "The book is paid and this account has not bought it."],
          ["403 publisher_role_required", "Only a publisher or admin account can publish."],
          ["404 not_found / book_not_found", "The book or shelf item does not exist in this account."],
          ["409 invalid_book_state / key state", "The action is not allowed from the book's current state."],
          ["422 idempotency_conflict", "The Idempotency-Key was used before with a different body."],
          ["422 book_incomplete / validation_error", "The book cannot be published yet, or a field is missing."],
          ["429 rate_limited", "A limit above was reached. Read Retry-After and the X-RateLimit-* headers."],
        ],
      ),
      "A 401 answer also has a WWW-Authenticate: Bearer header.",
    ]),
  );

  body.append(
    section("Safety and privacy", [
      "Lumcroft stores only the key prefix and a SHA-256 hash. The prefix helps you tell keys apart in Settings; it cannot be used as a key. Key create, rotate, revoke, publish, unpublish and admin block or unblock are written to an append-only audit log. The audit log records the action, actor, target and request id, never the key secret.",
      "Every key is tied to your account and can never read another account's shelf or book, or paid content without a purchase. To remove a key, revoke it in Settings, API keys. To report a key as exposed, choose This key is exposed; it is revoked on the next request.",
    ]),
  );

  const actions = el("div", "dev-actions");
  const settings = el("a", "site-button", "Open Settings");
  settings.href = "/?page=settings";
  const help = el("a", "site-button quiet", "Help");
  help.href = SITE.help;
  const contact = el("a", "site-button quiet", "Contact");
  contact.href = SITE.contact;
  actions.append(settings, help, contact);
  body.append(actions);

  page.append(body);
  return page;
}
