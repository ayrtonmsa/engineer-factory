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
  const provider = customStep?.provider ?? project.providerPolicy?.stages[stage] ?? project.providerPolicy?.provider
  if (provider && provider !== 'codex') {
    return { stage, provider, model: customStep?.model || null, reasoning: customStep?.reasoning || 'default', source: customStep?.provider || customStep?.model ? 'custom_step' : 'executor', project: { ...project, provider, model: customStep?.model || null, reasoning: customStep?.reasoning || 'default' } }
  }
  const automatic = project.automaticRouting && automaticSelection(stage, risk, task)
  const override = project.stageModels?.[stage]
  const protectedStage = risk !== 'green' && ['quality','review','remediate','simplify'].includes(stage)
  const riskModel = protectedStage && project.riskModel
  const model = riskModel || customStep?.model || override?.model || automatic?.model || project.model
  const source = riskModel ? 'risk' : customStep?.model ? 'custom_step' : override?.model ? 'stage' : automatic ? 'automatic' : project.model ? 'project' : 'executor'
  let reasoning = customStep?.reasoning || override?.reasoning || project.reasoning || 'medium'
  if (automatic && (!project.reasoning || project.reasoning === 'auto')) {
    reasoning = customStep?.reasoning || override?.reasoning || automatic.effort
  } else if (project.reasoning === 'auto') {
    let recommended = 'medium'
    if (risk === 'red' && stage === 'review') recommended = 'xhigh'
    else if (risk === 'red' && ['plan','feature-decompose','feature-split-prs','quality','remediate'].includes(stage)) recommended = 'high'
    else if (risk === 'yellow' && stage === 'review') recommended = 'high'
    reasoning = customStep?.reasoning || override?.reasoning || recommended
  } else if (riskModel) {
    reasoning = customStep?.reasoning || 'high'
  }
  const settings = activityModelSettings(project.activityModel || {})
  if (stage === 'backlog-triage') {
    const effective = { ...project, model:'gpt-6.2-sol', reasoning:'medium', ...override, ...settings, serviceTier:'default' }
    return { stage, model:effective.model, reasoning:effective.reasoning, source:settings.model ? 'activity' : override?.model ? 'stage' : 'automatic',
      serviceTier:effective.serviceTier, escalation:null, project:effective }
  }
  const effective = { ...project, model, reasoning, ...settings, serviceTier:'default' }
  const escalation = !effective.model && stage !== 'plan' && decisions.enabled && decisions.mode === 'active' && decisions.operations?.includes('model_routing') ? decisions.escalatedModel || null : null
  return { stage, model: effective.model || null, reasoning: effective.reasoning || 'medium', source: settings.model ? 'activity' : source, ...(source === 'automatic' && !settings.model ? { reason: automatic.reason } : {}), serviceTier:effective.serviceTier, escalation, project: effective }
}
export function modelPreview(project, risk, decisions, task) {
  return modelStages.map(stage => { const { project: _, ...record } = stagePolicy(project, stage, risk, decisions, task); return record })
}
