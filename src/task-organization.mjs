import { assert, now } from './files.mjs'

export function organizeTask(store, workflows, input) {
  const task = store.get('tasks', input.id)
  assert(!['running', 'queued'].includes(task.status) && !workflows.active.has(task.id) && !task.currentResearch, 'Interrompa a atividade e aguarde a execução terminar antes de organizá-la.')
  assert(['close', 'archive', 'reopen', 'group'].includes(input.action), 'Ação de organização inválida.')
  assert(typeof input.note === 'string' && input.note.trim() && input.note.length <= 2000, 'Informe o motivo da organização.')
  const organization = { ...task.organization }
  if (input.action === 'group') {
    assert(typeof input.group === 'string' && input.group.length <= 120, 'Use até 120 caracteres para o grupo.')
    organization.group = input.group.trim()
  } else organization.state = { close: 'closed', archive: 'archived', reopen: 'active' }[input.action]
  if (input.action !== 'group') delete organization.deliveryId
  organization.updatedAt = now()
  organization.note = input.note.trim()
  task.organization = organization
  // Administrative closure preserves the execution status, findings and approvals.
  store.put('tasks', task)
  store.event(task, 'task_organized', { action: input.action, ...organization })
  return task
}
