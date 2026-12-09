import test from 'node:test'
import assert from 'node:assert/strict'
import { activityProgress, activityTiming, timingTransition, objectiveMetrics, flowMetrics, inspectedFile, providerNotice, watchTask } from '../src/activity-progress.mjs'
import { remediationEstimate } from '../src/task-recovery.mjs'

function makeSut() {
  const task = {status:'running',stage:'execute',limits:{minutes:45}}
  const events = []
  function record(type,data) { events.push({type,data,at:new Date(events.length * 60000).toISOString()}) }
  return { task, record, read:()=>activityProgress(task,events), metrics:()=>flowMetrics(task,events,[]) }
}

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
