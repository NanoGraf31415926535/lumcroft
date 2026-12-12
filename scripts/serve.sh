#!/bin/sh
# The backend window of scripts/dev.sh runs this file.
# Today the real backend is the Rust side of the window, so the second window
# shows the same shelf in the terminal. When the Neon server exists, this file
# will start it instead, and nothing else has to change.
set -eu

here=$(dirname -- "$0")
root=$(cd "$here/.." && pwd -P)
cd "$root"
exec cargo run -p pagefold-cli -- read
