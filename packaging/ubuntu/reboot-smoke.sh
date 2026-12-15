#!/bin/bash
# Two boots of one offline Ubuntu VM. Only the deb crosses into the test session.
set -euo pipefail
test -s "$1"
test -w /dev/kvm
work=$(mktemp -d)
base=ef-reboot-guest-${work##*.}
cleanup(){
  docker rm "$base" >/dev/null 2>&1 || true
  docker image rm "$base" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT
docker build -t "$base" - <<'DOCKER'
FROM ubuntu:24.04
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get -y --no-install-recommends install systemd-sysv dbus-user-session linux-image-virtual initramfs-tools e2fsprogs kmod zstd xvfb xauth xdotool fonts-dejavu-core git zenity bubblewrap pkexec ca-certificates
DOCKER
docker create --name "$base" "$base" true >/dev/null
docker cp -L "$base:/boot/vmlinuz" "$work/kernel"
docker cp -L "$base:/boot/initrd.img" "$work/initrd"
docker run --rm -i --network none "$base" bash -euc '
  set -o pipefail
  cat >/tmp/engineer-factory.deb
  DEBIAN_FRONTEND=noninteractive dpkg -i /tmp/engineer-factory.deb >&2
  id ubuntu >/dev/null 2>&1 || useradd -m ubuntu
  cat >/etc/systemd/system/factory-test.service <<EOF
[Unit]
After=systemd-user-sessions.service
ConditionKernelCommandLine=factory.reboot_fixture=1
[Service]
Type=oneshot
ExecStart=/bin/bash /usr/local/bin/test-session
StandardOutput=journal+console
StandardError=journal+console
TimeoutStartSec=150
[Install]
WantedBy=multi-user.target
EOF
  cat >/usr/local/bin/test-session <<"EOF"
set -eu
grep -qw factory.reboot_fixture=1 /proc/cmdline
uid=$(id -u ubuntu)
systemctl start user@$uid.service
export XDG_RUNTIME_DIR=/run/user/$uid
export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
action=reboot
if test -f /home/ubuntu/first-boot; then action=poweroff; fi
if runuser -u ubuntu -- env HOME=/home/ubuntu XDG_RUNTIME_DIR="$XDG_RUNTIME_DIR" DBUS_SESSION_BUS_ADDRESS="$DBUS_SESSION_BUS_ADDRESS" xvfb-run -a bash /opt/engineer-factory/packaging/ubuntu/reboot-session.sh; then
  systemctl --no-block "$action"
else
  echo EF_TEST_FAILED
  journalctl -b --no-pager -n 20
  systemctl --no-block poweroff
fi
EOF
  systemctl enable factory-test.service >&2
  mkdir /guest
  tar -C / --one-file-system --exclude=./guest --exclude=./.dockerenv --exclude=./tmp/engineer-factory.deb --exclude=./var/lib/apt/lists -cf - . | tar -C /guest -xf -
  truncate -s 4G /disk
  mkfs.ext4 -q -d /guest /disk >&2
  gzip -1c /disk
' < "$1" | gzip -dc | dd bs=1M conv=sparse status=none of="$work/root.img"
timeout 300 qemu-system-x86_64 -accel kvm -cpu host -m 3072 -smp 2 -nodefaults -display none -nic none -serial stdio \
  -kernel "$work/kernel" -initrd "$work/initrd" -drive "if=virtio,format=raw,file=$work/root.img" \
  -append "root=/dev/vda rw console=ttyS0 quiet factory.reboot_fixture=1" | tee "$work/console"
grep -q EF_FIRST_BOOT_OK "$work/console"
grep -q EF_SECOND_BOOT_OK "$work/console"
echo "VM reboot restored the scoped MCP connection and local dialogs"
