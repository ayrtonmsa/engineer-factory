import { assert, git } from './files.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'

export function documentationImpact(value, allowedPaths, assessing = false) {
  assert(value && typeof value === 'object', 'Classify OpenAPI and other documentation impact before continuing.')
  for (const kind of ['openApi', 'other']) {
    const item = value[kind]
    assert(item && (['required', 'not_applicable', 'human_decision'].includes(item.status) || assessing && item.status === 'current'), 'Invalid documentation impact: ' + kind)
    assert(typeof item.reason === 'string' && item.reason.trim(), 'Documentation impact needs a reason.')
    assert(Array.isArray(item.evidence) && item.evidence.length && item.evidence.every(path => typeof path === 'string' && path.trim()), 'Documentation impact needs source evidence.')
    assert(Array.isArray(item.paths) && item.paths.every(path => typeof path === 'string' && allowedPaths.includes(path)), 'Documentation paths must be included in the plan.')
    assert(Array.isArray(item.targets) && item.targets.every(target => typeof target === 'string' && target.trim()), 'Invalid documentation targets.')
    if (['required','current'].includes(item.status)) assert(item.paths.length && item.targets.length, 'Required documentation needs exact paths and targets.')
    if (item.status === 'not_applicable') assert(!item.paths.length && !item.targets.length, 'Non-applicable documentation cannot schedule targets.')
  }
  assert(!value.openApi.paths.some(path => value.other.paths.includes(path)), 'OpenAPI and other documentation must have separate file ownership.')
  return value
}

export const documentationScopeHold = 'Documentation scope expanded. Review the added documentation targets and approve a scope amendment or revise the plan.'
export function isDocumentationScopeHold(error) {
  return error === documentationScopeHold || error === 'Documentation scope expanded. Create a continuation and approve a revised plan before any documentation write.'
}

export function documentationWritesExpand(impact, approved) {
  return ['openApi', 'other'].some(kind => {
    const item = impact[kind]
    return item.status === 'required' && (approved[kind].status !== 'required' ||
      item.paths.some(path => !approved[kind].paths.includes(path)) ||
      item.targets.some(target => !approved[kind].targets.includes(target)))
  })
}

export function documentationSkill(project, frozen) {
  const skill = project.skills?.openapi || 'repo-openapi-docs'
  const path = resolveSkillPath(frozen.files, skill)
  assert(frozen.files.some(file => file.path === path), 'Required OpenAPI skill is missing from the frozen source. Configure the project and create a continuation.')
  return skill
}

export function omittedDocumentationPaths(task) {
  return new Set((task.documentationDecisions || []).filter(item => item.decision === 'omit' && item.baseline === task.baseline).flatMap(item => item.paths))
}

export function proposalPaths(task) {
  if (task.stage === 'remediate' && task.localLintRepair) return task.localLintRepair.paths.filter(path => task.plan.paths.includes(path))
  const batch = task.findingBatches?.[0]
  if (batch && task.stage === batch.stage) return batch.paths
  if(task.stage==='remediate'&&task.hookRecovery)return task.hookRecovery.paths.filter(path=>task.plan.paths.includes(path))
  if(task.stage==='remediate'&&task.remediationSkill)return task.plan.documentation.openApi.paths
  if (task.stage === 'openapi') return task.documentation.openApi.paths
  if (task.stage === 'documentation') return task.documentation.other.paths.filter(path => !omittedDocumentationPaths(task).has(path))
  const documentation = task.plan?.documentation
  const reserved = documentation ? [...documentation.openApi.paths, ...documentation.other.paths] : []
  const pendingArtifacts = (task.plan?.externalArtifacts || []).filter(item => !(task.externalArtifacts || []).some(record => record.path === item.path && record.status === 'applied')).map(item => item.path)
  if (task.stage === 'simplify') {
    const changed = new Set((git(task.cwd, ['diff', '--name-only', task.baseSha, '--']) + '\n' + git(task.cwd, ['ls-files', '--others', '--exclude-standard'])).split('\n').filter(Boolean))
    const generated = (task.plan?.externalArtifacts || []).map(item => item.path)
    return (task.plan?.paths || []).filter(path => changed.has(path) && !reserved.includes(path) && !generated.includes(path))
  }
  return (task.plan?.paths || []).filter(path => !reserved.includes(path) && !pendingArtifacts.includes(path))
}

// Both the budget preview and execution route by the actual applied paths.
export function isTestPath(path) {
  return /(?:^|\/)(?:__tests__|tests?)\/|[._](?:spec|test)\.[^/]+$/.test(path)
}

export function remediationTail(task, paths = []) {
  const short = task.documentationOnlyRemediation || task.documentation && !task.hookRecovery &&
    paths.length > 0 && paths.every(path => isTestPath(path) || task.plan.documentation?.openApi?.paths.includes(path))
  const start = short
    ? task.stages.findIndex((stage, index) => index > task.stages.indexOf('documentation-check') && ['quality','review'].includes(stage))
    : task.stages.includes('simplify')
      ? task.stages.indexOf('simplify')
      : task.stages.findIndex((stage, index) => index > task.stages.indexOf('execute') && ['documentation-check','quality','review'].includes(stage))
  return start < 0 ? [] : task.stages.slice(start)
}
