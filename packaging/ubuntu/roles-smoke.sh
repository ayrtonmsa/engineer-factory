#!/bin/bash
# Disposable offline OS boundaries. No host paths, accounts or publishing.
set -euo pipefail
test -s "$1"
docker run --rm --network none -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  cat >/tmp/package.deb
  dpkg-deb -x /tmp/package.deb /
  cd /opt/engineer-factory
  export PATH=/opt/engineer-factory/bin:/usr/sbin:/usr/bin:/bin
  for role in executor verifier publisher; do
    useradd -m "$role"
    chmod 700 "/home/$role"
  done
  umask 077
  runuser -u publisher -- bash -ec "echo synthetic >~/write-permission"
  runuser -u executor -- bash -ec "echo synthetic >~/model-login"
  runuser -u executor -- node --input-type=module -e "
    import {executorEnvironment} from \"./src/executor-environment.mjs\"
    import {accessSync,constants} from \"node:fs\"
    import assert from \"node:assert/strict\"
    const env=executorEnvironment({GH_TOKEN:1,SSH_AUTH_SOCK:1,GIT_ASKPASS:1},process.env.HOME)
    assert.equal(env.GH_TOKEN,undefined)
    assert.equal(env.SSH_AUTH_SOCK,undefined)
    assert.equal(env.GIT_ALLOW_PROTOCOL,\"\")
    accessSync(env.HOME+\"/model-login\")
    assert.throws(()=>accessSync(\"/home/publisher/write-permission\"),{code:\"EACCES\"})
    assert.throws(()=>accessSync(\"/home/publisher\",constants.W_OK),{code:\"EACCES\"})
  "
  install -d -m755 /handoff
  runuser -u executor -- printf "%s\n" "export const value = 42" >/handoff/result.mjs
  chmod 444 /handoff/result.mjs
  runuser -u verifier -- bash -euc "
    test ! -r /home/publisher/write-permission
    test ! -r /home/executor/model-login
    test ! -w /handoff/result.mjs
    node --check /handoff/result.mjs
    sha256sum /handoff/result.mjs
  " >/handoff/verified.sha256
  chmod 444 /handoff/verified.sha256
  runuser -u publisher -- bash -euc "
    test ! -r /home/executor/model-login
    test -r ~/write-permission
    sha256sum -c /handoff/verified.sha256
  "
  echo changed >/handoff/result.mjs
  if runuser -u publisher -- sha256sum --status -c /handoff/verified.sha256; then exit 1; fi
  echo "Three UIDs isolated. Changed content rejected. No publication."
' <"$1"
