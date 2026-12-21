import { lstatSync } from 'node:fs'
import { isCustomReadStage, isCustomWriteStage } from './custom-activities.mjs'
import { assert, git, safePath } from './files.mjs'

const text = { type: 'string' }, texts = { type: 'array', items: text }
const object = properties => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
const nullable = value => ({ anyOf: [value, { type: 'null' }] })
export const reviewGates = ['scope', 'architecture', 'security', 'reliability', 'contracts', 'tests', 'design']
export const contractFields = {
  reviewAssessment: nullable(object({ reviewedBaseline: text, verdict: { type: 'string', enum: ['approved', 'approved_with_conditions', 'blocked'] }, objectiveGate: { type: 'string', enum: ['pass', 'partial', 'fail'] }, remainingChecks: texts,
    gates: { type: 'array', items: object({ name: { type: 'string', enum: reviewGates }, status: { type: 'string', enum: ['pass', 'fail', 'pending', 'not_applicable'] }, reason: text, evidence: texts }) },
    coverage: { type: 'array', items: object({ path: text, behavior: text, evidence: texts, gaps: texts }) },
    priorFindings: { type: 'array', items: object({ rootCauseKey: text, status: { type: 'string', enum: ['fixed', 'persists', 'partial', 'not_verified'] }, evidence: texts, reason: text }) },
  })),
  planDetails: nullable(object({ deletionPaths: texts, reuseParentDocumentation: { type: 'boolean' }, acceptanceCriteria: texts, steps: { type: 'array', items: object({ description: text, paths: texts, validation: text }) }, risks: texts, stopConditions: texts, assumptions: texts, exclusions: texts, rollbackPlan: text, evidence: texts, patternChecks: { type: 'array', items: object({ path: text, precedentPath: nullable(text), classification: { type: 'string', enum: ['boundary_change','existing_pattern'] }, reason: text, evidence: texts }) } })),
  answerDetails: nullable(object({ shortAnswer: text, evidence: texts, assumptions: texts, unverified: texts, recommendation: text })),
  deliveryDetails: nullable(object({ inspectedPaths: texts, completedItems: texts, deviations: texts, remainingWork: texts, missingOutputPaths: texts })),
}

const strings = value => Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim())
const feedbackIntent = ['coverage','behavior','mixed','ambiguous']
const feedbackApplicability = ['applicable','already_addressed','optional','conflicting','clarification']
const feedbackImpact = ['preserve','change','unresolved']
export const feedbackAssessmentSchema = {type:'array',items:object({
  id:text,kind:{type:'string',enum:['comment','inline','review']},
  intent:{type:'string',enum:feedbackIntent},applicability:{type:'string',enum:feedbackApplicability},
  observed:text,intended:text,coverage:text,explanation:text,support:texts,contrary:texts,
  impact:{type:'string',enum:feedbackImpact},matchesPlan:{type:'boolean'},
})}

function hasFeedbackExcerpt(item,excerpts) {
  return excerpts.some(({ref,blob,startLine,content})=>
    ref===item.ref && blob===item.blob && Number.isInteger(startLine) &&
    startLine>0 && startLine<=item.line && typeof content==='string' &&
    content.split('\n')[item.line-startLine]?.includes(item.symbol))
}

export function validateFeedbackAssessment(task,result,search) {
  const rows=result.feedbackAssessment
  const selected=task.source.items[0].reviews
  assert(Array.isArray(rows) && rows.length===selected.length &&
    selected.every(item=>rows.filter(row=>row?.id===String(item.id) && row.kind===item.kind).length===1),
    'Assess every selected discussion exactly once.')
  const approved=task.plan?.feedback?.assessments
  const reviewing=['quality','review'].includes(task.stage)
  const refs=new Set(search.references
    .filter(item=>!task.plan?.paths?.includes(item.path) && (!search.excerpts || hasFeedbackExcerpt(item,search.excerpts)))
    .map(item=>item.ref))
  let unresolved=false, mismatch=false
  for (const row of rows) {
    assert(feedbackIntent.includes(row.intent) && feedbackApplicability.includes(row.applicability) &&
      feedbackImpact.includes(row.impact) && typeof row.matchesPlan==='boolean' &&
      strings([row.observed,row.intended,row.explanation]) && typeof row.coverage==='string' &&
      strings(row.support) && strings(row.contrary),'Explain feedback intent, applicability and observable behavior.')
    const citations=[...row.support,...row.contrary]
    assert(citations.length<=24 && new Set(citations).size===citations.length && citations.every(ref=>refs.has(ref)),
      'Use distinct verified feedback references.')
    if (['coverage','mixed'].includes(row.intent)) assert(row.coverage.trim(),'Describe the requested coverage separately.')
    const pending=row.intent==='ambiguous' || ['conflicting','clarification'].includes(row.applicability) ||
      row.impact==='unresolved' || !row.support.length || row.contrary.length>0 || search.status!=='candidates'
    if (pending) unresolved=true
    else {
      const resultsDiffer=row.observed.trim()!==row.intended.trim()
      assert(row.intent!=='coverage' || row.impact==='preserve','Coverage alone cannot change public behavior.')
      assert(row.impact!=='change' || (row.applicability==='applicable' && resultsDiffer),
        'A public change needs an applicable request and distinct observable results.')
      if (row.impact==='preserve' && resultsDiffer) mismatch=true
    }
    const prior=approved?.find(item=>item.id===row.id && item.kind===row.kind)
    if (!row.matchesPlan || (approved && (!prior || ['intent','intended','impact'].some(key=>prior[key]!==row[key]) ||
        prior.support.some(ref=>!row.support.includes(ref))))) mismatch=true
  }
  if (unresolved || mismatch) {
    assert(!result.proposals.length && !result.deliveryDetails?.missingOutputPaths?.length &&
      strings(result.questions) && result.questions.length,'Unresolved feedback requires a blocking question before assertions or changes.')
    if (reviewing) assert(result.reviewAssessment?.verdict==='blocked' &&
      result.reviewAssessment.gates.some(gate=>gate.name==='contracts' && gate.status==='fail') &&
      result.findings.some(item=>item.severity==='required'),'Block the review and report the feedback contract discrepancy.')
  }
  return rows
}
export function changedReviewPaths(task) {
  const base = task.reviewProvenance?.mergeBase || task.baseSha
  return [...new Set((git(task.cwd, ['diff', '--name-only', '-z', base, '--']) + '\0' + git(task.cwd, ['ls-files', '--others', '--exclude-standard', '-z'])).split('\0').filter(Boolean))]
}

// Preserve same-run corroboration separately; it is not evidence of a historical fix.
export function separateQualityCorroboration(task, result) {
  if (task.stage !== 'review' || !Array.isArray(result.reviewAssessment?.priorFindings)) return result
  const previous = new Set((task.priorReview?.findings || []).map(item => item.rootCauseKey))
  const quality = task.results?.findLast(item => item.stage === 'quality' && item.baseline === task.baseline)?.result.findings || []
  const corroborated = result.reviewAssessment.priorFindings.filter(item =>
    result.reviewAssessment.priorFindings.filter(entry => entry.rootCauseKey === item.rootCauseKey).length === 1 && !previous.has(item.rootCauseKey) && item.status === 'persists' && item.reason?.trim() && strings(item.evidence) && item.evidence.length &&
    quality.some(finding => finding.rootCauseKey === item.rootCauseKey) && result.findings.some(finding => finding.rootCauseKey === item.rootCauseKey))
  if (!corroborated.length) return result
  const copy = structuredClone(result)
  copy.reviewAssessment.priorFindings = copy.reviewAssessment.priorFindings.filter(item => !corroborated.some(entry => entry.rootCauseKey === item.rootCauseKey))
  copy.qualityCorroboration = corroborated
  return copy
}

export function validatePlanPrecedents(task, result) {
  for (const check of result.planDetails?.patternChecks || []) {
    if (check.precedentPath === null && check.classification === 'boundary_change') continue
    try {
      if (lstatSync(safePath(task.cwd, check.precedentPath)).isFile()) continue
    } catch { /* Return the same actionable error for missing and out-of-scope references. */ }
    throw new Error('Unverified plan precedent for ' + check.path + '. Cite an existing checkout file in precedentPath. If no precedent applies, classify the boundary change and record what you searched.')
  }
}

// Only identical whole-file removals inside one approval unit are redundant.
export function normalizeRepeatedDeletions(result) {
  let changed = false
  const proposals = result.proposals.map(proposal => {
    const removals = new Map()
    const changes = proposal.changes.filter(change => {
      if (change.deleteFile !== true || !/^[a-f0-9]{64}$/.test(change.baseSha256) ||
          Object.keys(change).length !== 3 || !Object.hasOwn(change, 'path')) return true
      if (removals.get(change.path) === change.baseSha256) {
        changed = true
        return false
      }
      removals.set(change.path, change.baseSha256)
      return true
    })
    return changes.length === proposal.changes.length ? proposal : {...proposal, changes}
  })
  return changed ? {...result, proposals} : result
}

export class MissingProposalPathsError extends Error {}

export function validateStageContract(task, result, priorClaims = []) {
  assert(strings(result.questions || []), 'Invalid stage questions.')
  if (task.target === 'read' || ['intake','plan', 'documentation-check', 'quality', 'review', 'understanding'].includes(task.stage) || isCustomReadStage(task, task.stage)) assert(result.proposals.length === 0, 'This read-only stage cannot propose file writes.')
  if (isCustomReadStage(task, task.stage)) {
    assert(typeof result.summary === 'string' && result.summary.trim(), 'Custom skill stage requires a non-empty summary.')
  }
  if (task.stage === 'plan') {
    const plan = result.planDetails
    assert(plan && strings(plan.acceptanceCriteria) && plan.acceptanceCriteria.length && strings(plan.evidence) && plan.evidence.length, 'Planning requires acceptance criteria and source evidence.')
    assert(['risks','stopConditions','assumptions','exclusions'].every(key => strings(plan[key])), 'Planning requires explicit risks, stop conditions and assumptions.')
    assert(plan.rollbackPlan?.trim(), 'Planning requires rollback or a source-backed not-applicable rationale.')
    assert(result.paths.every(path => typeof path === 'string' && !/[?*]/.test(path) && !path.endsWith('/')), 'Plan authority requires exact files, not patterns or directories.')
    const deletionPaths = plan.deletionPaths ?? []
    assert(strings(deletionPaths) && deletionPaths.every(path => result.paths.includes(path)), 'Planned deletions require exact approved paths.')
    assert(Array.isArray(plan.patternChecks) && plan.patternChecks.length === new Set(result.paths).size && result.paths.every(path=>plan.patternChecks.filter(item=>item.path===path).length===1), 'Assess repository patterns for every candidate write path.')
    assert(plan.patternChecks.every(item=>['boundary_change','existing_pattern'].includes(item.classification)&&item.reason?.trim()&&strings(item.evidence)&&item.evidence.length), 'Pattern checks require source-backed applicability and precedents under project policy.')
    assert(Array.isArray(plan.steps) && plan.steps.length, 'Planning requires at least one step.')
    for (const [index,step] of plan.steps.entries()) {
      const label='Plan step '+(index+1)
      assert(typeof step?.description==='string' && step.description.trim(),label+' requires a description.')
      assert(typeof step.validation==='string' && step.validation.trim(),label+' requires validation.')
      assert(strings(step.paths),label+' requires a list of nonempty path strings.')
      const unknown=step.paths.findIndex(path=>!result.paths.includes(path))
      assert(unknown===-1,label+' references a path outside the candidate list at position '+(unknown+1)+'.')
    }
  }
  if (task.stage === 'answer') {
    const answer = result.answerDetails
    assert(answer?.shortAnswer?.trim() && answer.recommendation?.trim() && strings(answer.evidence) && strings(answer.assumptions) && strings(answer.unverified), 'Answers require evidence, assumptions and unverified items.')
    assert(answer.evidence.length || answer.unverified.length, 'An answer without evidence must explicitly remain unverified.')
  }
  if (task.stage === 'draft-pr') assert(result.pullRequest?.title?.trim() && result.pullRequest.body?.trim(), 'PR drafting requires a title and body; it never publishes.')
  if (['execute','remediate','simplify','openapi','documentation','propose'].includes(task.stage) || isCustomWriteStage(task, task.stage)) {
    const delivery = result.deliveryDetails
    assert(delivery && ['completedItems','deviations','remainingWork'].every(key => strings(delivery[key])), 'Delivery must declare completed, deviating and remaining work.')
  }
  if (task.target === 'workspace' && result.proposals?.length) {
    const deletions = task.plan?.details?.deletionPaths || []
    for (const { changes } of result.proposals) {
      for (const change of changes) {
        if (typeof change.content === 'string' && !change.content.trim()) {
          throw new Error('An empty file is not an implementation proposal: ' + change.path)
        }
        if (change.deleteFile === true) assert(deletions.includes(change.path), 'Whole-file deletion is outside the approved plan: ' + change.path)
      }
    }
  }
  if ((['execute', 'remediate', 'openapi'].includes(task.stage) || isCustomWriteStage(task, task.stage)) && (result.proposals?.length || priorClaims.length)) {
    const paths = result.proposals.flatMap(proposal => proposal.changes.map(change => change.path))
    const delivered = new Set(paths)
    const missing = new Set(result.deliveryDetails.missingOutputPaths || [])
    const omitted = [...new Set([...priorClaims, ...result.paths])].filter(path => !delivered.has(path) && !missing.has(path))
    if (omitted.length) {
      const repeated = [...delivered].filter(path => paths.indexOf(path) !== paths.lastIndexOf(path))
      throw new MissingProposalPathsError('Claimed file changes missing from proposal output: ' + omitted.join(', ') +
        (repeated.length ? '. Repeated proposal paths: ' + repeated.join(', ') : ''))
    }
    assert(!result.proposals.some(proposal => proposal.changes.some(change => change.content === null)), 'Model deletions require deleteFile and the original file hash.')
  }
  const owners = new Set()
  for (const proposal of result.proposals || []) for (const change of proposal.changes) {
    if (owners.has(change.path)) throw new MissingProposalPathsError('Overlapping proposals for '+change.path+'. Group dependent edits in a single change for this path.')
    owners.add(change.path)
  }
  if (!['quality','review'].includes(task.stage)) return
  const review = result.reviewAssessment
  assert(review && review.reviewedBaseline === task.baseline, 'Review assessment must match the current baseline.')
  assert(['approved','approved_with_conditions','blocked'].includes(review.verdict) && ['pass','partial','fail'].includes(review.objectiveGate) && strings(review.remainingChecks), 'Invalid review verdict or objective gate.')
  assert(Array.isArray(review.gates) && review.gates.length === reviewGates.length && reviewGates.every(name => review.gates.filter(gate => gate.name === name).length === 1), 'Report every review gate exactly once.')
  for (const gate of review.gates) assert(['pass','fail','pending','not_applicable'].includes(gate.status) && gate.reason?.trim() && strings(gate.evidence) && (gate.status !== 'pass' || gate.evidence.length), 'Review gates require explicit reasoning and evidence for passing claims.')
  assert(Array.isArray(review.coverage) && review.coverage.every(item => item.path?.trim() && item.behavior?.trim() && strings(item.evidence) && strings(item.gaps) && (item.evidence.length || item.gaps.length)), 'Review coverage needs behavior and evidence or gaps.')
  const covered = new Set(review.coverage.map(item => item.path))
  const missing = changedReviewPaths(task).filter(path => !covered.has(path))
  assert(!missing.length, 'Review coverage must account for every changed file. Missing: ' + missing.join(', '))
  assert(review.objectiveGate !== 'partial' || review.remainingChecks.length, 'Incomplete static inspection requires exact remaining checks.')
  assert(!review.remainingChecks.length || review.objectiveGate === 'partial', 'Unread static checks cannot be marked complete.')
  for (const finding of result.findings) {
    if (task.causalReview) {
      const accepted = [...(task.inheritedFindingDecisions||[]),...(task.findingDecisions||[])].some(decision=>
        ['accept','out_of_scope','false_positive'].includes(decision.decision) && decision.rootCauses?.includes(finding.rootCauseKey))
      if (accepted && finding.disposition==='must_fix_in_scope') assert(finding.reopeningEvidence?.trim(), 'Reopening an accepted finding requires new evidence.')
      const deliveryDecision = [...(task.inheritedFindingDecisions || []), ...(task.findingDecisions || [])]
        .findLast(decision => decision.effect && decision.rootCauses?.includes(finding.rootCauseKey))
      if (deliveryDecision && (finding.severity === 'required' || finding.disposition === 'requires_human_decision')) {
        assert(finding.reopeningEvidence?.trim(), 'Provide new evidence to reopen the operator delivery decision.')
      }
      const a=finding.attribution
      assert(a && ['introduced','amplified','preexisting','uncertain'].includes(a.kind) &&
        strings([a.baseEvidence,a.headEvidence,a.explanation]), 'Compare base and head evidence for every finding.')
      if (a.kind==='preexisting') assert(finding.severity==='optional' && finding.disposition==='optional','Existing debt cannot require a PR correction.')
      if (a.kind==='uncertain') assert(finding.disposition!=='must_fix_in_scope','An uncertain attribution cannot require a PR correction.')
    }
    assert(['high','medium','low'].includes(finding.priority) && ['must_fix_in_scope','requires_human_decision','external_evidence','optional'].includes(finding.disposition) && finding.category?.trim(), 'Separate finding priority, disposition and category.')
    assert(finding.disposition !== 'external_evidence' || finding.severity === 'validation_gap', 'External evidence is a validation gap, not a confirmed defect.')
    assert(finding.disposition !== 'must_fix_in_scope' || finding.severity === 'required', 'Required corrections cannot be optional.')
  }
  if(task.causalReview && result.findings.length && result.findings.every(f=>f.attribution.kind==='preexisting') &&
      !result.questions?.length && !result.validationGaps?.length && !review.remainingChecks.length) {
    assert(review.verdict!=='blocked' && review.objectiveGate!=='fail','Technical debt alone cannot block the PR. Document independent PR risks separately.')
  }
  assert(review.verdict !== 'approved' || (review.objectiveGate === 'pass' && !review.gates.some(gate => ['fail','pending'].includes(gate.status)) && !result.findings.some(finding => finding.severity !== 'optional') && !result.questions?.length && !result.validationGaps?.length), 'Unconditional approval conflicts with unresolved evidence or findings.')
  assert(!review.gates.some(gate => gate.status === 'fail') || review.verdict === 'blocked', 'A failed safety or contract gate blocks the recommendation.')
  assert(!result.findings.some(finding => ['must_fix_in_scope','requires_human_decision'].includes(finding.disposition)) || review.verdict === 'blocked', 'Unresolved defects or decisions block the merge recommendation.')
  assert(review.objectiveGate !== 'partial' || review.verdict === 'blocked', 'Incomplete static review cannot recommend approval.')
  assert(review.objectiveGate !== 'fail' || review.verdict === 'blocked', 'A failed objective gate must block the recommendation.')
  assert(Array.isArray(review.priorFindings), 'Review must assess previous findings explicitly.')
  assert(review.priorFindings.length === (task.priorReview?.findings || []).length, 'Re-review must account for each prior root cause without invented entries.')
  for (const previous of task.priorReview?.findings || []) {
    const entries = review.priorFindings.filter(item => item.rootCauseKey === previous.rootCauseKey)
    assert(entries.length === 1, 'Re-review must account for each prior root cause.')
    const item = entries[0]
    assert(['fixed','persists','partial','not_verified'].includes(item.status) && item.reason?.trim() && strings(item.evidence) && (item.status === 'not_verified' || item.evidence.length), 'Prior finding resolution requires current evidence.')
    assert(item.status !== 'fixed' || !result.findings.some(finding => finding.rootCauseKey === item.rootCauseKey), 'A fixed root cause cannot also remain a current finding.')
    assert(item.status !== 'not_verified' || review.verdict !== 'approved', 'Unverified prior findings cannot receive unconditional approval.')
  }
}
