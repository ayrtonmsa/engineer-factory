import { assert } from './files.mjs'
import { currentCustomStep } from './custom-activities.mjs'

export function activityModelSettings(value) {
  assert(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => ['model','reasoning','serviceTier'].includes(key)), 'Invalid activity model settings.')
  const { model, reasoning, serviceTier } = value
  assert(model === undefined || typeof model === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(model), 'Invalid activity model.')
  assert(reasoning === undefined || ['minimal','low','medium','high','xhigh','max','ultra','persistent'].includes(reasoning), 'Invalid activity reasoning effort.')
  assert(serviceTier === undefined || ['default','fast'].includes(serviceTier), 'Invalid activity service tier.')
  // Old clients and saved continuations can still send the former Fast option.
  return { ...(model ? {model} : {}), ...(reasoning ? {reasoning} : {}) }
}
// One policy for execution and operator previews; provider defaults remain unknown.
export const modelStages = ['backlog-triage','commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','simplify','documentation-check','openapi','documentation','quality','review','remediate','test-triage','understanding','answer','propose','draft-pr']

// Model tiers per provider: fast (cheapest new model), standard (balanced workhorse), strong (deep reasoning/review).
export const PROVIDER_TIERS = {
  codex: {
    fast: { model: 'gpt-6.2-sol', reasoning: 'low' },
    standard: { model: 'gpt-6.2-sol', reasoning: 'medium' },
    strong: { model: 'gpt-6.2-astra', reasoning: 'high' },
  },
  gemini: {
    fast: { model: 'gemini-4-hydrogen-low', reasoning: 'low' },
    standard: { model: 'gemini-4-neon-medium', reasoning: 'medium' },
    strong: { model: 'gemini-4-neon-high', reasoning: 'high' },
  },
  claude: {
    fast: { model: 'haiku', reasoning: 'low' },
    standard: { model: 'sonnet', reasoning: 'medium' },
    strong: { model: 'opus', reasoning: 'high' },
  },
  'openai-compatible': {
    fast: { model: null, reasoning: 'low' },
    standard: { model: null, reasoning: 'medium' },
    strong: { model: null, reasoning: 'medium' },
  },
}

export function cheapestModelForProvider(provider, localModel = null) {
  if (provider === 'openai-compatible') return { model: localModel || null, reasoning: 'low' }
  const tier = PROVIDER_TIERS[provider]?.fast
  return tier ? { model: tier.model, reasoning: tier.reasoning } : { model: null, reasoning: 'low' }
}

export function modelProviderHint(model) {
  if (typeof model !== 'string' || !model.trim()) return null
  const value = model.trim().toLowerCase()
  if (/^gemini(?:$|-|\.)/.test(value)) return 'gemini'
  if (/^(?:claude(?:$|-|\.)|haiku(?:$|-)|sonnet(?:$|-)|opus(?:$|-))/.test(value)) return 'claude'
  if (/^(?:gpt-|o[134](?:$|-)|codex(?:$|-))/.test(value)) return 'codex'
  return null
}

function compatibleModel(provider, model) {
  if (!model) return null
  const hint = modelProviderHint(model)
  return hint && hint !== provider ? null : model
}
function automaticSelection(stage, risk, task) {
  if (stage === 'test-triage') {
    return {model:'gpt-6.2-sol', effort:'low', reason:'test-triage'}
  }
  if (stage === 'remediate' && task?.localLintRepair && risk !== 'red') {
    return {model:'gpt-6.2-sol', effort:'low', reason:'local-lint-repair'}
  }
  const previous = task?.results || []
  if (['plan','feature-decompose','feature-split-prs'].includes(stage)) {
    const replan = previous.some(result => result.stage === stage)
    return { model: 'gpt-6.2-astra', effort: replan || risk === 'red' ? 'high' : 'medium', reason: replan ? 'replanning' : 'planning' }
  }
  const implementation = ['execute','remediate','quality','review','simplify'].includes(stage)
  const lastReviewIndex = previous.findLastIndex(result => ['quality', 'review'].includes(result.stage))
  const lastReview = previous[lastReviewIndex]
  const findings = lastReview?.result?.findings ?? (task?.reusedPlanFrom ? task.selectedFindings : null) ?? []
  const highPriorityFix = findings?.some(finding =>
    finding.priority === 'high' && finding.disposition === 'must_fix_in_scope')
  if (implementation && highPriorityFix) {
    return { model: 'gpt-6.2-astra', effort: 'high', reason: 'required-fix' }
  }
  if (implementation && risk === 'red') {
    return { model: 'gpt-6.2-astra', effort: stage === 'review' ? 'xhigh' : 'high', reason: 'high-risk' }
  }
  if (['quality','review','remediate'].includes(stage) && lastReview) {
    const required = new Set(findings.filter(item => item.disposition === 'must_fix_in_scope').map(item => item.rootCauseKey).filter(Boolean))
    const lastCorrection = previous.findLastIndex(record => record.stage === 'remediate')
    const unresolved = lastCorrection >= 0 && lastReviewIndex > lastCorrection &&
      previous.slice(0,lastCorrection).some(record => ['quality','review'].includes(record.stage) &&
        record.result?.findings?.some(item => required.has(item.rootCauseKey)))
    if (unresolved) return { model:'gpt-6.2-astra', effort:'high', reason:'recurring-finding' }
  }
  if (stage === 'remediate' && task?.remediationSkill && task.selectedFindings?.length &&
      task.selectedFindings.every(item => item.remediationSkill === 'repo-openapi-docs')) {
    return { model:'gpt-6.2-sol', effort:'low', reason:'documentation-fix' }
  }
  const documentation = ['documentation-check','documentation','openapi','draft-pr','commit-plan'].includes(stage)
  const effort = documentation ? 'low' : stage === 'review' && risk === 'yellow' ? 'high' : 'medium'
  return { model: 'gpt-6.2-sol', effort, reason: documentation ? 'delivery' : 'standard' }
}

export function stagePolicy(project, stage, risk = 'yellow', decisions = {}, task) {
  const customStep = currentCustomStep(task, stage)
  const stageDefault = project.providerPolicy?.stageDefaults?.[stage] || null
  const provider = customStep?.provider ?? project.providerPolicy?.stages?.[stage] ?? stageDefault?.provider ?? project.providerPolicy?.provider
  // Routed model and effort belong to the routed provider; another selected provider must not inherit them.
  const routedDefault = stageDefault && stageDefault.provider === (provider || 'codex') ? stageDefault : null
  const settings = activityModelSettings(project.activityModel || {})
  if (provider && provider !== 'codex') {
    const stageOverride = project.stageModels?.[stage]
    const activityModel = compatibleModel(provider, settings.model)
    const stepModel = compatibleModel(provider, customStep?.model)
    const stageModel = compatibleModel(provider, stageOverride?.model)
    const routedModel = compatibleModel(provider, routedDefault?.model)
    const projectModel = compatibleModel(provider, project.model)
    const activityReasoning = !settings.model || activityModel ? settings.reasoning : null
    const stageReasoning = !stageOverride?.model || stageModel ? stageOverride?.reasoning : null
    const cheapTriage = stage === 'test-triage' && !stepModel && !activityModel && !stageModel && !routedModel && !projectModel
      ? cheapestModelForProvider(provider)
      : null
    const model = activityModel || stepModel || stageModel || routedModel || cheapTriage?.model || projectModel || null
    const reasoning = activityReasoning || customStep?.reasoning || stageReasoning || routedDefault?.reasoning || cheapTriage?.reasoning || 'default'
    const source = activityModel ? 'activity' : customStep?.provider || stepModel ? 'custom_step' : stageModel || stageReasoning ? 'stage' : routedDefault ? 'factory_routing' : cheapTriage ? 'automatic' : projectModel ? 'project' : 'executor'
    const reason = cheapTriage ? 'test-triage' : routedDefault ? 'factory-routing' : undefined
    return {
      stage,
      provider,
      model,
      reasoning,
      source,
      ...(reason ? { reason } : {}),
      project: { ...project, provider, model, reasoning },
    }
  }
  const automatic = project.automaticRouting && automaticSelection(stage, risk, task)
  const override = project.stageModels?.[stage]
  const overrideModel = compatibleModel('codex', override?.model)
  const overrideReasoning = !override?.model || overrideModel ? override?.reasoning : null
  const protectedStage = risk !== 'green' && ['quality','review','remediate','simplify'].includes(stage)
  const riskModel = protectedStage && compatibleModel('codex', project.riskModel)
  const stepModel = compatibleModel('codex', customStep?.model)
  const projectModel = compatibleModel('codex', project.model)
  const codexSettingsModel = compatibleModel('codex', settings.model)
  const codexSettings = codexSettingsModel
    ? settings
    : !settings.model && settings.reasoning ? { reasoning: settings.reasoning } : {}
  const routedCodex = !riskModel && !stepModel && !overrideModel && routedDefault?.provider === 'codex' ? routedDefault : null
  const cheapCodexTriage = stage === 'test-triage' && !riskModel && !stepModel && !overrideModel && !routedCodex && !automatic && !projectModel
    ? cheapestModelForProvider('codex')
    : null
  const model = riskModel || stepModel || overrideModel || routedCodex?.model || automatic?.model || cheapCodexTriage?.model || projectModel
  const source = riskModel ? 'risk' : stepModel ? 'custom_step' : overrideModel ? 'stage' : routedCodex ? 'factory_routing' : automatic ? 'automatic' : cheapCodexTriage ? 'automatic' : projectModel ? 'project' : 'executor'
  let reasoning = customStep?.reasoning || overrideReasoning || routedCodex?.reasoning || project.reasoning || 'medium'
  if (automatic && (!project.reasoning || project.reasoning === 'auto')) {
    reasoning = customStep?.reasoning || overrideReasoning || routedCodex?.reasoning || automatic.effort
  } else if (cheapCodexTriage && !overrideReasoning && !customStep?.reasoning && !routedCodex?.reasoning) {
    reasoning = cheapCodexTriage.reasoning
  } else if (project.reasoning === 'auto') {
    let recommended = 'medium'
    if (risk === 'red' && stage === 'review') recommended = 'xhigh'
    else if (risk === 'red' && ['plan','feature-decompose','feature-split-prs','quality','remediate'].includes(stage)) recommended = 'high'
    else if (risk === 'yellow' && stage === 'review') recommended = 'high'
    reasoning = customStep?.reasoning || overrideReasoning || routedCodex?.reasoning || recommended
  } else if (riskModel) {
    reasoning = customStep?.reasoning || 'high'
  }
  if (stage === 'backlog-triage') {
    const effective = { ...project, model: routedCodex?.model || 'gpt-6.2-sol', reasoning: routedCodex?.reasoning || 'medium', ...(overrideModel ? { model: overrideModel } : {}), ...(overrideReasoning ? { reasoning: overrideReasoning } : {}), ...codexSettings, serviceTier:'default' }
    return { stage, model:effective.model, reasoning:effective.reasoning, source:codexSettings.model ? 'activity' : overrideModel ? 'stage' : routedCodex ? 'factory_routing' : 'automatic',
      serviceTier:effective.serviceTier, escalation:null, project:effective }
  }
  const effective = { ...project, model, reasoning, ...codexSettings, serviceTier:'default' }
  const escalation = !effective.model && stage !== 'plan' && decisions.enabled && decisions.mode === 'active' && decisions.operations?.includes('model_routing') ? decisions.escalatedModel || null : null
  const reason = automatic && !codexSettings.model && !routedCodex ? automatic.reason : cheapCodexTriage && !codexSettings.model ? 'test-triage' : routedCodex && !codexSettings.model ? 'factory-routing' : undefined
  return { stage, model: effective.model || null, reasoning: effective.reasoning || 'medium', source: codexSettings.model ? 'activity' : source, ...(reason ? { reason } : {}), serviceTier:effective.serviceTier, escalation, project: effective }
}
export function modelPreview(project, risk, decisions, task) {
  return modelStages.map(stage => { const { project: _, ...record } = stagePolicy(project, stage, risk, decisions, task); return record })
}
