import test from 'node:test'
import assert from 'node:assert/strict'
import { activityProgress, activityTiming, timingTransition, objectiveMetrics, flowMetrics, inspectedFile, providerNotice, watchTask } from '../src/activity-progress.mjs'
import { budgetView, remediationEstimate } from '../src/task-recovery.mjs'
import { internalCorrection, internalSourceCandidate, remediationTail } from '../src/documentation.mjs'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspaceDigest } from '../src/files.mjs'
import { makeSut as makeWorkspaceSut } from './parity-fixture.mjs'

function makeSut() {
  const task = {status:'running',stage:'execute',limits:{minutes:45}}
  const events = []
  function record(type,data) { events.push({type,data,at:new Date(events.length * 60000).toISOString()}) }
  return { task, record, read:()=>activityProgress(task,events), metrics:()=>flowMetrics(task,events,[]) }
}

test('local history respects project, profile, model and accounting basis without changing approval identity',t=>{
  const {app,task}=makeWorkspaceSut(t)
  const current={...task,project:{...task.project,activityModel:{model:'gpt-5'}},stage:'plan',stages:['plan'],stageIndex:0}
  const sample={stage:'plan',attemptId:'one',requestedRuntime:{provider:'codex',model:'gpt-5'},usage:{input_tokens:1200,cached_input_tokens:200,output_tokens:100}}
  const before=budgetView(current,[],app.store)
  assert.equal(before.projection.rows[0].sample,null)
  for(const [id,patch] of [['other-project',{projectId:'foreign'}],['other-profile',{profile:'code-review'}],
    ['other-basis',{limits:{...task.limits,tokenBasis:'total'}}],['other-model',{results:[{...sample,requestedRuntime:{provider:'codex',model:'gpt-4'}}]}]]){
    app.store.put('tasks',{...current,id,status:'completed',results:[sample],...patch})
  }
  assert.equal(budgetView(current,[],app.store).projection.rows[0].sample,null)
  app.store.put('tasks',{...current,id:'comparable',status:'completed',results:[sample,sample]})
  const after=budgetView(current,[],app.store)
  assert.equal(after.digest,before.digest)
  assert.deepEqual(after.projection.rows[0].sample,{low:1100,high:1100,count:1,unknownCache:false,source:'local_history'})
  assert.equal(after.projection.tokens.uncertain,true)
  assert.equal(after.projection.countedTokens,0)
  assert.deepEqual(app.store.events(task.id).filter(event=>event.type==='runtime_selected'),[])
})

for(const change of ['unchanged','scheduled','reset'])test('start forecast follows the selected model: '+change,async t=>{
  const {app,task}=makeWorkspaceSut(t,[],async()=>({status:'ready'}))
  await app.command('task.validation-check',{id:task.id})
  const current=app.store.get('tasks',task.id)
  const sample=(model,tokens,attemptId)=>({stage:'plan',attemptId,requestedRuntime:{provider:'codex',model},
    usage:{input_tokens:tokens,cached_input_tokens:0,output_tokens:0}})
  const project={...current.project,model:'gpt-inherited',activityModel:{model:'gpt-previous'}}
  const configured={...current,project,status:'interrupted',stage:'plan',stageIndex:0,stages:['plan'],
    limits:{...current.limits,tokens:5000},results:[sample('gpt-previous',1000,'own')]}
  app.store.put('tasks',configured)
  for(const [model,tokens] of [['gpt-previous',2000],['gpt-scheduled',8000],['gpt-inherited',3000]]){
    app.store.put('tasks',{...configured,id:'history-'+model,status:'completed',results:[sample(model,tokens,'history')]})
  }
  const before=budgetView(configured,[],app.store)
  if(change!=='unchanged')app.store.put('scheduled-models',{id:task.id,pending:true,
    settings:change==='reset'?{}:{model:'gpt-scheduled'}})
  const saved=app.store.get('tasks',task.id)
  const pending=app.workflows.scheduledModel(task.id)
  const events=app.store.events(task.id)
  const preview=await app.command('task.start-preview',{id:task.id,projectId:task.projectId,reviewDelegation:true})
  const expected=change==='unchanged'?['gpt-previous',1000]:change==='scheduled'?['gpt-scheduled',8000]:['gpt-inherited',3000]
  assert.equal(preview.selection.stages[0].model,expected[0])
  assert.equal(preview.projection.rows[0].sample.low,expected[1])
  assert.equal(preview.projection.rows[0].sample.high,expected[1])
  assert.equal(preview.projection.rows[0].sample.source,change==='unchanged'?undefined:'local_history')
  assert.equal(preview.projection.tokens.uncertain,true)
  assert.equal(preview.projection.countedTokens,1000)
  assert.equal(preview.projection.risks.tokens,change==='scheduled')
  assert.equal(preview.projection.warning,change==='scheduled')
  const after=budgetView(saved,[],app.store)
  assert.equal(after.digest,before.digest)
  assert.deepEqual(after.projection,preview.projection)
  assert.deepEqual(app.store.get('tasks',task.id),saved)
  assert.deepEqual(app.workflows.scheduledModel(task.id),pending)
  assert.deepEqual(app.store.events(task.id),events)
})

test('stage clock and last operation survive token events and reset on a new attempt',()=>{
  const { record,read }=makeSut()
  record('stage_started',{stage:'execute'})
  record('model',{type:'activity',itemType:'command_execution',phase:'completed',file:'DeleteCampaignsService.ts'})
  const observed=read()
  record('model',{type:'usage'});record('model',{type:'activity',itemType:'reasoning'})
  assert.deepEqual(read(),observed);assert.equal(read().limitMinutes,45)
  record('model',{type:'provider_notice',kind:'retry'})
  assert.equal(read().providerNotice,'retry');assert.deepEqual(read().lastAction,observed.lastAction)
  record('stage_started',{stage:'execute'})
  assert.equal(read().lastAction.kind,'stage_started');assert.equal(read().providerNotice,null)
  assert.notEqual(read().startedAt,observed.startedAt)
})

test('pending file count includes only distinct paths that still need a decision',()=>{
  const {task}=makeSut();task.status='awaiting_changes_approval'
  const proposal=(status,...paths)=>({status,changes:paths.map(path=>({path}))})
  const view=activityProgress(task,[],[proposal('applied','old'),proposal('pending','file'),proposal('deferred','file','another')])
  assert.deepEqual(view,{pendingFiles:2})
})

test('progress exposes a safe file label only for a known read and classifies explicit provider reports',()=>{
  assert.equal(inspectedFile("sed -n '1,50p' src/Example.ts"),'Example.ts')
  assert.equal(inspectedFile('/bin/bash -lc "cat src/Example.ts"'),'Example.ts')
  for(const command of ['cat .env','cat file.ts; echo secret','cat private/auth.json','env','cat /tmp/token.txt'])assert.equal(inspectedFile(command),null)
  assert.equal(providerNotice('Selected model is at capacity'),'capacity')
  assert.equal(providerNotice('Reconnecting... 2/5'),'retry')
  assert.equal(providerNotice('Request timed out'),'timeout')
})

test('monitor emits only stage transitions and returns at a decision',async()=>{
  const stages=['execute','execute','quality','quality']
  const statuses=['running','running','running','awaiting_findings_decision']
  const emitted=[]
  const read=async()=>({stage:stages.shift(),status:statuses.shift(),attempts:1,lastEvent:{privateText:'provider details'}})
  await watchTask(read,line=>emitted.push(JSON.parse(line)),async()=>{})
  assert.deepEqual(emitted.map(view=>[view.stage,view.status]),[['execute','running'],['quality','running'],['quality','awaiting_findings_decision']])
  assert.ok(emitted.every(view=>!('lastEvent' in view)))
})

test('stage timing ends at the first recorded outcome and excludes waits between attempts',()=>{
  const {record,metrics}=makeSut()
  record('stage_started',{stage:'quality'})
  record('failed',{})
  record('stage_started',{stage:'quality'})
  record('stage_output_recorded',{})
  record('stage_finished',{})
  record('proposal_revised',{})
  record('stage_started',{stage:'review'})
  assert.deepEqual(metrics().measuredStageSeconds,{quality:120})
  assert.equal(metrics().proposalRevisions,1)
})

test('read activity sums recorded attempts by stage and leaves unrecorded stages absent',()=>{
  const {record,metrics}=makeSut()
  const reads=(calls,batchCalls,batchItems,rejectedItems)=>record('model',{type:'read_activity',calls,batchCalls,batchItems,rejectedItems})
  record('stage_started',{stage:'plan'})
  record('stage_output_recorded',{})
  assert.deepEqual(metrics().readActivity,{})
  record('stage_started',{stage:'execute'})
  reads(5,2,7,1)
  record('failed',{})
  record('stage_started',{stage:'execute'})
  record('interrupted',{})
  // Cancellation can be journaled before the provider run finishes its cleanup.
  reads(3,0,0,0)
  record('stage_started',{stage:'quality'})
  record('model',{type:'usage'})
  reads(1,1,2,0)
  record('stage_output_recorded',{})
  assert.deepEqual(metrics().readActivity,{
    execute:{attempts:2,calls:8,batchCalls:2,batchItems:7,rejectedItems:1},
    quality:{attempts:1,calls:1,batchCalls:1,batchItems:2,rejectedItems:0},
  })
  assert.deepEqual(metrics().repeatedStages,{execute:1})
})

test('time to usable output measures creation of the version eventually applied',()=>{
  const task = {...makeSut().task,id:'current',createdAt:'2026-01-01T00:00:00Z'}
  const proposal = (taskId,status,seconds) => ({taskId,status,createdAt:new Date(Date.parse(task.createdAt)+seconds*1000).toISOString()})
  const records = [proposal('other','applied',1),proposal('current','superseded',3),proposal('current','pending',6)]
  assert.equal(flowMetrics(task,[],records).firstUsableProposalSeconds,null)
  records.unshift({...proposal('current','applied',10),appliedAt:'2026-01-01T01:00:00Z'})
  const events = [{type:'stage_finished',data:{status:'awaiting_changes_approval'},at:'2026-01-01T00:00:03Z'},
    {type:'stage_finished',data:{status:'ready_for_manual_review'},at:'2026-01-01T01:01:00Z'}]
  const result = flowMetrics(task,events,records)
  assert.equal(result.firstHandoffSeconds,3660)
  assert.equal(result.firstAppliedSeconds,3600)
  assert.equal(result.lastApplicationToHumanReviewSeconds,60)
  assert.equal(result.firstProposalSeconds,3)
  assert.equal(result.firstUsableProposalSeconds,10)
})

test('review metrics distinguish inherited coverage and repeated findings across reviews',()=>{
  const {task} = makeSut()
  task.priorReview = {findings:[{rootCauseKey:'existing'}]}
  const findings = [{rootCauseKey:'existing'},{rootCauseKey:'new'}]
  const reviewAssessment = {coverage:[{path:'edit'},{path:'peer',inheritedFrom:'parent'}]}
  task.results = ['quality','review'].map(stage=>({stage,baseline:'current',result:{findings,reviewAssessment}}))
  const metrics = flowMetrics(task,[],[])
  assert.deepEqual(metrics.reviewPasses.map(({inspectedPaths,inheritedPaths,newFindings,repeatedFindings})=>
    [inspectedPaths,inheritedPaths,newFindings,repeatedFindings]),[[1,1,1,1],[1,1,0,2]])
  assert.equal(metrics.lastApplicationToHumanReviewSeconds,null)
})

test('forecast includes both remediation skills and the configured review tail without increasing limits',()=>{
  const task={...makeSut().task,stage:'quality',status:'awaiting_findings_decision',target:'workspace',plan:{},documentation:{},attempts:5,
    stages:['review','plan','execute','simplify','documentation-check','openapi','quality','review','understanding'],
    limits:{maxAttempts:12,maxRemediationRounds:2},remediationRounds:0,
    results:[{result:{findings:[{severity:'required',remediationSkill:'repo-openapi-docs'},{severity:'required',remediationSkill:'repo-execute'}]}}]}
  assert.equal(remediationEstimate(task).projectedAttempts,13)
  assert.equal(remediationEstimate(task).minimumAttempts,10)
  assert.deepEqual(remediationEstimate(task).conditionalStages,['simplify','documentation-check','openapi'])
  task.attempts=11
  task.results[0].result.findings.pop()
  assert.deepEqual(remediationEstimate(task),{projectedAttempts:15,additionalAttempts:3,stages:['remediate','quality','review','understanding']})
  assert.equal(task.limits.maxAttempts,12)
})

for(const stage of ['simplify','understanding'])test(stage+' findings forecast the full correction route at the round cap',()=>{
  const {task}=makeSut()
  const stages=['plan','execute','simplify','documentation-check','quality','review','understanding']
  const findings=[{severity:'required',repairPaths:['file.txt']},{severity:'optional',remediationSkill:'repo-openapi-docs'}]
  Object.assign(task,{stage,stageIndex:stages.indexOf(stage),stages,status:'awaiting_findings_decision',target:'workspace',
    attempts:7,remediationRounds:1,limits:{maxAttempts:12,maxRemediationRounds:1,tokens:1000},
    project:{providerPolicy:{provider:'codex',stages:{remediate:'gemini'}}},autoConduct:true,delegateProposals:true,
    plan:{paths:['file.txt','api.yaml'],documentation:{openApi:{paths:['api.yaml']},other:{paths:[]}}},
    documentation:{},results:[{stage,result:{findings}}]})
  const before=structuredClone(task)
  const full=['remediate','simplify','documentation-check','quality','review','understanding']
  const {projection,remediationEstimate:estimate}=budgetView(task)
  assert.deepEqual(estimate.stages,full)
  assert.deepEqual(projection.rows.map(row=>row.stage),full)
  assert.equal(projection.minimumAttempts,13)
  assert.equal(projection.projectedAttempts,13)
  assert.deepEqual(projection.minimumCalls,{gemini:1,codex:5})
  assert.equal(projection.rounds,2)
  assert.equal(projection.risks.rounds,true)
  assert.equal(projection.risks.attempts,true)
  assert.deepEqual(task,before)
  findings.push({severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml']})
  const mixed=budgetView(task).projection
  assert.deepEqual(mixed.rows.map(row=>row.stage),['remediate',...full])
  assert.equal(mixed.minimumCalls.gemini,2)
  assert.equal(mixed.minimumAttempts,14)
  assert.equal(mixed.rounds,2)
  Object.assign(task,{stage:'remediate',status:'awaiting_changes_approval',attempts:8,remediationRounds:2,
    pendingDocumentationRemediation:{findings:[findings.at(-1)]},proposedRemediationPaths:['file.txt'],reviewDelta:null})
  const pending=budgetView(task).projection
  assert.deepEqual(pending.rows.map(row=>row.stage),full)
  assert.equal(pending.minimumAttempts,14)
  assert.equal(pending.rounds,2)
  assert.equal(task.limits.maxRemediationRounds,1)
})

for(const assess of [false,true])for(const checks of [['quality','review'],['quality'],['review']]){
  test(`review-fix forecasts only final ${checks.join(' and ')} with assessment=${assess}`,()=>{
    const {task}=makeSut()
    const tail=[...checks,'understanding']
    const reconciliation=['simplify',...(assess?['documentation-check']:[])]
    const stages=['review','plan','execute',...reconciliation,...tail]
    const stage=checks[0]
    const finding={severity:'required',remediationSkill:'repo-execute',repairPaths:['README.md']}
    Object.assign(task,{profile:'review-fix',target:'workspace',stage,stageIndex:stages.lastIndexOf(stage),stages,
      status:'awaiting_findings_decision',autoConduct:true,delegateProposals:true,attempts:5,remediationRounds:0,
      limits:{maxAttempts:15,maxRemediationRounds:2,tokens:1000},
      project:{providerPolicy:{provider:'codex',stages:{quality:'gemini',review:'claude'}}},
      plan:{paths:['file.txt','README.md','fixture.test.mjs','api.yaml'],approval:{digest:'approved'},
        documentation:{openApi:{paths:['api.yaml']},other:{paths:['README.md']}}},
      documentation:assess?{other:{status:'current'}}:null,results:[{stage,result:{findings:[finding]}}]})
    const calls={codex:1,...(checks.includes('quality')?{gemini:1}:{}),...(checks.includes('review')?{claude:1}:{})}
    function check(expected,expectedCalls,conditional=[]){
      const before=structuredClone(task)
      const {projection,remediationEstimate:estimate}=budgetView(task)
      assert.deepEqual(estimate,remediationEstimate(task))
      assert.deepEqual(estimate.stages,expected)
      assert.deepEqual(estimate.conditionalStages??[],conditional)
      assert.deepEqual(projection.rows.map(row=>row.stage),expected)
      assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),conditional)
      assert.deepEqual(projection.calls,expectedCalls)
      assert.deepEqual(projection.minimumCalls,{...expectedCalls,codex:expectedCalls.codex-conditional.length})
      assert.equal(projection.minimumAttempts,task.attempts+expected.length-conditional.length)
      assert.equal(projection.projectedAttempts,task.attempts+expected.length)
      assert.deepEqual(task,before)
    }
    check(['documentation',...tail],{...calls,codex:2})
    Object.assign(task,{stage:'documentation',status:'queued',remediationRounds:1,documentationOnlyRemediation:true,
      findingBatches:[{stage:'documentation',paths:['README.md']}],reviewDelta:{paths:[],proposalIds:[]}})
    check(['documentation',...tail],{...calls,codex:2})
    Object.assign(task,{status:'awaiting_changes_approval',attempts:6,proposedRemediationPaths:['README.md']})
    check(tail,calls)
    Object.assign(task,{stage:'remediate',findingBatches:[{stage:'remediate'}],documentationOnlyRemediation:false,
      proposedRemediationPaths:['fixture.test.mjs']})
    if(!assess)check([...reconciliation,...tail],{...calls,codex:1+reconciliation.length})
    task.documentation={other:{status:'current'}}
    check(tail,calls)
    task.proposedRemediationPaths=['api.yaml']
    check(tail,calls)
    task.proposedRemediationPaths=['file.txt']
    task.proposedInternalCorrection=true
    check([...reconciliation,...tail],{...calls,codex:1+reconciliation.length},reconciliation)
    assert.deepEqual(remediationTail(task,['file.txt'],true),tail)
    assert.deepEqual(remediationTail({...task,stages:['review','plan','execute','simplify','understanding']},['fixture.test.mjs']),[])
  })
}

test('focused continuation forecasts restore Quality once and retain provider positions without changing the task',()=>{
  const {task}=makeSut()
  const stages=['plan','execute','simplify','documentation-check','quality','review','skill:check','skill:check','understanding']
  const customSteps=stages.map((stage,index)=>({stage,provider:index===4?'gemini':index===6?'claude':index===7?'openai-compatible':'codex'}))
  const reduced=stages.filter(stage=>stage!=='quality')
  const findings=[{severity:'required',remediationSkill:'repo-execute',repairPaths:['file.txt']}]
  Object.assign(task,{stage:'understanding',stageIndex:reduced.indexOf('understanding'),stages:reduced,customSteps,
    status:'awaiting_findings_decision',target:'workspace',continuationReview:{toBaseline:'reviewed'},baseline:'reviewed',
    attempts:7,remediationRounds:0,plan:{paths:['file.txt']},documentation:{},project:{providerPolicy:{provider:'codex'}},
    limits:{maxAttempts:14,maxRemediationRounds:1,maxCallsPerProvider:5,tokens:1000},
    results:[{stage:'understanding',result:{findings}}]})
  const events=Array.from({length:5},(_,index)=>({type:'runtime_selected',data:{attemptId:'used-'+index,stage:'quality',provider:'gemini'}}))
  const tail=stages.slice(2)
  for(const pending of [false,true]){
    if(pending)Object.assign(task,{stage:'remediate',status:'awaiting_changes_approval',attempts:8,remediationRounds:1,
      proposedRemediationPaths:['file.txt'],reviewDelta:null})
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task,events)
    const expected=pending?tail:['remediate',...tail]
    assert.deepEqual(estimate.stages,expected)
    assert.deepEqual(remediationEstimate(task),estimate)
    assert.deepEqual(projection.rows.map(row=>row.stage),expected)
    assert.deepEqual(projection.rows.filter(row=>row.stage==='skill:check').map(row=>row.provider),['claude','openai-compatible'])
    assert.deepEqual(projection.calls,{codex:pending?4:5,gemini:1,claude:1,'openai-compatible':1})
    assert.deepEqual(projection.minimumCalls,projection.calls)
    assert.equal(projection.projectedAttempts,15)
    assert.equal(projection.minimumAttempts,15)
    assert.equal(estimate.additionalAttempts,1)
    assert.equal(projection.rounds,1)
    assert.equal(projection.risks.attempts,true)
    assert.deepEqual(projection.risks.providers,['gemini'])
    assert.deepEqual(task,before)
  }
  assert.deepEqual(remediationEstimate({...task,stages}).stages,tail)
  assert.deepEqual(remediationEstimate({...task,continuationReview:null}).stages,reduced.slice(2))
  const lint={...task,stageIndex:reduced.indexOf('review'),localLintRepair:{returnStage:'review'}}
  assert.deepEqual(budgetView(lint,events).projection.rows.map(row=>row.stage),reduced.slice(lint.stageIndex))
  const running={...task,stage:'review',stageIndex:reduced.indexOf('review'),status:'queued'}
  assert.deepEqual(budgetView(running,events).projection.rows.map(row=>row.stage),reduced.slice(running.stageIndex))
})

for(const kind of ['documentation','artifact','mixed'])test('plan projection respects reserved paths for '+kind,()=>{
  const {task}=makeSut()
  const documentation={openApi:{status:'not_applicable',paths:[]},other:{status:'not_applicable',paths:[]}}
  if(kind!=='artifact')documentation.other={status:'required',paths:['README.md']}
  const externalArtifacts=kind==='documentation'?[]:[{path:'generated.sql'}]
  const paths=[...documentation.other.paths,...externalArtifacts.map(item=>item.path)]
  if(kind==='mixed')paths.push('file.txt')
  const stages=['plan','execute','simplify','documentation-check','quality','review','understanding']
  Object.assign(task,{target:'workspace',status:'awaiting_plan_approval',stage:'plan',stageIndex:0,stages,attempts:1,
    plan:{paths,documentation,externalArtifacts},results:[],limits:{maxAttempts:6,maxRemediationRounds:1,maxCallsPerProvider:5,tokens:1000},
    project:{providerPolicy:{provider:'codex',stages:{execute:'gemini',simplify:'gemini'}}}})
  const before=structuredClone(task)
  const {projection}=budgetView(task)
  const required=['documentation-check','quality','review','understanding']
  if(kind==='mixed')required.unshift('execute','simplify')
  assert.deepEqual(projection.rows.filter(row=>!row.conditional).map(row=>row.stage),required)
  assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),kind==='artifact'?[]:['documentation'])
  assert.equal(projection.minimumAttempts,1+required.length)
  assert.equal(projection.projectedAttempts,1+required.length+Number(kind!=='artifact'))
  assert.equal(projection.calls.gemini??0,kind==='mixed'?2:0)
  assert.equal(projection.minimumCalls.gemini??0,kind==='mixed'?2:0)
  assert.equal(projection.risks.attempts,kind==='mixed')
  assert.deepEqual(projection.risks.providers,[])
  assert.deepEqual(task,before)
})

test('mixed remediation keeps the first OpenAPI call mandatory before and after triage',()=>{
  const {task}=makeSut()
  Object.assign(task,{stage:'quality',stageIndex:5,status:'awaiting_findings_decision',target:'workspace',attempts:5,
    stages:['plan','execute','simplify','documentation-check','openapi','quality','review','understanding'],
    project:{providerPolicy:{provider:'codex',stages:{openapi:'gemini'}}},
    plan:{paths:['tests/value.js','api.yaml'],approval:{digest:'approved'},documentation:{openApi:{status:'required',paths:['api.yaml']},other:{paths:[]}}},
    documentation:{},autoConduct:true,delegateProposals:true,automaticHold:'Confirm ownership',
    automaticHoldContext:{kind:'finding_scope',digest:'scope',message:'Confirm ownership'},
    limits:{maxAttempts:12,maxRemediationRounds:2,maxCallsPerProvider:1,tokens:1000},
    results:[{result:{findings:[{severity:'required',repairPaths:['tests/value.js','api.yaml']}]}}]})
  for(const pending of [false,true]){
    if(pending)Object.assign(task,{stage:'remediate',status:'awaiting_changes_approval',attempts:6,
      findingBatches:[{stage:'remediate'},{stage:'openapi'}],proposedRemediationPaths:['tests/value.js'],reviewDelta:{paths:[]}})
    const {projection,remediationEstimate:estimate}=budgetView(task)
    assert.deepEqual(projection.rows.filter(row=>row.stage==='openapi').map(row=>row.conditional),[false,true])
    assert.deepEqual(projection.rows.filter(row=>!row.conditional).map(row=>row.stage),estimate.confirmedStages)
    assert.equal(projection.minimumAttempts,estimate.minimumAttempts)
    assert.equal(projection.minimumAttempts,10)
    assert.equal(projection.projectedAttempts,estimate.projectedAttempts)
    assert.equal(projection.projectedAttempts,13)
    assert.equal(projection.minimumCalls.gemini,1)
    assert.equal(projection.calls.gemini,2)
    assert.equal(projection.risks.providers.includes('gemini'),true)
    assert.equal(projection.risks.attempts,true)
  }
})

test('active correction forecasts use actual owners and never inherit an earlier proposal',()=>{
  const {task}=makeSut()
  const stages=['plan','execute','simplify','documentation-check','quality','review','understanding']
  const paths=['file.txt','fixture.test.js','api.yaml','guide.md']
  Object.assign(task,{stage:'remediate',stageIndex:4,stages,status:'interrupted',target:'workspace',baseline:'current',
    attempts:4,remediationRounds:1,limits:{maxAttempts:8,maxRemediationRounds:2,tokens:1000},risk:'yellow',
    project:{providerPolicy:{provider:'codex',stages:{quality:'gemini'}}},results:[],documentation:{},
    plan:{paths,documentation:{openApi:{status:'not_applicable',paths:['api.yaml']},other:{status:'not_applicable',paths:['guide.md']}}},
    reviewDelta:{fromBaseline:'current',paths:[],proposalIds:[]},proposedRemediationPaths:['fixture.test.js']})
  const full=['remediate','simplify','documentation-check','quality','review','understanding']
  const check=(groups,minimum)=>{
    task.findingBatches=groups
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task)
    assert.deepEqual(estimate.confirmedStages??estimate.stages,minimum)
    assert.equal(projection.minimumAttempts,task.attempts+minimum.length)
    assert.equal(projection.tokens.high,null)
    assert.equal(projection.tokens.unknownStages,projection.rows.length)
    assert.deepEqual(task,before)
  }
  const implementation=paths=>({stage:'remediate',paths})
  const short=['remediate','quality','review','understanding']
  check([implementation(['file.txt'])],full)
  check([implementation(['fixture.test.js'])],short)
  check([implementation(['file.txt','fixture.test.js'])],short)
  check([implementation(['file.txt']),{stage:'documentation',paths:['guide.md']}],['remediate','documentation',...full.slice(1)])
  check([implementation(['fixture.test.js']),{stage:'openapi',paths:['api.yaml']}],['remediate','openapi',...short.slice(1)])
  task.reviewDelta.paths=['file.txt']
  task.reviewDelta.proposalIds=['applied']
  check([implementation(['fixture.test.js'])],full)
  task.status='awaiting_changes_approval'
  check([implementation(['fixture.test.js'])],full.slice(1))
  task.reviewDelta={fromBaseline:'current',paths:[],proposalIds:[]}
  check([implementation(['fixture.test.js'])],short.slice(1))
})

test('active internal forecasts require a covered candidate with the approved pattern',t=>{
  const {task}=makeSut()
  const path='src/internal/format.js', other='file.txt'
  const paths=[path,other]
  const topic={status:'not_applicable',paths:[],targets:[],evidence:[path]}
  const documentation={openApi:topic,other:topic}
  const assessment={reviewedBaseline:'before',objectiveGate:'fail',remainingChecks:[],
    gates:['security','contracts','architecture','reliability'].map(name=>({name,status:'pass'})),
    coverage:[{path,evidence:['Inspect the source'],gaps:['Not yet covered']},{path:other,evidence:['Reviewed'],gaps:[]}]}
  Object.assign(task,{stage:'remediate',stageIndex:4,status:'interrupted',target:'workspace',risk:'green',
    stages:['plan','execute','simplify','documentation-check','quality','review','understanding'],
    attempts:4,remediationRounds:1,limits:{maxAttempts:8,maxRemediationRounds:2,tokens:1000},
    baseline:'before',project:{providerPolicy:{provider:'codex'}},documentation,
    plan:{paths,documentation,digest:'approved',approval:{digest:'approved'},instructionDigest:'frozen',
      details:{patternChecks:[{path,classification:'existing_pattern'},{path:other,classification:'existing_pattern'}]}},
    findingBatches:[{stage:'remediate',paths}],reviewDelta:{fromBaseline:'before',paths:[],proposalIds:[]},
    results:[{stage:'simplify',baseline:'before',result:{}},
      {stage:'documentation-check',baseline:'before',result:{documentation}},
      {stage:'quality',baseline:'before',result:{reviewAssessment:assessment}}]})
  const check=short=>{
    const before=structuredClone(task)
    const {projection}=budgetView(task)
    assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),short?['simplify','documentation-check']:[])
    assert.equal(projection.minimumAttempts,short?8:10)
    assert.equal(projection.projectedAttempts,10)
    assert.deepEqual(task,before)
  }
  check(false)
  assessment.coverage[0].gaps=[]
  check(true)
  delete assessment.coverage[0].gaps
  check(false)
  assessment.coverage[0].gaps=[]
  task.plan.details.patternChecks[0].classification='boundary_change'
  check(false)
  task.plan.details.patternChecks[0].classification='existing_pattern'
  const {workspace}=makeWorkspaceSut(t)
  task.cwd=workspace.path
  mkdirSync(join(task.cwd,'src/internal'),{recursive:true})
  const source='function value() {\n  return 1\n}\n'
  for(const [before,eligible] of [[source,true],['/* fixture */\n'+source,false],['const text = `value`\n'+source,false],
    ['// '+'x'.repeat(8100)+'\n'+source,false],['export function value() {}\n',false],[source.replaceAll('\n','\r\n'),false]]){
    writeFileSync(join(task.cwd,path),before)
    const baseline=workspaceDigest(task.cwd)
    task.baseline=baseline
    task.reviewDelta.fromBaseline=baseline
    assessment.reviewedBaseline=baseline
    for(const result of task.results)result.baseline=baseline
    assert.equal(internalSourceCandidate(before),eligible)
    check(eligible)
  }
  // A changed checkout cannot prove that the recorded source was ineligible.
  writeFileSync(join(task.cwd,path),'/* Different checkout */\n'+source)
  assert.notEqual(workspaceDigest(task.cwd),task.baseline)
  check(true)
})

test('active groups count queued and interrupted calls while excluding a running call',()=>{
  const {task}=makeSut()
  const tail=['simplify','documentation-check','quality','review','understanding']
  Object.assign(task,{stage:'openapi',stageIndex:4,stages:['plan','execute',...tail],target:'workspace',
    project:{providerPolicy:{provider:'codex',stages:{openapi:'gemini',documentation:'claude'}}},
    plan:{documentation:{openApi:{paths:['api.yaml']},other:{paths:['README.md']}}},documentation:{},
    findingBatches:[{stage:'openapi'},{stage:'documentation'}],remediationRounds:1,
    reviewDelta:{paths:['src/value.js'],proposalIds:['applied']},proposedRemediationPaths:['tests/old.js'],
    limits:{maxAttempts:13,maxRemediationRounds:1,maxCallsPerProvider:5,tokens:1000},results:[]})
  for(const status of ['queued','running','blocked','interrupted','failed','awaiting_answers']){
    const started=['running','interrupted','failed','awaiting_answers'].includes(status)
    Object.assign(task,{status,attempts:6+Number(started)})
    const events=Array.from({length:4+Number(started)},(_,index)=>({type:'runtime_selected',data:{stage:'openapi',provider:'gemini',attemptId:'call-'+index}}))
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task,events)
    const retry=started && status!=='running'
    const expected=status==='running'?['documentation',...tail]:['openapi','documentation',...tail]
    assert.deepEqual(estimate.stages,expected)
    assert.deepEqual(projection.rows.map(row=>row.stage),expected)
    assert.deepEqual(projection.calls,{...(status!=='running'&&{gemini:1}),claude:1,codex:5})
    assert.deepEqual(projection.minimumCalls,projection.calls)
    assert.equal(projection.projectedAttempts,13+Number(retry))
    assert.equal(projection.minimumAttempts,projection.projectedAttempts)
    assert.equal(projection.risks.attempts,retry)
    assert.deepEqual(projection.risks.providers,retry?['gemini']:[])
    assert.equal(projection.rounds,1)
    assert.deepEqual(task,before)
  }
  Object.assign(task,{stage:'remediate',status:'queued',attempts:6,reviewDelta:null,findingBatches:null,
    pendingDocumentationRemediation:{skill:'repo-openapi-docs'}})
  assert.deepEqual(remediationEstimate(task).stages,['remediate','remediate',...tail])
  task.status='running'
  assert.deepEqual(remediationEstimate(task).stages,['remediate',...tail])
})

for(const mixed of [false,true])test('manual Markdown retains implementation ownership until scope selection '+mixed,()=>{
  const {task}=makeSut()
  const paths=mixed?['README.md','src/value.js']:['README.md']
  const tail=['simplify','documentation-check','quality','review','understanding']
  Object.assign(task,{stage:'quality',stageIndex:4,stages:['plan','execute',...tail],target:'workspace',
    status:'awaiting_findings_decision',attempts:5,remediationRounds:0,documentation:{},
    project:{providerPolicy:{provider:'codex',stages:{remediate:'gemini',documentation:'claude'}}},
    plan:{paths,approval:{digest:'approved'},documentation:{openApi:{status:'not_applicable',paths:[]},other:{status:'not_applicable',paths:[]}}},
    limits:{maxAttempts:10,maxRemediationRounds:1,maxCallsPerProvider:1,tokens:1000},
    results:[{stage:'quality',result:{findings:[{severity:'required',remediationSkill:'repo-execute',repairPaths:paths}]}}]})
  const events=[{type:'runtime_selected',data:{stage:'remediate',provider:'gemini',attemptId:'previous'}}]
  const before=structuredClone(task)
  const {projection}=budgetView(task,events)
  assert.deepEqual(projection.rows.map(row=>row.stage),['remediate',...tail])
  assert.equal(projection.rows[0].provider,'gemini')
  assert.equal(projection.calls.claude,undefined)
  assert.ok(projection.risks.providers.includes('gemini'))
  assert.equal(projection.risks.attempts,true)
  assert.deepEqual(task,before)
  const queued={...task,status:'queued',stage:'remediate',remediationRounds:1,
    selectedFindings:task.results.at(-1).result.findings,remediationSkill:null,
    documentationOnlyRemediation:false,reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]}}
  assert.deepEqual(budgetView(queued,events).projection.rows,projection.rows)
  assert.deepEqual(projection.rows.filter(row=>row.conditional),[])
  assert.equal(projection.minimumAttempts,projection.projectedAttempts)
  task.automaticHold='Confirm ownership'
  task.automaticHoldContext={kind:'finding_scope',digest:'scope',message:task.automaticHold}
  const held=structuredClone(task)
  const {projection:grouped,remediationEstimate:estimate}=budgetView(task,events)
  const expected=mixed?['remediate','documentation',...tail.slice(0,2),'documentation',...tail.slice(2)]:['documentation',...tail.slice(2)]
  assert.deepEqual(grouped.rows.map(row=>row.stage),expected)
  assert.deepEqual(estimate.stages,expected)
  assert.deepEqual(grouped.rows.filter(row=>row.stage==='documentation').map(row=>row.conditional),mixed?[false,true]:[false])
  assert.equal(grouped.minimumCalls.claude,1)
  assert.equal(grouped.calls.claude,mixed?2:1)
  assert.equal(grouped.minimumAttempts,task.attempts+(mixed?5:4))
  assert.equal(grouped.projectedAttempts,task.attempts+expected.length)
  assert.equal(grouped.risks.providers.includes('claude'),mixed)
  assert.equal(grouped.risks.attempts,mixed)
  assert.deepEqual(task,held)
  task.automaticHold='Independent hold'
  assert.deepEqual(budgetView(task,events).projection.rows,projection.rows)
  delete task.automaticHoldContext
  assert.deepEqual(budgetView(task,events).projection.rows,projection.rows)
})

for(const topics of [['openapi'],['openapi','documentation']])for(const mixed of [false,true]){
  test('scope promotion forecasts '+topics.join(' and ')+' with implementation='+mixed,()=>{
    const {task}=makeSut()
    const providers={openapi:'gemini',documentation:'claude'}
    const paths={openapi:'api.yaml',documentation:'README.md'}
    const checks=['quality','review','understanding']
    const prefix=[...(mixed?['remediate']:[]),...topics]
    const findings=prefix.map(stage=>({id:stage,severity:'required',repairPaths:[paths[stage]||'file.txt'],
      remediationSkill:stage==='openapi'?'repo-openapi-docs':'repo-execute'}))
    const samples=topics.map(stage=>({stage,attemptId:stage,requestedRuntime:{provider:providers[stage]},
      usage:{input_tokens:10,output_tokens:5,cached_input_tokens:0}}))
    const events=samples.map(({stage,attemptId,requestedRuntime})=>({type:'runtime_selected',data:{stage,attemptId,...requestedRuntime}}))
    const none={status:'not_applicable',paths:[],targets:[]}
    Object.assign(task,{stage:'review',stageIndex:5,status:'awaiting_findings_decision',target:'workspace',attempts:5,
      stages:['plan','execute','simplify','documentation-check',...checks],documentation:{openApi:none,other:none},
      project:{providerPolicy:{provider:'codex',stages:providers}},automaticHold:'Confirm ownership',
      automaticHoldContext:{kind:'finding_scope',digest:'selection',message:'Confirm ownership'},
      plan:{paths:findings.flatMap(item=>item.repairPaths),digest:'approved',approval:{digest:'approved'},documentation:{openApi:none,other:none}},
      limits:{maxAttempts:5+prefix.length+checks.length,maxRemediationRounds:1,maxCallsPerProvider:2,tokens:30*topics.length},
      results:[...samples,{stage:'review',result:{findings}}]})
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task,events)
    const conditional=mixed?['simplify','documentation-check',...topics]:[]
    assert.deepEqual(projection.rows.map(row=>row.stage),[...prefix,...conditional,...checks])
    assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),conditional)
    assert.deepEqual(estimate.conditionalStages??[],conditional)
    assert.equal(projection.minimumAttempts,5+prefix.length+checks.length)
    assert.equal(projection.projectedAttempts,projection.minimumAttempts+conditional.length)
    assert.equal(estimate.projectedAttempts,projection.projectedAttempts)
    assert.equal(projection.rounds,1)
    assert.equal(projection.risks.attempts,mixed)
    assert.equal(projection.risks.tokens,mixed)
    assert.equal(projection.tokens.low,15*topics.length)
    assert.equal(projection.tokens.observedHigh,15*topics.length*(mixed?2:1))
    for(const stage of topics){
      const provider=providers[stage]
      const rows=projection.rows.filter(row=>row.stage===stage)
      assert.deepEqual(rows.map(row=>row.conditional),mixed?[false,true]:[false])
      assert.ok(rows.every(row=>row.provider===provider && row.sample?.high===15))
      assert.equal(projection.minimumCalls[provider],1)
      assert.equal(projection.calls[provider],mixed?2:1)
      assert.equal(projection.risks.providers.includes(provider),mixed)
    }
    assert.deepEqual(task,before)
    const unheld=structuredClone(task)
    delete unheld.automaticHold
    delete unheld.automaticHoldContext
    const original=structuredClone(unheld)
    const manual=budgetView(unheld,events)
    assert.deepEqual(manual.projection,projection)
    assert.deepEqual(manual.remediationEstimate,estimate)
    assert.deepEqual(unheld,original)
  })
}

test('mixed correction forecasts retain production paths across pending ownership groups',()=>{
  const {task}=makeSut()
  Object.assign(task,{stage:'remediate',stageIndex:5,status:'awaiting_changes_approval',target:'workspace',attempts:6,
    stages:['plan','execute','simplify','documentation-check','openapi','quality','review','understanding'],
    project:{providerPolicy:{provider:'codex',stages:{openapi:'gemini',documentation:'claude'}}},
    plan:{documentation:{openApi:{paths:['api.yaml']},other:{paths:['README.md']}}},documentation:{},
    limits:{maxAttempts:12,maxRemediationRounds:2,tokens:1000},results:[],remediationRounds:1,
    findingBatches:[{stage:'remediate'},{stage:'openapi'},{stage:'documentation'}],
    proposedRemediationPaths:['src/value.js'],reviewDelta:{paths:[],proposalIds:[]}})
  const first=budgetView(task)
  assert.equal(first.projection.minimumAttempts,13)
  assert.deepEqual(first.projection.minimumCalls,{gemini:1,claude:1,codex:5})
  assert.deepEqual(first.remediationEstimate.conditionalStages,['openapi'])
  task.stage='openapi'
  task.attempts=7
  task.findingBatches.shift()
  task.proposedRemediationPaths=['api.yaml']
  for(const [path,eligible] of [['src/value.js',false],['tests/value.js',true]]){
    task.reviewDelta={paths:[path],proposalIds:['applied']}
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task)
    assert.equal(projection.minimumAttempts,eligible?11:13)
    assert.equal(projection.minimumAttempts,estimate.minimumAttempts)
    assert.equal(projection.projectedAttempts,14)
    assert.deepEqual(projection.minimumCalls,eligible?{claude:1,codex:3}:{claude:1,codex:5})
    assert.deepEqual(projection.calls,{claude:1,codex:5,gemini:1})
    assert.deepEqual(estimate.conditionalStages,eligible?['simplify','documentation-check','openapi']:['openapi'])
    assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),estimate.conditionalStages)
    assert.deepEqual(task,before)
  }
})

test('repeated custom steps retain their configured providers in a remediation tail',()=>{
  const {task}=makeSut()
  const stages=['plan','execute','simplify','documentation-check','quality','skill:check','skill:check','review','understanding']
  const customSteps=stages.map((stage,index)=>({stage,provider:index===5?'claude':index===6?'gemini':'codex'}))
  Object.assign(task,{stage:'quality',stageIndex:4,status:'awaiting_findings_decision',target:'workspace',attempts:5,
    stages,customSteps,project:{providerPolicy:{provider:'codex'}},plan:{},documentation:{},
    limits:{maxAttempts:13,maxRemediationRounds:2,maxCallsPerProvider:2,tokens:1000},
    results:[{result:{findings:[{severity:'required',repairPaths:['src/value.js']}]}}]})
  const events=[{type:'runtime_selected',data:{attemptId:'prior',provider:'gemini',stage:'skill:check'}}]
  const {projection,remediationEstimate:estimate}=budgetView(task,events)
  assert.deepEqual(projection.rows.filter(row=>row.stage==='skill:check').map(row=>row.provider),['claude','gemini'])
  assert.deepEqual(projection.minimumCalls,{codex:4,claude:1,gemini:1})
  assert.deepEqual(projection.calls,{codex:6,claude:1,gemini:1})
  assert.deepEqual(projection.risks.providers,['codex'])
  assert.equal(projection.minimumAttempts,estimate.minimumAttempts)
  assert.equal(projection.minimumAttempts,11)
  assert.equal(projection.projectedAttempts,13)
  assert.equal(projection.risks.attempts,false)
})

test('verified internal indentation saves two calls while uncertain corrections retain the full route',()=>{
  const {task}=makeSut()
  const path='src/internal/format.js'
  const impact={status:'not_applicable',paths:[],targets:[],evidence:[path]}
  const documentation={openApi:impact,other:impact}
  const changes=[{path,before:'function value() {\n  return 1\n}',after:'function value() {\n    return 1\n}'}]
  const stages=['plan','execute','simplify','documentation-check','quality','review','understanding']
  Object.assign(task,{target:'workspace',stage:'remediate',status:'awaiting_changes_approval',attempts:6,stages,risk:'green',documentation,
    plan:{paths:[path],digest:'approved',approval:{digest:'approved'},instructionDigest:'frozen',documentation,details:{patternChecks:[{path,classification:'existing_pattern'}]}},
    limits:{maxAttempts:12,maxRemediationRounds:2},reviewDelta:{fromBaseline:'before',paths:[],proposalIds:[]},
    results:[{stage:'simplify',baseline:'before',result:{}},{stage:'documentation-check',baseline:'before',result:{documentation}},
      {stage:'quality',baseline:'before',result:{reviewAssessment:{reviewedBaseline:'before',objectiveGate:'fail',remainingChecks:[],
        coverage:[{path,evidence:['source'],gaps:[]}],gates:['security','contracts','architecture','reliability'].map(name=>({name,status:'pass'}))}}}]})
  const full=remediationTail(task,[path])
  assert.equal(internalCorrection(task,changes),true)
  const short=remediationTail(task,[path],internalCorrection(task,changes))
  assert.deepEqual(short,['quality','review','understanding'])
  assert.equal(full.length-short.length,2)
  task.proposedRemediationPaths=[path]
  task.proposedInternalCorrection=true
  const estimate=remediationEstimate(task)
  assert.deepEqual(estimate.confirmedStages,short)
  assert.deepEqual(estimate.stages,full)
  for(const patch of [{risk:'red'},{hookRecovery:{}},{documentationDecisions:[{}]},{reviewDelta:{fromBaseline:'stale'}},{continuationReview:{}}]){
    assert.equal(internalCorrection({...task,...patch},changes),false)
  }
  for(const change of [{before:null},{after:null},{after:'return 2'},{path:'src/public/api.js'},{before:'`\n  return 1\n`',after:'`\n    return 1\n`'}]){
    assert.equal(internalCorrection(task,[{...changes[0],...change}]),false)
  }
  const testPath='src/internal/format.test.js'
  const pair=[changes[0],{path:testPath,before:'function check() {\n  const expected = 1\n}',after:'function check() {\n    const expected = 1\n}'}]
  const paths=[path,testPath]
  task.plan.paths=paths
  task.plan.details.patternChecks.push({path:testPath,classification:'existing_pattern'})
  task.selectedFindings=[{category:'style',repairPaths:paths}]
  const assessment=task.results[2].result.reviewAssessment
  assert.equal(internalCorrection(task,pair),false)
  assessment.coverage.push({path:testPath,evidence:['test assertion'],gaps:[]})
  assert.equal(internalCorrection(task,pair),true)
  assert.equal(internalCorrection(task,[...pair].reverse()),true)
  assert.deepEqual(remediationTail(task,paths,true),short)
  task.proposedRemediationPaths=paths
  assert.deepEqual(remediationEstimate(task).confirmedStages,short)
  assert.deepEqual(remediationEstimate(task).stages,full)
  for(const patch of [{risk:'yellow'},{customSteps:[{}]},{project:{agentHookDigest:'hook'}},{patternReview:{}},
    {documentationDecisions:[{}]},{findingBatches:[{},{}]},{pendingDocumentationRemediation:{}},
    {reviewDelta:{fromBaseline:'before',proposalIds:['first','second']}},
    {selectedFindings:[{category:'security',repairPaths:paths}]},
    {selectedFindings:[{category:'style',repairPaths:[path]}]}]){
    assert.equal(internalCorrection({...task,...patch},pair),false,JSON.stringify(patch))
  }
  for(const [index,original,changed] of [[0,'return 1','return 2'],[1,'const expected = 1','const expected = 2']]){
    for(const content of [pair[index].before,pair[index].after]){
      const after=content.replace(original,changed)
      assert.notEqual(after,content)
      assert.equal(after.split('\n').length,pair[index].before.split('\n').length)
      const variant=pair.map((file,i)=>i===index?{...file,after}:file)
      assert.equal(internalCorrection(task,variant),false,`${pair[index].path}: ${after}`)
    }
  }
  for(const variant of [[pair[0],pair[0]],[pair[1],pair[1]],
    [{...pair[0],after:'return 2'},pair[1]],[pair[0],{...pair[1],after:'const expected = 2'}],
    [pair[0],{...pair[1],before:null}],[pair[0],{...pair[1],after:null}],
    [pair[0],{...pair[1],before:'`\n  return 1\n`',after:'`\n    return 1\n`'}],
    [pair[0],{...pair[1],before:' '.repeat(7990)+'return 1',after:' '.repeat(7991)+'return 1'}]]){
    assert.equal(internalCorrection(task,variant),false)
  }
  for(const [source,test] of [['format.js','other.test.js'],['consent.js','consent.test.js'],
    ['security.ts','security.spec.ts'],['format.js','format.test.ts']]){
    const other=structuredClone(task)
    const names=[source,test].map(name=>'src/internal/'+name)
    other.plan.paths=names
    other.plan.details.patternChecks=names.map(path=>({path,classification:'existing_pattern'}))
    other.selectedFindings=[{repairPaths:names}]
    other.results[2].result.reviewAssessment.coverage=names.map(path=>({path,evidence:['reviewed'],gaps:[]}))
    assert.equal(internalCorrection(other,pair.map((change,i)=>({...change,path:names[i]}))),false)
  }
  assessment.coverage[1].gaps=['Missing coverage']
  assert.equal(internalCorrection(task,pair),false)
  assessment.coverage[1].gaps=[]
  task.plan.details.patternChecks[1].classification='boundary_change'
  assert.equal(internalCorrection(task,pair),false)
  task.plan.details.patternChecks[1].classification='existing_pattern'
  task.results[1].baseline='stale'
  assert.equal(internalCorrection(task,pair),false)
  assert.equal(internalCorrection(task,changes),false)
})

test('budget projections use provider reservations and measured cache without modifying limits',()=>{
  const {task}=makeSut()
  Object.assign(task,{id:'fixture',status:'awaiting_plan_approval',stage:'plan',stageIndex:0,attempts:1,remediationRounds:0,
    project:{providerPolicy:{provider:'codex',stages:{review:'claude'}}},stages:['plan','execute','review','understanding'],
    limits:{maxAttempts:3,maxRemediationRounds:1,maxCallsPerProvider:2,tokens:25,tokenBasis:'uncached_output'},
    results:[{stage:'execute',attemptId:'one',requestedRuntime:{provider:'codex'},usage:{input_tokens:20,cached_input_tokens:10,output_tokens:5}}]})
  const events=[{type:'runtime_selected',data:{stage:'execute',provider:'codex',attemptId:'one'}}]
  const before=structuredClone(task)
  const first=budgetView(task,events)
  const again=budgetView(task,events)
  assert.equal(first.digest,again.digest)
  assert.deepEqual(first.projection.calls,{codex:2,claude:1})
  assert.deepEqual(first.projection.risks.providers,['codex'])
  assert.equal(first.projection.risks.attempts,true)
  assert.equal(first.projection.risks.tokens,true)
  assert.equal(first.projection.countedTokens,15)
  assert.equal(first.projection.tokens.high,null)
  assert.equal(first.projection.tokens.unknownStages,2)
  assert.deepEqual(task,before)
  delete task.results[0].usage.cached_input_tokens
  assert.equal(budgetView(task,events).projection.countedTokens,25)
  task.status='ready_for_manual_review'
  assert.deepEqual(budgetView(task,events).projection.rows,[])
})

for(const decision of ['accept','false_positive','out_of_scope'])test('partial '+decision+' forecasts only unresolved causes on the current baseline',()=>{
  const {task}=makeSut()
  const tail=['simplify','documentation-check','quality','review','understanding']
  const findings=[
    {id:'guide',rootCauseKey:'guide',severity:'required',remediationSkill:'repo-execute',repairPaths:['README.md']},
    {id:'api',rootCauseKey:'schema',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml']},
    {id:'api',rootCauseKey:'schema',severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['other.yaml']}
  ]
  Object.assign(task,{baseline:'current',status:'awaiting_findings_decision',stage:'quality',stageIndex:4,target:'workspace',
    attempts:5,remediationRounds:0,stages:['plan','execute',...tail],documentation:{},
    limits:{maxAttempts:10,maxRemediationRounds:0,maxCallsPerProvider:1,tokens:1000},
    project:{providerPolicy:{provider:'codex',stages:{remediate:'gemini',openapi:'claude',documentation:'openai-compatible'}}},
    plan:{paths:['README.md','api.yaml','other.yaml'],approval:{digest:'approved'},documentation:{openApi:{status:'not_applicable',paths:[]},other:{status:'not_applicable',paths:[]}}},
    results:[{stage:'quality',baseline:'current',result:{findings}}],
    findingDecisions:[{baseline:'previous',ids:['guide','api'],decision},{baseline:'current',ids:['guide'],decision:'remediate'}]})
  const events=[{type:'runtime_selected',data:{stage:'remediate',provider:'gemini',attemptId:'previous'}}]
  const original=budgetView(task,events)
  assert.deepEqual(original.projection.rows.map(row=>row.stage),['openapi','documentation',...tail.slice(2)])
  task.findingDecisions.push({baseline:'current',ids:['api'],decision})
  const before=structuredClone(task)
  const {projection,remediationEstimate:estimate,digest}=budgetView(task,events)
  assert.equal(digest,original.digest)
  assert.deepEqual(estimate.stages,['remediate',...tail])
  assert.deepEqual(projection.rows.map(row=>row.stage),estimate.stages)
  assert.deepEqual(projection.calls,{gemini:1,codex:5})
  // Manual implementation Markdown requires both reconciliation assessments.
  assert.deepEqual(projection.minimumCalls,{gemini:1,codex:5})
  assert(projection.rows.every(row=>!row.conditional))
  assert.equal(projection.minimumAttempts,11)
  assert.equal(projection.projectedAttempts,11)
  assert.equal(estimate.additionalAttempts,1)
  assert.equal(projection.risks.rounds,true)
  assert.equal(projection.risks.attempts,true)
  assert.ok(projection.risks.providers.includes('gemini'))
  assert.deepEqual(task,before)
  task.automaticHold='Review ownership'
  task.automaticHoldContext={kind:'finding_scope',digest:'original-selection',message:task.automaticHold}
  const held=structuredClone(task)
  assert.deepEqual(budgetView(task,events).projection,projection)
  assert.deepEqual(task,held)
  task.limits.maxRemediationRounds=1
  task.limits.maxAttempts=11
  const increased=budgetView(task,events).projection
  assert.deepEqual(increased.rows,projection.rows)
  assert.equal(increased.risks.rounds,false)
  assert.equal(increased.risks.attempts,false)
})

test('every finding path must match its OpenAPI owner before ordinary selection',()=>{
  const {task}=makeSut()
  const finding={severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['owned.yaml','api.yaml']}
  const checks=['quality','review','understanding']
  Object.assign(task,{status:'awaiting_findings_decision',stage:'quality',stageIndex:4,target:'workspace',attempts:5,remediationRounds:1,
    stages:['plan','execute','simplify','documentation-check',...checks],documentation:{},
    limits:{maxAttempts:9,maxRemediationRounds:1,maxCallsPerProvider:1,tokens:1000},
    project:{providerPolicy:{provider:'codex',stages:{remediate:'gemini',openapi:'claude'}}},
    plan:{paths:['owned.yaml','api.yaml'],approval:{digest:'approved'},documentation:{openApi:{status:'required',paths:['owned.yaml']},other:{paths:[]}}},
    results:[{stage:'quality',result:{findings:[finding]}}]})
  const before=structuredClone(task)
  const forecast=budgetView(task).projection
  assert.deepEqual(forecast.rows.map(row=>row.stage),['openapi',...checks])
  assert.deepEqual(forecast.minimumCalls,{claude:1,codex:3})
  assert.deepEqual(forecast.calls,forecast.minimumCalls)
  assert.equal(forecast.risks.rounds,true)
  assert.equal(forecast.projectedAttempts,9)
  assert.deepEqual(task,before)
  task.limits.maxRemediationRounds=2
  assert.deepEqual(budgetView(task).projection.rows,forecast.rows)
  task.plan.documentation.openApi.paths.push('api.yaml')
  const ordinary=budgetView(task).projection
  assert.deepEqual(ordinary.rows.map(row=>row.stage),['remediate',...checks])
  assert.equal(ordinary.rows[0].provider,'gemini')
  finding.remediationSkill='repo-execute'
  assert.deepEqual(budgetView(task).projection.rows,forecast.rows)
})

test('a round increase leaves ordinary Markdown and OpenAPI selection on the remediation provider',()=>{
  const {task}=makeSut()
  Object.assign(task,{status:'awaiting_findings_decision',stage:'quality',stageIndex:4,target:'workspace',attempts:7,remediationRounds:1,
    stages:['plan','execute','simplify','documentation-check','quality','review','understanding'],
    limits:{maxAttempts:8,maxRemediationRounds:1,maxCallsPerProvider:1},autoConduct:true,delegateProposals:true,documentation:{},
    project:{providerPolicy:{provider:'codex',stages:{remediate:'gemini',openapi:'claude',documentation:'openai-compatible'}}},
    plan:{paths:['README.md','api.yaml'],approval:{digest:'approved'},documentation:{other:{paths:[]},openApi:{status:'required',paths:['api.yaml']}}},
    results:[{result:{findings:[{severity:'required',remediationSkill:'repo-execute',repairPaths:['README.md']},
      {severity:'required',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml']}]}}]})
  const before=structuredClone(task)
  const forecast=budgetView(task).projection
  assert.deepEqual(forecast.rows.map(row=>row.stage),['remediate','remediate','simplify','documentation-check','openapi','quality','review','understanding'])
  assert.deepEqual(forecast.minimumCalls,{gemini:2,codex:3})
  assert.deepEqual(forecast.calls,{gemini:2,codex:5,claude:1})
  assert.equal(forecast.risks.rounds,true)
  assert.equal(forecast.projectedAttempts,15)
  assert.deepEqual(task,before)
  task.limits.maxRemediationRounds=2
  assert.deepEqual(budgetView(task).projection.rows,forecast.rows)
  Object.assign(task,{status:'queued',stage:'remediate',remediationRounds:2,pendingDocumentationRemediation:{skill:'repo-openapi-docs'},reviewDelta:{paths:[]}})
  assert.deepEqual(budgetView(task).projection.rows,forecast.rows)
})

test('a correction can invalidate a current documentation omission before assessment',()=>{
  const {task}=makeSut()
  Object.assign(task,{stage:'quality',stageIndex:5,status:'awaiting_findings_decision',target:'workspace',baseline:'original',
    stages:['plan','execute','simplify','documentation-check','documentation','quality','review','understanding'],
    attempts:5,remediationRounds:0,limits:{maxAttempts:20,maxRemediationRounds:2,maxCallsPerProvider:1,tokens:1000},
    project:{providerPolicy:{provider:'codex',stages:{documentation:'claude'}}},documentation:{},
    plan:{paths:['file.txt','README.md'],documentation:{openApi:{status:'not_applicable',paths:[]},other:{status:'required',paths:['README.md']}}},
    documentationDecisions:[{decision:'omit',baseline:'original',paths:['README.md']}],
    results:[{result:{findings:[{severity:'required',remediationSkill:'repo-execute',repairPaths:['file.txt']}]}}]})
  const events=[{type:'runtime_selected',data:{stage:'documentation',provider:'claude',attemptId:'prior'}}]
  for(const status of ['awaiting_findings_decision','queued','running','interrupted','awaiting_changes_approval']){
    if(status!=='awaiting_findings_decision')Object.assign(task,{stage:'remediate',status,remediationRounds:1,reviewDelta:{paths:[],proposalIds:[]}})
    if(status==='awaiting_changes_approval')task.proposedRemediationPaths=['file.txt']
    const before=structuredClone(task)
    const {projection,remediationEstimate:estimate}=budgetView(task,events)
    assert.deepEqual(projection.rows.filter(row=>row.stage==='documentation').map(row=>[row.provider,row.conditional]),[['claude',true]])
    assert.ok(estimate.conditionalStages.includes('documentation'))
    assert.equal(projection.calls.claude,1)
    assert.equal(projection.minimumCalls.claude,undefined)
    assert.ok(projection.risks.providers.includes('claude'))
    assert.deepEqual(task,before)
  }
  task.proposedRemediationPaths=['tests/value.test.mjs']
  assert.equal(budgetView(task,events).projection.calls.claude,undefined)
  Object.assign(task,{stage:'documentation-check',stageIndex:3,status:'queued'})
  assert.equal(budgetView(task,events).projection.calls.claude,undefined)
  task.baseline='corrected'
  assert.equal(budgetView(task,events).projection.calls.claude,1)
})

for(const status of ['queued','running','interrupted','failed'])test('a '+status+' assessment bounds custom providers across possible documentation schedules',()=>{
  const {task}=makeSut()
  const stages=['plan','execute','documentation-check','documentation','skill:verify','skill:verify','review']
  const customSteps=stages.map((stage,index)=>({stage,provider:index===4?'gemini':index===5?'claude':'codex'}))
  Object.assign(task,{status,stage:'documentation-check',stageIndex:2,stages,customSteps,attempts:3,baseline:'current',
    plan:{documentation:{openApi:{status:'required',paths:['api.yaml']},other:{status:'required',paths:['README.md']}}},
    project:{providerPolicy:{provider:'codex',stages:{openapi:'openai-compatible'}}},
    limits:{maxAttempts:8,maxRemediationRounds:2,maxCallsPerProvider:1,tokens:1000},
    results:[{stage:'openapi',attemptId:'sample',requestedRuntime:{provider:'openai-compatible'},usage:{input_tokens:10,output_tokens:5}}]})
  const events=[{type:'runtime_selected',data:{stage:'openapi',provider:'openai-compatible',attemptId:'sample'}}]
  const before=structuredClone(task)
  const projection=budgetView(task,events).projection
  const running=status==='running'
  assert.deepEqual(projection.rows.map(row=>row.stage),[...(running?[]:['documentation-check']),'openapi','documentation','skill:verify','skill:verify','review'])
  assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),['openapi','documentation'])
  assert.deepEqual(projection.rows.filter(row=>row.stage==='skill:verify').map(row=>row.provider),['claude','gemini'])
  assert.equal(projection.minimumCalls.gemini,1)
  assert.equal(projection.calls.gemini,2)
  assert.equal(projection.minimumCalls.claude,undefined)
  assert.equal(projection.calls.claude,1)
  assert.ok(projection.risks.providers.includes('gemini'))
  for(const [scheduled,providers] of [[[],['gemini','gemini']],[['documentation'],['gemini','claude']],[['openapi','documentation'],['claude','gemini']]]){
    const next={...task,status:'queued',stageIndex:3,stages:[...stages.slice(0,3),...scheduled,...stages.slice(4)]}
    next.stage=next.stages[next.stageIndex]
    const actual=budgetView(next,events).projection
    assert.deepEqual(actual.rows.filter(row=>row.stage==='skill:verify').map(row=>row.provider),providers)
    assert.deepEqual(actual.minimumCalls,actual.calls)
    for(const provider of ['gemini','claude']){
      assert.ok((actual.calls[provider]||0)>=(projection.minimumCalls[provider]||0))
      assert.ok((actual.calls[provider]||0)<=projection.calls[provider])
    }
  }
  assert.equal(projection.minimumAttempts,3+3+Number(!running))
  assert.equal(projection.projectedAttempts,projection.minimumAttempts+2)
  assert.equal(projection.risks.attempts,!running)
  assert.equal(projection.minimumCalls['openai-compatible'],undefined)
  assert.equal(projection.calls['openai-compatible'],1)
  assert.ok(projection.risks.providers.includes('openai-compatible'))
  assert.equal(projection.tokens.low,0)
  assert.equal(projection.tokens.observedHigh,15)
  assert.deepEqual(task,before)
  task.documentationDecisions=[{decision:'omit',baseline:'current',paths:['README.md']}]
  assert.deepEqual(budgetView(task,events).projection.rows.filter(row=>row.conditional).map(row=>row.stage),['openapi'])
  task.documentationDecisions[0].baseline='older'
  assert.deepEqual(budgetView(task,events).projection.rows,projection.rows)
})

test('decision and recovery clocks use transitions and separate review from commit',()=>{
  const {task}=makeSut()
  const at=min=>new Date(min*60000).toISOString()
  const event=(type,min,data={})=>timingTransition({type,at:at(min),data})
  const events=[event('stage_started',0),event('stage_output_recorded',1),
    event('stage_finished',2,{status:'awaiting_plan_approval'}), event('plan_approved',6),
    event('failed',7),event('queued',10),event('stage_started',11),
    event('stage_finished',13,{status:'ready_for_manual_review'})]
  Object.assign(task,{createdAt:at(0),status:'ready_for_manual_review'})
  assert.deepEqual(activityTiming(task,events,15*60000),{
    executionSeconds:180,decisionSeconds:240,recoverySeconds:180,firstReviewSeconds:780,
    reviewToCommitSeconds:null,pendingSince:at(13)})
  events.push(event('commits_created',17),event('task_organized',18,{state:'closed'}))
  const closed=activityTiming({...task,organization:{state:'closed'}},events,20*60000)
  assert.equal(closed.reviewToCommitSeconds,240)
  assert.equal(closed.pendingSince,null)
})

test('objective metrics combine linked activities and count retries only on the same checkout contents',()=>{
  const {task}=makeSut()
  const at=min=>new Date(min*60000).toISOString()
  const record=(stage,baseline,min)=>({stage,baseline,at:at(min)})
  Object.assign(task,{id:'root',projectId:'project',objectiveId:'root',workspaceId:'ws',createdAt:at(0),results:[record('plan','a',1),record('review','b',2)]})
  const child={...task,id:'child',parentTaskId:'root',createdAt:at(5),results:[record('review','b',6),record('plan','c',7)]}
  const tasks=[task,child,{...child,id:'unrelated',objectiveId:'another'}]
  const metrics=objectiveMetrics(child,tasks,id=>id==='child'?[{status:'ready_for_manual_review',at:at(10)}]:[])
  assert.equal(metrics.firstHumanReviewSeconds,600)
  assert.equal(metrics.continuations,1)
  assert.deepEqual(metrics.repeatedStagesOnSameBaseline,{review:1})
  assert.equal(objectiveMetrics(child,tasks,()=>[]).firstHumanReviewSeconds,null)
})

test('first-pass handoff freezes at review while later commit costs remain observable',()=>{
  const {record,metrics} = makeSut()
  assert.equal(metrics().firstPassHandoff,null)
  record('plan_revision_requested',{})
  record('stage_finished',{status:'ready_for_manual_review'})
  record('delivery_check_measured',{operation:'git_commit',groupIndex:0,durationMs:87,status:'failed'})
  assert.equal(metrics().firstPassHandoff,false)
  assert.deepEqual(metrics().reworkCauses,{plan_revision:1,git_commit_failed:1})
  assert.equal(metrics().deliveryChecks[0].durationMs,87)
})

test('discarded attempt time ends at rejection and excludes subsequent approvals',()=>{
  const {record,metrics} = makeSut()
  record('stage_started',{stage:'review'})
  record('invalid_review_output',{})
  record('review_response_retry',{})
  record('stage_output_recorded',{stage:'review'})
  record('stage_finished',{status:'awaiting_findings_decision'})
  assert.equal(metrics().discardedAttemptSeconds,60)
})
