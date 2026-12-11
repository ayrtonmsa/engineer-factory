import test from 'node:test'
import assert from 'node:assert/strict'
import { activityModelSettings, stagePolicy, modelPreview } from '../src/model-policy.mjs'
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
  assert.equal(resolve('plan').model, 'gpt-6.2-astra')
  assert.equal(resolve('plan', 'yellow', task).reasoning, 'high')
  assert.equal(resolve('execute').model, 'gpt-6.2-sol')
  assert.equal(resolve('execute', 'yellow', task).model, 'gpt-6.2-sol')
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
  assert.equal(resolve('execute', 'yellow', resumed).model, 'gpt-6.2-astra')
  resumed.results = [{ stage: 'quality', result: { findings: [] } }]
  assert.equal(resolve('review', 'yellow', resumed).model, 'gpt-6.2-sol')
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

import {profiles} from '../src/profiles.mjs'
test('all activity profiles and delivery stages use an explicit automatic runtime', () => {
  const project={automaticRouting:true,reasoning:'auto'}
  const rows=modelPreview(project,'yellow')
  for (const stage of new Set([...profiles.flatMap(item=>item.stages),'commit-plan','draft-pr','remediate','documentation-check','documentation','openapi','simplify'])) {
    const row=rows.find(item=>item.stage===stage)
    assert.equal(row?.source,'automatic',stage)
    assert.match(row.model,/^gpt-6\.2-(sol|astra)$/)
    assert.equal(stagePolicy(project,stage,'yellow').project.reasoning,row.reasoning)
  }
})
