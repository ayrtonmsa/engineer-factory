#!/bin/bash
# The container receives only the deb. No host mounts, provider login or privileged mode.
set -euo pipefail
test -f "$1"
docker run --rm -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  cat >/tmp/engineer-factory.deb
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  apt-get -y --no-install-recommends install /tmp/engineer-factory.deb >/tmp/install.log || { tail -30 /tmp/install.log; exit 1; }
  dpkg-query -W engineer-factory git zenity bubblewrap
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
    node factory/cli.mjs factory.self-status | grep -F ready | grep true
    node factory/cli.mjs project.example-preview | grep digest
    kill \$pid
    wait \$pid
    echo Installed service passed as unprivileged user
  "
' <"$1"
