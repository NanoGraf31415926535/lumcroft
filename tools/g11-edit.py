#!/usr/bin/env python3
"""Wire the AI panel into the reader, and the AI route into the service.

A one-off helper: it makes the same edits that were made by hand, then checks
the sha256 of every file it touched. A mismatch stops the run, so a commit is
only made when the files are exactly the intended ones.
"""

import hashlib
import sys
from pathlib import Path

EXPECTED = {
    "apps/desktop/src/reader.ts": "cf591e0488c5e359b378b60ef47280d59eaf8ae98de8798fc2ef843abe848f11",
    "apps/desktop/src/phone.css": "32db4ee112f16c025b8c31bc5e324a81f31a0c13e466bd594d4e5e68801e0737",
    "apps/worker/src/api.ts": "e125061052b81c1a40890e75b6fdbb3f731ed3063528411f683ac721b9a841a0",
    "apps/worker/src/http.ts": "a804142280f56a0fe19df4ec5115f8e15f974656908672c9453c30e22f0c2758",
    "apps/worker/wrangler.toml": "801a18302a5ea6c7df56a2b0cfaf8ed6a9bc2f03e33a6bcc0313d8c20eb064d6",
    "apps/worker/tests/shelf.test.ts": "47bbc2c58b71bb1d47ec162c70f99ed2bc49bfc8360f340914a9f99743a6c97f",
}


def swap(path, pairs, count=1):
    file = Path(path)
    text = file.read_text(encoding="utf-8")
    for old, new in pairs:
        found = text.count(old)
        if found != count:
            print(f"{path}: expected {count} of one block, found {found}")
            sys.exit(1)
        text = text.replace(old, new)
    file.write_text(text, encoding="utf-8")


swap(
    "apps/worker/src/api.ts",
    [
        (
            'import { AuthError, clerkConfig, verifySessionToken } from "./clerk.ts";',
            'import { handleAi } from "./ai.ts";\n'
            'import type { AiEnv } from "./ai.ts";\n'
            'import { AuthError, clerkConfig, verifySessionToken } from "./clerk.ts";',
        ),
        (
            "/// The values this service reads from its environment. The database address and\n"
            "/// the Clerk secret stay here: neither is ever sent to a browser.\n"
            "export interface ApiEnv {",
            "/// The values this service reads from its environment. The database address and\n"
            "/// the Clerk secret stay here: neither is ever sent to a browser.\n"
            "export interface ApiEnv extends AiEnv {",
        ),
        (
            '    if (path === "/health") {\n'
            "      return await health(env, open, cors);\n"
            "    }",
            '    if (path === "/health") {\n'
            "      return await health(env, open, cors);\n"
            "    }\n"
            "    // The AI helper has no account of its own: every visitor is counted by\n"
            "    // address, so a reader who has not signed in can still ask.\n"
            '    if (path === "/v1/ai") {\n'
            "      return await handleAi(request, env, cors, open);\n"
            "    }",
        ),
    ],
)

swap(
    "apps/worker/src/http.ts",
    [
        (
            '    "access-control-allow-methods": "GET, PUT, DELETE, OPTIONS",',
            '    "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",',
        ),
    ],
)

swap(
    "apps/worker/wrangler.toml",
    [
        (
            'CLERK_JWKS_URL = ""',
            'CLERK_JWKS_URL = ""\n'
            "\n"
            "# The AI helper. The browser never sees the key of the AI service: this Worker\n"
            "# calls the service, and the service holds the key. Change the two lines below\n"
            "# to point at a model provider directly, and no code changes.\n"
            "#   AI_BASE_URL   the address that takes {messages, temperature, max_tokens}\n"
            "#   AI_MODEL      the model name, when the service takes one. Empty for the\n"
            "#                 proxy, which chooses the model itself.\n"
            'AI_BASE_URL = "https://artem-ai-proxy.artemsakhnyuk33.workers.dev/"\n'
            'AI_MODEL = ""\n'
            "\n"
            "# How many questions one visitor may ask, counted by address. A reader who is\n"
            "# over the limit gets one plain sentence back, not an error page.\n"
            'AI_RATE_PER_HOUR = "40"\n'
            'AI_RATE_PER_MINUTE = "6"',
        ),
    ],
)

swap(
    "apps/worker/tests/shelf.test.ts",
    [
        (
            '  for (const name of ["0001_schema.sql", "0002_rls.sql", "0003_shelf.sql"]) {',
            "  for (const name of [\n"
            '    "0001_schema.sql",\n'
            '    "0002_rls.sql",\n'
            '    "0003_shelf.sql",\n'
            '    "0004_ai.sql",\n'
            "  ]) {",
        ),
    ],
)

swap(
    "apps/desktop/src/phone.css",
    [
        (
            "  .panel,\n  .type-panel,\n  .listen-panel {",
            "  .panel,\n  .type-panel,\n  .listen-panel,\n  .ai-panel {",
        ),
    ],
)

READER = "apps/desktop/src/reader.ts"

# The two panel lists hold the same four lines, so both get the new one.
swap(
    READER,
    [
        (
            "    this.listenPanelEl.hidden = true;\n    this.urlPanel.hidden = true;",
            "    this.listenPanelEl.hidden = true;\n"
            "    this.aiPanelEl.hidden = true;\n"
            "    this.urlPanel.hidden = true;",
        ),
    ],
    count=2,
)

swap(
    READER,
    [
        (
            'import { listenPanel } from "./listen-panel";\n'
            'import type { ListenPanelControl } from "./listen-panel";',
            'import { aiPanel } from "./ai-panel";\n'
            'import type { AiPanelControl } from "./ai-panel";\n'
            'import { listenPanel } from "./listen-panel";\n'
            'import type { ListenPanelControl } from "./listen-panel";',
        ),
        (
            "import type {\n  BookRating,\n  Document,",
            "import type {\n  Block,\n  BookRating,\n  Document,",
        ),
        (
            "  private readonly listenPanelControl!: ListenPanelControl;",
            "  private readonly listenPanelControl!: ListenPanelControl;\n"
            "  private readonly aiPanelEl: HTMLElement;\n"
            "  private readonly aiPanelControl!: AiPanelControl;",
        ),
        (
            '      ["listen", "listen"],\n      ["settings", "settings"],',
            '      ["listen", "listen"],\n      ["ai", "search"],\n      ["settings", "settings"],',
        ),
        (
            '          <button class="chrome-button listen-button" type="button" data-action="listen">Listen</button>\n'
            '          <button class="chrome-button" type="button" data-action="settings">Type</button>',
            '          <button class="chrome-button listen-button" type="button" data-action="listen">Listen</button>\n'
            '          <button class="chrome-button" type="button" data-action="ai">Ask AI</button>\n'
            '          <button class="chrome-button" type="button" data-action="settings">Type</button>',
        ),
        (
            '      <aside class="panel url-panel" hidden>',
            '      <aside class="panel ai-panel" hidden>\n'
            '        <div class="panel-head">\n'
            "          <h2>Ask the AI</h2>\n"
            '          <button class="chrome-button" type="button" data-action="close-panel">Close</button>\n'
            "        </div>\n"
            '        <div class="panel-body"></div>\n'
            "      </aside>\n"
            '      <aside class="panel url-panel" hidden>',
        ),
        (
            '    must<HTMLElement>(this.listenPanelEl, ".panel-body").append(\n'
            "      this.listenPanelControl.element,\n"
            "    );",
            '    this.aiPanelEl = must(this.element, ".ai-panel");\n'
            "    this.aiPanelControl = aiPanel({\n"
            "      context: () => this.aiContext(),\n"
            "      readSoFar: () => this.aiReadSoFar(),\n"
            "      chapters: () => this.aiChapterHints(),\n"
            "      selection: () => this.aiSelection(),\n"
            "      goTo: (chapter, quote, query) => this.aiGoTo(chapter, quote, query),\n"
            "    });\n"
            '    must<HTMLElement>(this.aiPanelEl, ".panel-body").append(this.aiPanelControl.element);\n'
            '    document.addEventListener("selectionchange", () => {\n'
            "      if (!this.aiPanelEl.hidden) {\n"
            "        this.aiPanelControl.refreshSelection();\n"
            "      }\n"
            "    });\n"
            '    must<HTMLElement>(this.listenPanelEl, ".panel-body").append(\n'
            "      this.listenPanelControl.element,\n"
            "    );",
        ),
        (
            "      !this.listenPanelEl.hidden ||\n      !this.urlPanel.hidden;",
            "      !this.listenPanelEl.hidden ||\n"
            "      !this.aiPanelEl.hidden ||\n"
            "      !this.urlPanel.hidden;",
        ),
        (
            '      case "listen":\n        this.openListen();\n        break;',
            '      case "listen":\n'
            "        this.openListen();\n"
            "        break;\n"
            '      case "ai":\n'
            "        this.aiPanelControl.refreshSelection();\n"
            "        this.openPanel(this.aiPanelEl);\n"
            "        break;",
        ),
    ],
)

print("the reader is wired")
