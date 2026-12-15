import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {mkdtempSync,rmSync,mkdirSync,readdirSync,writeFileSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {hostConnection} from '../factory/host-bridge.mjs'
import {findClient,manualFields,parseConnection,registerClaude,registerCodex} from '../scripts/connect-host.mjs'

const name='engineer-factory-0123456789abcdef'
const path='/home/operator/.local/share/engineer-factory/desktop/clients/'+name+'/mcp'
function makeSut(t){
  const root=mkdtempSync(join(tmpdir(),'factory-host-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const mac=hostConnection('mac',{user:'operator',port:'2222'},name,path)
  const wsl=hostConnection('wsl',{user:'operator',distribution:'Ubuntu-24.04'},name,path)
  const rows=[{name:'other'}],calls=[]
  const run=(bin,args)=>{
    calls.push(args)
    if(args[0]==='list')return JSON.stringify(rows)
    assert.deepEqual(args.slice(0,3),['add',name,'--'])
    rows.push({name,enabled:true,transport:{type:'stdio',command:args[3],args:args.slice(4)}})
  }
  return {root,mac,wsl,rows,calls,run}
}

test('only a canonical packaged guest entry on the matching host is accepted',t=>{
  const {mac,wsl,root}=makeSut(t)
  assert.equal(parseConnection(mac,'darwin').command,'/usr/bin/ssh')
  assert.equal(parseConnection(wsl,'win32','C:\\Windows').command,'C:\\Windows\\System32\\wsl.exe')
  assert.throws(()=>parseConnection(mac,'win32','C:\\Windows'))
  assert.throws(()=>parseConnection(wsl,'darwin'))
  assert.throws(()=>parseConnection(wsl,'win32','relative'))
  for(const change of [{args:[path]},{command:'other'},{env:{extra:'test'}}]){
    const entry=structuredClone(mac)
    Object.assign(entry.mcpServers[name],change)
    assert.throws(()=>parseConnection(entry,'darwin'))
  }
  mac.mcpServers[name].args.pop()
  mac.mcpServers[name].args.push(path.replace('/home/operator','/tmp'))
  assert.throws(()=>parseConnection(mac,'darwin'))
  assert.throws(()=>findClient('codex',root,'win32'))
  writeFileSync(join(root,'codex.exe'),'stub',{mode:0o700})
  assert.equal(findClient('codex',root,'win32'),join(root,'codex.exe'))
})

test('registration requires affirmative confirmation, verifies readback and refuses conflicts',t=>{
  const {mac,rows,calls,run}=makeSut(t)
  const entry=parseConnection(mac,'darwin')
  const register=confirm=>registerCodex('/fixture/codex',entry,confirm,run)
  for(const value of [false,undefined,'yes'])assert.equal(register(()=>value),'cancelled')
  assert.equal(calls.length,0)
  assert.equal(register(shown=>{assert.deepEqual(shown,{bin:'/fixture/codex',...entry});return true}),'added')
  assert.equal(register(()=>true),'present')
  assert.deepEqual(rows[0],{name:'other'})
  rows[1].enabled=false
  assert.throws(()=>register(()=>true),/Conflicting/)
  rows[1].enabled=true
  rows[1].transport.args=['changed']
  assert.throws(()=>register(()=>true),/Conflicting/)
  assert.equal(calls.filter(c=>c[0]==='add').length,1)
  assert.throws(()=>registerCodex('fixture',entry,()=>true,()=> '[]'),/not confirmed/)
})

test('Mac handoff verifies both files, preserves previous transfers and never starts a guest',t=>{
  const {root}=makeSut(t)
  const shared=join(root,'shared folder')
  mkdirSync(shared)
  const hash=text=>createHash('sha256').update(text).digest('hex')
  writeFileSync(join(root,'factory.deb'),'fixture')
  writeFileSync(join(root,'install-guest.sh'),'exit 19')
  const transfer=(sha=hash('fixture'))=>spawnSync('bash',[resolve('packaging/macos/transfer.sh'),
    shared,sha,hash('exit 19')],{cwd:root,encoding:'utf8'})
  assert.notEqual(transfer(hash('other')).status,0)
  assert.deepEqual(readdirSync(shared),[])
  for(let i=1;i<=2;i++){
    const result=transfer()
    assert.equal(result.status,0,result.stderr)
    assert.equal(readdirSync(shared).length,i)
  }
  for(const dir of readdirSync(shared)){
    assert.deepEqual(readdirSync(join(shared,dir)).sort(),['INSTALL.txt','factory.deb','install-guest.sh'])
    assert(readFileSync(join(shared,dir,'INSTALL.txt'),'utf8').includes(hash('fixture')))
  }
})

test('Claude uses only scoped add-json and OpenBot needs no CLI process',t=>{
  const {mac,root}=makeSut(t)
  const entry=parseConnection(mac,'darwin')
  const calls=[]
  const run=(bin,args)=>calls.push(args)
  assert.equal(registerClaude('fixture',entry,()=>false,run),'cancelled')
  assert.equal(calls.length,0)
  assert.equal(registerClaude('fixture',entry,()=>true,run),'added')
  assert.deepEqual(calls,[['add-json','--scope','user',entry.name,JSON.stringify({
    type:'stdio',command:entry.command,args:entry.args})]])
  assert.throws(()=>registerClaude('fixture',entry,()=>true,()=>{throw Error('duplicate')}),/duplicate/)
  assert.deepEqual(manualFields(entry).split('\n'),[entry.name,entry.command,...entry.args])
  assert.throws(()=>findClient('openbot',root))
  writeFileSync(join(root,'claude'),'stub',{mode:0o700})
  assert.equal(findClient('claude',root,'darwin'),join(root,'claude'))
})
