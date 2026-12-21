#!/bin/bash
# The container receives only the deb and the synthetic service check. No host mounts or login.
set -euo pipefail
test -s "$1"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp "$1" "$temp/engineer-factory.deb"
cp "$(dirname "$0")/check-installed.mjs" "$temp/check.mjs"
tar -C "$temp" -cf - engineer-factory.deb check.mjs | docker run --rm -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  tar -C /tmp -xf -
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  expected_version=$(dpkg-deb -f /tmp/engineer-factory.deb Version)
  apt-get -y --no-install-recommends install /tmp/engineer-factory.deb >/tmp/install.log || { tail -30 /tmp/install.log; exit 1; }
  dpkg-query -W engineer-factory git zenity bubblewrap
  test "$(dpkg-query -W -f=\${Version} engineer-factory)" = "$expected_version"
  test -f /usr/share/applications/engineer-factory.desktop
  test -f /usr/lib/systemd/user/engineer-factory-desktop.service
  cd /opt/engineer-factory
  test -x bin/launch
  id ubuntu >/dev/null 2>&1 || useradd -m ubuntu
  runuser -u ubuntu -- env HOME=/home/ubuntu PATH="/opt/engineer-factory/bin:/usr/bin:/bin" bash -euc "
    umask 077
    export ENGINEER_FACTORY_DATA=/home/ubuntu/desktop ENGINEER_FACTORY_PORT=14328
    node --version
    node factory/server.mjs &
    pid=\$!
    for i in {1..60}; do
      kill -0 \$pid
      if test -s \"\$ENGINEER_FACTORY_DATA/session.json\"; then break; fi
      sleep .2
    done
    node --input-type=module - cold \"\$1\" </tmp/check.mjs
    kill \$pid
    wait \$pid
    echo Installed service passed as unprivileged user
  " check "$expected_version"
'
