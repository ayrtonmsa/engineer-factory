import { assert, digest, git, safePath, textFile, workspaceDigest } from './files.mjs'
import { assertProposalPath, buildProposal, decideProposal, proposalDigest } from './proposals.mjs'
import { assertExistingCheckout, existingWorktrees } from './project-worktrees.mjs'

export function transferPreview(store, projects, input) {
  const proposal = store.get('proposals', input.id)
  const task = store.get('tasks', proposal.taskId)
  assert(task.status === 'ready_for_manual_review' && task.plan?.approval && task.proposalIds.includes(proposal.id), 'Selecione uma proposta de uma entrega revisada.')
  assert(proposal.status === 'applied' && proposal.target === 'workspace' && proposal.root === task.cwd &&
    proposal.decision?.decision === 'approve' && proposal.decision.digest === proposal.digest &&
    proposal.digest === proposalDigest(proposal), 'A proposta precisa ter uma aprovação válida.')
  const source = projects.assertWorkspace(task.projectId, task.workspaceId)
  const target = existingWorktrees(store, task.projectId).find(item => item.path === input.path)
  assert(target && target.path !== source.path, 'Selecione outra worktree do mesmo projeto.')
  if (target.workspaceId) projects.assertWorkspace(task.projectId, target.workspaceId)
  assertExistingCheckout(task.project, target)
  assert(!git(target.path, ['diff','--cached','--name-only','--', ...proposal.changes.map(change => change.path)]), 'Há alterações preparadas nos arquivos de destino.')
  const changes = proposal.changes.map(change => {
    assertProposalPath(task.project, 'workspace', change.path, task.plan.paths)
    const current = textFile(safePath(target.path, change.path))
    assert(current === change.before || current === change.after, 'Conteúdo incompatível no destino: ' + change.path)
    return { ...change, present: current === change.after }
  })
  const view = { proposalId: proposal.id, sourceDigest: proposal.digest, source: { path: source.path, branch: source.branch,
    head: git(source.path, ['rev-parse','HEAD']), reviewedHead: task.baseSha }, target, baseline: workspaceDigest(target.path), changes }
  return { ...view, digest: digest(view) }
}

export function applyTransfer(store, projects, workflows, input) {
  const initial = transferPreview(store, projects, input)
  const release = workflows.resourceLock(initial.target.path)
  try {
    const view = transferPreview(store, projects, input)
    assert(view.digest === input.digest && input.note?.trim(), 'Confira e aprove novamente o destino e o diff.')
    const changes = view.changes.filter(item => !item.present)
    if (!changes.length) return { status: 'already_applied', target: view.target }
    const original = store.get('proposals', input.id)
    const task = store.get('tasks', original.taskId)
    const proposal = buildProposal(task, task.project, view.target.path, {
      title: original.title, reason: input.note, cause: 'transfer', evidence: [original.id, original.digest, view.digest],
      changes: changes.map(change => ({path: change.path, content: change.after}))
    }, task.plan.paths)
    assert(proposal.changes.every((change,index) => change.before === changes[index].before), 'O destino mudou durante a transferência.')
    // Keep the write-ahead journal separate from proposals that advance the source workflow.
    const journal = { put: (_, value) => store.put('transfers', value) }
    const result = decideProposal(journal, proposal, 'approve', proposal.digest, input.note)
    store.event(task, 'proposal_transferred', { transferId: result.id, proposalId: original.id, digest: view.digest, target: view.target })
    return { status: result.status, target: view.target }
  } finally { release() }
}
