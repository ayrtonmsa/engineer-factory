import {approvalForecast,scopedProfile} from './approval-forecast.mjs'
import {autonomyDiagnostics} from './autonomy-diagnostics.mjs'
import {activityFrame} from './activity-replay.mjs'
import {proposalDigest} from './proposals.mjs'
import {reviewReport} from './review-report.mjs'
import {budgetView} from './task-recovery.mjs'
import {activityTiming} from './activity-progress.mjs'
import {assert,digest} from './files.mjs'
import {unlimitedTokens} from './usage.mjs'
import {modelProviderHint} from './model-policy.mjs'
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
  const supported=profile==='custom' || profiles.some(item=>item.id===profile)
  assert(projectId && supported,'Select a project and supported profile.')
  checkScope(store,projectId)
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
  const defaults=creationProfiles.includes(profile)?activityLimits(profile,selected.maxCallsPerProvider,selected.maxRemediationRounds):
    {maxAttempts:12,maxRemediationRounds:profile==='hotfix'?1:2,minutes:45,
      tokenBasis:unlimitedTokens(selected.tokens ?? 1000000)?'uncached_output':'total'}
  const limits = {...defaults,tokens:1000000,...selected}
  if(profile==='hotfix' && limits.maxRemediationRounds>1){
    limits.maxRemediationRounds=1
    origins.maxRemediationRounds='hotfix'
  }
  if(limits.maxCallsPerProvider)limits.tokenPolicy='pause_before_call'
  for (const key of Object.keys(bounds)) origins[key] ??= 'legacy'
  const packet = tokenOnly
    ? {projectId,profile,tokenOnly:true,overrides,limits:{tokens:limits.tokens},origins:{tokens:origins.tokens},revision:saved.revision}
    : {projectId,profile,overrides,limits,origins,revision:saved.revision}
  return {...packet,digest:digest(packet)}
}

// Never infer successful execution from a configured route, local test or manual review.
function executionFacts(task,events,projection,client) {
  const {stage,status,id,projectId,baseline}=task
  const completed=task.results?.findLast(item=>item.stage===stage && item.baseline===baseline && !item.recoveredFrom)
  const last=events.findLast(event=>event.type==='stage_started' || event.type==='runtime_selected')
  const selected=last?.type==='runtime_selected' && last.data?.stage===stage ? last.data : null
  const unconfirmed=last?.type==='stage_started' && last.data?.stage===stage ||
    selected && selected.attemptId!==completed?.attemptId
  const result=unconfirmed ? null : completed
  const runtime=selected || result?.requestedRuntime
  const problem=['failed','blocked','interrupted'].includes(status) ? task.error : null
  const providerError=/^(codex|claude|gemini): (included_usage_exhausted|login_required|authentication_required|session_expired|personal_login_or_quota_unverified)$/i.exec(problem)
  const limit=/^(Claude subscription|Gemini) usage limit reached\. Retry after it resets\.$/i.exec(problem)
  const source=providerError?.[1].toLowerCase() || limit?.[1].split(' ')[0].toLowerCase() || runtime?.provider ||
    projection.rows.find(row=>row.stage===stage)?.provider
  const provider=['codex','claude','gemini'].includes(source)?source:null
  const model=value=>provider && typeof value==='string' && /^[a-zA-Z0-9._-]{1,100}$/.test(value) &&
    modelProviderHint(value)===provider && !/token|password|secret|credential|sk-proj-|ghp_|github_pat_/i.test(value) ? value : null
  const pending=status.startsWith('awaiting_') || status==='ready_for_manual_review'
  const scoped=scopedProfile(task)
  const unsupported=!(scoped || task.profile==='feature' && task.target==='workspace' || task.profile==='code-review' && task.target==='read')
  const tests=baseline && task.testEvidence?.baseline===baseline ? task.testEvidence.status : null
  const origin=task.subscriptionGrantDigest || (scoped && task.draftConnection)
  const mismatch=client && origin && origin!==digest([client,projectId])
  const providerBlock=limit || providerError?.[2].toLowerCase()==='included_usage_exhausted' ? 'subscription_quota' :
    providerError?.[2].toLowerCase()==='personal_login_or_quota_unverified' ? 'subscription_unverified' :
    providerError ? 'provider_login_required' : null
  const related=task.repeatedReviewId || task.parentTaskId || task.splitParentId
  return {
    originalId:task.objectiveId || related || id,
    ...(related && {parentId:related,relation:task.repeatedReviewId?'repeat_review':task.splitParentId?'split':'continuation'}),
    provider,requestedModel:model(runtime?.model || result?.requestedModel),effectiveModel:model(result?.reportedModel),
    localTests:['passed','failed'].includes(tests)?tests:'unverified',
    stageResult:result?'recorded':'unconfirmed',
    humanDecision:pending?'pending':'none',
    ...(providerBlock && {providerBlock}),
    ...(mismatch && {connectionBlock:'originating_connection_required'}),
    ...(!pending && ['blocked','failed','interrupted','revision_required'].includes(status) &&
      (task.fullAuto || unsupported) && {resumeBlock:task.fullAuto?'full_auto_hold':'unsupported_profile'})
  }
}

// Only the cached journal head can establish a current structured dispatch hold.
function currentBlock(store,task) {
  if(task.status!=='blocked')return null
  const journal=store.journal(task.id)
  const event=journal.last
  if(journal.integrity?.intact===false || event?.type!=='blocked' || event.taskId!==task.id ||
    event.data?.stage!==task.stage || !event.frame || digest(event.frame)!==digest(activityFrame(task)) ||
    !(Date.parse(event.at)>=Date.parse(task.updatedAt)))return null
  return event.data.reason
}

// Verify recorded application receipts only. Operational checks remain with the executor.
function appliedSimplification(store,task,limit) {
  const record=task.results?.at(-1)
  const proof=task.simplificationProof
  const {approval,digest:recorded,...plan}=task.plan || {}
  if(task.stage!=='simplify' || task.target!=='workspace' || record?.stage!=='simplify' ||
    !record.baseline || !task.baseline || !proof || proof.record!==digest(record) ||
    !recorded || approval?.digest!==recorded || digest(plan)!==recorded || proof.planDigest!==recorded ||
    proof.baseline!==record.baseline || proof.appliedBaseline!==task.baseline ||
    !Array.isArray(record.result?.proposals) || !Array.isArray(proof.proposals) ||
    !proof.proposals.length || proof.proposals.length>limit || proof.proposals.length!==record.result.proposals.length ||
    !Array.isArray(task.proposalIds))return null
  const ids=task.proposalIds.slice(-proof.proposals.length)
  if(ids.length!==proof.proposals.length || new Set(ids).size!==ids.length)return null
  const applied=new Map()
  for(const [index,receipt] of proof.proposals.entries()){
    if(!receipt?.id || receipt.id!==ids[index] || !receipt.digest)return null
    const proposal=store.get('proposals',receipt.id)
    if(proposal.id!==receipt.id || proposal.taskId!==task.id || proposal.projectId!==task.projectId ||
      proposal.target!=='workspace' || proposal.root!==task.cwd || proposal.status!=='applied' ||
      proposal.digest!==receipt.digest || proposalDigest(proposal)!==receipt.digest ||
      proposal.decision?.decision!=='approve' || proposal.decision.digest!==receipt.digest ||
      !Array.isArray(proposal.changes) || !proposal.changes.length || !Array.isArray(proposal.appliedPaths))return null
    for(const {path,after} of proposal.changes){
      if(applied.has(path) || !plan.paths.includes(path) || !proposal.appliedPaths.includes(path))return null
      applied.set(path,typeof after==='string' && Boolean(after.trim()))
    }
  }
  // Keep only the facts needed to distinguish overlap from eligible test verification.
  const {last,integrity,incompleteTest}=store.journal(task.id)
  const marker=last?.type==='resolution_verification_incomplete' ? last : incompleteTest
  const verificationIncomplete=integrity?.intact===true && marker?.anchored &&
    marker.taskId===task.id && marker.status===task.status && marker.data?.stage===task.stage &&
    marker.data.baseline===task.baseline && Date.parse(last.at)>=Date.parse(task.updatedAt) &&
    (marker===last || (last.type==='budget_increased' && last.frame?.plan===recorded &&
      last.frame.approvedPlan===recorded && last.frame.attempts===task.attempts &&
      digest(last.frame.proposals)===digest(task.proposalIds) && digest(last.data.after)===digest(task.limits)))
  return {applied,verificationIncomplete}
}

// Inspect only owned references. An incomplete inventory cannot establish a pending human decision.
function proposalState(store,task) {
  if(['closed','archived'].includes(task.organization?.state))return null
  const limit=16
  let ids=task.proposalIds || []
  let pending=false
  try {
    if(task.status==='awaiting_findings_decision' && task.stage==='simplify')
      return appliedSimplification(store,task,limit)
    if(!['awaiting_changes_approval','awaiting_artifact_approval','interrupted'].includes(task.status))return null
    if(task.status==='awaiting_artifact_approval'){
      if(!task.pendingArtifact)return null
      const artifact=store.get('artifacts',task.pendingArtifact)
      if(artifact.id!==task.pendingArtifact || artifact.taskId!==task.id || artifact.status!=='pending' ||
        !task.baseline || artifact.baseline!==task.baseline)return null
      const {digest:recorded,...body}=artifact
      if(recorded!==digest(body))return null
      if(!artifact.proposalId)return 'pending'
      ids=[artifact.proposalId]
    }
    if(!Array.isArray(ids))return null
    let complete=ids.length<=limit
    for(const id of ids.slice(-limit)){
      let proposal
      try { proposal=store.get('proposals',id) }
      catch { complete=false; continue }
      if(proposal.id!==id || proposal.taskId!==task.id || proposal.projectId!==task.projectId ||
        proposal.target!==task.target || (task.target==='workspace' && proposal.root!==task.cwd)){
        complete=false
        continue
      }
      if(['applying','recovery_required'].includes(proposal.status))return 'uncertain'
      if(['pending','deferred'].includes(proposal.status)){
        if(!proposal.digest || proposal.digest!==proposalDigest(proposal))complete=false
        else pending=true
      }
    }
    return complete && pending?'pending':null
  } catch { return null }
}

export function activitySummary(store,task,locale='pt-BR',client) {
  const {id,status,stage,projectId,profile,createdAt,updatedAt,limits,attempts}=task
  const events=store.stageUsageEvents(id)
  const budget=budgetView(task,events,store)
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
  const forecast=approvalForecast(task,store)
  const execution=executionFacts(task,events,projection,client)
  const routeGrant=task.pendingRouteChange?.grant
  const diagnostics=autonomyDiagnostics(task,budget,forecast,execution,{
    block:currentBlock(store,task),proposal:proposalState(store,task),now:Date.now(),
    routeMismatch:Boolean(client && routeGrant && routeGrant!==digest([client,projectId]))})
  return {id,status,stage,projectId,profile,createdAt,updatedAt,
    forecast,execution,autonomyDiagnostics:diagnostics,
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
