import {reviewReport} from './review-report.mjs'
import {budgetView} from './task-recovery.mjs'
import {activityTiming} from './activity-progress.mjs'
import {assert,digest} from './files.mjs'
import {unlimitedTokens} from './usage.mjs'
import {profiles} from './profiles.mjs'

export function activityLimits(profile, cap, rounds) {
  const feature = profile==='feature'
  const corrections = feature ? rounds ?? 3 : 0
  const calls = cap ?? (feature ? 9 + 3 * corrections : 3)
  return {maxCallsPerProvider:calls,maxAttempts:Math.max(12,calls),maxRemediationRounds:corrections,
    tokenPolicy:'pause_before_call',tokenBasis:'uncached_output',autoRepair:false}
}

const bounds = {tokens:[1000,10000000],maxAttempts:[1,50],maxCallsPerProvider:[1,50],maxRemediationRounds:[0,5]}
const creationProfiles = ['feature','code-review']

function validateOverrides(values,profile) {
  assert(values && typeof values==='object' && !Array.isArray(values),'Provide activity limits.')
  for (const [key,value] of Object.entries(values)) {
    assert(Object.hasOwn(bounds,key),'Unknown activity limit.')
    if (key==='tokens' && unlimitedTokens(value)) continue
    const [minimum,maximum] = bounds[key]
    assert(Number.isSafeInteger(value) && value>=minimum && value<=maximum,'Activity limit outside supported bounds.')
    assert(profile!=='code-review' || key!=='maxRemediationRounds' || value===0,'Read-only reviews cannot remediate.')
  }
  return values
}

function limitDefaults(store) {
  try { return store.get('settings','activity-limits') }
  catch (error) {
    if (error.code!=='ENOENT') throw error
    return {id:'activity-limits',revision:0,entries:[]}
  }
}

function checkScope(store,projectId,profile) {
  if (projectId!==undefined) {
    assert(typeof projectId==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(projectId),'Select a registered project.')
    store.get('projects',projectId)
  }
  if (profile!==undefined) assert(creationProfiles.includes(profile),'Unsupported activity profile.')
}

export function configureActivityLimits(store,input,apply) {
  assert(input && typeof input==='object' && !Array.isArray(input) && Object.keys(input).every(key=>
    ['projectId','profile','limits',...(apply?['digest','confirm']:[])].includes(key)),'Invalid activity defaults.')
  const {projectId,profile,limits} = input
  assert(projectId!==undefined || profile!==undefined,'Choose a project or profile.')
  checkScope(store,projectId,profile)
  if (limits!==null) {
    validateOverrides(limits,profile)
    assert(Object.keys(limits).length,'Use null to remove defaults.')
  }
  const saved = limitDefaults(store)
  const matches = entry=>entry.projectId===projectId && entry.profile===profile
  const current = saved.entries.find(matches)?.limits ?? null
  const packet = {projectId,profile,current,limits,revision:saved.revision}
  const result = {...packet,digest:digest(packet)}
  if (apply) {
    assert(input.confirm===true && input.digest===result.digest,'Confirm the current activity defaults.')
    const entries = saved.entries.filter(entry=>!matches(entry))
    if (limits!==null) entries.push({projectId,profile,limits})
    store.put('settings',{id:saved.id,revision:saved.revision+1,entries})
  }
  return result
}

export function resolveActivityLimits(store,input) {
  assert(input && typeof input==='object' && !Array.isArray(input) &&
    Object.keys(input).every(key=>['projectId','profile','overrides','tokenOnly'].includes(key)),'Invalid activity limit request.')
  const {projectId,profile,overrides={},tokenOnly} = input
  assert(tokenOnly===undefined || tokenOnly===true,'Invalid activity limit request.')
  const supported=creationProfiles.includes(profile) || (tokenOnly && (profile==='custom' || profiles.some(item=>item.id===profile)))
  assert(projectId && supported,'Select a project and supported profile.')
  checkScope(store,projectId,tokenOnly?undefined:profile)
  validateOverrides(overrides,profile)
  if (tokenOnly) assert(Object.keys(overrides).every(key=>key==='tokens'),'Select only the token limit.')
  const saved = limitDefaults(store)
  const selected = {}, origins = {}
  const layers = [['profile',undefined,profile],['project',projectId,undefined],['project_profile',projectId,profile]]
  for (const [origin,project,kind] of layers) {
    const entry = saved.entries.find(value=>value.projectId===project && value.profile===kind)
    if (!entry) continue
    for (const [key,value] of Object.entries(validateOverrides(entry.limits,kind))) {
      if (profile==='code-review' && key==='maxRemediationRounds') continue
      selected[key]=value
      origins[key]=origin
    }
  }
  for (const [key,value] of Object.entries(overrides)) { selected[key]=value; origins[key]='activity' }
  const limits = {...activityLimits(profile,selected.maxCallsPerProvider,selected.maxRemediationRounds),tokens:1000000,...selected}
  for (const key of Object.keys(bounds)) origins[key] ??= 'legacy'
  const packet = tokenOnly
    ? {projectId,profile,tokenOnly:true,overrides,limits:{tokens:limits.tokens},origins:{tokens:origins.tokens},revision:saved.revision}
    : {projectId,profile,overrides,limits,origins,revision:saved.revision}
  return {...packet,digest:digest(packet)}
}

export function activitySummary(store,task,locale='pt-BR') {
  const {id,status,stage,projectId,profile,createdAt,updatedAt,limits,attempts}=task
  const budget=budgetView(task,store.stageUsageEvents(id),store)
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
  const fullAutoBlock = task.fullAuto && !done && (task.fullAutoBlock ||
    (task.questions?.length ? 'full_auto_questions' : task.automaticHold ? 'full_auto_decision_blocked' :
      status === 'awaiting_findings_decision' ? 'full_auto_findings_review' :
      status === 'revision_required' ? 'full_auto_revision_required' : null))
  const reason=done?null:budget.stopReason || fullAutoBlock || (task.automaticHold?'automatic_hold':
    task.error?.startsWith('Workspace validation')?'workspace_validation':
    ['blocked','failed','interrupted'].includes(status)?status:null)
  const next=done?(status==='completed'?'read_report':'human_review'):reason || (status.startsWith('awaiting_')?status.slice(9):status)
  const revision=digest([id,status,stage,attempts,updatedAt])
  return {id,status,stage,projectId,profile,createdAt,updatedAt,
    ...(task.fullAuto && {fullAuto:true,policyDigest:task.fullAuto.policyDigest,authorizationExpiresAt:task.fullAuto.expiresAt}),
    title:pr?'PR #'+pr:task.kind || profile,...(task.kind && {kind:task.kind}),interruptions,timing:activityTiming(task,history),
    ...(task.kind==='pr-fix' && {verification:{
      isolated:task.testEvidence?.baseline===task.baseline ? task.testEvidence?.status || 'unknown' :
        task.project?.testRecipes?.isolated?'pending':'not_configured',
      lintChanged:task.lintEvidence?.baseline===task.baseline ? task.lintEvidence?.onChangedLines ?? null : null,
      lintTotal:task.lintEvidence?.baseline===task.baseline ? task.lintEvidence?.errors ?? null : null}}),
    ...(task.project?.activityModel?.serviceTierConfigured && {codexSpeed:task.project.activityModel.serviceTier}),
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
