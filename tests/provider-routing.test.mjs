import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { Model, intentSchema } from '../src/model.mjs'
import { stagePolicy } from '../src/model-policy.mjs'
import { recommendFactoryRouting, validateFactoryRouting } from '../src/provider-routing.mjs'
import { Store } from '../src/store.mjs'
import { installFixtureCli } from './native-cli-fixture.mjs'

async function makeSut(t, { readyProviders = ['codex', 'gemini', 'claude', 'openai-compatible'], probe } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ef-provider-routing-'))
  const data = join(root, 'data')
  const repo = join(root, 'repo')
  mkdirSync(repo, { recursive: true })
  writeFileSync(join(repo, 'AGENTS.md'), '# Sample repo\n')
  execFileSync('git', ['init', '-b', 'develop'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'fixture@example.com'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })

  const app = application({
    root: data,
    origin: 'http://127.0.0.1:4328',
    providerReadiness: probe || (async (provider) => (
      readyProviders.includes(provider)
        ? { provider, status: 'ready', version: `${provider} 1.0` }
        : { provider, status: 'blocked', reason: 'not_logged_in' }
    )),
  })
  t.after(() => {
    app.close()
    rmSync(root, { recursive: true, force: true })
  })

  const project = await app.command('project.save', {
    name: 'routing-repo',
    repository: repo,
    instructionsRoot: repo,
    entryInstruction: 'AGENTS.md',
    instructionPaths: ['AGENTS.md'],
    baseBranch: 'develop',
  })

  return { app, root, data, repo, project }
}

test('recommendFactoryRouting adapts strictly to 1, 2, 3, or 4 functional providers', () => {
  // A single provider keeps its native or configured model across effort tiers.
  const localModel = 'qwen2.5-coder:7b'
  for (const provider of ['codex', 'gemini', 'claude', 'openai-compatible']) {
    const plan = recommendFactoryRouting({ availableProviders: [provider], localModel })
    const expectedModel = provider === 'openai-compatible' ? localModel : null
    assert.equal(plan.defaultProvider, provider)
    assert.equal(plan.crossModelReview, false)
    for (const [stage, spec] of Object.entries(plan.stages)) {
      assert.equal(spec.provider, provider, stage)
      assert.equal(spec.model, expectedModel, stage)
    }
    assert.equal(plan.stages['test-triage'].reasoning, 'low')
    assert.equal(plan.stages.execute.reasoning, 'medium')
    const strongEffort = provider === 'openai-compatible' ? 'medium' : 'high'
    assert.equal(plan.stages.plan.reasoning, strongEffort)
    assert.equal(plan.stages.review.reasoning, strongEffort)
  }

  // 2 subscription providers (gemini + claude): cross-model review on claude, cheap test-triage on gemini
  const twoSub = recommendFactoryRouting({ availableProviders: ['gemini', 'claude'], preferredProvider: 'gemini' })
  assert.equal(twoSub.defaultProvider, 'gemini')
  assert.equal(twoSub.crossModelReview, true)
  assert.equal(twoSub.localTestTriage, false)
  assert.equal(twoSub.stages.execute.provider, 'gemini')
  assert.equal(twoSub.stages.plan.provider, 'gemini')
  assert.equal(twoSub.stages.review.provider, 'claude')
  assert.equal(twoSub.stages.review.model, null)
  assert.equal(twoSub.stages['test-triage'].provider, 'gemini')
  assert.equal(twoSub.stages['test-triage'].model, null)
  assert.equal(twoSub.stages['test-triage'].reasoning, 'low')

  // 2 providers (1 subscription + local): heavy work on subscription, test-triage on local
  const onePlusLocal = recommendFactoryRouting({
    availableProviders: ['claude', 'openai-compatible'],
    localModel: 'qwen2.5-coder:7b',
  })
  assert.equal(onePlusLocal.defaultProvider, 'claude')
  assert.equal(onePlusLocal.crossModelReview, false)
  assert.equal(onePlusLocal.localTestTriage, true)
  assert.equal(onePlusLocal.stages.plan.provider, 'claude')
  assert.equal(onePlusLocal.stages.review.provider, 'claude')
  assert.equal(onePlusLocal.stages['test-triage'].provider, 'openai-compatible')
  assert.equal(onePlusLocal.stages['test-triage'].model, 'qwen2.5-coder:7b')

  // 3 subscription providers: primary (gemini), review (claude), quality (codex), cheap test-triage (gemini)
  const threeSub = recommendFactoryRouting({
    availableProviders: ['codex', 'gemini', 'claude'],
    preferredProvider: 'gemini',
  })
  assert.equal(threeSub.defaultProvider, 'gemini')
  assert.equal(threeSub.stages.plan.provider, 'gemini')
  assert.equal(threeSub.stages.execute.provider, 'gemini')
  assert.equal(threeSub.stages.review.provider, 'claude')
  assert.equal(threeSub.stages.quality.provider, 'codex')
  assert.equal(threeSub.stages['test-triage'].provider, 'gemini')
  assert.equal(threeSub.stages['test-triage'].model, null)

  // 4 providers: primary (gemini), review (claude), quality (codex), test-triage (openai-compatible)
  const allFour = recommendFactoryRouting({
    availableProviders: ['codex', 'gemini', 'claude', 'openai-compatible'],
    preferredProvider: 'gemini',
    localModel: 'qwen2.5-coder:7b',
  })
  assert.equal(allFour.availableCount, 4)
  assert.equal(allFour.defaultProvider, 'gemini')
  assert.equal(allFour.stages.plan.provider, 'gemini')
  assert.equal(allFour.stages.plan.model, null)
  assert.equal(allFour.stages.execute.provider, 'gemini')
  assert.equal(allFour.stages.execute.model, null)
  assert.equal(allFour.stages.review.provider, 'claude')
  assert.equal(allFour.stages.review.model, null)
  assert.equal(allFour.stages.quality.provider, 'codex')
  assert.equal(allFour.stages['test-triage'].provider, 'openai-compatible')
  assert.equal(allFour.stages['test-triage'].model, 'qwen2.5-coder:7b')
})

test('factory.routing preview/apply/clear persists defaults, rejects stale digests, and preserves existing tasks', async t => {
  const { app, project } = await makeSut(t, {
    readyProviders: ['codex', 'gemini', 'claude', 'openai-compatible'],
  })
  await app.command('factory.openai-compatible', { baseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5-coder:7b' })
  await app.command('factory.provider', { provider: 'gemini' })

  // Create an activity BEFORE applying routing defaults — it must retain its frozen policy.
  const earlierTask = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'Before routing defaults',
    goal: 'Inspect behavior before routing defaults are saved',
  })
  assert.equal(earlierTask.project.providerPolicy.provider, 'gemini')
  assert.equal(earlierTask.project.providerPolicy.stageDefaults, undefined)

  // Preview is read-only and returns a digest.
  const preview = await app.command('factory.routing.preview', { mode: 'auto', preferredProvider: 'gemini' })
  assert.equal(preview.availableCount, 4)
  assert.equal(preview.defaultProvider, 'gemini')
  assert.equal(preview.stages.review.provider, 'claude')
  assert.equal(preview.stages.quality.provider, 'codex')
  assert.equal(preview.stages['test-triage'].provider, 'openai-compatible')
  assert.ok(preview.digest)

  // Stale/unknown digest must be rejected.
  await assert.rejects(
    () => app.command('factory.routing.apply', { digest: 'stale-digest' }),
    /expirou/
  )

  // Apply with displayed digest persists Factory routing defaults.
  const applied = await app.command('factory.routing.apply', { digest: preview.digest })
  assert.equal(applied.defaultProvider, 'gemini')
  assert.equal(applied.stages.review.provider, 'claude')

  const overview = await app.command('overview', { view: 'dashboard' })
  assert.equal(overview.factoryRouting.defaultProvider, 'gemini')
  assert.equal(overview.factoryRouting.stages['test-triage'].provider, 'openai-compatible')
  const projPreview = overview.projects[0].modelPreviews.yellow
  assert.equal(projPreview.find(row => row.stage === 'review').provider, 'claude')
  assert.equal(projPreview.find(row => row.stage === 'review').model, null)
  assert.equal(projPreview.find(row => row.stage === 'test-triage').provider, 'openai-compatible')

  // New activities automatically inherit frozen Factory routing defaults.
  const routedTask = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    title: 'After routing defaults',
    goal: 'Inspect behavior after routing defaults are saved',
  })
  assert.equal(routedTask.project.providerPolicy.provider, 'gemini')
  assert.equal(routedTask.project.providerPolicy.stages.review, 'claude')
  assert.equal(routedTask.project.providerPolicy.stages['test-triage'], 'openai-compatible')
  assert.equal(stagePolicy(routedTask.project, 'review', 'yellow').model, null)
  assert.equal(stagePolicy(routedTask.project, 'plan', 'yellow').model, null)
  assert.equal(stagePolicy(routedTask.project, 'test-triage', 'yellow').provider, 'openai-compatible')

  // Earlier task remains untouched.
  const reloadedEarlier = await app.command('task.inspect', { id: earlierTask.id })
  assert.equal(reloadedEarlier.task.project.providerPolicy.stageDefaults, undefined)

  // Explicit per-task provider override still overrides Factory routing cleanly.
  const overriddenTask = await app.command('task.create', {
    projectId: project.id,
    profile: 'understanding',
    provider: 'claude',
    title: 'Explicit single provider',
    goal: 'Force claude on all stages',
  })
  assert.equal(overriddenTask.project.providerPolicy.provider, 'claude')
  assert.equal(overriddenTask.project.providerPolicy.stageDefaults, undefined)
  // Triage requests low effort without pinning a model.
  const claudeTriage = stagePolicy(overriddenTask.project, 'test-triage', 'yellow')
  assert.equal(claudeTriage.provider, 'claude')
  assert.equal(claudeTriage.model, null)
  assert.equal(claudeTriage.reasoning, 'low')

  // Clear resets Factory routing cleanly.
  await app.command('factory.routing.clear', {})
  const afterClear = await app.command('overview', { view: 'dashboard' })
  assert.equal(afterClear.factoryRouting, null)
})

test('test-triage requests low effort without choosing a commercial model', () => {
  for (const provider of ['gemini', 'claude', 'codex']) {
    const triage = stagePolicy({ providerPolicy: { provider, stages: {} } }, 'test-triage', 'yellow')
    assert.equal(triage.provider, provider)
    assert.equal(triage.model, null, provider)
    assert.equal(triage.reasoning, 'low', provider)
  }
})

test('Gemini CLI forwards supported effort independently of model selection', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ef-gemini-model-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const record = installFixtureCli(t, 'gemini', root)
  const store = new Store(join(root, 'state'))
  const model = new Model(store.root, { prepareCodex() { assert.fail('Unexpected Codex access') } })
  const check = async (settings, expectedEffort) => {
    const result = await model.run({ project: { provider: 'gemini', ...settings }, schema: intentSchema, prompt: 'Synthetic prompt' })
    const args = JSON.parse(readFileSync(record, 'utf8').trim().split('\n').at(-1))
    const values = flag => args.flatMap((arg, index) => arg === flag ? [args[index + 1]] : [])
    assert.equal(result.requestedModel, settings.model ?? undefined)
    assert.deepEqual(values('--model'), settings.model ? [settings.model] : [])
    assert.deepEqual(values('--effort'), expectedEffort ? [expectedEffort] : [])
  }

  await check({ model: 'gemini-4-hydrogen-low', reasoning: 'low' }, 'low')
  for (const reasoning of ['none', 'medium', 'high', 'xhigh', 'max']) await check({ reasoning }, reasoning)
  for (const reasoning of ['minimal', 'ultra', 'persistent', undefined]) await check({ reasoning })
  await check({ model: null, reasoning: 'default' })
})

test('stagePolicy ignores cross-provider project/stage/activity models instead of forwarding them to an incompatible CLI', () => {
  // Legacy task created before factory.routing with Codex project.model='gpt-6.2-astra' on Gemini commit-plan.
  const geminiCommit = stagePolicy(
    { model: 'gpt-6.2-astra', providerPolicy: { provider: 'gemini', stages: { review: 'claude' } } },
    'commit-plan',
    'yellow'
  )
  assert.equal(geminiCommit.provider, 'gemini')
  assert.equal(geminiCommit.model, null)
  assert.equal(geminiCommit.source, 'executor')

  // Gemini triage retains low effort when the project model belongs to Codex.
  const geminiTriage = stagePolicy(
    { model: 'gpt-6.2-astra', providerPolicy: { provider: 'gemini', stages: {} } },
    'test-triage',
    'yellow'
  )
  assert.equal(geminiTriage.model, null)
  assert.equal(geminiTriage.source, 'automatic')

  // Cross-model Claude review ignores an incompatible Gemini activityModel and keeps routedDefault (opus).
  const claudeReview = stagePolicy(
    {
      model: 'gpt-6.2-astra',
      activityModel: { model: 'gemini-4-neon-high', reasoning: 'low' },
      providerPolicy: {
        provider: 'gemini',
        stages: { review: 'claude' },
        stageDefaults: { review: { provider: 'claude', model: 'opus', reasoning: 'high' } },
      },
    },
    'review',
    'yellow'
  )
  assert.equal(claudeReview.provider, 'claude')
  assert.equal(claudeReview.model, 'opus')
  assert.equal(claudeReview.reasoning, 'high')
  assert.equal(claudeReview.source, 'factory_routing')

  // Compatible project.model is still respected for its matching provider.
  const geminiProjectModel = stagePolicy(
    { model: 'gemini-4-neon-high', providerPolicy: { provider: 'gemini', stages: {} } },
    'commit-plan',
    'yellow'
  )
  assert.equal(geminiProjectModel.model, 'gemini-4-neon-high')
  assert.equal(geminiProjectModel.source, 'project')

  // Codex ignores Gemini/Claude project models rather than forwarding them.
  const codexWithGeminiModel = stagePolicy(
    { model: 'gemini-4-neon-high', providerPolicy: { provider: 'codex', stages: {} } },
    'execute',
    'yellow'
  )
  assert.equal(codexWithGeminiModel.model, null)
  assert.equal(codexWithGeminiModel.source, 'executor')
})

test('primary routing stays exclusive across all four providers even when unavailable', async t => {
  const readyProviders = ['gemini', 'claude']
  const { app, project } = await makeSut(t, { readyProviders })
  await app.command('factory.openai-compatible', { baseUrl: 'http://127.0.0.1:11434/v1', model: 'organization/base:tag' })
  for (const provider of ['codex', 'gemini', 'claude', 'openai-compatible']) {
    const defaultModel = provider === 'openai-compatible' ? 'organization/model:tag' : 'fixture-model'
    const preview = await app.command('factory.routing.preview', { defaultProvider: provider, defaultModel, stages: { plan: { reasoning: 'low' } } })
    assert.equal(preview.mode, 'primary')
    assert.ok(Object.values(preview.effectiveStages).every(row => row.provider === provider && row.model === defaultModel))
    assert.equal(preview.effectiveStages.plan.available, readyProviders.includes(provider))
    assert.equal(preview.effectiveStages.plan.reasoning, 'low')
    await app.command('factory.routing.apply', { digest: preview.digest })
    const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Inspect the synthetic fixture' })
    for (const stage of ['answer', 'execute', 'review', 'test-triage', 'draft-pr']) {
      const runtime = stagePolicy(task.project, stage)
      assert.equal(runtime.provider, provider)
      assert.equal(runtime.model, defaultModel)
    }
    assert.equal(stagePolicy(task.project, 'skill:fixture').model, defaultModel)
  }
  readyProviders.length = 0
  const blocked = await app.command('factory.routing.preview', { defaultProvider: 'claude' })
  assert.equal(blocked.availableCount, 0)
  assert.equal(blocked.effectiveStages.review.provider, 'claude')
  assert.equal(blocked.effectiveStages.review.available, false)
  assert.equal(recommendFactoryRouting({ availableProviders: ['codex'], preferredProvider: 'openai-compatible' }).defaultProvider, 'openai-compatible')
})

test('starting an unavailable primary fails at dispatch without trying another provider', async t => {
  const { app, project } = await makeSut(t, { readyProviders: ['codex', 'gemini', 'claude'] })
  for (const key of ['ENGINEER_FACTORY_OPENAI_BASE_URL', 'ENGINEER_FACTORY_OPENAI_MODEL', 'ENGINEER_FACTORY_OPENAI_API_KEY']) {
    const previous = process.env[key]
    delete process.env[key]
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const baseUrl = 'http://127.0.0.1:11434/v1'
  await app.command('factory.openai-compatible', { baseUrl, model: 'organization/base:tag' })
  const route = await app.command('factory.routing.preview', {
    mode: 'primary', defaultProvider: 'openai-compatible', defaultModel: 'organization/selected:tag',
  })
  assert.equal(route.effectiveStages.answer.available, false)
  assert.deepEqual(route.availableProviders.slice().sort(), ['claude', 'codex', 'gemini'])
  await app.command('factory.routing.apply', { digest: route.digest })
  const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Inspect the synthetic fixture' })
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([url, options.method])
    return new Response(null, { status: 503 })
  })
  const model = app.workflows.model
  const run = model.run.bind(model)
  const attempts = []
  t.mock.method(model, 'run', async input => {
    attempts.push([input.project.provider, input.project.model])
    assert.equal(input.project.provider, 'openai-compatible', 'Unexpected fallback provider')
    return run(input)
  })
  const codex = t.mock.method(model.local, 'prepareCodex', () => assert.fail('Unexpected Codex access'))
  await app.command('task.start', { id: task.id })
  for (let attempt = 0; attempt < 100 && !app.isIdle(); attempt++) await new Promise(resolve => setImmediate(resolve))
  assert.equal(app.isIdle(), true)
  const inspected = await app.command('task.inspect', { id: task.id })
  assert.equal(inspected.task.status, 'failed')
  assert.equal(inspected.task.error, 'openai-compatible: endpoint_unreachable')
  assert.deepEqual(inspected.task.results, [])
  assert.deepEqual(inspected.events.filter(event => event.type === 'runtime_selected').map(event => event.data.provider), ['openai-compatible'])
  assert.deepEqual(attempts, [['openai-compatible', 'organization/selected:tag']])
  assert.deepEqual(requests, [[baseUrl + '/models', 'GET']])
  assert.equal(codex.mock.callCount(), 0)
})

test('routing preserves native effort through preview, confirmation, storage and task creation', async t => {
  const { app, project } = await makeSut(t)
  const choices = { mode: 'mixed', defaultProvider: 'codex', stages: {
    plan: { reasoning: 'max' },
    execute: { reasoning: 'ultra' },
    remediate: { reasoning: 'persistent' },
    quality: { provider: 'gemini', reasoning: 'none' },
    review: { provider: 'gemini', reasoning: 'max' },
    answer: { provider: 'gemini', reasoning: 'default' },
    simplify: { provider: 'claude', reasoning: 'ultra' },
    'test-triage': { provider: 'openai-compatible', reasoning: 'high' },
  } }
  const preview = await app.command('factory.routing.preview', choices)
  for (const [stage, choice] of Object.entries(choices.stages)) {
    const row = preview.effectiveStages[stage]
    assert.equal(row.provider, choice.provider || choices.defaultProvider)
    assert.equal(row.reasoning, choice.reasoning)
    assert.equal(row.appliedReasoning, ['answer', 'simplify', 'test-triage'].includes(stage) ? null : choice.reasoning)
  }
  await assert.rejects(app.command('factory.routing.apply', { digest: preview.digest, stages: {
    ...preview.stages, execute: { ...preview.stages.execute, reasoning: 'persistent' },
  } }), /differ/)
  assert.equal((await app.command('overview')).factoryRouting, null)
  await app.command('factory.routing.apply', { digest: preview.digest })
  await assert.rejects(app.command('factory.routing.apply', { digest: preview.digest }), /expirou/)
  const overview = await app.command('overview')
  const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Inspect the synthetic fixture' })
  for (const [stage, choice] of Object.entries(choices.stages)) {
    assert.equal(overview.factoryRouting.stages[stage].reasoning, choice.reasoning)
    assert.equal(overview.projects[0].modelPreviews.yellow.find(row => row.stage === stage).reasoning, choice.reasoning)
    assert.equal(stagePolicy(task.project, stage).project.reasoning, choice.reasoning)
  }
  await assert.rejects(app.command('factory.routing.preview', { defaultProvider: 'codex', stages: { plan: { reasoning: 'invalid' } } }), /Effort/)
  assert.deepEqual((await app.command('overview')).factoryRouting, overview.factoryRouting)
  const primary = await app.command('factory.routing.preview', { defaultProvider: 'gemini', stages: { plan: { reasoning: 'none' } } })
  assert.equal(primary.effectiveStages.plan.appliedReasoning, 'none')
  assert.equal(primary.effectiveStages.review.appliedReasoning, 'high')
  await app.command('factory.routing.apply', { digest: primary.digest })
  const frozen = await app.command('task.inspect', { id: task.id })
  assert.equal(stagePolicy(frozen.task.project, 'execute').reasoning, 'ultra')
})

test('returning a stage to the primary restores its model without changing explicit flow bypass', async t => {
  const { app, project } = await makeSut(t)
  const route = await app.command('factory.routing.preview', { mode: 'mixed', defaultProvider: 'gemini', defaultModel: 'fixture-main',
    stages: { review: { provider: 'claude', model: 'opus', reasoning: 'low' } } })
  await app.command('factory.routing.apply', { digest: route.digest })
  const input = { projectId: project.id, profile: 'question', goal: 'Inspect the synthetic fixture' }
  const row = (await app.command('overview')).projects[0].modelPreviews.yellow.find(item => item.stage === 'review')
  assert.equal(row.model, 'opus')
  const restored = await app.command('task.create', { ...input, stageProviders: { review: 'gemini' } })
  const runtime = stagePolicy(restored.project, 'review')
  assert.equal(runtime.model, 'fixture-main')
  assert.equal(runtime.reasoning, 'high')
  assert.equal(row.primaryOverride.model, runtime.model)
  assert.equal(row.primaryOverride.reasoning, runtime.reasoning)
  const bypass = await app.command('task.create', { ...input, provider: 'gemini' })
  assert.equal(stagePolicy(bypass.project, 'review').model, null)
  assert.equal(row.unrouted.gemini.model, null)
})

test('local project models cannot replace the selected mixed review model', async t => {
  const { app, project } = await makeSut(t, { readyProviders: ['openai-compatible', 'claude'] })
  const route = await app.command('factory.routing.preview', { mode: 'mixed', defaultProvider: 'openai-compatible',
    stages: { review: { provider: 'claude', model: 'opus' } } })
  await app.command('factory.routing.apply', { digest: route.digest })
  for (const model of ['gpt-oss:20b', 'qwen3-coder']) {
    await app.command('project.save', { ...project, model })
    const rows = (await app.command('overview')).projects[0].modelPreviews.yellow
    const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Inspect the fixture' })
    for (const [stage, provider, expected] of [['execute', 'openai-compatible', model], ['review', 'claude', 'opus']]) {
      const row = rows.find(item => item.stage === stage)
      const runtime = stagePolicy(task.project, stage)
      assert.equal(row.provider, provider)
      assert.equal(row.model, expected)
      assert.equal(runtime.provider, provider)
      assert.equal(runtime.project.model, expected)
      assert.equal(runtime.source, row.source)
    }
    const review = rows.find(row => row.stage === 'review')
    assert.equal(review.secondary.claude.model, null)
    assert.equal(review.primaryOverride.model, model)
  }
})

test('explicit flow review variants agree with the frozen activity policy for project model ownership', async t => {
  const { app, project } = await makeSut(t, { readyProviders: ['openai-compatible', 'claude'] })
  const route = await app.command('factory.routing.preview', { mode: 'primary', defaultProvider: 'openai-compatible' })
  await app.command('factory.routing.apply', { digest: route.digest })
  const input = { projectId: project.id, profile: 'question', goal: 'Inspect the fixture', stageProviders: { review: 'claude' } }
  for (const [model, expected] of [['qwen3-coder', 'qwen3-coder'], ['organization/model:tag', null]]) {
    await app.command('project.save', { ...project, model })
    const row = (await app.command('overview')).projects[0].modelPreviews.yellow.find(item => item.stage === 'review')
    assert.equal(row.secondaryRequiresPrimary === true, expected !== null)
    const inherited = await app.command('task.create', input)
    const managed = stagePolicy(inherited.project, 'review')
    assert.equal(managed.provider, 'claude')
    assert.equal(managed.model, null)
    assert.equal(row.secondary.claude.model, managed.model)
    const explicit = await app.command('task.create', { ...input, provider: 'openai-compatible' })
    assert.equal(explicit.project.providerPolicy.primary, undefined)
    const runtime = stagePolicy(explicit.project, 'review')
    const variant = row.secondaryRequiresPrimary ? row.unrouted.claude : row.secondary.claude
    assert.equal(runtime.provider, 'claude')
    assert.equal(runtime.project.model, expected)
    assert.equal(runtime.source, expected ? 'project' : 'executor')
    assert.equal(variant.model, runtime.project.model)
    assert.equal(variant.source, runtime.source)
  }
})

test('saving only the primary preserves fixed project effort until a stage is configured', async t => {
  const { app, project } = await makeSut(t)
  await app.command('project.save', { ...project, automaticRouting: false, reasoning: 'high' })
  const effort = async () => {
    const task = await app.command('task.create', { projectId: project.id, profile: 'question', goal: 'Inspect effort' })
    return stagePolicy(task.project, 'execute', 'yellow').reasoning
  }
  assert.equal(await effort(), 'high')
  for (const [stages, expected] of [[{}, 'high'], [{ execute: { reasoning: 'low' } }, 'low']]) {
    const route = await app.command('factory.routing.preview', { mode: 'primary', defaultProvider: 'codex', stages })
    await app.command('factory.routing.apply', { digest: route.digest })
    assert.equal(await effort(), expected)
    const rows = (await app.command('overview')).projects[0].modelPreviews.yellow
    assert.equal(rows.find(row => row.stage === 'execute').reasoning, expected)
  }
})

test('routing preview and confirmation use the isolated Codex connection consistently', async t => {
  const homes = []
  let personalReady = true
  const { app, data } = await makeSut(t, { probe: async (provider, connection) => {
    if (provider !== 'codex') return { status: provider === 'gemini' ? 'ready' : 'blocked' }
    homes.push(connection?.env.CODEX_HOME)
    return { status: connection ? 'blocked' : personalReady ? 'ready' : 'blocked' }
  } })
  const route = await app.command('factory.routing.preview', { defaultProvider: 'gemini' })
  assert.equal(route.detected.find(item => item.provider === 'codex').status, 'blocked')
  personalReady = false
  await app.command('factory.routing.apply', { digest: route.digest })
  assert.deepEqual(homes, [join(data, 'codex'), join(data, 'codex')])
  assert.equal(JSON.stringify(route).includes(data), false)
  const selected = await app.command('factory.routing.preview', { defaultProvider: 'codex' })
  assert.equal(selected.effectiveStages.execute.provider, 'codex')
  assert.equal(selected.effectiveStages.execute.available, false)
  app.store.put('settings', { id: 'local-integrations', codex: { mode: 'local', identity: 'fixture' }, github: { mode: 'isolated' } })
  await assert.rejects(app.command('factory.routing.apply', { digest: selected.digest }), /expirou/)
})

test('edited routing binds exact choices, expiry, endpoint, availability and single use', async t => {
  const readyProviders = ['claude', 'gemini']
  const { app } = await makeSut(t, { readyProviders })
  const choices = { mode: 'mixed', defaultProvider: 'gemini', defaultModel: 'fixture-main', stages: {
    quality: { provider: 'claude', model: 'fixture-audit', reasoning: 'high' },
    review: { provider: 'openai-compatible', model: 'organization/review:tag', reasoning: 'low' },
  } }
  const preview = () => app.command('factory.routing.preview', choices)
  const apply = input => app.command('factory.routing.apply', input)
  const first = await preview()
  await assert.rejects(apply({ digest: first.digest, defaultProvider: 'claude' }), /differ/)
  await assert.rejects(apply({ digest: first.digest, stages: { ...first.stages, review: { ...first.stages.review, reasoning: 'high' } } }), /differ/)
  await assert.rejects(apply({ digest: first.digest, defaultModel: 'other' }), /differ/)
  await assert.rejects(apply({ ...choices, digest: '' }), /expirou/)
  await assert.rejects(apply(choices), /requires a preview/)
  assert.equal((await app.command('overview')).factoryRouting, null)
  await apply({ digest: first.digest, stages: first.stages })
  await assert.rejects(apply({ digest: first.digest }), /expirou/)
  const second = await preview()
  await app.command('factory.openai-compatible', { baseUrl: 'http://127.0.0.1:11434/v1', model: 'organization/new:tag' })
  await assert.rejects(apply({ digest: second.digest }), /expirou/)
  const third = await preview()
  readyProviders.pop()
  await assert.rejects(apply({ digest: third.digest }), /availability changed/)
  const fourth = await preview()
  const time = Date.now()
  const clock = t.mock.method(Date, 'now', () => time + 601000)
  await assert.rejects(apply({ digest: fourth.digest }), /expirou/)
  clock.mock.restore()
  const last = await preview()
  await app.command('factory.provider', { provider: 'claude' })
  await assert.rejects(apply({ digest: last.digest }), /expirou/)
  const overview = await app.command('overview')
  assert.equal(overview.defaultProvider, 'claude')
  assert.equal(overview.factoryRouting, null)
  await assert.rejects(app.command('factory.routing.preview', { mode: 'primary', defaultProvider: 'gemini', stages: { review: { provider: 'claude' } } }), /Primary routing/)
  assert.equal((await app.command('overview')).defaultProvider, 'claude')
})

test('a custom step provider does not inherit the routed model or effort of another provider', () => {
  const step = stagePolicy(
    { customSteps: [], providerPolicy: { provider: 'gemini', stages: { review: 'gemini' },
      stageDefaults: { review: { provider: 'claude', model: 'opus', reasoning: 'high' } } } },
    'review', 'yellow')
  assert.equal(step.provider, 'gemini')
  assert.equal(step.model, null)
  assert.equal(step.reasoning, 'default')
  assert.notEqual(step.source, 'factory_routing')
})

test('saved routing rejects a model that belongs to another provider', () => {
  assert.throws(() => validateFactoryRouting({ defaultProvider: 'codex', stages: { review: { provider: 'codex', model: 'opus' } } }),
    /does not belong to provider codex/)
  assert.equal(validateFactoryRouting({ defaultProvider: 'claude', stages: { review: { provider: 'claude', model: 'opus' } } }).stages.review.model, 'opus')
})
