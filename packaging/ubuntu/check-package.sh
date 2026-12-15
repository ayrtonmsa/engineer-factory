#!/bin/bash
# Inspect an extracted package without changing a running installation.
set -euo pipefail
umask 077
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
deb=$1
test "$(dpkg-deb -f "$deb" Architecture)" = "$(dpkg --print-architecture)"
version=$(node -p 'require("./package.json").version')
test "$(dpkg-deb -f "$deb" Version)" = "${version/-/\~}"
dpkg-deb -f "$deb" Depends | grep -qw gh
dpkg-deb -R "$deb" "$root"
app="$root/opt/engineer-factory"
for file in postinst prerm; do
  test -x "$root/DEBIAN/$file"
  cmp "$root/DEBIAN/$file" "packaging/ubuntu/$file"
done
for file in bin/launch libexec/enable-isolation; do
  test -x "$app/$file"
  cmp "$app/$file" "packaging/ubuntu/$(basename "$file")"
done
cmp "$root/usr/lib/systemd/user/engineer-factory-desktop.service" packaging/ubuntu/engineer-factory-desktop.service
cmp "$root/usr/share/applications/engineer-factory.desktop" packaging/ubuntu/engineer-factory.desktop
desktop="$root/usr/share/applications/engineer-factory.desktop"
meta=io.github.ayrtonmsa.EngineerFactory.metainfo.xml
cmp "$root/usr/share/metainfo/$meta" "packaging/ubuntu/$meta"
cmp "$root/usr/share/icons/hicolor/scalable/apps/engineer-factory.svg" packaging/ubuntu/engineer-factory.svg
cmp "$root/usr/share/doc/engineer-factory/copyright" LICENSE
grep -Fxq 'Icon=engineer-factory' "$desktop"
test "$(dpkg-deb -f "$deb" Homepage)" = https://github.com/ayrtonmsa/engineer-factory
desktop-file-validate "$desktop"
grep -Fxq "Exec=/opt/engineer-factory/bin/launch --updates" "$desktop"
"$app/bin/node" --check "$app/factory/desktop-update.mjs"
bash -n "$app/scripts/install-guest.sh"
test "$("$app/bin/node" -p process.arch)" = "$(node -p process.arch)"
for module in state-backup release-updates; do
  "$app/bin/node" --check "$app/factory/$module.mjs"
done
appstreamcli validate --no-net "$root/usr/share/metainfo/$meta"
python3 - "$root" "$meta" <<'PY'
import json, pathlib, sys, xml.etree.ElementTree as ET
root = pathlib.Path(sys.argv[1])
component = ET.parse(root / 'usr/share/metainfo' / sys.argv[2])
assert component.findtext('id') + '.metainfo.xml' == sys.argv[2]
assert component.findtext("launchable[@type='desktop-id']") == 'engineer-factory.desktop'
package = json.loads((root / 'opt/engineer-factory/package.json').read_text())
assert component.findtext('project_license') == 'LicenseRef-' + package['license']
icon = ET.parse(root / 'usr/share/icons/hicolor/scalable/apps/engineer-factory.svg')
assert icon.getroot().tag == '{http://www.w3.org/2000/svg}svg'
PY
test ! -e "$app/.data"
test ! -e "$app/.git"
"$app/bin/node" --input-type=module - "$app" <<'JS'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
const app=process.argv[2]
const info=JSON.parse(readFileSync(join(app,'build-info.json')))
assert.match(info.base,/^[a-f0-9]{40}$/)
assert.equal(typeof info.localCandidate,'boolean')
if(!info.localCandidate){
  assert.equal(info.localChanges,false)
  assert.equal(info.reusedDependencies,false)
}
if(process.env.GITHUB_ACTIONS==='true'){
  assert.equal(info.localCandidate,false)
  assert.equal(info.base,process.env.GITHUB_SHA)
}
const files=JSON.parse(readFileSync(join(app,'self-source.json')))
for(const [name,hash] of Object.entries(files)){
  for(const root of ['.',app])assert.equal(createHash('sha256').update(readFileSync(join(root,name))).digest('hex'),hash,name)
}
const {snapshotFiles}=await import(pathToFileURL(join(app,'factory/independent-checks.mjs')))
const result=snapshotFiles(app,Object.keys(files),'sha1')
assert.equal(result.files,Object.keys(files).length)
await import(pathToFileURL(join(app,'factory/application.mjs')))
console.log('Verified source files, independent snapshot and runtime imports:',result.files)
JS
