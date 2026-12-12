import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { Decisions } from '../src/decisions.mjs'
import { application } from '../src/application.mjs'

const key = 'sk-fixture-never-a-real-api-key'
const criteria = { escalate: 'Complex work', baseline: 'Routine work', insufficient_evidence: 'Unknown' }
function response(choice = 'escalate', confidence = 0.99) {
  return new Response(JSON.stringify({ model: 'gpt-6-luna', answers: [{ name: 'assessment', type: 'choice', choice, confidence, probabilities: Object.keys(criteria).map(value => ({ value, probability: value === choice ? 0.99 : 0.005 })) }], usage: { input_tokens: 20, output_tokens: 2 } }))
}
function makeSut(t, fetchRequest = async () => response(), environment = {}) {
  const root = mkdtempSync(join(tmpdir(), 'engineer-decisions-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new Store(root), requests = []
  const decisions = new Decisions(store, async (...args) => { requests.push(args); return fetchRequest(...args) }, environment)
  const config = { enabled: true, mode: 'shadow', operations: ['model_routing','planning_resolution','review_duplicates','execution_blocker'], escalatedModel: 'gpt-6-astra', maxCallsPerTask: 3 }
  decisions.save(config); decisions.saveKey({ key })
  return { root, store, decisions, requests, config }
}
test('secret is private, status is redacted, rotation invalidates verification and removal works', async t => {
  const sut = makeSut(t)
  assert.equal(statSync(sut.store.path('credentials', 'openai-decisions')).mode & 0o777, 0o600)
  assert.equal(JSON.stringify(sut.decisions.status()).includes(key), false)
  sut.decisions.saveKey({ remove: true }); assert.equal(sut.decisions.status().keyPresent, false)
  assert.equal((await sut.decisions.evaluate('model_routing', {}, criteria)).reason, 'missing_key')
  assert.equal(sut.requests.length, 0)
})
test('disabled integration and sensitive evidence make no network request', async t => {
  const sut = makeSut(t)
  assert.equal((await sut.decisions.evaluate('model_routing', { text: key }, criteria)).reason, 'sensitive_evidence')
  sut.decisions.save({ ...sut.config, enabled: false })
  assert.equal((await sut.decisions.evaluate('model_routing', {}, criteria)).reason, 'disabled')
  assert.equal(sut.requests.length, 0)
})
test('provider errors and malformed probabilities fail closed without logging response bodies', async t => {
  const sut = makeSut(t, async () => new Response(key, { status: 401 }))
  const denied = await sut.decisions.evaluate('model_routing', {}, criteria)
  assert.equal(denied.reason, 'http_401'); assert.equal(JSON.stringify(denied).includes(key), false)
  sut.decisions.fetch = async () => { const out = await response().json(); out.answers[0].probabilities[1].value = 'escalate'; return Response.json(out) }
  assert.equal((await sut.decisions.evaluate('model_routing', {}, criteria)).reason, 'invalid_response')
})
test('shadow routing does not change execution and active routing only escalates an unpinned model', async t => {
  const sut = makeSut(t)
  const task = { id: 'task', project: { reasoning: 'medium', model: '' }, stage: 'execute', goal: 'Security work', tokens: 0 }
  const shadow = await sut.decisions.route(task)
  assert.equal(shadow.project.model, ''); assert.equal(shadow.assessment.applied, false)
  sut.decisions.save({ ...sut.config, mode: 'active' })
  const active = await sut.decisions.route(task)
  assert.equal(active.project.model, 'gpt-6-astra'); assert.equal(active.assessment.applied, true)
  assert.equal(task.project.model, ''); assert.equal(task.tokens, 44)
  task.project.model = 'operator-model'
  assert.equal((await sut.decisions.route(task)).assessment, null)
  assert.equal(sut.requests.length, 2)
})
test('Decisions follows the current repeated custom step and protects explicit models', async t => {
  const sut = makeSut(t)
  sut.decisions.save({ ...sut.config, mode: 'active' })
  const task = { id: 'fixture', stage: 'review', stageIndex: 0, tokens: 0, goal: 'Review synthetic evidence',
    project: { providerPolicy: { provider: 'codex', stages: {} } },
    customSteps: [{ stage: 'review', provider: 'claude' }, { stage: 'review', provider: 'codex' }],
  }
  assert.equal((await sut.decisions.route(task)).assessment, null)
  assert.equal(await sut.decisions.assess(task, 'review_duplicates', {}, criteria), null)
  assert.equal(sut.requests.length, 0)
  task.stageIndex = 1
  assert.equal((await sut.decisions.route(task, undefined, { provider: 'codex', model: 'fixture-selected' })).assessment, null)
  assert.equal(sut.requests.length, 0)
  const routed = await sut.decisions.route(task, undefined, { provider: 'codex', model: null })
  assert.equal(routed.project.model, sut.config.escalatedModel)
  assert.equal(sut.requests.length, 1)
})

test('configuration changed during request prevents applying an accepted routing choice', async t => {
  const sut = makeSut(t)
  sut.decisions.save({ ...sut.config, mode: 'active' })
  sut.decisions.fetch = async () => { sut.decisions.save({ ...sut.config, enabled: false }); return response() }
  const result = await sut.decisions.route({ id: 'task', project: {}, stage: 'review', goal: 'Complex', tokens: 0 })
  assert.equal(result.assessment.applied, false); assert.equal(result.project.model, undefined)
})
test('call budgets and weak confidence preserve the original model', async t => {
  const sut = makeSut(t, async () => response('escalate', 0.6))
  sut.decisions.save({ ...sut.config, mode: 'active', maxCallsPerTask: 1 })
  const task = { id: 'task', project: {}, stage: 'review', tokens: 0 }
  assert.equal((await sut.decisions.route(task)).assessment.status, 'human_required')
  assert.equal((await sut.decisions.route(task)).assessment.reason, 'call_budget')
  assert.equal(sut.requests.length, 1)
})
test('synthetic verification is explicit and never sends project evidence', async t => {
  const sut = makeSut(t, async (_url, init) => {
    const body = JSON.parse(init.body)
    assert.deepEqual(JSON.parse(body.input), { sample: 'connection check' })
    return Response.json({ model: 'gpt-6-luna', answers: [{ name: 'assessment', type: 'choice', choice: 'ready', confidence: 1, probabilities: [{ value: 'ready', probability: 1 }, { value: 'insufficient_evidence', probability: 0 }] }], usage: { input_tokens: 1, output_tokens: 1 } })
  })
  sut.decisions.save({ ...sut.config, enabled: false })
  assert.equal((await sut.decisions.verify()).status, 'accepted')
  assert.equal(sut.decisions.status().verification.status, 'accepted')
  sut.decisions.saveKey({ key: 'sk-another-fixture-key-only' })
  assert.equal(sut.decisions.status().verification, null)
})
test('environment key wins over local storage and is not returned by the application', async t => {
  const sut = makeSut(t, undefined, { OPENAI_DECISIONS_API_KEY: key })
  sut.decisions.saveKey({ remove: true }); assert.equal(sut.decisions.status().keySource, 'environment')
  const app = application({ root: sut.root, origin: 'http://127.0.0.1:4338', model: {} }); t.after(() => app.close())
  await app.command('decisions.key', { key })
  assert.equal(JSON.stringify(await app.command('overview')).includes(key), false)
  assert.equal(JSON.stringify(await app.command('decisions.status')).includes(key), false)
})
test('cancelled requests do not apply routing and transport error details remain private', async t => {
  const sut = makeSut(t, async () => { throw new Error(key) })
  const controller = new AbortController(); controller.abort()
  const result = await sut.decisions.evaluate('model_routing', {}, criteria, controller.signal)
  assert.equal(result.reason, 'interrupted'); assert.equal(JSON.stringify(result).includes(key), false)
})


test('an enabled integration without a secret blocks start until configured or disabled', t => {
  const sut = makeSut(t)
  sut.decisions.saveKey({ remove: true })
  assert.throws(() => sut.decisions.assertReady(), /API key is missing/)
  sut.decisions.save({ ...sut.config, enabled: false })
  assert.doesNotThrow(() => sut.decisions.assertReady())
})


test('accepted Decisions cache reuses only identical evidence and configuration without double counting usage',async t=>{
  const sut=makeSut(t)
  const first=await sut.decisions.evaluate('model_routing',{baseline:'a'},criteria)
  const reused=await sut.decisions.evaluate('model_routing',{baseline:'a'},criteria)
  assert.equal(reused.cachedFrom,first.id);assert.equal(reused.providerRequests,0);assert.equal(reused.usage,null)
  await sut.decisions.evaluate('model_routing',{baseline:'b'},criteria)
  assert.equal(sut.requests.length,2)
})
