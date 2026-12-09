import { existsSync, readdirSync, statSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { assert, id, now, readJson, safePath } from './files.mjs'

export function saveFeedback(store, input) {
  store.get('projects', input.projectId)
  assert(['manual', 'automatic'].includes(input.origin), 'Select the feedback origin.')
  assert(['accepted', 'rejected', 'untriaged', 'optional'].includes(input.status), 'Select the feedback disposition.')
  assert(typeof input.text === 'string' && input.text.trim() && input.text.length < 100_000, 'Provide bounded feedback.')
  const previous = input.id ? store.get('feedback', input.id) : {}
  if (input.id) assert(previous.projectId === input.projectId, 'Feedback owner cannot change.')
  return store.put('feedback', { ...previous, id: input.id || id(), projectId: input.projectId, origin: input.origin, status: input.status,
    text: input.text, evidence: String(input.evidence || ''), correction: String(input.correction || ''), cause: String(input.cause || ''), at: previous.at || now(), triagedAt: now() })
}

export function importHistory(store, projectId, directory) {
  store.get('projects', projectId)
  const root = realpathSync(directory)
  const imported = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue
    const path = safePath(root, entry.name + '/run.json')
    if (!existsSync(path) || statSync(path).size > 5_000_000) continue
    const run = readJson(path)
    const key = projectId + '_' + entry.name.replace(/[^\w-]/g, '_')
    const result = { id: key, projectId, source: path, importedAt: now(), readOnly: true, legacyState: run.state,
      title: run.feature?.id || entry.name, profile: run.profile, updatedAt: run.updatedAt, worktree: run.feature?.worktree,
      findings: [run.latestQuality, run.latestCodeReview].flatMap(review => review?.findings || []) }
    store.put('history', result); imported.push(result)
    assert(imported.length <= 1000, 'Historical import is limited to 1000 runs.')
  }
  return imported
}

export function improvementMetrics(store, projectId) {
  const feedback = store.list('feedback').filter(value => value.projectId === projectId)
  const proposals = store.list('proposals').filter(value => value.projectId === projectId && value.target === 'instructions')
  const causes = {}
  for (const item of feedback) {
    const key = item.cause || 'unclassified'
    causes[key] ||= { accepted: 0, rejected: 0, untriaged: 0, optional: 0 }
    causes[key][item.status]++
  }
  return { feedback: feedback.length, causes, proposals: proposals.length, applied: proposals.filter(value => value.status === 'applied').length,
    note: 'Counts are observations, not proof of improvement. Compare accepted recurrence in equivalent tasks after an instruction version change.' }
}
