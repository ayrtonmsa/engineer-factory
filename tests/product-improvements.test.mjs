import test from 'node:test'
import assert from 'node:assert/strict'
import { productImprovements } from '../src/product-improvements.mjs'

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
  return { inspect: locale => productImprovements(store,locale), calls, reads }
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
