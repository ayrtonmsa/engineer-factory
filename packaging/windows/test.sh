#!/bin/bash
# Linux build checks. Nothing in the Windows executable is launched.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/guest/DEBIAN"
chmod 755 "$tmp/guest/DEBIAN"
version=$(node -p 'require("./package.json").version')
fixture(){
  cat >"$tmp/guest/DEBIAN/control" <<CONTROL
Package: $1
Version: $2
Architecture: $3
Maintainer: Fixture <fixture@example.invalid>
Description: Synthetic guest package
CONTROL
  dpkg-deb --root-owner-group --build "$tmp/guest" "$tmp/fixture.deb" >/dev/null
  sha=$(sha256sum "$tmp/fixture.deb" | cut -c1-64)
}
build(){
  bash packaging/windows/build.sh "$tmp/fixture.deb" "$1" "$tmp/$2.exe"
}
reject(){
  if build "$1" rejected >"$tmp/log" 2>&1; then exit 1; fi
  grep -Fq "$2" "$tmp/log" || { cat "$tmp/log" >&2; exit 1; }
  test ! -e "$tmp/rejected.exe"
}
fixture engineer-factory "${version/-/\~}" amd64
build "$sha" "first build"
build "$sha" second
cmp "$tmp/first build.exe" "$tmp/second.exe"
if build "$sha" second >"$tmp/log" 2>&1; then exit 1; fi
grep -Fq 'Choose a new .exe path' "$tmp/log"
cmp "$tmp/first build.exe" "$tmp/second.exe"
reject "$(printf '%064d' 0)" 'Checksum mismatch'
fixture unrelated 1.0 amd64
reject "$sha" 'Expected Engineer Factory for amd64'
fixture engineer-factory 1.0 arm64
reject "$sha" 'Expected Engineer Factory for amd64'
fixture engineer-factory 0.0.1 amd64
reject "$sha" 'Wrong guest version'
echo 'Windows cross-build, repeated build, payload comparison, overwrite and metadata guards passed.'
