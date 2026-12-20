import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { makeSut } from './parity-fixture.mjs'
import { application } from '../src/application.mjs'
import { mobileDecisions, mobilePrompt } from '../factory/mobile-decisions.mjs'
import { createClient } from '../factory/client-setup.mjs'
import { dispatch, tools } from '../factory/assistant-actions.mjs'
import { digest, git, writeJson } from '../src/files.mjs'

const impact = {status:'not_applicable',reason:'No public contract change',paths:[],targets:[],evidence:['file.txt']}
const output = (extra={}) => ({summary:'Scoped fixture change',paths:['file.txt'],questions:[],findings:[],
  proposals:[],validationGaps:[],documentation:{openApi:impact,other:impact},...extra})
const change = (content='after') => ({title:'Update fixture',reason:'Implement the goal',changes:[{path:'file.txt',content}]})
const explanation = {objective:'Replace content',changes:'Updated file.txt',decisions:'Only file.txt',flow:'Read file.txt',
  troubleshooting:'Compare file.txt',validation:'Synthetic review',risks:'Provider unverified',questions:'What changed in file.txt?'}
function success(content='after') {
  return [output(),output({proposals:[change(content)]}),output(),output(),output(),output(),output({understanding:explanation})]
}

async function fixture(t, results=[], probe=async()=>({status:'ready'})) {
  const sut=makeSut(t,results,probe)
  const {app,project}=sut
  for (const skill of ['repo-simplify','repo-delivery-understanding','repo-openapi-docs']) {
    const dir=join(sut.repository,'.codex','skills',skill)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const projectId=project.id
  const client=createClient(app.store.root,'manual')
  const share=ids=>writeJson(join(app.store.root,'clients',client,'projects.json'),ids)
  share([projectId])
  const command=(...args)=>app.command(...args)
  const ctx={command,client,scope:()=>[projectId],ui:{tr:(_,en)=>en,confirm:()=>assert.fail('Unexpected local prompt')}}
  const request=(goal,extra={})=>dispatch(ctx,'factory_full_auto',{projectId,goal,...extra})
  const preview=(paths=['file.txt'])=>command('full-auto.preview',{projectId,client,paths})
  const enable=async paths=>{
    const policy=await preview(paths)
    const state=await command('full-auto.enable',{projectId,digest:policy.digest,confirm:true})
    assert.equal(state.status,'active')
    return policy
  }
  const disable=policy=>command('full-auto.disable',{projectId,digest:policy.digest})
  const read=id=>app.store.get('tasks',id)
  const wait=async id=>{
    for(let i=0;i<500;i++){
      const task=read(id)
      if(!app.workflows.active.has(id) && !['running','queued'].includes(task.status))return task
      await delay(20)
    }
    assert.fail('Full Auto did not reach a stable state')
  }
  await command('task.validation-check',{id:sut.task.id})
  return {...sut,projectId,client,share,command,ctx,request,preview,enable,disable,read,wait}
}

test('Full Auto is opt-in and binds the exact local policy to one administrative client',async t=>{
  const {app,projectId,client,command,ctx,request,preview,enable,disable,share}=await fixture(t)
  assert.equal((await command('full-auto.status',{projectId})).status,'disabled')
  assert.deepEqual(Object.keys(tools.find(tool=>tool.name==='factory_full_auto').inputSchema.properties),['projectId','goal'])
  await assert.rejects(request('Change the fixture'))
  for(const extra of [{assistantClient:client},{paths:['file.txt']},{provider:'codex'},{limits:{}},{confirm:true}]) {
    await assert.rejects(request('Change the fixture',extra))
  }
  await assert.rejects(request('   '))
  for(const path of ['../file.txt','.git/config','node_modules/a','credentials/token','src//a','/tmp/a','src/*','src/../a']) {
    await assert.rejects(preview([path]))
  }
  const first=await preview()
  await assert.rejects(command('full-auto.enable',{projectId,digest:first.digest,confirm:false}))
  await assert.rejects(command('full-auto.enable',{projectId,digest:'stale',confirm:true}))
  share([])
  await assert.rejects(command('full-auto.enable',{projectId,digest:first.digest,confirm:true}))
  share([projectId])
  const policy=await enable()
  await assert.rejects(preview())
  const other=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',other,'projects.json'),[projectId])
  await assert.rejects(dispatch({...ctx,client:other},'factory_full_auto',{projectId,goal:'Change the fixture'}))
  await assert.rejects(command('full-auto.disable',{projectId,digest:first.digest}))
  await disable(policy)
  await assert.rejects(request('Change the fixture'))
  assert.equal(app.store.list('full-auto-runs').length,0)
})

test('persistent policies survive restart independently across clients and projects',async t=>{
  const {app,projectId,client,share,command,repository,ctx}=await fixture(t,success())
  const second=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md'],name:'Second fixture'})
  const other=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',other,'projects.json'),[projectId])
  const routing=await command('factory.routing.preview',{mode:'mixed',defaultProvider:'codex',
    stages:{quality:{provider:'gemini'},review:{provider:'claude'}},providers:['codex','gemini','claude']})
  await command('factory.routing.apply',{digest:routing.digest})
  const scope={projectId,client}
  const peer={projectId,client:other}
  const additional={projectId:second.id,client}
  const prepare=(owner,mode='persistent')=>command('full-auto.preview',{...owner,mode,paths:['file.txt']})
  const first=await prepare(scope),next=await prepare(peer)
  assert.equal(first.expiresAt,null)
  assert.equal(first.version,2)
  const approve=(owner,policy)=>command('full-auto.enable',{...owner,digest:policy.digest,confirm:true})
  await assert.rejects(approve(peer,first))
  for(const [owner,policy] of [[scope,first],[peer,next]]){
    assert.equal((await approve(owner,policy)).status,'active')
    await assert.rejects(approve(owner,policy))
  }
  await assert.rejects(prepare(additional))
  share([projectId])
  assert.equal((await command('full-auto.status',scope)).status,'active')
  share([projectId,second.id])
  assert.equal((await command('full-auto.status',scope)).status,'active')
  const defaults={projectId:second.id,limits:{tokens:2000000}}
  const selection=await command('settings.activity-preview',defaults)
  await command('settings.activity-apply',{...defaults,digest:selection.digest,confirm:true})
  for(const [owner,policy] of [[scope,first],[peer,next]]){
    const current=await command('full-auto.status',owner)
    assert.equal(current.status,'active')
    assert.equal(current.policy.digest,policy.digest)
  }
  const temporary=await prepare(additional,'temporary')
  assert.equal(Date.parse(temporary.expiresAt)-temporary.issuedAt,86400000)
  assert.equal((await approve(additional,temporary)).status,'active')
  await assert.rejects(approve(additional,temporary))
  await assert.rejects(command('full-auto.status',{projectId}))
  await assert.rejects(prepare({...additional,client:other}))
  const pendingOwner={projectId,client:createClient(app.store.root,'manual')}
  writeJson(join(app.store.root,'clients',pendingOwner.client,'projects.json'),[projectId])
  const pending=await prepare(pendingOwner)
  const root=app.store.root,model=app.workflows.model
  await app.close()
  const resumed=application({root,origin:'http://127.0.0.1:4338',model,providerReadiness:async()=>({status:'ready'})})
  t.after(()=>resumed.close())
  const send=(...args)=>resumed.command(...args)
  const status=owner=>send('full-auto.status',owner)
  assert.equal((await status(scope)).policy.digest,first.digest)
  assert.equal((await status(scope)).status,'active')
  assert.equal((await status(peer)).status,'active')
  assert.equal((await status(additional)).status,'stale')
  await assert.rejects(send('full-auto.enable',{...pendingOwner,digest:pending.digest,confirm:true}))
  assert.equal((await status(pendingOwner)).policy,null)
  const reconnected={...ctx,command:send}
  const inspect=client=>dispatch({...reconnected,client},'factory_full_auto_policy',{projectId,operation:'status'})
  assert.equal((await inspect(client)).policy.digest,first.digest)
  assert.equal((await inspect(other)).policy.digest,next.digest)
  assert.equal((await inspect(pendingOwner.client)).policy,null)
  await assert.rejects(send('full-auto.disable',{...peer,digest:first.digest}))
  await send('full-auto.disable',{...scope,digest:first.digest})
  await assert.rejects(send('full-auto.disable',{...scope,digest:first.digest}))
  assert.equal((await status(peer)).status,'active')
  await assert.rejects(dispatch(reconnected,'factory_full_auto',{projectId,goal:'Revoked goal'}))
  const result=await dispatch({...reconnected,client:other},'factory_full_auto',{projectId,goal:'Mixed subscription review'})
  assert.equal(result.started,true)
  for(let i=0;i<500;i++){
    const task=resumed.store.get('tasks',result.id)
    if(!resumed.workflows.active.has(result.id) && !['running','queued'].includes(task.status))break
    await delay(20)
  }
  const task=resumed.store.get('tasks',result.id)
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.equal(task.plan.approval.policyDigest,next.digest)
  const rows=await dispatch(reconnected,'factory_activities',{projectId})
  assert.ok(!JSON.stringify(rows).includes(next.digest))
  assert.ok(!JSON.stringify(rows).includes('authorizationExpiresAt'))
  await send('factory.provider',{provider:'codex'})
  const restored=await send('factory.routing.preview',{mode:'mixed',defaultProvider:'codex',
    stages:{quality:{provider:'gemini'},review:{provider:'claude'}},providers:['codex','gemini','claude']})
  await send('factory.routing.apply',{digest:restored.digest})
  assert.equal((await status(peer)).status,'stale')
})

test('legacy policy evidence cannot confer persistent authority or revive an expired preview',async t=>{
  const {app,projectId,client,command,request,preview}=await fixture(t)
  const owner={projectId,client}
  const packet=await preview()
  const {mode,issuedAt,digest:old,...body}=packet
  const legacy={...body,version:1}
  const hash=digest(legacy),at=new Date().toISOString()
  app.store.put('full-auto-policies',{id:projectId,...legacy,digest:hash,approvedAt:at,approval:{actor:'local_operator',digest:hash,at}})
  assert.equal((await command('full-auto.status',owner)).status,'stale')
  await assert.rejects(request('Legacy goal'))
  await assert.rejects(command('full-auto.enable',{...owner,digest:old,confirm:true}))
  await assert.rejects(command('full-auto.preview',{...owner,paths:['AGENTS.md']}))
  await assert.rejects(command('full-auto.preview',{...owner,paths:['file.txt'],mode:'forever'}))
  const current=await command('full-auto.preview',{...owner,paths:['file.txt'],mode:'persistent'})
  t.mock.method(Date,'now',()=>current.issuedAt+300000)
  await assert.rejects(command('full-auto.enable',{...owner,digest:current.digest,confirm:true}))
  assert.equal(app.store.list('full-auto-delegations').length,0)
})

test('persistent consent and grant revisions are checked again before every use',async t=>{
  const {app,projectId,client,command,request,share}=await fixture(t)
  const owner={projectId,client}
  const preview=await command('full-auto.preview',{...owner,mode:'persistent',paths:['file.txt']})
  const {policy}=await command('full-auto.enable',{...owner,digest:preview.digest,confirm:true})
  for(const change of [{approval:{...policy.approval,at:'invalid'}},{mode:'temporary'},{version:1},
    {expiresAt:new Date(Date.now()+86400000).toISOString()},{extra:true},{routes:policy.routes.slice(1)}]){
    app.store.put('full-auto-delegations',{...policy,...change})
    assert.equal((await command('full-auto.status',owner)).status,'stale')
    await assert.rejects(request('Tampered consent'))
  }
  app.store.put('full-auto-delegations',policy)
  share([])
  await assert.rejects(request('Unshared goal'))
  share([projectId])
  assert.equal((await command('full-auto.status',owner)).status,'stale')
  assert.equal(app.store.list('full-auto-runs').length,0)
  const root=app.store.root,model=app.workflows.model
  await app.close()
  const resumed=application({root,origin:'http://127.0.0.1:4338',model,providerReadiness:async()=>({status:'ready'})})
  t.after(()=>resumed.close())
  assert.equal((await resumed.command('full-auto.status',owner)).status,'stale')
  await assert.rejects(resumed.command('full-auto.start',{projectId,assistantClient:client,goal:'Restored share'}))
  assert.equal(resumed.store.list('full-auto-runs').length,0)
  const replacement=await resumed.command('full-auto.preview',{...owner,mode:'persistent',paths:['file.txt']})
  assert.notEqual(replacement.digest,policy.digest)
  assert.equal((await resumed.command('full-auto.enable',{...owner,digest:replacement.digest,confirm:true})).status,'active')
})

test('a directory policy cannot authorize selected instruction descendants',async t=>{
  const {app,projectId,repository,request,enable,wait,calls}=await fixture(t,[output({paths:['docs/guide.md']})])
  mkdirSync(join(repository,'docs'),{recursive:true})
  writeFileSync(join(repository,'docs','guide.md'),'Protected guide')
  const project=app.store.get('projects',projectId)
  app.projects.save({...project,instructionPaths:[...project.instructionPaths,'docs/guide.md']})
  await enable(['docs/'])
  const task=await wait((await request('Change the protected guide')).id)
  assert.ok(task.automaticHold)
  assert.ok(!task.plan.approval)
  assert.equal(calls.length,1)
})

test('one policy runs distinct goals through review and records exact delegated receipts',async t=>{
  const {app,repository,request,enable,wait,calls,ctx,projectId}=await fixture(t,[...success(),...success('second')])
  const policy=await enable()
  const before=git(repository,['rev-parse','HEAD'])
  const first=await request('Replace fixture content')
  assert.equal(first.started,true)
  const task=await wait(first.id)
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.deepEqual(task.results.map(item=>item.stage),['plan','execute','simplify','documentation-check','quality','review','understanding'])
  const {approval,digest:planDigest,...body}=task.plan
  assert.equal(digest(body),planDigest)
  assert.equal(approval.digest,planDigest)
  for(const receipt of [task.implementationBase,approval]){
    assert.equal(receipt.actor,'full_auto_policy')
    assert.equal(receipt.policyDigest,policy.digest)
  }
  const proposal=app.store.get('proposals',task.proposalIds[0])
  assert.equal(proposal.decision.actor,'full_auto_policy')
  assert.equal(proposal.decision.digest,proposal.digest)
  assert.equal(proposal.decision.planDigest,planDigest)
  assert.equal(proposal.decision.policyDigest,policy.digest)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'after')
  assert.equal(task.finalDigest,task.baseline)
  const repeated=await request('Replace fixture content')
  assert.equal(repeated.id,first.id)
  assert.equal(repeated.started,false)
  const second=await request('Replace fixture content again')
  const next=await wait(second.id)
  assert.equal(next.status,'ready_for_manual_review',next.error || next.automaticHold)
  assert.notEqual(task.workspaceId,next.workspaceId)
  assert.equal(readFileSync(join(next.cwd,'file.txt'),'utf8'),'second')
  assert.equal(readFileSync(join(repository,'file.txt'),'utf8'),'before')
  assert.equal(git(repository,['rev-parse','HEAD']),before)
  assert.equal(git(task.cwd,['rev-parse','HEAD']),before)
  assert.equal(calls.length,14)
  const progress=await dispatch(ctx,'factory_progress',{projectId,id:first.id})
  assert.equal(progress.fullAuto,true)
  assert.equal(progress.next,'human_review')
  assert.equal((await dispatch(ctx,'factory_diagnose',{projectId,id:first.id})).next,'human_review')
  assert.ok((await dispatch(ctx,'factory_report',{projectId,id:first.id})).report)
  assert.equal(app.store.list('deliveries').length,0)
  assert.equal(task.workspaceInstall,undefined)
})

test('conditional documentation and required in-scope corrections retain authorization',async t=>{
  const other={status:'required',reason:'Explain fixture behavior',paths:['guide.md'],targets:['Fixture guide'],evidence:['file.txt']}
  const docs={openApi:impact,other}
  const assessment=output({paths:['guide.md'],documentation:docs})
  const finding={title:'Correct fixture',rootCauseKey:'fixture-value',severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Correct the approved fixture'}
  const results=[output({paths:['file.txt','guide.md'],documentation:docs}),output({proposals:[change()]}),output(),assessment,
    output({paths:['guide.md'],proposals:[{title:'Explain fixture',reason:'Document behavior',changes:[{path:'guide.md',content:'Fixture guide'}]}]}),
    output({findings:[finding]}),output({proposals:[change('corrected')]}),output(),
    output({paths:['guide.md'],documentation:{openApi:impact,other:{...other,status:'current'}}}),
    output(),output(),output({understanding:explanation})]
  const {request,enable,wait}=await fixture(t,results)
  const policy=await enable(['file.txt','guide.md'])
  const task=await wait((await request('Update fixture and its guide')).id)
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.ok(task.results.some(item=>item.stage==='documentation'))
  assert.ok(task.results.some(item=>item.stage==='remediate'))
  assert.equal(task.findingDecisions[0].policyDigest,policy.digest)
  assert.equal(task.findingDecisions[0].actor,'full_auto_policy')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'corrected')
  assert.equal(readFileSync(join(task.cwd,'guide.md'),'utf8'),'Fixture guide')
})

test('revocation while queued prevents dispatch and an ordinary start cannot restore authority',async t=>{
  const {app,enable,request,disable,wait,calls,command}=await fixture(t,success())
  app.workflows.concurrency=0
  const policy=await enable()
  const result=await request('Change the queued fixture')
  assert.equal(result.started,true)
  await disable(policy)
  app.workflows.concurrency=1
  app.workflows.pump()
  const task=await wait(result.id)
  assert.equal(task.status,'blocked')
  assert.equal(calls.length,0)
  await assert.rejects(command('task.start',{id:task.id}))
})

test('a revoked grant during a provider call cannot approve its returned plan',async t=>{
  const {app,enable,request,wait,share,calls}=await fixture(t,success())
  await enable()
  const run=app.workflows.model.run.bind(app.workflows.model)
  app.workflows.model.run=async input=>{
    const response=await run(input)
    share([])
    return response
  }
  const task=await wait((await request('Change the fixture during revocation')).id)
  assert.equal(calls.length,1)
  assert.ok(!task.plan?.approval)
  assert.equal(task.proposalIds.length,0)
  assert.ok(!['queued','running','ready_for_manual_review'].includes(task.status))
})

test('outside scope, questions and stale instruction evidence stop before implementation',async t=>{
  const {request,enable,wait,calls,repository,command,projectId}=await fixture(t,[
    output({paths:['other.txt']}),output({questions:['Which fixture value?']})])
  await enable()
  const outside=await wait((await request('Change a different file')).id)
  assert.ok(outside.automaticHold)
  assert.ok(!outside.plan.approval)
  const question=await wait((await request('Clarify the fixture')).id)
  assert.equal(question.status,'awaiting_answers')
  assert.equal(calls.length,2)
  writeFileSync(join(repository,'AGENTS.md'),'Changed fixture instructions')
  assert.equal((await command('full-auto.status',{projectId})).status,'stale')
  await assert.rejects(request('Use changed instructions'))
})

test('concurrent identical requests reserve one activity and a failed probe preserves its ID',async t=>{
  const {app,request,enable,read,calls}=await fixture(t,[],async()=>({status:'blocked',reason:'credit_usage_possible'}))
  await enable()
  const requests=await Promise.all([request('One reserved goal'),request('One reserved goal')])
  assert.equal(requests[0].id,requests[1].id)
  assert.equal(app.store.list('full-auto-runs').length,1)
  assert.equal(read(requests[0].id).status,'blocked')
  assert.equal(calls.length,0)
})

test('trusted mobile forms authorize real mixed service packets for the originating client only',async t=>{
  const {app,ctx,command,client,projectId,calls,repository,request}=await fixture(t)
  const owner={projectId,client}
  const project=app.store.get('projects',projectId)
  app.projects.save({...project,stageModels:{plan:{serviceTier:'fast'}}})
  const routing=await command('factory.routing.preview',{mode:'mixed',defaultProvider:'codex',
    stages:{quality:{provider:'gemini'},review:{provider:'claude'},documentation:{provider:'gemini'}},
    providers:['codex','gemini','claude']})
  await command('factory.routing.apply',{digest:routing.digest})
  const trust=await command('factory.mobile-preview',{client,selected:[projectId]})
  const granted=await command('factory.mobile-apply',{client,selected:[projectId],digest:trust.digest,confirm:true})
  const messages=[]
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    messages.push(input.message)
    return {action:'accept',content:{authorize:true,next:true}}
  }})
  mobile.sync(projectId,granted)
  const mobileDecision=mobile.authorization(client,projectId)
  const forms=[]
  ctx.ui.confirm=async(label,packet)=>{
    forms.push(packet.details)
    return mobile.confirm(label,packet,new AbortController().signal,ctx.ui.tr,packet.details.tool)
  }
  ctx.command=(name,input)=>command(name,['full-auto.enable','full-auto.disable'].includes(name)?{...input,mobileDecision}:input)
  const policy=(operation,extra={})=>dispatch(ctx,'factory_full_auto_policy',{projectId,operation,...extra})
  const result=await policy('enable',{paths:['file.txt'],mode:'persistent'})
  assert.equal(result.mode,'persistent')
  assert.equal(result.expiresAt,null)
  assert.ok(messages.join(' ').includes(result.digest))
  assert.ok(!mobilePrompt('factory_full_auto_policy',forms[0]))
  const {routes}=forms[0].proposed
  assert.deepEqual(routes.filter(item=>item.provider!=='codex').map(item=>item.serviceTier),[null,null,null])
  assert.ok(routes.some(item=>item.provider==='codex' && item.serviceTier==='fast'))
  assert.ok(routes.some(item=>item.provider==='codex' && item.serviceTier==='default'))
  const other=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',other,'projects.json'),[projectId])
  await assert.rejects(command('full-auto.disable',{projectId,client:other,digest:result.digest,mobileDecision}))
  await assert.rejects(command('full-auto.disable',{projectId,digest:result.digest,mobileDecision}))
  assert.equal((await command('full-auto.status',owner)).status,'active')
  const base=git(repository,['rev-parse','HEAD'])
  git(repository,['commit','--allow-empty','-m','Advance the synthetic project base'])
  const advanced=git(repository,['rev-parse','HEAD'])
  const stale=await policy('status')
  assert.equal(stale.status,'stale')
  assert.equal(stale.policy.digest,result.digest)
  assert.equal(stale.policy.client,client)
  assert.equal(stale.policy.sha,base)
  await assert.rejects(request('Use a stale authorization'))
  const revoked=await policy('disable')
  assert.equal(revoked.status,'disabled')
  assert.equal(revoked.digest,result.digest)
  assert.equal(forms[1].currentStatus,'stale')
  assert.equal(forms[1].current.digest,result.digest)
  assert.equal(forms[1].proposed,null)
  assert.ok(!mobilePrompt('factory_full_auto_policy',forms[1]))
  git(repository,['update-ref','refs/heads/develop',base,advanced])
  assert.equal((await command('full-auto.status',owner)).status,'revoked')
  assert.deepEqual(await policy('status'),{projectId,status:'disabled',policy:null})
  await assert.rejects(policy('disable'),{code:'defaults_changed'})
  await assert.rejects(request('Use a revoked authorization after restoring the base'))
  assert.equal(forms.length,2)
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

test('MCP manages unlimited defaults and a live Full Auto service policy without starting work',async t=>{
  const {app,ctx,projectId,project,command,calls}=await fixture(t)
  const {modelStages}=await import('../src/model-policy.mjs')
  app.projects.save({...app.store.get('projects',projectId),stageModels:Object.fromEntries(modelStages.map(stage=>[stage,{serviceTier:'fast'}]))})
  const shown=[]
  ctx.ui.confirm=(_,packet)=>{shown.push(packet.details);return true}
  const call=(tool,operation,extra={})=>dispatch(ctx,'factory_'+tool,{projectId,operation,...extra})
  assert.equal((await call('token_defaults','set',{tokens:'unlimited'})).tokens,'unlimited')
  assert.equal((await command('task.limits-preview',{projectId,profile:'feature'})).limits.tokens,'unlimited')
  const policy=(op,extra)=>call('full_auto_policy',op,extra)
  assert.equal((await policy('status')).status,'disabled')
  const enabled=await policy('enable',{paths:['file.txt']})
  assert.equal(enabled.status,'enabled')
  assert.equal((await policy('status')).policy.digest,enabled.digest)
  assert.equal(shown.at(-1).proposed.digest,enabled.digest)
  assert.equal((await policy('disable')).status,'disabled')
  assert.equal((await policy('status')).status,'disabled')
  assert.equal(calls.length,0)
})
