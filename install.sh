#!/usr/bin/env bash
set -euo pipefail

DEST="${XDG_CONFIG_HOME:-$HOME/.config}/opencode/plugins/project-activity"
HERE="$(cd "$(dirname "$0")" && pwd)"

mkdir -p "$DEST"
cp "$HERE/plugin.toml" "$HERE/init.js" "$DEST/"
cp -R "$HERE/locales" "$HERE/icons" "$DEST/"

echo "Project Activity installed to $DEST"
echo "Reload OpenCode Desktop (or Settings -> Extensions -> Plugins -> Reload) and approve the plugin if prompted."
