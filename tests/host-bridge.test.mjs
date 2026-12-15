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

test('guest preview refuses active services and downgrades before simulated APT',t=>{
  const {root}=makeSut(t,[],async()=>({status:'ready'}))
  // Replace OS facts in a disposable copy. Only these utilities are reachable.
  const bin=join(root,'tools')
  mkdirSync(bin)
  for(const name of ['mktemp','cp','sha256sum','rm','dpkg'])symlinkSync('/usr/bin/'+name,join(bin,name))
  const fake=(name,script)=>writeFileSync(join(bin,name),'#!/bin/bash\n'+script+'\n',{mode:0o700})
  fake('dpkg-deb','case "$3" in Package) echo engineer-factory;; Architecture) dpkg --print-architecture;; Version) echo 0.2.0~alpha.1;; esac')
  fake('systemctl','echo "$RUNNING"')
  fake('dpkg-query','if [[ -n $CURRENT ]]; then echo "installed $CURRENT"; else exit 1; fi')
  fake('apt-get','[[ $1 == --simulate && $2 == --no-remove && $3 == install && -f $4 ]] && echo previewed')
  const script=readFileSync('scripts/install-guest.sh','utf8')
    .replace('source /etc/os-release','ID=ubuntu; VERSION_ID=24.04')
    .replace('$EUID != 0','1 != 0')
  const file=join(root,'test.deb')
  writeFileSync(file,'synthetic')
  const sha=createHash('sha256').update('synthetic').digest('hex')
  const preview=(env={})=>spawnSync('/bin/bash',['-c',script,'fixture',file,sha],
    {env:{PATH:bin,DISPLAY:':fixture',...env},encoding:'utf8'})
  assert.match(preview({RUNNING:'active'}).stderr,/stop the Factory/)
  assert.match(preview({CURRENT:'0.2.0'}).stderr,/newer package/)
  for(const env of [{},{CURRENT:'0.1.4'}]){
    const result=preview(env)
    assert.equal(result.status,0,result.stderr)
    assert.match(result.stdout,/previewed/)
  }
})
