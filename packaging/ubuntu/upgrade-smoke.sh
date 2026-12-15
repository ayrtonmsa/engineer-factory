#!/bin/bash
# Install two local builds in one disposable Ubuntu guest. No mounted home or credentials.
set -euo pipefail
test -s "$1"
test -s "$2"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cp "$1" "$temp/old.deb"
cp "$2" "$temp/new.deb"
cat >"$temp/check.mjs" <<'JS'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
const data=process.env.ENGINEER_FACTORY_DATA
assert.equal(data,'/home/ubuntu/desktop')
const first=process.argv[2]==='before'
const marker=join(data,'upgrade-fixture.json')
if(first && existsSync('factory/client-setup.mjs')){
  const {createClient,connectClient}=await import('./factory/client-setup.mjs')
  const projectId=JSON.parse(readFileSync(join(data,'settings/self-project.json'))).projectId
  const name=createClient(data,'manual')
  const {launcher}=await connectClient(data,name)
  writeFileSync(join(data,'clients',name,'projects.json'),JSON.stringify([projectId]))
  writeFileSync(marker,JSON.stringify({launcher,projectId}),{flag:'wx'})
}
if(existsSync(marker)){
  const {launcher,projectId}=JSON.parse(readFileSync(marker))
  const client=new Client({name:'check-upgrade',version:'1.0.0'})
  await client.connect(new StdioClientTransport({command:launcher}))
  try{
    const version=JSON.parse(readFileSync('package.json')).version
    assert.equal(client.getServerVersion().version,version)
    const result=await client.callTool({name:'factory_onboard',arguments:{}})
    assert.deepEqual(JSON.parse(result.content[0].text).projects.map(p=>p.id),[projectId])
    console.log('MCP scope verified on',version)
  }finally{await client.close()}
}
JS
tar -C "$temp" -cf - old.deb new.deb check.mjs | docker run --rm -i --platform "linux/$(dpkg --print-architecture)" ubuntu:24.04 bash -euc '
  cd /tmp
  tar -xf -
  export DEBIAN_FRONTEND=noninteractive
  apt-get -qq update
  # Previous unreleased builds can have the same version. Lower only the fixture control version.
  if test "$(dpkg-deb -f old.deb Version)" = "$(dpkg-deb -f new.deb Version)"; then
    dpkg-deb -R old.deb old
    sed -i "/^Version:/s/$/~pilot/" old/DEBIAN/control
    dpkg-deb -Zgzip -z1 -b old old.deb
  fi
  apt-get -y --no-install-recommends install /tmp/old.deb >/tmp/install.log
  id ubuntu >/dev/null 2>&1 || useradd -m ubuntu
  service_check(){
    cd /opt/engineer-factory
    runuser -u ubuntu -- env HOME=/home/ubuntu PATH="/opt/engineer-factory/bin:/usr/bin:/bin" bash -euc "
      umask 077
      export ENGINEER_FACTORY_DATA=/home/ubuntu/desktop ENGINEER_FACTORY_PORT=14328
      node factory/server.mjs >/dev/null &
      pid=\$!
      for i in {1..80}; do test -s \"\$ENGINEER_FACTORY_DATA/session.json\" && break; sleep .15; done
      node factory/cli.mjs factory.self-status | grep -E \"projectId|ready|revision\" >/home/ubuntu/$1
      node factory/cli.mjs factory.selection >>/home/ubuntu/$1
      node --input-type=module - $1 </tmp/check.mjs
      kill \$pid
      wait \$pid
    "
  }
  service_check before
  apt-get -y --no-install-recommends install /tmp/new.deb >/tmp/upgrade.log
  grep -F "Unpacking engineer-factory" /tmp/upgrade.log
  service_check after
  cmp /home/ubuntu/before /home/ubuntu/after
  grep ready /home/ubuntu/after | grep true
  echo "Upgrade retained self project, skills revision and routing"
'
