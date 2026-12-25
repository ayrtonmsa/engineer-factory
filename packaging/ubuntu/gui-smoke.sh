#!/bin/bash
# Exercise real Zenity dialogs in a disposable guest. No host display, home or session.
set -euo pipefail
test -f "$1"
docker run --rm -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  cat >/tmp/engineer-factory.deb
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  apt-get -y --no-install-recommends install /tmp/engineer-factory.deb xvfb xauth xdotool dbus-x11 fonts-dejavu-core >/tmp/install.log
  cd /opt/engineer-factory
  id ubuntu >/dev/null 2>&1 || useradd -m ubuntu
  runuser -u ubuntu -- env HOME=/home/ubuntu PATH="/opt/engineer-factory/bin:/usr/bin:/bin" LANG=C.UTF-8 \
    xvfb-run -a dbus-run-session -- timeout 90 bash -euc "
    umask 077
    export ENGINEER_FACTORY_DATA=/home/ubuntu/desktop ENGINEER_FACTORY_PORT=14328
    node factory/server.mjs &
    server=\$!
    for i in {1..80}; do test -s \"\$ENGINEER_FACTORY_DATA/session.json\" && break; sleep .2; done
    node factory/cli.mjs factory.self-status | grep -F ready | grep true
    choose_window(){
      local label=\$1
      shift
      for i in {1..100}; do
        win=\$(xdotool search --onlyvisible --name \"^Engineer Factory( · Factory · factory_register)?\$\" 2>/dev/null | head -1)
        if test -n \"\$win\"; then
          pid=\$(xdotool getwindowpid \"\$win\" 2>/dev/null || true)
          if test -n \"\$pid\" && grep -aFq -- \"\$label\" /proc/\$pid/cmdline; then
            sleep .3
            xdotool windowfocus --sync \"\$win\" key --delay 90 \"\$@\"
            return
          fi
        fi
        sleep .1
      done
      echo \"Dialog missing: \$label\" >&2
      exit 1
    }
    node factory/desktop.mjs &
    desktop=\$!
    choose_window \"Conectar assistente\" End Return
    choose_window \"Permitir solicitações\" Tab space Tab Tab Return
    choose_window \"--height=490\" Escape
    choose_window \"Configuração\" Home Return
    wait \$desktop
    node scripts/assistant-gui-smoke.mjs &
    client=\$!
    choose_window \"Criar e compartilhar\" Tab space Tab Tab Return
    wait \$client
    for provider in Codex Claude Gemini; do
      node factory/desktop.mjs &
      desktop=\$!
      choose_window \"Escolha o projeto\" Home Down Down Down Down Return
      case \$provider in
        Codex) choose_window \"Verificar assinatura\" Home Return ;;
        Claude) choose_window \"Verificar assinatura\" Home Down Return ;;
        Gemini) choose_window \"Verificar assinatura\" Home Down Down Return ;;
      esac
      choose_window \"Entrar pelo navegador\" Home Down Return
      choose_window \"Abrir o login oficial\" Escape
      wait \$desktop
      echo \"\$provider login confirmation cancelled\"
    done
    node factory/cli.mjs factory.self-status | grep -F ready | grep true
    test ! -d \"\$ENGINEER_FACTORY_DATA/tasks\"
    kill \$server
    wait \$server
  "
' <"$1"
