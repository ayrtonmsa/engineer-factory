import {createHash} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {makeSut} from './parity-fixture.mjs'
import {existsSync,writeFileSync,readFileSync,mkdirSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {hostConnection,hostTarget} from '../factory/host-bridge.mjs'
import {clientMenu} from '../factory/client-setup.mjs'
import {installWsl} from '../scripts/install-wsl.mjs'

const name='engineer-factory-0123456789abcdef'
const launcher='/home/operator/data/clients/'+name+'/mcp'
test('host configurations use a dedicated launcher and a fixed local destination',()=>{
  const config=(kind,value)=>hostConnection(kind,hostTarget(kind,value,'operator'),name,launcher).mcpServers[name]
  assert.deepEqual(config('wsl','Ubuntu-24.04'),{command:'wsl.exe',args:[
    '--distribution','Ubuntu-24.04','--user','operator','--cd','~','--exec',launcher]})
  assert.deepEqual(config('mac','2222'),{command:'/usr/bin/ssh',args:[
    '-F','/dev/null','-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes','-o','ForwardAgent=no',
    '-o','ClearAllForwardings=yes','-o','ConnectTimeout=8','-p','2222','operator@127.0.0.1',launcher]})
})

test('invalid guest targets and ambiguous launcher paths fail closed',()=>{
  for(const port of ['22','65536','other:2222','2222\n',2222])assert.throws(()=>hostTarget('mac',port,'operator'))
  for(const distro of ['-d','a b','a/b',''])assert.throws(()=>hostTarget('wsl',distro,'operator'))
  for(const user of ['root','other@host','-u',''])assert.throws(()=>hostTarget('mac','2222',user))
  for(const path of ['..'+launcher,'/tmp/..'+launcher,'/a b'+launcher,launcher+'2',launcher.replace(name,name+'0')])
    assert.throws(()=>hostConnection('mac',{user:'operator',port:'2222'},name,path))
})

test('declining the displayed guest destination creates no grant',{skip:process.getuid()===0},async t=>{
  const {root}=makeSut(t,[],async()=>({status:'ready'}))
  let target
  await clientMenu(root,{tr:(_,en)=>en,choose:()=> 'mac',entry:()=> '2233',
    confirm:(_,data)=>{target=data.host;return false}})
  assert.equal(target.port,'2233')
  assert(!existsSync(join(root,'clients')))
})

test('Windows installer previews by default and keeps user paths in individual argv entries',()=>{
  const args=['Ubuntu-24.04','C:\\Local Data\\Factory & Test.deb','a'.repeat(64)]
  const calls=[]
  const fake={platform:'win32',systemRoot:'C:\\Windows',run:(exe,argv,options)=>{
    assert.equal(exe,'C:\\Windows\\System32\\wsl.exe')
    assert.equal(options.shell,false)
    assert.deepEqual(argv.slice(0,5),['--distribution',args[0],'--cd','~','--exec'])
    calls.push(argv.slice(5))
    if(argv[5]==='/usr/bin/uname')return 'microsoft-standard-WSL2'
    return argv.at(-1)===args[1]?'/mnt/c/Local Data/Factory & Test.deb':'/mnt/c/install-guest.sh'
  }}
  for(const invalid of [[...args,'--force'],['--help',...args.slice(1)],[...args.slice(0,2),'bad']])
    assert.throws(()=>installWsl(invalid,fake))
  assert.equal(calls.length,0)
  assert.throws(()=>installWsl(args,{...fake,run:()=> 'Microsoft'}),/WSL 2/)
  installWsl(args,fake)
  assert.deepEqual(calls[2],['/usr/bin/wslpath','-a','-u',args[1]])
  assert.deepEqual(calls.at(-1),['/bin/bash','/mnt/c/install-guest.sh','/mnt/c/Local Data/Factory & Test.deb',args[2],'--preview','wsl'])
  installWsl([...args,'--install'],fake)
  assert.equal(calls.at(-1).at(-2),'--install')
})

test('installer rejects a changed copy before package inspection',t=>{
  const {root}=makeSut(t,[],async()=>({status:'ready'}))
  const file=join(root,'invalid package.deb')
  writeFileSync(file,'fixture')
  const result=spawnSync('bash',['scripts/install-guest.sh',file,'0'.repeat(64)],{encoding:'utf8'})
  assert.equal(result.status,1)
  assert.match(result.stderr,/Checksum mismatch/)
})

test('guest installer checks Ubuntu releases and prerequisites before simulated APT and explicit installation',t=>{
  const {root}=makeSut(t,[],async()=>({status:'ready'}))
  // Replace OS facts in a disposable copy. Only these utilities are reachable.
  const bin=join(root,'tools')
  mkdirSync(bin)
  for(const name of ['mktemp','cp','sha256sum','rm'])symlinkSync('/usr/bin/'+name,join(bin,name))
  const fake=(name,script)=>writeFileSync(join(bin,name),'#!/bin/bash\n'+script+'\n',{mode:0o700})
  fake('dpkg','case "$1" in --print-architecture) echo "$CPU";; --validate-version|--compare-versions) exec /usr/bin/dpkg "$@";; *) exit 1;; esac')
  fake('dpkg-deb','case "$3" in Package) echo "${PRODUCT:-engineer-factory}";; Architecture) echo "${PACKAGE_CPU:-$CPU}";; Version) echo 0.2.0;; esac')
  fake('systemctl','[[ $1 == --user && $2 == list-units && -z $NO_SYSTEMD ]] || exit 1; echo "$RUNNING"')
  fake('dpkg-query','if [[ -n $CURRENT ]]; then echo "installed $CURRENT"; else exit 1; fi')
  fake('apt-get','echo apt-called; [[ $# == 4 && $1 == --simulate && $2 == --no-remove && $3 == install && -f $4 && -z $APT_ERROR ]] || exit 1; echo previewed')
  fake('sudo',`echo privileged-call
[[ -n $CALL_LOG ]] || exit 1
echo called >> "$CALL_LOG" || exit 1
[[ $# == 4 && $1 == apt-get && $2 == --no-remove && $3 == install ]] || exit 1
[[ $4 == /tmp/engineer-factory.????????/engineer-factory.deb && -f $4 && ! -L $4 && ! $4 -ef $ORIGINAL ]] || exit 1
printf '%s  %s\\n' "$EXPECTED_SHA" "$4" | sha256sum --check --status || exit 1
# Stop before the installer checks the host package and launcher.
exit 73`)
  const script=readFileSync('scripts/install-guest.sh','utf8')
    .replace('source /etc/os-release','ID=${OS_ID-}; VERSION_ID=${RELEASE-}')
    .replace('$EUID != 0','$USER_ID != 0')
    .replace('-d /mnt/wslg','$WSLG == yes')
  const file=join(root,'test.deb')
  writeFileSync(file,'synthetic')
  const sha=createHash('sha256').update('synthetic').digest('hex')
  const runInstaller=(env={},args=[])=>spawnSync('/bin/bash',['-c',script,'fixture',file,sha,...args],
    {env:{PATH:bin,DISPLAY:':fixture',OS_ID:'ubuntu',RELEASE:'24.04',CPU:'amd64',USER_ID:'1000',WSLG:'yes',...env},encoding:'utf8'})
  function refused(env,message,args=[]){
    const result=runInstaller(env,args)
    assert.equal(result.status,1,result.stderr)
    assert.match(result.stderr,message)
    assert.doesNotMatch(result.stdout,/apt-called|privileged-call/)
  }
  for(const RELEASE of ['24.04','24.10','25.04','26.04','26.10']){
    for(const CPU of ['amd64','arm64']){
      const result=runInstaller({RELEASE,CPU,CURRENT:'0.2.0~alpha.5'})
      assert.equal(result.status,0,result.stderr)
      assert.ok(result.stdout.includes(`Verified Engineer Factory 0.2.0 (${CPU})`))
      assert.match(result.stdout,/Back up your private state/)
      assert.match(result.stdout,/previewed/)
      assert.doesNotMatch(result.stdout,/privileged-call/)
      if(RELEASE==='26.04'){
        const CALL_LOG=join(root,`sudo-${CPU}.log`)
        const install=runInstaller({RELEASE,CPU,CURRENT:'0.1.4',RUNNING:'',CALL_LOG,ORIGINAL:file,EXPECTED_SHA:sha},['--install'])
        assert.equal(install.status,73,install.stderr)
        assert.ok(install.stdout.includes(`Verified Engineer Factory 0.2.0 (${CPU})`))
        assert.match(install.stdout,/Back up your private state/)
        assert.match(install.stdout,/apt-called\npreviewed\nprivileged-call/)
        const blocked=runInstaller({APT_ERROR:"yes"},["--install"])
        assert.equal(blocked.status,1)
        assert.doesNotMatch(blocked.stdout,/privileged-call/)
        assert.equal(readFileSync(CALL_LOG,'utf8'),'called\n')
      }
    }
  }
  for(const RELEASE of [undefined,'','22.04','23.10','24','24.4','024.04','24.00','24.03','24.05','24.12','24.13',
    '24.04.1','26.04 LTS','26.04\n','26x04','26.04-alpha','2+24.04','xx.04']){
    refused({RELEASE},/Ubuntu Desktop/)
  }
  for(const OS_ID of [undefined,'','debian','Ubuntu','ubuntu-server','ubuntu\n'])refused({OS_ID},/Select Ubuntu/)
  refused({USER_ID:'0'},/regular user/)
  refused({CPU:'i386'},/Unsupported guest architecture/)
  refused({PACKAGE_CPU:'arm64'},/Expected Engineer Factory/)
  refused({PRODUCT:'other'},/Expected Engineer Factory/)
  refused({DISPLAY:''},/desktop session/)
  refused({NO_SYSTEMD:'yes'},/user systemd/)
  refused({RUNNING:'active'},/stop the Factory/)
  for(const CURRENT of ['0.2.0','0.2.1','0.10.0'])refused({CURRENT},/newer package/)
  const wsl=['--preview','wsl']
  refused({RELEASE:'26.04'},/requires Ubuntu 24.04/,wsl)
  refused({CPU:'arm64'},/amd64 guest/,wsl)
  refused({WSLG:'no'},/WSLg/,wsl)
  refused({RELEASE:'26.04'},/requires Ubuntu 24.04/,['--install','wsl'])
  refused({RELEASE:'23.10'},/Ubuntu Desktop/,['--install'])
  for(const result of [runInstaller(),runInstaller({CURRENT:'0.1.4'}),runInstaller({DISPLAY:'',WAYLAND_DISPLAY:'fixture'}),runInstaller({},wsl)]){
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/previewed/)
    assert.doesNotMatch(result.stdout,/privileged-call/)
  }
  const failed=runInstaller({APT_ERROR:'yes'})
  assert.equal(failed.status,1)
  assert.match(failed.stdout,/apt-called/)
  assert.doesNotMatch(failed.stdout,/previewed|privileged-call/)
  const verified=runInstaller({OS_ID:'other',DISPLAY:'',USER_ID:'0'},['--verify'])
  assert.equal(verified.status,0,verified.stderr)
  assert.doesNotMatch(verified.stdout,/apt-called|privileged-call/)
})
