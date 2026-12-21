import test from 'node:test'
import assert from 'node:assert/strict'
import { activityModelSettings, stagePolicy, stageProvider, modelPreview, nativeEffort } from '../src/model-policy.mjs'
function makeSut(){return {project:{model:'default-model',reasoning:'medium',stageModels:{review:{model:'review-model',reasoning:'xhigh'}},riskModel:'risk-model'},decisions:{enabled:true,mode:'active',operations:['model_routing'],escalatedModel:'escalation-model'}}}
test('model preview uses the execution policy for stage, project and risk precedence',()=>{
  const {project,decisions}=makeSut()
  assert.equal(stagePolicy(project,'review','green').model,'review-model')
  assert.equal(stagePolicy(project,'review','yellow').model,'risk-model')
  assert.equal(stagePolicy(project,'review','red').reasoning,'high')
  assert.equal(stagePolicy(project,'execute','red').model,'default-model')
  for(const record of modelPreview(project,'yellow',decisions))assert.equal(record.model,stagePolicy(project,record.stage,'yellow').project.model)
  assert.equal(modelPreview(project,'yellow',decisions).every(row=>!row.escalation),true)
})
test('native effort preserves supported choices and omits defaults and incompatible values', () => {
  const supported = {
    codex: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
    gemini: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
    claude: ['low', 'medium', 'high', 'xhigh', 'max'],
    'openai-compatible': [],
  }
  for (const [provider, allowed] of Object.entries(supported)) {
    for (const reasoning of [undefined, null, 'auto', 'default', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent', 'invalid']) {
      assert.equal(nativeEffort(provider, reasoning), allowed.includes(reasoning) ? reasoning : null, `${provider} ${reasoning}`)
    }
  }
  assert.equal(nativeEffort('unknown', 'high'), null)
  assert.throws(() => activityModelSettings({ reasoning: 'invalid' }), /Invalid activity reasoning effort/)
})

test('activity effort matches the preview and stays bound to its provider', () => {
  const { project } = makeSut()
  Object.assign(project, { model: '', riskModel: '', stageModels: {}, reasoning: 'auto' })
  for (const [provider, reasoning] of [['gemini', 'none'], ['gemini', 'max'], ['codex', 'max'], ['codex', 'ultra'], ['codex', 'persistent']]) {
    project.providerPolicy = { provider, stages: { review: 'claude' } }
    project.activityModel = activityModelSettings({ reasoning })
    const row = modelPreview(project, 'yellow').find(item => item.stage === 'execute')
    const runtime = stagePolicy(project, 'execute').project
    assert.equal(row.reasoning, reasoning)
    assert.equal(runtime.reasoning, row.reasoning)
    assert.equal(nativeEffort(runtime.provider, runtime.reasoning), reasoning)
    assert.equal(runtime.model, null)
    assert.equal(stagePolicy(project, 'review').reasoning, 'default')
  }
})

test('standard stage preview variants resolve compatible models and effort after rerouting', () => {
  const { project } = makeSut()
  project.stageModels = {
    execute: { model: 'fixture-model', reasoning: 'low' },
    review: { model: 'gpt-6.2-sol', reasoning: 'xhigh' },
  }
  project.providerPolicy = {
    provider: 'codex',
    stageDefaults: { plan: { provider: 'codex', model: 'gpt-6.2-astra', reasoning: 'high' } },
  }
  const rows = modelPreview(project, 'green')
  const stage = name => rows.find(row => row.stage === name)
  assert.deepEqual(stage('execute').unrouted.claude, {
    model: 'fixture-model', reasoning: 'low', source: 'stage', reason: null, escalation: null,
  })
  assert.deepEqual(stage('review').unrouted.claude, {
    model: 'default-model', reasoning: 'default', source: 'project', reason: null, escalation: null,
  })
  assert.equal(stage('plan').model, 'gpt-6.2-astra')
  assert.equal(stage('plan').unrouted.codex.model, 'default-model')
  assert.equal(stage('plan').unrouted.codex.reasoning, 'medium')
})

test('unresolved executor defaults and conditional escalation are never represented as known models',()=>{
  const {decisions}=makeSut()
  const row=stagePolicy({},'execute','yellow',decisions)
  assert.equal(row.model,null);assert.equal(row.source,'executor');assert.equal(row.escalation,'escalation-model')
  assert.equal(stagePolicy({},'plan','yellow',decisions).escalation,null)
  assert.equal(stagePolicy({},'execute','yellow',{...decisions,mode:'shadow'}).escalation,null)
})

test('automatic effort resolves by stage and risk for previews and executor requests', () => {
  const { project } = makeSut()
  project.reasoning = 'auto'
  project.stageModels = { answer: { reasoning: 'low' } }
  for (const risk of ['green', 'yellow', 'red']) {
    const rows = modelPreview(project, risk)
    for (const row of rows) {
      assert.equal(row.reasoning, stagePolicy(project, row.stage, risk).project.reasoning)
    }
    const effort = stage => rows.find(row => row.stage === stage).reasoning
    assert.equal(effort('review'), { green: 'medium', yellow: 'high', red: 'xhigh' }[risk])
    for (const stage of ['plan','feature-decompose','feature-split-prs','quality','remediate']) {
      assert.equal(effort(stage), risk === 'red' ? 'high' : 'medium')
    }
    assert.equal(effort('execute'), 'medium')
    assert.equal(effort('answer'), 'low')
    assert.equal(stagePolicy(project, 'answer', risk).model, project.model)
  }
})

test('legacy fast settings resolve to the standard tier and preserve explicit model choices', () => {
  const {project} = makeSut()
  assert.equal(stagePolicy(project,'review').serviceTier,'default')
  project.activityModel = { serviceTier:'fast' }
  const review = stagePolicy(project,'review','red')
  assert.equal(review.model,'risk-model')
  assert.equal(review.reasoning,'high')
  assert.equal(review.project.serviceTier,'default')
  project.activityModel = { model:'another-model',reasoning:'xhigh',serviceTier:'fast' }
  assert.equal(stagePolicy(project,'execute').reasoning,'xhigh')
  assert.equal(stagePolicy(project,'execute').model,'another-model')
})

test('validated tiers follow activity and stage precedence independently of the model and provider', () => {
  const {project} = makeSut()
  project.stageModels.review.serviceTier = 'fast'
  assert.equal(stagePolicy(project,'review','red').serviceTier,'default')
  project.stageServiceTierConfigured = true
  const protectedReview = stagePolicy(project,'review','red')
  assert.equal(protectedReview.model,'risk-model')
  assert.equal(protectedReview.serviceTier,'fast')
  project.activityModel = activityModelSettings({serviceTier:'default'})
  assert.equal(stagePolicy(project,'review','red').project.serviceTier,'default')
  project.activityModel = activityModelSettings({serviceTier:'fast'})
  assert.equal(stagePolicy(project,'backlog-triage').project.serviceTier,'fast')
  for (const provider of ['claude','gemini','openai-compatible']) {
    project.providerPolicy = {provider:'codex',stages:{review:provider}}
    const preview = modelPreview(project,'red').find(item=>item.stage==='review')
    assert.equal(preview.provider,provider)
    assert.equal(preview.requestedServiceTier,'fast')
    assert.equal(preview.serviceTier,null)
    assert.equal(preview.serviceTierApplied,false)
    assert.equal(stagePolicy(project,'review','red').project.serviceTier,undefined)
  }
  for (const serviceTier of [null,'','FAST','priority',false])
    assert.throws(()=>activityModelSettings({serviceTier}),/Invalid service tier/)
})

test('automatic routing uses planning, risk and completed remediation as stage evidence', () => {
  const { project } = makeSut()
  Object.assign(project, { automaticRouting: true, reasoning: 'auto', riskModel: '', stageModels: {} })
  const task = { results: [{ stage: 'plan' }, { stage: 'remediate' }] }
  const resolve = (stage, risk = 'yellow', context) => stagePolicy(project, stage, risk, {}, context)
  assert.equal(resolve('plan').model, project.model)
  assert.equal(resolve('plan').reason, 'planning')
  assert.equal(resolve('plan', 'yellow', task).reasoning, 'high')
  assert.equal(resolve('execute').model, project.model)
  assert.equal(resolve('execute', 'yellow', task).model, project.model)
  assert.equal(resolve('review', 'yellow', task).reasoning, 'high')
  const finding = {rootCauseKey:'enum',priority:'medium',disposition:'must_fix_in_scope',remediationSkill:'repo-openapi-docs'}
  const pass = {stage:'quality',result:{findings:[finding]}}
  const docs = {results:[pass],remediationSkill:'repo-openapi-docs',selectedFindings:[finding]}
  assert.equal(resolve('remediate','yellow',docs).reason,'documentation-fix')
  docs.results.push({stage:'remediate'}, {...pass})
  assert.equal(resolve('remediate','yellow',docs).reason,'recurring-finding')
  assert.equal(resolve('review','red',docs).reasoning,'xhigh')
  const reviewed = { results: [{ stage: 'quality', result: { findings: [{ priority: 'high', disposition: 'must_fix_in_scope' }] } }] }
  assert.equal(resolve('remediate', 'yellow', reviewed).reason, 'required-fix')
  const resumed = { reusedPlanFrom: 'parent', selectedFindings: reviewed.results[0].result.findings }
  assert.equal(resolve('execute', 'yellow', resumed).model, project.model)
  assert.equal(resolve('execute', 'yellow', resumed).reasoning, 'high')
  resumed.results = [{ stage: 'quality', result: { findings: [] } }]
  assert.equal(resolve('review', 'yellow', resumed).model, project.model)
  assert.equal(resolve('review', 'yellow', resumed).reason, 'standard')
  assert.equal(resolve('review', 'red').reasoning, 'xhigh')
  assert.equal(resolve('draft-pr', 'red', task).reasoning, 'low')
  for (const row of modelPreview(project, 'yellow', {}, task)) {
    assert.equal(row.model, resolve(row.stage, 'yellow', task).project.model)
    assert.equal(row.reason, resolve(row.stage, 'yellow', task).reason)
  }
  project.activityModel = { model: 'explicit', reasoning: 'low' }
  assert.equal(resolve('plan').project.model, 'explicit')
  assert.equal(resolve('plan').project.reasoning, 'low')
})

test('namespaced activity models and effort stay with their selected provider', () => {
  const { project } = makeSut()
  Object.assign(project, { model: '', riskModel: '', stageModels: {},
    providerPolicy: { provider: 'openai-compatible', stages: { review: 'claude' }, localModel: 'organization/base:latest' },
  })
  for (const model of ['organization/model:tag', 'claude-fixture/model:tag']) {
    project.activityModel = activityModelSettings({ model, reasoning: 'high' })
    const execute = stagePolicy(project, 'execute')
    const review = stagePolicy(project, 'review')
    assert.equal(execute.model, model)
    assert.equal(execute.reasoning, 'high')
    assert.equal(review.model, null)
    assert.equal(review.reasoning, 'default')
  }
  project.activityModel = {}
  assert.equal(stagePolicy(project, 'execute').model, 'organization/base:latest')
  assert.throws(() => activityModelSettings({ model: 'invalid model' }), /Invalid activity model/)
})

test('repeated custom stages resolve the provider and routed defaults at the current index', () => {
  const { project } = makeSut()
  Object.assign(project, { model: '', riskModel: '', stageModels: {}, providerPolicy: {
    provider: 'claude', stageDefaults: { review: { provider: 'claude', model: 'opus', reasoning: 'high' } },
  } })
  const task = { customSteps: [{ stage: 'review', provider: 'claude' }, { stage: 'review', provider: 'gemini' }] }
  const rows = modelPreview(project, 'yellow', {}, task).filter(row => row.stage === 'review')
  assert.equal(rows.length, 2)
  for (const [stageIndex, provider, model, reasoning] of [[0, 'claude', 'opus', 'high'], [1, 'gemini', null, 'default']]) {
    const context = { ...task, stageIndex }
    const runtime = stagePolicy(project, 'review', 'yellow', {}, context)
    assert.equal(stageProvider(project, 'review', context), provider)
    assert.equal(runtime.provider, provider)
    assert.equal(runtime.project.model, model)
    assert.equal(runtime.project.reasoning, reasoning)
    assert.equal(rows[stageIndex].provider, provider)
    assert.equal(rows[stageIndex].model, model)
    assert.equal(rows[stageIndex].reasoning, reasoning)
  }
})

test('unhinted project models stay on the managed primary while stage models retain their own binding', () => {
  const { project } = makeSut()
  Object.assign(project, { riskModel: '', stageModels: {}, providerPolicy: {
    provider: 'openai-compatible', primary: { provider: 'openai-compatible', model: 'organization/main:tag' },
    stages: { review: 'claude' }, stageDefaults: { review: { provider: 'claude', model: 'opus', reasoning: 'high' } },
  } })
  for (const model of ['gpt-oss:20b', 'organization/model:tag', 'claude-fixture/model:tag', 'qwen3-coder']) {
    project.model = model
    assert.equal(stagePolicy(project, 'execute').model, model)
    const review = stagePolicy(project, 'review')
    assert.equal(review.model, 'opus')
    assert.equal(review.reasoning, 'high')
    const row = modelPreview(project, 'yellow').find(item => item.stage === 'review')
    assert.equal(row.model, 'opus')
    assert.equal(row.primaryOverride.model, model)
    assert.equal(row.secondary.claude.model, null)
    assert.equal(row.unrouted['openai-compatible'].model, model)
    assert.equal(review.source, 'factory_routing')
    assert.equal(review.project.model, 'opus')
  }
  project.stageModels.review = { model: 'organization/explicit:tag' }
  assert.equal(stagePolicy(project, 'review').model, 'organization/explicit:tag')
  assert.equal(modelPreview(project, 'yellow').find(row => row.stage === 'review').secondary.claude.model, 'organization/explicit:tag')
})

test('managed secondary providers retain matching project models and legacy routes retain their precedence', () => {
  const { project } = makeSut()
  Object.assign(project, { model: 'sonnet', riskModel: '', stageModels: {}, providerPolicy: {
    provider: 'openai-compatible', primary: { provider: 'openai-compatible', model: null },
    stages: { review: 'claude' }, stageDefaults: { review: { provider: 'claude', model: 'opus' } },
  } })
  assert.equal(stagePolicy(project, 'review').model, 'sonnet')
  project.model = 'qwen3-coder'
  project.providerPolicy.stageDefaults.review.model = null
  assert.equal(stagePolicy(project, 'review').model, null)
  delete project.providerPolicy.primary
  assert.equal(stagePolicy(project, 'review').model, 'qwen3-coder')
  project.providerPolicy.stageDefaults.review.model = 'opus'
  assert.equal(stagePolicy(project, 'review').model, 'opus')
})

test('implicit managed effort preserves project settings and explicit effort retains precedence', () => {
  const { project } = makeSut()
  const primary = { provider: 'codex', model: null, reasoning: null }
  Object.assign(project, { automaticRouting: false, reasoning: 'high', riskModel: '', stageModels: {},
    providerPolicy: { provider: 'codex', primary, stageDefaults: { execute: primary } } })
  const resolve = () => stagePolicy(project, 'execute', 'yellow').reasoning
  assert.equal(resolve(), 'high')
  project.automaticRouting = true
  assert.equal(resolve(), 'high')
  project.providerPolicy.stageDefaults.execute = { ...primary, reasoning: 'low' }
  assert.equal(resolve(), 'low')
  project.stageModels.execute = { reasoning: 'xhigh' }
  assert.equal(resolve(), 'xhigh')
  project.stageModels = {}
  project.providerPolicy.stageDefaults.execute = { ...primary, reasoning: 'auto' }
  assert.equal(resolve(), 'medium')
  project.providerPolicy.stageDefaults.execute = primary
  project.reasoning = 'auto'
  assert.equal(stagePolicy(project, 'execute', 'red').reasoning, 'high')
  assert.equal(stagePolicy(project, 'test-triage').reasoning, 'low')
})

test('automatic routing preserves native selection and explicit escalation eligibility', () => {
  const { decisions } = makeSut()
  const project = { automaticRouting: true, reasoning: 'auto' }
  const review = stagePolicy(project, 'review', 'red', decisions)
  assert.equal(review.model, null)
  assert.equal(review.reasoning, 'xhigh')
  assert.equal(review.escalation, decisions.escalatedModel)
  assert.equal(stagePolicy(project, 'backlog-triage', 'red', decisions).escalation, null)
  assert.equal(stagePolicy({ ...project, model: 'chosen' }, 'review', 'red', decisions).escalation, null)
})

import {profiles} from '../src/profiles.mjs'
test('all activity profiles and delivery stages keep native models with automatic effort', () => {
  const project={automaticRouting:true,reasoning:'auto'}
  const rows=modelPreview(project,'yellow')
  for (const stage of new Set([...profiles.flatMap(item=>item.stages),'commit-plan','draft-pr','remediate','documentation-check','documentation','openapi','simplify'])) {
    const row=rows.find(item=>item.stage===stage)
    assert.equal(row?.source,'automatic',stage)
    assert.equal(row.model,null,stage)
    assert.equal(stagePolicy(project,stage,'yellow').project.reasoning,row.reasoning)
  }
})
