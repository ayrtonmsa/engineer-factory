import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { Model } from '../src/model.mjs'
import { previewFocusedTests, runFocusedTests } from '../src/focused-tests.mjs'

async function makeSut(t, { ollamaHandler = null, modelStub = null } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ef-focused-tests-'))
  const data = join(root, 'data')
  const repo = join(root, 'repo')
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'tests'), { recursive: true })
  writeFileSync(join(repo, 'AGENTS.md'), '# Sample repo\n')
  writeFileSync(join(repo, 'src', 'calc.mjs'), 'export const add = (a, b) => a + b\n')
  writeFileSync(join(repo, 'tests', 'calc.test.mjs'), "import assert from 'node:assert/strict'\nassert.equal(1 + 1, 2)\n")
  execFileSync('git', ['init', '-b', 'develop'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })

  const prevEnv = {
    url: process.env.ENGINEER_FACTORY_OPENAI_BASE_URL,
    model: process.env.ENGINEER_FACTORY_OPENAI_MODEL,
    key: process.env.ENGINEER_FACTORY_OPENAI_API_KEY,
    custom: process.env.FIXTURE_OLLAMA_TOKEN,
  }
  delete process.env.ENGINEER_FACTORY_OPENAI_BASE_URL
  delete process.env.ENGINEER_FACTORY_OPENAI_MODEL
  delete process.env.ENGINEER_FACTORY_OPENAI_API_KEY

  let server = null
  let baseUrl = null
  if (ollamaHandler) {
    server = http.createServer(async (req, res) => {
      const chunks = []
      for await (const c of req) chunks.push(c)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null
      await ollamaHandler(req, res, body)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    baseUrl = `http://127.0.0.1:${server.address().port}/v1`
  }

  let app = null
  t.after(() => {
    app?.close()
    if (server) { server.close(); server.closeAllConnections() }
    rmSync(root, { recursive: true, force: true })
    for (const [k, v] of [
      ['ENGINEER_FACTORY_OPENAI_BASE_URL', prevEnv.url],
      ['ENGINEER_FACTORY_OPENAI_MODEL', prevEnv.model],
      ['ENGINEER_FACTORY_OPENAI_API_KEY', prevEnv.key],
      ['FIXTURE_OLLAMA_TOKEN', prevEnv.custom],
    ]) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  app = application({
    root: data,
    origin: 'http://127.0.0.1:4328',
    ...(modelStub ? { model: modelStub } : {}),
  })

  const project = await app.command('project.save', {
    name: 'sample-repo',
    repository: repo,
    instructionsRoot: repo,
    entryInstruction: 'AGENTS.md',
    instructionPaths: ['AGENTS.md'],
    baseBranch: 'develop',
  })

  return { app, root, data, repo, project, baseUrl }
}

test('factory.openai-compatible persists validated endpoint metadata without exposing secret values', async t => {
  const secretValue = 'sk-local-ollama-secret-999999999'
  process.env.FIXTURE_OLLAMA_TOKEN = secretValue
  const { app, baseUrl } = await makeSut(t, {
    ollamaHandler: (req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }] }))
    },
  })

  await assert.rejects(
    () => app.command('factory.openai-compatible', { baseUrl: 'http://remote.example/v1', model: 'qwen3:8b' }),
    /HTTPS/
  )
  await assert.rejects(
    () => app.command('factory.openai-compatible', { baseUrl: 'https://user:pass@remote.example/v1', model: 'qwen3:8b' }),
    /Credentials/
  )

  const saved = await app.command('factory.openai-compatible', {
    baseUrl,
    model: 'qwen3:8b',
    apiKeyEnv: 'FIXTURE_OLLAMA_TOKEN',
  })
  assert.deepEqual(saved, { baseUrl, model: 'qwen3:8b', apiKeyEnv: 'FIXTURE_OLLAMA_TOKEN' })

  const overview = await app.command('overview', { view: 'dashboard' })
  assert.deepEqual(overview.openaiCompatible, saved)
  assert.equal(JSON.stringify(overview).includes(secretValue), false)
})

test('focused tests spend zero model calls on pass and enforce recipe validation', async t => {
  let modelCalls = 0
  const modelStub = {
    async run() {
      modelCalls++
      throw new Error('Model must not be called when deterministic tests pass')
    },
  }
  const { app, project } = await makeSut(t, { modelStub })

  await assert.rejects(
    () => app.command('project.test-recipes', { id: project.id, isolated: { command: 'npm test && echo hi', args: [] } }),
    /explicit executable/
  )

  const configured = await app.command('project.test-recipes', {
    id: project.id,
    isolated: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      timeoutMs: 30_000,
    },
  })
  assert.ok(configured.testRecipesDigest)

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Verify calc unit test',
    goal: 'Run touched unit test',
  })
  // Simulate plan paths touching calc test
  const withPlan = { ...task, project: configured, plan: { paths: ['src/calc.mjs', 'tests/calc.test.mjs'] } }
  const preview = previewFocusedTests(withPlan, 'isolated')
  assert.deepEqual(preview.paths, ['tests/calc.test.mjs'])
  assert.deepEqual(preview.args, ['--test', 'tests/calc.test.mjs'])
  assert.equal(preview.requiresDependencyConfirmation, false)

  const outcome = await runFocusedTests(
    withPlan,
    { mode: 'isolated', digest: preview.digest, runTriage: true },
    {
      model: modelStub,
      runner: async (_cwd, cmd, args) => {
        assert.equal(cmd, process.execPath)
        assert.deepEqual(args, ['--test', 'tests/calc.test.mjs'])
        return { exitCode: 0, durationMs: 42, stdout: 'pass 1\n', stderr: '' }
      },
    }
  )

  assert.equal(outcome.status, 'passed')
  assert.equal(outcome.scope, 'touched-isolated')
  assert.equal(outcome.triage, null)
  assert.equal(modelCalls, 0)
})

test('failed focused tests redact secrets and run pluggable test-triage via saved Ollama endpoint', async t => {
  const leakedToken = 'sk-proj-secretshouldneverleak123456'
  let receivedPrompt = ''
  const { app, project, baseUrl } = await makeSut(t, {
    ollamaHandler: (req, res, body) => {
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ data: [{ id: 'qwen3:8b' }] }))
        return
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        receivedPrompt = body.messages[1].content
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          model: 'qwen3:8b',
          usage: { prompt_tokens: 90, completion_tokens: 35, total_tokens: 125 },
          choices: [{
            message: {
              content: JSON.stringify({
                summary: '1 unit test failed in calc.test.mjs due to off-by-one expectation.',
                failures: [{
                  testName: 'add sums two integers',
                  file: 'tests/calc.test.mjs',
                  line: '2',
                  error: 'Expected 3, got 2',
                  suspectedCause: 'Assertion expects 3 for 1 + 1',
                }],
              }),
            },
          }],
        }))
        return
      }
      res.writeHead(404)
      res.end()
    },
  })

  await app.command('factory.openai-compatible', { baseUrl, model: 'qwen3:8b' })
  const configured = await app.command('project.test-recipes', {
    id: project.id,
    integration: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      prerequisites: 'Docker + local Postgres running on 5432',
    },
  })

  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Run focused integration tests',
    goal: 'Check integration test with DB running',
  })
  const withPlan = { ...task, project: configured, plan: { paths: ['tests/calc.test.mjs'] } }
  const preview = previewFocusedTests(withPlan, 'integration')
  assert.equal(preview.requiresDependencyConfirmation, true)
  assert.match(preview.prerequisites, /Postgres/)

  // Must block without explicit dependency confirmation!
  await assert.rejects(
    () => runFocusedTests(withPlan, { mode: 'integration', digest: preview.digest, confirmDependenciesReady: false }),
    /Docker, banco/
  )

  // Must block with stale digest!
  await assert.rejects(
    () => runFocusedTests(withPlan, { mode: 'integration', digest: 'stale-digest', confirmDependenciesReady: true }),
    /expirou/
  )

  // Succeeds with explicit confirmation + runs Ollama triage on failure without leaking secrets!
  const outcome = await runFocusedTests(
    withPlan,
    {
      mode: 'integration',
      digest: preview.digest,
      confirmDependenciesReady: true,
      runTriage: true,
      triageProvider: 'openai-compatible',
      triageReasoning: 'low',
    },
    {
      model: new Model(app.store.root, { prepareCodex() { assert.fail('Unexpected Codex access') } }),
      runner: async () => ({
        exitCode: 1,
        durationMs: 118,
        stdout: `FAIL tests/calc.test.mjs:2 Expected 3, got 2 (debug token ${leakedToken})`,
        stderr: '',
      }),
    }
  )

  assert.equal(outcome.status, 'failed')
  assert.equal(outcome.scope, 'touched-integration')
  assert.equal(outcome.confirmedDependencies, true)
  assert.equal(outcome.triage.failures.length, 1)
  assert.equal(outcome.triage.failures[0].file, 'tests/calc.test.mjs')
  assert.equal(outcome.triageMeta.provider, 'openai-compatible')
  assert.equal(outcome.triageMeta.model, 'qwen3:8b')
  assert.equal(receivedPrompt.includes(leakedToken), false)
  assert.equal(outcome.excerpt.includes(leakedToken), false)
  assert.ok(receivedPrompt.includes('[redacted]'))
})

test('task.tests.preview and task.tests.run persist focused test evidence through the application boundary', async t => {
  const { app, project } = await makeSut(t)
  await app.command('project.test-recipes', {
    id: project.id,
    integration: {
      command: process.execPath,
      args: ['--test', '{paths}'],
      pathPattern: '^tests/.*\\.test\\.mjs$',
      prerequisites: 'Local Node runtime',
    },
  })
  const task = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Command boundary test run',
    goal: 'Run calc.test.mjs via application command',
  })
  app.store.put('tasks', { ...task, plan: { paths: ['tests/calc.test.mjs'] } })

  const preview = await app.command('task.tests.preview', { id: task.id, mode: 'integration' })
  assert.deepEqual(preview.paths, ['tests/calc.test.mjs'])
  assert.equal(preview.requiresDependencyConfirmation, true)

  const run = await app.command('task.tests.run', {
    id: task.id,
    mode: 'integration',
    digest: preview.digest,
    confirmDependenciesReady: true,
    runTriage: false,
  })
  assert.equal(run.status, 'passed')
  assert.equal(run.exitCode, 0)

  const inspected = await app.command('task.inspect', { id: task.id })
  assert.equal(inspected.task.focusedTests.length, 1)
  assert.equal(inspected.task.focusedTests[0].status, 'passed')
  assert.ok(inspected.events.some(ev => ev.type === 'focused_tests'))
})
