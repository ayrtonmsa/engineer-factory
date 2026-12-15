#!/bin/bash
# Run only inside the disposable, offline QEMU guest.
set -euo pipefail
grep -qw factory.reboot_fixture=1 /proc/cmdline
test "$(id -un)" = ubuntu
cd /opt/engineer-factory
export LANG=C.UTF-8 PATH="/opt/engineer-factory/bin:$HOME/.local/bin:/usr/bin:/bin"
export ENGINEER_FACTORY_DATA="$HOME/.local/share/engineer-factory/desktop"
systemctl --user import-environment DISPLAY XAUTHORITY LANG
choose_window(){
  local label=$1 win pid
  shift
  for i in {1..200}; do
    win=$(xdotool search --onlyvisible --name '^Engineer Factory$' 2>/dev/null | head -1 || true)
    if [[ -n $win ]]; then
      pid=$(xdotool getwindowpid "$win" 2>/dev/null || true)
      if [[ -n $pid ]] && grep -aFq -- "$label" "/proc/$pid/cmdline"; then
        sleep .3
        xdotool windowfocus --sync "$win" key --delay 90 "$@"
        return
      fi
    fi
    sleep .1
  done
  echo "Missing window $label"
  exit 1
}
if [[ ! -f $HOME/first-boot ]]; then
  bin/launch &
  launcher=$!
  choose_window 'Conectar assistente' End Return
  choose_window 'Permitir solicitações' Tab space Tab Tab Return
  choose_window '--height=490' Escape
  wait "$launcher"
  node scripts/assistant-gui-smoke.mjs --first-boot &
  client=$!
  choose_window 'Criar e compartilhar' Tab space Tab Tab Return
  wait "$client"
  sha256sum "$ENGINEER_FACTORY_DATA"/clients/*/{mcp,grant.json,projects.json} >"$HOME/grants"
  cat /proc/sys/kernel/random/boot_id >"$HOME/first-boot"
  echo EF_FIRST_BOOT_OK
else
  ! cmp -s "$HOME/first-boot" /proc/sys/kernel/random/boot_id || exit 1
  if systemctl --user is-active --quiet engineer-factory-desktop.service; then exit 1; fi
  sha256sum --status -c "$HOME/grants"
  node scripts/assistant-gui-smoke.mjs --after-reboot &
  client=$!
  choose_window 'Qual projeto compartilhar' Escape
  wait "$client"
  systemctl --user is-active --quiet engineer-factory-desktop.service
  sha256sum --status -c "$HOME/grants"
  echo EF_SECOND_BOOT_OK
fi
