#!/bin/sh
# Pagefold: set up and start the app from the repository root.
# Usage: sh scripts/dev.sh [--dry-run]
set -eu

here=$(dirname -- "$0")
root=$(cd "$here/.." && pwd -P)
dry_run=0

for arg in "$@"; do
	case "$arg" in
		--dry-run)
			dry_run=1
			;;
		-h | --help)
			echo "usage: sh scripts/dev.sh [--dry-run]"
			exit 0
			;;
		*)
			echo "dev.sh: unknown option $arg" >&2
			echo "usage: sh scripts/dev.sh [--dry-run]" >&2
			exit 2
			;;
	esac
done

say() {
	printf '%s\n' "$*"
}

# One install command per missing tool, empty when the tool is there.
need_node=""
need_cargo=""
need_clt=""

if command -v node >/dev/null 2>&1; then
	major=$(node --version 2>/dev/null | sed 's/^v//' | cut -d. -f1)
	case "$major" in
		'' | *[!0-9]*) ;;
		*)
			if [ "$major" -lt 20 ]; then
				say "Node is too old: $(node --version). Node 20 or newer is needed."
				need_node="brew install node"
			fi
			;;
	esac
else
	say "Node is missing. Node 20 or newer is needed."
	need_node="brew install node"
fi

if ! command -v cargo >/dev/null 2>&1; then
	say "Cargo is missing. The Rust toolchain builds the app and the terminal."
	need_cargo="curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh"
fi

if ! xcode-select -p >/dev/null 2>&1; then
	say "The Apple command line tools are missing. The window build needs them."
	need_clt="xcode-select --install"
fi

if [ -n "$need_clt" ] || [ -n "$need_node" ] || [ -n "$need_cargo" ]; then
	if [ "$dry_run" -eq 1 ]; then
		say ""
		say "Dry run: install what is missing on this machine first."
	else
		say ""
		say "Stop. Install what is missing, then run this script again."
	fi
	if [ -n "$need_clt" ]; then
		say "  Apple command line tools: $need_clt"
	fi
	if [ -n "$need_node" ]; then
		say "  Node 20 or newer: $need_node"
	fi
	if [ -n "$need_cargo" ]; then
		say "  Rust: $need_cargo"
	fi
	if [ "$dry_run" -eq 0 ]; then
		exit 1
	fi
fi

# The frontend packages are stale when node_modules is missing, or when
# package.json is newer than the stamp npm writes after an install.
packages_needed=0
if [ ! -d "$root/apps/desktop/node_modules" ]; then
	packages_needed=1
elif [ ! -f "$root/apps/desktop/node_modules/.package-lock.json" ]; then
	packages_needed=1
elif [ -n "$(find "$root/apps/desktop/package.json" -newer "$root/apps/desktop/node_modules/.package-lock.json" -print 2>/dev/null)" ]; then
	packages_needed=1
fi

# .env is local. It is made once and never overwritten.
env_needed=0
if [ ! -f "$root/.env" ]; then
	env_needed=1
fi

frontend="cd '$root/apps/desktop' && npm run dev"
backend="cd '$root' && sh scripts/serve.sh"

if [ "$dry_run" -eq 1 ]; then
	say ""
	say "Dry run. Nothing is installed and no window is opened."
	if [ "$packages_needed" -eq 1 ]; then
		say "Would install the frontend packages in apps/desktop."
	else
		say "Frontend packages are up to date."
	fi
	if [ "$env_needed" -eq 1 ]; then
		say "Would copy .env.example to .env."
	else
		say ".env is there. It would be left alone."
	fi
	say ""
	say "The two commands for the two windows:"
	say "  frontend: $frontend"
	say "  backend:  $backend"
	say ""
	say "Look at http://localhost:1420 once the frontend is up."
	exit 0
fi

if [ "$packages_needed" -eq 1 ]; then
	say "Installing the frontend packages in apps/desktop. This takes a minute."
	(cd "$root/apps/desktop" && npm install --no-audit --no-fund)
fi

if [ "$env_needed" -eq 1 ]; then
	cp "$root/.env.example" "$root/.env"
	say "Made .env from .env.example. Fill in only the connectors you use."
fi

# Two Terminal windows, each with one command.
open_window() {
	osascript <<EOF
tell application "Terminal"
	do script "$1"
	activate
end tell
EOF
}

if [ "$(uname -s)" = "Darwin" ] && command -v osascript >/dev/null 2>&1; then
	say "Opening two Terminal windows."
	open_window "$frontend"
	open_window "$backend"
else
	say ""
	say "No osascript here. Run these two commands in two terminals:"
	say "  $frontend"
	say "  $backend"
fi

say ""
say "Look at the Pagefold window. The frontend serves http://localhost:1420."
