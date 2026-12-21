import { readFileSync, statSync, writeFileSync, mkdirSync, existsSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isUtf8 } from 'node:buffer'
import { assert, safePath, digest, textFile, id, now } from './files.mjs'
import { instructionPathKey, matchesSelectedInstructionPath } from './projects.mjs'

const blockedPath = /(^|\/)(\.git|node_modules|\.env[^/]*|\.npmrc|auth\.json|credentials|\.ssh)(\/|$)/i
export function assertProposalPath(project, target, name, allowedPaths) {
  assert(!blockedPath.test(name), 'Protected file cannot be proposed: ' + name)
  if (target === 'instructions') {
    const agentHook = project.prepareAgentHooks && (name === '.codex/hooks.json' || /^\.codex\/hooks\/[a-zA-Z0-9_/-]+\.mjs$/.test(name))
    const wrapper = project.prepareWorktreeWrapper === true && name === 'scripts/worktree.cjs'
    assert(agentHook || wrapper || /\.(md|txt|json|ya?ml)$/.test(name), 'Instruction proposals must be text documentation or configuration: ' + name)
    const key = instructionPathKey(project, name)
    assert(agentHook || project.instructionPaths.some(path => {
      const selected = instructionPathKey(project, path)
      return matchesSelectedInstructionPath(project, key, selected)
    }), 'Proposal is outside configured instruction paths: ' + name)
    return key
  }
  assert(allowedPaths.includes(name), 'File is outside the approved plan: ' + name)
  return name
}

// Hints save a worker round trip. Proposal validation still reads the current file.
// Instruction proposals apply only while the source still matches the frozen snapshot, so its
// content is the exact base. Text-only workers cannot hash files themselves.
export function frozenBaseHashes(frozen) {
  const entry = file => file.path === 'AGENTS.md' ? 0 : /(^|\/)skills\//.test(file.path) ? 2 : 1
  return Object.fromEntries(frozen.files.filter(file => typeof file.content === 'string' && file.content.trim())
    .sort((a, b) => entry(a) - entry(b) || a.path.localeCompare(b.path)).slice(0, 64)
    .map(file => [file.path, digest(Buffer.from(file.content, 'utf8'))]))
}

export function proposalBaseHashes(task, paths) {
  const entries = []
  let remainingBytes = 8 * 1024 * 1024
  for (const name of paths.slice(0, 64)) {
    assertProposalPath(task.project, task.target, name, paths)
    const path = safePath(task.cwd, name)
    const stat = statSync(path, { throwIfNoEntry: false })
    // An empty existing file has no nonempty text to anchor a replacement.
    if (!stat?.isFile() || !stat.size || stat.size > Math.min(1024 * 1024, remainingBytes)) continue
    const bytes = readFileSync(path)
    remainingBytes -= bytes.length
    entries.push([name, digest(bytes)])
  }
  return Object.fromEntries(entries)
}

// Bind only anchored workspace edits to the bytes from their own prompt.
export function bindProposalBaseHashes(result, baseHashes) {
  const proposals = result.proposals.map(proposal => {
    const changes = proposal.changes.map(change => {
      if (!Object.hasOwn(change, 'edits') || Object.hasOwn(change, 'deleteFile') ||
          Object.hasOwn(change, 'content') || !Object.hasOwn(baseHashes, change.path)) return change
      const baseSha256 = baseHashes[change.path]
      if (change.baseSha256 === baseSha256) return change
      return { ...change, baseSha256 }
    })
    return changes.some((change, index) => change !== proposal.changes[index]) ? { ...proposal, changes } : proposal
  })
  return proposals.some((proposal, index) => proposal !== result.proposals[index]) ? { ...result, proposals } : result
}

// Match every span against the same immutable input; one edit cannot create a match for another.
function applyExactEdits(before, change) {
  assert(Array.isArray(change.edits) && change.edits.length > 0 && change.edits.length <= 256, 'Expected 1 to 256 exact edits.')
  const lineStarts = [0]
  if (change.edits.some(edit => edit.startLine != null)) {
    for (let at = before.indexOf('\n'); at !== -1; at = before.indexOf('\n', at + 1)) lineStarts.push(at + 1)
  }
  const spans = change.edits.map(({ search, replacement, startLine }) => {
    assert(typeof search === 'string' && search.length && typeof replacement === 'string', 'An edit needs nonempty search text and a replacement.')
    let start
    if (startLine == null) {
      start = before.indexOf(search)
      assert(start >= 0 && before.indexOf(search, start + 1) === -1, 'Edit must match exactly once: ' + change.path)
    } else {
      assert(Number.isSafeInteger(startLine) && startLine >= 1 && startLine <= lineStarts.length, 'Invalid edit line: ' + change.path)
      start = lineStarts[startLine - 1]
      assert(before.startsWith(search, start), 'Edit does not match its original line: ' + change.path)
    }
    return { start, end: start + search.length, replacement }
  }).sort((left, right) => left.start - right.start)
  let end = 0
  const pieces = []
  for (const span of spans) {
    assert(span.start >= end, 'File edits overlap: ' + change.path)
    pieces.push(before.slice(end, span.start), span.replacement)
    end = span.end
  }
  return pieces.join('') + before.slice(end)
}

export function buildProposal(task, project, root, suggestion, allowedPaths = []) {
  assert(typeof suggestion.title === 'string' && typeof suggestion.reason === 'string', 'Proposal requires a title and reason.')
  assert(Array.isArray(suggestion.changes) && suggestion.changes.length > 0 && suggestion.changes.length <= 50, 'Proposal must contain 1 to 50 changes.')
  const seen = new Set()
  const changes = suggestion.changes.map(change => {
    const key = assertProposalPath(project, task.target, change.path, allowedPaths)
    assert(!seen.has(key), 'Duplicate file in proposal.')
    seen.add(key)
    const path = safePath(root, change.path)
    const deleting = Object.hasOwn(change, 'deleteFile')
    if (deleting) assert(change.deleteFile === true && !Object.hasOwn(change, 'edits') && !Object.hasOwn(change, 'content'), 'Choose an explicit deletion or file edits.')
    const compact = Object.hasOwn(change, 'edits') || (!deleting && Object.hasOwn(change, 'baseSha256'))
    let before
    if (compact || deleting) {
      assert(!Object.hasOwn(change, 'content'), 'Choose exact edits or full content.')
      assert(statSync(path, { throwIfNoEntry: false })?.isFile(), 'Exact edits require an existing file: ' + change.path)
      const bytes = readFileSync(path)
      assert(digest(bytes) === change.baseSha256, 'File changed since the edit was prepared: ' + change.path)
      assert(isUtf8(bytes), 'Exact edits require UTF-8 source bytes.')
      before = bytes.toString('utf8')
    } else {
      before = textFile(path)
    }
    assert(before === null || !before.includes('\0'), 'Binary changes are unsupported.')
    const after = deleting ? null : compact ? applyExactEdits(before, change) : change.content
    if (compact) assert(!after.includes('\0'), 'Binary changes are unsupported.')
    assert(after === null || typeof after === 'string', 'Content must be text or null for deletion.')
    assert(after === null || Buffer.byteLength(after) <= 1024 * 1024, 'File proposal exceeds 1 MB.')
    assert(before !== after, 'Proposal contains an unchanged file: ' + change.path)
    return { path: change.path, before, after }
  })
  const value = { id: id(), taskId: task.id, projectId: project.id, root, target: task.target, title: suggestion.title, reason: suggestion.reason,
    evidence: suggestion.evidence || [], cause: suggestion.cause || 'unspecified', changes, createdAt: now(), status: 'pending' }
  value.digest = proposalDigest(value)
  return value
}
export function prepareProposal(store, task, project, root, suggestion, allowedPaths = []) {
  return store.put('proposals', buildProposal(task, project, root, suggestion, allowedPaths))
}
export function proposalDigest(proposal) { return digest([proposal.taskId, proposal.root, proposal.target, proposal.title, proposal.reason, proposal.evidence, proposal.cause, proposal.changes]) }

export function decideProposal(store, proposal, decision, expectedDigest, note, actor = 'local_operator', authorization) {
  assert(proposal.status === 'pending' || proposal.status === 'deferred', 'Proposal is no longer pending.')
  assert(['approve', 'reject', 'defer'].includes(decision), 'Unknown decision.')
  assert(expectedDigest === proposal.digest && proposalDigest(proposal) === expectedDigest, 'Proposal changed. Review the new diff.')
  assert(typeof note === 'string' && note.trim(), 'Record the human decision reason.')
  if (actor === 'full_auto_policy') {
    assert(decision === 'approve' && authorization?.actor === actor && authorization.policyDigest &&
      authorization.planDigest && authorization.runId && proposal.changes.every(change => typeof change.after === 'string'),
      'Full Auto requires non-destructive changes and a complete authorization receipt.')
  }
  proposal.decision = { decision, note: note.trim(), at: now(), digest: expectedDigest, actor,
    ...(actor === 'full_auto_policy' && {policyDigest:authorization.policyDigest,planDigest:authorization.planDigest,
      runId:authorization.runId,lint:authorization.lint === true}) }
  if (decision !== 'approve') {
    proposal.status = decision === 'reject' ? 'rejected' : 'deferred'
    return store.put('proposals', proposal)
  }
  // Validate the whole batch before any write. Preserve a write-ahead recovery record.
  for (const change of proposal.changes) {
    assert(textFile(safePath(proposal.root, change.path)) === change.before, 'File changed since proposal: ' + change.path)
  }
  proposal.status = 'applying'
  proposal.appliedPaths = []
  store.put('proposals', proposal)
  try {
    for (const change of proposal.changes) {
      const path = safePath(proposal.root, change.path)
      assert(textFile(path) === change.before, 'Concurrent file change: ' + change.path)
      if (change.after === null) unlinkSync(path)
      else {
        mkdirSync(dirname(path), { recursive: true })
        const temporary = join(dirname(path), '.engineer-factory-' + id())
        writeFileSync(temporary, change.after, { flag: 'wx', mode: existsSync(path) ? statSync(path).mode & 0o777 : 0o644 })
        renameSync(temporary, path)
      }
      proposal.appliedPaths.push(change.path)
      store.put('proposals', proposal)
    }
    proposal.status = 'applied'
    proposal.appliedAt = now()
  } catch (error) {
    proposal.status = 'recovery_required'
    proposal.error = error.message
    store.put('proposals', proposal)
    throw error
  }
  return store.put('proposals', proposal)
}
