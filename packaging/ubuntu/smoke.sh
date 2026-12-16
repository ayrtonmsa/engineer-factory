#!/bin/bash
# Exercise the packaged runtime in a private directory without installing it.
set -euo pipefail
umask 077
tmp=$(mktemp -d)
cleanup() {
  if [[ -n ${pid:-} ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
dpkg-deb -x "$1" "$tmp"
cd "$tmp/opt/engineer-factory"
test ! -e .data
test -x bin/launch
bin/node bin/npm --version
test -s plugins/engineer-factory/.mcp.json
export ENGINEER_FACTORY_DATA="$tmp/state"
export ENGINEER_FACTORY_PORT="$(bin/node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
start() {
  bin/node factory/server.mjs >/dev/null &
  pid=$!
  for i in {1..80}; do
    kill -0 "$pid"
    if [[ -s "$ENGINEER_FACTORY_DATA/session.json" ]]; then return; fi
    sleep .1
  done
  exit 1
}
start
bin/node factory/cli.mjs factory.self-status > "$tmp/self.json"
bin/node -e 'const s=require(process.argv[1]);require("assert")(s.ready && s.skills.length>=6)' "$tmp/self.json"
bin/node factory/cli.mjs project.example-preview | bin/node -e '
const result=JSON.parse(require("fs").readFileSync(0))
require("assert").match(result.digest,/^[a-f0-9]{64}$/)'
printf '%s\n' '{"provider":"gemini","onlyIfUnrouted":true}' > "$tmp/choice.json"
bin/node factory/cli.mjs factory.provider "$tmp/choice.json"
kill "$pid"
wait "$pid"
pid=
start
bin/node factory/cli.mjs factory.self-status | cmp - "$tmp/self.json"
bin/node factory/cli.mjs factory.selection | bin/node -e '
const result=JSON.parse(require("fs").readFileSync(0))
require("assert").deepStrictEqual(result,{defaultProvider:"gemini",routed:false})
console.log("Packaged service retained provider after restart")'
bin/node --input-type=module <<'JS'
import {createClient,connectClient} from './factory/client-setup.mjs'
const root=process.env.ENGINEER_FACTORY_DATA
await connectClient(root,createClient(root,'manual'))
JS
kill "$pid"
wait "$pid"
pid=
start
bin/node --input-type=module <<'JS'
import {probe} from './factory/client-setup.mjs'
import {readdirSync} from 'node:fs'
const folder=process.env.ENGINEER_FACTORY_DATA+'/clients'
await probe(folder+'/'+readdirSync(folder)[0]+'/mcp')
console.log('Packaged MCP retained after restart')
JS
