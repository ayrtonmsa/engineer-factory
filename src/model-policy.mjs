import { assert } from './files.mjs'
import { currentCustomStep, isSkillStage } from './custom-activities.mjs'

export function validateServiceTier(value) {
  assert(value === 'default' || value === 'fast', 'Invalid service tier. Use default or fast.')
  return value
}

const sharedEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
const nativeEfforts = {
  codex: ['minimal', ...sharedEfforts, 'ultra', 'persistent'],
  gemini: ['none', ...sharedEfforts],
  claude: sharedEfforts,
}
export const reasoningEfforts = Object.freeze([...new Set(Object.values(nativeEfforts).flat())])

export function activityModelSettings(value) {
  assert(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => ['model','reasoning','serviceTier','serviceTierConfigured'].includes(key)), 'Invalid activity model settings.')
  const { model, reasoning, serviceTier } = value
  assert(model === undefined || typeof model === 'string' && /^[a-zA-Z0-9._:/-]{1,120}$/.test(model), 'Invalid activity model.')
  assert(reasoning === undefined || reasoningEfforts.includes(reasoning), 'Invalid activity reasoning effort.')
  return {
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
    ...(Object.hasOwn(value, 'serviceTier') ? { serviceTier: validateServiceTier(serviceTier), serviceTierConfigured: true } : {}),
  }
}
// One policy for execution and operator previews; provider defaults remain unknown.
export const modelStages = ['backlog-triage','commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','simplify','documentation-check','openapi','documentation','quality','review','remediate','test-triage','understanding','answer','propose','draft-pr']

// Effort presets leave model selection to the operator or executor.
export const PROVIDER_TIERS = Object.fromEntries(['codex', 'gemini', 'claude', 'openai-compatible'].map(provider => [provider, {
  fast: { model: null, reasoning: 'low' },
  standard: { model: null, reasoning: 'medium' },
  strong: { model: null, reasoning: provider === 'openai-compatible' ? 'medium' : 'high' },
}]))

export function nativeEffort(provider, reasoning) {
  return Object.hasOwn(nativeEfforts, provider) && nativeEfforts[provider].includes(reasoning) ? reasoning : null
}

export function cheapestModelForProvider(provider, localModel = null) {
  if (provider === 'openai-compatible') return { model: localModel || null, reasoning: 'low' }
  const tier = PROVIDER_TIERS[provider]?.fast
  return tier ? { model: tier.model, reasoning: tier.reasoning } : { model: null, reasoning: 'low' }
}

export function modelProviderHint(model) {
  if (typeof model !== 'string' || !model.trim()) return null
  const value = model.trim().toLowerCase()
  if (value.includes('/') || value.includes(':')) return null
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
function primaryBoundProjectModel(model, policy) {
  return Boolean(model && (/[/:]/.test(model) || (policy?.primary && !modelProviderHint(model))))
}

function automaticSelection(stage, risk, task) {
  if (stage === 'test-triage') {
    return { effort:'low', reason:'test-triage' }
  }
  if (stage === 'remediate' && task?.localLintRepair && risk !== 'red') {
    return { effort:'low', reason:'local-lint-repair' }
  }
  const previous = task?.results || []
  if (['plan','feature-decompose','feature-split-prs'].includes(stage)) {
    const replan = previous.some(result => result.stage === stage)
    return { effort: replan || risk === 'red' ? 'high' : 'medium', reason: replan ? 'replanning' : 'planning' }
  }
  const implementation = ['execute','remediate','quality','review','simplify'].includes(stage)
  const lastReviewIndex = previous.findLastIndex(result => ['quality', 'review'].includes(result.stage))
  const lastReview = previous[lastReviewIndex]
  const findings = lastReview?.result?.findings ?? (task?.reusedPlanFrom ? task.selectedFindings : null) ?? []
  const highPriorityFix = findings?.some(finding =>
    finding.priority === 'high' && finding.disposition === 'must_fix_in_scope')
  if (implementation && highPriorityFix) {
    return { effort: 'high', reason: 'required-fix' }
  }
  if (implementation && risk === 'red') {
    return { effort: stage === 'review' ? 'xhigh' : 'high', reason: 'high-risk' }
  }
  if (['quality','review','remediate'].includes(stage) && lastReview) {
    const required = new Set(findings.filter(item => item.disposition === 'must_fix_in_scope').map(item => item.rootCauseKey).filter(Boolean))
    const lastCorrection = previous.findLastIndex(record => record.stage === 'remediate')
    const unresolved = lastCorrection >= 0 && lastReviewIndex > lastCorrection &&
      previous.slice(0,lastCorrection).some(record => ['quality','review'].includes(record.stage) &&
        record.result?.findings?.some(item => required.has(item.rootCauseKey)))
    if (unresolved) return { effort:'high', reason:'recurring-finding' }
  }
  if (stage === 'remediate' && task?.remediationSkill && task.selectedFindings?.length &&
      task.selectedFindings.every(item => item.remediationSkill === 'repo-openapi-docs')) {
    return { effort:'low', reason:'documentation-fix' }
  }
  const documentation = ['documentation-check','documentation','openapi','draft-pr','commit-plan'].includes(stage)
  const effort = documentation ? 'low' : stage === 'review' && risk === 'yellow' ? 'high' : 'medium'
  return { effort, reason: documentation ? 'delivery' : 'standard' }
}

function stageContext(project, stage, task) {
  const customStep = currentCustomStep(task, stage)
  const policy = project?.providerPolicy
  const stageDefault = policy?.stageDefaults?.[stage]
  const provider = project?.activityRoutes?.[stage]?.provider ?? customStep?.provider ?? policy?.stages?.[stage] ?? stageDefault?.provider ?? policy?.provider ?? project?.provider ?? 'codex'
  return { customStep, policy, stageDefault, provider }
}

export function stageProvider(project, stage, task) {
  return stageContext(project, stage, task).provider
}

export function stagePolicy(project, stage, risk = 'yellow', decisions = {}, task) {
  const { customStep, policy, stageDefault, provider } = stageContext(project, stage, task)
  // A stage returning to the primary can reuse only that provider's defaults.
  const routedDefault = stageDefault?.provider === provider ? stageDefault
    : policy?.primary?.provider === provider ? policy.primary : null
  const { serviceTier: activityTier, serviceTierConfigured, ...activitySettings } = project.activityModel || {}
  const settings = activityModelSettings(activitySettings)
  const stageOverride = project.stageModels?.[stage]
  // Older snapshots could carry a tier that never took effect.
  const requestedServiceTier = (serviceTierConfigured === true ? activityTier : undefined) ??
    (project.stageServiceTierConfigured === true ? stageOverride?.serviceTier : undefined) ?? null
  const isCodex = provider === 'codex'
  const tier = {
    requestedServiceTier,
    serviceTier: isCodex ? requestedServiceTier ?? 'default' : null,
    serviceTierApplied: isCodex,
  }
  const override = project.activityRoutes?.[stage]
  if (override) {
    const {model,reasoning} = override
    const {serviceTier:_,...base} = project
    return {stage,provider,model,reasoning,source:'activity_route',...tier,escalation:null,
      project:{...base,provider,model,reasoning,...(isCodex ? {serviceTier:tier.serviceTier} : {})}}
  }
  const primary = policy?.provider ?? project.provider ?? 'codex'
  const useActivitySettings = (modelProviderHint(settings.model) || primary) === provider
  const activityModel = useActivitySettings ? settings.model ?? null : null
  const activityReasoning = useActivitySettings ? settings.reasoning : null
  const stepModel = customStep?.provider === 'openai-compatible' ? customStep.model : compatibleModel(provider, customStep?.model)
  const stageModel = compatibleModel(provider, stageOverride?.model)
  const stageReasoning = !stageOverride?.model || stageModel ? stageOverride?.reasoning : null
  const protectedStage = isCodex && risk !== 'green' && ['quality','review','remediate','simplify'].includes(stage)
  const riskModel = protectedStage && compatibleModel(provider, project.riskModel)
  // Managed routes bind unhinted project IDs to the primary. Stage and route IDs have their own binding.
  const projectModel = provider !== primary && primaryBoundProjectModel(project.model, policy)
    ? null : compatibleModel(provider, project.model)
  const routedModel = provider === 'openai-compatible' ? routedDefault?.model : compatibleModel(provider, routedDefault?.model)
  const localModel = provider === 'openai-compatible' ? policy?.localModel : null
  const projectFirst = policy?.primary && projectModel
  const model = activityModel || riskModel || stepModel || stageModel || projectFirst || routedModel || projectModel || localModel || null
  const inheritedEffort = Boolean(policy?.primary && routedDefault && routedDefault.reasoning == null)
  const autoRoute = routedDefault?.reasoning === 'auto' || (inheritedEffort &&
    (!isCodex || (project.automaticRouting !== false && (!project.reasoning || project.reasoning === 'auto'))))
  const isTriage = stage === 'test-triage' || stage === 'backlog-triage'
  const automatic = (autoRoute || (isCodex && project.automaticRouting) || isTriage)
    ? automaticSelection(stage, risk, task) : null
  const routeEffort = autoRoute ? null : routedDefault?.reasoning
  let fallback = isCodex ? 'medium' : 'default'
  if (automatic && (autoRoute || !project.reasoning || project.reasoning === 'auto' || isTriage)) {
    fallback = automatic.effort
  } else if (isCodex && project.reasoning === 'auto') {
    if (risk === 'red' && stage === 'review') fallback = 'xhigh'
    else if (risk === 'red' && ['plan','feature-decompose','feature-split-prs','quality','remediate'].includes(stage)) fallback = 'high'
    else if (risk === 'yellow' && stage === 'review') fallback = 'high'
  } else if (isCodex && project.reasoning) fallback = project.reasoning
  const riskEffort = riskModel && project.reasoning !== 'auto' ? 'high' : null
  const stepEffort = !customStep?.model || stepModel ? customStep?.reasoning : null
  const reasoning = activityReasoning || stepEffort || riskEffort || stageReasoning || routeEffort || fallback
  const source = activityModel ? 'activity' : riskModel ? 'risk' : stepModel || customStep?.provider ? 'custom_step'
    : stageModel || stageReasoning ? 'stage' : projectFirst ? 'project' : routedModel ? 'factory_routing'
    : projectModel ? 'project' : localModel ? 'connection' : routedDefault ? 'factory_routing' : automatic ? 'automatic' : 'executor'
  const reason = activityModel ? null : routeEffort ? 'factory-routing' : automatic?.reason
  const { serviceTier: _, ...base } = project
  const effective = { ...base, provider, model, reasoning, ...(isCodex ? { serviceTier: tier.serviceTier } : {}) }
  const escalation = isCodex && !model && stage !== 'plan' && !isTriage &&
    decisions.enabled && decisions.mode === 'active' && decisions.operations?.includes('model_routing')
    ? decisions.escalatedModel || null : null
  return { stage, provider, model, reasoning, source, ...(reason ? { reason } : {}), ...tier, escalation, project: effective }
}
export function modelPreview(project, risk, decisions, task, explicitPolicy) {
  const preview = (stage, context = task, previewProject = project) => {
    const { project: _, ...record } = stagePolicy(previewProject, stage, risk, decisions, context)
    return record
  }
  if (task) {
    if (!task.customSteps?.length) return modelStages.map(stage => preview(stage))
    const custom = task.customSteps.map(({ stage, label }, stageIndex) => ({
      ...preview(stage, { ...task, stageIndex }), stageIndex, label,
    }))
    const stages = new Set(custom.map(record => record.stage))
    return [...custom, ...modelStages.filter(stage => !stages.has(stage)).map(stage => preview(stage))]
  }
  // Explicit flows bypass routing. Per-stage choices retain the flow's primary binding.
  const variants = (record, context, providers = Object.keys(PROVIDER_TIERS)) => {
    const { stage } = record
    const policy = explicitPolicy ?? project.providerPolicy
    const localModel = policy?.localModel
    const resolve = (providerPolicy, projectModel = project.model) => {
      const { model, reasoning, source, reason = null, escalation = null } =
        preview(stage, context, { ...project, model: projectModel, providerPolicy })
      return { model, reasoning, source, reason, escalation }
    }
    const unrouted = Object.fromEntries(providers.map(provider => [provider, resolve({ provider, localModel })]))
    const result = { unrouted }
    if (policy?.primary && providers.includes(policy.primary.provider) && record.provider !== policy.primary.provider) {
      result.primaryOverride = resolve({ provider: policy.primary.provider, primary: policy.primary, localModel })
    }
    if (primaryBoundProjectModel(project.model, policy)) {
      if (!primaryBoundProjectModel(project.model)) result.secondaryRequiresPrimary = true
      result.secondary = Object.fromEntries(providers.map(provider => {
        const primary = provider === 'codex' ? 'gemini' : 'codex'
        return [provider, resolve({ provider: primary, stages: { [stage]: provider }, localModel }, null)]
      }))
    }
    return result
  }
  const activities = project.customActivities || []
  const custom = activities.flatMap(({ id, steps }) => steps.map(({ stage, label, provider: stepProvider }, stageIndex) => {
    const context = { customSteps: steps, stageIndex }
    const record = preview(stage, context)
    const choices = variants(record, context, stepProvider ? [stepProvider] : undefined)
    return { ...record, customActivityId: id, stageIndex, label, ...choices }
  }))
  const skillStages = new Set(custom.map(({ stage }) => stage).filter(isSkillStage))
  const standard = modelStages.map(stage => {
    const record = preview(stage)
    return { ...record, ...variants(record) }
  })
  return standard.concat([...skillStages].map(stage => preview(stage)), custom)
}
