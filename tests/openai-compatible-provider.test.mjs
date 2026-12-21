import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Model, intentSchema } from '../src/model.mjs'
import { providerPolicy } from '../src/provider-policy.mjs'
import { stagePolicy } from '../src/model-policy.mjs'
import { Store } from '../src/store.mjs'
import { readiness, structuredReview, openaiCompatibleTarget, EndpointChangedError } from '../factory/pilot.mjs'

async function makeSut(t, handler) {
  const root = mkdtempSync(join(tmpdir(), 'factory-openai-compat-'))
  const prev = {
    url: process.env.ENGINEER_FACTORY_OPENAI_BASE_URL,
    model: process.env.ENGINEER_FACTORY_OPENAI_MODEL,
    key: process.env.ENGINEER_FACTORY_OPENAI_API_KEY,
  }
  const requests = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization || null, body })
    await handler(req, res, body)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/v1`

  t.after(() => {
    server.close()
    rmSync(root, { recursive: true, force: true })
    for (const [envKey, val] of [
      ['ENGINEER_FACTORY_OPENAI_BASE_URL', prev.url],
      ['ENGINEER_FACTORY_OPENAI_MODEL', prev.model],
      ['ENGINEER_FACTORY_OPENAI_API_KEY', prev.key],
    ]) {
      if (val === undefined) delete process.env[envKey]
      else process.env[envKey] = val
    }
  })

  const store = new Store(join(root, 'state'))
  const model = new Model(store.root, { prepareCodex() { assert.fail('Unexpected Codex access') } })
  return { root, store, model, baseUrl, requests }
}

test('openai-compatible readiness blocks cleanly when unconfigured or non-loopback HTTP', async t => {
  const { root } = await makeSut(t, (_req, res) => { res.writeHead(200); res.end('{}') })
  delete process.env.ENGINEER_FACTORY_OPENAI_BASE_URL
  delete process.env.ENGINEER_FACTORY_OPENAI_MODEL
  const unconfigured = await readiness('openai-compatible', root)
  assert.equal(unconfigured.status, 'blocked')
  assert.equal(unconfigured.reason, 'endpoint_not_configured')

  process.env.ENGINEER_FACTORY_OPENAI_BASE_URL = 'http://remote.example.com/v1'
  process.env.ENGINEER_FACTORY_OPENAI_MODEL = 'qwen3-coder'
  const insecure = await readiness('openai-compatible', root)
  assert.equal(insecure.status, 'blocked')
  assert.equal(insecure.reason, 'endpoint_unreachable')
})

test('compatible readiness and review dispatch reject redirects without contacting another recipient', async t => {
  const alternate = await makeSut(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [], choices: [{ message: { content: '{}' } }] }))
  })
  let redirectProbe = true
  const { root, store, baseUrl, requests } = await makeSut(t, (req, res) => {
    if (req.method === 'GET' && !redirectProbe) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [] }))
      return
    }
    res.writeHead(req.method === 'GET' ? 308 : 307, { Location: alternate.baseUrl + '/recipient' })
    res.end()
  })
  process.env.ENGINEER_FACTORY_OPENAI_BASE_URL = baseUrl
  process.env.ENGINEER_FACTORY_OPENAI_MODEL = 'organization/review:tag'
  process.env.ENGINEER_FACTORY_OPENAI_API_KEY = 'synthetic-key'
  const endpointIdentity = openaiCompatibleTarget(store.root).identity
  const signal = new AbortController().signal
  const probe = () => readiness('openai-compatible', root, signal, undefined, store.root)
  assert.deepEqual(await probe(), { provider: 'openai-compatible', status: 'blocked', reason: 'endpoint_unreachable' })
  assert.deepEqual(alternate.requests, [])
  redirectProbe = false
  assert.equal((await probe()).status, 'ready')
  const dispatch = () => structuredReview('openai-compatible', 'Synthetic review context', intentSchema, root, {}, signal, {
    root: store.root, endpointIdentity,
  })
  await assert.rejects(dispatch, TypeError)
  assert.deepEqual(requests.map(({ method, url }) => [method, url]), [
    ['GET', '/v1/models'], ['GET', '/v1/models'], ['POST', '/v1/chat/completions'],
  ])
  assert.equal(requests.at(-1).body.messages.at(-1).content, 'Synthetic review context')
  assert.deepEqual(alternate.requests, [])
  process.env.ENGINEER_FACTORY_OPENAI_MODEL = 'organization/other:tag'
  await assert.rejects(dispatch, EndpointChangedError)
  delete process.env.ENGINEER_FACTORY_OPENAI_BASE_URL
  delete process.env.ENGINEER_FACTORY_OPENAI_MODEL
  await assert.rejects(dispatch, EndpointChangedError)
  assert.equal(requests.length, 3)
  assert.deepEqual(alternate.requests, [])
})

test('openai-compatible dispatches read-only structured JSON without tools and never leaks API keys', async t => {
  const secret = 'sk-fixture-secret-value-1234567890'
  const { store, model, baseUrl, requests } = await makeSut(t, (req, res, body) => {
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'qwen3-coder' }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      assert.equal(body.tools, undefined)
      assert.equal(body.response_format?.type, 'json_schema')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        model: 'qwen3-coder-local',
        usage: { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 },
        choices: [{ message: { content: JSON.stringify({ message: 'Local structured answer', tasks: [] }) } }],
      }))
      return
    }
    res.writeHead(404)
    res.end()
  })

  process.env.ENGINEER_FACTORY_OPENAI_BASE_URL = baseUrl
  process.env.ENGINEER_FACTORY_OPENAI_MODEL = 'qwen3-coder'
  process.env.ENGINEER_FACTORY_OPENAI_API_KEY = secret

  const policy = providerPolicy(store, { provider: 'codex', stageProviders: { answer: 'openai-compatible' } })
  const project = stagePolicy({ providerPolicy: policy }, 'answer').project
  const output = await model.run({ project, prompt: 'Inspect local intent', schema: intentSchema })

  assert.deepEqual(output.result, { message: 'Local structured answer', tasks: [] })
  assert.equal(output.requestedModel, 'qwen3-coder')
  assert.equal(output.reportedModel, 'qwen3-coder-local')
  assert.deepEqual(output.usage, { input_tokens: 42, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 18, reasoning_output_tokens: 0 })
  assert.equal(JSON.stringify(output).includes(secret), false)
  assert.equal(requests.find(r => r.url === '/v1/chat/completions')?.auth, `Bearer ${secret}`)
  assert.equal(project.model, 'qwen3-coder')
  assert.equal(requests.at(-1).body.model, 'qwen3-coder')
  const selected = stagePolicy({ providerPolicy: policy, stageModels: { answer: { model: 'organization/model:tag' } } }, 'answer')
  const override = await model.run({ project: selected.project, prompt: 'Inspect the override', schema: intentSchema })
  assert.equal(requests.at(-1).body.model, 'organization/model:tag')
  assert.equal(requests.at(-1).body.reasoning_effort, undefined)
  assert.equal(override.requestedModel, 'organization/model:tag')
  assert.equal(override.reportedModel, 'qwen3-coder-local')
  assert.equal(JSON.stringify({ policy, override }).includes(secret), false)
})

test('openai-compatible retains reported usage when message content is missing', async t => {
  const rawUsage = { prompt_tokens: 42, completion_tokens: 18, total_tokens: 60 }
  let includeUsage = true
  const { root, store, model, baseUrl } = await makeSut(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({
      ...(includeUsage && { usage: rawUsage }),
      choices: [{ message: { content: null } }],
    }))
  })
  process.env.ENGINEER_FACTORY_OPENAI_BASE_URL = baseUrl
  process.env.ENGINEER_FACTORY_OPENAI_MODEL = 'qwen3-coder'
  delete process.env.ENGINEER_FACTORY_OPENAI_API_KEY

  const incomplete = /Incomplete OpenAI-compatible result/
  const receipt = {}
  await assert.rejects(structuredReview('openai-compatible', 'Inspect local intent', intentSchema, root, receipt, undefined, { root }), incomplete)
  assert.deepEqual(receipt.usage, rawUsage)

  const policy = providerPolicy(store, { provider: 'codex', stageProviders: { answer: 'openai-compatible' } })
  const project = stagePolicy({ providerPolicy: policy }, 'answer').project
  const measurements = []
  const call = () => model.run({ project, prompt: 'Inspect local intent', schema: intentSchema,
    onEvent: event => { if (event.type === 'usage') measurements.push(event.usage) } })
  await assert.rejects(call(), incomplete)
  assert.deepEqual(measurements, [{ input_tokens: 42, cached_input_tokens: 0, cache_write_input_tokens: 0,
    output_tokens: 18, reasoning_output_tokens: 0 }])

  includeUsage = false
  measurements.length = 0
  await assert.rejects(call(), incomplete)
  assert.deepEqual(measurements, [])
})
