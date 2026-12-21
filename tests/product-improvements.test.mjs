import test from 'node:test'
import assert from 'node:assert/strict'
import { productImprovements } from '../src/product-improvements.mjs'
import { makeSut as makeApplicationSut } from './parity-fixture.mjs'

function makeSut(histories = {}) {
  const calls = [], reads = []
  const store = {
    list(collection) {
      calls.push(collection)
      assert.equal(collection, 'tasks')
      return Object.keys(histories).map(id => ({ id, projectId: id, error: 'PRIVATE ERROR', results: [{ findings: ['PRIVATE FINDING'] }] }))
    },
    events(id) { reads.push(id); return histories[id].map(type => typeof type === 'string' ? { type, data: { error: 'PRIVATE ERROR', questions: ['PRIVATE QUESTION'] } } : type) },
  }
  return { inspect: (locale,scope) => productImprovements(store,locale,scope), calls, reads, store }
}

test('product improvements rank operational signals across projects without reading findings or raw errors', () => {
  const sut = makeSut({ a: ['failed', 'failed', 'questions_requested', 'questions_requested'], b: ['failed'], c: ['invalid_documentation_output'] })
  const report = sut.inspect()
  assert.equal(report.totalActivities, 3)
  assert.equal(report.affectedActivities, 3)
  assert.equal(report.observations[0].id, 'execution-failure')
  assert.equal(report.observations[0].occurrences, 3)
  assert.equal(report.observations[0].affectedActivities, 2)
  assert.equal(report.observations.find(item => item.id === 'question-rounds').occurrences, 1)
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE/)
  assert.deepEqual(sut.calls, ['tasks'])
})

test('ordinary approvals, project reviews and operator interruptions are not product failures', () => {
  const report = makeSut({ a: ['plan_approved', 'proposal_decided', 'findings_decided', 'review_incomplete', 'validation_evidence_recorded', 'interrupted', 'questions_requested'] }).inspect()
  assert.deepEqual(report.observations, [])
  assert.equal(report.affectedActivities, 0)
})

test('restart and documentation recovery remain observations even after successful completion', () => {
  const report = makeSut({ a: ['interrupted_on_restart', 'documentation_omission_accepted', 'stage_finished'], b: [] }).inspect()
  assert.equal(report.activitiesWithHistory, 1)
  assert.equal(report.totalActivities, 2)
  assert.equal(report.affectedActivities, 1)
  assert.deepEqual(report.observations.map(item => item.id).sort(), ['documentation-recovery', 'restart'])
  assert.deepEqual(makeSut().inspect().observations, [])
})

test('recurring signals use one history read per task and aggregate only measured operational fields',()=>{
  const start={type:'runtime_selected',at:'2026-01-01T00:00:00Z',data:{attemptId:'PRIVATE ONE',stage:'PRIVATE STAGE',provider:'codex'}}
  const next={...start,data:{...start.data,attemptId:'PRIVATE TWO'}}
  const usage={type:'model',at:'2026-01-01T01:01:00Z',data:{type:'usage',usage:{input_tokens:1000000,output_tokens:50}}}
  const histories={one:[start,start,next,usage,'plan_revision_requested','automatic_action_held','budget_paused'],two:['budget_paused'],three:[]}
  const sut=makeSut(histories)
  const report=sut.inspect('en')
  assert.deepEqual(sut.calls,['tasks'])
  assert.deepEqual(sut.reads,['one','two','three'])
  assert.equal(report.observations[0].id,'budget-pauses')
  const repeated=report.observations.find(item=>item.id==='repeated-stages')
  assert.equal(repeated.occurrences,1)
  assert.deepEqual(repeated.evidence,{calls:2,elapsedSeconds:3660,timedActivities:1,countedTokens:1000050,measuredActivities:1})
  for(const id of ['replanning','automatic-holds','long-activity','high-volume'])assert.ok(report.observations.some(item=>item.id===id))
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/)
  assert.match(repeated.title,/Repeated/)
  assert.deepEqual(report,makeSut(histories).inspect('en'))
  const reduced=makeSut({one:[start]}).inspect()
  assert.deepEqual(reduced.observations,[])
})

test('scoped analysis correlates revisions and decision digests without returning private fields',()=>{
  const stage=(attemptId,baseline)=>[
    {type:'stage_started',data:{baseline,stage:'PRIVATE STAGE'}},
    {type:'runtime_selected',data:{attemptId,stage:'PRIVATE STAGE',provider:'codex'}},
    {type:'stage_finished',data:{stage:'PRIVATE STAGE'}}]
  const decision={type:'proposal_decided',data:{proposalId:'PRIVATE OBJECT',decision:{actor:'PRIVATE ACTOR',digest:'PRIVATE DIGEST',decision:'approve'}}}
  const sut=makeSut({one:[...stage('first','PRIVATE BASE'),...stage('second','PRIVATE BASE'),...stage('third','PRIVATE OTHER'),
    decision,decision,{...decision,data:{...decision.data,proposalId:'PRIVATE DIFFERENT'}},
    {...decision,data:{...decision.data,decision:{...decision.data.decision,actor:'PRIVATE OTHER ACTOR'}}},
    {...decision,data:{...decision.data,decision:{...decision.data.decision,digest:'PRIVATE OTHER DIGEST'}}},
    'interrupted',{type:'workspace_validation_blocked',data:{checks:{eslint:{status:'missing_binary',path:'PRIVATE PATH'}}}}],foreign:['failed']})
  const report=sut.inspect('en',{projectId:'one',id:'one'})
  assert.deepEqual(sut.reads,['one'])
  assert.equal(report.scope,'activity')
  assert.equal(report.totalActivities,1)
  assert.equal(report.completion.calls,3)
  assert.equal(report.completion.repeatedStages,2)
  assert.equal(report.completion.repeatedRevision,1)
  assert.equal(report.completion.repeatedDecisions,1)
  assert.equal(report.completion.missingTools,1)
  assert.equal(report.completion.interruptions,1)
  assert.equal(report.completion.countedTokens,null)
  assert.equal(report.completion.comparison.high,null)
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE|foreign/)
  const project=sut.inspect('pt-BR',{projectId:'one'})
  assert.equal(project.scope,'project')
  assert.equal(project.completion,null)
  assert.deepEqual(project.totals,report.totals)
  assert.deepEqual(sut.reads,['one','one'])
  assert.match(project.observations.find(item=>item.id==='same-revision').title,/mesma revisão/)
})

test('the command rejects foreign and malformed scopes before reading activity histories',async t=>{
  const {app,project,task,calls}=makeApplicationSut(t)
  const foreign={...task,id:'foreign-activity',projectId:'foreign-project'}
  app.store.put('tasks',foreign)
  const events=app.store.events.bind(app.store),reads=[]
  app.store.events=id=>{reads.push(id);return events(id)}
  for(const input of [{id:task.id},{projectId:project.id,id:foreign.id},{projectId:'../private'},
    {projectId:project.id,id:task.id,extra:true},{projectId:'unknown-project'}]){
    await assert.rejects(app.command('product.improvements',input))
  }
  assert.deepEqual(reads,[])
  const report=await app.command('product.improvements',{projectId:project.id,id:task.id})
  assert.equal(report.scope,'activity')
  assert.deepEqual(reads,[task.id])
  assert.equal(report.totalActivities,1)
  assert.equal(report.completion.calls,0)
  assert.doesNotMatch(JSON.stringify(report),/Bounded fixture change|foreign-activity|foreign-project/)
  assert.equal(calls.length,0)
})

for(const basis of ['uncached_output','total'])test('forecast comparison preserves zero and accounting compatibility for '+basis,()=>{
  const sut=makeSut({one:[{type:'runtime_selected',data:{attemptId:'a',stage:'review',provider:'codex'}},
    {type:'model',data:{type:'usage',usage:{input_tokens:100,cached_input_tokens:100,output_tokens:0}}}]})
  const list=sut.store.list.bind(sut.store)
  const forecast={basis:'uncached_output',countedTokens:0,minimumAttempts:1,projectedAttempts:2,tokens:{low:0,high:20,uncertain:false}}
  sut.store.list=collection=>list(collection).map(task=>({...task,limits:{tokenBasis:basis},initialProjection:forecast}))
  const report=sut.inspect('en',{projectId:'one',id:'one'})
  const compatible=basis==='uncached_output'
  assert.equal(report.totals.comparedActivities,compatible?1:0)
  assert.equal(report.completion.countedTokens,compatible?0:100)
  assert.equal(report.completion.comparison.additional,compatible?0:null)
  assert.equal(report.completion.comparison.high,compatible?20:null)
  assert.equal(report.completion.comparison.uncertain,!compatible)
  assert.deepEqual(sut.reads,['one'])
})

test('only compatible measured overruns and known delivery operations enter the report',()=>{
  const sut=makeSut({one:[{type:'delivery_check_measured',data:{operation:'PRIVATE PATH',status:'failed',durationMs:1}},
    {type:'stage_finished',data:{status:'completed'}}]})
  const list=sut.store.list.bind(sut.store)
  sut.store.list=collection=>list(collection).map(task=>({...task,target:'workspace',tokens:150,
    initialProjection:{basis:'total',countedTokens:10,tokens:{low:50,high:100,uncertain:true}}}))
  const report=sut.inspect('en',{projectId:'one',id:'one'})
  assert.equal(report.totals.actualAdditional,140)
  assert.equal(report.totals.estimatedHigh,100)
  assert.equal(report.totals.uncertainActivities,1)
  assert.equal(report.observations.find(item=>item.id==='forecast-overrun').occurrences,1)
  assert.deepEqual(report.delivery.operations,{})
  assert.doesNotMatch(JSON.stringify(report),/PRIVATE/)
})

test('delivery measurements count each handoff once and separate batch from commit time',()=>{
  const history = [{type:'stage_finished',data:{status:'ready_for_manual_review'}},
    {type:'delivery_check_measured',data:{operation:'batch_pre_commit',durationMs:3,status:'passed'}},
    {type:'delivery_check_measured',data:{operation:'git_commit',durationMs:7,status:'passed'}}]
  const delivery = productImprovements({list:()=>[{id:'one',target:'workspace'},{id:'two',target:'workspace'}],
    events:id=>id==='one'?history:[{type:'delivery_incomplete'},...history]}).delivery
  assert.equal(delivery.handoffs,2)
  assert.equal(delivery.firstPassHandoffs,1)
  assert.deepEqual(delivery.reworkCauses,{incomplete_delivery:1})
  assert.deepEqual(delivery.operations,{batch_pre_commit:{runs:2,durationMs:6},git_commit:{runs:2,durationMs:14}})
})
