import { randomUUID } from 'node:crypto'

// A revision is a wake-up hint. Clients always read fresh state after a transition.
export class ActivityUpdates {
  revision = randomUUID()
  revisions = new Map()
  listeners = new Set()
  closed = false

  current(id) {
    if (!id) return this.revision
    if (!this.revisions.has(id)) this.revisions.set(id, randomUUID())
    return this.revisions.get(id)
  }

  saved(task, previous) {
    if (previous && previous.status === task.status && previous.stage === task.stage &&
        previous.attempts === task.attempts && previous.organization === task.organization?.state) return
    this.revision = randomUUID()
    this.revisions.set(task.id, this.revision)
    for (const listener of this.listeners) {
      if (!listener.id || listener.id === task.id) listener.finish()
    }
  }

  wait(id, revision) {
    const result = () => ({revision:this.current(id)})
    if (this.closed || revision !== this.current(id)) return result()
    if (this.listeners.size >= 128) throw new Error('Too many activity monitors.')
    return new Promise(resolve => {
      const listener = {id, finish:() => {
        clearTimeout(timer)
        this.listeners.delete(listener)
        resolve(result())
      }}
      const timer = setTimeout(listener.finish, 15000)
      this.listeners.add(listener)
    })
  }

  close() {
    this.closed = true
    for (const listener of this.listeners) listener.finish()
  }
}

// Summarize only observable events from the current attempt.
export function activityProgress(task, events, proposals = []) {
  if (task.status === 'awaiting_changes_approval') {
    const paths = new Set()
    for (const proposal of proposals) {
      if (['pending', 'deferred'].includes(proposal.status)) {
        for (const change of proposal.changes) paths.add(change.path)
      }
    }
    return { pendingFiles: paths.size }
  }
  if (task.status !== 'running') return null
  const start = events.findLastIndex(event => event.type === 'stage_started')
  if (start < 0 || events[start].data.stage !== task.stage) return null
  let progress = null
  for (let i=start; i<events.length; i++) progress = progressTransition(progress, events[i])
  const {stage, ...details} = progress
  return {...details, limitMinutes:task.limits?.minutes}
}

export function progressTransition(progress, event) {
  if (event.type === 'stage_started') return {stage:event.data.stage, startedAt:event.at,
    lastAction:{kind:'stage_started', at:event.at}, providerNotice:null}
  if (!progress || event.type !== 'model') return progress
  const data = event.data
  if (data.type === 'provider_notice') return {...progress, providerNotice:data.kind}
  if (data.type === 'activity' && ['command_execution','mcp_tool_call','web_search'].includes(data.itemType)) {
    return {...progress, lastAction:{kind:data.itemType, at:event.at, phase:data.phase || 'started', file:data.file || null}, providerNotice:null}
  }
  return progress
}

export function providerNotice(message = '') {
  if (/at capacity|overloaded/i.test(message)) return 'capacity'
  if (/timed?\s*out|timeout/i.test(message)) return 'timeout'
  if (/reconnecting|retrying/i.test(message)) return 'retry'
  return 'error'
}

// The CLI streams state transitions, not the provider event history or full proposals.
export async function watchTask(read, emit, wait = () => new Promise(resolve => setTimeout(resolve, 3000))) {
  let previous
  for (;;) {
    const {stage,status,attempts,checkpoint,remediationEstimate,activityRevision} = await read()
    const state = JSON.stringify({stage,status,attempts, ...(checkpoint ? {checkpoint} : {}), ...(remediationEstimate ? {remediationEstimate} : {})})
    if (state !== previous) emit(state)
    if (!['queued','running'].includes(status)) return
    previous = state
    await wait(activityRevision)
  }
}

// Only report the basename for a successful, unambiguous single-file read.
// Never persist the shell command, its arguments, tool output or model text.
export function inspectedFile(command = '') {
  const wrapped = command.match(/^\/(?:usr\/)?bin\/(?:ba|z)?sh -lc (["'])(.*)\1$/)
  const simple = (wrapped?.[2] || command).match(/^(?:(?:rtk )?cat(?: --)?|(?:rtk )?sed -n '[0-9]+(?:,[0-9]+)?p') ([\w./-]+)$/)
  const file = simple?.[1].split('/').at(-1)
  return file && /^[A-Za-z][\w.-]{0,100}\.(?:ts|js|mjs|tsx|jsx|py|go|rs|java|rb|css|html|md)$/.test(file) ? file : null
}

export function deliveryCycleMetrics(events) {
  const causes = {}
  const checks = []
  let firstPassHandoff = null
  const observedCauses = {
    plan_revision_requested:'plan_revision', proposal_revised:'proposal_revision',
    delivery_incomplete:'incomplete_delivery', review_incomplete:'incomplete_review',
    output_incomplete:'incomplete_output', local_lint_repair_scheduled:'lint_repair',
    lint_fixes_proposed:'lint_fixes'
  }
  for (const event of events) {
    let cause = observedCauses[event.type]
    if (event.type.endsWith('_response_retry')) cause = 'stage_response_retry'
    if (event.type === 'proposal_decided' && event.data?.decision === 'reject') cause = 'proposal_rejected'
    if (event.type === 'interrupted' || event.type === 'interrupted_on_restart') cause = 'interrupted'
    if (event.type === 'failed') cause = 'stage_failure'
    if (event.type === 'findings_decided' && event.data?.decision === 'remediate') cause = 'review_remediation'
    if (event.type === 'delivery_check_measured') {
      checks.push({at:event.at,...event.data})
      if (event.data.status === 'failed') cause = event.data.operation + '_failed'
    }
    if (cause) causes[cause] = (causes[cause] || 0) + 1
    if (firstPassHandoff === null && event.type === 'stage_finished' && event.data?.status === 'ready_for_manual_review')
      firstPassHandoff = !Object.keys(causes).length
  }
  return {firstPassHandoff,reworkCauses:causes,deliveryChecks:checks}
}

export function flowMetrics(task, events, proposals) {
  const counts = new Map()
  const recordedTime = new Map()
  let start = null
  let discardedMs = 0
  let attemptStart = null
  let proposalRevisions = 0
  // An interruption can be recorded before the provider run emits its final read summary.
  let readStage = null
  const readActivity = new Map()
  for (const event of events) {
    if (start && ['execution_response_retry','documentation_response_retry','review_response_retry','plan_response_retry'].includes(event.type))
      counts.set(start.stage, (counts.get(start.stage) || 0) + 1)
    const time = Date.parse(event.at)
    if (event.type === 'stage_started' || event.type.endsWith('_response_retry')) attemptStart = time
    if ((event.type.startsWith('invalid_') || ['failed','interrupted','interrupted_on_restart'].includes(event.type)) && attemptStart !== null) {
      discardedMs += Math.max(0,time - attemptStart)
      attemptStart = null
    }
    if (['stage_output_recorded','stage_finished'].includes(event.type)) attemptStart = null
    if (event.type === 'proposal_revised') proposalRevisions++
    if (readStage && event.type === 'model' && event.data?.type === 'read_activity') {
      const totals = readActivity.get(readStage) || {attempts:0,calls:0,batchCalls:0,batchItems:0,rejectedItems:0}
      totals.attempts++
      for (const key of ['calls','batchCalls','batchItems','rejectedItems']) totals[key] += event.data[key] || 0
      readActivity.set(readStage, totals)
    }
    if (event.type === 'stage_started') {
      readStage = event.data.stage
      start = {stage:readStage,at:Date.parse(event.at)}
      counts.set(start.stage, (counts.get(start.stage) || 0) + 1)
    } else if (start && ['stage_output_recorded','stage_finished','failed','interrupted'].includes(event.type)) {
      const elapsed = Date.parse(event.at) - start.at
      if (elapsed >= 0) recordedTime.set(start.stage,(recordedTime.get(start.stage) || 0) + elapsed)
      start = null
    }
  }
  const ordered = proposals.filter(item => item.taskId === task.id && item.createdAt).sort((a,b) => a.createdAt.localeCompare(b.createdAt))
  const firstApplied = ordered.find(item => item.status === 'applied' || item.appliedAt)
  const finished = events.find(event => event.type === 'stage_finished' && ['ready_for_manual_review','completed'].includes(event.data?.status))
  const elapsedSeconds = at => at ? Math.round((Date.parse(at) - Date.parse(task.createdAt)) / 1000) : null
  const handoff = events.find(event => event.type === 'stage_finished' && event.data?.status === 'ready_for_manual_review')
  const applications = ordered.map(item => item.appliedAt).filter(at => at && (!handoff || at <= handoff.at)).sort()
  const lastAppliedAt = applications.at(-1)
  const known = new Set((task.priorReview?.findings || []).map(item => item.rootCauseKey).filter(Boolean))
  const reviewPasses = []
  let quality = null
  for (const record of task.results || []) {
    if (!['quality','review'].includes(record.stage)) continue
    const coverage = record.result.reviewAssessment?.coverage || []
    const keys = new Set((record.result.findings || []).map(item => item.rootCauseKey).filter(Boolean))
    const newFindings = [...keys].filter(key => !known.has(key))
    const comparable = record.stage === 'review' && quality?.baseline === record.baseline &&
      quality?.reviewScopeDigest && quality.reviewScopeDigest === record.reviewScopeDigest
    const qualityKeys = new Set((quality?.result.findings || []).map(f => f.rootCauseKey).filter(Boolean))
    const comparison = comparable ? {
      added:[...keys].filter(key => !qualityKeys.has(key)).length,
      omitted:[...qualityKeys].filter(key => !keys.has(key)).length,
      verdictChanged:quality.result.reviewAssessment?.verdict !== record.result.reviewAssessment?.verdict
    } : null
    if (record.stage === 'quality') quality = record
    reviewPasses.push({comparison,stage:record.stage, baseline:record.baseline, inspectedPaths:coverage.filter(item => !item.inheritedFrom).length,
      inheritedPaths:coverage.filter(item => item.inheritedFrom).length, newFindings:newFindings.length, repeatedFindings:keys.size - newFindings.length})
    for (const key of newFindings) known.add(key)
  }
  return { ...deliveryCycleMetrics(events), firstProposalSeconds: elapsedSeconds(ordered[0]?.createdAt),
    firstUsableProposalSeconds: elapsedSeconds(firstApplied?.createdAt),
    firstHandoffSeconds: elapsedSeconds(finished?.at),
    firstAppliedSeconds: elapsedSeconds(applications[0]), lastAppliedSeconds: elapsedSeconds(lastAppliedAt),
    lastApplicationToHumanReviewSeconds: handoff && lastAppliedAt ? Math.round((Date.parse(handoff.at) - Date.parse(lastAppliedAt))/1000) : null,
    reviewPasses, discardedAttemptSeconds:Math.round(discardedMs / 1000),
    proposalRevisions, measuredStageSeconds:Object.fromEntries([...recordedTime].map(([stage,ms]) => [stage,Math.round(ms/1000)])),
    readActivity: Object.fromEntries(readActivity),
    replans: Math.max(0, (counts.get('plan') || 0) - 1),
    repeatedStages: Object.fromEntries([...counts].filter(([,count]) => count > 1).map(([stage,count]) => [stage,count - 1])) }
}

// Older journals only supplied the resulting status on some transitions.
const legacyStates = {
  queued:'queued', stage_started:'running', stage_output_recorded:'processing',
  questions_requested:'awaiting_answers', questions_answered:'processing', proposal_decided:'processing',
  plan_approved:'processing', findings_decided:'processing', delivery_incomplete:'revision_required',
  failed:'failed', interrupted:'interrupted', interrupted_on_restart:'interrupted'
}
export function timingTransition(event) {
  if (event.type === 'model') return null
  const status = event.status || (event.type === 'stage_finished' ? event.data?.status : undefined) || legacyStates[event.type]
  if (!status && !['commits_created','task_organized'].includes(event.type)) return null
  return {at:event.at, status, type:event.type, organization:event.organization || (event.type === 'task_organized' ? event.data?.state : undefined)}
}

export function activityTiming(task, transitions, now = Date.now()) {
  let decisionMs = 0, recoveryMs = 0, executionMs = 0
  let since, current, review, commit, organization
  function account(until) {
    if (since == null || until < since) return
    const elapsed = until - since
    if (current?.startsWith('awaiting_')) decisionMs += elapsed
    else if (['failed','interrupted','revision_required','recovery_required','blocked'].includes(current)) recoveryMs += elapsed
    else if (current === 'running') executionMs += elapsed
  }
  for (const event of transitions) {
    const at = Date.parse(event.at)
    if (!Number.isFinite(at)) continue
    if (event.type === 'commits_created' && review != null) commit ??= at
    if (event.status === 'ready_for_manual_review') review ??= at
    organization = event.organization || organization
    const status = ['closed','archived'].includes(organization) ? organization :
      event.type === 'stage_output_recorded' || current === 'processing' && event.status === 'running' && event.type !== 'stage_started' ? 'processing' : event.status
    if (!status || current === status) continue
    account(at)
    current = status
    since = at
  }
  if (current === task.status && !['closed','archived'].includes(task.organization?.state)) account(now)
  const seconds = ms => Math.round(ms / 1000)
  return {executionSeconds:seconds(executionMs),decisionSeconds:seconds(decisionMs),recoverySeconds:seconds(recoveryMs),
    firstReviewSeconds:review == null ? null : seconds(review - Date.parse(task.createdAt)),
    reviewToCommitSeconds:commit == null ? null : seconds(commit - review),
    pendingSince:current === task.status && (current?.startsWith('awaiting_') ||
      ['ready_for_manual_review','failed','interrupted','revision_required','blocked','recovery_required'].includes(current)) &&
      !['closed','archived'].includes(task.organization?.state) ? new Date(since).toISOString() : null}
}

// A continuation keeps the same objective even when the parent remains paused.
export function objectiveFamily(task, tasks) {
  const byId = new Map(tasks.filter(item => item.projectId === task.projectId).map(item => [item.id,item]))
  function familyId(item) {
    const seen = new Set()
    while (item.repeatedReviewId && byId.has(item.repeatedReviewId) && !seen.has(item.id)) {
      seen.add(item.id)
      item = byId.get(item.repeatedReviewId)
    }
    return item.objectiveId || item.id
  }
  const objectiveId = familyId(task)
  const family = tasks.filter(item => item.projectId === task.projectId && familyId(item) === objectiveId)
  return {objectiveId, family}
}

export function objectiveMetrics(task, tasks, transitions) {
  const {objectiveId, family} = objectiveFamily(task, tasks)
  const root = family.find(item => item.id === objectiveId)
  const reviews = []
  const outputs = []
  for (const item of family) {
    const first = transitions(item.id).find(event => event.status === 'ready_for_manual_review')
    if (first) reviews.push(first.at)
    for (const result of item.results || []) {
      if (result.baseline && result.at) outputs.push({ stage:result.stage, baseline:result.baseline, at:result.at, workspace:item.workspaceId || item.cwd || item.id })
    }
  }
  const reviewedAt = reviews.sort()[0]
  const seen = new Map()
  const repeats = {}
  for (const output of outputs.sort((a,b) => a.at.localeCompare(b.at))) {
    let previous = seen.get(output.workspace)
    if (!previous || previous.baseline !== output.baseline) {
      previous = { baseline:output.baseline, stages:new Set() }
      seen.set(output.workspace, previous)
    }
    if (previous.stages.has(output.stage)) repeats[output.stage] = (repeats[output.stage] || 0) + 1
    previous.stages.add(output.stage)
  }
  const starts = family.map(item => Date.parse(item.createdAt)).filter(Number.isFinite)
  const ends = family.map(item => ['running','queued'].includes(item.status) ? Date.now() :
    Date.parse(transitions(item.id).at(-1)?.at || item.updatedAt || item.createdAt)).filter(Number.isFinite)
  const observedSeconds = starts.length && ends.length ? Math.max(0,Math.round((Math.max(...ends)-Math.min(...starts))/1000)) : null
  return { objectiveId, observedSeconds, activities:family.length, continuations:family.filter(item => item.parentTaskId).length,
    firstHumanReviewSeconds:root && reviewedAt ? Math.round((Date.parse(reviewedAt) - Date.parse(root.createdAt))/1000) : null,
    repeatedStagesOnSameBaseline:repeats }
}
