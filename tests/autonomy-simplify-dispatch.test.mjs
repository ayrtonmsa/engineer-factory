import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dispatch } from '../factory/assistant-actions.mjs'
import { createClient } from '../factory/client-setup.mjs'
import { digest, workspaceDigest, writeJson } from '../src/files.mjs'
import { budgetStop, stageCalls } from '../src/usage.mjs'
import { displayedExecution, runQueuedRecovery, taskFromPrompt } from './assistant-fixture.mjs'
import { makeSut } from './parity-fixture.mjs'

const goal='Correct the synthetic fixture value'
const impact={status:'not_applicable',reason:'Internal fixture change',paths:[],targets:[],evidence:['file.txt']}
const output=(extra={})=>({summary:'Checked the fixture',paths:['file.txt'],questions:[],findings:[],
  proposals:[],validationGaps:[],documentation:{openApi:impact,other:impact},...extra})
const proposal=changes=>({title:'Update fixture',reason:'Implement the approved change',changes})
const explanation={objective:'Correct the fixture',changes:'Updated file.txt',decisions:'Preserve the approved scope',
  flow:'Read file.txt',troubleshooting:'Compare the fixture value',validation:'Synthetic review only',
  risks:'No live provider validation',questions:'What value does file.txt contain?'}
const initialStages=['plan','execute','simplify']
const finalStages=[...initialStages,'remediate','simplify','documentation-check','quality','review','understanding']

async function fixture(t,{simplified,repair='file.txt'}={}) {
  const paths=simplified==='other.txt'?['file.txt','other.txt']:['file.txt']
  const finding={rootCauseKey:'fixture-value',title:'Correct the fixture value',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:[repair],
    evidence:[repair],recommendation:'Use the corrected fixture value'}
  const results=[
    output({paths}),
    output({paths,proposals:[proposal(paths.map(path=>({path,content:'implemented'})))]}),
    output({paths:simplified?[simplified]:[],findings:[finding],
      proposals:simplified?[proposal([{path:simplified,content:'simplified'}])]:[]}),
    output({proposals:[proposal([{path:'file.txt',content:'corrected'}])]}),
    output({paths:[],summary:'No further simplification is needed.'}),
    output(),output(),output(),output({paths,understanding:explanation}),
  ]
  const sut=makeSut(t,results,async()=>({status:'ready'}))
  const {app,project,repository}=sut
  app.workflows.concurrency=0
  await app.command('task.validation-check',{id:sut.task.id})
  for(const skill of ['repo-simplify','repo-delivery-understanding','repo-openapi-docs']){
    const directory=join(repository,'.codex','skills',skill)
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const projectId=project.id
  const client=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
  const ui={tr:(_,en)=>en,confirm:()=>assert.fail('Unexpected confirmation'),
    entry:()=>'Reviewed the synthetic fixture',info:message=>assert.fail(message),show:()=>assert.fail('Unexpected hold')}
  const ctx={command:(...args)=>app.command(...args),client,administrativeRoot:app.store.root,scope:()=>[projectId],ui}
  return {...sut,ctx,ui,projectId,client,paths,results}
}

function observe(sut,id) {
  const {app,calls}=sut
  const read=()=>app.store.get('tasks',id)
  const events=type=>app.store.events(id).filter(event=>event.type===type)
  function assertDispatch(task,expected) {
    assert.deepEqual(calls.map(input=>taskFromPrompt(input).stage),expected,'Model calls')
    assert.deepEqual(events('runtime_selected').map(event=>event.data.stage),expected,'Stage reservations')
    assert.equal(task.attempts,expected.length,'Stage attempts')
  }
  return {...sut,id,read,events,assertDispatch}
}

async function fullAuto(t,{pause=false,limits,...options}={}) {
  const sut=await fixture(t,options)
  const {app,ctx,projectId,client,paths}=sut
  if(limits){
    // Bind the temporary fixture's limits before the policy and run identities are issued.
    const input={projectId,profile:'feature',limits}
    const preview=await app.command('settings.activity-preview',input)
    await app.command('settings.activity-apply',{...input,digest:preview.digest,confirm:true})
  }
  const policy=await app.command('full-auto.preview',{projectId,client,paths})
  assert.equal(policy.mode,'temporary')
  const state=await app.command('full-auto.enable',{projectId,digest:policy.digest,confirm:true})
  assert.equal(state.status,'active')
  const request=()=>dispatch(ctx,'factory_full_auto',{projectId,goal})
  const {id,started}=await request()
  assert.equal(started,true)
  const observed=observe(sut,id)
  const {workflows}=app
  const conduct=workflows.conduct.bind(workflows)
  let pending
  // Stop the queue at the real decision boundary, including the proposal reconsideration microtask.
  // Negative cases defer conduct until their individual precondition has changed.
  const scheduler=t.mock.method(workflows,'conduct',task=>{
    if(task.id===id && task.stage==='simplify' && task.status==='awaiting_findings_decision'){
      pending=task
      workflows.concurrency=0
      if(pause)return
    }
    return conduct(task)
  })
  try { await runQueuedRecovery(app) } finally { scheduler.mock.restore() }
  const current=observed.read()
  assert.ok(pending,current.error || current.automaticHold || current.status)
  observed.assertDispatch(current,initialStages)
  assert.equal(pending.plan.approval.digest,pending.plan.digest)
  assert.equal(pending.plan.approval.policyDigest,policy.digest)
  assert.equal(pending.baseline,workspaceDigest(pending.cwd))
  assert.ok(pending.subscriptionRecipients.some(row=>row.stage==='remediate' && row.provider==='codex'))
  const record=pending.results.at(-1)
  const findings=record.result.findings
  assert.equal(findings.length,1)
  assert.ok(findings[0].id)
  assert.deepEqual(findings[0].repairPaths,[options.repair || 'file.txt'])
  if(pause){
    assert.equal(current.status,'awaiting_findings_decision')
    assert.equal(current.automaticHold,undefined)
    workflows.verifyProtectedExecution(current)
  }
  return {...observed,policy,request,pending,record,findings}
}

function assertNoRepair({read,events,assertDispatch}) {
  const task=read()
  assert.equal(task.status,'awaiting_findings_decision')
  assert.equal(task.stage,'simplify')
  assert.equal(task.remediationRounds,0)
  assert.deepEqual(task.findingDecisions || [],[])
  assert.equal(task.selectedFindings,undefined)
  assert.equal(events('findings_decided').length,0)
  assertDispatch(task,initialStages)
}

function assertHandoff({app,read,events,assertDispatch,results,repository}) {
  const task=read()
  assert.equal(task.status,'ready_for_manual_review',task.error || task.automaticHold)
  assert.equal(task.remediationRounds,1)
  assert.equal(task.findingDecisions.length,1)
  assert.equal(events('findings_decided').length,1)
  assertDispatch(task,finalStages)
  assert.deepEqual(task.results.map(row=>row.stage),finalStages)
  assert.equal(results.length,0)
  assert.equal(task.lintBeforeReview,true)
  assert.equal(task.lintEvidence.baseline,task.baseline)
  assert.equal(task.finalDigest,workspaceDigest(task.cwd))
  assert.equal(task.baseline,task.finalDigest)
  assert.equal(task.understanding.baseline,task.finalDigest)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'corrected')
  assert.equal(readFileSync(join(repository,'file.txt'),'utf8'),'before')
  assert.equal(task.workspaceInstall,undefined)
  assert.equal(app.store.list('deliveries').length,0)
  assert.equal(app.store.list('publications').length,0)
  return task
}

for(const simplified of [undefined,'other.txt'])test('Full Auto dispatch remediates Simplify once with '+
  (simplified?'a disjoint proposal':'no proposal'),async t=>{
  const sut=await fullAuto(t,{simplified})
  const {app,read,pending,record,findings,policy,events,request,id}=sut
  const queued=read()
  assert.equal(app.workflows.verifiedSimplification(pending,record,findings),true)
  assert.equal(queued.stage,'remediate',queued.automaticHold || queued.error)
  assert.equal(queued.status,'queued')
  assert.equal(queued.remediationRounds,1)
  assert.deepEqual(queued.selectedFindings,findings)
  assert.equal(queued.findingDecisions.length,1)
  assert.equal(events('findings_decided').length,1)
  const decision=queued.findingDecisions[0]
  assert.deepEqual(decision.ids,findings.map(item=>item.id))
  assert.deepEqual(decision.paths,['file.txt'])
  assert.equal(decision.baseline,pending.baseline)
  const runId=digest([policy.digest,goal])
  assert.equal(queued.fullAuto.runId,runId)
  for(const receipt of [decision,events('findings_decided')[0].data]){
    assert.equal(receipt.decision,'remediate')
    assert.equal(receipt.actor,'full_auto_policy')
    assert.equal(receipt.policyDigest,policy.digest)
    assert.equal(receipt.runId,runId)
    assert.equal(receipt.planDigest,pending.plan.digest)
    assert.equal(receipt.findingDigest,digest(findings))
  }
  if(simplified){
    assert.notEqual(record.baseline,pending.baseline)
    assert.equal(pending.simplificationProof.appliedBaseline,pending.baseline)
    const applied=app.store.get('proposals',pending.proposalIds.at(-1))
    assert.equal(applied.status,'applied')
    assert.equal(applied.decision.digest,applied.digest)
    assert.equal(applied.decision.actor,'full_auto_policy')
    assert.deepEqual(applied.changes.map(change=>change.path),[simplified])
    assert.equal(readFileSync(join(pending.cwd,simplified),'utf8'),'simplified')
  }else assert.equal(record.baseline,pending.baseline)
  app.workflows.conduct(pending)
  app.workflows.conduct(read())
  const afterReentry=read()
  assert.deepEqual(afterReentry.findingDecisions,[decision])
  assert.equal(afterReentry.remediationRounds,1)
  sut.assertDispatch(afterReentry,initialStages)
  await runQueuedRecovery(app)
  const done=assertHandoff(sut)
  assert.deepEqual(done.findingDecisions,[decision])
  if(simplified)assert.equal(readFileSync(join(done.cwd,simplified),'utf8'),'simplified')
  const repeated=await request()
  assert.equal(repeated.id,id)
  assert.equal(repeated.started,false)
  assert.equal(repeated.reason,'already_reserved')
  app.workflows.conduct(pending)
  app.workflows.conduct(read())
  assertHandoff(sut)
})

test('external finding commands and unverified internal calls cannot authorize Full Auto',async t=>{
  const sut=await fullAuto(t,{pause:true})
  const {app,id,findings,read}=sut
  const input={decision:'remediate',note:'Request the fixture correction',permit:true}
  const before=read()
  await assert.rejects(app.command('task.findings',{id,...input}),/Full Auto is limited to its confirmed policy/)
  await assert.rejects(app.command('findings.select',{taskId:id,ids:[findings[0].id],...input}),/Full Auto is limited to its confirmed policy/)
  assert.throws(()=>app.workflows.findings(id,input.decision,input.note,findings),/Full Auto requires verified in-scope findings/)
  assert.throws(()=>app.workflows.findings(id,input.decision,input.note,findings,true),/Full Auto requires verified in-scope findings/)
  assert.deepEqual(read(),before)
  assertNoRepair(sut)
})

for(const [name,change,reason] of [
  ['missing grant',({app,id})=>app.workflows.subscriptionGrants.delete(id),/Refresh administrative access/],
  ['revoked policy',({app,projectId,policy})=>app.command('full-auto.disable',{projectId,digest:policy.digest}),/revoked/],
  ['changed identity',({app,read})=>app.store.put('tasks',{...read(),goal:'Different fixture goal'}),/activity or delegation changed/],
  ['changed workspace',({read})=>writeFileSync(join(read().cwd,'file.txt'),'external change'),/workspace or instructions changed/],
  ['changed plan',({app,read})=>{
    const task=read()
    task.plan.summary='Changed after approval'
    app.store.put('tasks',task)
  },/unchanged, unambiguous plan/],
  ['stale approval',({app,read})=>{
    const task=read()
    task.plan.approval.digest='stale'
    app.store.put('tasks',task)
  },/plan authorization changed/],
])test('Full Auto refuses Simplify remediation after '+name,async t=>{
  const sut=await fullAuto(t,{pause:true})
  await change(sut)
  sut.app.workflows.conduct(sut.read())
  assert.equal(sut.read().fullAutoBlock,'full_auto_decision_blocked')
  assert.match(sut.read().automaticHold,reason)
  assertNoRepair(sut)
})

for(const [name,options] of [
  ['an unauthorized repair path',{repair:'outside.txt'}],
  ['an overlapping applied proposal',{simplified:'file.txt'}],
  ['a stale simplification receipt',{simplified:'other.txt'}],
])test('Full Auto retains the Simplify decision for '+name,async t=>{
  const sut=await fullAuto(t,{...options,pause:true})
  const {app,read,record,findings}=sut
  const current=read()
  if(options.simplified){
    const proposal=app.store.get('proposals',current.proposalIds.at(-1))
    assert.equal(proposal.status,'applied')
    assert.equal(current.simplificationProof.proposals[0].digest,proposal.digest)
    assert.equal(readFileSync(join(current.cwd,options.simplified),'utf8'),'simplified')
    if(options.simplified==='other.txt'){
      assert.equal(app.workflows.verifiedSimplification(current,record,findings),true)
      current.simplificationProof.proposals[0].digest='stale'
      app.store.put('tasks',current)
    }
  }else assert.ok(!current.plan.paths.includes(options.repair))
  app.workflows.verifyProtectedExecution(read())
  assert.equal(app.workflows.verifiedSimplification(read(),record,findings),false)
  app.workflows.conduct(read())
  assert.equal(read().automaticHold,undefined)
  assertNoRepair(sut)
})

for(const [limit,value,reason] of [
  ['maxRemediationRounds',0,null],['maxAttempts',3,'attempts'],['maxCallsPerProvider',3,'provider_calls'],
])test('Full Auto preserves the exhausted '+limit+' boundary',async t=>{
  const sut=await fullAuto(t,{limits:{[limit]:value}})
  const {app,read,id,record,findings}=sut
  const task=read()
  assert.equal(task.limits[limit],value)
  assert.equal(task.attempts,3)
  const usage=app.store.stageUsageEvents(id)
  assert.equal(stageCalls(usage).codex,3)
  assert.equal(budgetStop(task,usage,'codex'),reason)
  if(limit==='maxRemediationRounds')assert.equal(task.remediationRounds,task.limits[limit])
  app.workflows.verifyProtectedExecution(task)
  assert.equal(app.workflows.verifiedSimplification(task,record,findings),true)
  assert.equal(task.automaticHold,undefined)
  assertNoRepair(sut)
})

for(const [state,reason] of [
  ['unavailable checkout',/original task checkout is unavailable/i],
  ['unfinished predecessor',/Dependency is not ready/],
  ['missing integration evidence',/Record integration evidence for dependency/],
])test('Full Auto holds Simplify before consuming a decision for '+state,async t=>{
  const sut=await fullAuto(t,{pause:true})
  const {app,read,id,findings}=sut
  const predecessor=app.store.get('tasks',sut.task.id)
  const current=read()
  current.dependencies=[predecessor.id]
  app.store.put('tasks',current)
  if(state!=='unfinished predecessor'){
    predecessor.status='ready_for_manual_review'
    predecessor.finalDigest=workspaceDigest(predecessor.cwd)
    app.store.put('tasks',predecessor)
  }
  if(state==='unavailable checkout'){
    renameSync(predecessor.cwd,predecessor.cwd+'-unavailable')
    assert.throws(()=>app.workflows.findings(id,'remediate','Review the dependency',findings),reason)
  }
  app.workflows.verifyProtectedExecution(read())
  app.workflows.conduct(read())
  assert.match(read().automaticHold,reason)
  assert.equal(read().fullAutoBlock,undefined)
  assertNoRepair(sut)
})

for(const legacy of [true,false])test('administrative AutoConduct '+(legacy?'requires fresh consent for the omitted remediation recipient':'discloses the conditional recipient before start'),async t=>{
  const sut=await fixture(t)
  const {app,ctx,ui,projectId,client}=sut
  let displayed
  ui.confirm=(_,packet)=>{displayed=packet;return true}
  const draft=await dispatch(ctx,'factory_create',{projectId,kind:'feature',goal,revision:'develop',
    workspaceBranch:'feature/DEMO-54',conduct:'automatic',draftOnly:true})
  assert.equal(draft.status,'draft_created')
  assert.equal(draft.started,false)
  assert.equal(displayed.details.requestedConduct,'automatic')
  const {id}=draft
  const activity={projectId,id}
  const observed=observe(sut,id)
  const {read,events,assertDispatch}=observed
  await app.command('task.validation-check',{id})
  const resume=async()=>{
    displayed=undefined
    const result=await dispatch(ctx,'factory_resume',activity)
    assert.equal(result.started,true)
    assert.equal(displayed.client,client)
    const preview=displayedExecution(displayed)
    assert.deepEqual(preview.blocked,[])
    assert.equal(preview.selection.assistantGrant,digest([client,projectId]))
    assert.equal(read().subscriptionStartDigest,preview.startDigest)
    return preview
  }
  // Issue a real narrow grant using the old availability rule only during preview and start.
  const unavailable=legacy && t.mock.method(app.workflows,'supportsAutomaticFindings',()=>false)
  const initial=await resume()
  if(legacy)unavailable.mock.restore()
  assert.equal(initial.selection.delegation.automatic,false)
  assert.equal(initial.selection.stages.some(row=>row.stage==='remediate' && row.provider==='codex'),!legacy)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const plan=read()
  assert.equal(plan.status,'awaiting_plan_approval',plan.error)
  assert.equal(plan.fullAuto,undefined)
  assert.equal((await dispatch(ctx,'factory_decision',activity)).acted,true)
  assert.equal(displayed.client,client)
  assert.equal(displayed.details.plan.digest,plan.plan.digest)
  assert.equal(displayed.details.conduct,'automatic')
  const approved=read()
  assert.equal(approved.plan.approval.digest,plan.plan.digest)
  assert.equal(approved.autoConduct,true)
  assert.equal(approved.delegateProposals,true)
  assert.equal(approved.subscriptionStartDigest,initial.startDigest)
  assert.deepEqual(approved.subscriptionRecipients,plan.subscriptionRecipients)
  await runQueuedRecovery(app)
  if(!legacy){
    const done=assertHandoff(observed)
    assert.equal(done.pendingRecipient,undefined)
    assert.equal(done.subscriptionStartDigest,initial.startDigest)
    assert.equal(events('blocked').length,0)
    return
  }
  const blocked=read()
  assert.equal(blocked.status,'blocked',blocked.error || blocked.automaticHold)
  assert.equal(blocked.stage,'remediate')
  assert.deepEqual(blocked.pendingRecipient,{stage:'remediate',provider:'codex'})
  assert.equal(events('blocked').at(-1).data.reason,'execution_recipient_changed')
  assertDispatch(blocked,initialStages)
  assert.equal(blocked.remediationRounds,1)
  assert.equal(blocked.findingDecisions.length,1)
  assert.equal(events('findings_decided').length,1)
  assert.equal(blocked.findingDecisions[0].policyDigest,undefined)
  assert.equal(events('findings_decided')[0].data.actor,undefined)
  app.workflows.concurrency=0
  const refreshed=await resume()
  assert.notEqual(refreshed.startDigest,initial.startDigest)
  assert.deepEqual(refreshed.selection.reconfirmation,{...blocked.pendingRecipient,reason:'execution_recipient_changed'})
  assert.ok(refreshed.selection.stages.some(row=>row.stage==='remediate' && row.provider==='codex'))
  assert.equal(read().pendingRecipient,undefined)
  assert.deepEqual(read().findingDecisions,blocked.findingDecisions)
  await runQueuedRecovery(app)
  const done=assertHandoff(observed)
  assert.equal(done.fullAuto,undefined)
  assert.deepEqual(done.findingDecisions,blocked.findingDecisions)
})

test('first approval across an upgrade preserves routing and refuses a stale operator snapshot',async t=>{
  const {app,ctx,projectId,calls,ui}=await fixture(t)
  ui.confirm=()=>true
  const {id}=await dispatch(ctx,'factory_create',{projectId,kind:'feature',goal,revision:'develop',
    workspaceBranch:'feature/DEMO-81',conduct:'automatic',draftOnly:true})
  await app.command('task.validation-check',{id})
  assert.equal((await dispatch(ctx,'factory_resume',{projectId,id})).started,true)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const inspect=()=>app.command('task.inspect',{id})
  const {task}=await inspect()
  assert.equal(task.status,'awaiting_plan_approval')
  app.workflows.runtime={...task.runtime,digest:digest('replacement')}
  const {runnerChange}=await inspect()
  assert.equal(runnerChange.from,task.runtime.digest)
  const approve=extra=>app.command('task.approve-plan',{id,digest:task.plan.digest,note:'Keep the exact approved route',
    conduct:'automatic',runnerChange,...extra})
  await assert.rejects(approve({runnerChange:{...runnerChange,operatorDigest:'expired'}}),/Runner change/)
  await assert.rejects(approve({selectedStages:['review']}),/Runner change/)
  assert.equal(calls.length,1)
  await approve()
  const current=(await inspect()).task
  assert.deepEqual(current.plan.approval.runnerChange,runnerChange)
  assert.deepEqual(current.project.activityModel,task.project.activityModel)
  assert.deepEqual(current.limits,task.limits)
  assert.ok(['quality','review'].every(stage=>current.stages.includes(stage)))
  assert.equal(calls.length,1)
  await assert.rejects(approve(),/Runner change|not pending/)
})

test('inspection after restore preserves index bytes and still shows real file changes',async t=>{
  const {app,task,calls}=makeSut(t,[])
  const index=join(task.cwd,'.git','index')
  const path=join(task.cwd,'file.txt')
  const original=readFileSync(index)
  utimesSync(path,100,100)
  const inspect=()=>app.command('task.inspect',{id:task.id})
  assert.equal((await inspect()).review.diff,'')
  assert.equal(workspaceDigest(task.cwd),task.baseline)
  assert.deepEqual(readFileSync(index),original)
  writeFileSync(path,'edited')
  assert.match((await inspect()).review.diff,/\+edited/)
  assert.notEqual(workspaceDigest(task.cwd),task.baseline)
  assert.deepEqual(readFileSync(index),original)
  assert.equal(calls.length,0)
})
