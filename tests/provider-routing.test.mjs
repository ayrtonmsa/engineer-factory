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

async function makeSut(t, { readyProviders = ['codex', 'gemini', 'claude', 'openai-compatible'] } = {}) {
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
    providerReadiness: async (provider) => (
      readyProviders.includes(provider)
        ? { provider, status: 'ready', version: `${provider} 1.0` }
        : { provider, status: 'blocked', reason: 'not_logged_in' }
    ),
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
  // 1 provider only: stays strictly on that single provider using fast/standard/strong tiers
  for (const [provider, fastModel, standardModel, strongModel] of [
    ['codex', 'gpt-6.2-sol', 'gpt-6.2-sol', 'gpt-6.2-astra'],
    ['gemini', 'gemini-4-hydrogen-low', 'gemini-4-neon-medium', 'gemini-4-neon-high'],
    ['claude', 'haiku', 'sonnet', 'opus'],
    ['openai-compatible', 'qwen2.5-coder:7b', 'qwen2.5-coder:7b', 'qwen2.5-coder:7b'],
  ]) {
    const plan = recommendFactoryRouting({ availableProviders: [provider], localModel: 'qwen2.5-coder:7b' })
    assert.equal(plan.defaultProvider, provider)
    assert.equal(plan.crossModelReview, false)
    for (const spec of Object.values(plan.stages)) {
      assert.equal(spec.provider, provider)
    }
    assert.equal(plan.stages['test-triage'].model, fastModel)
    assert.equal(plan.stages['test-triage'].reasoning, 'low')
    assert.equal(plan.stages.execute.model, standardModel)
    assert.equal(plan.stages.plan.model, strongModel)
    assert.equal(plan.stages.review.model, strongModel)
  }

  // 2 subscription providers (gemini + claude): cross-model review on claude, cheap test-triage on gemini
  const twoSub = recommendFactoryRouting({ availableProviders: ['gemini', 'claude'], preferredProvider: 'gemini' })
  assert.equal(twoSub.defaultProvider, 'gemini')
  assert.equal(twoSub.crossModelReview, true)
  assert.equal(twoSub.localTestTriage, false)
  assert.equal(twoSub.stages.execute.provider, 'gemini')
  assert.equal(twoSub.stages.plan.provider, 'gemini')
  assert.equal(twoSub.stages.review.provider, 'claude')
  assert.equal(twoSub.stages.review.model, 'opus')
  assert.equal(twoSub.stages['test-triage'].provider, 'gemini')
  assert.equal(twoSub.stages['test-triage'].model, 'gemini-4-hydrogen-low')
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
  assert.equal(threeSub.stages['test-triage'].model, 'gemini-4-hydrogen-low')

  // 4 providers: primary (gemini), review (claude), quality (codex), test-triage (openai-compatible)
  const allFour = recommendFactoryRouting({
    availableProviders: ['codex', 'gemini', 'claude', 'openai-compatible'],
    preferredProvider: 'gemini',
    localModel: 'qwen2.5-coder:7b',
  })
  assert.equal(allFour.availableCount, 4)
  assert.equal(allFour.defaultProvider, 'gemini')
  assert.equal(allFour.stages.plan.provider, 'gemini')
  assert.equal(allFour.stages.plan.model, 'gemini-4-neon-high')
  assert.equal(allFour.stages.execute.provider, 'gemini')
  assert.equal(allFour.stages.execute.model, 'gemini-4-neon-medium')
  assert.equal(allFour.stages.review.provider, 'claude')
  assert.equal(allFour.stages.review.model, 'opus')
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
  const preview = await app.command('factory.routing.preview', { preferredProvider: 'gemini' })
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
  assert.equal(projPreview.find(row => row.stage === 'review').model, 'opus')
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
  assert.equal(stagePolicy(routedTask.project, 'review', 'yellow').model, 'opus')
  assert.equal(stagePolicy(routedTask.project, 'plan', 'yellow').model, 'gemini-4-neon-high')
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
  // Even without saved routing, test-triage automatically picks cheapest new model for claude (haiku, low).
  const claudeTriage = stagePolicy(overriddenTask.project, 'test-triage', 'yellow')
  assert.equal(claudeTriage.provider, 'claude')
  assert.equal(claudeTriage.model, 'haiku')
  assert.equal(claudeTriage.reasoning, 'low')

  // Clear resets Factory routing cleanly.
  await app.command('factory.routing.clear', {})
  const afterClear = await app.command('overview', { view: 'dashboard' })
  assert.equal(afterClear.factoryRouting, null)
})

test('test-triage automatically uses the cheapest new model of the active provider even without saved Factory routing', () => {
  const geminiTriage = stagePolicy({ providerPolicy: { provider: 'gemini', stages: {} } }, 'test-triage', 'yellow')
  assert.equal(geminiTriage.provider, 'gemini')
  assert.equal(geminiTriage.model, 'gemini-4-hydrogen-low')
  assert.equal(geminiTriage.reasoning, 'low')

  const claudeTriage = stagePolicy({ providerPolicy: { provider: 'claude', stages: {} } }, 'test-triage', 'yellow')
  assert.equal(claudeTriage.provider, 'claude')
  assert.equal(claudeTriage.model, 'haiku')
  assert.equal(claudeTriage.reasoning, 'low')

  const codexTriage = stagePolicy({ providerPolicy: { provider: 'codex', stages: {} } }, 'test-triage', 'yellow')
  assert.equal(codexTriage.model, 'gpt-6.2-sol')
  assert.equal(codexTriage.reasoning, 'low')
})

test('Gemini CLI forwards stage-selected model and falls back to gemini-4-neon-medium when unset', async t => {
  const root = mkdtempSync(join(tmpdir(), 'ef-gemini-model-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const record = installFixtureCli(t, 'gemini', root)
  const store = new Store(join(root, 'state'))
  const model = new Model(store.root, { prepareCodex() { assert.fail('Unexpected Codex access') } })
  const last = () => JSON.parse(readFileSync(record, 'utf8').trim().split('\n').at(-1))

  const cheap = await model.run({
    project: { provider: 'gemini', model: 'gemini-4-hydrogen-low', reasoning: 'low' },
    schema: intentSchema,
    prompt: 'Synthetic prompt',
  })
  assert.equal(cheap.requestedModel, 'gemini-4-hydrogen-low')
  assert.equal(last()[last().indexOf('--model') + 1], 'gemini-4-hydrogen-low')

  const fallback = await model.run({
    project: { provider: 'gemini', model: null, reasoning: 'default' },
    schema: intentSchema,
    prompt: 'Synthetic prompt',
  })
  assert.equal(fallback.requestedModel, 'gemini-4-neon-medium')
  assert.equal(last()[last().indexOf('--model') + 1], 'gemini-4-neon-medium')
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

  // test-triage on Gemini still picks cheapest Gemini model when project.model is a Codex model.
  const geminiTriage = stagePolicy(
    { model: 'gpt-6.2-astra', providerPolicy: { provider: 'gemini', stages: {} } },
    'test-triage',
    'yellow'
  )
  assert.equal(geminiTriage.model, 'gemini-4-hydrogen-low')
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
    /não pertence ao provider codex/)
  assert.equal(validateFactoryRouting({ defaultProvider: 'claude', stages: { review: { provider: 'claude', model: 'opus' } } }).stages.review.model, 'opus')
})
