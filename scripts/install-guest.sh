#!/bin/bash
# Preview by default. Run inside a disposable Ubuntu desktop guest.
set -euo pipefail
umask 077
fail(){ echo "$1" >&2; exit 1; }
mode=${3:---preview}
[[ $# -ge 2 && $# -le 4 && ( $mode == --verify || $mode == --preview || $mode == --install ) && $2 =~ ^[[:xdigit:]]{64}$ ]] ||
  fail 'Expected a .deb, trusted SHA-256 and optional --verify or --install.'
[[ -f $1 && $1 == *.deb ]] || fail 'Select a local .deb.'
tmp=$(mktemp -d /tmp/engineer-factory.XXXXXXXX)
trap 'rm -rf -- "$tmp"' EXIT
deb=$tmp/engineer-factory.deb
cp -- "$1" "$deb"
printf '%s  %s\n' "$2" "$deb" | sha256sum --check --status || fail 'Checksum mismatch.'
arch=$(dpkg --print-architecture)
[[ $arch == amd64 || $arch == arm64 ]] || fail 'Unsupported guest architecture.'
[[ ${4:-} != wsl || $arch == amd64 ]] || fail 'Windows preview requires an amd64 guest.'
[[ $(dpkg-deb -f "$deb" Package) == engineer-factory && $(dpkg-deb -f "$deb" Architecture) == "$arch" ]] ||
  fail "Expected Engineer Factory for $arch."
version=$(dpkg-deb -f "$deb" Version)
dpkg --validate-version "$version" || fail 'Invalid version.'
echo "Verified Engineer Factory $version ($arch)"
if [[ $mode == --verify ]]; then exit 0; fi
unset ID VERSION_ID
source /etc/os-release
[[ ${ID:-} == ubuntu && $EUID != 0 ]] || fail 'Select Ubuntu with a regular user.'
if [[ ${4:-} == wsl ]]; then
  [[ ${VERSION_ID:-} == 24.04 ]] || fail 'Windows preview requires Ubuntu 24.04.'
else
  [[ ${VERSION_ID:-} =~ ^([0-9]{2})\.(04|10)$ ]] && (( 10#${BASH_REMATCH[1]} >= 24 )) ||
    fail 'Select Ubuntu Desktop 24.04 or newer.'
fi
[[ -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]] || fail 'Open a desktop session.'
if [[ ${4:-} == wsl ]]; then
  [[ -d /mnt/wslg ]] || fail 'Enable WSLg first.'
fi
running=$(systemctl --user list-units --no-legend --plain --no-pager \
  engineer-factory-desktop.service engineer-factory-pilot.service) || fail 'Check user systemd.'
[[ -z $running ]] || fail 'Finish all work and stop the Factory before installing.'
if current=$(dpkg-query -W -f='${db:Status-Status} ${Version}' engineer-factory 2>/dev/null); then
  [[ $current == installed\ * ]] || fail 'Check existing package state.'
  dpkg --compare-versions "$version" gt "${current#installed }" || fail 'Select a newer package.'
  echo 'Back up your private state before upgrading.'
fi
if [[ $mode == --preview ]]; then
  echo 'Preview only. Review the dependency changes before using --install.'
fi
install_args=(--no-remove install "$deb")
apt-get --simulate "${install_args[@]}"
if [[ $mode == --preview ]]; then exit; fi
sudo apt-get "${install_args[@]}"
[[ $(dpkg-query -W -f='${db:Status-Status} ${Version}' engineer-factory) == "installed $version" && -x /opt/engineer-factory/bin/launch ]] ||
  fail 'Check package status and launcher.'
echo 'Open Engineer Factory in the guest to finish setup.'
