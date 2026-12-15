#!/bin/bash
# Build a local Windows preview from an independently verified guest package.
set -euo pipefail
umask 077
fail(){ echo "$1" >&2; exit 1; }
[[ $# == 3 && $2 =~ ^[a-f0-9]{64}$ && -f $1 ]] || fail 'Expected a guest package, trusted SHA-256 and new .exe path.'
deb=$(realpath "$1")
[[ ! -L $3 ]] || fail 'Choose a new .exe path.'
output=$(realpath -m "$3")
[[ $output == *.exe && ! -e $output && ! -L $output ]] || fail 'Choose a new .exe path.'
cd "$(dirname "$0")/../.."
version=$(node -p 'require("./package.json").version')
[[ $version =~ ^([0-9]+)\.([0-9]+)\.([0-9]+)-alpha\.([0-9]+)$ ]] || fail 'Expected an alpha version.'
fileVersion=${BASH_REMATCH[1]}.${BASH_REMATCH[2]}.${BASH_REMATCH[3]}.${BASH_REMATCH[4]}
mkdir -p "$(dirname "$output")"
work=$(mktemp -d "$(dirname "$output")/.windows-XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
cp -- "$deb" "$work/factory.deb"
cp scripts/install-guest.sh packaging/windows/setup.nsi "$work"
mkdir "$work/scripts" "$work/factory"
cp scripts/connect-host.mjs "$work/scripts"
cp factory/host-bridge.mjs "$work/factory"
python3 packaging/windows/icon.py "$work/factory.ico"
cd "$work"
bash install-guest.sh factory.deb "$2" --verify wsl
[[ $(dpkg-deb -f factory.deb Version) == "${version/-/\~}" ]] || fail 'Wrong guest version.'
helper=$(sha256sum install-guest.sh | cut -c1-64)
makensis -V2 -WX "-DVERSION=$version" "-DFILEVERSION=$fileVersion" "-DDEBSHA=$2" "-DHELPERSHA=$helper" setup.nsi
"$(command -v 7z || command -v 7zz)" x -tnsis -bd -oextracted Factory.exe >/dev/null
for file in factory.deb install-guest.sh scripts/connect-host.mjs factory/host-bridge.mjs; do
  cmp "$file" "extracted/\$PLUGINSDIR/$file"
done
ln -T Factory.exe "$output"
sha256sum "$output"
