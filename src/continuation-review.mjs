import { lstatSync, readFileSync } from 'node:fs'
import { digest, git, safePath, workspaceDigest } from './files.mjs'
import { reviewEdits } from './proposal-hunks.mjs'

function fileState(cwd, path) {
  const file = safePath(cwd, path)
  const stat = lstatSync(file, {throwIfNoEntry:false})
  return {
    hash: stat?.isFile() ? digest(readFileSync(file)) : null,
    index: git(cwd, ['--literal-pathspecs', 'ls-files', '--stage', '--', path]),
    mode: stat?.mode ?? null,
  }
}

// Capture the reviewed starting point while the original bytes are still present.
export function captureContinuation(store, task) {
  if (!task.parentTaskId || task.risk === 'red' || !task.plan.paths.length || task.plan.externalArtifacts?.length ||
      [task.plan.documentation?.openApi, task.plan.documentation?.other].some(impact => impact?.status === 'required') ||
      task.plan.details?.patternChecks?.some(check => check.classification === 'boundary_change') ||
      !['hotfix', 'feature', 'simplify', 'fix-code-review'].includes(task.profile)) return null
  const parent = store.get('tasks', task.parentTaskId)
  if (parent.status !== 'ready_for_manual_review' || parent.workspaceId !== task.workspaceId ||
      parent.finalDigest !== task.baseline || parent.baseSha !== task.baseSha ||
      !task.priorReview?.complete || !task.priorReview.structured ||
      task.priorReview.baseline !== task.baseline ||
      task.priorReview.stages.some(({result}) => result?.reviewAssessment?.objectiveGate !== 'pass' ||
        result.reviewAssessment.verdict === 'blocked')) return null
  const review = parent.results.findLast(record => record.stage === 'review' && record.baseline === task.baseline)
  if (review?.result.reviewAssessment?.objectiveGate !== 'pass' ||
      review.result.reviewAssessment.verdict === 'blocked') return null
  const paths = task.plan.paths
  const files = Object.fromEntries(paths.map(path => [path, fileState(task.cwd, path)]))
  const original = store.get('snapshots', parent.snapshotId)
  const current = store.get('snapshots', task.snapshotId)
  if (original.source !== current.source || digest(parent.project.skills || {}) !== digest(task.project.skills || {}) ||
      parent.project.entryInstruction !== task.project.entryInstruction) return null
  const previous = new Map(original.files.map(file => [file.path, file.content]))
  const next = new Map(current.files.map(file => [file.path, file.content]))
  const rules = [...new Set([...previous.keys(), ...next.keys()])].filter(key => previous.get(key) !== next.get(key))
  const canDeferDocumentation = task.plan.details?.reuseParentDocumentation && !rules.length &&
    !parent.documentationDecisions?.length && ['openApi','other'].every(kind => {
      const prior = parent.documentation?.[kind], planned = task.plan.documentation?.[kind]
      return ['current','not_applicable'].includes(prior?.status) && ['current','not_applicable'].includes(planned?.status) &&
        planned.paths.every(path => prior.paths.includes(path)) && planned.targets.every(target => prior.targets.includes(target)) &&
        !prior.paths.some(path => paths.includes(path))
    })
  return { parentId: parent.id, baseline: task.baseline, files, outside: workspaceDigest(task.cwd, paths),
    parentDocumentation: canDeferDocumentation ? parent.documentation : null,
    previousSnapshot: original.id, changedRules: rules }
}

export function continuationReview(store, task) {
  const anchor = task.continuationAnchor
  if (!anchor || task.remediationRounds || task.plan?.baseline !== anchor.baseline ||
      workspaceDigest(task.cwd, Object.keys(anchor.files)) !== anchor.outside) return null
  const applied = task.proposalIds.map(id => store.get('proposals', id)).filter(item => item.status === 'applied')
  if (!applied.length) return null
  const hashes = new Map()
  for (const proposal of applied) {
    if (proposal.taskId !== task.id) return null
    for (const {path, before, after} of proposal.changes) {
      if (!Object.hasOwn(anchor.files, path) || !task.plan.paths.includes(path) || before === null || after === null) return null
      if (digest(before) !== (hashes.get(path) ?? anchor.files[path].hash)) return null
      hashes.set(path, digest(after))
    }
  }
  const paths = [...hashes.keys()]
  // Only a small, previously assessed group can share a continuation review.
  if (!paths.length || paths.length > 4) return null
  if ((paths.length > 1 || task.profile === 'fix-code-review') && !paths.every(path =>
    task.plan.details?.patternChecks?.some(check => check.path === path && check.classification === 'existing_pattern'))) return null
  for (const [name, previous] of Object.entries(anchor.files)) {
    const expected = hashes.has(name) ? {...previous, hash: hashes.get(name)} : previous
    if (digest(fileState(task.cwd, name)) !== digest(expected)) return null
  }
  const edits = reviewEdits(applied)
  if (!edits) return null
  return { parentId: anchor.parentId, fromBaseline: anchor.baseline, toBaseline: task.baseline,
    paths, edits, changedRules: anchor.changedRules, previousSnapshot: store.path('snapshots', anchor.previousSnapshot) }
}
