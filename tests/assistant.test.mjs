import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join} from 'node:path'
import {statSync,readFileSync,readdirSync} from 'node:fs'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {makeSut,makeFactorySut} from './parity-fixture.mjs'
import {writeJson} from '../src/files.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {createClient,connectClient,revokeClient,clientMenu} from '../factory/client-setup.mjs'

function fixture(t){
  const sut=makeSut(t,[],async()=>({status:'ready'}))
  const projects=[]
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={command:(...args)=>sut.app.command(...args),scope:()=>projects,grant:id=>projects.push(id),ui}
  return {...sut,ctx,projects,ui,call:(name,args={})=>dispatch(ctx,'factory_'+name,args)}
}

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
  const {root,app,project}=fixture(t)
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
  writeJson(join(root,'session.json'),{token,origin:'http://127.0.0.1:'+server.address().port})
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
  assert((await client.listTools()).tools.every(t=>t.inputSchema.additionalProperties===false))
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
  assert((await call('decision',{projectId:project.id,id:rows.activities[0].id,approve:true})).isError)
  revokeClient(root,name)
  assert((await call('onboard')).isError)
  await assert.rejects(connectClient(root,name),/Revoked/)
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
