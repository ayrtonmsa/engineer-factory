import test from 'node:test'
import assert from 'node:assert/strict'
import {checkInstalled} from '../packaging/ubuntu/check-installed.mjs'

function makeSut(){
  const name='engineer-factory-'+'a'.repeat(16)
  const fixture={version:'1.2.3',self:{registered:true,ready:true,missing:[],projectId:'fixture',
    skills:['a','b','c','d','e','f'],revision:'b'.repeat(64)},selection:{defaultProvider:'gemini',routed:false},
    launcher:{name,hash:'c'.repeat(64),inode:'1',device:'2',created:'3'},scope:['fixture'],
    grant:{name,kind:'manual',active:true},projects:[{id:'fixture'}],calls:[]}
  const io={
    command(command){
      fixture.calls.push(command)
      if(command==='factory.self-status')return fixture.self
      if(command==='factory.selection')return fixture.selection
      if(command==='project.example-preview')return {digest:'d'.repeat(64)}
      throw Error('Unexpected command')
    },
    version:()=>fixture.version,sessionVersion:()=>fixture.sessionVersion??fixture.version,
    marker:()=>fixture.marker,save:state=>{fixture.marker=structuredClone(state)},
    select(){fixture.calls.push('select')},
    create(projectId){assert.equal(projectId,'fixture');fixture.calls.push('create');return name},
    connection(key){assert.equal(key,name);return {launcher:fixture.launcher,scope:fixture.scope,grant:fixture.grant}},
    probe(key){assert.equal(key,name);fixture.calls.push('probe');return {serverVersion:fixture.serverVersion??fixture.version,
      onboard:{isError:fixture.refused,content:[{text:JSON.stringify({projects:fixture.projects})}]}}}
  }
  return {fixture,io,check:(phase,expected='1.2.3')=>checkInstalled(phase,io,expected)}
}

test('cold installation checks the service and mandatory launcher without a provider call',async()=>{
  const {fixture,check}=makeSut()
  await check('cold')
  assert.deepEqual(fixture.calls,['factory.self-status','project.example-preview','select','factory.selection','create','probe'])
  assert.equal(fixture.marker,undefined)
})

test('upgrade uses the original launcher and compares structured state across versions',async()=>{
  const {fixture,check}=makeSut()
  await check('before','1.2.3');fixture.version='1.2.4';fixture.calls=[]
  await check('after','1.2.4')
  assert.deepEqual(fixture.calls,['factory.self-status','factory.selection','probe'])
})

test('synthetic upgrade keeps the original payload version on both sides',async()=>{
  const {check,fixture}=makeSut()
  await check('before','1.2.3')
  const original=structuredClone(fixture.marker)
  await check('after','1.2.3')
  assert.deepEqual(fixture.marker,original)
})

test('installed checks normalize the Debian alpha version without accepting a synthetic control suffix',async()=>{
  const {check,fixture}=makeSut()
  fixture.version='1.2.3-alpha.4'
  await check('cold','1.2.3~alpha.4')
  await assert.rejects(check('cold','1.2.3~alpha.4~pilot'))
  await assert.rejects(check('cold',''))
})

for(const phase of ['cold','before','after'])test(phase+' rejects a consistently outdated application, session and MCP',async()=>{
  const {check,fixture}=makeSut()
  if(phase==='after')await check('before','1.2.3')
  fixture.version=fixture.sessionVersion=fixture.serverVersion='1.2.3'
  fixture.calls=[]
  await assert.rejects(check(phase,'1.2.4'),/Installed application version mismatch/)
  assert.deepEqual(fixture.calls,[])
})

for(const [name,change] of [
  ['missing marker',s=>delete s.fixture.marker],['unavailable service',s=>{s.io.command=()=>{throw Error('offline')}}],
  ['wrong service version',s=>s.fixture.sessionVersion='0.0.1'],['wrong MCP version',s=>s.fixture.serverVersion='0.0.1'],
  ['unready skills',s=>s.fixture.self.ready=false],['changed revision',s=>s.fixture.self.revision='d'.repeat(64)],
  ['missing skill',s=>s.fixture.self.skills.pop()],['different project',s=>s.fixture.self.projectId='other'],
  ['changed provider',s=>s.fixture.selection.defaultProvider='codex'],['launcher recreated',s=>s.fixture.launcher.inode='9'],
  ['launcher modified',s=>s.fixture.launcher.hash='e'.repeat(64)],['revoked grant',s=>s.fixture.grant.active=false],
  ['expanded scope',s=>s.fixture.scope.push('other')],['unexpected MCP project',s=>s.fixture.projects.push({id:'other'})],
  ['refused MCP',s=>s.fixture.refused=true],['missing handshake',s=>{s.io.probe=()=>{throw Error('unavailable')}}]
])test('upgrade refuses '+name,async()=>{
  const sut=makeSut();await sut.check('before');change(sut)
  await assert.rejects(sut.check('after'))
})
