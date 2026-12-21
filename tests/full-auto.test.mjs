import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { cpSync, readdirSync, mkdirSync, readFileSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { makeSut } from './parity-fixture.mjs'
import { application } from '../src/application.mjs'
import { grantProject } from '../src/full-auto-enrollment.mjs'
import { mobileDecisions, mobilePrompt } from '../factory/mobile-decisions.mjs'
import { clientMenu, createClient } from '../factory/client-setup.mjs'
import { Closed } from '../factory/local-dialog.mjs'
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
  const ctx={command,client,administrativeRoot:app.store.root,scope:()=>[projectId],ui:{tr:(_,en)=>en,confirm:()=>assert.fail('Unexpected local prompt')}}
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

async function batchFixture(t,confirmDialog) {
  const sut=await fixture(t)
  const {app,repository,projectId,client,share}=sut
  const second=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md'],name:'Second fixture'})
  share([projectId,second.id])
  const options={root:app.store.root,origin:'http://127.0.0.1:4338',model:app.workflows.model,
    providerReadiness:async()=>({status:'ready'}),confirmDialog}
  await app.close()
  const reopen=()=>{
    const instance=application(options)
    t.after(()=>instance.close())
    return instance
  }
  const service=reopen()
  const send=(...args)=>service.command(...args)
  const projects=[{projectId,paths:['file.txt']},{projectId:second.id,paths:['tests/']}]
  const prepare=()=>send('full-auto.batch-preview',{client,projects})
  const decision=preview=>({client,digest:preview.digest,items:preview.items.map(({projectId,policy})=>({projectId,digest:policy.digest}))})
  const enable=preview=>send('full-auto.batch-enable',decision(preview))
  return {...sut,service,send,reopen,projects,prepare,decision,enable,second}
}

test('one native batch decision persists exact v2 receipts and preserves independent revocation',async t=>{
  const dialogs=[]
  const {service,send,reopen,projects,client,projectId,second,prepare,enable,calls}=await batchFixture(t,async(label,packet,signal)=>{
    assert.ok(label.length);assert.equal(signal.aborted,false);dialogs.push(packet);return true
  })
  const listed=await send('full-auto.batch-projects',{client})
  assert.deepEqual(listed.projects.map(item=>item.id),projects.map(item=>item.projectId))
  assert.ok(listed.projects.every(item=>Object.keys(item).sort().join(',')==='id,name'))
  const peer=createClient(service.store.root,'manual')
  writeJson(join(service.store.root,'clients',peer,'projects.json'),[projectId])
  const other=await send('full-auto.preview',{client:peer,projectId,paths:['file.txt'],mode:'persistent'})
  await send('full-auto.enable',{client:peer,projectId,digest:other.digest,confirm:true})
  const individual=await send('full-auto.preview',{client,projectId,paths:['file.txt']})
  const preview=await prepare()
  assert.equal(preview.until-preview.issuedAt,300000)
  assert.deepEqual(preview.items.map(item=>item.projectId),projects.map(item=>item.projectId).sort())
  for(const {projectId,policy} of preview.items){
    assert.deepEqual(policy.paths,projects.find(item=>item.projectId===projectId).paths)
    assert.equal(policy.mode,'persistent');assert.equal(policy.expiresAt,null)
    assert.equal(policy.destination,'ready_for_manual_review');assert.equal(policy.subscriptionOnly,true)
    await assert.rejects(send('full-auto.enable',{client,projectId,digest:policy.digest,confirm:true}))
  }
  const result=await enable(preview)
  assert.deepEqual(dialogs,[preview]);assert.equal(result.digest,preview.digest)
  assert.equal(result.items.length,2);assert.equal(service.store.list('full-auto-batches').length,1)
  await assert.rejects(enable(preview));await assert.rejects(prepare())
  await assert.rejects(send('full-auto.enable',{client,projectId,digest:individual.digest,confirm:true}))
  assert.equal(calls.length,0);assert.equal(service.store.list('full-auto-runs').length,0)
  await service.close()
  const resumed=reopen(),command=(...args)=>resumed.command(...args)
  for(const {projectId,policy} of preview.items){
    const state=await command('full-auto.status',{client,projectId})
    assert.equal(state.status,'active');assert.equal(state.policy.digest,policy.digest)
    assert.deepEqual(state.policy.approval,{actor:'local_operator',digest:policy.digest,at:state.policy.approvedAt})
  }
  assert.equal((await command('full-auto.status',{projectId:second.id})).status,'active')
  const first=preview.items.find(item=>item.projectId===projectId).policy
  await command('full-auto.disable',{client,projectId,digest:first.digest})
  assert.equal((await command('full-auto.status',{client,projectId})).status,'revoked')
  assert.equal((await command('full-auto.status',{client,projectId:second.id})).status,'active')
  assert.equal((await command('full-auto.status',{client:peer,projectId})).status,'active')
  const fresh=await command('full-auto.preview',{client,projectId,paths:['file.txt'],mode:'persistent'})
  assert.equal((await command('full-auto.enable',{client,projectId,digest:fresh.digest,confirm:true})).status,'active')
  assert.equal((await command('full-auto.status',{client,projectId:second.id})).status,'active')
})

test('batch rejects malformed scopes, mobile decisions, stale previews and tampered selections before prompting',async t=>{
  let prompts=0
  const {send,projects,client,projectId,prepare,decision,enable,share}=await batchFixture(t,async()=>{prompts++;return true})
  for(const selection of [[projects[0]],[projects[0],projects[0]],Array(11).fill(projects[0]),
    [projects[0],{...projects[1],paths:['../escape']}],[projects[0],{...projects[1],paths:['AGENTS.md']}],
    [projects[0],{...projects[1],mode:'temporary'}],[projects[0],{...projects[1],paths:[]}],
    [projects[0],{...projects[1],paths:['tests/','tests/']}]]){
    await assert.rejects(send('full-auto.batch-preview',{client,projects:selection}))
  }
  const old=await prepare(),preview=await prepare(),input=decision(preview)
  await assert.rejects(enable(old))
  for(const change of [{confirm:true},{mobileDecision:{}},{digest:'wrong'},{items:[...input.items].reverse()},
    {items:[input.items[0]]},{items:[input.items[0],{...input.items[1],digest:'wrong'}]}]){
    await assert.rejects(send('full-auto.batch-enable',{...input,...change}))
  }
  share([projectId]);await assert.rejects(enable(preview));await assert.rejects(prepare())
  assert.equal(prompts,0)
  for(const item of projects)assert.equal((await send('full-auto.status',{client,projectId:item.projectId})).status,'disabled')
})

test('batch reserves the dialog and rechecks access, cancellation, expiration and shutdown',async t=>{
  let release,signal,prompts=0
  const {service,send,client,projects,projectId,share,prepare,decision,enable}=await batchFixture(t,async(_,packet,current)=>{
    prompts++;signal=current
    return new Promise(resolve=>{release=resolve})
  })
  for(const action of ['cancel','disconnect','access','expire','shutdown']){
    const preview=await prepare(),controller=new AbortController()
    const pending=send('full-auto.batch-enable',decision(preview),undefined,controller.signal)
    assert.equal(service.isIdle(),false)
    await assert.rejects(enable(preview));await assert.rejects(prepare())
    if(action==='disconnect')controller.abort()
    if(action==='access')share([projectId])
    if(action==='expire')t.mock.method(Date,'now',()=>preview.until)
    if(action==='shutdown')service.close()
    if(['disconnect','shutdown'].includes(action))assert.equal(signal.aborted,true)
    release(action!=='cancel');await assert.rejects(pending)
    if(action==='expire')t.mock.restoreAll()
    share(projects.map(item=>item.projectId))
    await assert.rejects(enable(preview))
    assert.equal(service.store.list('full-auto-batches').length,0)
  }
  assert.equal(prompts,5)
  assert.equal(service.store.list('full-auto-runs').length,0)
})

test('batch requires the native dialog and never publishes half a failed write',async t=>{
  const unavailable=await batchFixture(t)
  await assert.rejects(unavailable.enable(await unavailable.prepare()),/Native Full Auto confirmation/)
  const {service,send,client,projectId,projects,prepare,enable,reopen}=await batchFixture(t,async()=>true)
  const prior=await send('full-auto.preview',{client,projectId,paths:['file.txt'],mode:'persistent'})
  await send('full-auto.enable',{client,projectId,digest:prior.digest,confirm:true})
  await assert.rejects(prepare())
  await send('full-auto.disable',{client,projectId,digest:prior.digest})
  const preview=await prepare(),put=service.store.put.bind(service.store)
  let writes=0
  const failure=t.mock.method(service.store,'put',(collection,value)=>{
    if(collection==='full-auto-batches'){writes++;throw new Error('Synthetic write failure')}
    return put(collection,value)
  })
  await assert.rejects(enable(preview),/Synthetic write failure/)
  assert.equal(writes,1);failure.mock.restore()
  await service.close()
  const resumed=reopen()
  const current=await resumed.command('full-auto.status',{client,projectId})
  assert.equal(current.status,'revoked');assert.equal(current.policy.digest,prior.digest)
  assert.equal((await resumed.command('full-auto.status',{client,projectId:projects[1].projectId})).status,'disabled')
  const next=await resumed.command('full-auto.batch-preview',{client,projects})
  await resumed.command('full-auto.batch-enable',{client,digest:next.digest,
    items:next.items.map(({projectId,policy})=>({projectId,digest:policy.digest}))})
  const register=resumed.store.get('full-auto-batches',client)
  register.entries.pop();resumed.store.put('full-auto-batches',register)
  await assert.rejects(resumed.command('full-auto.status',{client,projectId}),/Invalid Full Auto batch/)
})

test('individual approval during the native dialog invalidates the entire batch',async t=>{
  let release
  const {send,client,projectId,second,prepare,enable}=await batchFixture(t,()=>new Promise(resolve=>{release=resolve}))
  const preview=await prepare(),pending=enable(preview)
  const individual=await send('full-auto.preview',{client,projectId,paths:['file.txt'],mode:'persistent'})
  await send('full-auto.enable',{client,projectId,digest:individual.digest,confirm:true})
  release(true);await assert.rejects(pending)
  assert.equal((await send('full-auto.status',{client,projectId})).policy.digest,individual.digest)
  assert.equal((await send('full-auto.status',{client,projectId:second.id})).status,'disabled')
})

async function enrollmentFixture(t,results=[]) {
  const sut=await fixture(t,results)
  const {app,client,command,root,repository}=sut
  const scope=()=>JSON.parse(readFileSync(join(app.store.root,'clients',client,'projects.json'),'utf8'))
  const grant=(key,pending)=>grantProject(app.store.root,client,key,pending)
  const criteria={client,parent:root,repositories:['future','another','repository'],paths:['file.txt'],providers:['codex'],
    limits:{tokens:1000000,maxAttempts:18,maxCallsPerProvider:18,maxRemediationRounds:3}}
  const local=(operation,input={})=>command('full-auto.enrollment-'+operation,{client,...input})
  const authorize=async(extra={})=>{
    const preview=await local('preview',{...criteria,...extra})
    const result=await local('enable',{digest:preview.digest,confirm:true})
    assert.equal(result.status,'active')
    await delay(5)
    return preview
  }
  const register=(name='future',parent=root)=>{
    const target=join(parent,name)
    cpSync(repository,target,{recursive:true})
    return app.projects.save({repository:target,instructionsRoot:target,instructionPaths:['AGENTS.md','.codex/skills']})
  }
  const context=(project,extra={})=>({...sut.ctx,scope,grant,
    ui:{tr:(_,en)=>en,choose:()=>project.id,confirm:()=>true},...extra})
  const select=(project,extra)=>dispatch(context(project,extra),'factory_select',{})
  const status=project=>command('full-auto.status',{client,projectId:project.id})
  const enrollTwoProjects=async()=>{
    await authorize()
    const future=register(),another=register('another')
    await select(future)
    await select(another)
    return {future,another}
  }
  return {...sut,criteria,scope,grant,local,authorize,register,context,select,status,enrollTwoProjects}
}

test('future enrollment requires one fresh local decision and never grants access',async t=>{
  const {app,client,criteria,local,scope,projectId,command,root}=await enrollmentFixture(t)
  assert.equal((await local('status')).status,'disabled')
  for(const extra of [{repositories:['*']},{repositories:['../future']},{repositories:['future','future']},
    {paths:['credentials/key']},{paths:['../file.txt']},{providers:['openai-compatible']},
    {limits:{...criteria.limits,tokens:'unlimited'}},{limits:{...criteria.limits,maxAttempts:51}},
    {mobileDecision:{}},{assistantClient:client},{unknown:true}])await assert.rejects(local('preview',{...criteria,...extra}))
  const link=join(root,'parent-link')
  symlinkSync(root,link)
  await assert.rejects(local('preview',{...criteria,parent:link}))
  const first=await local('preview',criteria)
  const second=await local('preview',{...criteria,paths:['src/']})
  await assert.rejects(local('enable',{digest:first.digest,confirm:true}))
  await assert.rejects(local('enable',{digest:second.digest,confirm:true}))
  const preview=await local('preview',criteria)
  const decision={digest:preview.digest,confirm:true}
  await assert.rejects(local('enable',{...decision,confirm:false}))
  await assert.rejects(local('enable',{...decision,mobileDecision:{}}))
  await assert.rejects(local('enable',{...decision,client:createClient(app.store.root,'manual')}))
  const clock=t.mock.method(Date,'now',()=>preview.issuedAt+300000)
  await assert.rejects(local('enable',decision))
  clock.mock.restore()
  const stale=await local('preview',criteria)
  await command('factory.provider',{provider:'claude'})
  await assert.rejects(local('enable',{digest:stale.digest,confirm:true}))
  assert.deepEqual(scope(),[projectId])
  assert.equal(app.store.list('full-auto-delegations').length,0)
  assert.equal(app.store.list('tasks').length,1)
  assert.deepEqual((await command('factory.mobile-preview',{client})).trusted,[])
})

test('only a confirmed individual share of a future registration derives a persistent policy',async t=>{
  const {app,client,project,projectId,share,scope,local,authorize,register,select,status,context,wait,calls}=await enrollmentFixture(t,success())
  share([])
  const source=await authorize()
  await select(project)
  assert.equal((await status(project)).status,'disabled')
  const future=register()
  assert.equal((await status(future)).status,'disabled')
  await assert.rejects(select(future,{ui:{tr:(_,en)=>en,choose:()=>future.id,confirm:()=>false}}))
  assert.deepEqual(scope(),[projectId])
  await select(future)
  const {policy,status:state}=await status(future)
  assert.equal(state,'active')
  assert.equal(policy.mode,'persistent')
  assert.equal(policy.enrollmentDigest,source.digest)
  assert.deepEqual(policy.approval,{actor:'full_auto_enrollment',enrollmentDigest:source.digest,digest:policy.digest,at:policy.approvedAt})
  assert.equal(calls.length,0)
  const ctx=context(future)
  const inspect=()=>dispatch(ctx,'factory_full_auto_policy',{projectId:future.id,operation:'status'})
  assert.equal((await inspect()).policy.digest,policy.digest)
  await select(future)
  assert.equal((await status(future)).policy.digest,policy.digest)
  const result=await dispatch(ctx,'factory_full_auto',{projectId:future.id,goal:'Update future fixture'})
  assert.equal(result.started,true)
  const task=await wait(result.id)
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.equal(task.plan.approval.policyDigest,policy.digest)
  const {report}=await app.command('task.prevention-report',{projectId:future.id,id:task.id})
  assert.equal(report.recurrenceCount,0)
  assert.equal(task.prevention.digest,report.digest)
  assert.equal(calls.length,success().length)
  assert.equal(app.store.events(task.id).filter(event=>event.type==='review_prevention_recorded').length,1)
  const another=register('another')
  await select(another)
  await dispatch(ctx,'factory_full_auto_policy',{projectId:future.id,operation:'disable'})
  share([projectId,another.id])
  await select(future)
  assert.equal((await status(future)).status,'revoked')
  assert.equal((await status(another)).status,'active')
  await assert.rejects(local('disable',{digest:policy.digest,confirm:true}))
  await local('disable',{digest:source.digest,confirm:true})
  assert.equal((await status(another)).status,'stale')
  await authorize()
  assert.equal((await status(another)).status,'stale')
  assert.equal((await status(another)).recovery,'new_approval')
  assert.equal(app.store.list('full-auto-delegations').length,2)
  assert.ok(scope().includes(another.id))
})

test('registration handoff survives restart while previews and revoked authority do not',async t=>{
  const {app,client,root,repository,criteria,context,authorize,scope,command}=await enrollmentFixture(t)
  const source=await authorize()
  const target=join(root,'future')
  cpSync(repository,target,{recursive:true})
  const {projectId}=await dispatch(context({}),'factory_register',{repository:target,instructionsRoot:target})
  assert.ok(scope().includes(projectId))
  const owner={client,projectId}
  const first=await command('full-auto.status',owner)
  assert.equal(first.status,'active')
  const peer=createClient(app.store.root,'manual')
  const preview=await command('full-auto.enrollment-preview',{...criteria,client:peer})
  const send=await restartEnrollment(t,app)
  await assert.rejects(send('full-auto.enrollment-enable',{client:peer,digest:preview.digest,confirm:true}))
  assert.equal((await send('full-auto.enrollment-status',{client})).status,'active')
  assert.equal((await send('full-auto.status',owner)).status,'active')
  await send('full-auto.enrollment-disable',{client,digest:source.digest,confirm:true})
  assert.equal((await send('full-auto.status',owner)).status,'stale')
  await assert.rejects(send('full-auto.start',{projectId,assistantClient:client,goal:'Revoked fixture'}))
})

test('enrollment rejects mismatches, batch shares and changes between preparation and grant',async t=>{
  const {app,client,authorize,register,select,status,grant,scope,local,command}=await enrollmentFixture(t)
  await authorize()
  const outside=register('future-copy')
  await select(outside)
  assert.equal((await status(outside)).status,'disabled')
  const batch=register('another')
  grant(batch.id)
  await select(batch)
  assert.equal((await status(batch)).status,'disabled')
  const future=register()
  const owner={client,projectId:future.id}
  let pending
  await select(future,{command:async(name,input)=>{
    const result=await command(name,input)
    if(name==='full-auto.enrollment-prepare')pending=result
    return result
  },grant:(key,prepared)=>{
    writeFileSync(join(future.repository,'AGENTS.md'),'Changed during sharing')
    return grant(key,prepared)
  }})
  assert.ok(pending?.digest)
  assert.ok(scope().includes(future.id))
  assert.equal((await status(future)).status,'disabled')
  await assert.rejects(local('complete',{...owner,digest:pending.digest}))
  assert.equal(app.store.list('full-auto-delegations').length,0)
})

for(const [label,extra] of [['provider',{providers:['claude']}],['token cap',{limits:{tokens:1000,maxAttempts:18,maxCallsPerProvider:18,maxRemediationRounds:3}}]]){
  test('enrollment preserves explicit sharing on a '+label+' mismatch',async t=>{
    const {authorize,register,select,scope,status}=await enrollmentFixture(t)
    await authorize(extra)
    const project=register()
    await select(project)
    assert.ok(scope().includes(project.id))
    assert.equal((await status(project)).status,'disabled')
  })
}

async function reopenEnrollment(t,app) {
  const root=app.store.root,model=app.workflows.model
  await app.close()
  const resumed=application({root,origin:'http://127.0.0.1:4338',model,providerReadiness:async()=>({status:'ready'})})
  t.after(()=>resumed.close())
  return resumed
}

async function restartEnrollment(t,app) {
  const resumed=await reopenEnrollment(t,app)
  return (...args)=>resumed.command(...args)
}

function shareFutureBatch(root,ctx) {
  Object.assign(ctx.ui,{folder:()=>root,choose:()=>'preview',show:()=>{},
    multi:(_,rows)=>[rows.find(row=>row[1]==='future')[0]]})
  return dispatch(ctx,'factory_register_batch',{})
}

test('a prior batch grant prevents enrollment on individual reshare after restart',async t=>{
  const {app,client,projectId,root,authorize,register,context,share,scope,select,status}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  const batch=await shareFutureBatch(root,context(future))
  assert.deepEqual(batch.projects.map(project=>project.projectId),[future.id])
  assert.ok(scope().includes(future.id))
  assert.equal((await status(future)).status,'disabled')
  share([projectId])
  const another=register('another')
  const send=await restartEnrollment(t,app)
  assert.equal((await send('full-auto.enrollment-status',{client})).status,'active')
  await select(future,{command:send})
  assert.deepEqual(scope(),[projectId,future.id])
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'disabled')
  await select(another,{command:send})
  assert.equal((await send('full-auto.status',{client,projectId:another.id})).status,'active')
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'disabled')
})

test('a single-project batch cannot complete a pending individual enrollment',async t=>{
  const {app,root,authorize,register,context,local,scope,status}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  const projectId=future.id
  const pending=await local('prepare',{projectId,repository:future.repository})
  const result=await shareFutureBatch(root,context(future))
  assert.deepEqual(result.projects.map(project=>project.projectId),[projectId])
  assert.ok(scope().includes(projectId))
  await assert.rejects(local('complete',{projectId,digest:pending.digest}))
  assert.equal((await status(future)).status,'disabled')
  assert.equal(app.store.list('full-auto-delegations').length,0)
})

test('an independent grant invalidates an individual handoff even with the same final scope',async t=>{
  const {authorize,register,local,scope,status,grant,select}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  const projectId=future.id
  const pending=await local('prepare',{projectId,repository:future.repository})
  assert.equal(grant(projectId,pending),true)
  const shared=scope()
  assert.equal(grant(projectId),false)
  assert.deepEqual(scope(),shared)
  await assert.rejects(local('complete',{projectId,digest:pending.digest}))
  await select(future)
  assert.equal((await status(future)).status,'disabled')
  const another=register('another')
  const next=await local('prepare',{projectId:another.id,repository:another.repository})
  assert.equal(grant(another.id),false)
  assert.equal(grant(another.id,next),false)
  await assert.rejects(local('complete',{projectId:another.id,digest:next.digest}))
  assert.ok(scope().includes(another.id))
  assert.equal((await status(another)).status,'disabled')
})

test('individual proof is bound to its preparation and consumed exactly once',async t=>{
  const {authorize,register,local,grant,status}=await enrollmentFixture(t)
  await authorize()
  const first=register()
  const second=register('another')
  const prepare=project=>local('prepare',{projectId:project.id,repository:project.repository})
  const pending=await prepare(first)
  const other=await prepare(second)
  assert.equal(grant(first.id,other),true)
  await assert.rejects(local('complete',{projectId:first.id,digest:pending.digest}))
  await assert.rejects(local('complete',{projectId:first.id,digest:pending.digest}))
  assert.equal((await status(first)).status,'disabled')
  assert.equal((await status(second)).status,'disabled')
})

test('a valid individual grant cannot be completed twice or transferred',async t=>{
  const {app,authorize,register,local,grant,status}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  const projectId=future.id
  const pending=await local('prepare',{projectId,repository:future.repository})
  assert.equal(grant(projectId,pending),true)
  const decision={projectId,digest:pending.digest}
  await assert.rejects(local('complete',{...decision,client:createClient(app.store.root,'manual')}))
  assert.equal((await local('complete',decision)).status,'derived')
  const original=await status(future)
  assert.equal(original.status,'active')
  await assert.rejects(local('complete',decision))
  assert.deepEqual(await status(future),original)
})

for(const failure of ['tampered','expired','restarted']){
  test('a '+failure+' individual handoff cannot derive authority',async t=>{
    const {app,client,authorize,register,local,grant,scope}=await enrollmentFixture(t)
    await authorize()
    const future=register()
    const projectId=future.id
    assert.equal((await app.command('full-auto.status',{client,projectId})).status,'disabled')
    assert.equal(app.store.list('full-auto-access-losses').length,0)
    const pending=await local('prepare',{projectId,repository:future.repository})
    assert.equal(grant(projectId,pending),true)
    if(failure==='tampered')writeJson(join(app.store.root,'clients',client,'enrollment-share.json'),'0'.repeat(64))
    const send=failure==='restarted'?await restartEnrollment(t,app):(...args)=>app.command(...args)
    const decision={client,projectId,digest:pending.digest}
    const time=Date.now()
    const clock=failure==='expired'?t.mock.method(Date,'now',()=>time+300000):null
    await assert.rejects(send('full-auto.enrollment-complete',decision))
    clock?.mock.restore()
    await assert.rejects(send('full-auto.enrollment-complete',decision))
    assert.equal((await send('full-auto.status',{client,projectId})).status,'disabled')
    assert.equal(app.store.list('full-auto-access-losses').length,0)
    assert.equal(app.store.list('full-auto-policy-checks').length,0)
    assert.ok(scope().includes(projectId))
  })
}

test('resharing records derived access loss before restoration and preserves the other pair',async t=>{
  const {app,client,projectId,enrollTwoProjects,select,share,scope,status,command}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const original=await status(future)
  assert.equal(original.status,'active')
  const peer=await status(another)
  assert.equal(peer.status,'active')
  share([projectId,another.id])
  await select(future,{grant:(key,pending)=>{
    assert.equal(app.store.list('full-auto-access-losses').length,1)
    return grantProject(app.store.root,client,key,pending)
  }})
  assert.ok(scope().includes(future.id))
  assert.equal((await status(future)).status,'stale')
  assert.equal((await status(future)).policy.digest,original.policy.digest)
  assert.deepEqual(await status(another),peer)
  const start={assistantClient:client,projectId:future.id,goal:'Reject restored access'}
  await assert.rejects(command('full-auto.start',start))
  const send=await restartEnrollment(t,app)
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'stale')
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  await assert.rejects(send('full-auto.start',start))
})

function failCollectionWrites(t,store,target) {
  const put=store.put.bind(store)
  return t.mock.method(store,'put',(collection,value)=>{
    if(collection===target)throw new Error('Synthetic persistence failure')
    return put(collection,value)
  })
}

test('an independent reshare cannot restore a derived policy when loss recording fails',async t=>{
  const {app,projectId,authorize,register,select,share,scope,status}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  await select(future)
  assert.equal((await status(future)).status,'active')
  share([projectId])
  const failure=failCollectionWrites(t,app.store,'full-auto-access-losses')
  await select(future)
  failure.mock.restore()
  assert.ok(scope().includes(future.id))
  assert.equal((await status(future)).status,'stale')
})

test('failed enrollment invalidation stays blocked through restoration and restart',async t=>{
  const {app,client,root,authorize,register,local,select,scope,status}=await enrollmentFixture(t)
  const parent=join(root,'eligible'),saved=join(root,'saved-parent')
  mkdirSync(parent)
  const source=await authorize({parent})
  const existing=register('another',parent)
  await select(existing)
  assert.equal((await status(existing)).status,'active')
  assert.equal((await local('status')).status,'active')
  renameSync(parent,saved)
  mkdirSync(parent)
  const failure=failCollectionWrites(t,app.store,'full-auto-enrollments')
  const unavailable=/Full Auto enrollment verification could not be saved/
  await assert.rejects(local('status'),unavailable)
  rmdirSync(parent)
  renameSync(saved,parent)
  await assert.rejects(local('status'),unavailable)
  failure.mock.restore()
  const future=register('future',parent)
  const send=await restartEnrollment(t,app)
  const stale=await send('full-auto.enrollment-status',{client})
  assert.equal(stale.status,'stale')
  assert.equal(stale.policy.digest,source.digest)
  assert.ok(stale.policy.invalidatedAt)
  assert.equal((await send('full-auto.status',{client,projectId:existing.id})).status,'stale')
  await select(future,{command:send})
  assert.ok(scope().includes(future.id))
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'disabled')
  await assert.rejects(send('full-auto.enrollment-disable',{client,digest:'0'.repeat(64),confirm:true}))
  assert.equal((await send('full-auto.enrollment-disable',{client,digest:source.digest,confirm:true})).status,'revoked')
})

test('observed parent replacement permanently invalidates enrollment across restoration and restart',async t=>{
  const {app,client,root,authorize,register,local,select,scope,status}=await enrollmentFixture(t)
  const parent=join(root,'eligible'),saved=join(root,'saved-parent')
  mkdirSync(parent)
  const source=await authorize({parent})
  assert.equal((await local('status')).status,'active')
  renameSync(parent,saved)
  mkdirSync(parent)
  assert.equal((await local('status')).status,'stale')
  rmdirSync(parent)
  renameSync(saved,parent)
  assert.equal((await local('status')).status,'stale')
  const future=register('future',parent)
  await select(future)
  assert.ok(scope().includes(future.id))
  assert.equal((await status(future)).status,'disabled')
  const send=await restartEnrollment(t,app)
  const inspect=()=>send('full-auto.enrollment-status',{client})
  assert.equal((await inspect()).status,'stale')
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'disabled')
  await assert.rejects(send('full-auto.enrollment-disable',{client,digest:'0'.repeat(64),confirm:true}))
  assert.equal((await inspect()).status,'stale')
  await send('full-auto.enrollment-disable',{client,digest:source.digest,confirm:true})
  assert.equal((await inspect()).status,'revoked')
})

test('valid mobile trust cannot inspect, preview, enable or revoke local enrollment',async t=>{
  const {client,projectId,command,criteria,local,scope}=await enrollmentFixture(t)
  const trust=await command('factory.mobile-preview',{client,selected:[projectId]})
  const granted=await command('factory.mobile-apply',{client,selected:[projectId],digest:trust.digest,confirm:true})
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),
    elicitInput:async()=>({action:'accept',content:{authorize:true,next:true}})})
  mobile.sync(projectId,granted)
  const mobileDecision=mobile.authorization(client,projectId)
  assert.ok(mobileDecision)
  const manual=await command('full-auto.preview',{client,projectId,paths:['file.txt'],mobileDecision})
  assert.equal(manual.projectId,projectId)
  const localOnly=/Enrollment requires a local operator decision/
  await assert.rejects(local('status',{mobileDecision}),localOnly)
  const preview=await local('preview',criteria)
  await assert.rejects(local('preview',{...criteria,mobileDecision}),localOnly)
  const decision={digest:preview.digest,confirm:true}
  await assert.rejects(local('enable',{...decision,mobileDecision}),localOnly)
  assert.equal((await local('status')).status,'disabled')
  assert.equal((await local('enable',decision)).status,'active')
  await assert.rejects(local('disable',{...decision,mobileDecision}),localOnly)
  assert.equal((await local('status')).status,'active')
  assert.equal((await local('disable',decision)).status,'revoked')
  assert.deepEqual(scope(),[projectId])
})

test('a serialized source approval invalidates enrollment through restoration and restart',async t=>{
  const {app,client,authorize,register,select,status,local,command,calls}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  await select(future)
  assert.equal((await status(future)).status,'active')
  const {policy}=await local('status')
  app.store.put('full-auto-enrollments',{...policy,approval:JSON.stringify(policy.approval)})
  const stale=await local('status')
  assert.equal(stale.status,'stale')
  assert.ok(stale.policy.invalidatedAt)
  const start={assistantClient:client,projectId:future.id,goal:'Reject serialized source approval'}
  await assert.rejects(command('full-auto.start',start))
  app.store.put('full-auto-enrollments',{...stale.policy,approval:policy.approval})
  assert.equal((await local('status')).status,'stale')
  const send=await restartEnrollment(t,app)
  assert.equal((await send('full-auto.enrollment-status',{client})).status,'stale')
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'stale')
  await assert.rejects(send('full-auto.start',start))
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

function tamperReceiptEnrollmentDigest(store,policy) {
  store.put('full-auto-delegations',{...policy,approval:{...policy.approval,enrollmentDigest:'0'.repeat(64)}})
}

test('a changed enrollment receipt cannot authorize a policy or pass MCP validation',async t=>{
  const {app,authorize,register,select,status,context}=await enrollmentFixture(t)
  await authorize()
  const project=register()
  await select(project)
  const {policy}=await status(project)
  tamperReceiptEnrollmentDigest(app.store,policy)
  assert.equal((await status(project)).status,'stale')
  await assert.rejects(dispatch(context(project),'factory_full_auto_policy',{projectId:project.id,operation:'status'}))
  app.store.put('full-auto-delegations',policy)
  assert.equal((await status(project)).status,'stale')
})

async function enablePersistentManualPolicy(command,owner) {
  const preview=await command('full-auto.preview',{...owner,mode:'persistent',paths:['file.txt']})
  const manual=await command('full-auto.enable',{...owner,digest:preview.digest,confirm:true})
  assert.equal(manual.status,'active')
  return manual
}

const enrollmentFields=['enrollmentDigest','repositoryIdentity']
// Receipt, approval and top-level digest, in order. A is original, B is the peer, - is absent.
const claimValues=['A','B','-']
const incompleteClaims=claimValues.flatMap(receipt=>claimValues.flatMap(approval=>
  claimValues.map(hash=>receipt+approval+hash)))
const replaceWithPeer=(_,peer)=>peer
const damagedOwners=[
  {damage:'missing projectId',claims:'BBA',missing:['projectId']},
  {damage:'missing client',claims:'BBA',missing:['client']},
  {damage:'missing id and projectId',claims:'B--',missing:['id','projectId',...enrollmentFields]},
  {damage:'missing owner and claim digests',claims:'---',missing:['projectId','client',...enrollmentFields]},
  {damage:'inconsistent projectId',claims:'BAB',replace:(record,peer)=>({...record,projectId:peer.projectId})},
  {damage:'inconsistent client',claims:'B-A',missing:['repositoryIdentity'],
    replace:(record,_,root)=>({...record,client:createClient(root,'manual')})},
  {damage:'peer id without client',claims:'BBA',missing:['client','enrollmentDigest'],
    replace:(record,peer)=>({...record,id:peer.id})},
  {damage:'peer owner with incomplete body',claims:'B--',missing:enrollmentFields,
    replace:(record,peer)=>({...record,id:peer.id,projectId:peer.projectId})},
  {damage:'peer packet and matching foreign receipt digest',claims:'BBB',replace:replaceWithPeer},
  {damage:'peer packet without receipt digest',claims:'-AA',replace:replaceWithPeer},
  {damage:'peer packet with wrong receipt id',receiptPatch:{id:'wrong'},replace:replaceWithPeer},
  {damage:'peer packet with wrong receipt id and matching foreign digest',claims:'BAA',
    receiptPatch:{id:'wrong'},replace:replaceWithPeer}
]
function grantRevisionPath(store,client,projectId){
  return join(store.root,'clients',client,'project-'+digest([client,projectId])+'.json')
}

function recomputePolicyDigest(record){
  const {id,approvedAt,approval,digest:hash,revokedAt,...body}=record
  record.digest=digest(body)
}

const receiptCases=[
  {damage:'missing policy with intact receipt',fallback:'missing'},
  {damage:'missing policy with copied receipt digest and matching revision',fallback:'missing',claims:'BAA',ambiguous:true},
  {damage:'missing policy with peer grant revision',fallback:'missing',claims:'BAA',peerRevision:true,ambiguous:true},
  {damage:'legacy fallback with peer grant revision',fallback:'legacy',claims:'BAA',peerRevision:true,ambiguous:true},
  {damage:'foreign policy with peer grant revision',invalidOwner:true,replace:replaceWithPeer,peerRevision:true,ambiguous:true},
  {damage:'missing policy without receipt revision',fallback:'missing',receiptPatch:{grantRevision:undefined},ambiguous:true},
  {damage:'missing policy with null receipt revision',fallback:'missing',receiptPatch:{grantRevision:null},ambiguous:true},
  ...['missing','invalid','unreadable','divergent'].map(revisionDamage=>({
    damage:'missing policy with '+revisionDamage+' independent revision',fallback:'missing',revisionDamage,ambiguous:true
  })),
  {damage:'missing sha with recomputed digest',missing:['sha'],claims:'A-A',recompute:true,ambiguous:true},
  {damage:'missing nonce with recomputed digest',missing:['nonce'],claims:'A-A',recompute:true,ambiguous:true},
  {damage:'changed nonce with recomputed digest',claims:'A-A',recompute:true,ambiguous:true},
  {damage:'changed sha with recomputed digest',claims:'A-A',recompute:true,ambiguous:true},
  {damage:'missing policy without receipt digest',fallback:'missing',claims:'-AA',ambiguous:true},
  {damage:'missing policy with invalid receipt digest',fallback:'missing',receiptPatch:{policyDigest:'invalid'},ambiguous:true},
  {damage:'missing policy without receipt id',fallback:'missing',claims:'BAA',receiptPatch:{id:undefined},ambiguous:true},
  {damage:'missing policy with only a copied digest',fallback:'missing',claims:'BAA',ambiguous:true,
    receiptPatch:{enrollmentDigest:undefined,approvedAt:undefined,grantRevision:undefined}},
  {damage:'missing policy with only grant revision',fallback:'missing',claims:'-AA',ambiguous:true,
    receiptPatch:{id:undefined,enrollmentDigest:undefined,approvedAt:undefined}},
  {damage:'legacy fallback with only approval time',fallback:'legacy',claims:'-AA',ambiguous:true,
    receiptPatch:{id:undefined,enrollmentDigest:undefined,grantRevision:undefined}},
  {damage:'unmarked policy with incomplete receipt',claims:'---',missing:enrollmentFields,receiptPatch:{id:undefined},ambiguous:true},
  {damage:'intact policy without receipt id or digest',claims:'-AA',receiptPatch:{id:undefined}}
]
for(const {damage,claims='AAA',missing=[],ambiguous=false,interrupted=false,invalidOwner=false,replace,
  fallback,receiptPatch,peerRevision=false,revisionDamage,recompute=false} of [
  {damage:'enrollmentDigest',missing:['enrollmentDigest'],ambiguous:true},
  {damage:'enrollment fields',claims:'A-A',missing:enrollmentFields,ambiguous:true,interrupted:true},
  {damage:'digest',claims:'AA-'},{damage:'digest',claims:'AA-',interrupted:true},
  {damage:'multiple fields',claims:'A--',missing:[...enrollmentFields,'approvedAt','version'],ambiguous:true,interrupted:true},
  {damage:'conflicting digest',claims:'AAB'},{damage:'conflicting digest',claims:'A-B',interrupted:true},
  {damage:'expired',ambiguous:true},
  {damage:'receipt digest',claims:'BAA'},{damage:'receipt digest',claims:'BA-',interrupted:true},
  {damage:'receipt digest without approval',claims:'B-A'},
  {damage:'ambiguous digests without digest and approval',claims:'B--',ambiguous:true},
  {damage:'ambiguous digests without digest and approval',claims:'B--',ambiguous:true,interrupted:true},
  {damage:'ambiguous digests with tied witnesses',claims:'BAB',ambiguous:true},
  {damage:'ambiguous digests with copied claims and no approval',claims:'B-B',ambiguous:true},
  {damage:'ambiguous digests with copied claims and no approval',claims:'B-B',ambiguous:true,interrupted:true},
  {damage:'ambiguous digests with copied claims including approval',claims:'BBB',ambiguous:true},
  ...incompleteClaims.flatMap(claims=>[false,true].map(interrupted=>({
    damage:'incomplete body '+claims,claims,missing:['repositoryIdentity'],ambiguous:true,interrupted
  }))),
  ...damagedOwners.flatMap(item=>[false,true].map(interrupted=>({
    ...item,invalidOwner:true,ambiguous:true,interrupted
  }))),
  ...receiptCases.flatMap(item=>[false,true].map(interrupted=>({...item,interrupted}))),
  {damage:'serialized approval'}
]){
  test('derived policy damage stays blocked: '+damage+(interrupted?' after a failed loss write':''),async t=>{
    const {app,client,project,enrollTwoProjects,status,command,context,calls}=await enrollmentFixture(t)
    const manualOwner={client,projectId:project.id}
    const manual=await enablePersistentManualPolicy(command,manualOwner)
    const {future,another}=await enrollTwoProjects()
    const original=await status(future),peer=await status(another)
    assert.equal(original.status,'active')
    assert.equal(peer.status,'active')
    const {policy}=original
    const owner={client,projectId:future.id}
    const start={assistantClient:client,projectId:future.id,goal:'Reject restored incomplete policy'}
    const [recorded,approved,top]=claims
    const key=digest([future.id,client,ambiguous?null:policy.digest])
    const attempts='full-auto-enrollment-attempts'
    const receipt=app.store.get(attempts,policy.id)
    const revisionPath=grantRevisionPath(app.store,client,future.id)
    const otherReceipt=app.store.get(attempts,peer.policy.id)
    assert.notEqual(receipt.grantRevision,otherReceipt.grantRevision)
    if(revisionDamage==='missing')unlinkSync(revisionPath)
    if(revisionDamage==='invalid')writeJson(revisionPath,'invalid')
    if(revisionDamage==='unreadable')writeFileSync(revisionPath,'{')
    if(revisionDamage==='divergent')writeJson(revisionPath,otherReceipt.grantRevision)
    const receiptChanged=recorded!=='A'||receiptPatch!==undefined||peerRevision
    if(receiptChanged){
      const damaged={...receipt}
      if(peerRevision)damaged.grantRevision=otherReceipt.grantRevision
      if(recorded==='-')delete damaged.policyDigest
      else if(recorded==='B')damaged.policyDigest=peer.policy.digest
      if(receiptPatch)writeJson(app.store.path(attempts,policy.id),{...damaged,...receiptPatch})
      else app.store.put(attempts,damaged)
    }
    const incomplete={...policy}
    for(const field of missing)delete incomplete[field]
    if(approved==='-')delete incomplete.approval
    else if(approved==='B')incomplete.approval={...policy.approval,digest:peer.policy.digest}
    if(top==='-')delete incomplete.digest
    else if(top==='B')incomplete.digest=peer.policy.digest
    if(damage==='expired')incomplete.expiresAt=new Date(0).toISOString()
    else if(damage==='serialized approval')incomplete.approval=JSON.stringify(policy.approval)
    if(recompute){
      if(damage==='changed nonce with recomputed digest')incomplete.nonce=peer.policy.nonce
      if(damage==='changed sha with recomputed digest')incomplete.sha='0'.repeat(40)
      recomputePolicyDigest(incomplete)
      assert.notEqual(incomplete.digest,policy.digest)
      assert.equal(incomplete.approval,undefined)
    }
    const legacy=fallback==='legacy'?legacyPolicy(policy):null
    if(fallback){
      unlinkSync(app.store.path('full-auto-delegations',policy.id))
      if(legacy)app.store.put('full-auto-policies',legacy)
    }else if(invalidOwner){
      // Keep the requested storage slot even when the record's own id changes.
      const record=replace?replace(incomplete,peer.policy,app.store.root):incomplete
      writeJson(app.store.path('full-auto-delegations',policy.id),record)
    }else app.store.put('full-auto-delegations',incomplete)
    const failure=interrupted?failCollectionWrites(t,app.store,'full-auto-access-losses'):null
    const unavailable=/Full Auto policy verification could not be saved/
    if(interrupted){
      await assert.rejects(status(future),unavailable)
      assert.equal(app.store.get('full-auto-policy-checks',key).id,key)
      assert.equal(app.store.list('full-auto-access-losses').length,0)
    }else{
      if(invalidOwner)await assert.rejects(status(future),/Full Auto policy identity changed/)
      else if(fallback==='missing')assert.deepEqual(await status(future),{status:'disabled',policy:null})
      else if(legacy)assert.deepEqual(await status(future),{status:'stale',policy:legacy})
      else assert.equal((await status(future)).status,damage==='expired'?'expired':'stale')
      assert.equal(app.store.get('full-auto-access-losses',key).id,key)
      if(damage==='serialized approval'){
        await assert.rejects(dispatch(context(future),'factory_full_auto_policy',{projectId:future.id,operation:'status'}))
      }
      await assert.rejects(command('full-auto.start',start))
    }
    const assertNoLossOrCheck=policyDigest=>{
      const wrongKey=digest([future.id,client,policyDigest])
      for(const collection of ['full-auto-access-losses','full-auto-policy-checks']){
        assert.equal(app.store.list(collection).some(item=>item.id===wrongKey),false)
      }
    }
    if(ambiguous)assertNoLossOrCheck(peer.policy.digest)
    if(recompute)assertNoLossOrCheck(incomplete.digest)
    if(revisionDamage)writeJson(revisionPath,receipt.grantRevision)
    app.store.put('full-auto-delegations',policy)
    if(receiptChanged)app.store.put(attempts,receipt)
    if(interrupted){
      await assert.rejects(status(future),unavailable)
      await assert.rejects(command('full-auto.start',start),unavailable)
    }else{
      assert.equal((await status(future)).status,'stale')
      await assert.rejects(command('full-auto.start',start))
    }
    assert.deepEqual(await status(project),manual)
    assert.deepEqual(await status(another),peer)
    failure?.mock.restore()
    const send=await restartEnrollment(t,app)
    await assert.rejects(send('full-auto.start',start))
    const stale=await send('full-auto.status',owner)
    assert.equal(stale.status,'stale')
    assert.equal(stale.policy.digest,policy.digest)
    assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[key])
    assert.equal(app.store.list('full-auto-policy-checks').length,0)
    if(ambiguous){
      const replacement=await enablePersistentManualPolicy(send,owner)
      assert.deepEqual(await send('full-auto.status',owner),replacement)
      assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[key])
    }
    assert.deepEqual(await send('full-auto.status',manualOwner),manual)
    assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
    assert.equal((await send('full-auto.enrollment-status',{client})).status,'active')
    assert.equal(app.store.list('full-auto-runs').length,0)
    assert.equal(calls.length,0)
  })
}

test('a receipt alone cannot establish a policy digest after restart',async t=>{
  const {app,client,enrollTwoProjects,status,calls}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const {policy}=await status(future),peer=await status(another)
  const owner={client,projectId:future.id}
  const attempts='full-auto-enrollment-attempts'
  const receipt=app.store.get(attempts,policy.id)
  unlinkSync(app.store.path('full-auto-delegations',policy.id))
  app.store.put(attempts,{...receipt,policyDigest:peer.policy.digest})
  const send=await restartEnrollment(t,app)
  assert.deepEqual(await send('full-auto.status',owner),{status:'disabled',policy:null})
  assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[digest([future.id,client,null])])
  app.store.put(attempts,receipt)
  app.store.put('full-auto-delegations',policy)
  assert.equal((await send('full-auto.status',owner)).status,'stale')
  await assert.rejects(send('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Reject restored receipt'}))
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

test('canonical reconstruction rejects an incomplete body even when all copied claims agree',async t=>{
  const {app,client,enrollTwoProjects,status,calls}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const {policy}=await status(future),peer=await status(another)
  const attempts='full-auto-enrollment-attempts'
  const receipt=app.store.get(attempts,policy.id)
  const incomplete={...policy}
  delete incomplete.sha
  recomputePolicyDigest(incomplete)
  incomplete.approval={...policy.approval,digest:incomplete.digest}
  app.store.put('full-auto-delegations',incomplete)
  app.store.put(attempts,{...receipt,policyDigest:incomplete.digest})
  const send=await restartEnrollment(t,app)
  const owner={client,projectId:future.id}
  assert.equal((await send('full-auto.status',owner)).status,'stale')
  assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[digest([future.id,client,null])])
  app.store.put(attempts,receipt)
  app.store.put('full-auto-delegations',policy)
  assert.equal((await send('full-auto.status',owner)).status,'stale')
  await assert.rejects(send('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Reject restored body'}))
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

const disputedClaims=['receipt','approval','top-level digest','missing top-level digest']
for(const [field,claims] of Object.entries({
  nonce:[...disputedClaims,'invalid approval structure'],
  issuedAt:[...disputedClaims,'approval before issue time'],
  receipt:['unreadable enrollment receipt']
})){
  for(const claim of claims){
    const scenario=field==='receipt'?claim:`changed ${field} with ${claim}`
    for(const interrupted of [false,true]){
      test(`first read after restart quarantines ${scenario}${interrupted?' after a failed loss write':''}`,async t=>{
        const {app,client,project,authorize,register,select,status,command,calls}=await enrollmentFixture(t)
        const manualOwner={client,projectId:project.id}
        const manual=await enablePersistentManualPolicy(command,manualOwner)
        await authorize()
        const future=register(),another=register('another')
        // Leave room for an earlier issue time that still follows project registration.
        await delay(5)
        await select(future)
        await select(another)
        const original=await status(future),peer=await status(another)
        assert.equal(original.status,'active')
        assert.equal(peer.status,'active')
        const {policy}=original
        const owner={client,projectId:future.id}
        const peerOwner={client,projectId:another.id}
        const start={assistantClient:client,projectId:future.id,goal:'Reject a restored derived policy'}
        const attempts='full-auto-enrollment-attempts'
        const policies='full-auto-delegations'
        const losses='full-auto-access-losses'
        const checks='full-auto-policy-checks'
        const receipt=app.store.get(attempts,policy.id)
        if(field==='receipt'){
          writeFileSync(app.store.path(attempts,policy.id),'{')
        }else{
          const damaged={...policy}
          if(field==='nonce')damaged.nonce=peer.policy.nonce
          else if(claim==='approval before issue time'){
            damaged.issuedAt=Date.parse(policy.approvedAt)+1
            await delay(Math.max(1,damaged.issuedAt-Date.now()+1))
            assert.ok(damaged.issuedAt<=Date.now())
          }else{
            damaged.issuedAt=policy.issuedAt-1
            assert.ok(damaged.issuedAt>=Date.parse(future.createdAt))
          }
          recomputePolicyDigest(damaged)
          const recalculated=damaged.digest
          assert.notEqual(recalculated,policy.digest)
          if(claim!=='approval')damaged.approval={...policy.approval,digest:recalculated}
          if(claim==='invalid approval structure')damaged.approval.extra=true
          if(claim==='top-level digest')damaged.digest=policy.digest
          if(claim==='missing top-level digest')delete damaged.digest
          app.store.put(policies,damaged)
          app.store.put(attempts,{...receipt,policyDigest:claim==='receipt'?policy.digest:recalculated})
        }

        const resumed=await reopenEnrollment(t,app)
        const {store}=resumed
        const failure=interrupted?failCollectionWrites(t,store,losses):null
        const unavailable=/Full Auto policy verification could not be saved/
        const key=digest([future.id,client,null])
        const ids=collection=>store.list(collection).map(item=>item.id)
        if(interrupted)await assert.rejects(resumed.command('full-auto.status',owner),unavailable)
        else assert.equal((await resumed.command('full-auto.status',owner)).status,'stale')
        assert.deepEqual(ids(losses),interrupted?[]:[key])
        assert.deepEqual(ids(checks),interrupted?[key]:[])

        if(field!=='receipt')store.put(policies,policy)
        store.put(attempts,receipt)
        if(interrupted){
          await assert.rejects(resumed.command('full-auto.status',owner),unavailable)
          await assert.rejects(resumed.command('full-auto.start',start),unavailable)
          failure.mock.restore()
        }else{
          assert.equal((await resumed.command('full-auto.status',owner)).status,'stale')
          await assert.rejects(resumed.command('full-auto.start',start))
        }
        assert.deepEqual(ids(losses),interrupted?[]:[key])
        assert.deepEqual(ids(checks),interrupted?[key]:[])

        const send=await restartEnrollment(t,resumed)
        await assert.rejects(send('full-auto.start',start))
        assert.deepEqual(ids(losses),[key])
        assert.deepEqual(ids(checks),[])
        assert.deepEqual(await send('full-auto.status',owner),{...original,status:'stale',recovery:'new_approval'})
        assert.deepEqual(await send('full-auto.status',peerOwner),peer)
        assert.deepEqual(await send('full-auto.status',manualOwner),manual)
        assert.equal((await send('full-auto.enrollment-status',{client})).status,'active')

        const replacement=await enablePersistentManualPolicy(send,owner)
        assert.deepEqual(await send('full-auto.status',owner),replacement)
        assert.deepEqual(ids(losses),[key])
        assert.deepEqual(ids(checks),[])
        assert.deepEqual(ids('full-auto-runs'),[])
        assert.equal(calls.length,0)
      })
    }
  }
}

test('paired legacy revision absence preserves verified derived identity',async t=>{
  const {app,client,enrollTwoProjects,status,calls}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const original=await status(future),peer=await status(another)
  const {policy}=original
  const attempts='full-auto-enrollment-attempts'
  const receipt=app.store.get(attempts,policy.id)
  delete receipt.grantRevision
  app.store.put(attempts,receipt)
  unlinkSync(grantRevisionPath(app.store,client,future.id))
  const send=await restartEnrollment(t,app)
  const owner={client,projectId:future.id}
  assert.deepEqual(await send('full-auto.status',owner),original)
  unlinkSync(app.store.path('full-auto-delegations',policy.id))
  assert.deepEqual(await send('full-auto.status',owner),{status:'disabled',policy:null})
  assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[digest([future.id,client,policy.digest])])
  app.store.put('full-auto-delegations',policy)
  assert.equal((await send('full-auto.status',owner)).status,'stale')
  await assert.rejects(send('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Reject restored legacy derivation'}))
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

test('an invalid stored pair blocks the original on first start without invalidating its peer',async t=>{
  const {app,client,enrollTwoProjects,status,command,calls}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const {policy}=await status(future),peer=await status(another)
  const start={assistantClient:client,projectId:future.id,goal:'Reject a substituted policy'}
  const path=app.store.path('full-auto-delegations',policy.id)
  writeJson(path,peer.policy)
  await assert.rejects(command('full-auto.start',start),/policy identity changed/)
  writeJson(path,policy)
  const send=await restartEnrollment(t,app)
  await assert.rejects(send('full-auto.start',start))
  assert.equal((await send('full-auto.status',{client,projectId:future.id})).status,'stale')
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[digest([future.id,client,policy.digest])])
  assert.equal(calls.length,0)
})

test('a manual replacement remains independent of old and conflicting enrollment receipts',async t=>{
  const {app,client,enrollTwoProjects,status,command}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const {policy}=await status(future),peer=await status(another)
  const owner={client,projectId:future.id}
  const attempts='full-auto-enrollment-attempts'
  const receipt=app.store.get(attempts,policy.id)
  await command('full-auto.disable',{...owner,digest:policy.digest})
  const manual=await enablePersistentManualPolicy(command,owner)
  const serialized={...manual.policy,approval:JSON.stringify(manual.policy.approval)}
  app.store.put('full-auto-delegations',serialized)
  assert.equal((await status(future)).status,'stale')
  await assert.rejects(command('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Reject serialized manual approval'}))
  app.store.put('full-auto-delegations',manual.policy)
  assert.deepEqual(await status(future),manual)
  writeJson(app.store.path(attempts,policy.id),{...receipt,id:undefined,policyDigest:undefined})
  assert.deepEqual(await status(future),manual)
  app.store.put(attempts,{...receipt,policyDigest:manual.policy.digest})
  assert.equal((await status(future)).status,'stale')
  await assert.rejects(command('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Reject conflicting receipt'}))
  app.store.put(attempts,receipt)
  const send=await restartEnrollment(t,app)
  assert.deepEqual(await send('full-auto.status',owner),manual)
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
})

test('failed derived invalidation survives receipt restoration and restart without affecting another pair',async t=>{
  const {app,client,enrollTwoProjects,status,local,command,calls}=await enrollmentFixture(t)
  const {future,another}=await enrollTwoProjects()
  const original=await status(future),peer=await status(another)
  assert.equal(original.status,'active')
  assert.equal(peer.status,'active')
  const {policy}=original
  const owner={client,projectId:future.id}
  const start={assistantClient:client,projectId:future.id,goal:'Reject restored enrollment receipt'}
  tamperReceiptEnrollmentDigest(app.store,policy)
  const failure=failCollectionWrites(t,app.store,'full-auto-access-losses')
  const unavailable=/Full Auto policy verification could not be saved/
  await assert.rejects(status(future),unavailable)
  assert.equal(app.store.list('full-auto-access-losses').length,0)
  app.store.put('full-auto-delegations',policy)
  await assert.rejects(status(future),unavailable)
  await assert.rejects(command('full-auto.start',start),unavailable)
  assert.deepEqual(await status(another),peer)
  assert.equal((await local('status')).status,'active')
  failure.mock.restore()
  const send=await restartEnrollment(t,app)
  const stale=await send('full-auto.status',owner)
  assert.equal(stale.status,'stale')
  assert.equal(stale.policy.digest,policy.digest)
  await assert.rejects(send('full-auto.start',start))
  assert.deepEqual(await send('full-auto.status',{client,projectId:another.id}),peer)
  assert.equal((await send('full-auto.enrollment-status',{client})).status,'active')
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
  const replacement=await send('full-auto.preview',{...owner,paths:['file.txt'],mode:'persistent'})
  assert.notEqual(replacement.digest,policy.digest)
  await assert.rejects(send('full-auto.enable',{...owner,digest:policy.digest,confirm:true}))
  const enabled=await send('full-auto.enable',{...owner,digest:replacement.digest,confirm:true})
  assert.equal(enabled.status,'active')
  assert.equal(enabled.policy.digest,replacement.digest)
})

test('an interrupted derived check blocks the first start after restart',async t=>{
  const {app,client,authorize,register,select,status,calls}=await enrollmentFixture(t)
  await authorize()
  const project=register()
  await select(project)
  const {policy}=await status(project)
  const projectId=project.id
  const key=digest([projectId,client,policy.digest])
  // Simulate a service interruption after the check was saved and before verification finished.
  app.store.put('full-auto-policy-checks',{id:key})
  const send=await restartEnrollment(t,app)
  await assert.rejects(send('full-auto.start',{assistantClient:client,projectId,goal:'Reject interrupted verification'}),
    /Full Auto policy verification was interrupted/)
  assert.equal((await send('full-auto.status',{client,projectId})).status,'stale')
  assert.equal(app.store.get('full-auto-access-losses',key).id,key)
  assert.equal(app.store.list('full-auto-policy-checks').length,0)
  assert.equal(app.store.list('full-auto-runs').length,0)
  assert.equal(calls.length,0)
})

test('derived verification requires writable check storage before accepting authority',async t=>{
  const {app,client,authorize,register,select,status,command,enable,project}=await enrollmentFixture(t)
  const manual=await enable()
  await authorize()
  const future=register()
  await select(future)
  const original=await status(future)
  assert.equal(original.status,'active')
  const failure=failCollectionWrites(t,app.store,'full-auto-policy-checks')
  const unavailable=/Full Auto policy verification could not be saved/
  await assert.rejects(status(future),unavailable)
  await assert.rejects(command('full-auto.start',{assistantClient:client,projectId:future.id,goal:'Require durable verification'}),unavailable)
  assert.equal((await status(project)).policy.digest,manual.digest)
  assert.equal((await status(project)).status,'active')
  assert.equal(app.store.list('full-auto-runs').length,0)
  failure.mock.restore()
  assert.deepEqual(await status(future),original)
})

test('revoking enrollment during a model call prevents plan approval and preserves manual policies',async t=>{
  const {app,authorize,register,select,context,local,calls,wait,enable,status,project}=await enrollmentFixture(t,success())
  const manual=await enable()
  const source=await authorize()
  const future=register()
  await select(future)
  const run=app.workflows.model.run.bind(app.workflows.model)
  app.workflows.model.run=async input=>{
    const response=await run(input)
    await local('disable',{digest:source.digest,confirm:true})
    return response
  }
  const result=await dispatch(context(future),'factory_full_auto',{projectId:future.id,goal:'Revoke during planning'})
  const task=await wait(result.id)
  assert.equal(calls.length,1)
  assert.ok(!task.plan?.approval)
  assert.equal(task.proposalIds.length,0)
  assert.equal((await status(project)).policy.digest,manual.digest)
  assert.equal((await status(project)).status,'active')
  assert.equal((await status(future)).status,'stale')
})

for(const english of [false,true])test('native enrollment confirmation and revocation '+english,async t=>{
  const {app,client,root,command,scope,local,projectId}=await enrollmentFixture(t)
  let action='enable',approve=false,displayed
  const ui={tr:(pt,en)=>english?en:pt,folder:()=>root,info:()=>{},show:value=>{displayed=value},
    choose:(_,rows)=>rows.some(([id])=>id===client)?client:rows.some(([id])=>id==='enrollment')?'enrollment':action,
    multi:()=>['codex'],entry:(label,value)=>value || (label.includes('Nomes') || label.includes('names')?'future':'file.txt'),
    confirm:(label,packet)=>{
      if(action==='enable'){
        assert.match(label,english?/persistent Full Auto/:/Full Auto persistente/)
        assert.equal(packet.client,client)
        assert.deepEqual(packet.repositories,['future'])
        assert.ok(packet.digest)
      }else assert.equal(packet.policy.digest,displayed.policy.digest)
      return approve
    }}
  const menu=()=>clientMenu(app.store.root,ui,false,command)
  await menu()
  assert.equal((await local('status')).status,'disabled')
  approve=true
  await menu()
  action='status'
  await menu()
  assert.equal(displayed.status,'active')
  action='disable'
  await menu()
  assert.equal((await local('status')).status,'revoked')
  assert.deepEqual(scope(),[projectId])
})

test('Full Auto is opt-in and binds the exact local policy to one administrative client',async t=>{
  const {app,projectId,client,command,ctx,request,preview,enable,disable,share}=await fixture(t)
  assert.equal((await command('full-auto.status',{projectId})).status,'disabled')
  assert.deepEqual(Object.keys(tools.find(tool=>tool.name==='factory_full_auto').inputSchema.properties),['projectId','goal','guidePaths'])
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

function legacyPolicy(packet){
  const legacy={...packet,version:1}
  for(const field of ['id','mode','issuedAt','digest','approval','approvedAt',...enrollmentFields])delete legacy[field]
  const hash=digest(legacy),at=new Date().toISOString()
  return {id:packet.projectId,...legacy,digest:hash,approvedAt:at,approval:{actor:'local_operator',digest:hash,at}}
}

test('legacy policy evidence cannot confer persistent authority or revive an expired preview',async t=>{
  const {app,projectId,client,command,request,preview}=await fixture(t)
  const owner={projectId,client}
  const packet=await preview()
  const {digest:old}=packet
  const record=legacyPolicy(packet),at=record.approvedAt
  app.store.put('full-auto-policies',record)
  const key=digest([projectId,client])
  app.store.put('full-auto-enrollment-attempts',{id:key,policyDigest:packet.digest,enrollmentDigest:'a'.repeat(64),approvedAt:at})
  assert.deepEqual(await command('full-auto.status',owner),{status:'stale',policy:record})
  // A legacy fallback and an isolated receipt cannot corroborate the preview's digest.
  assert.deepEqual(app.store.list('full-auto-access-losses').map(item=>item.id),[digest([projectId,client,null])])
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
  for(const change of [{approval:{...policy.approval,at:'invalid'}},{approval:JSON.stringify(policy.approval)},
    {approval:null},{approval:[]},{mode:'temporary'},{version:1},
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
  for(const id of [outside.id,question.id]) {
    assert.equal((await command('task.prevention-report',{projectId,id})).report,null)
  }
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

test('batch inventory rejects a serialized approval before exposing the receipt',async t=>{
  const {service,send,client,prepare,enable}=await batchFixture(t,async()=>true)
  await enable(await prepare())
  const key='full-auto-batches'
  const record=service.store.get(key,client)
  const {policy}=record.entries[0]
  policy.approval=JSON.stringify(policy.approval)
  record.checksum=digest([client,record.version,record.entries])
  service.store.put(key,record)
  await assert.rejects(send('full-auto.status',{client,projectId:policy.projectId}),/Invalid Full Auto batch policy/)
})

test('a new locally approved batch supersedes an older enrollment receipt for the same pair',async t=>{
  const {service,send,client,projectId,prepare,enable}=await batchFixture(t,async()=>true)
  const id=digest([projectId,client])
  service.store.put('full-auto-enrollment-attempts',{id,policyDigest:digest('previous enrollment')})
  const preview=await prepare()
  await enable(preview)
  const current=await send('full-auto.status',{client,projectId})
  assert.equal(current.status,'active')
  assert.equal(current.policy.digest,preview.items.find(item=>item.projectId===projectId).policy.digest)
  assert.equal(current.policy.approval.actor,'local_operator')
})

test('a failed proof write after sharing reports granted access separately without repeating the grant',async t=>{
  const {app,client,authorize,register,select,scope,status}=await enrollmentFixture(t)
  await authorize()
  const future=register()
  let writes=0
  const result=await select(future,{grant:(key,pending)=>grantProject(app.store.root,client,key,pending,()=>{
    writes++
    assert.ok(scope().includes(key))
    throw new Error('Synthetic proof write failure')
  })})
  assert.equal(writes,1)
  assert.equal(result.access,'granted')
  assert.equal(result.fullAutoEnrollment,'not_confirmed')
  assert.match(result.next,/Do not share again/)
  assert.deepEqual(scope().filter(id=>id===future.id),[future.id])
  assert.equal((await status(future)).status,'disabled')
})

test('mobile release reserves only individually authorized guides and preserves the signed handoff',async t=>{
  const path='docs/HOW_TO_USE.md'
  const docs={openApi:impact,other:{status:'required',paths:[path],targets:['Usage'],reason:'Update guidance',evidence:['file.txt']}}
  const results=success()
  results.splice(3,1,output({paths:[path],documentation:docs}),
    output({paths:[path],proposals:[{title:'Explain changes',reason:'Update guidance',changes:[{path,content:'Updated guide'}]}]}))
  const {request,enable,wait,repository}=await fixture(t,results)
  mkdirSync(join(repository,'docs'),{recursive:true})
  writeFileSync(join(repository,path),'Original')
  git(repository,['add',path])
  git(repository,['commit','-m','Synthetic guide'])
  await enable(['file.txt',path])
  await assert.rejects(request('Outside policy',{guidePaths:['docs/OTHER.md']}))
  const task=await wait((await request('Update with docs',{guidePaths:[path]})).id)
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.deepEqual(task.reservedGuideUse.paths,[path])
  assert.equal(task.plan.digest,task.reservedGuideUse.planDigest)
  const {stageProjection}=await import('../src/task-recovery.mjs')
  const project=overrides=>stageProjection({...task,status:'queued',stage:'documentation-check',stageIndex:0,
    stages:['documentation-check','review'],...overrides},{stages:[],budgetTokens:0},{},null)
  const count=p=>p.rows.filter(r=>r.stage==='documentation' && r.conditional).length
  assert.equal(count(project({})),0)
  const available=project({reservedGuideUse:null})
  assert.equal(count(available),1)
  assert.equal(count(project({reservedGuideUse:null,plan:{...task.plan,documentation:docs}})),1)
  assert.ok(project({reservedGuideUse:null,limits:{...task.limits,maxAttempts:available.projectedAttempts-1}}).risks.attempts)
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),'Updated guide')
})

test('mobile release requires exact agent handoff and leaves the human gate pending',async t=>{
  const {projectId,request,enable,wait,ctx,read,command,client}=await fixture(t,success())
  await enable()
  const task=await wait((await request('Update content')).id)
  const id=task.id
  const input={id,projectId,reason:'Inspect remaining evidence',verdict:'hold'}
  const receipts=()=>readdirSync(join(ctx.administrativeRoot,'clients',client)).filter(file=>file.startsWith('opinion-'))
  let approved=false,fail=false,submissions=0,dialogs=0
  const reordered=async(name,args)=>{
    if(name!=='task.agent-review')return command(name,args)
    submissions++
    assert.equal(approved,true)
    assert.deepEqual(receipts(),['opinion-'+args.confirmation])
    if(fail)throw new Error('Interrupted fixture')
    return command(name,Object.fromEntries(Object.entries(args).reverse()))
  }
  const vote=(accept=true)=>dispatch({...ctx,command:reordered,ui:{...ctx.ui,confirm:()=>{
    assert.deepEqual(receipts(),[])
    dialogs++
    approved=accept
    return accept
  }}},'factory_agent_review',input)
  await assert.rejects(command('task.agent-review',{...input,client,baseline:task.baseline,operatorDigest:digest('stale')}))
  await assert.rejects(command('task.agent-review',{...input,client,baseline:task.baseline,operatorDigest:digest(task),
    reason:'ghp_'+'x'.repeat(20)}),/authorized agent opinion/)
  const {reviewStatus,mergeValidation,operatorDigest}=await command('task.inspect',{id})
  const opinion={...input,client,baseline:task.baseline,operatorDigest,handoffDigest:digest({reviewStatus,mergeValidation})}
  await assert.rejects(command('task.agent-review',{...opinion,confirm:true}),/fresh agent/)
  const preview=await command('task.agent-review-preview',opinion)
  await assert.rejects(command('task.agent-review',{...opinion,confirmation:preview.confirmation,confirm:true}),/administrative interface/)
  const {confirmation}=await command('task.agent-review-preview',opinion)
  await assert.rejects(command('task.agent-review',{...opinion,confirmation,confirm:true,reason:'Changed'}),/fresh agent/)
  await assert.rejects(command('task.agent-review',{...opinion,confirmation,confirm:true}),/fresh agent/)
  await assert.rejects(vote(false),Closed)
  assert.equal(dialogs,1)
  assert.equal(submissions,0)
  assert.equal(read(id).agentReview,undefined)
  assert.deepEqual(receipts(),[])
  fail=true
  await assert.rejects(vote(),/Interrupted fixture/)
  assert.equal(submissions,1)
  assert.deepEqual(receipts(),[])
  fail=false
  await assert.rejects(dispatch({...ctx,ui:{...ctx.ui,confirm:()=>true}},'factory_agent_review',{...input,verdict:'recommend'}))
  assert.equal((await vote()).status,'ready_for_manual_review')
  assert.deepEqual(receipts(),[])
  assert.equal(submissions,2)
  assert.equal(read(id).agentReview.actor,'agent')
  writeFileSync(join(task.cwd,'file.txt'),'Drift')
  assert.equal((await command('task.inspect',{id})).agentReviewCurrent,false)
  writeFileSync(join(task.cwd,'file.txt'),'after')
  await assert.rejects(vote())
})

test('mobile release previews approvals and creates isolated profile drafts without calling a provider',async t=>{
  const {ctx,projectId,calls,read,repository,command}=await fixture(t)
  const configure=async maxAttempts=>{
    const settings={projectId,limits:{maxAttempts,maxCallsPerProvider:5,maxRemediationRounds:3}}
    const {digest}=await command('settings.activity-preview',settings)
    await command('settings.activity-apply',{...settings,digest,confirm:true})
  }
  await configure(19)
  const create=args=>dispatch({...ctx,ui:{...ctx.ui,confirm:()=>true}},'factory_create',{projectId,goal:'Inspect the fixture',...args})
  const {forecast}=await dispatch(ctx,'factory_forecast',{projectId,profile:'hotfix'})
  assert.ok(forecast.some(item=>item.reason==='plan_digest'))
  const hotfix=await command('task.limits-preview',{projectId,profile:'hotfix'})
  assert.equal(hotfix.origins.maxRemediationRounds,'hotfix')
  assert.equal(hotfix.limits.maxRemediationRounds,1)
  const hot=await create({kind:'hotfix',revision:git(repository,['rev-parse','HEAD']),baseOverrideNote:'Fixture hotfix'})
  assert.equal(read(hot.id).limits.maxRemediationRounds,1)
  const a=await create({kind:'question'})
  assert.equal(read(a.id).status,'draft')
  assert.equal(read(a.id).limits.maxAttempts,19)
  for(const tokens of [undefined,'unlimited',3000]){
    const {limits}=await command('task.limits-preview',{projectId,profile:'question',overrides:tokens?{tokens}:{}})
    const saved=tokens?await create({kind:'question',tokens}):a
    assert.equal(limits.tokenBasis,tokens==='unlimited'?'uncached_output':'total')
    assert.equal(read(saved.id).limits.tokenBasis,limits.tokenBasis)
  }
  assert.equal(read(a.id).limits.maxCallsPerProvider,5)
  assert.equal(read(a.id).limits.maxRemediationRounds,3)
  await assert.rejects(dispatch({...ctx,ui:{...ctx.ui,confirm:async()=>{await configure(18);return true}}},
    'factory_create',{projectId,goal:'Changed limits fixture',kind:'question'}),/limits changed/)
  const preview=await dispatch(ctx,'factory_diagnose',{id:a.id,projectId})
  assert(!preview.blockers.includes('unsupported_profile'))
  assert(!preview.eligible.includes('factory_change_model'))
  const approval=[]
  await assert.rejects(dispatch({...ctx,ui:{...ctx.ui,confirm:(_,packet)=>{approval.push(packet.details);return false}}},
    'factory_decision',{id:a.id,projectId}))
  assert.equal(approval.at(-1).forecast.some(x=>x.reason==='plan_digest'),false)
  assert.equal(read(a.id).status,'draft')
  const revision=git(repository,['rev-parse','HEAD'])
  await assert.rejects(create({kind:'fix-code-review',revision}))
  const b=await create({kind:'documentation',revision,baseOverrideNote:'Use the exact fixture revision'})
  assert.equal(read(b.id).baseSha,revision)
  assert.equal(calls.length,0)
})

for(const clean of [true,false])test('mobile release binds a correction draft to selected findings, clean '+clean,async t=>{
  const results=success()
  results[5]=output({findings:[{title:'Explain behavior',rootCauseKey:'explain',severity:'optional',
    evidence:['file.txt'],recommendation:'Add a usage note'}]})
  const {app,ctx,projectId,wait,request,enable,read,repository,command}=await fixture(t,clean?results.slice(4,6):results)
  if(clean){
    git(repository,['add','.codex'])
    git(repository,['commit','-m','Synthetic skills'])
  }
  await enable()
  const source=clean?await command('task.create',{projectId,profile:'code-review',goal:'Review the committed fixture'}):await request('Change fixture')
  if(clean)await command('task.start',{id:source.id})
  const parent=await wait(source.id)
  assert.equal(parent.status,clean?'completed':'ready_for_manual_review',parent.error)
  const context={...ctx,ui:{...ctx.ui,confirm:()=>true}}
  parent.results.unshift({stage:'review',baseline:parent.baseline,result:{findings:[{id:'withdrawn',title:'Withdrawn'}]}})
  app.store.put('tasks',parent)
  const {findings}=await dispatch(context,'factory_decision',{projectId,id:parent.id,operation:'inspect'})
  const revision=git(repository,['rev-parse','HEAD'])
  const create=findingIds=>dispatch(context,'factory_create',{projectId,kind:'fix-code-review',parentTaskId:parent.id,revision,
    goal:'Explain the selected behavior',baseOverrideNote:'Use the selected fixture revision',findingIds})
  await assert.rejects(create(['withdrawn']))
  assert.ok(findings[0]?.id)
  if(!clean)return assert.rejects(create([findings[0].id]))
  const draft=read((await create([findings[0].id])).id)
  assert.equal(readFileSync(join(draft.cwd,'file.txt'),'utf8'),readFileSync(join(parent.cwd,'file.txt'),'utf8'))
  assert.equal(draft.parentTaskId,parent.id)
  assert.equal(draft.reviewSelection.selected[0].id,findings[0].id)
  assert.equal(draft.selectedFindings[0].recommendation,'Add a usage note')
  assert.equal(draft.status,'draft')
})

for(const repeat of [false,true,'unlinked','removed'])test('mobile release reserves a guide alongside planned documentation, repeat '+repeat,async t=>{
  const guide='docs/HOW_TO_USE.md',planned='guide.md'
  const other={status:'required',reason:'Update fixture',paths:[planned],targets:['Guide'],evidence:['file.txt']}
  const check=output({paths:[planned,guide],documentation:{openApi:impact,other:{...other,paths:[planned,guide],targets:[...(repeat==='removed'?[]:['Guide']),repeat==='unlinked'?'Unlinked topic':guide+' :: Usage']}}})
  const finding={title:'Correct fixture',rootCauseKey:'fixture-value',severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Correct the approved fixture'}
  const results=[output({paths:['file.txt',planned],documentation:{openApi:impact,other}}),
    output({proposals:[change()]}),output(),check,
    output({paths:[planned,guide],proposals:[{title:'Explain',reason:'Guides',changes:[planned,guide].map(path=>({path,content:'Updated'}))}]}),
    ...(repeat?[output({findings:[finding]}),output({proposals:[change('corrected')]}),output(),check]:
      [output(),output(),output({understanding:explanation})])]
  const {request,enable,wait,repository}=await fixture(t,results)
  mkdirSync(join(repository,'docs'),{recursive:true})
  writeFileSync(join(repository,guide),'Original')
  git(repository,['add',guide])
  git(repository,['commit','-m','Guide fixture'])
  await enable(['file.txt',planned,guide])
  const task=await wait((await request('Update mixed fixture',{guidePaths:[guide]})).id)
  assert.equal(task.status,repeat?'revision_required':'ready_for_manual_review',task.error || task.automaticHold)
  if(typeof repeat==='string')return assert.equal(task.reservedGuideUse,undefined)
  assert.deepEqual(task.reservedGuideUse.paths,[guide])
  assert.deepEqual(task.plan.documentation.other.paths,[planned])
  assert.equal(task.results.filter(r=>r.stage==='documentation').length,1)
})

test('mobile release rechecks current evidence for the same validation identity',async t=>{
  const {app,ctx,projectId,command,enable,wait,request}=await fixture(t,success())
  const model=app.workflows.model
  app.workflows.model={async run(input){
    const response=await model.run(input)
    if(response.result.reviewAssessment)response.result.reviewAssessment.verdict='approved'
    return response
  }}
  await enable()
  const task=await wait((await request('Update fixture with validation')).id)
  const id=task.id
  const vote=()=>dispatch({...ctx,ui:{...ctx.ui,confirm:()=>true}},'factory_agent_review',
    {projectId,id,verdict:'recommend',reason:'Confirmed fixture checks'})
  const evidence={digest:task.baseline,id,category:'integration',reference:'fixture/validation',suite:'Synthetic',environment:'Isolated'}
  await command('task.evidence',{...evidence,status:'failed',failureKind:'code'})
  await assert.rejects(vote())
  await command('task.evidence',{...evidence,status:'passed'})
  const v=await command('task.inspect',{id})
  assert.equal(v.mergeValidation.status,'passed',JSON.stringify(v.mergeValidation.checks.map(x=>[x.id,x.status])))
  const live=app.store.get('tasks',id)
  const receipt={id:'historical',taskId:id,status:'completed',baseline:digest('previous')}
  app.store.put('deliveries',receipt)
  app.store.put('tasks',{...live,organization:{state:'open',deliveryId:receipt.id}})
  const historical=await command('task.inspect',{id})
  assert.equal(historical.reviewStatus.baseline,receipt.baseline)
  await assert.rejects(dispatch({...ctx,ui:{...ctx.ui,confirm:()=>true}},'factory_agent_review',
    {id,projectId,verdict:'hold',reason:'Previous review'}))
  app.store.put('tasks',live)
  const unsafe={id,projectId,verdict:'recommend',reason:'password=synthetic'}
  await assert.rejects(dispatch(ctx,'factory_agent_review',unsafe),/credential-free|Invalid/)
  await assert.rejects(command('task.agent-review',{...unsafe,client:ctx.client,baseline:task.baseline,
    operatorDigest:digest(app.store.get('tasks',id))}),/credential-free/)
  assert.equal(app.store.get('tasks',id).agentReview,undefined)
  for(const verdict of ['recommend','hold'])await assert.rejects(command('task.agent-review',{
    id,projectId,client:ctx.client,operatorDigest:digest(app.store.get('tasks',id)),baseline:task.baseline,
    verdict,reason:'Check current evidence',handoffDigest:digest('stale')
  }),/Validation changed/)
  await command('task.evidence',{...evidence,status:'pending'})
  await assert.rejects(vote())
  await command('task.evidence',{...evidence,status:'passed'})
  assert.equal((await vote()).status,'ready_for_manual_review')
  assert.equal((await command('task.inspect',{id})).agentReviewCurrent,true)
  await assert.rejects(vote())
  await command('task.evidence',{...evidence,status:'pending'})
  assert.equal((await command('task.inspect',{id})).agentReviewCurrent,false)
  await assert.rejects(vote())
  await dispatch({...ctx,ui:{...ctx.ui,confirm:()=>true}},'factory_agent_review',{projectId,id,verdict:'hold',reason:'New pending check'})
  assert.equal((await command('task.inspect',{id})).agentReviewCurrent,true)
})

test('mobile release holds a requested guide assigned to implementation',async t=>{
  const guide='docs/HOW_TO_USE.md'
  const {request,enable,wait,repository,calls}=await fixture(t,[output({paths:['file.txt',guide]})])
  mkdirSync(join(repository,'docs'),{recursive:true})
  writeFileSync(join(repository,guide),'Original')
  git(repository,['add',guide])
  git(repository,['commit','-m','Guide fixture'])
  await enable(['file.txt',guide])
  const task=await wait((await request('Update fixture',{guidePaths:[guide]})).id)
  assert.ok(task.automaticHold,task.status)
  assert.equal(calls.length,1)
  assert.equal(task.plan.approval,undefined)
})

for(const explicit of [false,true])test('mobile release routes initial review fixes to planning '+explicit,async t=>{
  const finding={title:'Correct fixture',rootCauseKey:'fixture-value',severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Correct fixture'}
  const {app,ctx,command,projectId,repository,read,wait}=await fixture(t,[output({findings:[finding]})])
  const ui={...ctx.ui,confirm:()=>true,entry:()=> 'Selected corrections'}
  const {id}=await dispatch({...ctx,ui},'factory_create',{projectId,kind:'review-fix',revision:git(repository,['rev-parse','HEAD']),
    goal:'Review then correct',baseOverrideNote:'Use fixture revision'})
  await dispatch({...ctx,ui},'factory_decision',{id,projectId})
  const task=await wait(id)
  assert.equal(task.status,'awaiting_findings_decision',task.error)
  task.limits.maxRemediationRounds=0
  app.store.put('tasks',task)
  app.workflows.concurrency=0
  const ids=task.results[0].result.findings.map(f=>f.id)
  await dispatch({...ctx,ui},'factory_decision',{id,projectId,...(explicit?{operation:'triage',ids,disposition:'remediate'}:{})})
  assert.equal(read(id).stage,'plan')
  assert.equal(read(id).remediationRounds,0)
  assert.deepEqual(read(id).selectedFindings.map(f=>f.id),ids)
})

test('mobile release forecasts provider consent and effective delegation by activity ID',async t=>{
  const {app,ctx,projectId,task}=await fixture(t)
  const forecast=async changes=>{
    app.store.put('tasks',{...task,...changes})
    return (await dispatch(ctx,'factory_forecast',{projectId,id:task.id})).forecast.map(g=>g.reason)
  }
  for(const target of ['read','workspace']){
    assert.ok((await forecast({status:'interrupted',target})).includes('provider_consent'))
    assert.deepEqual(await forecast({status:'completed',target}),[])
    for(const state of ['archived','closed'])assert.deepEqual(await forecast({status:'interrupted',target,organization:{state}}),[])
  }
  const other=await app.command('task.create',{projectId,profile:'question',goal:'Read this fixture'})
  const protectedPlan={feedback:{allowDelegation:true,assessments:[{impact:'preserve'}]}}
  const initial={status:'awaiting_plan_approval',feedbackProtocol:1,autoConduct:true,delegateProposals:true,plan:protectedPlan}
  const incomplete={...initial,status:'awaiting_changes_approval',proposalIds:['missing'],requestedConduct:'automatic',
    feedbackReceipts:{baseline:task.baseline,proposals:[{id:'missing'}]}}
  assert.ok((await forecast(incomplete)).includes('proposal_changes'))
  assert.ok((await ctx.command('factory.activities',{projectId,detail:true})).some(row=>row.id===other.id))
  assert.ok((await forecast(initial)).includes('proposal_changes'))
  assert.ok(!(await forecast({...initial,requestedConduct:'automatic'})).includes('proposal_changes'))
  assert.ok(!(await forecast({...initial,status:'queued',plan:{...protectedPlan,approval:{conduct:'automatic'}}})).includes('proposal_changes'))
  const panel=await forecast({status:'draft',autoConduct:true,delegateProposals:true})
  assert.ok(!panel.includes('proposal_changes'))
  const automatic=await forecast({status:'draft',requestedConduct:'automatic'})
  assert.ok(!automatic.includes('proposal_changes'))
  for(const [conduct,impact] of [['automatic','preserve'],['assisted','preserve'],['automatic','change']]){
    const gates=await forecast({status:'queued',feedbackProtocol:1,autoConduct:conduct==='automatic',delegateProposals:true,
      plan:{approval:{conduct},feedback:{allowDelegation:true,assessments:[{impact}]}}})
    assert.equal(gates.includes('proposal_changes'),conduct!=='automatic' || impact==='change')
  }
  for(const delegateProposals of [true,false]){
    const gates=await forecast({status:'queued',requestedConduct:'automatic',delegateProposals,plan:{approval:{}}})
    assert.equal(gates.includes('proposal_changes'),!delegateProposals)
    const revised=await forecast({status:'interrupted',requestedConduct:'automatic',delegateProposals,planRevisions:[{plan:{approval:{}}}]})
    assert.equal(revised.includes('proposal_changes'),!delegateProposals)
  }
})
