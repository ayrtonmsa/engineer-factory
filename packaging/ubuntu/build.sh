#!/bin/bash
set -euo pipefail
umask 022
: "${EF_LOCAL_CANDIDATE:=0}" "${EF_OFFLINE_013:=0}"
cd "$(dirname "$0")/../.."
arch=$(dpkg --print-architecture)
case "$arch:$(node -p process.arch)" in
  amd64:x64|arm64:arm64) ;;
  *) echo 'Use a native Linux x64 or arm64 Node runtime.' >&2; exit 1 ;;
esac
if [[ $arch != amd64 && $EF_OFFLINE_013 == 1 ]]; then
  echo 'The offline 0.1.3 dependency set is amd64 only.' >&2
  exit 1
fi
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
app="$root/opt/engineer-factory"
mkdir -p "$app/bin" "$root/DEBIAN" "$root/usr/share/applications" "$root/usr/lib/systemd/user" dist
candidate=false
if [[ $EF_OFFLINE_013 == 1 && $EF_LOCAL_CANDIDATE != 1 ]]; then
  echo 'Reused dependencies are for local candidates only.' >&2
  exit 1
fi
base=$(git rev-parse HEAD)
if [[ $EF_LOCAL_CANDIDATE == 1 ]]; then candidate=true; fi
dirty=false
if [[ -n $(git --no-optional-locks status --porcelain) ]]; then
  [[ $EF_LOCAL_CANDIDATE == 1 ]] || { echo 'Use a clean revision or explicitly enable a local candidate.' >&2; exit 1; }
  dirty=true
fi
git ls-files --cached --others --exclude-standard -z -- .claude/skills/install-factory/SKILL.md AGENTS.md .gitignore .codex/skills README.md CHANGELOG.md docs tests scripts pnpm-lock.yaml pnpm-workspace.yaml src factory public skills package.json package-lock.json LICENSE packaging/ubuntu packaging/macos/transfer.sh plugins/engineer-factory |
node --input-type=module -e '
import {readFileSync,writeFileSync,lstatSync,mkdirSync,realpathSync} from "node:fs"
import {dirname,join,resolve} from "node:path"
import {createHash} from "node:crypto"
const app=process.argv[1], files={}
const hash=bytes=>createHash("sha256").update(bytes).digest("hex")
for(const name of readFileSync(0,"utf8").split("\0").filter(Boolean).sort()){
  const stat=lstatSync(name)
  if(!stat.isFile() || realpathSync(name)!==resolve(name) || /(^|\/)(\.env|\.git\/|\.data\/|node_modules\/|session\.json|credentials\.json|auth\.json)|\.(pem|key|log|deb)$/i.test(name))throw Error("Unexpected package input.")
  const target=join(app,name)
  mkdirSync(dirname(target),{recursive:true})
  writeFileSync(target,readFileSync(name),{flag:"wx",mode:stat.mode & 0o111?0o755:0o644})
  files[name]=hash(readFileSync(target))
  if(files[name]!==hash(readFileSync(name)))throw Error("Changed source file.")
}
for(const path of ["CHANGELOG.md","factory/application.mjs","packaging/ubuntu/launch","plugins/engineer-factory/.mcp.json"])
  if(!files[path])throw Error("Missing package input.")
writeFileSync(join(app,"self-source.json"),JSON.stringify(files))
' "$app"
printf '{"base":"%s","localChanges":%s,"localCandidate":%s,"reusedDependencies":%s}\n' "$base" "$dirty" "$candidate" "$([[ $EF_OFFLINE_013 == 1 ]] && echo true || echo false)" > "$app/build-info.json"
node -e 'const v=require("./package.json").version,l=require("./package-lock.json");if([l.version,l.packages[""].version,require("./plugins/engineer-factory/.claude-plugin/plugin.json").version].some(x=>x!==v))throw Error("Version mismatch")'
install -m755 "$(node -p process.execPath)" "$app/bin/node"
npm_root=$(node -p 'require("node:path").resolve(process.execPath,"../../lib/node_modules/npm")')
test -s "$npm_root/LICENSE"
mkdir -p "$app/lib/node_modules/npm"
(cd "$npm_root" && tar -cf - LICENSE README.md bin lib index.js node_modules package.json) | tar -C "$app/lib/node_modules/npm" -xf -
ln -s ../lib/node_modules/npm/bin/npm-cli.js "$app/bin/npm"
install -m644 "$(node -p 'require("node:path").resolve(process.execPath,"../../LICENSE")')" "$app/NODE-LICENSE"
if [[ $EF_OFFLINE_013 == 1 ]]; then
  previous=dist/engineer-factory_0.1.3_amd64.deb
  echo "929dae27d2574c93b9bac9401b10808969e280a0bdfa8881531c05334821b1ea  $previous" | sha256sum -c -
  mkdir "$root/old"
  dpkg-deb --fsys-tarfile "$previous" | tar -xf - -C "$root/old" ./opt/engineer-factory/node_modules ./opt/engineer-factory/package-lock.json
  old="$root/old/opt/engineer-factory"
  node -e 'const a=require(process.argv[1]),b=require("./package-lock.json");a.version=a.packages[""].version=b.version;require("node:assert/strict").deepEqual(a,b)' "$old/package-lock.json"
  mv "$old/node_modules" "$app/"
  rm -rf "$root/old"
else
  (cd "$app" && npm ci --omit=dev --include=optional --ignore-scripts --no-audit --no-fund --fetch-retries=1)
fi
(cd "$app" && bin/node --input-type=module -e "await import('@openai/codex-sdk'); await import('./factory/application.mjs'); await import('@modelcontextprotocol/sdk/server/index.js')")
"$app/bin/node" "$app/node_modules/@openai/codex/bin/codex.js" --version
install -d -m755 "$app/libexec"
install -m644 packaging/ubuntu/isolation-profile "$app/libexec/"
install -m755 packaging/ubuntu/enable-isolation "$app/libexec/"
install -m755 packaging/ubuntu/postinst packaging/ubuntu/prerm "$root/DEBIAN/"
printf 'interest-noawait /usr/bin/bwrap\n' > "$root/DEBIAN/triggers"
install -m755 packaging/ubuntu/launch "$app/bin/launch"
install -m644 packaging/ubuntu/engineer-factory.desktop "$root/usr/share/applications/"
install -Dm644 packaging/ubuntu/engineer-factory.svg "$root/usr/share/icons/hicolor/scalable/apps/engineer-factory.svg"
meta=io.github.ayrtonmsa.EngineerFactory.metainfo.xml
install -Dm644 "packaging/ubuntu/$meta" "$root/usr/share/metainfo/$meta"
install -Dm644 LICENSE "$root/usr/share/doc/engineer-factory/copyright"
install -m644 packaging/ubuntu/engineer-factory-desktop.service "$root/usr/lib/systemd/user/"
version=$(node -p 'require("./package.json").version')
cat > "$root/DEBIAN/control" <<CONTROL
Package: engineer-factory
Version: ${version/-/\~}
Architecture: $arch
Section: devel
Priority: optional
Maintainer: Engineer Factory contributors <ayrtonmsa@users.noreply.github.com>
Homepage: https://github.com/ayrtonmsa/engineer-factory
Depends: python3, git, gh, xdg-utils, zstd, bubblewrap, pkexec, zenity, systemd, libc6 (>= 2.35), libstdc++6, ca-certificates
Description: Plan and review software changes with local workflows
 Connect coding assistants to projects through MCP, configure providers
 for each stage and inspect reports before approving changes.
 Project license: FSL-1.1-MIT. Support is available through project issues.
CONTROL
chmod -R go-w "$root"
chmod 755 "$root"
output=${EF_OUTPUT_DIR:-dist}
mkdir -p "$output"
target="$output/engineer-factory_${version}_${arch}.deb"
test ! -e "$target" || { echo "Package already exists: $target" >&2; exit 1; }
if [[ $candidate == false ]]; then
  test "$(git rev-parse HEAD)" = "$base"
  test -z "$(git --no-optional-locks status --porcelain)"
fi
artifact=$(mktemp --tmpdir="$output" .engineer-factory-XXXXXXXX)
trap 'rm -rf "$root"; rm -f "$artifact"' EXIT
dpkg-deb -Zgzip -z1 --root-owner-group --build "$root" "$artifact"
chmod 644 "$artifact"
ln -T "$artifact" "$target"
echo "Built $target"
