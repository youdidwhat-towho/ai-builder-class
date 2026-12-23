#!/usr/bin/env bash
# Build the zips the "zip route" in README.md hands out.
#
#   dist/second-brain-starter.zip   the vault, as a folder named second-brain/
#   dist/skills/<skill>.zip         one zip per skill, for the Claude desktop
#                                   app's skill upload (one skill per zip)
#
# Built from this checkout, never by hand. Until 2026-12-19 there was no
# build script, so the only zip anyone had was a months-old one made for a
# different, industry-specific kit. Run this after any change to
# vault-starter/ or the skills, and hand out only what it just built.
#
# Usage: scripts/build-zip.sh [output folder]   (default: dist/)
# It deletes nothing: it stages in a fresh temp folder and overwrites the zips.

set -euo pipefail
cd "$(dirname "$0")/.." || exit 2

OUT=${1:-dist}
command -v zip >/dev/null || { echo "build-zip: the zip command is not installed" >&2; exit 2; }

# Refuse to package a kit whose two halves disagree.
bash scripts/check-parity.sh >/dev/null || { echo "build-zip: scripts/check-parity.sh fails, fix that first" >&2; exit 1; }

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' plugins/second-brain/.claude-plugin/plugin.json | head -1)
STAGE=$(mktemp -d)
mkdir -p "$OUT/skills"

# The vault. cp -R with "/." keeps the dot files (.claude/settings.json is
# the permission file that stops a yes-click on every note edit).
mkdir "$STAGE/second-brain"
cp -R vault-starter/. "$STAGE/second-brain/"
( cd "$STAGE" && zip -qrX starter.zip second-brain -x '*.DS_Store' )
mv -f "$STAGE/starter.zip" "$OUT/second-brain-starter.zip"

# One zip per skill, each holding a single top-level folder named after the skill.
n=0
for d in plugins/second-brain/skills/*/; do
  name=$(basename "$d")
  mkdir "$STAGE/s-$name"
  cp -R "$d" "$STAGE/s-$name/$name"
  ( cd "$STAGE/s-$name" && zip -qrX "../$name.zip" "$name" -x '*.DS_Store' )
  mv -f "$STAGE/$name.zip" "$OUT/skills/$name.zip"
  n=$((n + 1))
done

echo "Built kit $VERSION:"
echo "  $OUT/second-brain-starter.zip ($(unzip -l "$OUT/second-brain-starter.zip" | tail -1 | awk '{print $2}') files)"
echo "  $OUT/skills/ ($n skill zips)"
