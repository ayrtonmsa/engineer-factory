#!/bin/bash
# Install two local builds in one disposable Ubuntu guest. No mounted home or credentials.
set -euo pipefail
test -s "$1"
test -s "$2"
sha256sum "$1" "$2"
for package in "$1" "$2"; do
  test "$(dpkg-deb -f "$package" Package)" = engineer-factory
  test "$(dpkg-deb -f "$package" Architecture)" = "$(dpkg --print-architecture)"
done
if test "$#" = 3 && test "$3" = --synthetic; then
  cmp "$1" "$2"
  echo "Synthetic control fixture only. This does not qualify a release upgrade."
else
  test "$#" = 2
  dpkg --compare-versions "$(dpkg-deb -f "$1" Version)" lt "$(dpkg-deb -f "$2" Version)"
fi
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp "$1" "$temp/old.deb"
cp "$2" "$temp/new.deb"
cp "$(dirname "$0")/check-installed.mjs" "$temp/check.mjs"
tar -C "$temp" -cf - old.deb new.deb check.mjs | docker run --rm -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  cd /tmp
  tar --no-same-owner -xf -
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  # Capture both payload versions before changing the synthetic control record.
  old_version=$(dpkg-deb -f old.deb Version)
  new_version=$(dpkg-deb -f new.deb Version)
  # Previous unreleased builds can have the same version. Lower only the fixture control version.
  if test "$old_version" = "$new_version"; then
    echo "Synthetic upgrade: lowering only the previous package control version"
    dpkg-deb -R old.deb old
    sed -i "/^Version:/s/$/~pilot/" old/DEBIAN/control
    dpkg-deb -Zgzip -z1 -b old old.deb
  fi
  dpkg --compare-versions "$(dpkg-deb -f old.deb Version)" lt "$(dpkg-deb -f new.deb Version)"
  apt-get -y --no-remove --no-install-recommends install /tmp/old.deb >/tmp/install.log
  test "$(dpkg-query -W -f=\${Version} engineer-factory)" = "$(dpkg-deb -f /tmp/old.deb Version)"
  id ubuntu >/dev/null 2>&1 || useradd -m ubuntu
  service_check(){
    cd /opt/engineer-factory
    runuser -u ubuntu -- env HOME=/home/ubuntu PATH="/opt/engineer-factory/bin:/usr/bin:/bin" bash -euc "
      umask 077
      export ENGINEER_FACTORY_DATA=/home/ubuntu/desktop ENGINEER_FACTORY_PORT=14328
      node factory/server.mjs >/dev/null &
      pid=\$!
      for i in {1..80}; do
        kill -0 \$pid
        if test -s \"\$ENGINEER_FACTORY_DATA/session.json\" && node factory/cli.mjs factory.selection >/dev/null 2>&1; then break; fi
        sleep .15
      done
      node --input-type=module - \"\$1\" \"\$2\" </tmp/check.mjs
      kill \$pid
      wait \$pid
    " check "$1" "$2"
  }
  service_check before "$old_version"
  apt-get -y --no-remove --no-install-recommends install /tmp/new.deb >/tmp/upgrade.log
  grep -F "Unpacking engineer-factory" /tmp/upgrade.log
  test "$(dpkg-query -W -f=\${Version} engineer-factory)" = "$(dpkg-deb -f /tmp/new.deb Version)"
  service_check after "$new_version"
  echo "Upgrade retained self project, skills revision and routing"
'
