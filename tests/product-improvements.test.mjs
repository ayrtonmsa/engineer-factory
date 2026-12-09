import test from 'node:test'
import assert from 'node:assert/strict'
import { productImprovements } from '../src/product-improvements.mjs'

function makeSut(histories = {}) {
  const calls = []
  const store = {
    list(collection) {
      calls.push(collection)
      assert.equal(collection, 'tasks')
      return Object.keys(histories).map(id => ({ id, projectId: id, error: 'PRIVATE ERROR', results: [{ findings: ['PRIVATE FINDING'] }] }))
    },
    events(id) { return histories[id].map(type => ({ type, data: { error: 'PRIVATE ERROR', questions: ['PRIVATE QUESTION'] } })) },
  }
  return { inspect: () => productImprovements(store), calls }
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
