import {reviewReport} from './review-report.mjs'
import {budgetView} from './task-recovery.mjs'
import {activityTiming} from './activity-progress.mjs'
import {digest} from './files.mjs'

export function activityLimits(profile, cap, rounds) {
  const feature = profile==='feature'
  const corrections = feature ? rounds ?? 3 : 0
  const calls = cap ?? (feature ? 9 + 3 * corrections : 3)
  return {maxCallsPerProvider:calls,maxAttempts:Math.max(12,calls),maxRemediationRounds:corrections,
    tokenPolicy:'pause_before_call',tokenBasis:'uncached_output',autoRepair:false}
}

export function activitySummary(store,task,locale='pt-BR') {
  const {id,status,stage,projectId,profile,createdAt,updatedAt,limits,attempts}=task
  const budget=budgetView(task,store.stageUsageEvents(id))
  const {projection}=budget
  const used=projection.used
  const attemptsLeft=Math.max(0,limits.maxAttempts-attempts)
  const projected=projection.calls
  const remaining={}
  if(limits.maxCallsPerProvider)for(const key of new Set([...Object.keys(used),...Object.keys(projected)])){
    remaining[key]=Math.max(0,limits.maxCallsPerProvider-(used[key]||0))
  }
  const warning=budget.exhausted || projection.warning
  const pull=task.reviewProvenance?.pullUrl
  const pr=pull?.match(/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)\/?$/)?.[1]
  const history=store.timingEvents(id)
  const interruptions=history.filter((event,i)=>event.status!==history[i-1]?.status &&
    (event.status?.startsWith('awaiting_') || ['blocked','failed','interrupted'].includes(event.status))).length
  const done=['ready_for_manual_review','completed'].includes(status)
  const report=done && profile==='code-review'?reviewReport(task,locale):null
  const reason=done?null:budget.stopReason || (task.automaticHold?'automatic_hold':
    task.error?.startsWith('Workspace validation')?'workspace_validation':
    ['blocked','failed','interrupted'].includes(status)?status:null)
  const next=done?(status==='completed'?'read_report':'human_review'):reason || (status.startsWith('awaiting_')?status.slice(9):status)
  const revision=digest([id,status,stage,attempts,updatedAt])
  return {id,status,stage,projectId,profile,createdAt,updatedAt,
    title:pr?'PR #'+pr:profile,interruptions,timing:activityTiming(task,history),
    failedAlerts:history.filter(event=>event.type==='desktop_notification_failed').length,
    ...(pr && {pr:Number(pr),head:task.reviewProvenance.headSha}),
    lastEvent:history.at(-1)?.type, ...(report && {report:{complete:report.complete,verdict:report.verdict}}),
    next,reason,assistedConduct:!!task.assistedConduct,autoConduct:!!task.autoConduct,revision,
    budget:{used,remaining,projected,projection,attemptsLeft,roundsLeft:limits.maxRemediationRounds-task.remediationRounds,
      tokens:budget.usage.budgetTokens,tokenLimit:limits.tokens,warning:!done && warning},
    elapsedSeconds:Math.max(0,Math.round((Date.parse(updatedAt)-Date.parse(createdAt))/1000)),
    modelSeconds:budget.usage.stages.reduce((n,s)=>n+(s.seconds||0),0),
    ...(store.origin && {url:new URL('/?activity='+encodeURIComponent(id)+'#tasks',store.origin).href})}
}
