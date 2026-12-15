#!/bin/bash
# Run on macOS with the trusted local ZIP produced by build.py.
set -euo pipefail
[[ $(uname -s) == Darwin ]] || { echo 'A Mac is required.' >&2; exit 1; }
[[ $# == 3 && $2 =~ ^[0-9a-f]{64}$ && $3 == *.dmg && ! -e $3 && ! -L $3 ]] || exit 1
tmp=$(mktemp -d "$(dirname "$3")/.factory-XXXXXXXX")
trap 'rm -rf -- "$tmp"' EXIT
cp "$1" "$tmp/assistant.zip"
printf '%s  assistant.zip\n' "$2" | (cd "$tmp" && shasum -a 256 -c -)
ditto -x -k "$tmp/assistant.zip" "$tmp/image"
contents="$tmp/image/Engineer Factory.app/Contents"
plutil -lint "$contents/Info.plist"
test -x "$contents/MacOS/Factory"
hdiutil create -format UDZO -volname "Engineer Factory" -srcfolder "$tmp/image" "$tmp/preview.dmg"
hdiutil verify "$tmp/preview.dmg"
ln "$tmp/preview.dmg" "$3"
shasum -a 256 "$3"
