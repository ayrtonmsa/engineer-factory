#!/bin/bash
# Only copy the three known guest files to a newly created directory.
set -euo pipefail
umask 077
[[ $# == 3 && $1 == /* && -d $1 && $2 =~ ^[0-9a-f]{64}$ && $3 =~ ^[0-9a-f]{64}$ ]] || exit 1
printf '%s  factory.deb\n%s  install-guest.sh\n' "$2" "$3" | shasum -a 256 -c -
dir=$(mktemp -d "$1/Engineer-Factory-XXXXXXXX")
cp factory.deb install-guest.sh "$dir/"
cd "$dir"
printf '%s  factory.deb\n%s  install-guest.sh\n' "$2" "$3" | shasum -a 256 -c -
cat >INSTALL.txt <<GUIDE
Ubuntu Desktop 24.04 @ARCH@
Use a disposable guest. Finish activities, disable policies, back up state
and stop any previous Factory service before upgrading.
Review the preview before running the second command in this directory.

bash install-guest.sh factory.deb $2
bash install-guest.sh factory.deb $2 --install

Open Engineer Factory in Ubuntu. Choose Connect assistant, then macOS.
GUIDE
