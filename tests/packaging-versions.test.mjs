import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {copyFileSync,existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'

function isPrivateUbuntuSource(root){
  const entry=name=>lstatSync(join(root,name),{throwIfNoEntry:false})
  return entry('.git')?.isDirectory()===true &&
    ['scripts/install-guest.sh','packaging/ubuntu/build.sh','packaging/macos/transfer.sh']
      .every(name=>entry(name)?.isFile()) &&
    ['self-source.json','packaging/windows/build.sh','packaging/macos/build.py','.github/workflows']
      .every(name=>entry(name)===undefined)
}

function makeFixture(t){
  const root=mkdtempSync(join(tmpdir(),'factory-packaging-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path=name=>join(root,name)
  function put(name,data,mode=0o600){
    mkdirSync(dirname(path(name)),{recursive:true})
    writeFileSync(path(name),data,{mode})
  }
  return {root,path,put}
}

function makeSut(t){
  const {root,path,put}=makeFixture(t)
  for(const name of ['packaging/windows/build.sh','packaging/macos/build.py','scripts/install-guest.sh']){
    mkdirSync(dirname(path(name)),{recursive:true})
    copyFileSync(name,path(name))
  }
  for(const name of ['packaging/windows/setup.nsi','packaging/windows/icon.py','packaging/macos/Factory',
    'packaging/macos/transfer.sh','packaging/ubuntu/engineer-factory.svg','scripts/connect-host.mjs',
    'factory/host-bridge.mjs','LICENSE'])put(name,'')
  put('fixture.deb','synthetic')
  const sha=createHash('sha256').update('synthetic').digest('hex')
  const bin=path('tools')
  mkdirSync(bin)
  for(const name of ['bash','realpath','dirname','mkdir','mktemp','rm','cp','sha256sum','cut','cmp','ln','python3']){
    symlinkSync('/usr/bin/'+name,join(bin,name))
  }
  symlinkSync(process.execPath,join(bin,'node'))
  const fake=(name,body)=>put('tools/'+name,'#!/bin/bash\nset -eu\n'+body+'\n',0o700)
  fake('dpkg','case "$1" in --print-architecture) echo amd64;; --validate-version) exec /usr/bin/dpkg "$@";; *) exit 1;; esac')
  fake('dpkg-deb','case "$3" in Package) echo "$PRODUCT";; Architecture) echo "$CPU";; Version) echo "$DEB_VERSION";; *) exit 1;; esac')
  fake('makensis','printf "%s\\n" "$@" > "$CAPTURE"\nprintf synthetic > Factory.exe')
  fake('7z',`target='extracted/$PLUGINSDIR'
mkdir -p "$target/scripts" "$target/factory"
cp factory.deb install-guest.sh "$target"
cp scripts/connect-host.mjs "$target/scripts"
cp factory/host-bridge.mjs "$target/factory"`)
  // The real producer writes its plist and ZIP. Only the artwork bindings are synthetic.
  put('stubs/gi/__init__.py','def require_version(*args): pass\n')
  put('stubs/gi/repository.py',`class Rsvg:
    class Handle:
        @classmethod
        def new_from_data(cls, data): return cls()
        def get_pixbuf(self): return self
        def get_pixels(self): return b''
`)
  put('stubs/PIL/__init__.py',`class Image:
    @classmethod
    def frombytes(cls, *args): return cls()
    def save(self, path): path.write_bytes(b'fixture')
`)
  function build(platform,version,overrides={}){
    put('package.json',JSON.stringify({version}))
    const windows=platform==='windows'
    const output=path(windows?'Factory.exe':'Factory.zip')
    const env={PATH:bin,HOME:root,PYTHONPATH:path('stubs'),PYTHONDONTWRITEBYTECODE:'1',
      CAPTURE:path('nsis-args'),PRODUCT:'engineer-factory',CPU:windows?'amd64':'arm64',
      DEB_VERSION:String(version).replace('-','~'),...overrides}
    const args=[windows?'packaging/windows/build.sh':'packaging/macos/build.py',path('fixture.deb'),sha,output]
    const result=spawnSync(windows?'/bin/bash':'/usr/bin/python3',args,{cwd:root,env,encoding:'utf8',timeout:10000})
    return {...result,output}
  }
  function metadata(platform,output){
    if(platform==='windows')return readFileSync(path('nsis-args'),'utf8').trim().split('\n')
    const code=`import json, plistlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    info = plistlib.loads(archive.read('Engineer Factory.app/Contents/Info.plist'))
    print(json.dumps([info['CFBundleShortVersionString'], info['CFBundleVersion']]))`
    const result=spawnSync('/usr/bin/python3',['-I','-B','-c',code,output],{encoding:'utf8',timeout:10000})
    assert.equal(result.status,0,result.stderr)
    return JSON.parse(result.stdout)
  }
  return {build,metadata}
}

function makeInventorySut(t){
  const {root,path,put}=makeFixture(t)
  mkdirSync(path('.git'))
  put('scripts/install-guest.sh','')
  put('packaging/ubuntu/build.sh','')
  put('packaging/macos/transfer.sh','')
  return {path,put,isPrivate:()=>isPrivateUbuntuSource(root)}
}

test('only the private Ubuntu source inventory qualifies without host producers',t=>{
  const {path,put,isPrivate}=makeInventorySut(t)
  assert.equal(isPrivate(),true)
  put('self-source.json','{}')
  assert.equal(isPrivate(),false)
  rmSync(path('self-source.json'))
  for(const name of ['scripts/install-guest.sh','packaging/ubuntu/build.sh','packaging/macos/transfer.sh']){
    rmSync(path(name))
    assert.equal(isPrivate(),false,name)
    put(name,'')
  }
  rmSync(path('.git'),{recursive:true})
  assert.equal(isPrivate(),false)
  put('.git','gitdir: synthetic')
  assert.equal(isPrivate(),false)
})

test('complete and partial host source inventories keep packaging tests mandatory',t=>{
  const {path,put,isPrivate}=makeInventorySut(t)
  const windows='packaging/windows/build.sh',macos='packaging/macos/build.py'
  put(windows,'')
  assert.equal(isPrivate(),false,'missing macOS producer')
  put(macos,'')
  assert.equal(isPrivate(),false,'both producers present')
  rmSync(path(windows))
  assert.equal(isPrivate(),false,'missing Windows producer')
  put('.github/workflows/release.yml','')
  put(windows,'')
  assert.equal(isPrivate(),false,'complete checkout')
  rmSync(path(windows))
  rmSync(path(macos))
  assert.equal(isPrivate(),false,'workflow present without either producer')
})

const producerOptions={skip:isPrivateUbuntuSource(process.cwd())
  ?'The private Ubuntu source copy excludes the Windows and macOS packaging producers.'
  :false}

for(const platform of ['windows','macos']){
  for(const [version,release,windowsBuild,macBuild] of [
    ['0.2.0','0.2.0','65535','9999'],['0.2.0-alpha.5','0.2.0','5','5'],['1.12.3-alpha.17','1.12.3','17','17']
  ])test(`${platform} preserves ${version} and emits numeric platform metadata`,producerOptions,t=>{
    const {build,metadata}=makeSut(t)
    const result=build(platform,version)
    assert.equal(result.status,0,result.stderr)
    assert(existsSync(result.output))
    const fields=metadata(platform,result.output)
    if(platform==='windows'){
      assert(fields.includes('-DVERSION='+version))
      assert(fields.includes('-DFILEVERSION='+release+'.'+windowsBuild))
    }else assert.deepEqual(fields,[release,macBuild])
    const original=readFileSync(result.output)
    assert.notEqual(build(platform,version).status,0)
    assert.deepEqual(readFileSync(result.output),original)
  })

  test(`${platform} refuses malformed versions before creating an artifact`,producerOptions,t=>{
    const {build}=makeSut(t)
    const invalid=['0.2','v0.2.0','00.2.0','0.02.0','0.2.00','0.2.0-alpha.05','0.2.0-alpha.',
      '0.2.0-beta.1','0.2.0~alpha.5','0.2.0+build','0.2.0\n','0.2.x','０.2.0',null,2]
    invalid.push(...(platform==='windows'?['65536.2.0','0.65536.0','0.2.65536','0.2.0-alpha.65535']:
      ['0.2.0-alpha.0','0.2.0-alpha.9999','0.2.0-alpha.10000']))
    for(const version of invalid){
      const result=build(platform,version)
      assert.notEqual(result.status,0,JSON.stringify(version))
      assert.match(result.stderr,/stable or alpha version|version range/)
      assert(!existsSync(result.output))
    }
  })

  for(const version of ['0.2.0','0.2.0-alpha.5'])test(`${platform} refuses a mismatched Debian for ${version}`,producerOptions,t=>{
    const {build}=makeSut(t)
    const result=build(platform,version,{DEB_VERSION:'0.1.4'})
    assert.notEqual(result.status,0)
    assert.match(result.stderr,/guest version|Guest version/)
    assert(!existsSync(result.output))
  })
}
