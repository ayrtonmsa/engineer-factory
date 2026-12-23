import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {fileURLToPath} from 'node:url'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {ElicitRequestSchema,ErrorCode,McpError} from '@modelcontextprotocol/sdk/types.js'
import {assistantServer} from '../factory/assistant-mcp.mjs'
import {makeSut,paused} from './parity-fixture.mjs'
import {snapshot} from '../src/projects.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {digest,git,writeJson} from '../src/files.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {Closed,commandError,confirmDialog,withDialogContext} from '../factory/local-dialog.mjs'
import {formTimeout,mobileDecisions,mobilePrompt,remoteDecisions} from '../factory/mobile-decisions.mjs'

function fixture(t,results=[]){
  const sut=makeSut(t,results,async()=>({status:'ready'}))
  const projectId=sut.project.id
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={scope:()=>[projectId],ui,command:(...args)=>sut.app.command(...args)}
  const call=(name,args={})=>dispatch(ctx,'factory_'+name,{projectId,...args})
  return {...sut,call,ctx,ui,projectId}
}

function defaultsFixture(t){
  const sut=fixture(t)
  sut.ctx.client='engineer-factory-0123456789abcdef'
  const send=sut.ctx.command
  const requests=[]
  sut.ctx.command=async(name,input)=>{
    requests.push({name,input:structuredClone(input)})
    return send(name,input)
  }
  return {...sut,requests,client:sut.ctx.client}
}

test('operator stdio isolates prevention discovery, report and preview to one eligible activity',async t=>{
  const {app,project,task,call,repository}=fixture(t)
  for(const skill of ['repo-simplify','repo-delivery-understanding']) {
    const directory=join(repository,'.codex','skills',skill)
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Synthetic '+skill)
  }
  git(repository,['add','.'])
  git(repository,['commit','-m','Add synthetic skills'])
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const peer=await app.command('task.create',{projectId:project.id,workspaceId:task.workspaceId,profile:'feature',goal:'Other fixture'})
  const finding={id:'a'.repeat(64),rootCauseKey:'fixture',repairPaths:['file.txt'],severity:'required',disposition:'must_fix_in_scope'}
  for(const row of [task,peer]){
    const baseline=row.baseline
    const reviewAssessment={reviewedBaseline:baseline,objectiveGate:'pass',remainingChecks:[],verdict:'approved',
      coverage:[],gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pass'}))}
    const review=(stage,findings=[],advanced=true)=>({stage,baseline,result:{findings,reviewAssessment},
      prevention:{round:0,advanced}})
    const results=[{stage:'execute',baseline,prevention:{round:0,advanced:true},result:{}},
      review('quality',[finding],false),review('review',[finding],false),review('quality'),review('review')]
    app.store.put('tasks',{...row,stage:'done',status:'ready_for_manual_review',finalDigest:baseline,results,
      findingDecisions:[{baseline,ids:[finding.id],decision:'remediate'}]})
  }
  const requests=[]
  const token=randomUUID()
  const server=createServer(async(request,response)=>{
    try {
      assert.equal(request.headers['x-engineer-token'],token)
      const body=[]
      for await(const chunk of request)body.push(chunk)
      const {command,input}=JSON.parse(Buffer.concat(body).toString('utf8'))
      requests.push({command,input})
      response.end(JSON.stringify(await app.command(command,input)))
    } catch {
      response.writeHead(400)
      response.end('{}')
    }
  })
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(0,'127.0.0.1',resolve)
  })
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  writeJson(join(app.store.root,'session.json'),{origin:'http://127.0.0.1:'+server.address().port,token})
  const client=new Client({name:'prevention-test',version:'1'})
  await client.connect(new StdioClientTransport({command:process.execPath,
    args:[fileURLToPath(new URL('../factory/operator-mcp.mjs',import.meta.url))],
    env:{ENGINEER_FACTORY_DATA:app.store.root,ENGINEER_FACTORY_PROJECT:project.id,ENGINEER_FACTORY_ACTIVITY:task.id}}))
  t.after(()=>client.close())
  const catalog=(await client.listTools()).tools
  assert.deepEqual(catalog.map(item=>item.name),['factory_activities','factory_progress','factory_report'])
  assert.ok(catalog.find(item=>item.name==='factory_report').inputSchema.properties.operation)
  const send=(name,args)=>client.callTool({name,arguments:args})
  const json=result=>{assert.equal(Boolean(result.isError),false,JSON.stringify(result.content));return JSON.parse(result.content[0].text)}
  const listed=json(await send('factory_activities',{operation:'prevention'}))
  assert.deepEqual(listed.activities.map(row=>row.id),[task.id])
  assert.equal((await call('prevention_list')).activities.length,2)
  const result=json(await send('factory_report',{id:task.id,operation:'prevention'}))
  const selection={operation:'prevention-preview',recommendationIds:[
    result.report.causes[0].recommendations.find(item=>item.kind==='documentation').id,
  ]}
  for(const operation of [{operation:'prevention'},selection]){
    assert.equal((await send('factory_report',{id:peer.id,...operation})).isError,true)
  }
  assert.equal((await send('factory_report',{id:task.id,...selection,confirm:true})).isError,true)
  assert.deepEqual(json(await send('factory_report',{id:task.id,...selection})).paths,['AGENTS.md'])
  assert.ok(requests.filter(row=>row.command.startsWith('task.prevention-')).every(row=>row.input.id===task.id))
  assert.equal(requests.some(row=>row.command==='task.prevention-followup-prepare'),false)
  assert.equal((await call('prevention_report',{id:peer.id})).report.recurrenceCount,1)
  await assert.rejects(call('prevention_report',{id:peer.id,projectId:'outside'}),{code:'scope_required'})
  await assert.rejects(call('prevention_preview',{id:task.id,recommendationIds:selection.recommendationIds,confirm:true}),{code:'invalid_fields'})
})

test('project defaults expose closed tools and reject invalid scopes and operator fields',async t=>{
  const {call,ctx,client,requests}=defaultsFixture(t)
  const catalog=await dispatch(ctx,'factory_capabilities',{})
  for(const tool of ['token_defaults','full_auto_policy']){
    assert.ok(catalog.tools.includes('factory_'+tool))
    for(const extra of [{client},{confirm:true},{digest:'a'.repeat(64)},{id:'activity'}])
      await assert.rejects(call(tool,{operation:'status',...extra}),{code:'invalid_fields'})
    await assert.rejects(call(tool,{operation:'status',projectId:'other'}),{code:'scope_required'})
    await assert.rejects(dispatch(ctx,'factory_'+tool,{operation:'status'}),{code:'invalid_fields'})
  }
  for(const tokens of [0,999,10000001,1000.5,'1000',null])
    await assert.rejects(call('token_defaults',{operation:'set',tokens}),{code:'invalid_fields'})
  await assert.rejects(call('token_defaults',{operation:'set'}),{code:'invalid_fields'})
  await assert.rejects(call('token_defaults',{operation:'status',tokens:1000}),{code:'invalid_fields'})
  await assert.rejects(call('token_defaults',{operation:'status',profile:'hotfix'}),{code:'invalid_fields'})
  for(const paths of [[],['.'],['../file'],['/file'],['src/*'],['src//file'],['.git/config'],['one','one']])
    await assert.rejects(call('full_auto_policy',{operation:'enable',paths}),{code:'invalid_fields'})
  await assert.rejects(call('full_auto_policy',{operation:'disable',paths:['one']}),{code:'invalid_fields'})
  for(const operation of ['status','disable'])await assert.rejects(call('full_auto_policy',{operation,mode:'persistent'}),{code:'invalid_fields'})
  for(const mode of ['forever',null,true])await assert.rejects(call('full_auto_policy',{operation:'enable',paths:['one'],mode}),{code:'invalid_fields'})
  assert.deepEqual(requests.map(row=>row.name),['factory.capabilities'])
  ctx.sessionVersion='0.0.1'
  await assert.rejects(call('token_defaults',{operation:'status'}),{code:'incompatible'})
  delete ctx.client
  await assert.rejects(call('full_auto_policy',{operation:'status'}),{code:'scope_required'})
})

test('real settings preserve sibling limits, profile inheritance and existing activities',async t=>{
  const {app,call,projectId,task,calls,ui,requests}=defaultsFixture(t)
  await app.command('task.validation-check',{id:task.id})
  const before=app.store.get('tasks',task.id)
  const input={projectId,limits:{tokens:3000000,maxAttempts:24}}
  const preview=await app.command('settings.activity-preview',input)
  await app.command('settings.activity-apply',{...input,digest:preview.digest,confirm:true})
  const shown=[]
  ui.confirm=(_,packet)=>{shown.push(structuredClone(packet.details));return true}
  const set=(tokens,profile)=>call('token_defaults',{operation:'set',tokens,...(profile && {profile})})
  const status=profile=>call('token_defaults',{operation:'status',...(profile && {profile})})
  assert.equal((await status()).tokens,3000000)
  assert.equal((await status('feature')).tokens,'inherit')
  await set(1000,'feature')
  await set(10000000,'code-review')
  const resolved=profile=>app.command('task.limits-preview',{projectId,profile})
  assert.equal((await resolved('feature')).limits.tokens,1000)
  assert.equal((await resolved('code-review')).limits.tokens,10000000)
  await set('inherit','feature')
  assert.equal((await status('feature')).current,null)
  assert.equal((await resolved('feature')).limits.tokens,3000000)
  const result=await set('inherit')
  assert.deepEqual(result.limits,{maxAttempts:24})
  assert.deepEqual((await status()).current,{maxAttempts:24})
  assert.equal((await resolved('code-review')).limits.tokens,10000000)
  const last=shown.at(-1)
  assert.deepEqual(last.current,input.limits)
  assert.equal(last.digest,result.digest)
  assert.deepEqual(requests.filter(row=>row.name==='settings.activity-apply').at(-1).input,
    {projectId,limits:{maxAttempts:24},digest:last.digest,confirm:true})
  assert.deepEqual(app.store.get('tasks',task.id),before)
  assert.equal(calls.length,0)
})

test('common base reports missing support and never opens a confirmation for unsupported previews',async t=>{
  const {call,ui,requests,ctx}=defaultsFixture(t)
  const send=ctx.command
  ctx.command=async(name,input)=>{
    if(name==="full-auto.status" || (name==="settings.activity-preview" && input.limits?.tokens==="unlimited"))throw Error("Unknown application command.")
    return send(name,input)
  }
  ui.confirm=()=>assert.fail('Unexpected confirmation')
  assert.equal((await call('token_defaults',{operation:'set',tokens:'unlimited'})).status,'unsupported')
  assert.equal((await call('full_auto_policy',{operation:'status'})).status,'unsupported')
  assert.ok(!requests.some(row=>row.name==='settings.activity-apply'))
  const response=error=>new Response(JSON.stringify({error}),{status:400})
  assert.equal(await commandError(response('Unknown application command.'),'full-auto.status',{}),'unsupported')
  assert.equal(await commandError(response('Unknown application command.'),'task.inspect',{}),'changed')
  const limits={tokens:'unlimited'}
  assert.equal(await commandError(response('Activity limit outside supported bounds.'),'settings.activity-preview',{limits}),'unsupported')
  assert.equal(await commandError(response('Confirm the current activity defaults.'),'settings.activity-apply',{limits}),'changed')
  assert.equal(await commandError(response('private detail'),'full-auto.enable',{}),'changed')
  assert.equal(await commandError(new Response('invalid',{status:400}),'full-auto.enable',{}),'changed')
  assert.equal(await commandError(new Response('',{status:503}),'full-auto.enable',{}),'service_unavailable')
})

test('token defaults reject stale, declined, modified and revoked decisions before application',async t=>{
  const {app,call,ctx,ui,requests,projectId}=defaultsFixture(t)
  const set=()=>call('token_defaults',{operation:'set',tokens:5000})
  ui.confirm=()=>false
  await assert.rejects(set(),Closed)
  ui.confirm=()=>({authorize:true})
  await assert.rejects(set(),{code:'defaults_changed'})
  ui.confirm=(_,packet)=>{packet.client='other';return true}
  await assert.rejects(set(),{code:'defaults_changed'})
  ui.confirm=(_,packet)=>{packet.details.limits.tokens=7000;return true}
  await assert.rejects(set(),{code:'defaults_changed'})
  ui.confirm=async()=>{
    const request={projectId,limits:{maxAttempts:24}}
    const {digest}=await app.command('settings.activity-preview',request)
    await app.command('settings.activity-apply',{...request,digest,confirm:true})
    return true
  }
  await assert.rejects(set(),{code:'defaults_changed'})
  let granted=true
  ctx.scope=()=>granted?[projectId]:[]
  ui.confirm=()=>{granted=false;return true}
  await assert.rejects(set(),{code:'scope_required'})
  assert.ok(!requests.some(row=>row.name==='settings.activity-apply'))
})

function uncertainDefaults(error){
  assert.equal(error.code,'defaults_uncertain')
  assert.equal(error.message,'Project defaults outcome unknown. Inspect the same project and scope. Never retry automatically.')
  assert.deepEqual({...error},{code:'defaults_uncertain'})
  return true
}

test('synthetic unlimited support never retries a lost or divergent acknowledgment',async t=>{
  const {ctx,call,ui,projectId}=defaultsFixture(t)
  const send=ctx.command
  const writes=[]
  let receipt='approved'
  ctx.command=async(name,input)=>{
    if(input?.limits?.tokens!=='unlimited')return send(name,input)
    const packet={projectId,profile:undefined,current:null,limits:input.limits,revision:0}
    if(name==='settings.activity-apply'){
      writes.push(input)
      if(receipt==='lost')throw new Error('private transport detail')
      if(receipt==='divergent')packet.revision++
    }else assert.equal(name,'settings.activity-preview')
    return {...packet,digest:digest(packet)}
  }
  let shown
  ui.confirm=(_,packet)=>{shown=packet.details;return true}
  const set=()=>call('token_defaults',{operation:'set',tokens:'unlimited'})
  assert.equal((await set()).tokens,'unlimited')
  assert.deepEqual(writes,[{projectId,limits:{tokens:'unlimited'},digest:shown.digest,confirm:true}])
  for(receipt of ['lost','divergent']){
    const before=writes.length
    await assert.rejects(set(),uncertainDefaults)
    assert.equal(writes.length,before+1)
    assert.deepEqual(writes.at(-1),{projectId,limits:{tokens:'unlimited'},digest:shown.digest,confirm:true})
  }
})

function policyFixture(t){
  const sut=defaultsFixture(t)
  const {ctx,projectId,client}=sut
  const send=ctx.command
  const state={current:null,writes:[],preview:input=>({projectId,client,paths:input.paths,branch:'main',sha:'b'.repeat(40),
    routes:[{stage:'plan',provider:'codex',serviceTier:'fast'}],expiresAt:new Date(Date.now()+3600000).toISOString(),
    restrictions:{subscriptionOnly:true,paidCredits:false,stopAt:'ready_for_manual_review'},digest:digest(input)})}
  ctx.command=async(name,input)=>{
    if(!name.startsWith('full-auto.'))return send(name,input)
    if(name==='full-auto.status'){
      assert.deepEqual(input,{projectId,client})
      return {status:state.current?'enabled':'disabled',policy:structuredClone(state.current)}
    }
    if(name==='full-auto.preview'){
      assert.deepEqual(input,{projectId,client,paths:input.paths,...(input.mode && {mode:input.mode})})
      state.proposed=state.preview(input)
      return structuredClone(state.proposed)
    }
    state.writes.push({name,input})
    const enable=name==='full-auto.enable'
    assert.ok(enable || name==='full-auto.disable')
    assert.deepEqual(input,{projectId,client,digest:(enable?state.proposed:state.current).digest,...(enable && {confirm:true})})
    state.current=enable?state.proposed:null
    const receipt={status:enable?'enabled':'disabled',policy:structuredClone(state.current)}
    return state.receipt?state.receipt(receipt):receipt
  }
  return {...sut,state}
}

test('Full Auto binds the exact policy to this connection for enable, replacement and disable',async t=>{
  const {call,ui,state,client,projectId,calls}=policyFixture(t)
  const forms=[]
  ui.confirm=(_,packet)=>{forms.push(structuredClone(packet));return true}
  const policy=(operation,paths)=>call('full_auto_policy',{operation,...(paths && {paths})})
  assert.equal((await policy('status')).status,'disabled')
  const enabled=await policy('enable',['src/a.mjs'])
  assert.equal(enabled.client,client)
  assert.equal(enabled.digest,forms[0].details.proposed.digest)
  assert.equal(forms[0].projectId,projectId)
  assert.deepEqual((await policy('status')).policy,forms[0].details.proposed)
  await policy('enable',['src/b.mjs'])
  assert.deepEqual(forms[1].details.current,forms[0].details.proposed)
  const disabled=await policy('disable')
  assert.equal(disabled.digest,forms[1].details.proposed.digest)
  assert.equal(forms[2].details.proposed,null)
  assert.deepEqual(state.writes.map(row=>row.name),['full-auto.enable','full-auto.enable','full-auto.disable'])
  assert.equal(calls.length,0)
})

test('Full Auto rejects divergent write receipts without disclosing or repeating them',async t=>{
  const {call,state}=policyFixture(t)
  const paths=['src/a.mjs']
  state.receipt=receipt=>({...receipt,policy:{...receipt.policy,paths:['private/unapproved.mjs']}})
  await assert.rejects(call('full_auto_policy',{operation:'enable',paths}),uncertainDefaults)
  assert.deepEqual(state.writes.map(row=>row.name),['full-auto.enable'])
  assert.deepEqual(state.current.paths,paths)
  const enabled=structuredClone(state.current)
  state.receipt=receipt=>({...receipt,policy:enabled})
  await assert.rejects(call('full_auto_policy',{operation:'disable'}),uncertainDefaults)
  assert.deepEqual(state.writes.map(row=>row.name),['full-auto.enable','full-auto.disable'])
  assert.equal(state.current,null)
  state.current=enabled
  state.receipt=receipt=>({...receipt,digest:digest('different receipt')})
  await assert.rejects(call('full_auto_policy',{operation:'disable'}),uncertainDefaults)
  assert.deepEqual(state.writes.map(row=>row.name),['full-auto.enable','full-auto.disable','full-auto.disable'])
  assert.equal(state.current,null)
})

test('Full Auto rejects another client, expanded paths, expired policies and unsafe routes',async t=>{
  const {call,state,ui}=policyFixture(t)
  const original=state.preview
  const enable=()=>call('full_auto_policy',{operation:'enable',paths:['src/a.mjs']})
  ui.confirm=()=>assert.fail('Unexpected confirmation')
  state.current={...original({paths:['private']}),client:'engineer-factory-ffffffffffffffff'}
  for(const operation of ['status','disable'])await assert.rejects(call('full_auto_policy',{operation}),{code:'defaults_changed'})
  await assert.rejects(enable(),{code:'defaults_changed'})
  state.current=null
  for(const change of [{projectId:'other'},{client:'other'},{paths:['src']},{expiresAt:'2020-01-01T00:00:00.000Z'},{digest:'invalid'}]){
    state.preview=input=>({...original(input),...change})
    await assert.rejects(enable(),{code:'defaults_changed'})
  }
  for(const change of [{routes:[{stage:'plan',provider:'claude',serviceTier:'fast'}]},
    {restrictions:{subscriptionOnly:true,paidCredits:true,stopAt:'ready_for_manual_review'}}]){
    state.preview=input=>({...original(input),...change})
    assert.equal((await enable()).status,'unsupported')
  }
  state.preview=original
  ui.confirm=()=>{state.current=original({paths:['changed']});return true}
  await assert.rejects(enable(),{code:'defaults_changed'})
  assert.equal(state.writes.length,0)
})

test('stale Full Auto policies require valid owner receipts and a fresh decision for replacement',async t=>{
  const {app,ctx,call,ui,projectId,requests,calls}=defaultsFixture(t)
  const client=createClient(app.store.root,'manual')
  ctx.client=client
  writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
  const policy=(operation,extra={})=>call('full_auto_policy',{operation,...extra})
  const enable=()=>policy('enable',{mode:'persistent',paths:['file.txt']})
  const original=await enable()
  const configure=async limits=>{
    const input={projectId,limits}
    const preview=await app.command('settings.activity-preview',input)
    await app.command('settings.activity-apply',{...input,digest:preview.digest,confirm:true})
  }
  // The effective token value is unchanged, but its approved origin changed.
  await configure({tokens:1000000})
  const stale=await policy('status')
  assert.equal(stale.status,'stale')
  assert.equal(stale.policy.digest,original.digest)
  assert.equal(stale.policy.client,client)
  assert.ok(!Object.hasOwn(stale.policy,'approval'))
  const send=ctx.command
  let tamper
  ctx.command=async(name,input)=>{
    const result=await send(name,input)
    if(name==='full-auto.status' && tamper)return {...result,policy:{...result.policy,...tamper}}
    return result
  }
  ui.confirm=()=>assert.fail('Invalid policies cannot open a form')
  for(tamper of [{client:'engineer-factory-ffffffffffffffff'},{projectId:'other'},
    {approval:{actor:'local_operator',digest:original.digest,at:'invalid'}},{paths:['private/']},{digest:digest('changed')}]){
    for(const operation of ['status','disable'])await assert.rejects(policy(operation),{code:'defaults_changed'})
  }
  tamper=undefined
  ui.confirm=()=>false
  await assert.rejects(policy('disable'),Closed)
  ui.confirm=async(_,packet)=>{
    assert.equal(packet.details.currentStatus,'stale')
    assert.equal(packet.details.current.digest,original.digest)
    await configure(null)
    return true
  }
  await assert.rejects(policy('disable'),{code:'defaults_changed'})
  assert.equal((await policy('status')).status,'enabled')
  assert.equal(requests.filter(row=>row.name==='full-auto.disable').length,0)
  await configure({tokens:2000000})
  assert.equal((await policy('status')).status,'stale')
  let shown
  ui.confirm=(_,packet)=>{shown=structuredClone(packet.details);return true}
  const replacement=await enable()
  assert.equal(shown.currentStatus,'stale')
  assert.equal(shown.current.digest,original.digest)
  assert.equal(shown.proposed.digest,replacement.digest)
  assert.notEqual(replacement.digest,original.digest)
  assert.equal((await policy('status')).policy.digest,replacement.digest)
  await assert.rejects(app.command('full-auto.disable',{projectId,client,digest:original.digest}))
  await assert.rejects(enable(),{code:'defaults_changed'})
  assert.equal(requests.filter(row=>row.name==='full-auto.enable').length,2)
  assert.equal(calls.length,0)
})

test('persistent enrollment rejects compact packets, altered routes, weakened constraints and stale previews',async t=>{
  const {call,state,ui,projectId,client}=policyFixture(t)
  const enable=()=>call('full_auto_policy',{operation:'enable',mode:'persistent',paths:['src/a.mjs']})
  ui.confirm=()=>assert.fail('Unexpected form')
  await assert.rejects(enable(),{code:'defaults_changed'})
  const stages=['intake','plan','execute','simplify','documentation-check','openapi','documentation','quality','review','remediate','understanding']
  const hash=digest('fixture')
  const body={version:2,mode:'persistent',issuedAt:Date.now(),nonce:crypto.randomUUID(),projectId,client,
    paths:['src/a.mjs'],branch:'develop',sha:'a'.repeat(40),grantDigest:hash,projectDigest:hash,instructionDigest:hash,
    instructionRevision:null,runtimeDigest:hash,routingDigest:hash,providerPolicyDigest:hash,limitsDigest:hash,expiresAt:null,
    routes:stages.map(stage=>({stage,provider:'codex',model:null,reasoning:'medium',serviceTier:'default',source:'automatic'})),
    profile:'feature',risk:'yellow',intakeMode:'compact',lintBeforeReview:true,testBeforeReview:false,splitPolicy:false,
    destination:'ready_for_manual_review',subscriptionOnly:true,
    restrictions:['no_deletions','no_external_artifacts','no_install','no_provider_fallback','no_paid_credits','no_commit','no_push','no_publication']}
  const packet=changes=>{const value={...body,...changes};return {...value,digest:digest(value)}}
  for(const changes of [{version:3},{issuedAt:Date.now()-300000},{expiresAt:new Date().toISOString()},{client:'other'},
    {mode:'temporary'},{extra:'unexpected'},{paths:['src/']}]){
    state.preview=()=>packet(changes)
    await assert.rejects(enable(),{code:'defaults_changed'})
  }
  state.preview=()=>({...packet({}),routes:body.routes.slice(1)})
  await assert.rejects(enable(),{code:'defaults_changed'})
  for(const changes of [{subscriptionOnly:false},{lintBeforeReview:false},{splitPolicy:true},{restrictions:body.restrictions.slice(1)},
    {routes:body.routes.slice(1)},...['claude','gemini','openai-compatible'].map(provider=>({routes:body.routes.map(item=>({...item,provider}))})),
    {routes:body.routes.map(item=>({...item,serviceTier:null}))},{routes:body.routes.map(item=>({...item,model:'claude-opus'}))}]){
    state.preview=()=>packet(changes)
    assert.equal((await enable()).status,'unsupported')
  }
  let now=body.issuedAt
  t.mock.method(Date,'now',()=>now)
  state.preview=()=>packet({})
  ui.confirm=()=>{now+=300000;return true}
  await assert.rejects(enable(),{code:'defaults_changed'})
  assert.equal(state.writes.length,0)
})

test('trusted forms bind live defaults packets, grant identity, authorization and expiry',async t=>{
  const {call,ui,projectId,state,requests}=policyFixture(t)
  let now=0,mode='accept',saved
  const messages=[]
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    messages.push(input.message)
    if(mode==='revoke')mobile.set(projectId,false)
    if(mode==='expire')now+=formTimeout
    return {action:mode==='decline'?'decline':'accept',content:{authorize:mode!=='unchecked'}}
  }},()=>now)
  mobile.set(projectId,true)
  ui.confirm=async(label,packet)=>{
    saved=packet
    const tool=packet.details.tool
    assert.ok(mobilePrompt(tool,packet.details))
    assert.ok(!mobilePrompt(tool,structuredClone(packet.details)))
    const confirm=envelope=>mobile.confirm(label,envelope,new AbortController().signal,ui.tr,tool)
    await assert.rejects(confirm({...packet,client:'other'}),Closed)
    await assert.rejects(confirm({...packet,projectId:'other'}),Closed)
    return confirm(packet)
  }
  const set=()=>call('token_defaults',{operation:'set',tokens:8000})
  await set()
  assert.ok(messages[0].includes(saved.details.digest))
  assert.ok(!mobilePrompt('factory_token_defaults',saved.details))
  await call('full_auto_policy',{operation:'enable',paths:['src/a.mjs']})
  assert.ok(messages[1].includes(saved.details.proposed.sha))
  assert.ok(messages[1].includes(saved.details.proposed.digest))
  for(mode of ['decline','unchecked','expire','revoke']){
    if(mode==='expire')await assert.rejects(set(),{name:'TimeoutError'})
    else await assert.rejects(set(),Closed)
  }
  assert.equal(state.writes.length,1)
  assert.equal(requests.filter(row=>row.name==='settings.activity-apply').length,1)
})

test('administrative defaults enforce the original expiry immediately before dispatch',async t=>{
  for(const channel of ['desktop','mobile','mobile trust refresh'])for(const scenario of ['set','enable','replace','disable']){
    await t.test(channel+' '+scenario,async t=>{
      const {app,call,ctx,ui,projectId,state}=policyFixture(t)
      let now=Date.now()
      t.mock.method(Date,'now',()=>now)
      const tokens=scenario==='set'
      const enable=scenario==='enable' || scenario==='replace'
      const operation=enable?'enable':scenario
      const paths=['src/a.mjs']
      const duration=scenario==='replace' || scenario==='disable'?60000:15*60*1000
      const preview=state.preview
      if(scenario==='replace'||scenario==='disable')state.current=preview({paths:['src/old.mjs']})
      if(scenario==='replace')state.preview=input=>({...preview(input),expiresAt:new Date(now+duration).toISOString()})
      const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),
        elicitInput:async()=>({action:'accept',content:{authorize:true}})},()=>now)
      mobile.set(projectId,true)
      const grant=mobile.guard(projectId)
      const shared=ctx.scope
      if(channel!=='desktop')ctx.scope=()=>grant()?shared():[]
      const send=ctx.command
      const writes=[]
      const writeName=tokens?'settings.activity-apply':'full-auto.'+operation
      const readName=tokens?'settings.activity-preview':'full-auto.status'
      let accepted,shown,deadline,offset,revalidated,advanced
      if(channel==='mobile trust refresh')ctx.verifyDefaults=async()=>{await Promise.resolve();now=deadline+offset;advanced=true}
      ui.confirm=async(label,packet)=>{
        shown=structuredClone(packet.details)
        accepted=channel==='desktop' || await mobile.confirm(label,packet,new AbortController().signal,ui.tr,packet.details.tool)
        return accepted
      }
      ctx.command=async(...params)=>{
        const [name,input]=params
        if(name===writeName){
          assert.equal(params.length,2)
          writes.push({name,input:structuredClone(input),at:now})
        }
        const result=await send(...params)
        if(accepted && name===readName){
          assert.equal(revalidated,false)
          revalidated=true
          if(channel==='mobile trust refresh')assert.ok(ctx.verifyDefaults)
          else setImmediate(()=>{now=deadline+offset;advanced=true})
        }
        return result
      }
      const apply=()=>tokens?call('token_defaults',{operation,tokens:8000}):
        call('full_auto_policy',{operation,...(enable && {paths})})
      const current=async()=>tokens?(await app.command('settings.activity-preview',{projectId,limits:null})).current:
        structuredClone(state.current)
      for(offset of [0,1,-1]){
        deadline=now+duration
        if(scenario==='disable')state.current.expiresAt=new Date(deadline).toISOString()
        const before=await current()
        accepted=revalidated=advanced=false
        shown=undefined
        if(offset<0){
          const result=await apply()
          assert.equal(result.status,tokens?'applied':enable?'enabled':'disabled')
          assert.equal(result.digest,shown.digest)
          const input={projectId,...(tokens?{limits:{tokens:8000}}:{client:ctx.client}),digest:shown.digest,...((tokens || enable) && {confirm:true})}
          assert.deepEqual(writes,[{name:writeName,input,at:deadline-1}])
          assert.deepEqual(await current(),tokens?{tokens:8000}:shown.proposed)
        }else{
          await assert.rejects(apply(),{code:'defaults_changed'})
          assert.deepEqual(writes,[])
          assert.deepEqual(await current(),before)
        }
        assert.equal(accepted,true)
        assert.equal(revalidated,true)
        assert.equal(advanced,true)
        assert.equal(now,deadline+offset)
        assert.equal(grant(),true)
        assert.deepEqual(ctx.scope(),[projectId])
      }
    })
  }
})

test('trusted defaults recheck the original mobile grant after confirmation and before writing',async t=>{
  for(const operation of ['set','enable','disable'])await t.test(operation,async t=>{
    const {call,ctx,ui,projectId,state,requests}=policyFixture(t)
    const paths=['src/a.mjs']
    if(operation==='disable')state.current=state.preview({paths})
    const tokens=operation==='set'
    const apply=()=>tokens?call('token_defaults',{operation,tokens:8000}):
      call('full_auto_policy',{operation,...(operation==='enable' && {paths})})
    const writes=()=>requests.filter(row=>row.name==='settings.activity-apply').length+state.writes.length
    const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),
      elicitInput:async()=>({action:'accept',content:{authorize:true}})})
    const shared=ctx.scope
    const send=ctx.command
    let guard,accepted,revalidated,mode
    ctx.scope=()=>guard && !guard()?[]:shared()
    ui.confirm=async(label,packet)=>{
      guard=mobile.guard(projectId)
      assert.equal(guard(),true)
      accepted=await mobile.confirm(label,packet,new AbortController().signal,ui.tr,packet.details.tool)
      return accepted
    }
    ctx.command=async(name,input)=>{
      const result=await send(name,input)
      if(accepted && name===(tokens?'settings.activity-preview':'full-auto.status')){
        assert.equal(guard(),true)
        revalidated=true
        if(mode!=='keep')mobile.set(projectId,mode==='replace')
      }
      return result
    }
    for(mode of ['revoke','replace','keep']){
      mobile.set(projectId,true)
      guard=undefined
      accepted=false
      revalidated=false
      const before=writes()
      if(mode==='keep'){
        const result=await apply()
        assert.equal(result.status,tokens?'applied':operation==='enable'?'enabled':'disabled')
        assert.equal(writes(),before+1)
      }else{
        await assert.rejects(apply(),{code:'scope_required'})
        assert.equal(writes(),before)
      }
      assert.equal(accepted,true)
      assert.equal(revalidated,true)
      assert.deepEqual(shared(),[projectId])
      assert.equal(mobile.status(projectId).enabled,mode!=='revoke')
      assert.equal(guard(),mode==='keep')
    }
  })
})

test('MCP plans against the frozen skill and requires separate local approval for the selected delivery',async t=>{
  const sut=fixture(t,[{summary:'Fixture',questions:[],groups:[{message:'fix: fixture',paths:['file.txt'],reason:'Behavior'}],excluded:[]}])
  const {app,ui,call,workspace,ctx,projectId}=sut
  ctx.client=createClient(app.store.root,'manual')
  const projects=join(app.store.root,'clients',ctx.client,'projects.json')
  writeJson(projects,[projectId])
  const skill='.codex/skills/repo-commit'
  mkdirSync(join(sut.repository,skill),{recursive:true})
  writeFileSync(join(sut.repository,skill,'SKILL.md'),'Fixture commit')
  sut.task.project.instructionPaths.push(skill)
  const frozen=snapshot(sut.task.project)
  app.store.put('snapshots',frozen)
  sut.task.snapshotId=frozen.id
  app.store.put('tasks',sut.task)
  writeFileSync(join(workspace.path,'file.txt'),'after')
  const {id,cwd}=paused(sut)
  const head=()=>git(cwd,['rev-parse','HEAD'])
  const before=head()
  ui.confirm=()=>false
  await assert.rejects(call('commit_preview',{id}),Closed)
  assert.equal(sut.calls.length,0)
  ui.confirm=()=>{writeJson(projects,[]);return true}
  await assert.rejects(call('commit_preview',{id}),/access changed/)
  assert.equal(sut.calls.length,0)
  writeJson(projects,[projectId])
  ui.confirm=()=>true
  const plan=await call('commit_preview',{id})
  assert.equal(plan.status,'pending')
  assert.deepEqual(await call('commit_preview',{id,deliveryId:plan.deliveryId}),plan)
  assert.equal(sut.calls.length,1)
  const args={id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Synthetic approval'}
  await assert.rejects(call('commit',{...args,digest:'0'.repeat(64)}),/changed/)
  ui.confirm=()=>false
  await assert.rejects(call('commit',args),Closed)
  assert.equal(head(),before)
  ui.confirm=(_,packet)=>packet.details.plan.digest===plan.digest
  const result=await call('commit',args)
  assert.equal(result.status,'completed')
  assert.deepEqual(result.commits,[head()])
  assert.notEqual(head(),before)
  await assert.rejects(call('commit',args))
})

test('MCP cleanup rejects stale or cancelled previews and retains the branch',async t=>{
  const {root,repository,call,ui}=fixture(t)
  const path=join(root,'linked')
  git(repository,['worktree','add','-b','fixture-linked','--',path,'HEAD'])
  const preview=await call('cleanup_preview')
  const item=preview.candidates.find(row=>row.branch==='fixture-linked')
  assert.equal(item?.status,'eligible')
  const args={candidateIds:[item.id],digest:preview.digest}
  ui.confirm=()=>false
  await assert.rejects(call('cleanup',args),Closed)
  await assert.rejects(call('cleanup',{...args,digest:'0'.repeat(64)}),/changed/)
  assert.ok(existsSync(path))
  ui.confirm=(_,packet)=>packet.details.candidates[0].path===path
  const result=await call('cleanup',args)
  assert.equal(result.results[0].status,'removed')
  assert.ok(!existsSync(path))
  assert.ok(git(repository,['rev-parse','fixture-linked']))
})

test('batch reviews inherit saved models and permit isolated explicit overrides',async t=>{
  const {ctx,app,call}=fixture(t)
  const stages={quality:{provider:'gemini',model:'gemini-4-neon-high',reasoning:'high'},review:{provider:'claude',model:'claude-opus-5-5',reasoning:'high'}}
  app.store.put('settings',{id:'routing',mode:'mixed',defaultProvider:'codex',stages})
  const send=ctx.command
  ctx.command=async(name,input)=>{
    if(name==='source.import')return {id:'source',items:[{}],errors:[]}
    if(name==='git.prepare-imported-pr')return {id:'snapshot',headSha:'head',digest:'digest'}
    if(name==='factory.match-pr')return null
    if(name==='task.create'){
      const {projectId,profile,goal,provider,stageProviders,limits,limitSelection}=input
      return send(name,{projectId,profile,goal,provider,stageProviders,limits,limitSelection})
    }
    if(name==='task.start')return {}
    return send(name,input)
  }
  for(const overrides of [{},{stageProviders:{quality:'codex'}},{provider:'codex'}]){
    const {rows:[row]}=await call('review_batch',{urls:['https://github.com/example/fixture/pull/1'],goal:'Review',...overrides})
    assert.equal(row.status,'started',JSON.stringify(row))
    for(const [stage,saved] of Object.entries(stages)){
      const selected=row.stages.find(item=>item.stage===stage)
      const override=overrides.stageProviders?.[stage] || overrides.provider
      assert.equal(selected.provider,override || saved.provider)
      if(!override)assert.equal(selected.model,saved.model)
    }
  }
})

test('parallel local prompts share a lock and keep separate activity titles',async()=>{
  const titles=[]
  await Promise.all(['alpha','beta'].map(name=>withDialogContext([name,'review'],async()=>{
    await Promise.resolve()
    await confirmDialog('Confirm',{},new AbortController().signal,(bin,args)=>{
      assert.ok([bin,...args].includes('/usr/bin/flock'))
      titles.push(args.find(arg=>arg.startsWith('--title=')))
      const child=new PassThrough()
      child.stdin=new PassThrough()
      queueMicrotask(()=>child.emit('close',0))
      return child
    })
  })))
  assert.deepEqual(titles.sort(),['--title=Engineer Factory · alpha · review','--title=Engineer Factory · beta · review'])
})

function remoteDeliveryFixture(t){
  const sut=fixture(t,[{summary:'Fixture',questions:[],groups:[{message:'fix: remote fixture',paths:['file.txt'],reason:'Behavior'}],excluded:[]}])
  const {app,ctx,projectId,repository,workspace}=sut
  ctx.client=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[projectId])
  writeJson(join(app.store.root,'session.json'),{origin:'http://127.0.0.1:4338',token:randomUUID()})
  const skill='.codex/skills/repo-commit'
  mkdirSync(join(repository,skill),{recursive:true})
  writeFileSync(join(repository,skill,'SKILL.md'),'Fixture commit')
  sut.task.project.instructionPaths.push(skill)
  const frozen=snapshot(sut.task.project)
  app.store.put('snapshots',frozen)
  sut.task.snapshotId=frozen.id
  sut.task.subscriptionGrantDigest=digest([ctx.client,projectId])
  app.store.put('tasks',sut.task)
  writeFileSync(join(workspace.path,'file.txt'),'after')
  const {id,cwd}=paused(sut)
  return {...sut,id,cwd,head:()=>git(cwd,['rev-parse','HEAD'])}
}

test('mobilePrompt validates remote commit and cleanup packets and factory_mobile status advertises capabilities',async t=>{
  const hash=digest('fixture')
  assert.ok(mobilePrompt('factory_commit_preview',{id:'t1',operatorDigest:hash,baseline:hash,route:{provider:'claude'}}))
  assert.ok(!mobilePrompt('factory_commit_preview',{id:'t1',baseline:hash,route:{provider:'claude'}}))
  assert.ok(!mobilePrompt('factory_commit_preview',{id:'t1',operatorDigest:hash,baseline:'stale',route:{provider:'claude'}}))
  assert.ok(!mobilePrompt('factory_commit_preview',{id:'t1',operatorDigest:hash,baseline:hash,route:{provider:'openai-compatible'}}))
  const validCommit={id:'t1',operatorDigest:hash,note:'Approve',plan:{id:'d1',digest:hash,status:'pending',hooks:{files:[]}}}
  assert.ok(mobilePrompt('factory_commit',validCommit))
  assert.ok(!mobilePrompt('factory_commit',{...validCommit,operatorDigest:'bad'}))
  assert.ok(!mobilePrompt('factory_commit',{...validCommit,plan:{...validCommit.plan,status:'completed'}}))
  assert.ok(!mobilePrompt('factory_commit',{...validCommit,plan:{...validCommit.plan,digest:'bad'}}))
  assert.ok(!mobilePrompt('factory_commit',{...validCommit,plan:{...validCommit.plan,hooks:null}}))
  assert.ok(mobilePrompt('factory_cleanup',{digest:hash,candidates:[{id:'c1',status:'eligible'}]}))
  assert.ok(!mobilePrompt('factory_cleanup',{digest:'bad',candidates:[{id:'c1',status:'eligible'}]}))
  assert.ok(!mobilePrompt('factory_cleanup',{digest:hash,candidates:[]}))
  assert.ok(!mobilePrompt('factory_cleanup',{digest:hash,candidates:[{id:'c1',status:'blocked'}]}))
  assert.ok(!mobilePrompt('factory_cleanup',{digest:hash,candidates:Array.from({length:21},(_,i)=>({id:'c'+i,status:'eligible'}))}))

  const {call,ui}=fixture(t)
  ui.mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}})})
  const status=await call('mobile',{operation:'status'})
  assert.equal(status.supported,true)
  assert.deepEqual(status.remoteDecisions,remoteDecisions)
  assert.equal(status.remoteDecisions.supported.includes('factory_acknowledge'),false)
  assert.ok(mobilePrompt('factory_acknowledge',{id:'t1',revision:hash}))
  for(const tool of ['factory_commit_preview','factory_commit','factory_cleanup']){
    assert.ok(status.remoteDecisions.supported.includes(tool))
    assert.ok(status.remoteDecisions.remoteOnly.includes(tool))
  }
  for(const local of ['enrollment','os_login','persistent_mobile_trust','project_registration','project_sharing','project_hooks','full_auto_batches'])
    assert.ok(status.remoteDecisions.desktopOnly.includes(local))
})

function isDeliveryWrite({name}){
  return ['git.suggest','git.commit','workspace.cleanup-apply'].includes(name)
}

async function remoteClient(t,sut,onElicit,clock,forms=true){
  const {ctx,app,projectId}=sut
  const requests=[],messages=[],desktop=[]
  const [a,b]=InMemoryTransport.createLinkedPair()
  const client=new Client({name:'delivery-fixture',version:'1'},{capabilities:forms?{elicitation:{form:{}}}:{}})
  if(forms)client.setRequestHandler(ElicitRequestSchema,async({params})=>{
    messages.push(params.message)
    const response=await onElicit?.(sut,params)
    return response ?? {action:'accept',content:params.requestedSchema.properties.next?{next:true}:{authorize:true}}
  })
  const server=assistantServer({client:ctx.client,data:app.store.root,clock,
    confirmDialog:async(label,packet)=>{
      desktop.push(packet)
      return packet.details.operation==='enable'
    },
    command:async(name,input)=>{
      const request={name,input:structuredClone(input)}
      requests.push(request)
      if(name==='factory.setup-status')return {locale:'en'}
      const result=await ctx.command(name,input)
      if(name==='factory.mobile-session')request.session=result.session
      return result
    }})
  t.after(async()=>{await client.close();await server.close()})
  await server.connect(b)
  await client.connect(a)
  const run=async(tool,args={})=>{
    const result=await client.callTool({name:'factory_'+tool,arguments:{projectId,...args}})
    if(result.isError)throw new Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return {run,requests,messages,desktop,client}
}

test('remoteOnly fails closed without trust and trusted forms forward mobileDecision for commit and cleanup',async t=>{
  const sut=remoteDeliveryFixture(t)
  const {app,ctx,projectId,root,repository,id,head}=sut
  const remote=await remoteClient(t,sut)
  for(const connection of [remote,await remoteClient(t,sut,undefined,undefined,false)]){
    const {run,requests,messages,desktop}=connection
    await assert.rejects(run('commit_preview',{id,remoteOnly:true}),/remote_unavailable/)
    await assert.rejects(run('commit',{id,deliveryId:'d1',digest:'0'.repeat(64),note:'No trust',remoteOnly:true}),/remote_unavailable/)
    await assert.rejects(run('cleanup',{digest:'0'.repeat(64),candidateIds:['c1'],remoteOnly:true}),/remote_unavailable/)
    assert.deepEqual(requests.filter(row=>!['factory.setup-status','factory.mobile-preview'].includes(row.name)),[])
    assert.equal(desktop.length,0)
    assert.equal(messages.length,0)
    assert.equal(sut.calls.length,0)
  }
  const {run,requests,messages,desktop}=remote
  const preview=await app.command('factory.mobile-preview',{client:ctx.client,selected:[projectId]})
  assert.equal((await run('mobile',{operation:'enable'})).enabled,true)
  assert.equal(desktop.length,1)
  const session=requests.find(row=>row.name==='factory.mobile-session').session
  assert.ok(session)

  const before=head()
  const plan=await run('commit_preview',{id,remoteOnly:true})
  assert.equal(plan.status,'pending')
  assert.ok(messages[0].includes(id))
  const committed=await run('commit',{id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Remote commit',remoteOnly:true})
  assert.equal(committed.status,'completed')
  assert.deepEqual(committed.commits,[head()])
  assert.notEqual(head(),before)
  assert.ok(messages[1].includes(plan.digest))
  assert.ok(messages[1].includes('"hooks"'))

  const linked=join(root,'linked-remote')
  git(repository,['worktree','add','-b','fixture-remote-linked','--',linked,'HEAD'])
  const cleanupPreview=await run('cleanup_preview')
  const candidate=cleanupPreview.candidates.find(item=>item.branch==='fixture-remote-linked')
  assert.equal(candidate?.status,'eligible')
  const cleanup={projectId,digest:cleanupPreview.digest,candidateIds:[candidate.id],confirm:true}
  await assert.rejects(app.command('workspace.cleanup-apply',{...cleanup,
    mobileDecision:{client:ctx.client,projectId,revision:digest('stale'),session}}),/Mobile authorization changed/)
  assert.ok(existsSync(linked))
  assert.equal((await run('cleanup_preview')).digest,cleanupPreview.digest)
  const cleaned=await run('cleanup',{digest:cleanupPreview.digest,candidateIds:[candidate.id],remoteOnly:true})
  assert.equal(cleaned.results[0].status,'removed')
  assert.ok(!existsSync(linked))
  assert.ok(messages[2].includes(cleanupPreview.digest))
  assert.ok(messages[2].includes(candidate.id))
  assert.ok(!messages[2].includes(linked))
  assert.equal(messages.length,3)
  assert.equal(desktop.length,1)
  const writes=requests.filter(isDeliveryWrite)
  assert.deepEqual(writes.map(item=>item.name),['git.suggest','git.commit','workspace.cleanup-apply'])
  const authorization={client:ctx.client,projectId,revision:preview.revision,session}
  for(const {input} of writes)assert.deepEqual(input.mobileDecision,authorization)
  assert.equal(writes[0].input.taskId,id)
  assert.equal(writes[0].input.assistantClient,ctx.client)
  assert.deepEqual(writes[1].input,{id:plan.deliveryId,digest:plan.digest,note:'Remote commit',hooksAuthorized:true,mobileDecision:authorization})
  assert.deepEqual(writes[2].input,{...cleanup,mobileDecision:authorization})
  await assert.rejects(app.command('factory.mobile-apply',{client:ctx.client,selected:[projectId],digest:preview.digest,confirm:true,mobileDecision:authorization}),/Invalid mobile trust selection/)
  await assert.rejects(app.command('full-auto.enrollment-preview',{mobileDecision:authorization}),/local operator decision/)
})

async function setMobileTrust(app,client,selected){
  const preview=await app.command('factory.mobile-preview',{client,selected})
  return app.command('factory.mobile-apply',{client,selected,digest:preview.digest,confirm:true})
}

async function persistentRemote(t,onElicit,clock){
  const sut=remoteDeliveryFixture(t)
  const {app,ctx,projectId}=sut
  const trusted=await setMobileTrust(app,ctx.client,[projectId])
  return {...sut,trusted,...await remoteClient(t,sut,onElicit,clock)}
}

for(const [mode,operation,retry=false] of [
  ['revoke','factory.activities'],['expire','factory.projects'],
  ['revoke','task.inspect'],['expire','task.inspect'],['revoke','task.inspect',true],
])test(`remote delivery inspection stops on ${mode} during ${operation}${retry?' before a retry':''}`,async t=>{
  let now=Date.now()
  const temporary=mode==='expire'
  const sut=temporary?remoteDeliveryFixture(t):await persistentRemote(t)
  const {app,ctx,id,projectId,head}=sut
  const {run,requests,messages,desktop}=temporary?await remoteClient(t,sut,undefined,()=>now):sut
  const session=temporary?await run('mobile',{operation:'enable'}):null
  if(temporary)assert.ok(session.until>now)
  const plan=await app.command('git.plan',{taskId:id,groups:[{message:'Inspect fixture',paths:['file.txt']}]})
  const before=head(),start=requests.length,dialogs=desktop.length
  const send=ctx.command
  let interrupted=false
  ctx.command=async(name,input)=>{
    const result=await send(name,input)
    if(name===operation && !interrupted){
      interrupted=true
      if(temporary)now=session.until
      else {
        const revoked=await setMobileTrust(app,ctx.client,[])
        assert.ok(revoked.projects.some(project=>project.id===projectId))
        assert.ok(!revoked.trusted.includes(projectId))
      }
      if(retry)throw Object.assign(new Error('Read interrupted'),{code:'service_unavailable'})
    }
    return result
  }
  await assert.rejects(run('commit_preview',{id,deliveryId:plan.id,remoteOnly:true}),temporary?/remote_unavailable/:/changed/)
  assert.equal(interrupted,true)
  const reads=['factory.activities','factory.projects','task.inspect']
  const business=requests.slice(start).map(row=>row.name).filter(name=>!['factory.setup-status','factory.mobile-preview'].includes(name))
  assert.deepEqual(business,reads.slice(0,reads.indexOf(operation)+1))
  assert.equal(messages.length,0)
  assert.equal(desktop.length,dialogs)
  assert.equal(sut.calls.length,0)
  assert.equal(app.store.get('deliveries',plan.id).status,'pending')
  assert.equal(head(),before)
})

for(const mode of ['session expiry','trust revocation'])test(`remote ${mode} after submission withholds results and directs inspection without replay`,async t=>{
  const revoke=mode==='trust revocation'
  const sut=remoteDeliveryFixture(t)
  const {app,ctx,id,projectId,root,repository,head}=sut
  const send=ctx.command
  const before=head()
  async function loseAccessAfter(operation,tool,args,inspection){
    let now=Date.now()
    if(revoke)await setMobileTrust(app,ctx.client,[projectId])
    const {run,requests,messages,desktop}=await remoteClient(t,sut,undefined,()=>now)
    const session=await run('mobile',{operation:revoke?'status':'enable'})
    if(revoke)assert.equal(session.persistent,true)
    else assert.ok(session.until>now)
    ctx.command=async(name,input)=>{
      const result=await send(name,input)
      if(name===operation){
        if(revoke)await setMobileTrust(app,ctx.client,[])
        else now=session.until
      }
      return result
    }
    await assert.rejects(run(tool,{...args,remoteOnly:true}),error=>{
      assert.match(error.message,/^remote_unavailable · .*after submission.*Do not resubmit.*Restore access locally/)
      assert.match(error.message,inspection)
      assert.doesNotMatch(error.message,/retry without remoteOnly|cancelled|Form expired/)
      return true
    })
    ctx.command=send
    const writes=requests.filter(isDeliveryWrite)
    assert.deepEqual(writes.map(row=>row.name),[operation])
    assert.equal(messages.length,1)
    assert.equal(desktop.length,revoke?0:1)
    assert.equal((await run('mobile',{operation:'status'})).enabled,false)
  }

  await loseAccessAfter('git.suggest','commit_preview',{id},/saved plan or receipt/)
  const deliveryId=app.store.get('tasks',id).commitPlanning.deliveryId
  const plan=app.store.get('deliveries',deliveryId)
  assert.equal(plan.status,'pending')
  assert.equal(plan.taskId,id)
  assert.equal(head(),before)
  assert.equal(sut.calls.length,1)

  await loseAccessAfter('git.commit','commit',{id,deliveryId,digest:plan.digest,note:'Approve fixture'},/deliveryId.*factory_commit_preview/)
  const committed=app.store.get('deliveries',deliveryId)
  assert.equal(committed.status,'completed')
  assert.notEqual(head(),before)
  assert.deepEqual(committed.completed.map(item=>item.sha),[head()])

  const linked=join(root,'linked-expiry')
  git(repository,['worktree','add','-b','fixture-expiry','--',linked,'HEAD'])
  const preview=await app.command('workspace.cleanup-preview',{projectId})
  const candidate=preview.candidates.find(item=>item.branch==='fixture-expiry')
  assert.equal(candidate?.status,'eligible')
  await loseAccessAfter('workspace.cleanup-apply','cleanup',{digest:preview.digest,candidateIds:[candidate.id]},/inventory.*factory_cleanup_preview/)
  assert.equal(existsSync(linked),false)
  const inventory=await app.command('workspace.cleanup-preview',{projectId})
  assert.equal(inventory.candidates.some(item=>item.id===candidate.id),false)

  const fresh=await remoteClient(t,sut)
  await fresh.run('mobile',{operation:'enable'})
  const receipt=await fresh.run('commit_preview',{id,deliveryId,remoteOnly:true})
  assert.deepEqual(receipt,{id,deliveryId,digest:plan.digest,status:'completed',commits:[head()]})
  assert.equal(fresh.messages.length,0)
  assert.equal(fresh.requests.some(isDeliveryWrite),false)
  assert.equal(sut.calls.length,1)
})

test('remote commit timeout reopens fresh form and stale grant or wrong client fails closed',async t=>{
  let now=Date.now(),timedOut=false
  const {app,ctx,projectId,id,head,trusted,requests,messages,run}=await persistentRemote(t,()=>{
    if(timedOut)now+=formTimeout
  },()=>now)
  const before=head()
  const plan=await run('commit_preview',{id,remoteOnly:true})
  const args={id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Remote timeout',remoteOnly:true}
  timedOut=true
  await assert.rejects(run('commit',args),/Form expired/)
  assert.equal(head(),before)
  assert.equal((await run('mobile',{operation:'status'})).reopen?.tool,'factory_commit')
  assert.equal(requests.some(row=>row.name==='git.commit'),false)

  const otherClient=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',otherClient,'projects.json'),[projectId])
  const otherTrusted=await setMobileTrust(app,otherClient,[projectId])
  await assert.rejects(app.command('git.commit',{id:plan.deliveryId,digest:plan.digest,note:'Stale rev',hooksAuthorized:true,
    mobileDecision:{client:ctx.client,projectId,revision:'stale-revision'}}),/Mobile authorization changed/)
  await assert.rejects(app.command('git.commit',{id:plan.deliveryId,digest:plan.digest,note:'Expired session',hooksAuthorized:true,
    mobileDecision:{client:ctx.client,projectId,revision:trusted.revision,session:'expired-session'}}),/Mobile authorization changed/)
  await assert.rejects(app.command('git.commit',{id:plan.deliveryId,digest:plan.digest,note:'Wrong client',hooksAuthorized:true,
    mobileDecision:{client:otherClient,projectId,revision:otherTrusted.revision}}),/Use the originating administrative connection/)
  assert.equal(head(),before)

  timedOut=false
  const committed=await run('commit',args)
  assert.equal(committed.status,'completed')
  assert.ok(messages.at(-1).includes('Fresh confirmation after expiry'))
  for(const name of ['git.suggest','git.commit']){
    const sent=requests.filter(row=>row.name===name)
    assert.equal(sent.length,1)
    assert.deepEqual(sent[0].input.mobileDecision,{client:ctx.client,projectId,revision:trusted.revision})
  }
  assert.deepEqual(committed.commits,[head()])
  assert.notEqual(head(),before)

  let revokeMidForm=false
  const stale=await persistentRemote(t,async staleSut=>{
    if(!revokeMidForm)return
    await setMobileTrust(staleSut.app,staleSut.ctx.client,[])
  })
  const staleBefore=stale.head()
  const stalePlan=await stale.run('commit_preview',{id:stale.id,remoteOnly:true})
  revokeMidForm=true
  await assert.rejects(stale.run('commit',{id:stale.id,deliveryId:stalePlan.deliveryId,digest:stalePlan.digest,note:'Revoked mid-form',remoteOnly:true}),/changed/)
  assert.equal(stale.requests.some(row=>row.name==='git.commit'),false)
  assert.equal(stale.head(),staleBefore)
  assert.ok(existsSync(join(stale.cwd,'file.txt')))
})

test('remote inspection recovers the failed delivery digest and completed groups without replay',async t=>{
  const sut=await persistentRemote(t)
  const {app,id,cwd,repository,head,run,requests}=sut
  writeFileSync(join(cwd,'second.txt'),'Second fixture change')
  writeFileSync(join(repository,'.git/hooks/commit-msg'),'#!/bin/sh\nread -r subject < "$1"\n[ "$subject" != "Second group" ]\n',{mode:0o755})
  paused(sut)
  const plan=await app.command('git.plan',{taskId:id,groups:[
    {message:'First group',paths:['file.txt']},
    {message:'Second group',paths:['second.txt']},
  ]})
  const result=await run('commit',{id,deliveryId:plan.id,digest:plan.digest,note:'Approve fixture groups',remoteOnly:true})
  const failed=app.store.get('deliveries',plan.id)
  assert.equal(result.status,'failed')
  assert.equal(failed.status,'failed')
  assert.notEqual(failed.digest,plan.digest)
  assert.equal(failed.completed.length,1)
  const sha=failed.completed[0].sha
  assert.equal(failed.completed[0].index,0)
  assert.equal(head(),sha)
  assert.notEqual(sha,plan.head)
  assert.deepEqual(result.commits,[sha])
  assert.equal(requests.filter(row=>row.name==='git.commit').length,1)
  const fresh=await remoteClient(t,sut)
  const receipt=await fresh.run('commit_preview',{id,deliveryId:plan.id,remoteOnly:true})
  assert.deepEqual(receipt,{id,deliveryId:plan.id,digest:failed.digest,status:'failed',commits:[sha]})
  assert.equal(fresh.messages.length,0)
  assert.equal(fresh.desktop.length,0)
  assert.equal(fresh.requests.some(row=>['git.commit','git.suggest','git.plan'].includes(row.name)),false)
  assert.equal(sut.calls.length,0)
  assert.equal(head(),sha)
  assert.deepEqual(app.store.get('deliveries',plan.id),failed)
})

test('lost git.commit acknowledgement returns uncertain and commit_preview inspects completed receipt without replay',async t=>{
  const sut=remoteDeliveryFixture(t)
  const {call,ctx,id,head}=sut
  const before=head()
  const plan=await call('commit_preview',{id})
  const send=ctx.command
  let commitCalls=0
  ctx.command=async(name,input)=>{
    if(name==='git.commit'){
      commitCalls++
      await send(name,input)
      throw Object.assign(new Error('socket reset'),{code:'ECONNRESET'})
    }
    return send(name,input)
  }
  await assert.rejects(call('commit',{id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Lost ack'}),{code:'uncertain'})
  assert.equal(commitCalls,1)
  const after=head()
  assert.notEqual(after,before)
  const receipt=await call('commit_preview',{id,deliveryId:plan.deliveryId})
  assert.deepEqual(receipt,{id,deliveryId:plan.deliveryId,digest:plan.digest,status:'completed',commits:[after]})
  assert.equal(commitCalls,1)
})

test('an advertised but unavailable elicitation method blocks remote delivery without desktop fallback',async t=>{
  const sut=await persistentRemote(t,()=>{
    throw new McpError(ErrorCode.MethodNotFound,'Private client diagnostic')
  })
  const {app,ctx,id,head,run,requests,messages,desktop,projectId}=sut
  const before=head()
  const plan=await app.command('git.plan',{taskId:id,groups:[{message:'Review fixture',paths:['file.txt']}]})
  const cleanup={projectId,digest:digest('cleanup fixture'),candidates:[{id:'candidate',status:'eligible',path:sut.cwd}]}
  const send=ctx.command
  ctx.command=async(name,input)=>name==='workspace.cleanup-preview'?cleanup:send(name,input)
  for(const [tool,args] of [
    ['commit_preview',{id}],
    ['commit',{id,deliveryId:plan.id,digest:plan.digest,note:'Review fixture'}],
    ['cleanup',{digest:cleanup.digest,candidateIds:['candidate']}],
  ]){
    const previous=messages.length
    await assert.rejects(run(tool,{...args,remoteOnly:true}),error=>{
      assert.match(error.message,/remote_unavailable.*elicitation\.form.*desktop/)
      assert.doesNotMatch(error.message,/Private client diagnostic|cancelled|expired|uncertain/)
      return true
    })
    assert.equal(messages.length,previous+1)
    assert.equal(desktop.length,0)
    const status=await run('mobile',{operation:'status'})
    assert.equal(status.cancelled,undefined)
    assert.equal(status.reopen,undefined)
  }
  assert.equal(requests.some(isDeliveryWrite),false)
  assert.equal(sut.calls.length,0)
  assert.equal(app.store.get('deliveries',plan.id).status,'pending')
  assert.equal(head(),before)
})

test('declining an intermediate delivery page cancels without authorizing the pending commit',async t=>{
  const fields=[]
  const sut=await persistentRemote(t,(_,params)=>{
    const properties=params.requestedSchema.properties
    fields.push(Object.keys(properties))
    if(properties.next)return {action:'accept',content:{next:fields.length>1}}
    return {action:'accept',content:{authorize:false}}
  })
  const {app,id,head,run,requests,messages,desktop}=sut
  const before=head()
  const plan=await app.command('git.plan',{taskId:id,summary:'Review details. '.repeat(2400),
    groups:[{message:'Review paginated fixture',paths:['file.txt']}]})
  const args={id,deliveryId:plan.id,digest:plan.digest,note:'Review fixture',remoteOnly:true}
  await assert.rejects(run('commit',args),/Remote form cancelled/)
  assert.deepEqual(fields,[['next']])
  const status=await run('mobile',{operation:'status'})
  assert.equal(status.enabled,true)
  assert.equal(status.cancelled?.tool,'factory_commit')
  assert.equal(status.cancelled.next,'inspect_then_request_fresh_form')
  assert.equal(status.reopen,undefined)
  assert.equal(requests.some(row=>row.name==='git.commit'),false)
  assert.equal(head(),before)

  const pending=await run('commit_preview',{id,deliveryId:plan.id,remoteOnly:true})
  assert.equal(pending.status,'pending')
  assert.equal(pending.digest,plan.digest)
  assert.equal(messages.length,1)
  await assert.rejects(run('commit',args),/Remote form cancelled/)
  assert.deepEqual(fields,[['next'],['next'],['authorize']])
  assert.doesNotMatch(messages[1],/Fresh confirmation after expiry/)
  assert.equal(desktop.length,0)
  assert.equal(requests.some(row=>row.name==='git.commit'),false)
  assert.equal(app.store.get('deliveries',plan.id).status,'pending')
  assert.equal(sut.calls.length,0)
  assert.equal(head(),before)
})

test('unsafe remote packets are withheld and a personal decline remains distinguishable',async t=>{
  let decline=false
  const sut=await persistentRemote(t,()=>decline?{action:'decline'}:undefined)
  const {ctx,id,run,head,messages,requests,desktop}=sut
  const before=head()
  const plan=await run('commit_preview',{id,remoteOnly:true})
  const args={id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Review fixture',remoteOnly:true}
  const send=ctx.command
  const sentinel='ghp_'+'x'.repeat(20)
  for(const tree of ['x'.repeat(96001),sentinel]){
    ctx.command=async(name,input)=>{
      const view=await send(name,input)
      if(name!=='task.inspect')return view
      return {...view,deliveries:view.deliveries.map(item=>item.id===plan.deliveryId?{...item,tree}:item)}
    }
    await assert.rejects(run('commit',args),error=>{
      assert.match(error.message,/remote_unavailable.*desktop/)
      assert.doesNotMatch(error.message,/cancelled/)
      assert.ok(!error.message.includes(sentinel))
      return true
    })
    assert.equal(messages.length,1)
    assert.equal(desktop.length,0)
    assert.equal(requests.some(row=>row.name==='git.commit'),false)
    assert.equal(head(),before)
  }
  ctx.command=send
  decline=true
  await assert.rejects(run('commit',args),/Remote form cancelled/)
  const status=await run('mobile',{operation:'status'})
  assert.equal(status.cancelled.tool,'factory_commit')
  assert.equal(status.reopen,undefined)
  assert.equal(messages.length,2)
  assert.equal(desktop.length,0)
  assert.equal(requests.some(row=>row.name==='git.commit'),false)
  assert.equal(head(),before)
  const fresh=await remoteClient(t,sut)
  const reconnected=await fresh.run('mobile',{operation:'status'})
  assert.equal(reconnected.enabled,true)
  assert.equal(reconnected.cancelled,undefined)
  assert.equal(reconnected.reopen,undefined)
  assert.deepEqual(await fresh.run('commit_preview',{id,deliveryId:plan.deliveryId,remoteOnly:true}),plan)
  assert.equal(fresh.messages.length,0)
  assert.equal(sut.calls.length,1)
})

test('a failed final trust refresh and explicit HTTP refusals do not report a lost commit receipt',async t=>{
  let afterForm=false
  const sut=await persistentRemote(t,(_,input)=>{if(input.message.includes('"hooks"'))afterForm=true})
  const {ctx,id,head,run,requests}=sut
  const plan=await run('commit_preview',{id,remoteOnly:true})
  const args={id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Check authorization',remoteOnly:true}
  const before=head(),send=ctx.command
  let refreshes=0
  ctx.command=async(name,input)=>{
    if(afterForm && name==='factory.mobile-preview' && ++refreshes===2)
      throw Object.assign(new TypeError('Trust response interrupted'),{code:'service_unavailable'})
    return send(name,input)
  }
  await assert.rejects(run('commit',args),/service_unavailable/)
  assert.equal(requests.some(row=>row.name==='git.commit'),false)
  for(const status of [400,403,503]){
    const code=await commandError(new Response('{}',{status}),'git.commit',{})
    ctx.command=async(name,input)=>{
      if(name==='git.commit')throw Object.assign(new Error(code),{code})
      return send(name,input)
    }
    await assert.rejects(run('commit',args),error=>error.message.startsWith(code+' · '))
  }
  assert.equal(requests.filter(row=>row.name==='git.commit').length,3)
  assert.equal(head(),before)
  assert.equal(sut.calls.length,1)
})

for(const failure of ['interrupted','truncated'])test('remote commit reconciles a '+failure+' response body without replay',async t=>{
  const sut=await persistentRemote(t)
  const {ctx,id,head,run,requests,messages}=sut
  const before=head()
  const plan=await run('commit_preview',{id,remoteOnly:true})
  const send=ctx.command
  ctx.command=async(name,input)=>{
    const result=await send(name,input)
    if(name!=='git.commit')return result
    const body=failure==='truncated'?'{' : new ReadableStream({start(controller){
      controller.error(new TypeError('terminated',{cause:Object.assign(new Error('socket closed'),{code:'UND_ERR_SOCKET'})}))
    }})
    const response=new Response(body,{status:200})
    return response.json()
  }
  await assert.rejects(run('commit',{id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Lost body',remoteOnly:true}),/uncertain/)
  const after=head()
  assert.notEqual(after,before)
  assert.equal(requests.filter(row=>row.name==='git.commit').length,1)
  assert.equal(messages.length,2)
  const fresh=await remoteClient(t,sut)
  const status=await fresh.run('mobile',{operation:'status'})
  assert.equal(status.persistent,true)
  assert.equal(status.reopen,undefined)
  const receipt=await fresh.run('commit_preview',{id,deliveryId:plan.deliveryId,remoteOnly:true})
  assert.deepEqual(receipt,{id,deliveryId:plan.deliveryId,digest:plan.digest,status:'completed',commits:[after]})
  assert.equal(fresh.messages.length,0)
  assert.equal(fresh.desktop.length,0)
  assert.equal(fresh.requests.some(row=>['git.commit','git.suggest'].includes(row.name)),false)
  assert.equal(sut.calls.length,1)
  assert.equal(head(),after)
})
