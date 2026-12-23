import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join} from 'node:path'
import {statSync,readFileSync,readdirSync,mkdirSync,symlinkSync,writeFileSync} from 'node:fs'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {makeSut,makeFactorySut} from './parity-fixture.mjs'
import {writeJson} from '../src/files.mjs'
import {dispatch,tools} from '../factory/assistant-actions.mjs'
import manifest from '../package.json' with {type:'json'}
import {Closed} from '../factory/local-dialog.mjs'
import {createClient,connectClient,revokeClient,clientMenu} from '../factory/client-setup.mjs'
import {fixture,recovery,operations} from './assistant-fixture.mjs'

test('client inventory lists only active identities without changing access or mobile trust',async t=>{
  const {app,project,calls}=fixture(t)
  const inventory=()=>app.command('factory.clients',{})
  assert.deepEqual(await inventory(),{clients:[],incomplete:false})
  for(const input of [null,[],false,'client',{client:'other'},{mobileDecision:{}}])
    await assert.rejects(app.command('factory.clients',input),/empty input/)
  const first=createClient(app.store.root,'manual'),second=createClient(app.store.root,'manual')
  const file=name=>join(app.store.root,'clients',first,name)
  writeJson(file('projects.json'),[project.id])
  const preview=await app.command('factory.mobile-preview',{client:first,selected:[project.id]})
  await app.command('factory.mobile-apply',{client:first,selected:preview.selected,digest:preview.digest,confirm:true})
  const records=()=>['grant.json','projects.json','mobile.json'].map(name=>readFileSync(file(name),'utf8'))
  const before=records()
  assert.deepEqual(await inventory(),{clients:[first,second].sort(),incomplete:false})
  assert.deepEqual((await app.command('factory.mobile-preview',{client:first})).trusted,[project.id])
  assert.deepEqual((await app.command('factory.mobile-preview',{client:second})).trusted,[])
  revokeClient(app.store.root,second,{})
  assert.deepEqual(await inventory(),{clients:[first],incomplete:false})
  assert.deepEqual(records(),before)
  assert.deepEqual(calls,[])
})

test('client inventory isolates invalid records and symbolic links without returning private details',async t=>{
  const {app}=fixture(t)
  const root=join(app.store.root,'clients')
  const good=createClient(app.store.root,'manual')
  const mismatch=createClient(app.store.root,'manual')
  const broken=createClient(app.store.root,'manual')
  writeJson(join(root,mismatch,'grant.json'),{name:good,active:true,host:'private-host'})
  writeFileSync(join(root,broken,'grant.json'),'private-invalid-json')
  mkdirSync(join(root,'invalid-name'))
  writeJson(join(root,'invalid-name','grant.json'),{active:true,name:'invalid-name'})
  const linked='engineer-factory-1111111111111111',record='engineer-factory-2222222222222222'
  const target=join(app.store.root,'private-target')
  mkdirSync(target)
  writeJson(join(target,'grant.json'),{name:linked,active:true})
  symlinkSync(target,join(root,linked))
  mkdirSync(join(root,record))
  writeJson(join(target,'other.json'),{name:record,active:true})
  symlinkSync(join(target,'other.json'),join(root,record,'grant.json'))
  assert.deepEqual(await app.command('factory.clients',{}),{clients:[good],incomplete:true})
})

test('client inventory refuses a linked inventory root',async t=>{
  const {app,root}=fixture(t)
  const client=createClient(root,'manual')
  symlinkSync(join(root,'clients'),join(app.store.root,'clients'))
  const result=await app.command('factory.clients',{})
  assert.deepEqual(result,{clients:[],incomplete:true})
  assert.ok(!JSON.stringify(result).includes(client))
})

test('persistent mobile trust is explicit, revocable and scoped to a single existing connection',async t=>{
  const {app,project}=fixture(t)
  const client=createClient(app.store.root,'manual')
  const peer=createClient(app.store.root,'manual')
  const file=name=>join(app.store.root,'clients',name,'projects.json')
  const preview=(name=client,selected)=>app.command('factory.mobile-preview',{client:name,...(selected && {selected})})
  const apply=packet=>app.command('factory.mobile-apply',{client:packet.client,selected:packet.selected,digest:packet.digest,confirm:true})
  assert.deepEqual((await preview()).trusted,[])
  await assert.rejects(preview(client,[project.id]))
  for(const name of [client,peer])writeJson(file(name),[project.id])
  const before=readFileSync(file(client),'utf8')
  const packet=await preview(client,[project.id])
  await assert.rejects(app.command('factory.mobile-apply',{client,selected:[],digest:packet.digest,confirm:true}))
  await assert.rejects(app.command('factory.mobile-apply',{client,selected:packet.selected,digest:packet.digest,confirm:false}))
  const enabled=await apply(packet)
  assert.deepEqual(enabled.trusted,[project.id])
  assert.deepEqual((await preview(peer)).trusted,[])
  assert.equal(readFileSync(file(client),'utf8'),before)
  await assert.rejects(apply(packet))
  const guard={client,projectId:project.id,revision:enabled.revision}
  app.verifyMobile('task.create',{projectId:project.id},guard)
  const revoked=await apply(await preview(client,[]))
  assert.deepEqual(revoked.trusted,[])
  await apply(await preview(client,[project.id]))
  assert.throws(()=>app.verifyMobile('task.create',{projectId:project.id},guard))
  writeJson(file(client),[])
  assert.deepEqual((await preview()).trusted,[])
  await assert.rejects(preview(client,[project.id]))
  writeJson(join(app.store.root,'clients',client,'mobile.json'),{version:2,client,projects:[project.id]})
  await assert.rejects(preview())
  revokeClient(app.store.root,peer,{})
  await assert.rejects(preview(peer))
})

test('mobile preferences survive a fresh service while old session revisions expire',async t=>{
  const {application}=await import('../src/application.mjs')
  const {app,project}=fixture(t)
  const root=app.store.root
  const client=createClient(root,'manual')
  writeJson(join(root,'clients',client,'projects.json'),[project.id])
  const selected=[project.id]
  const preview=await app.command('factory.mobile-preview',{client,selected})
  const saved=await app.command('factory.mobile-apply',{client,selected,digest:preview.digest,confirm:true})
  const restarted=application({root,origin:'http://127.0.0.1:4338',model:{run:()=>assert.fail('Unexpected execution')}})
  t.after(()=>restarted.close())
  const current=await restarted.command('factory.mobile-preview',{client})
  assert.deepEqual(current.trusted,selected)
  assert.notEqual(current.revision,saved.revision)
  assert.throws(()=>restarted.verifyMobile('task.create',{projectId:project.id},{client,projectId:project.id,revision:saved.revision}))
  restarted.verifyMobile('task.create',{projectId:project.id},{client,projectId:project.id,revision:current.revision})
})

for(const english of [false,true])test('local mobile picker selects an exact connection and respects cancellation '+english,async t=>{
  const {app,project}=fixture(t)
  const client=createClient(app.store.root,'manual')
  const peer=createClient(app.store.root,'manual')
  for(const name of [client,peer])writeJson(join(app.store.root,'clients',name,'projects.json'),[project.id])
  const command=(name,input)=>app.command(name,input)
  let approve=false
  const ui={tr:(pt,en)=>english?en:pt,info:()=>{},multi:(_,rows)=>{assert.equal(rows[0][0],project.id);return [project.id]},
    choose:(_,rows)=>rows.some(([id])=>id===client)?client:rows.some(([id])=>id==='mobile')?'mobile':'select',
    confirm:(label,packet)=>{assert.equal(packet.client,client);assert.match(label,english?/Trust this client/:/Confiar neste cliente/);return approve}}
  await clientMenu(app.store.root,ui,false,command)
  assert.deepEqual((await command('factory.mobile-preview',{client})).trusted,[])
  approve=true
  await clientMenu(app.store.root,ui,false,command)
  assert.deepEqual((await command('factory.mobile-preview',{client})).trusted,[project.id])
  assert.deepEqual((await command('factory.mobile-preview',{client:peer})).trusted,[])
})

test('onboarding grants only approved repositories and rejects injected controls',async t=>{
  const {call,repository,project,ui,projects}=fixture(t)
  assert.deepEqual((await call('onboard')).projects,[])
  await assert.rejects(call('catalog',{projectId:project.id}),/Unauthorized/)
  await assert.rejects(call('register',{repository,confirm:true}),/Invalid/)
  await assert.rejects(call('register',{repository,token:'ghp_'+'x'.repeat(30)}))
  ui.confirm=()=>false
  await assert.rejects(call('register',{repository}),Closed)
  assert.equal(projects.length,0)
  ui.confirm=()=>true
  const {projectId}=await call('register',{repository})
  assert.equal(projectId,project.id)
  assert.equal((await call('onboard')).projects[0].id,projectId)
  await assert.rejects(call('decision',{projectId,id:'foreign'}),/Unauthorized/)
  await assert.rejects(call('create',{kind:'pr',projectId,goal:'Check',url:'https://github.com/example/test/pull/2',autoConduct:true}))
  await assert.rejects(call('create',{kind:'issue',projectId,goal:'Check'}))
  await assert.rejects(call('publish',{projectId}))
  assert.equal((await call('activities',{projectId})).activities.length,1)
})

test('a draft needs separate local start consent and a revoked approval cannot create it',async t=>{
  const {call,project,ui,projects,calls}=fixture(t)
  const projectId=project.id
  projects.push(projectId)
  const input={projectId,goal:'Review local changes',kind:'code-review',provider:'codex',draftOnly:true}
  ui.confirm=()=>{projects.pop();return true}
  await assert.rejects(call('create',input),/Unauthorized/)
  projects.push(projectId)
  ui.confirm=()=>true
  const {id,started}=await call('create',input)
  assert.equal(started,false)
  assert.equal((await call('progress',{projectId,id})).status,'draft')
  assert.equal(calls.length,0)
})

test('creation validates limit overrides before confirmation and freezes the displayed budget',async t=>{
  const {call,project,projects,ui,app,calls}=fixture(t)
  projects.push(project.id)
  const input={projectId:project.id,kind:'code-review',provider:'codex',goal:'Synthetic budget',draftOnly:true}
  let decisions=0
  ui.confirm=()=>{decisions++;return true}
  for(const invalid of [{tokens:null},{tokens:'Unlimited'},{maxAttempts:'unlimited'},{tokens:999},{tokens:10000001},{tokens:'5000'},{maxAttempts:1.5},{maxAttempts:51},
    {maxCallsPerProvider:0},{maxRemediationRounds:1},{defaults:{tokens:5000}}])await assert.rejects(call('create',{...input,...invalid}))
  assert.equal(decisions,0)
  const unlimited=await call('create',{...input,tokens:'unlimited'})
  assert.equal(app.store.get('tasks',unlimited.id).limits.tokens,'unlimited')
  const defaults={projectId:project.id,limits:{tokens:'unlimited'}}
  const preview=await app.command('settings.activity-preview',defaults)
  await app.command('settings.activity-apply',{...defaults,digest:preview.digest,confirm:true})
  const inherited=await call('create',input)
  assert.equal(app.store.get('tasks',inherited.id).limits.tokens,'unlimited')
  const {id}=await call('create',{...input,tokens:5000000,maxAttempts:30,maxCallsPerProvider:30})
  const {limits}=app.store.get('tasks',id)
  assert.equal(limits.tokens,5000000)
  assert.equal(limits.maxAttempts,30)
  assert.equal(limits.maxCallsPerProvider,30)
  assert.equal(limits.maxRemediationRounds,0)
  assert.equal(limits.tokenBasis,'uncached_output')
  assert.equal(calls.length,0)
})

test('capability discovery is scoped to the running processes and works without a grant',async t=>{
  const {call,ctx,app,root}=fixture(t)
  const report=await call('capabilities')
  assert.equal(report.compatible,true)
  assert.equal(report.administrativeRevision,1)
  assert.deepEqual(report.recovery,recovery.map(name=>'factory_'+name))
  assert.equal(new Set(report.tools).size,report.tools.length)
  assert(!JSON.stringify(report).includes(root))
  await assert.rejects(call('capabilities',{id:'foreign'}),/Invalid/)
  await assert.rejects(app.command('factory.capabilities',{projectId:'foreign'}))
  ctx.sessionVersion='0.0.1'
  assert.equal((await call('capabilities')).status,'version_mismatch')
  delete ctx.sessionVersion
  ctx.command=async()=>({version:manifest.version,administrativeRevision:0})
  assert.equal((await call('capabilities')).status,'unsupported_revision')
  ctx.command=async()=>{throw Error('private fixture /secret/path')}
  const legacy=await call('capabilities')
  assert.equal(legacy.compatible,false)
  assert.equal(legacy.status,'service_support_unavailable')
  assert(!JSON.stringify(legacy).includes('secret/path'))
})

test('creation rejects incompatible fields and malformed branches before any local interaction',async t=>{
  const {call,ui,project,projects,ctx}=fixture(t)
  projects.push(project.id)
  const input={kind:'feature',projectId:project.id,goal:'Fixture',revision:'develop'}
  let interactions=0
  ui.confirm=()=>{interactions++;return false}
  ctx.command=async()=>{interactions++;throw Error('Unexpected service call')}
  for(const workspaceBranch of ['feature/demo-1','fix/DEMO-1','feature/DEMO-1-','feature/DEMO-1/other','feature/DEMO-1-'+ 'a'.repeat(150)]){
    await assert.rejects(call('create',{...input,workspaceBranch}),error=>error.code==='invalid_branch')
    await assert.rejects(call('create',{kind:'pr-fix',projectId:project.id,goal:'Fixture',url:'https://github.com/example/demo/pull/1',workspaceBranch}),error=>error.code==='invalid_branch')
  }
  await assert.rejects(call('create',{...input,workspaceBranch:'feature/DEMO-1',url:'https://example.invalid'}))
  await assert.rejects(call('create',{...input,kind:'code-review',workspaceBranch:'feature/DEMO-1'}))
  assert.equal(interactions,0)
  ctx.command=async name=>{assert.equal(name,'project.operator-catalog');return {missing:['fixture']}}
  ui.info=()=>{interactions++}
  for(const workspaceBranch of ['feature/DEMO-1','feature/DEMO-1-short-description']){
    await call('create',{...input,workspaceBranch})
  }
  for(const workspaceBranch of [undefined,'feature/PR-1-change']){
    await call('create',{kind:'pr-fix',projectId:project.id,goal:'Fixture',url:'https://github.com/example/demo/pull/1',...(workspaceBranch && {workspaceBranch})})
  }
  assert.equal(interactions,4)
})

test('templates are saved only with local consent and exact revision',async t=>{
  const {app}=makeFactorySut(t)
  const ctx={scope:()=>[],command:(...args)=>app.command(...args),ui:{tr:(_,en)=>en,confirm:()=>false}}
  const input={name:'Mixed',profile:'code-review',provider:'codex',stageProviders:{review:'claude'}}
  await assert.rejects(dispatch(ctx,'factory_flow',input),Closed)
  ctx.ui.confirm=(_,packet)=>packet.details.value.stageProviders.review==='claude'
  const result=await dispatch(ctx,'factory_flow',input)
  assert.equal((await app.command('factory.templates'))[0].id,result.factoryTemplateId)
})

for(const kind of ['manual','openbot','wsl','mac'])test('real guest stdio handshake, scope and live revocation for '+kind,{
  skip:['wsl','mac'].includes(kind) && process.getuid()===0
},async t=>{
  const {app,project}=fixture(t)
  const root=app.store.root
  const token='private-fixture-token'
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers['x-engineer-token'],token)
    let body=''
    for await(const part of req)body+=part
    const {command,input}=JSON.parse(body)
    res.end(JSON.stringify(await app.command(command,input)))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  writeJson(join(root,'session.json'),{token,version:manifest.version,origin:'http://127.0.0.1:'+server.address().port})
  const name=createClient(root,kind,kind==='wsl'?'Ubuntu-24.04':'2222')
  const {launcher,host}=await connectClient(root,name,{})
  // Simulate host transport only. The guest launcher and protocol run for real.
  const command=host?host.mcpServers[name].args.at(-1):launcher
  if(kind==='manual'||kind==='openbot')for(const en of [false,true]){
    const choices=[name,'repair'];let message
    await clientMenu(root,{tr:(pt,english)=>en?english:pt,choose:()=>choices.shift(),confirm:()=>true,
      text:value=>{message=value},info:()=>assert.fail('Expected a local handshake')})
    assert.match(message,/factory_onboard/);assert.ok(message.includes(name)&&message.includes(launcher))
    assert.match(message,en?/Authentication in OpenBot.*needs testing/:/autenticação no OpenBot.*precisa ser testada/)
    assert.match(message,en?/no arguments/:/sem argumentos/)
    assert.ok(!message.includes(token))
    assert.deepEqual(JSON.parse(readFileSync(join(root,'clients',name,'projects.json'))),[])
  }
  assert.equal(command,launcher)
  if(host){
    assert.deepEqual((await connectClient(root,name,{})).host,host)
    assert(!JSON.stringify(host).includes(token))
    const exported=join(root,name+'.json')
    const exportConnection=async()=>{
      const selections=[name,'repair','export']
      const messages=[]
      await clientMenu(root,{tr:(_,en)=>en,choose:()=>selections.shift(),confirm:()=>true,
        folder:()=>root,info:message=>messages.push(message)})
      return messages.at(-1)
    }
    assert.match(await exportConnection(),/factory_onboard/)
    assert.deepEqual(JSON.parse(readFileSync(exported)),host)
    assert.equal(statSync(exported).mode & 0o777,0o600)
    writeJson(exported,{preserve:true})
    assert.match(await exportConnection(),/existing file/)
    assert.deepEqual(JSON.parse(readFileSync(exported)),{preserve:true})
  }
  assert.equal(statSync(launcher).mode & 0o777,0o700)
  assert(!readFileSync(launcher,'utf8').includes(token))
  const client=new Client({name:'test',version:'1'})
  await client.connect(new StdioClientTransport({command}))
  t.after(()=>client.close())
  const call=(name,args={})=>client.callTool({name:'factory_'+name,arguments:args})
  const catalog=(await client.listTools()).tools
  assert(catalog.every(t=>t.inputSchema.additionalProperties===false))
  assert.deepEqual(catalog.map(tool=>tool.name),tools.map(tool=>tool.name))
  const capabilities=JSON.parse((await call('capabilities')).content[0].text)
  assert.equal(capabilities.compatible,true)
  assert.equal(capabilities.serviceVersion,manifest.version)
  assert.equal(capabilities.mcpVersion,client.getServerVersion().version)
  assert.deepEqual(capabilities.tools,catalog.map(tool=>tool.name))
  assert.deepEqual(capabilities.recovery,recovery.map(name=>'factory_'+name))
  assert(!JSON.stringify(capabilities).includes(token))
  assert((await call('capabilities',{projectId:project.id})).isError)
  assert.deepEqual(JSON.parse((await call('onboard')).content[0].text).projects,[])
  assert((await call('activities',{projectId:project.id})).isError)
  writeJson(join(root,'clients',name,'projects.json'),[project.id])
  if(kind==='openbot'){
    const clients=join(root,'clients'),dir=join(clients,name)
    const identities=()=>readdirSync(clients).filter(entry=>entry.startsWith('engineer-factory-'))
    const grant=readFileSync(join(dir,'grant.json'),'utf8')
    const projects=readFileSync(join(dir,'projects.json'),'utf8')
    const choices=['openbot','repair'],confirmations=[]
    let message
    await clientMenu(root,{tr:(_,en)=>en,choose:()=>choices.shift(),
      confirm:(_,details)=>{confirmations.push(details);return true},
      text:value=>{message=value},info:()=>assert.fail('Expected the existing OpenBot handshake')})
    assert.deepEqual(choices,[])
    assert.deepEqual(confirmations.map(({action,kind,name})=>({action,kind,name})),[{action:'repair',kind,name}])
    assert.match(message,/factory_onboard/)
    assert.ok(message.includes(name)&&message.includes(launcher))
    assert.deepEqual(identities(),[name])
    assert.equal(readFileSync(join(dir,'grant.json'),'utf8'),grant)
    assert.equal(readFileSync(join(dir,'projects.json'),'utf8'),projects)
    assert.deepEqual(JSON.parse(projects),[project.id])
  }
  const rows=JSON.parse((await call('activities',{projectId:project.id})).content[0].text)
  assert.equal(rows.activities.length,1)
  const activity={projectId:project.id,id:rows.activities[0].id}
  const diagnosis=JSON.parse((await call('diagnose',activity)).content[0].text)
  assert.equal(diagnosis.status,'draft')
  assert(diagnosis.eligible.includes('factory_resume'))
  assert(diagnosis.eligible.includes('factory_change_model'))
  const selection=await call('change_model',{...activity,stage:'plan',provider:'gemini',previewOnly:true})
  assert(!selection.isError)
  assert.deepEqual(JSON.parse(selection.content[0].text).changes[0].to,
    {provider:'gemini',model:'gemini-4-neon-high',reasoning:'high'})
  assert(!JSON.stringify(selection).includes(root))
  assert(!JSON.stringify(diagnosis).includes(root))
  assert((await call('decision',{projectId:project.id,id:rows.activities[0].id,approve:true})).isError)
  let verifyPeer
  if(kind==='manual'){
    const {repository}=makeSut(t)
    const other=app.projects.save({name:'Independent fixture',repository,instructionsRoot:repository,instructionPaths:['AGENTS.md']})
    const task=app.workflows.create({projectId:other.id,profile:'code-review',goal:'Private peer objective'})
    const foreign={projectId:other.id,id:task.id}
    const peerName=createClient(root,'manual')
    const peerConnection=await connectClient(root,peerName,{})
    writeJson(join(root,'clients',peerName,'projects.json'),[other.id])
    const peer=new Client({name:'independent-test',version:'1'})
    await peer.connect(new StdioClientTransport({command:peerConnection.launcher}))
    t.after(()=>peer.close())
    const peerCall=(name,args={})=>peer.callTool({name:'factory_'+name,arguments:args})
    verifyPeer=async()=>{
      const onboard=JSON.parse((await peerCall('onboard')).content[0].text)
      assert.deepEqual(onboard.projects.map(item=>item.id),[other.id])
      const result=await peerCall('diagnose',foreign)
      assert(!result.isError)
      assert.equal(JSON.parse(result.content[0].text).id,task.id)
      for(const value of [project.id,activity.id,root,token,task.goal])assert(!result.content[0].text.includes(value))
    }
    await verifyPeer()
    assert.deepEqual(JSON.parse((await call('onboard')).content[0].text).projects.map(item=>item.id),[project.id])
    const before=[activity,foreign].map(({id})=>app.store.get('tasks',id))
    for(const [invoke,own,otherActivity] of [[call,activity,foreign],[peerCall,foreign,activity]]){
      for(const target of [otherActivity,{...own,id:otherActivity.id}]){
        for(const operation of ['diagnose','evidence']){
          const result=await invoke(operation,{...target,...(operation==='evidence'?operations.evidence.fields:{})})
          assert.equal(result.isError,true)
          assert.match(result.content[0].text,/scope_required/)
          for(const value of [otherActivity.id,otherActivity.projectId,root,token,task.goal])assert(!result.content[0].text.includes(value))
        }
      }
    }
    assert.deepEqual([activity,foreign].map(({id})=>app.store.get('tasks',id)),before)
    await verifyPeer()
  }
  revokeClient(root,name)
  assert((await call('onboard')).isError)
  await assert.rejects(connectClient(root,name),/Revoked/)
  if(verifyPeer)await verifyPeer()
})

test('OpenBot handshake failure offers repair without exposing the underlying error',async t=>{
  const {root}=fixture(t),name=createClient(root,'openbot')
  const choices=[name,'repair'];let message
  await clientMenu(root,{tr:(_,en)=>en,choose:()=>choices.shift(),confirm:()=>true,
    info:value=>{message=value},text:()=>assert.fail('No running service')})
  assert.match(message,/local MCP handshake/);assert.match(message,/Test and repair/)
  assert.ok(message.includes(name));assert.ok(!message.includes(root))
  assert.deepEqual(JSON.parse(readFileSync(join(root,'clients',name,'projects.json'))),[])
})

test('first run can be skipped without creating a client',async t=>{
  const {root}=fixture(t)
  const ui={choose:()=> 'skip',tr:(_,en)=>en}
  assert.equal(await clientMenu(root,ui,true),false)
  assert.equal(JSON.parse(readFileSync(join(root,'clients/seen.json'))),true)
})

test('local picker shares one project and authorized skill changes use the configured source',async t=>{
  const {app,root}=makeFactorySut(t)
  const {id:projectId}=app.projects.save({repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md','skills']})
  const projects=[]
  const ctx={scope:()=>projects,grant:id=>projects.push(id),command:(...args)=>app.command(...args),
    ui:{choose:()=>projectId,confirm:()=>true,tr:(_,en)=>en}}
  const call=(name,args={})=>dispatch(ctx,'factory_'+name,args)
  assert.equal((await call('select')).projectId,projectId)
  const path='skills/example/SKILL.md'
  assert((await call('skill',{projectId,path,content:'# Example\n\nReview fixture only.\n'})).saved)
  assert((await call('bind',{projectId,skill:path,stage:'quality'})).saved)
  assert.equal((await call('catalog',{projectId})).bindings.quality,path)
  assert.deepEqual(await call('policies',{projectId}),{policies:[]})
})

test('hook package authorization binds to the approved digest and provider changes remain independent',async t=>{
  const {project,projects,repository,ui,call,app,calls}=fixture(t)
  const projectId=project.id
  projects.push(projectId)
  const {mkdirSync,writeFileSync}=await import('node:fs')
  mkdirSync(join(repository,'.codex/hooks'),{recursive:true})
  const script=join(repository,'.codex/hooks/dispatcher.mjs')
  writeFileSync(script,'// fixture')
  const group={hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}]}
  writeFileSync(join(repository,'.codex/hooks.json'),JSON.stringify({hooks:{SessionStart:[{...group,matcher:'startup|resume|clear'}],UserPromptSubmit:[group],PreCompact:[group],PostCompact:[group],Stop:[group]}}))
  const hooks=operation=>call('hooks',{projectId,operation})
  ui.confirm=()=>{writeFileSync(script,'// changed');return true}
  await assert.rejects(hooks('enable'),/Approve/)
  ui.confirm=()=>true
  assert.equal((await hooks('enable')).enabled,true)
  assert.equal((await hooks('inspect')).enabled,true)
  assert.equal((await hooks('disable')).enabled,false)
  assert((await call('provider',{stage:'review',provider:'gemini',model:'sample'})).saved)
  assert.equal((await app.command('factory.routing.current')).routing.stages.review.model,'sample')
  assert.equal(calls.length,0)
})

test('installation guide starts with the assistant and references only shipped MCP tools',async()=>{
  const {tools}=await import('../factory/assistant-actions.mjs')
  const source=readFileSync('skills/install-factory/SKILL.md','utf8')
  const desktop=source.split('## 1. Intake')[0]
  const names=[...desktop.matchAll(/`(factory_\w+)`/g)].map(match=>match[1])
  assert.equal(names[0],'factory_onboard')
  assert(names.includes('factory_select') && names.includes('factory_subscription'))
  for(const name of names)assert(tools.some(tool=>tool.name===name),name)
  assert.equal(source,readFileSync('.claude/skills/install-factory/SKILL.md','utf8'))
})

test('package, lockfile and bundled plugin advertise the same version',()=>{
  const version=JSON.parse(readFileSync('package.json')).version
  const lock=JSON.parse(readFileSync('package-lock.json'))
  assert.equal(lock.version,version)
  assert.equal(lock.packages[''].version,version)
  assert.equal(JSON.parse(readFileSync('plugins/engineer-factory/.claude-plugin/plugin.json')).version,version)
})

test('desktop upgrade instructions and package identity stay aligned',()=>{
  const read=path=>readFileSync(path,'utf8')
  const desktop=read('packaging/ubuntu/engineer-factory.desktop')
  const icon=desktop.match(/^Icon=([a-z-]+)$/m)?.[1]
  assert.equal(icon,'engineer-factory')
  assert.match(read('packaging/ubuntu/'+icon+'.svg'),/viewBox="0 0 128 128"/)
  const meta=read('packaging/ubuntu/io.github.ayrtonmsa.EngineerFactory.metainfo.xml')
  assert(meta.includes('<launchable type="desktop-id">engineer-factory.desktop</launchable>'))
  assert(meta.includes('<project_license>LicenseRef-'+JSON.parse(read('package.json')).license+'</project_license>'))
  for(const file of ['README.md','skills/install-factory/SKILL.md']){
    const guide=read(file)
    for(const term of ['App Center','GDebi','dpkg-query -W engineer-factory','SHA-256'])assert(guide.includes(term),file+' omits '+term)
  }
})
