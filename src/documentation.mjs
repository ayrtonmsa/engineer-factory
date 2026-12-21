import { lstatSync, readFileSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { assert, digest, git, safePath, textFile, workspaceDigest } from './files.mjs'
import { protectedPath, isBlockedInstructionPath, secret } from './workspace-context.mjs'
import { defaultInstructionPaths } from './projects.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { reviewPolicy } from './project-pattern-review.mjs'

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

// An offer is evidence for a later human choice. It grants no write access.
export function canOfferGuides(task) {
  return task.profile === 'feature' && task.target === 'workspace' && task.contractVersion === 2 &&
    (task.requestedConduct === 'automatic' || !task.requestedConduct && task.autoConduct) &&
    !task.feedbackProtocol && !task.source?.feedback && !task.plan?.feedback && !task.merge &&
    !task.customActivity && !task.parentTaskId && !task.splitParentId && !task.splitOwnedPaths &&
    !task.project.agentHookDigest && !task.reusedPlanFrom && !task.planRevisions?.length &&
    !task.plan?.externalArtifacts?.length && !task.externalArtifacts?.length &&
    !task.documentationDecisions?.length && !task.guideRevoked && !task.guideAmendment &&
    task.stages.includes('documentation-check') && task.stages.includes('review')
}

export function hasUnusedGuideConsent(task) {
  return Boolean(task.plan?.approval?.guideConsent && !task.guideRevoked && !task.guideAmendment &&
    task.autoConduct && task.delegateProposals)
}

export function guideInventory(task, frozen, plan = task.plan) {
  if (!canOfferGuides(task) || frozen.agentHooks || digest(frozen.files) !== frozen.digest) return []
  const blocked = [...defaultInstructionPaths, ...task.project.instructionPaths,
    ...(task.project.requiredInstructionPaths || []), task.project.entryInstruction,
    ...(frozen.instructionPaths || []), ...frozen.files.map(file => file.path)].filter(Boolean).map(item => item.toLowerCase())
  const reserved = new Set([...(plan?.paths || []), ...(plan?.details?.deletionPaths || []),
    ...(plan?.externalArtifacts || []).map(item => item.path)].map(path => path.toLowerCase()))
  let entries
  try {
    entries = git(task.cwd, ['ls-files','--stage','-z','--','README.md','docs/']).split('\0').filter(Boolean)
  } catch { return [] }
  if (entries.length > 4096) return []
  const names = new Map()
  for (const entry of entries) {
    const name = entry.slice(entry.indexOf('\t') + 1).toLowerCase()
    names.set(name, (names.get(name) || 0) + 1)
  }
  const guides = []
  let bytes = 0
  for (const entry of entries) {
    const match = /^100644 ([a-f0-9]{40,64}) 0\t(README\.md|docs\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.md)$/.exec(entry)
    if (!match) continue
    const [,blob,path] = match
    const key = path.toLowerCase()
    if (path.length > 200 || names.get(key) !== 1 || reserved.has(key) || protectedPath.test(path) ||
        /(?:^|\/)(?:agents|claude|gemini|skill|rtk|rules|commands|instructions?|policies|skills|copilot-instructions)(?:\.md|\/)|open[-_]?api|swagger|contract|schema|credential|secret/i.test(path) ||
        isBlockedInstructionPath(key, blocked)) continue
    try {
      const file = safePath(task.cwd,path)
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o111 || !stat.size || stat.size > 262144) continue
      if (bytes + stat.size > 2097152 || guides.length >= 32) break
      bytes += stat.size
      const content = readFileSync(file)
      if (content.length !== stat.size || !isUtf8(content) || content.includes(0) || secret.test(content.toString('utf8'))) continue
      if (git(task.cwd,['ls-tree','HEAD','--',path]) !== `100644 blob ${blob}\t${path}`) continue
      if (git(task.cwd,['hash-object','--no-filters','--',path]) !== blob) continue
      guides.push({path,blob,sha256:digest(content)})
    } catch { /* An unreadable or ambiguous guide cannot be offered. */ }
  }
  return guides
}

export function selectedGuides(task, frozen, selection) {
  const offer = task.plan.guideOffer
  assert(offer && selection && typeof selection === 'object' && !Array.isArray(selection) &&
    Object.keys(selection).every(key => ['digest','paths'].includes(key)) && selection.digest === task.plan.digest &&
    Array.isArray(selection.paths) && selection.paths.length > 0 && selection.paths.length <= offer.files.length &&
    new Set(selection.paths).size === selection.paths.length, 'Confirm the exact guide selection for this plan.')
  const inventory = guideInventory(task,frozen)
  return selection.paths.map(path => {
    const offered = offer.files.find(item => item.path === path)
    const current = inventory.find(item => item.path === path)
    assert(offered && current && digest(offered) === digest(current), 'The selected guide changed or is outside the offer.')
    return current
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
  const reserved = documentation ? [...documentation.openApi.paths, ...documentation.other.paths, ...(task.plan.reservedGuides || [])] : []
  const pendingArtifacts = (task.plan?.externalArtifacts || []).filter(item => !(task.externalArtifacts || []).some(record => record.path === item.path && record.status === 'applied')).map(item => item.path)
  if (task.stage === 'simplify') {
    const changed = new Set(changedReviewPaths({cwd:task.cwd,baseSha:task.baseSha}))
    const generated = (task.plan?.externalArtifacts || []).map(item => item.path)
    return (task.plan?.paths || []).filter(path => changed.has(path) && !reserved.includes(path) && !generated.includes(path))
  }
  return (task.plan?.paths || []).filter(path => !reserved.includes(path) && !pendingArtifacts.includes(path))
}

// Both the budget preview and execution route by the actual applied paths.
export function isTestPath(path) {
  return /(?:^|\/)(?:__tests__|tests?)\/|[._](?:spec|test)\.[^/]+$/.test(path)
}

export function findingOwner(plan, finding, path) {
  if (plan.documentation?.other?.paths.includes(path)) return 'documentation'
  if (plan.documentation?.openApi?.paths.includes(path) || finding.remediationSkill === 'repo-openapi-docs') return 'openapi'
  return /\.md$/i.test(path) ? 'documentation' : 'remediate'
}

export function internalPattern(plan, path) {
  return Boolean(plan?.paths?.includes(path) && /(?:^|\/)internal\/[^/]+\.[cm]?[jt]s$/.test(path) &&
    plan.details?.patternChecks?.some(item => item.path === path && item.classification === 'existing_pattern'))
}

export function internalPolicyAllows(store, task) {
  try {
    const frozen = store.get('snapshots',task.snapshotId)
    const {approval,digest:recorded,...plan} = task.plan
    const policy = reviewPolicy(frozen.files)
    return approval.digest === recorded && digest(plan) === recorded &&
      frozen.digest === plan.instructionDigest && !frozen.agentHooks &&
      digest(frozen.files) === frozen.digest && !policy.verifier && !policy.lintRepairRules.length
  } catch { return false }
}

export function reviewGatesAllowReuse(assessment) {
  return ['security','contracts','architecture','reliability'].every(name => assessment.gates?.some(gate =>
    gate.name === name && ['pass','not_applicable'].includes(gate.status)))
}

// A completed review must cover the same approved internal file that could change.
export function coveredInternalPath(task, path) {
  const baseline = task.reviewDelta?.fromBaseline
  const review = task.results?.findLast(record => ['quality','review'].includes(record.stage))
  const assessment = review?.result?.reviewAssessment
  return Boolean(baseline && internalPattern(task.plan,path) && review?.baseline === baseline &&
    assessment?.reviewedBaseline === baseline && ['pass','fail'].includes(assessment.objectiveGate) &&
    assessment.remainingChecks?.length === 0 &&
    assessment.coverage?.some(item => item.path === path && item.evidence?.length && item.gaps?.length === 0) &&
    reviewGatesAllowReuse(assessment))
}

export function internalAssessmentCandidate(task, paths, scheduled = []) {
  const plan = task.plan
  if (task.risk !== 'green' || !plan?.instructionDigest || !plan.approval || plan.approval.digest !== plan.digest ||
      task.hookRecovery || task.localLintRepair || task.continuationReview || task.customSteps?.length ||
      task.documentationDecisions?.length || plan.externalArtifacts?.length || task.project?.agentHookDigest ||
      task.projectChangeHooks?.length || task.patternReview || task.customActivity || task.factoryTemplateId ||
      !task.stages.includes('simplify') || !task.stages.includes('documentation-check') ||
      !paths.some(path => internalPattern(plan,path)) ||
      !['openApi','other'].every(kind => plan.documentation?.[kind]?.status === 'not_applicable')) return false
  const baseline = task.reviewDelta?.fromBaseline || task.baseline
  for (const stage of ['simplify','documentation-check']) {
    if (scheduled.includes(stage)) continue
    const prior = task.results?.findLast(record => record.stage === stage)
    if (!baseline || prior?.baseline !== baseline || !prior.result ||
        ['questions','findings','uncertainties','validationGaps','proposals'].some(key => prior.result[key]?.length)) return false
    if (stage === 'documentation-check' && (!prior.result.documentation || !task.documentation ||
        digest(prior.result.documentation) !== digest(task.documentation) ||
        !['openApi','other'].every(kind => task.documentation[kind]?.status === 'not_applicable' &&
          task.documentation[kind].evidence?.length))) return false
  }
  return true
}

const unsafeInternalText = /[`\\]|\/\*|\*\/|[\r\u2028\u2029]/
const internalLine = /^\s*(?:return|const|let|if|else|throw)\b/
const internalSizeLimit = 16000

export function internalSourceCandidate(before) {
  if (typeof before !== 'string' || before.length > internalSizeLimit || unsafeInternalText.test(before)) return false
  let minimum = before.length
  let eligible = false
  for (const line of before.split('\n')) {
    if (!internalLine.test(line)) continue
    eligible = true
    minimum -= /^[ \t]*/.exec(line)[0].length
  }
  // With no removable indentation, at least one character must be added.
  if (minimum === before.length) minimum++
  return eligible && before.length + minimum <= internalSizeLimit
}

// Restrict reuse to indentation outside multiline literals, comments and continuations.
export function internalCorrection(task, changes) {
  const delta = task.reviewDelta
  if (!delta?.fromBaseline || ![1,2].includes(changes.length) || !task.documentation ||
      !internalAssessmentCandidate(task,changes.map(change => change.path))) return false
  const paired = changes.length === 2
  if (paired) {
    const source = changes.find(change => !isTestPath(change.path))
    const test = changes.find(change => isTestPath(change.path))
    if (!source || !test || !['test','spec'].some(kind =>
        test.path === source.path.replace(/(\.[cm]?[jt]s)$/,`.${kind}$1`)) ||
        /consent|security|auth|permission|credential|secret|token|policy|access[-_]?control/i.test(source.path) ||
        task.target !== 'workspace' || task.stage !== 'remediate' ||
        task.pendingDocumentationRemediation || task.findingBatches?.length > 1 || task.remediationSkill ||
        task.externalArtifacts?.length || task.documentationOnlyRemediation ||
        delta.proposalIds?.length > 1 || !task.selectedFindings?.length ||
        task.selectedFindings.some(finding => !finding.repairPaths?.length ||
          finding.remediationSkill === 'repo-openapi-docs' || /security|consent/i.test(finding.category || '') ||
          finding.repairPaths.some(path => !changes.some(change => change.path === path))) ||
        changes.some(({path}) => !task.selectedFindings.some(finding => finding.repairPaths.includes(path)) ||
          !proposalPaths(task).includes(path) || task.plan.documentation.openApi.paths.includes(path) ||
          task.plan.documentation.other.paths.includes(path))) return false
  }
  let length = 0
  for (const {path,before,after} of changes) {
    if (!internalPattern(task.plan,path) ||
        !internalSourceCandidate(before) || typeof after !== 'string' || before === after ||
        unsafeInternalText.test(before + after)) return false
    length += before.length + after.length
    if (length > internalSizeLimit) return false
    const lines = before.split('\n'), updated = after.split('\n')
    if (lines.length !== updated.length || !lines.every((line,index) =>
      line === updated[index] || internalLine.test(line) &&
      line.replace(/^[ \t]+/,'') === updated[index].replace(/^[ \t]+/,''))) return false
  }
  return changes.every(({path}) => coveredInternalPath(task,path))
}

export function shortCorrectionPath(task, path) {
  return isTestPath(path) || Boolean(task.plan?.documentation?.openApi?.paths?.includes(path))
}

// Keep eligibility and coverage attached to the same candidate throughout prediction.
export function internalCorrectionPaths(store, task, paths, scheduled = [], priorWrites = new Set()) {
  if (!internalAssessmentCandidate(task,paths,scheduled) || (store && !internalPolicyAllows(store,task))) return []
  const candidates = paths.filter(path => task.reviewDelta?.fromBaseline
    ? coveredInternalPath(task,path) : internalPattern(task.plan,path))
  if (!task.cwd || !task.baseline || !candidates.some(path=>!priorWrites.has(path))) return candidates
  try {
    // Only a current checkout can disprove a future indentation-only correction.
    if (workspaceDigest(task.cwd) !== task.baseline) return candidates
    return candidates.filter(path=>priorWrites.has(path) || internalSourceCandidate(textFile(safePath(task.cwd,path))))
  } catch {
    // Unavailable source must not narrow the possible recipient set.
    return candidates
  }
}

export function correctionKind(task, paths, verifiedInternal = false) {
  if (!paths.length) return 'broad'
  if (paths.every(isTestPath)) return 'test_only'
  const documentation = task.plan?.documentation
  if (paths.every(path => documentation?.openApi?.paths?.includes(path) || documentation?.other?.paths?.includes(path))) return 'docs_only'
  if (verifiedInternal) return 'localized_implementation'
  return 'broad'
}

export function remediationTail(task, paths = [], verifiedInternal = false) {
  const short = verifiedInternal || task.documentationOnlyRemediation || task.documentation && !task.hookRecovery &&
    paths.length > 0 && paths.every(path => shortCorrectionPath(task,path))
  const reviewBoundary = Math.max(task.stages.indexOf('execute'), task.stages.indexOf('documentation-check'))
  const start = short
    ? task.stages.findIndex((stage, index) => index > reviewBoundary && ['quality','review'].includes(stage))
    : task.stages.includes('simplify')
      ? task.stages.indexOf('simplify')
      : task.stages.findIndex((stage, index) => index > task.stages.indexOf('execute') && ['documentation-check','quality','review'].includes(stage))
  return start < 0 ? [] : task.stages.slice(start)
}
