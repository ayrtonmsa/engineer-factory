import test from 'node:test'
import assert from 'node:assert/strict'
import { validateFeatureAnalysis } from '../src/feature-analysis.mjs'

function makeSut() {
  const slice = (id, dependsOn = []) => ({ id, parentFeature: 'feature', title: id, paths: ['file.txt'], dependsOn, branch: `feature/${id}`, startRef: 'proposed', worktree: `proposed-${id}`, prTarget: 'feature/base', acceptanceCriteria: ['Preserve behavior'], validation: ['CI pending'] })
  return { decision: 'split', reason: 'Distinct outcomes', baseRole: 'Integration', evidence: ['file.txt'], slices: [slice('base'), slice('a', ['base']), slice('b', ['base']), slice('c', ['a'])], waves: [['base'], ['a', 'b'], ['c']], integrationOrder: ['base','a','b','c'], risks: [], openQuestions: [] }
}

test('accepts mixed parallel and sequential feature delivery', () => {
  const sut = makeSut()
  assert.equal(validateFeatureAnalysis(sut), sut)
})

test('rejects cycles, unknown prerequisites and false parallelism', () => {
  for (const mutate of [value => value.slices[0].dependsOn.push('c'), value => value.slices[1].dependsOn.push('missing'), value => value.waves = [['base','a','b'],['c']]]) {
    const sut = makeSut(); mutate(sut)
    assert.throws(() => validateFeatureAnalysis(sut), /dependency|parallel/)
  }
})

test('requires complete integration inventory and a real decision', () => {
  const sut = makeSut(); sut.integrationOrder.pop()
  assert.throws(() => validateFeatureAnalysis(sut), /each slice once/)
  sut.decision = 'keep_together'
  sut.slices = []; sut.waves = []; sut.integrationOrder = []
  assert.equal(validateFeatureAnalysis(sut).decision, 'keep_together')
  sut.decision = 'needs_decision'
  assert.throws(() => validateFeatureAnalysis(sut), /unresolved decision/)
})
