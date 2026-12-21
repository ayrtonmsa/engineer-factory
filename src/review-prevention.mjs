import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { assert, digest, git, safePath, workspaceDigest } from './files.mjs'
import { replayEvents } from './activity-replay.mjs'
import { resolveActivityLimits } from './activity-summary.mjs'
import { defaultStageSkills, snapshot } from './projects.mjs'
import { assertProposalPath } from './proposals.mjs'
import { reviewPolicy } from './project-pattern-review.mjs'
import { skillPath, skillRootPrefixes } from './skill-paths.mjs'
import { secret } from './workspace-context.mjs'

const reviews = ['quality', 'review']
const finished = ['ready_for_manual_review', 'completed']
const reviewFailures = new Set(['failed', 'interrupted', 'interrupted_on_restart', 'invalid_review_output', 'review_incomplete', 'review_response_retry'])
const advancedEvents = new Set(['stage_finished', 'proposal_decided', 'findings_triaged', 'findings_decided', 'split_declined'])
const dispositions = new Set(['remediate', 'accept', 'out_of_scope', 'false_positive', 'future_debt', 'before_merge'])
const findingKinds = new Set(['must_fix_in_scope', 'requires_human_decision', 'external_evidence', 'optional'])
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const pageSize = 4

function relativePath(path) {
  return typeof path === 'string' && /^(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]{1,160}$/.test(path) &&
    path.length <= 240 && !path.split('/').some(part => ['.', '..'].includes(part)) && !secret.test(path)
}

export function recordPreventionStage(task, advance = false) {
  if (task.target !== 'workspace' || task.preventionFollowup || !task.preventionProtocol) return
  const record = task.results.at(-1)
  if (!record || record.stage !== task.stage) return
  if (advance && task.stage === 'execute' && task.plan?.digest && task.plan.approval?.digest === task.plan.digest) {
    record.prevention = { round: task.remediationRounds, advanced: true }
  }
  if (reviews.includes(task.stage)) {
    if (!advance) record.prevention = { round: task.remediationRounds, advanced: false }
    else if (record.prevention && record.baseline === task.baseline) record.prevention.advanced = true
  }
}

function historicalStages(task, events, baseline) {
  const handoff = events.findLastIndex(event => finished.includes(event.frame?.status) &&
    event.frame.stage === 'done' && event.frame.projectId === task.projectId && event.frame.baseline === baseline)
  if (handoff < 0 || !replayEvents(task.id, events).integrity.intact) return []
  let index = -1
  let current = null
  let round = 0
  const rows = new Set()
  for (const event of events.slice(0, handoff + 1)) {
    if (event.type === 'stage_output_recorded' || event.type === 'validation_failed') {
      const record = task.results[++index]
      const stage = event.type === 'validation_failed' ? 'validation.failure' : event.data?.stage
      if (!record || !event.frame || record.stage !== stage || record.baseline !== event.frame.baseline) return []
      current = stage === 'validation.failure' ? null : { record, index, round: round || null, advanced: false, attempt: event.frame.attempts }
    }
    if (event.type === 'remediation_route') round++
    if (!current || !event.frame || event.frame.attempts !== current.attempt) continue
    if (event.type === 'stage_finished' && event.frame.status === 'awaiting_findings_decision' &&
        reviews.includes(current.record.stage)) rows.add(current)
    if (event.type === 'finding_scope_approved' || (event.type === 'findings_decided' &&
        (event.data?.decision === 'remediate' || event.frame.stage === 'remediate'))) {
      current = null
      continue
    }
    if (advancedEvents.has(event.type) && event.frame.stage !== current.record.stage &&
        (event.frame.status === 'queued' || finished.includes(event.frame.status)) &&
        (current.record.stage !== 'execute' || event.frame.approvedPlan)) {
      current.advanced = true
      rows.add(current)
      current = null
    }
  }
  return [...rows]
}

function completeReview(record, baseline) {
  const assessment = record?.result?.reviewAssessment
  return record?.baseline === baseline && assessment?.reviewedBaseline === baseline &&
    ['approved', 'approved_with_conditions'].includes(assessment.verdict) && assessment.objectiveGate === 'pass' &&
    assessment.remainingChecks?.length === 0 && assessment.coverage?.every(row => row.evidence.length) &&
    assessment.gates?.length === 7 && assessment.gates.every(gate => gate.status !== 'fail')
}

function findingPaths(finding) {
  if (!Array.isArray(finding.repairPaths)) return []
  return [...new Set(finding.repairPaths)].sort().filter(path => {
    if (!relativePath(path)) return false
    try { assertProposalPath({}, 'workspace', path, [path]); return true } catch { return false }
  })
}

function disposition(task, findings, baseline) {
  if (findings.some(finding => finding.severity === 'optional' || finding.disposition === 'optional')) return 'optional'
  const decisions = new Set((task.findingDecisions || [])
    .filter(row => row.baseline === baseline && findings.some(finding => row.ids?.includes(finding.id)))
    .map(row => dispositions.has(row.effect || row.decision) ? row.effect || row.decision : 'untriaged'))
  return decisions.size > 1 ? 'conflicting' : [...decisions][0] || 'untriaged'
}

function guidanceReference(frozen, findings, paths) {
  for (const citation of findings.flatMap(finding => (finding.evidence || []).slice(0, 24))) {
    const match = typeof citation === 'string' && citation.match(/^([^:]+):([1-9][0-9]{0,5})$/)
    if (!match || !relativePath(match[1]) || !/\.md$/i.test(match[1])) continue
    const file = frozen.files.find(file => file.path === match[1])
    const line = file?.content.split('\n')[Number(match[2]) - 1]
    if (line && paths.some(path => line.includes(path))) return { path: file.path, line: Number(match[2]), digest: file.digest }
  }
  return null
}

function signature(finding) {
  return digest([findingPaths(finding), finding.category, finding.remediationSkill, finding.disposition, finding.severity])
}

function observations(task, stages, frozen) {
  const causes = new Map()
  for (const { record, index, round } of stages) {
    if (!reviews.includes(record.stage)) continue
    const byCause = Map.groupBy((record.result.findings || []).filter(item => typeof item.rootCauseKey === 'string' && item.rootCauseKey.trim()),
      item => digest(item.rootCauseKey))
    for (const [cause, findings] of byCause) {
      const first = findings[0]
      const paths = [...new Set(findings.flatMap(findingPaths))].sort()
      const previous = causes.get(cause) || { cause, paths: new Set(), entries: [], signatures: new Set(), guidance: null }
      for (const path of paths) previous.paths.add(path)
      for (const finding of findings) previous.signatures.add(signature(finding))
      const verdict = record.result.reviewAssessment?.verdict
      previous.entries.push({
        stage: record.stage, resultIndex: index, round, baseline: hash(record.baseline) ? record.baseline : null,
        verdict: ['approved', 'approved_with_conditions', 'blocked'].includes(verdict) ? verdict : null,
        findingIds: [...new Set(findings.map(item => item.id).filter(hash))].slice(0, 8),
        references: [...new Set(findings.flatMap(item => [item.location, ...(item.evidence || []).slice(0, 8)]))]
          .filter(ref => typeof ref === 'string' && paths.some(path => ref.startsWith(path + ':')) &&
            /^[^:]+:[1-9][0-9]{0,5}$/.test(ref)).slice(0, 4),
        disposition: disposition(task, findings, record.baseline),
        reviewDisposition: findingKinds.has(first.disposition) ? first.disposition : 'untriaged',
      })
      previous.guidance ||= guidanceReference(frozen, findings, paths)
      causes.set(cause, previous)
    }
  }
  return [...causes.values()].filter(item => item.entries.length > 1).map(item => {
    const divergent = item.signatures.size > 1
    const [fingerprint] = item.signatures
    // Preserve existing recommendation identities for consistent groups.
    const id = divergent ? item.cause : digest([item.cause, fingerprint])
    const conflict = divergent || item.paths.size === 0
    const selectable = !conflict && item.entries.every(row => row.disposition === 'remediate' && row.reviewDisposition === 'must_fix_in_scope')
    const actions = {
      documentation: item.guidance ? 'reference_existing_check' : 'document_execution_check',
      skill: 'add_execute_checkpoint', validation: 'add_regression_validation',
    }
    return { id, count: item.entries.length, paths: [...item.paths].sort().slice(0, 8), conflict, guidance: item.guidance,
      classification: item.guidance ? 'documented' : 'possible_guidance_gap', occurrences: item.entries.slice(0, 16),
      omittedOccurrences: Math.max(0, item.entries.length - 16),
      recommendations: Object.entries(actions).map(([kind, action]) => ({ id: digest([id, kind]), kind, action, selectable })),
    }
  }).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}

function preventionHandoff(task) {
  return task.target === 'workspace' && !task.preventionFollowup && task.stage === 'done' && finished.includes(task.status)
}

export function currentPreventionSummary(task, baseline = task.finalDigest || task.prevention?.baseline) {
  return preventionHandoff(task) && task.prevention && task.prevention.baseline === baseline ? task.prevention : null
}

export function preventionReport(store, task, { baseline = task.finalDigest || task.prevention?.baseline, live = false } = {}) {
  if (!preventionHandoff(task) || !hash(baseline)) return null
  const events = store.events(task.id)
  const stages = task.preventionProtocol === 1
    ? task.results.flatMap((record, index) => record.prevention ? [{ record, index, ...record.prevention }] : [])
    : historicalStages(task, events, baseline)
  const execution = stages.find(row => row.record.stage === 'execute' && row.advanced)
  if (!execution || !reviews.every(stage => {
    const row = stages.findLast(item => item.record.stage === stage)
    return row?.advanced && row.index > execution.index && completeReview(row.record, baseline)
  })) return null
  let frozen
  try { frozen = store.get('snapshots', task.snapshotId) }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
  const handoff = live ? -1 : events.findLastIndex(event => finished.includes(event.frame?.status) &&
    event.frame.stage === 'done' && event.frame.baseline === baseline)
  const failedEvents = (handoff < 0 ? events : events.slice(0, handoff)).filter(event => reviewFailures.has(event.type) &&
    reviews.includes(event.frame?.stage) && identifier(event.id))
  const byAttempt = Map.groupBy(failedEvents, event => event.frame.stage + ':' + event.frame.attempts)
  const failures = [...byAttempt.values()].map(group => ({
    stage: group[0].frame.stage, attempt: group[0].frame.attempts,
    evidence: group.slice(0, 8).map(({ id, type }) => ({ id, kind: type })),
  }))
  const orchestration = failedEvents.filter(item => item.type === 'review_response_retry').slice(0, 8)
  const packet = {
    version: 1, id: task.id, projectId: task.projectId, baseline, instructionDigest: frozen.digest,
    history: task.preventionProtocol ? 'recorded_transitions' : 'verified_historical_transitions',
    causes: observations(task, stages, frozen), failures,
    orchestration: orchestration.length
      ? { action: 'inspect_review_output_retries', evidence: orchestration.map(item => item.id) } : null,
  }
  const evidence = stages.map(({ record, index, advanced, round }) => [index, digest(record.result), advanced, round])
  return { ...packet, digest: digest([packet, evidence]) }
}

export function preventionSummary(report) {
  return report && { digest: report.digest, baseline: report.baseline, recurrenceCount: report.causes.length, failedAttempts: report.failures.length }
}

function readArgs(input, allowed) {
  assert(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(key => allowed.includes(key)) && identifier(input.projectId), 'Invalid prevention request.')
  assert(input.id === undefined || identifier(input.id), 'Invalid prevention activity.')
  assert(input.offset === undefined || Number.isSafeInteger(input.offset) && input.offset >= 0, 'Invalid prevention page.')
}

function reviewDestination(project, frozen, kinds, requested = {}) {
  assert(requested && typeof requested === 'object' && !Array.isArray(requested) &&
    Object.keys(requested).every(kind => kinds.has(kind) && relativePath(requested[kind])), 'Invalid prevention destinations.')
  const paths = new Set()
  for (const kind of kinds) {
    const fallback = kind === 'documentation' ? project.entryInstruction : kind === 'skill'
      ? skillPath(frozen.files, project.skills?.execute || defaultStageSkills.execute) : 'scripts/validate-review-prevention.mjs'
    const path = requested[kind] || fallback
    assert(relativePath(path), 'No supported destination for this recommendation.')
    assertProposalPath(project, 'workspace', path, [path])
    if (kind === 'validation') {
      assert(/^scripts\/validate-[a-z0-9-]+\.mjs$/.test(path), 'Select a validation script under scripts/.')
    } else {
      const supported = kind === 'skill'
        ? skillRootPrefixes.some(prefix => path.startsWith(prefix) && /^[a-z0-9-]+\/SKILL\.md$/.test(path.slice(prefix.length)))
        : (path === project.entryInstruction && !path.startsWith('.github/') && /\.md$/i.test(path)) || /^docs\/[A-Za-z0-9_./-]+\.md$/.test(path)
      assert(supported, 'Select a supported instruction document or execution skill.')
      assertProposalPath(project, 'instructions', path, [path])
      assert(requested[kind] || frozen.files.some(file => file.path === path && file.content.trim()),
        'The configured instruction destination is missing: ' + path)
    }
    paths.add(path)
  }
  return [...paths].sort()
}

function destinationIdentity(project, base, frozen, paths, instructions) {
  return paths.map(path => {
    const ancestors = path.split('/').slice(0, -1)
    for (let i = 0; i < ancestors.length; i++) {
      const parent = ancestors.slice(0, i + 1).join('/')
      const tree = git(project.repository, ['ls-tree', base, '--', parent])
      assert(!tree || /^040000 tree /.test(tree), 'Prevention destination has an incompatible parent.')
    }
    const entry = git(project.repository, ['ls-tree', base, '--', path])
    assert(!entry || /^100(?:644|755) blob /.test(entry), 'Prevention destination must be ordinary source.')
    const blob = entry ? entry.split(/\s+/)[2] : null
    if (instructions) {
      const file = frozen.files.find(item => item.path === path)
      assert(Boolean(blob) === Boolean(file), 'The configured instruction differs from the isolated revision.')
      if (file) {
        // The Git helper trims trailing whitespace. Compare its blob identity with the exact frozen bytes.
        const bytes = Buffer.from(file.content, 'utf8')
        const format = git(project.repository, ['rev-parse', '--show-object-format'])
        const object = createHash(format).update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
        assert(blob === object, 'The configured instruction bytes differ from the isolated revision.')
      }
      if (!frozen.ref) {
        const absolute = safePath(project.instructionsRoot, path)
        const stat = lstatSync(absolute, { throwIfNoEntry: false })
        assert(file ? stat?.isFile() && digest(readFileSync(absolute)) === file.digest : !stat, 'The configured folder changed.')
      }
    }
    return { path, blob }
  })
}

export function assertPreventionPlan(task, paths, reservations, deletions) {
  if (!task.preventionFollowup) return
  const approved = task.preventionFollowup.paths
  assert(paths.length === approved.length && approved.every(path => paths.includes(path)) &&
    !reservations?.length && !deletions?.length, 'Plan the exact prevention destinations without deletions or artifact reservations.')
}

export function preventionCommands({ store, workflows, completedReceiptFor, unavailableCheckout }, name, input) {
  const list = name === 'task.prevention-list'
  const read = name === 'task.prevention-report'
  const prepare = name === 'task.prevention-followup-prepare'
  readArgs(input, ['projectId', 'id', ...(list ? ['offset'] : read ? ['offset', 'digest'] :
    ['recommendationIds', 'destinationPaths', ...(prepare ? ['digest', 'confirm', 'note'] : [])])])
  const project = store.get('projects', input.projectId)
  const reportFor = task => preventionReport(store, task, {
    baseline: completedReceiptFor(task)?.baseline || task.finalDigest || task.prevention?.baseline,
  })
  const source = input.id === undefined ? null : store.get('tasks', input.id)
  assert(!source || source.projectId === project.id, 'Select an activity in this project.')
  if (list) {
    const offset = input.offset || 0
    const rows = source ? [source] : store.taskRows().filter(row => row.projectId === project.id && finished.includes(row.status))
    const batch = rows.slice(offset, offset + 50)
    const activities = batch.flatMap(row => {
      const task = source || store.get('tasks', row.id)
      const report = reportFor(task)
      return report ? [{ id: task.id, ...preventionSummary(report) }] : []
    })
    return { projectId: project.id, activities, nextOffset: offset + batch.length < rows.length ? offset + batch.length : null }
  }
  assert(source, 'Select a prevention source activity.')
  const report = reportFor(source)
  if (read) {
    const offset = input.offset || 0
    assert(!offset || report?.digest === input.digest, 'The prevention report changed. Read it from the start.')
    if (!report) return { id: source.id, projectId: project.id, report: null, reason: 'completion_unverified' }
    const { causes, failures, ...header } = report
    const end = offset + pageSize
    return { id: source.id, projectId: project.id, report: { ...header, causes: causes.slice(offset, end), failures: failures.slice(offset, end),
      recurrenceCount: causes.length, failedAttempts: failures.length,
      nextOffset: end < Math.max(causes.length, failures.length) ? end : null,
    } }
  }
  assert(report, 'The source activity lacks verified completion evidence.')
  const receipt = completedReceiptFor(source)
  if (!unavailableCheckout(source)) assert(workspaceDigest(source.cwd) === (receipt ? source.baseline : report.baseline),
    'The reviewed source workspace changed.')
  const ids = input.recommendationIds
  assert(Array.isArray(ids) && ids.length > 0 && ids.length <= 20 && ids.every(hash) &&
    new Set(ids).size === ids.length, 'Select distinct prevention recommendations.')
  const selection = report.causes.flatMap(cause => cause.recommendations.filter(item => item.selectable && ids.includes(item.id))
    .map(({ id, kind, action }) => ({ id, kind, action, cause: cause.id, paths: cause.paths,
      occurrences: cause.occurrences.slice(0, 4).map(({ stage, resultIndex, references }) => ({ stage, resultIndex, references })) })))
  assert(selection.length === ids.length, 'A selected recommendation is unavailable or has not been triaged for correction.')
  const kinds = new Set(selection.map(item => item.kind))
  const instructions = !kinds.has('validation')
  assert(instructions || kinds.size === 1, 'Prepare instruction and validation destinations separately.')
  const frozen = snapshot({ ...project, includeInstructionReferences: true })
  assert(!frozen.agentHooks && !reviewPolicy(frozen.files).verifier, 'The prevention draft cannot run project hooks or a review verifier.')
  for (const stage of ['plan', 'execute', 'simplify', 'quality', 'review', 'understanding']) {
    const binding = project.skills?.[stage] || (project.setup || ['simplify', 'understanding'].includes(stage) ? defaultStageSkills[stage] : null)
    if (binding) {
      const path = skillPath(frozen.files, binding)
      assert(frozen.files.some(file => file.path === path && file.content.trim()), 'Required prevention draft skill is missing: ' + path)
    }
  }
  const paths = reviewDestination(project, frozen, kinds, input.destinationPaths)
  if (instructions && !frozen.ref) assert(project.instructionsRoot === project.repository,
    'The configured instruction folder has no matching isolated checkout.')
  const revision = instructions ? (project.instructionsRoot === project.repository && frozen.ref || frozen.revision)
    : project.baseBranch || 'develop'
  assert(revision, 'The configured instruction source has no local Git revision.')
  const request = { projectId: project.id, profile: 'feature', baseOrigin: 'local', revision,
    autoConduct: false, lintBeforeReview: false, testBeforeReview: false, splitPolicy: false }
  const base = workflows.implementationBase(request)
  assert(!instructions || base.headSha === frozen.revision, 'The configured instruction revision moved.')
  const files = destinationIdentity(project, base.headSha, frozen, paths, instructions)
  const { limits, digest: limitDigest, overrides } = resolveActivityLimits(store, { projectId: project.id, profile: 'feature' })
  const body = {
    id: source.id, projectId: project.id, reportDigest: report.digest, recommendationIds: [...ids].sort(),
    base: { revision: base.headSha, expectedBranch: base.expectedBranch,
      ...(instructions && { instructionRef: frozen.ref }), conflicts: base.conflicts },
    destination: instructions ? 'instructions' : 'validation', paths, files, instructionDigest: frozen.digest, limits,
  }
  const configuration = digest([project, frozen.source, frozen.ref, frozen.revision, base.digest])
  const preview = { ...body, digest: digest([body, configuration]) }
  if (!prepare) return preview
  assert(input.confirm === true && typeof input.note === 'string' && input.note.trim() && input.note.length <= 4000 && !secret.test(input.note) &&
    preview.digest === input.digest, 'Confirm the current prevention preview and record a reason.')
  // No await separates the fresh check, lookup and draft creation in the single-writer service.
  const draftId = digest(['prevention-followup', preview.digest]).slice(0, 32)
  if (store.taskRows().some(row => row.id === draftId)) {
    const existing = store.get('tasks', draftId)
    assert(existing.projectId === project.id && existing.preventionFollowup?.previewDigest === preview.digest,
      'The existing prevention draft has a different origin.')
    return { id: existing.id, projectId: project.id, sourceId: source.id, status: existing.status }
  }
  const link = { sourceId: source.id, reportDigest: report.digest, previewDigest: preview.digest,
    paths, instructionDigest: frozen.digest, instructionRevision: frozen.revision, destination: body.destination,
    selection, approval: { actor: 'local_operator', note: input.note.trim() } }
  const task = workflows.create({ ...request, baseChoiceDigest: base.digest, baseOverrideNote: input.note,
     limits, limitSelection: { digest: limitDigest, overrides },
    title: 'Review prevention follow-up', goal: 'Prepare the selected review prevention changes. Verify the original review references, confirm the current guidance and propose only the displayed destinations.' },
  draftId, null, null, link)
  return { id: task.id, projectId: project.id, sourceId: source.id, status: task.status }
}
