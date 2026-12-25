import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {makeSut} from './parity-fixture.mjs'
import {approvedRecoveryPlan,guidePlanningFixture,recoveryFixture,runQueuedRecovery} from './assistant-fixture.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {activitySummary} from '../src/activity-summary.mjs'
import {autonomyDiagnostics} from '../src/autonomy-diagnostics.mjs'
import {budgetView} from '../src/task-recovery.mjs'
import {checkpointQuestions,identifyFindings} from '../src/checkpoints.mjs'
import {prepareProposal} from '../src/proposals.mjs'
import {documentationScopeHold} from '../src/documentation.mjs'
import {digest,workspaceDigest,writeJson} from '../src/files.mjs'
import {focusedTestRecipeDigest} from '../src/focused-tests.mjs'

const operator=code=>({code,owner:'local_operator'})
const deficit=(code,minimumDeficit,projectedDeficit,risk,provider)=>({
  ...operator(code),...(provider && {provider}),minimumDeficit,projectedDeficit,risk})
const codes=row=>row.autonomyDiagnostics.map(item=>item.code)
const size=value=>Buffer.byteLength(JSON.stringify(value),'utf8')
const sentinel='PRIVATE-DIAGNOSTIC-SENTINEL'

async function recurrence(t){
  const sut=await recoveryFixture(t)
  const {app,read,save}=sut
  const task=read()
  const stages=['plan','execute','simplify','documentation-check','documentation','quality','review','understanding']
  const plan=approvedRecoveryPlan(task,{other:true,implementation:['file.txt','tests/value.js']})
  const finding={id:'current-finding',rootCauseKey:sentinel,title:sentinel,severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:['file.txt'],
    reason:sentinel,recommendation:sentinel,evidence:['file.txt']}
  save({status:'awaiting_findings_decision',stage:'quality',stages,stageIndex:stages.indexOf('quality'),
    plan,documentation:plan.documentation,attempts:16,remediationRounds:1,autoConduct:true,delegateProposals:true,
    limits:{...task.limits,maxAttempts:18,maxRemediationRounds:3,maxCallsPerProvider:undefined},
    findingDecisions:[{decision:'remediate',ids:['old'],baseline:'prior',rootCauses:[sentinel]}],
    results:[{stage:'quality',baseline:task.baseline,result:{summary:sentinel,questions:[],findings:[finding],validationGaps:[]}}]})
  app.workflows.conduct(read())
  assert.equal(read().automaticHoldContext.kind,'recurring_findings')
  return sut
}

test('a real recurring hold coexists with minimum and conditional demand across read surfaces',async t=>{
  const {app,activity,call,read,calls,ui,requests}=await recurrence(t)
  const {projectId,id}=activity
  ui.confirm=()=>assert.fail('A read must not prompt')
  const snapshot=()=>({task:read(),events:app.store.events(id),proposals:app.store.list('proposals'),
    settings:app.store.list('settings'),calls:calls.length,queue:[...app.store.queued.keys()]})
  const before=snapshot()
  const budget=budgetView(before.task,app.store.stageUsageEvents(id),app.store)
  assert.equal(budget.projection.minimumAttempts,20)
  assert.equal(budget.projection.projectedAttempts,23)
  assert.deepEqual(budget.projection.rows.filter(row=>row.conditional).map(row=>row.stage),
    ['simplify','documentation-check','documentation'])
  const expected=[operator('recurring_findings'),deficit('attempts',2,5,'minimum')]
  const detailed=await app.command('factory.activities',{projectId,detail:true})
  const inbox=await app.command('factory.inbox',{projectId})
  const list=await call('activities',{projectId})
  const pending=await call('inbox',{projectId})
  const progress=await call('progress',activity)
  for(const row of [detailed[0],inbox[0],list.activities[0],pending.activities[0],progress,await call('progress',activity)]){
    assert.deepEqual(row.autonomyDiagnostics,expected)
    assert.equal(row.reason,'automatic_hold')
    assert.equal(row.next,'automatic_hold')
    assert.equal(row.budget.attemptsLeft,2)
    assert.equal(row.budget.warning,true)
    assert.deepEqual(row.budget.projection,budget.projection)
    assert.equal(row.revision,digest([id,before.task.status,before.task.stage,16,before.task.updatedAt]))
    assert(!JSON.stringify(row.autonomyDiagnostics).includes(sentinel))
    assert(size(row)<=96000)
  }
  assert.equal(budget.exhausted,false)
  assert.deepEqual(await app.command('factory.activities',{projectId}),
    [{id,status:'awaiting_findings_decision',stage:'quality'}])
  for(const tool of ['activities','inbox']){
    const compact=await call(tool,{projectId,compact:true})
    assert(!Object.hasOwn(compact.activities[0],'autonomyDiagnostics'))
  }
  assert(requests.every(name=>['factory.activities','factory.inbox'].includes(name)))
  assert.deepEqual(snapshot(),before)
  assert.equal(budgetView(read(),app.store.stageUsageEvents(id),app.store).digest,budget.digest)
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.blockers,['recurring_findings'])
  assert.equal(diagnosis.next,'review_structural_fix_locally')
  assert(!diagnosis.eligible.includes('factory_resume'))
  assert(!Object.hasOwn(diagnosis,'autonomyDiagnostics'))
  assert.deepEqual(snapshot(),before)
})

test('recurrence requires the current hold, round, baseline and undecided cause',async t=>{
  const {read,save,call,activity}=await recurrence(t)
  const held=read()
  const old=await call('progress',activity)
  const changed=new Date(Date.parse(held.updatedAt)+1000).toISOString()
  for(const patch of [{automaticHold:null},{automaticHold:sentinel},{remediationRounds:2},
    {baseline:'different'},{automaticHoldContext:{...held.automaticHoldContext,causes:['another']}},
    {findingDecisions:[...held.findingDecisions,{baseline:held.baseline,decision:'accept',ids:['current-finding']}]}]){
    save({...held,...patch,updatedAt:changed})
    const row=await call('progress',activity)
    assert.notEqual(row.revision,old.revision)
    assert(!codes(row).includes('recurring_findings'))
  }
  save({...held,automaticHold:null,automaticHoldContext:null,autoConduct:false,delegateProposals:false})
  assert(codes(await call('progress',activity)).includes('findings_decision'))
})

test('provider reservations are independent of attempts, optional calls and remediation rounds',async t=>{
  const {app,read,save,call,activity}=await recurrence(t)
  const task=read()
  const project={...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini'}}}
  const limits={...task.limits,maxAttempts:20,maxRemediationRounds:1,maxCallsPerProvider:4}
  save({project,limits})
  for(const [provider,attemptId] of [['codex','one'],['codex','one'],['gemini','a'],['gemini','b'],['gemini','c'],['gemini','d']])
    app.store.event(read(),'runtime_selected',{provider,attemptId,stage:'quality'})
  const row=await call('progress',activity)
  assert.deepEqual(row.budget.used,{codex:1,gemini:4})
  assert.deepEqual(row.budget.projection.minimumCalls,{codex:4})
  assert.deepEqual(row.budget.projection.calls,{codex:6,gemini:1})
  assert.deepEqual(row.autonomyDiagnostics,[operator('recurring_findings'),
    deficit('attempts',0,3,'conditional'),deficit('remediation_rounds',1,1,'exhausted'),
    deficit('provider_calls',1,3,'minimum','codex'),deficit('provider_calls',0,1,'conditional','gemini')])
  save({limits:{...limits,maxAttempts:23,maxRemediationRounds:2,maxCallsPerProvider:undefined}})
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[operator('recurring_findings')])
})

for(const fullAuto of [false,true])test('stale findings retain consumed limits without future demand, Full Auto '+fullAuto,async t=>{
  const {app,read,save,call,activity,calls}=await recurrence(t)
  const held=read()
  const limits={...held.limits,maxAttempts:16,maxRemediationRounds:1,maxCallsPerProvider:1,
    tokens:1000,tokenPolicy:'pause_before_call',tokenBasis:'total'}
  save({baseline:'changed',limits,tokens:1000,budgetProvider:'codex',
    ...(fullAuto && {fullAuto:{policyDigest:sentinel,expiresAt:null}})})
  app.store.event(read(),'runtime_selected',{stage:'quality',provider:'codex',attemptId:'reserved'})
  const before=read(),events=app.store.events(held.id)
  const expected=[deficit('attempts',0,0,'exhausted'),deficit('remediation_rounds',0,0,'exhausted'),
    deficit('provider_calls',0,0,'exhausted','codex'),{...operator('tokens'),risk:'exhausted'}]
  const progress=await call('progress',activity)
  assert.deepEqual(progress.autonomyDiagnostics,expected)
  assert.equal(progress.budget.attemptsLeft,0)
  assert.equal(progress.budget.roundsLeft,0)
  assert.equal(progress.budget.remaining.codex,0)
  assert.deepEqual(activitySummary(app.store,before).autonomyDiagnostics,expected)
  assert.deepEqual(read(),before)
  assert.deepEqual(app.store.events(held.id),events)
  save({limits:{...limits,maxAttempts:17,maxRemediationRounds:2,maxCallsPerProvider:2,tokens:2000}})
  const increased=await call('progress',activity)
  assert(increased.budget.projection.projectedAttempts>17)
  assert.deepEqual(increased.autonomyDiagnostics,[])
  assert.equal(calls.length,0)
})

test('a protected recipient hold survives a capacity increase until independent confirmation',async t=>{
  const {app,read,save,activity,call,calls}=await recoveryFixture(t)
  const task=read()
  task.stage='plan'
  task.stages=['plan','execute']
  task.stageIndex=0
  task.status='running'
  task.attempts=1
  task.limits={...task.limits,maxAttempts:2,maxCallsPerProvider:undefined}
  const start={startDigest:'fixture-start',modelDigest:digest(task.project.activityModel ?? {}),recipients:[]}
  app.workflows.bindSubscriptionStart(task,start)
  app.store.put('tasks',task)
  assert.equal(app.workflows.pauseForRecipient(task,'plan','codex'),true)
  const held=read()
  assert.equal(held.status,'blocked')
  assert.deepEqual(held.pendingRecipient,{stage:'plan',provider:'codex'})
  const recipient={...operator('execution_recipient_changed'),provider:'codex'}
  const before=app.store.events(task.id)
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[recipient,deficit('attempts',1,1,'minimum')])
  save({limits:{...held.limits,maxAttempts:1}})
  const exhausted=await call('progress',activity)
  assert.equal(exhausted.reason,'attempts')
  assert.deepEqual(exhausted.autonomyDiagnostics,[recipient,deficit('attempts',2,2,'exhausted')])
  save({limits:{...held.limits,maxAttempts:3}})
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[recipient])
  assert.deepEqual(read().subscriptionRecipients,[])
  const confirmed=read()
  app.workflows.bindSubscriptionStart(confirmed,{...start,recipients:[{stage:'plan',provider:'codex'}]})
  app.store.put('tasks',confirmed)
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
  assert.equal(read().limits.maxAttempts,3)
  assert.deepEqual(app.store.events(task.id),before)
  assert.equal(calls.length,0)
})

test('triage recipients require current evidence and stay separate from replacement reports',async t=>{
  const {app,read,save,call,activity}=await recoveryFixture(t)
  const diagnostics=async()=> (await call('progress',activity)).autonomyDiagnostics
  const task=read()
  const marker={stage:'quality',attemptReportId:'attempt',reportDigest:sentinel}
  const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
  const recipeDigest=focusedTestRecipeDigest(recipe)
  const evidence={baseline:task.baseline,mode:'isolated',status:'failed',attemptReportId:'attempt',
    validationIdentity:'current',recipeDigest}
  const workspaceValidation={...task.workspaceValidation,identity:'current',checks:{isolated:{status:'ready'}},
    recipeDigests:{isolated:recipeDigest}}
  save({stage:'quality',stageIndex:task.stages.indexOf('quality'),status:'blocked',subscriptionStartDigest:sentinel,
    project:{...task.project,testRecipes:{isolated:recipe}},workspaceValidation,testBeforeReview:true,
    pendingTriage:marker,testEvidence:evidence,error:sentinel})
  assert.deepEqual(await diagnostics(),[operator('pending_test_failure')])
  save({pendingRecipient:{stage:'test-triage',provider:'codex'}})
  const held=read()
  assert.deepEqual(await diagnostics(),[operator('pending_test_failure'),
    {...operator('execution_recipient_changed'),provider:'codex'}])
  assert.deepEqual(read(),held)
  for(const patch of [{stage:'review'},{attemptReportId:'replaced'},{reportDigest:''},{baseline:'old'}]){
    save({...held,pendingTriage:{...marker,...patch}})
    assert.deepEqual(await diagnostics(),[])
  }
  for(const patch of [{failureKind:'not_started'},{failureKind:'environment'},{mode:'integration'},
    {status:'passed'},{triageMeta:{status:'triage_failed'}},{triage:{summary:sentinel}},
    {baseline:'old'},{attemptReportId:'replaced'}]){
    save({...held,testEvidence:{...evidence,...patch}})
    assert.deepEqual(await diagnostics(),[])
  }
  save({...held,pendingRecipient:{stage:'test-triage',provider:'gemini'}})
  assert.deepEqual(await diagnostics(),[operator('pending_test_failure')])
  const replacement={pendingTriage:null,pendingRecipient:{...marker,provider:'codex'},testEvidence:{...evidence,status:'passed'}}
  save(replacement)
  assert.deepEqual(await diagnostics(),[operator('test_result_replaced')])
  for(const patch of [{testEvidence:{...evidence,baseline:'old'}},{testEvidence:{...evidence,attemptReportId:'other'}},
    {pendingRecipient:{stage:'other',provider:'codex'}},{pendingRecipient:{stage:'quality',provider:sentinel}}]){
    save({...replacement,...patch})
    assert.deepEqual(await diagnostics(),[])
  }
  for(const patch of [{identity:'other'},{baseline:'old'},{checks:{isolated:{status:'missing_binary'}}},
    {recipeDigests:{isolated:'other'}}]){
    save({...held,workspaceValidation:{...workspaceValidation,...patch}})
    assert.deepEqual(await diagnostics(),[operator('test_validation_changed')])
  }
  save({...held,testEvidence:{...evidence,recipeDigest:'other'}})
  assert.deepEqual(await diagnostics(),[operator('test_validation_changed')])
  save(held)
  app.workflows.blockTestValidation(read())
  assert.deepEqual(await diagnostics(),[operator('test_validation_changed')])
  const budget=budgetView(read(),app.store.stageUsageEvents(task.id))
  await app.command('task.budget',{taskId:task.id,digest:budget.digest,note:'Increase capacity only',
    limits:{maxAttempts:task.limits.maxAttempts+1}})
  assert.equal(app.store.journal(task.id).last.type,'budget_increased')
  assert.deepEqual(await diagnostics(),[operator('test_validation_changed')])
  const latest={...marker,attemptReportId:'new-report',reportDigest:'new-digest'}
  save({pendingTriage:null,pendingRecipient:{...latest,provider:'codex'},error:null,
    testEvidence:{...evidence,status:'passed',attemptReportId:latest.attemptReportId}})
  assert.deepEqual(await diagnostics(),[operator('test_result_replaced')])
})

for(const interruption of ['stop','model'])test('confirmed replacement survives a queued '+interruption,async t=>{
  const {app,read,save,call,activity,calls}=await recoveryFixture(t)
  const task=read(),{id,projectId}=activity
  const testRecipes={isolated:{mode:'isolated',command:'node',args:['--test','{paths}']}}
  app.store.put('projects',{...app.store.get('projects',projectId),testRecipes})
  save({stage:'quality',stageIndex:task.stages.indexOf('quality'),status:'blocked',plan:approvedRecoveryPlan(task),
    project:{...task.project,testRecipes},workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:true,
    pendingTriage:{stage:'quality',attemptReportId:'old-report',reportDigest:'old-digest'}})
  app.workflows.focusedTestRunner=async()=>({exitCode:0,durationMs:1,stdout:'',stderr:''})
  const preview=await app.command('task.tests.preview',{id,mode:'isolated'})
  const report=await app.command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:false})
  assert.equal(read().pendingRecipient.attemptReportId,report.attemptReportId)
  await call('resume',activity)
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.pendingRecipient,undefined)
  assert(queued.subscriptionRecipients.some(item=>item.attemptReportId===report.attemptReportId))
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
  if(interruption==='stop')await app.command('task.stop',{id})
  else{
    await app.command('task.model',{id,activityModel:{model:'gpt-reconfirmed'}})
    await runQueuedRecovery(app)
  }
  const paused=read()
  assert.equal(paused.status,interruption==='stop'?'interrupted':'blocked')
  assert.equal(paused.pendingTriage,undefined)
  assert.equal(paused.pendingRecipient,undefined)
  const fresh=await app.command('task.start-preview',{...activity,reviewDelegation:true})
  assert.equal(fresh.selection.reconfirmation.reason,'test_result_replaced')
  const row=await call('progress',activity)
  const hold=interruption==='stop'?'interrupted':'activity_model_changed'
  assert.deepEqual(row.autonomyDiagnostics,[operator(hold),operator('test_result_replaced')])
  assert(!JSON.stringify(row.autonomyDiagnostics).includes(report.attemptReportId))
  assert.deepEqual(read(),paused)
  const inspect=patch=>codes(activitySummary(app.store,{...paused,...patch}))
  assert(!inspect({subscriptionStartDigest:null}).includes('test_result_replaced'))
  assert(!inspect({subscriptionRecipients:paused.subscriptionRecipients.map(item=>({...item,baseline:'old'}))})
    .includes('test_result_replaced'))
  for(const field of ['pendingTriage','pendingRecipient']){
    const marker={stage:'quality',attemptReportId:'newer',reportDigest:'newer-digest'}
    assert(!inspect({[field]:marker}).includes('test_result_replaced'))
  }
  assert.equal(calls.length,0)
})

test('planning questions retain route consent and its originating connection until answered',async t=>{
  const impact={status:'not_applicable',reason:'Fixture scope',paths:[],targets:[],evidence:['file.txt']}
  const question={summary:'Confirm scope',documentation:{openApi:impact,other:impact},paths:[],proposals:[],
    findings:[],questions:['Which scope?'],validationGaps:[]}
  const {app,read,call,activity,ctx,calls}=await recoveryFixture(t,async()=>({status:'ready'}),[question])
  await app.command('task.start',{id:activity.id})
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  assert.equal(read().status,'awaiting_answers')
  assert.deepEqual(codes(await call('progress',activity)),['answer_required'])
  await call('change_model',{...activity,stage:'plan',provider:'claude'})
  const changed=read()
  assert.equal(changed.subscriptionGrantDigest,undefined)
  assert.equal(changed.pendingRouteChange.grant,digest([ctx.client,activity.projectId]))
  const origin=await call('progress',activity)
  assert.deepEqual(codes(origin),['route_confirmation_required','answer_required'])
  const peer=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
  const other=await dispatch({...ctx,client:peer},'factory_progress',activity)
  assert.deepEqual(codes(other),['originating_connection_required','route_confirmation_required'])
  assert.deepEqual(other.execution,origin.execution)
  assert.equal(other.reason,origin.reason)
  assert.equal(other.next,origin.next)
  assert(!JSON.stringify(other.autonomyDiagnostics).includes(changed.pendingRouteChange.grant))
  assert.deepEqual(read(),changed)
  await call('answer',{...activity,text:'Keep only the fixture implementation in scope'})
  assert.equal(read().pendingRouteChange,undefined)
  assert.deepEqual(codes(await call('progress',activity)),[])
  assert.equal(calls.length,1)
})

test('a provider failure follows only the effective route of the failed stage',async t=>{
  const {read,save,call,activity}=await recoveryFixture(t)
  const task=read()
  task.project.providerPolicy.stages={quality:'claude',review:'claude'}
  save({...task,status:'failed',stage:'quality',stageIndex:task.stages.indexOf('quality'),
    error:'claude: included_usage_exhausted',attempts:2})
  const progress=()=>call('progress',activity)
  assert.deepEqual((await progress()).autonomyDiagnostics,[{code:'subscription_quota',owner:'provider'}])
  await call('change_model',{...activity,stage:'review',provider:'codex'})
  assert.deepEqual(codes(await progress()),['subscription_quota','route_confirmation_required'])
  await call('change_model',{...activity,stage:'quality',provider:'codex'})
  const changed=await progress()
  assert.deepEqual(codes(changed),['route_confirmation_required'])
  assert.equal(changed.execution.providerBlock,'subscription_quota')
  assert.equal(changed.reason,'subscription_quota')
  assert.equal(changed.next,'wait_for_subscription_reset')
  for(const reason of ['login_required','personal_login_or_quota_unverified']){
    save({error:'claude: '+reason})
    assert.deepEqual(codes(await progress()),['route_confirmation_required'])
  }
})

test('only the current structured block identifies stale authority and the connection filter retains control',async t=>{
  const {app,read,save,call,activity,projects,ui,calls}=await recoveryFixture(t)
  const task=read()
  task.status='blocked'
  task.error=sentinel
  app.workflows.save(task,'blocked',{reason:'administrative_access_changed',stage:task.stage,private:sentinel})
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[operator('administrative_access_changed')])
  save({baseline:'changed'})
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
  save({...task,subscriptionGrantDigest:digest(['another-client',activity.projectId])})
  const mismatch=await call('progress',activity)
  assert.equal(mismatch.reason,'originating_connection_required')
  assert.equal(mismatch.next,'use_originating_connection_or_review_locally')
  assert(codes(mismatch).includes('originating_connection_required'))
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.eligible,[])
  assert.equal(diagnosis.next,mismatch.next)
  ui.confirm=()=>assert.fail('No approval dialog during diagnosis')
  await assert.rejects(call('activities',{projectId:'unshared'}),error=>error.code==='scope_required')
  projects.length=0
  await assert.rejects(call('progress',activity),error=>error.code==='scope_required')
  assert.equal(calls.length,0)
})

test('active, historical and unknown states suppress execution holds and handoff retains only human review',async t=>{
  const {app,task,calls}=makeSut(t)
  const summary=patch=>activitySummary(app.store,{...task,attempts:task.limits.maxAttempts,
    fullAuto:{policyDigest:sentinel,expiresAt:new Date(0).toISOString()},fullAutoBlock:'full_auto_authorization_changed',
    automaticHold:sentinel,finalDigest:task.baseline,...patch})
  for(const status of ['queued','running','completed','incomplete','unknown','awaiting_unknown'])
    assert.deepEqual(summary({status}).autonomyDiagnostics,[])
  for(const state of ['closed','archived'])
    assert.deepEqual(summary({status:'blocked',organization:{state}}).autonomyDiagnostics,[])
  const handoff=summary({status:'ready_for_manual_review',stage:'done'})
  assert.deepEqual(handoff.autonomyDiagnostics,[operator('human_review')])
  assert.equal(handoff.reason,null)
  assert.equal(handoff.next,'human_review')
  assert.equal(handoff.budget.warning,false)
  assert.deepEqual(summary({status:'ready_for_manual_review',finalDigest:'old'}).autonomyDiagnostics,[])
  const interrupted=summary({status:'interrupted'})
  assert(codes(interrupted).includes('interrupted'))
  assert(codes(interrupted).includes('full_auto_authorization_expired'))
  assert(!codes(interrupted).includes('full_auto_authorization_changed'))
  assert.equal(calls.length,0)
})

test('a pending local decision requires current evidence and never follows a conditional forecast',async t=>{
  const {app,task}=makeSut(t)
  const read=patch=>activitySummary(app.store,{...task,...patch}).autonomyDiagnostics
  const {approval,...plan}=approvedRecoveryPlan(task)
  const pending={status:'awaiting_plan_approval',stage:'plan',plan}
  assert.deepEqual(read({status:'draft'}),[])
  assert.deepEqual(read(pending),[operator('plan_approval')])
  assert.deepEqual(read({...pending,plan:{...plan,approval}}),[])
  assert.deepEqual(read({...pending,plan:{...plan,summary:'Changed after signing'}}),[])
  assert.deepEqual(read({...pending,fullAuto:{policyDigest:sentinel,expiresAt:null}}),[])
  assert.deepEqual(read({...pending,questions:[sentinel]}),[])
  const questions={...task,status:'awaiting_answers',questions:[sentinel]}
  checkpointQuestions(questions,questions.questions)
  assert.deepEqual(read(questions),[operator('answer_required')])
  assert.deepEqual(read({...questions,currentResearch:{id:sentinel}}),[])
  assert.deepEqual(read({...questions,questionCheckpoints:questions.questionCheckpoints.map(item=>({...item,status:'resolved'}))}),[])
  assert.deepEqual(read({status:'revision_required',stage:'documentation-check',error:sentinel}),[])
})

test('a current documentation extension is visible without changing legacy decision fields',async t=>{
  const {app,read,save,call,activity,calls,ui}=await recoveryFixture(t)
  const task=read()
  const instructionDigest=app.store.get('snapshots',task.snapshotId).digest
  const plan=approvedRecoveryPlan(task,{instructionDigest})
  const stage='documentation-check'
  const other={status:'required',paths:['README.md'],targets:['Describe the fixture'],reason:sentinel,evidence:['file.txt']}
  const result={paths:other.paths,questions:[],findings:[],proposals:[],documentation:{...plan.documentation,other}}
  const record={stage,baseline:task.baseline,result}
  save({stage,stageIndex:task.stages.indexOf(stage),status:'revision_required',error:documentationScopeHold,
    plan,results:[record]})
  const held=read()
  const preview=await app.command('task.scope-preview',{taskId:task.id})
  assert.deepEqual(preview.scope.added,other.paths)
  const events=app.store.events(task.id)
  ui.confirm=()=>assert.fail('A diagnostic must not request a decision')
  const progress=await call('progress',activity)
  for(const row of [activitySummary(app.store,held),progress]){
    assert.deepEqual(row.autonomyDiagnostics,[operator('documentation_scope')])
    assert(row.forecast.some(item=>item.reason==='documentation_scope' && item.when==='pending'))
    assert.equal(row.execution.humanDecision,'none')
    assert.equal(row.reason,null)
    assert.equal(row.next,'revision_required')
    assert(!JSON.stringify(row.autonomyDiagnostics).includes(sentinel))
  }
  const inspect=patch=>activitySummary(app.store,{...held,...patch}).autonomyDiagnostics
  const assessment=patch=>({results:[{...record,result:{...result,...patch}}]})
  const topic=patch=>assessment({documentation:{...result.documentation,other:{...other,...patch}}})
  const delegated={autoConduct:true,delegateProposals:true,
    plan:{...plan,approval:{...plan.approval,guideConsent:{digest:sentinel}}}}
  for(const patch of [{error:sentinel},{stageIndex:held.stageIndex+1},{results:[]},
    {results:[{...record,stage:'quality'}]},{results:[{...record,baseline:'old'}]},
    {plan:{...plan,summary:'Changed after approval'}},{plan:{...plan,approval:{digest:'old'}}},
    {questions:[sentinel]},{questionCheckpoints:[{status:'open'}]},assessment({questions:[sentinel]}),
    assessment({documentation:plan.documentation}),assessment({paths:[]}),topic({status:'current'}),
    topic({status:'human_decision'}),topic({evidence:[]}),assessment({documentation:null}),
    assessment({paths:['file.txt'],documentation:{...result.documentation,other:{...other,paths:['file.txt']}}}),
    {splitOwnedPaths:['file.txt']},{feedbackProtocol:1},{preventionFollowup:true},delegated,
    {currentResearch:{id:sentinel}},{workspaceInstall:{status:'running'}},
    {verificationPreparation:{status:'running'}},{automaticHold:sentinel},{pendingOutput:{stage}},
    {fullAuto:{policyDigest:sentinel,expiresAt:null}}]){
    assert.deepEqual(inspect(patch),[])
  }
  assert.deepEqual(inspect({...delegated,guideRevoked:true}),[operator('documentation_scope')])
  assert.deepEqual(read(),held)
  assert.deepEqual(app.store.events(task.id),events)
  assert.equal(calls.length,0)
})

test('guide consent suppresses only a fully selected extension without required OpenAPI',async t=>{
  const {app,read,save,call,activity,ui,calls}=await guidePlanningFixture(t)
  await call('decision',activity)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const planned=read()
  const [selected,other]=planned.plan.guideOffer.files
  ui.multi=()=>[selected.path]
  await call('decision',activity)
  const approved=read()
  assert.deepEqual(approved.plan.approval.guideConsent.files,[selected])
  const stage='documentation-check'
  const required=paths=>({status:'required',reason:'Document fixture',paths,targets:['Fixture'],evidence:['file.txt']})
  const hold=async(paths,openApi=approved.plan.documentation.openApi)=>{
    const result={paths:[...paths,...openApi.paths],questions:[],proposals:[],findings:[],
      documentation:{openApi,other:required(paths)}}
    save({stage,stageIndex:approved.stages.indexOf(stage),status:'revision_required',error:documentationScopeHold,
      results:[...approved.results,{stage,baseline:approved.baseline,result}]})
    const before=read()
    const row=await call('progress',activity)
    assert.deepEqual(read(),before)
    assert.equal(row.execution.humanDecision,'none')
    assert(!JSON.stringify(row.autonomyDiagnostics).includes(selected.path))
    return codes(row)
  }
  assert.deepEqual(await hold([selected.path]),[])
  assert.deepEqual(await hold([selected.path,other.path]),['documentation_scope'])
  const preview=await app.command('task.scope-preview',{taskId:activity.id})
  assert.deepEqual(preview.scope.added,[selected.path,other.path])
  assert.deepEqual(await hold([selected.path],required(['api.yaml'])),['documentation_scope'])
  assert.equal(calls.length,1)
})

test('only owned uncertain proposals suppress pending decisions, without touching recovery state',async t=>{
  const {app,read,save,activity,call,calls}=await recoveryFixture(t)
  const task=read()
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{title:sentinel,reason:sentinel,
    changes:[{path:'file.txt',content:sentinel}]},['file.txt'])
  save({stage:'execute',stageIndex:task.stages.indexOf('execute'),status:'awaiting_changes_approval',
    plan:approvedRecoveryPlan(task),delegateProposals:false,proposalIds:[proposal.id]})
  const diagnostics=async()=> (await call('progress',activity)).autonomyDiagnostics
  assert.deepEqual(await diagnostics(),[operator('proposal_approval')])
  app.store.put('proposals',{...proposal,digest:'stale'})
  assert.deepEqual(await diagnostics(),[])
  for(const status of ['applying','recovery_required']){
    const record={...proposal,status,error:sentinel,appliedPaths:['file.txt']}
    app.store.put('proposals',record)
    const before=read(),events=app.store.events(task.id)
    assert.deepEqual(await diagnostics(),[operator('operation_uncertain')])
    assert.deepEqual(await diagnostics(),[operator('operation_uncertain')])
    assert.deepEqual(app.store.get('proposals',proposal.id),record)
    assert.deepEqual(read(),before)
    assert.deepEqual(app.store.events(task.id),events)
  }
  app.store.put('proposals',{...proposal,status:'recovery_required',taskId:'another-task'})
  assert.deepEqual(await diagnostics(),[])
  app.store.put('proposals',{...proposal,status:'applied'})
  assert.deepEqual(await diagnostics(),[])
  save({proposalIds:['missing']})
  assert.deepEqual(await diagnostics(),[])
  assert.equal(calls.length,0)
})

for(const variant of ['assisted','exhausted','overlap','test-overlap'])test('applied simplification retains current findings: '+variant,async t=>{
  const assisted=variant==='assisted'
  const changed=variant==='test-overlap'?'first.test.js':'first.js'
  const overlap=variant==='overlap' || variant==='test-overlap'
  const repair=overlap?changed:'file.txt'
  const finding={rootCauseKey:'fixture-repair',title:'Correct fixture',severity:'required',disposition:'must_fix_in_scope',
    remediationSkill:'repo-execute',repairPaths:[repair],evidence:[repair],recommendation:'Correct the fixture'}
  const suggestion={title:'Simplify fixture',reason:'Remove duplication',changes:[{path:changed,content:'simplified'}]}
  const output={summary:'Simplify fixture',paths:[changed],questions:[],findings:[finding],proposals:[suggestion],validationGaps:[]}
  const {app,read,save,call,activity,calls}=await recoveryFixture(t,undefined,[output])
  const task=read()
  const frozen=app.store.get('snapshots',task.snapshotId)
  const content='Fixture simplification procedure'
  frozen.files.push({path:'.codex/skills/repo-simplify/SKILL.md',content,digest:digest(content)})
  frozen.digest=digest(frozen.files)
  app.store.put('snapshots',frozen)
  for(const path of ['file.txt',changed])writeFileSync(join(task.cwd,path),'implementation')
  task.baseline=workspaceDigest(task.cwd)
  const plan=approvedRecoveryPlan(task,{implementation:['file.txt',changed]})
  save({status:'queued',stage:'simplify',stageIndex:task.stages.indexOf('simplify'),baseline:task.baseline,plan,
    assistedConduct:assisted,autoConduct:!assisted,delegateProposals:true,lintBeforeReview:false,
    limits:{...task.limits,maxRemediationRounds:variant==='exhausted'?0:2}})
  await app.workflows.perform(read(),new AbortController())
  const pending=read()
  assert.equal(pending.status,'awaiting_changes_approval',pending.error)
  app.workflows.conduct(pending)
  await Promise.resolve()
  const applied=read()
  assert.equal(applied.status,'awaiting_findings_decision',applied.error)
  assert.notEqual(applied.baseline,task.baseline)
  const proof=applied.simplificationProof
  assert.equal(proof.baseline,task.baseline)
  assert.equal(proof.appliedBaseline,applied.baseline)
  const expected=variant==='exhausted'?[deficit('remediation_rounds',1,1,'exhausted')]:[operator('findings_decision')]
  const row=await call('progress',activity)
  assert.deepEqual(row.autonomyDiagnostics,expected)
  assert.equal(row.budget.projection.rounds,1)
  assert.deepEqual(read(),applied)
  const inspect=patch=>activitySummary(app.store,{...applied,...patch}).autonomyDiagnostics
  for(const patch of [{simplificationProof:null},{baseline:'unrelated'},{proposalIds:[]},
    {plan:{...plan,approval:{digest:'old'}}},{plan:{...plan,summary:'Changed plan'}},
    ...[{record:'old'},{baseline:'old'},{appliedBaseline:'old'},{planDigest:'old'},
      {proposals:[{...proof.proposals[0],digest:'old'}]}].map(change=>({simplificationProof:{...proof,...change}}))]){
    assert.deepEqual(inspect(patch),[])
  }
  const receipt=app.store.get('proposals',proof.proposals[0].id)
  for(const patch of [{taskId:'other'},{status:'pending'},{decision:{decision:'approve',digest:'old'}},
    {appliedPaths:[]},{changes:[{...receipt.changes[0],after:'changed'}]}]){
    app.store.put('proposals',{...receipt,...patch})
    assert.deepEqual(inspect({}),[])
  }
  app.store.put('proposals',receipt)
  assert.deepEqual(inspect({}),expected)
  assert(!JSON.stringify(row.autonomyDiagnostics).includes(changed))
  assert.equal(applied.remediationRounds,0)
  if(variant==='exhausted'){
    assert.deepEqual(inspect({limits:{...applied.limits,maxRemediationRounds:2}}),[])
    assert.deepEqual(inspect({simplificationProof:null,attempts:applied.limits.maxAttempts}),
      [deficit('attempts',0,0,'exhausted')])
  }
  if(overlap){
    const fullAuto={policyDigest:sentinel,expiresAt:null}
    save({fullAuto})
    assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
    save({fullAuto:undefined})
    const isolated={mode:'isolated',command:'node',args:['--test','{paths}']}
    const eligible={testBeforeReview:true,project:{...applied.project,testRecipes:{isolated}}}
    assert.deepEqual(inspect(eligible),variant==='test-overlap'?[]:expected)
    assert.deepEqual(inspect({...eligible,risk:'red'}),expected)
    assert.deepEqual(inspect({...eligible,stages:applied.stages.filter(stage=>stage!=='quality')}),expected)
    if(variant==='test-overlap'){
      save(eligible)
      const preview=t.mock.method(app.workflows,'isolatedDecision',async()=>null)
      const before=read(),events=app.store.events(task.id)
      assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
      assert.equal(preview.mock.callCount(),0)
      assert.deepEqual(read(),before)
      assert.deepEqual(app.store.events(task.id),events)
      app.workflows.conduct(read())
      await Promise.resolve()
      assert.equal(preview.mock.callCount(),1)
      assert.equal(app.store.journal(task.id).last.type,'resolution_verification_incomplete')
      assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,expected)
      assert.equal(preview.mock.callCount(),1)
      assert.deepEqual(read(),before)
      for(let n=0;n<2;n++){
        const budget=budgetView(read(),app.store.stageUsageEvents(task.id))
        await app.command('task.budget',{taskId:task.id,digest:budget.digest,note:'Synthetic budget change only',
          limits:{maxAttempts:read().limits.maxAttempts+1}})
        assert.equal(app.store.journal(task.id).last.type,'budget_increased')
        const after=read(),journal=app.store.events(task.id)
        assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,expected)
        app.store.journal(task.id,true)
        assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,expected)
        assert.equal(preview.mock.callCount(),1)
        assert.deepEqual(read(),after)
        assert.deepEqual(app.store.events(task.id),journal)
      }
      save({fullAuto:{policyDigest:sentinel,expiresAt:null}})
      assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
      save({fullAuto:undefined})
      app.store.event(read(),'proposal_decided',{stage:'simplify'})
      assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
    }
  }
  assert.equal(calls.length,1)
})

test('automatic conduct evaluates complete causal clusters before suppressing manual triage',async t=>{
  const {app,read,save,call,activity,calls,ui}=await recoveryFixture(t)
  const task=read()
  const stage='quality'
  const plan=approvedRecoveryPlan(task)
  const required={rootCauseKey:sentinel,title:'Required fixture repair',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:['file.txt'],evidence:['file.txt']}
  const optional={...required,title:'Optional fixture observation',severity:'optional',disposition:'optional'}
  const record=items=>{
    const result={summary:sentinel,questions:[],findings:items.map(item=>({...item})),validationGaps:[]}
    identifyFindings({...task,stage},result)
    return {stage,baseline:task.baseline,result}
  }
  const mixed=record([required,optional])
  const [first,second]=mixed.result.findings
  assert.equal(first.id,second.id)
  save({stage,stageIndex:task.stages.indexOf(stage),status:'awaiting_findings_decision',plan,
    autoConduct:true,delegateProposals:true,results:[mixed]})
  app.workflows.conduct(read())
  const held=read()
  assert.equal(held.status,'awaiting_findings_decision')
  assert.equal(held.remediationRounds,0)
  assert(!held.automaticHold)
  const events=app.store.events(task.id)
  ui.confirm=()=>assert.fail('Reading a finding decision must not open a dialog')
  const expected=[operator('findings_decision')]
  const progress=await call('progress',activity)
  assert.deepEqual(progress.autonomyDiagnostics,expected)
  assert.deepEqual((await call('activities',{projectId:task.projectId})).activities[0].autonomyDiagnostics,expected)
  assert(!JSON.stringify(progress.autonomyDiagnostics).includes(sentinel))
  assert.deepEqual(read(),held)
  assert.deepEqual(app.store.events(task.id),events)
  const inspect=patch=>activitySummary(app.store,{...held,...patch}).autonomyDiagnostics
  assert.deepEqual(inspect({results:[record([required,{...optional,rootCauseKey:'independent'}])]}),[])
  assert.deepEqual(inspect({results:[record([required,{...required,title:'Second required repair'}])]}),[])
  assert.deepEqual(inspect({results:[record([optional])]}),[])
  assert.deepEqual(inspect({results:[{...mixed,baseline:'previous'}]}),[])
  const decision={baseline:held.baseline,decision:'accept',ids:[first.id]}
  assert.deepEqual(inspect({findingDecisions:[decision]}),[])
  assert.deepEqual(inspect({findingDecisions:[{...decision,baseline:'previous'}]}),expected)
  assert.deepEqual(inspect({autoConduct:false,assistedConduct:true}),expected)
  const hold={kind:'recurring_findings',message:'Fixture hold',baseline:held.baseline,round:0,causes:[sentinel]}
  assert.deepEqual(inspect({automaticHold:hold.message,automaticHoldContext:hold}),[operator('recurring_findings')])
  const invalid=record([required,{...required,rootCauseKey:'other'},optional])
  invalid.result.findings[0].id=''
  assert.deepEqual(inspect({results:[invalid],automaticHold:hold.message,automaticHoldContext:hold}),[])
  save({fullAuto:{policyDigest:sentinel,expiresAt:null}})
  const protectedRow=await call('progress',activity)
  assert.equal(protectedRow.fullAuto,true)
  assert.deepEqual(protectedRow.autonomyDiagnostics,[])
  assert.equal(protectedRow.reason,'full_auto_findings_review')
  assert.equal(calls.length,0)
})

test('external failures still require manual triage under automatic conduct',async t=>{
  const {app,read,save,call,activity,calls}=await recoveryFixture(t)
  const task=read()
  save({status:'ready_for_manual_review',stage:'done',stageIndex:task.stages.length,finalDigest:task.baseline,
    autoConduct:true,delegateProposals:true,plan:approvedRecoveryPlan(task)})
  await app.command('validation.failure',{taskId:task.id,digest:task.baseline,reference:'ci/fixture-1',
    failures:[{title:'Fixture failed',recommendation:'Inspect the fixture',paths:[]}]})
  const held=read()
  assert.equal(held.status,'awaiting_findings_decision')
  const record=held.results.at(-1)
  assert.equal(record.stage,'validation.failure')
  const [finding]=record.result.findings
  assert.equal(finding.repairPaths,undefined)
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[operator('findings_decision')])
  const inspect=patch=>codes(activitySummary(app.store,{...held,...patch}))
  assert.deepEqual(inspect({fullAuto:{policyDigest:sentinel,expiresAt:null}}),[])
  assert.deepEqual(inspect({findingDecisions:[{baseline:held.baseline,decision:'accept',ids:[finding.id]}]}),[])
  const review={...record,stage:'quality',result:{...record.result,findings:[{...finding,
    disposition:'must_fix_in_scope',repairPaths:['file.txt'],remediationSkill:'repo-execute'}]}}
  assert.deepEqual(inspect({stage:'quality',stageIndex:task.stages.indexOf('quality'),results:[review]}),[])
  assert.deepEqual(read(),held)
  assert.equal(calls.length,0)
})

test('revoked Full Auto authority stays blocked through real administrative dispatch',async t=>{
  const {app,project,repository,ctx,call,calls,ui}=await recoveryFixture(t)
  for(const skill of ['repo-simplify','repo-delivery-understanding','repo-openapi-docs']){
    const dir=join(repository,'.codex','skills',skill)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const projectId=project.id
  const policy=await app.command('full-auto.preview',{projectId,client:ctx.client,paths:['file.txt']})
  await app.command('full-auto.enable',{projectId,digest:policy.digest,confirm:true})
  const started=await call('full_auto',{projectId,goal:'Update the synthetic fixture'})
  assert.equal(started.started,true)
  const activity={projectId,id:started.id}
  assert.deepEqual((await call('progress',activity)).autonomyDiagnostics,[])
  await app.command('full-auto.disable',{projectId,digest:policy.digest})
  await runQueuedRecovery(app)
  const before=app.store.get('tasks',started.id)
  assert.equal(before.status,'blocked')
  assert.equal(before.fullAutoBlock,'full_auto_authorization_changed')
  ui.confirm=()=>assert.fail('No local confirmation from status reads')
  const progress=await call('progress',activity)
  assert.equal(progress.fullAuto,true)
  assert.equal(progress.reason,'full_auto_hold')
  assert.equal(progress.next,'review_locally')
  assert.deepEqual(progress.autonomyDiagnostics,[operator('full_auto_authorization_changed')])
  assert(!Object.hasOwn(progress,'policyDigest'))
  assert(!Object.hasOwn(progress,'authorizationExpiresAt'))
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.eligible,[])
  assert.equal(diagnosis.next,'review_locally')
  assert.deepEqual(app.store.get('tasks',started.id),before)
  assert.equal(calls.length,0)
})

test('invalid counts and unknown providers cannot introduce private diagnostic fields',()=>{
  const task={status:'blocked',stage:'plan',attempts:2,remediationRounds:0,
    limits:{maxAttempts:3,maxRemediationRounds:0,maxCallsPerProvider:1},error:sentinel}
  const projection={minimumAttempts:3,projectedAttempts:3,rounds:0,
    used:{[sentinel]:99},minimumCalls:{[sentinel]:99},calls:{[sentinel]:100}}
  const inspect=p=>autonomyDiagnostics(task,{projection:p},[],{providerBlock:sentinel},
    {block:sentinel,now:0,proposal:null})
  assert.deepEqual(inspect(projection),[])
  for(const invalid of [-1,1.5,Infinity,NaN,Number.MAX_SAFE_INTEGER+1,'4']){
    assert.deepEqual(inspect({...projection,minimumAttempts:invalid,projectedAttempts:5,
      rounds:invalid,used:{codex:invalid},calls:{codex:4}}),[])
  }
  const all=Object.fromEntries(['codex','claude','gemini','openai-compatible'].map(provider=>[provider,2]))
  const entries=inspect({...projection,minimumCalls:all,calls:all})
  assert.deepEqual(entries.map(item=>item.provider),Object.keys(all))
  assert(entries.length<=16)
  assert(!JSON.stringify(entries).includes(sentinel))
  assert(entries.every(item=>Object.values(item).every(value=>typeof value==='string' || Number.isSafeInteger(value))))
})

test('detailed pagination respects UTF-8 limits and rejects cursors after a changed revision',async t=>{
  const {app,read,call,activity}=await recoveryFixture(t)
  const task=read()
  const projectId=activity.projectId
  for(let index=0;index<65;index++){
    app.store.put('tasks',{...task,id:'diagnostic-'+index,status:'interrupted',kind:'Synthetic 漢字 '+index,
      attempts:task.limits.maxAttempts,goal:sentinel,error:sentinel})
  }
  const input={projectId,status:['interrupted'],count:true}
  const first=await call('activities',input)
  assert(first.nextCursor)
  const ids=new Set()
  let page=first
  for(;;){
    assert(size(page)<=90000)
    assert.equal(page.total,65)
    for(const row of page.activities){
      assert(!ids.has(row.id))
      ids.add(row.id)
      assert(codes(row).includes('interrupted'))
      assert(!JSON.stringify(row.autonomyDiagnostics).includes(sentinel))
    }
    if(!page.nextCursor)break
    page=await call('activities',{...input,cursor:page.nextCursor})
  }
  assert.equal(ids.size,65)
  const changed=app.store.get('tasks',first.activities[0].id)
  app.store.put('tasks',{...changed,updatedAt:new Date(Date.parse(changed.updatedAt)+1000).toISOString()})
  await assert.rejects(call('activities',{...input,cursor:first.nextCursor}),error=>error.code==='cursor_stale')
  const compact=await call('activities',{...input,compact:true})
  assert(compact.activities.every(row=>!Object.hasOwn(row,'autonomyDiagnostics')))
})
