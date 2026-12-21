// A continuation keeps its own status and approvals. Lineage aggregates are for display.
export function deliveryOverview(task, tasks, proposals) {
  const objective = task.objectiveId || task.id
  const family = tasks.filter(item => item.projectId === task.projectId && (item.objectiveId || item.id) === objective)
    .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
  const ids = new Set(family.map(item => item.id))
  const changes = proposals.filter(item => ids.has(item.taskId))
  const firstEvidence = family.flatMap(item => item.validationEvidence || [])
    .filter(item => item.at && ['passed','failed'].includes(item.status)).map(item => item.at).sort()[0]
  return {
    activities: family.map(item => ({
      id: item.id, parentTaskId: item.parentTaskId, title: item.title, status: item.status,
      stage: item.stage, branch: item.branch, applied: changes.filter(change => change.taskId === item.id && change.status === 'applied').length,
    })),
    approvedPlans: family.reduce((total, item) => total + Number(Boolean(item.plan?.approval)) +
      (item.planRevisions || []).filter(revision => revision.plan?.approval).length, 0),
    applied: changes.filter(item => item.status === 'applied').length,
    revised: changes.filter(item => item.status === 'superseded').length,
    outsideScopeRevisions: changes.filter(item => item.status === 'superseded' && item.revisionReason === 'outside_scope').length,
    triages: family.reduce((total,item) => total + (item.findingDecisions?.length || 0), 0),
    scopeAnswers: family.reduce((total,item) => total + (item.questionCheckpoints || []).filter(question => question.status === 'resolved').length, 0),
    firstEvidenceAt: firstEvidence || null,
    startedAt: family[0]?.createdAt,
  }
}
