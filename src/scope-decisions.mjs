import { posix } from 'node:path'
import { lstatSync, readFileSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { assert, digest, git, now, safePath, workspaceDigest } from './files.mjs'
import { assertProposalPath } from './proposals.mjs'
import { documentationSkill, findingOwner, omittedDocumentationPaths } from './documentation.mjs'

function approvedPlan(task) {
  const { approval, digest: recorded, ...plan } = task.plan || {}
  assert(recorded && approval?.digest === recorded && digest(plan) === recorded, 'Review the current approved plan.')
  return structuredClone(plan)
}

function candidate(task, path) {
  assert(typeof path === 'string' && posix.normalize(path) === path && !path.endsWith('/') && path !== '.', 'Select a canonical file path.')
  const absolute = safePath(task.cwd, path)
  assertProposalPath(task.project, 'workspace', path, [path])
  assert(!task.splitOwnedPaths || task.splitOwnedPaths.includes(path), 'Path is outside this split.')
  assert(!task.preventionFollowup || task.preventionFollowup.paths.includes(path), 'Path is outside the confirmed prevention destinations.')
  return absolute
}

function amend(task, plan, preview, note) {
  assert(note?.trim(), 'Record the scope decision.')
  task.planRevisions ||= []
  task.planRevisions.push({ plan:task.plan, amendmentDigest:preview.digest, note, at:now() })
  const planDigest = digest(plan)
  task.plan = { ...plan, digest:planDigest, approval:{ digest:planDigest, amendmentDigest:preview.digest, actor:'local_operator', at:now(), note } }
}

export function findingBatches(task, preview) {
  return Object.entries(preview.routes).filter(([,items]) => items.length).map(([stage,items]) => ({
    stage, paths:[...new Set(items.map(item => item.path))],
    findings:task.results.at(-1).result.findings.filter(f => items.some(item => item.id === f.id)),
  }))
}

export function startFindingBatches(task, preview, batches, note) {
  assert(batches.length && task.remediationRounds < task.limits.maxRemediationRounds, 'Increase the remediation limit before continuing.')
  task.findingBatches = batches
  task.remediationSkill = null
  task.pendingDocumentationRemediation = null
  task.reviewDelta = { fromBaseline:task.baseline, paths:[], proposalIds:[] }
  task.documentationOnlyRemediation = batches.every(batch => batch.stage !== 'remediate') && !task.hookRecovery
  task.remediationRounds++
  task.findingDecisions ||= []
  task.findingDecisions.push({ids:preview.ids,paths:[...new Set(batches.flatMap(batch=>batch.paths))],rootCauses:[...new Set(batches.flatMap(batch => batch.findings.map(f => f.rootCauseKey)))],decision:'remediate',note,baseline:task.baseline,at:now()})
  task.stage = batches[0].stage
  task.selectedFindings = batches[0].findings
  task.status = 'queued'
}

export class ScopeDecisions {
  constructor(store, workflows, recovery) {
    this.store = store
    this.workflows = workflows
    this.recovery = recovery
  }

  paused(taskId, status) {
    const task = this.recovery.paused(taskId)
    assert(task.target === 'workspace' && task.status === status, 'Select the current paused implementation decision.')
    this.workflows.assertRuntime(task)
    this.workflows.projects.assertWorkspace(task.projectId, task.workspaceId)
    return task
  }

  artifactPreview(input) {
    const task = this.paused(input.taskId, 'awaiting_artifacts')
    const plan = approvedPlan(task)
    const { reservedPath, path, provenance, reference } = input
    assert(provenance?.trim() && reference?.trim(), 'Provide generator provenance and evidence.')
    assert(plan.externalArtifacts?.some(item => item.path === reservedPath) && !task.externalArtifacts?.some(item => item.path === reservedPath), 'Select an outstanding artifact reservation.')
    const absolute = candidate(task, path)
    if (reservedPath !== path) {
      assert(!plan.paths.includes(path) && !lstatSync(candidate(task, reservedPath), {throwIfNoEntry:false}), 'The generated path collides with an approved or existing file.')
    }
    assert(!git(task.cwd,['ls-tree','-z','HEAD','--',':(literal)' + path]), 'A generated path must be new to this checkout.')
    assert(git(task.cwd, ['ls-files','--others','--exclude-standard','-z','--',':(literal)' + path]) === path + '\0', 'Select a new, untracked generated file.')
    assert(workspaceDigest(task.cwd, [path]) === task.baseline, 'Other workspace changes require reconciliation.')
    const stat = lstatSync(absolute)
    assert(stat.isFile() && stat.size > 0 && stat.size <= 1024 * 1024, 'Select a bounded generated text file.')
    const bytes = readFileSync(absolute)
    const content = bytes.toString('utf8')
    assert(isUtf8(bytes) && !content.includes('\0') && !/-----BEGIN .*PRIVATE KEY-----|sk-[A-Za-z0-9_-]{16,}/.test(content), 'Unsupported generated artifact.')
    const preview = { taskId:task.id, priorDigest:task.plan.digest, baseline:task.baseline, reservedPath, path, content, sourceDigest:digest(bytes), provenance, reference }
    return { ...preview, digest:digest(preview) }
  }

  approveArtifact(input) {
    const task = this.paused(input.taskId, 'awaiting_artifacts')
    const release = this.workflows.resourceLock(task.cwd)
    try {
      const preview = this.artifactPreview(input)
      assert(input.digest === preview.digest, 'Generated artifact or scope changed.')
      const plan = approvedPlan(task)
      const replace = path => path === preview.reservedPath ? preview.path : path
      plan.paths = plan.paths.map(replace)
      plan.externalArtifacts = plan.externalArtifacts.map(item => ({ ...item, path:replace(item.path) }))
      // Keep the original plan steps and their evidence in planRevisions.
      if (plan.details) {
        for (const step of plan.details.steps || []) step.paths = step.paths.map(replace)
        for (const item of plan.details.patternChecks || []) item.path = replace(item.path)
      }
      for (const kind of ['openApi','other']) {
        if (plan.documentation?.[kind]) plan.documentation[kind].paths = plan.documentation[kind].paths.map(replace)
      }
      if (plan.details?.deletionPaths) plan.details.deletionPaths = plan.details.deletionPaths.map(replace)
      const baseline = workspaceDigest(task.cwd)
      assert(workspaceDigest(task.cwd, [preview.path]) === task.baseline && digest(readFileSync(candidate(task,preview.path))) === preview.sourceDigest, 'Generated artifact changed during approval.')
      plan.baseline = baseline
      amend(task, plan, preview, input.note)
      const record = { id:preview.digest, digest:preview.digest, taskId:task.id, path:preview.path, reservedPath:preview.reservedPath, sourceDigest:preview.sourceDigest, currentDigest:preview.sourceDigest, provenance:preview.provenance, reference:preview.reference, baseline:task.baseline, approval:task.plan.approval, at:now(), status:'applied' }
      this.store.put('artifacts', record)
      task.externalArtifacts = [...(task.externalArtifacts || []), record]
      task.baseline = baseline
      if (plan.externalArtifacts.every(item => task.externalArtifacts.some(record => record.path === item.path && record.status === 'applied'))) task.status = 'draft'
      this.workflows.save(task, 'artifact_imported', {artifactId:record.id, reservedPath:preview.reservedPath, path:preview.path})
      return task
    } finally { release() }
  }

  findingPreview(input) {
    const task = this.paused(input.taskId, 'awaiting_findings_decision')
    return ScopeDecisions.previewFor(this.store, task, input)
  }

  static previewFor(store, task, input) {
    const plan = approvedPlan(task)
    assert(['quality','review'].includes(task.stage) && workspaceDigest(task.cwd) === task.baseline, 'Select findings from the current review.')
    const record = task.results.at(-1)
    assert(record?.stage === task.stage && record.baseline === task.baseline, 'Review baseline changed.')
    assert(Array.isArray(input.ids) && input.ids.length, 'Select findings.')
    const findings = record.result.findings.filter(item => input.ids.includes(item.id))
    assert(input.ids.every(id => typeof id === 'string' && id && findings.some(item => item.id === id)) &&
      record.result.findings.every(item => !findings.some(f => f.rootCauseKey && f.rootCauseKey === item.rootCauseKey) || input.ids.includes(item.id)), 'Select complete finding clusters.')
    const disposed = (task.findingDecisions || []).filter(item => item.baseline === task.baseline && item.decision !== 'remediate')
    assert(!disposed.some(item => item.ids.some(id => input.ids.includes(id))), 'A selected finding has already been decided.')
    const omitted = omittedDocumentationPaths(task)
    const routes = { remediate:[], openapi:[], documentation:[] }
    const owners = new Map()
    for (const finding of findings) {
      assert(finding.repairPaths?.length, 'Finding requires exact repair paths.')
      for (const path of finding.repairPaths) {
        candidate(task,path)
        assert(!omitted.has(path), 'The current documentation decision omits this path.')
        assert(!plan.externalArtifacts?.some(item => item.path === path), 'Use the generated artifact procedure.')
        const route = findingOwner(plan, finding, path)
        assert(!owners.has(path) || owners.get(path) === route, 'Conflicting path ownership.')
        owners.set(path, route)
        if (!routes[route].some(item => item.id === finding.id && item.path === path)) routes[route].push({id:finding.id, title:finding.title, path})
      }
    }
    if (routes.openapi.length) documentationSkill(task.project, store.get('snapshots',task.snapshotId))
    const preview = { taskId:task.id, priorDigest:task.plan.digest, baseline:task.baseline, reviewDigest:digest(record), round:task.remediationRounds, ids:input.ids, routes, added:[...owners.keys()].filter(path => !plan.paths.includes(path)) }
    return { ...preview, digest:digest(preview) }
  }

  approveFindings(input) {
    const preview = this.findingPreview(input)
    assert(input.digest === preview.digest, 'Finding scope changed.')
    const task = this.store.get('tasks',input.taskId)
    assert(task.remediationRounds < task.limits.maxRemediationRounds, 'Increase the remediation limit before continuing.')
    const plan = approvedPlan(task)
    plan.paths = [...plan.paths, ...preview.added]
    plan.baseline = task.baseline
    const batches = findingBatches(task,preview)
    for (const {stage,paths,findings} of batches) {
      if (stage !== 'remediate') {
        const kind = stage === 'documentation' ? 'other' : 'openApi'
        const prior = plan.documentation[kind]
        plan.documentation[kind] = { ...prior, status:'required', reason:'Correct selected review findings.', paths:[...new Set([...prior.paths,...paths])], targets:[...new Set([...prior.targets,...findings.map(f=>f.title)])], evidence:[...new Set([...prior.evidence,...paths])] }
      }
    }
    amend(task,plan,preview,input.note)
    const hold = task.automaticHoldContext
    if ((hold?.kind === 'recurring_findings' || hold?.kind === 'finding_scope' && hold.digest === preview.digest) && hold.message === task.automaticHold) {
      delete task.automaticHold
      delete task.automaticHoldContext
    }
    startFindingBatches(task,preview,batches,input.note)
    this.workflows.save(task,'finding_scope_approved',{digest:preview.digest,routes:preview.routes})
    this.workflows.pump()
    return task
  }
}
