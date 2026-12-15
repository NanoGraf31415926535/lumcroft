#!/usr/bin/env python3
"""Put the AI methods into the reader, and check the result by its hash."""

import hashlib
import sys
from pathlib import Path

READER = Path("apps/desktop/src/reader.ts")
WANTED = "cf591e0488c5e359b378b60ef47280d59eaf8ae98de8798fc2ef843abe848f11"

METHODS = Path("tools/g11-methods.txt").read_text(encoding="utf-8")
TAIL = Path("tools/g11-tail.txt").read_text(encoding="utf-8")

ANCHOR = (
    "  /// Open the Listen panel, and keep the reading line at the bottom clear.\n"
    "  private openListen(): void {"
)

text = READER.read_text(encoding="utf-8")
if text.count(ANCHOR) != 1:
    print("the anchor of the Listen panel is not there once")
    sys.exit(1)

text = text.replace(ANCHOR, METHODS + ANCHOR)
text = text.rstrip("\n") + "\n\n" + TAIL
READER.write_text(text, encoding="utf-8")

found = hashlib.sha256(READER.read_bytes()).hexdigest()
if found != WANTED:
    print(f"reader.ts is {found}, wanted {WANTED}")
    sys.exit(1)

for path, wanted in {
    "apps/desktop/src/phone.css": "32db4ee112f16c025b8c31bc5e324a81f31a0c13e466bd594d4e5e68801e0737",
    "apps/worker/src/api.ts": "e125061052b81c1a40890e75b6fdbb3f731ed3063528411f683ac721b9a841a0",
    "apps/worker/src/http.ts": "a804142280f56a0fe19df4ec5115f8e15f974656908672c9453c30e22f0c2758",
    "apps/worker/wrangler.toml": "801a18302a5ea6c7df56a2b0cfaf8ed6a9bc2f03e33a6bcc0313d8c20eb064d6",
    "apps/worker/tests/shelf.test.ts": "47bbc2c58b71bb1d47ec162c70f99ed2bc49bfc8360f340914a9f99743a6c97f",
}.items():
    got = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if got != wanted:
        print(f"{path} is {got}, wanted {wanted}")
        sys.exit(1)

print("every file matches")
