import {activityReplay} from './activity-replay.mjs'
import { dailyBudget, exhausted } from './daily-stage-budget.mjs'
import {stagePolicy} from './model-policy.mjs'
import { taskUsage, budgetStop, stageCalls, comparableHistory, unlimitedTokens, validTokenLimit } from './usage.mjs'
import { unlinkSync } from 'node:fs'
import { assert, digest, now, safePath, workspaceDigest } from './files.mjs'
import { assertProposalPath, buildProposal, proposalDigest } from './proposals.mjs'
import { documentationImpact, documentationSkill, documentationWritesExpand, findingOwner, guideInventory, hasUnusedGuideConsent, internalCorrectionPaths, isDocumentationScopeHold, omittedDocumentationPaths, proposalPaths, remediationTail, shortCorrectionPath } from './documentation.mjs'
import { validateStageContract } from './stage-contract.mjs'
import { skillPath } from './skill-paths.mjs'
import { resolveCatalogSkill } from './custom-activities.mjs'

// Forecast the configured route before triage, using the mandatory findings only.
export function remediationEstimate(task, store) {
  return remediationForecast(task,store)?.estimate ?? null
}

// A pending assessment replaces the documentation suffix independently of
// preceding correction groups. Only an unchanged baseline retains omissions.
function forecastSteps(task, stages, offset, {optional = 0, assessing = false, afterChange = false} = {}) {
  const steps = stages.map((stage,index) => ({stage,stageIndex:offset+index,conditional:index<optional}))
  const check = assessing ? -1 : stages.indexOf('documentation-check')
  if (!assessing && check < 0) return steps
  const after = steps.splice(check+1)
  const omitted = afterChange ? new Set() : omittedDocumentationPaths(task)
  for (const [kind,stage] of [['openApi','openapi'],['other','documentation']]) {
    const topic = task.plan?.documentation?.[kind]
    const previous = after.find(step => step.stage === stage)
    const reserved = kind==='other' && task.fullAuto && task.plan?.reservedGuides?.length && !task.reservedGuideUse
    const delegated = kind === 'other' && (reserved || hasUnusedGuideConsent(task))
    if (!delegated && topic?.status !== 'required' && (!previous || topic?.status === 'not_applicable')) continue
    if (!reserved && kind === 'other' && topic?.paths?.length && topic.paths.every(path => omitted.has(path))) continue
    steps.push({stage,stageIndex:offset+steps.length,conditional:true,reassessed:true})
  }
  for (const step of after) {
    if (['openapi','documentation'].includes(step.stage)) continue
    steps.push({...step,originalIndex:step.stageIndex,stageIndex:offset+steps.length})
  }
  return steps
}

// Workflows.next changes stages without rewriting customSteps. Resolve each
// possible suffix at its dispatch indices, including the short reconciliation
// that bypasses the assessment and retains the original indices.
function projectionSchedules(task, steps) {
  const required = steps.filter(step => !step.conditional)
  if (required.length === steps.length) return [steps]
  if (!task.customSteps?.length) return [steps,required]
  const schedules = [steps]
  for (const {stage} of steps.filter(step => step.reassessed)) {
    for (const schedule of schedules.slice()) {
      const index = schedule.findIndex(step => step.reassessed && step.stage === stage)
      schedules.push(schedule.slice(0,index).concat(schedule.slice(index+1).map(step =>
        ({...step,stageIndex:step.stageIndex-1}))))
    }
  }
  if (steps.some(step => step.conditional && !step.reassessed)) {
    schedules.push(required.map(step => ({...step,stageIndex:step.originalIndex ?? step.stageIndex})))
  }
  return schedules
}

function forecastRoute(task, prefix, tail, shortest) {
  const optional = shortest ? Math.max(0,tail.length-shortest.length) : 0
  const steps = prefix.map(stage => ({stage,stageIndex:task.stageIndex,conditional:false}))
    .concat(forecastSteps(task,tail,task.stages.length-tail.length,{optional,afterChange:true}))
  const stages = steps.map(step => step.stage)
  const projectedAttempts = task.attempts + stages.length
  const estimate = {stages, projectedAttempts, additionalAttempts:Math.max(0,projectedAttempts-task.limits.maxAttempts)}
  if (shortest || steps.some(step => step.conditional)) {
    estimate.confirmedStages = steps.filter(step => !step.conditional).map(step => step.stage)
    estimate.minimumAttempts = task.attempts + estimate.confirmedStages.length
    estimate.conditionalStages = steps.filter(step => step.conditional).map(step => step.stage)
  }
  return {estimate,steps}
}

// Workflows.next restores Quality before choosing the remediation tail. A local
// lint repair returns directly to its interrupted stage instead.
export function remediationWorkflow(task) {
  if (!task.continuationReview || task.localLintRepair || task.stages.includes('quality')) return task
  const review = task.stages.indexOf('review')
  return review < 0 ? task : {...task, stages:task.stages.toSpliced(review,0,'quality')}
}

export function pendingRequiredFindings(task) {
  const disposed = new Set((task.findingDecisions || [])
    .filter(item => item.baseline === task.baseline && item.decision !== 'remediate')
    .flatMap(item => item.ids))
  const pending = (task.results.at(-1)?.result.findings || []).filter(item => !disposed.has(item.id))
  const roots = new Set(pending.filter(item => item.severity === 'required').map(item => item.rootCauseKey).filter(Boolean))
  return pending.filter(item => item.severity === 'required' || roots.has(item.rootCauseKey))
}

export function expectsFindingBatches(task, findings) {
  if (task.results.at(-1)?.stage === 'validation.failure') return false
  const {plan,automaticHold,automaticHoldContext:hold} = task
  if (plan?.approval && ['quality','review'].includes(task.stage)) {
    if (automaticHold && hold?.kind === 'finding_scope' && hold.digest && hold.message === automaticHold) {
      // The hold digest belongs to the original mandatory selection, not a later subset.
      const original = task.results.at(-1)?.result.findings.filter(item => item.severity === 'required') || []
      if (original.length === findings.length && original.every((item,index) => item.id === findings[index].id)) return true
    }
    if (findings.some(item => item.repairPaths?.some(path =>
      !plan.paths?.includes(path) || plan.documentation?.other?.paths?.includes(path) ||
      (item.remediationSkill === 'repo-openapi-docs') !== Boolean(plan.documentation?.openApi?.paths?.includes(path))))) return true
  }
  // Delegation alone does not select a route. A budget increase leaves the
  // ordinary decision pending. Started batches are handled by the active route.
  return false
}

// External evidence names affected files. Only the approved plan assigns their owners.
export function externalFailureBatches(task,findings,frozen) {
  const {approval,digest:recorded,...plan} = task.plan || {}
  assert(recorded && approval?.digest === recorded && digest(plan) === recorded &&
    !task.hookRecovery && !task.localLintRepair && !task.findingBatches?.length,
    'Review the approved plan before recording external repairs.')
  const omitted = omittedDocumentationPaths(task)
  const artifacts = new Set((plan.externalArtifacts || []).map(item=>item.path))
  const implementation = proposalPaths({...task,stage:'remediate',remediationSkill:null})
    .filter(path=>!artifacts.has(path) && !omitted.has(path))
  const owners = [['remediate',implementation],['openapi',plan.documentation?.openApi?.paths || []],
    ['documentation',plan.documentation?.other?.paths || []]]
  const batches = owners.map(([stage])=>({stage,paths:[],findings:[]}))
  for (const finding of findings) {
    const paths = finding.repairPaths?.length ? [...new Set(finding.repairPaths)] : implementation
    assert(paths.length,'No authorized implementation path for this external failure.')
    for (const path of paths) {
      const matches = owners.filter(([,allowed])=>allowed.includes(path))
      assert(plan.paths.includes(path) && matches.length === 1 && !omitted.has(path) && !artifacts.has(path),
        'External correction requires an unambiguous approved path outside omissions and generated artifacts.')
      const batch = batches.find(item=>item.stage === matches[0][0])
      if (!batch.paths.includes(path)) batch.paths.push(path)
      if (!batch.findings.includes(finding)) batch.findings.push(finding)
    }
  }
  const selected = batches.filter(batch=>batch.paths.length)
  assert(selected.length,'No authorized external correction route.')
  if (frozen) for (const {stage} of selected) {
    if (stage === 'openapi') documentationSkill(task.project,frozen)
    else {
      const skill = task.project.skills?.[stage]
      if (skill) assert(frozen.files.some(file=>file.path === skillPath(frozen.files,skill)) ||
        !!resolveCatalogSkill(frozen,skill)?.path,'Required correction skill is missing from the frozen source.')
    }
  }
  return selected
}

// A group can return no proposal. Only actual or pending changes are mandatory
// paths. The remaining groups bound which additional paths could be applied.
function possibleCorrectionPaths(task, pending) {
  if (task.findingBatches?.length) {
    const groups = task.findingBatches.slice(Number(pending))
    if (groups.some(group => !Array.isArray(group.paths))) return null
    const reserved = task.plan?.documentation
    return groups.flatMap(group => {
      const allowed = group.stage === 'remediate'
        ? proposalPaths({...task,stage:'remediate',findingBatches:null,remediationSkill:null})
        : reserved?.[group.stage === 'openapi' ? 'openApi' : 'other']?.paths
      return group.paths.filter(path => allowed?.includes(path))
    })
  }
  if (!task.plan?.paths || !task.plan.documentation?.openApi?.paths || !task.plan.documentation?.other?.paths) return null
  const paths = pending ? [] : proposalPaths(task)
  return task.pendingDocumentationRemediation ? [...paths,...task.plan.documentation.openApi.paths] : paths
}

export function correctionCandidates(task, store, pending = false) {
  const paths = possibleCorrectionPaths(task,pending)
  if (paths === null) return {paths:null,short:null}
  if (task.documentationOnlyRemediation) return {paths,short:paths}
  if (!task.reviewDelta || !task.documentation || task.hookRecovery || task.localLintRepair) return {paths,short:[]}
  const short = paths.filter(path => shortCorrectionPath(task,path))
  if (!pending && !task.reviewDelta.paths?.length && !task.reviewDelta.proposalIds?.length &&
      !task.pendingDocumentationRemediation && !(task.findingBatches?.length > 1) && task.stage === 'remediate') {
    // No earlier correction can replace the original source in this group.
    const original = task.reviewDelta.fromBaseline
    if (!original || original === task.baseline) short.push(...internalCorrectionPaths(store,task,paths))
  }
  return {paths,short:[...new Set(short)]}
}

function shortestCorrectionTail(task, paths, pending, unresolved, internal, store) {
  if (task.localLintRepair || !task.reviewDelta || !task.documentation || task.hookRecovery) return null
  if (!unresolved) return internal ? remediationTail(task,paths,true) : null
  if (paths.length) return paths.every(path => shortCorrectionPath(task,path)) ? remediationTail(task,paths) : null
  const {short} = correctionCandidates(task,store,pending)
  // Older records without path ownership retain an explicitly conditional range.
  if (short === null || short.length) return remediationTail({...task,documentationOnlyRemediation:true})
  return null
}

function remediationForecast(task, store) {
  task = remediationWorkflow(task)
  const pending = task.status === 'awaiting_changes_approval'
  const active = task.stage === 'remediate' || (task.findingBatches?.length && task.findingBatches[0].stage === task.stage)
  if (active && task.stages?.length && (pending || ['queued','running','blocked','interrupted','failed','awaiting_answers'].includes(task.status))) {
    // The configured stage index still identifies the interrupted review.
    const remaining = task.findingBatches?.length ? task.findingBatches.map(batch => batch.stage)
      : task.pendingDocumentationRemediation ? ['remediate','remediate'] : ['remediate']
    if (pending || task.status === 'running') remaining.shift()
    // A later group can still carry the preceding proposal fields until it returns.
    const proposed = pending ? task.proposedRemediationPaths : null
    const paths = task.reviewDelta ? [...(task.reviewDelta.paths || []), ...(proposed || [])] : []
    const unresolved = !proposed || remaining.length > 0
    const tail = task.localLintRepair ? task.stages.slice(task.stageIndex) : remediationTail(task,unresolved ? [] : paths)
    const internal = !unresolved && task.proposedInternalCorrection && !task.reviewDelta?.paths?.length && !task.reviewDelta?.proposalIds?.length
    const shortest = shortestCorrectionTail(task,paths,pending,unresolved,internal,store)
    return forecastRoute(task,remaining,tail,shortest)
  }
  if (task.status !== 'awaiting_findings_decision' || !task.plan || task.target !== 'workspace' || !task.stages?.length) return null
  const findings = pendingRequiredFindings(task)
  if (!findings.length) return null
  if (task.results.at(-1)?.stage === 'validation.failure') {
    try {
      const groups = externalFailureBatches(task,findings).map(batch=>batch.stage)
      return forecastRoute(task,groups,remediationTail({...task,documentationOnlyRemediation:false}))
    } catch { return null }
  }
  const review = ['quality','review'].includes(task.stage)
  const grouped = expectsFindingBatches(task,findings)
  // Ordinary task.findings and findings.select route by skill, including Markdown
  // already approved as implementation. Only grouped decisions classify each path.
  const owners = new Set(findings.flatMap(item => grouped && item.repairPaths?.length
    ? item.repairPaths.map(path => findingOwner(task.plan,item,path))
    : [item.remediationSkill === 'repo-openapi-docs' ? 'openapi' : 'remediate']))
  const prefix = grouped ? ['remediate','openapi','documentation'].filter(stage => owners.has(stage))
    : Array(owners.size).fill('remediate')
  // Non-review decisions, including external validation at done, have no review delta.
  if (!review) return forecastRoute(task,prefix,remediationTail({...task,documentationOnlyRemediation:false}))
  // Scope approval promotes selected documentation topics before reconciliation.
  // Forecast that classification without changing the approved paths or decision.
  if (grouped) {
    const documentation = {...task.plan.documentation}
    for (const [stage,kind] of [['openapi','openApi'],['documentation','other']]) {
      if (owners.has(stage)) documentation[kind] = {...documentation[kind],status:'required'}
    }
    task = {...task,plan:{...task.plan,documentation}}
  }
  const implementation = owners.has('remediate')
  const docOnly = !implementation && (grouped || task.documentation) && !task.hookRecovery
  const tail = remediationTail({...task, documentationOnlyRemediation:docOnly})
  let shortest = null
  if (implementation && task.documentation && !task.hookRecovery) {
    if (grouped) {
      // Scope approval may still reserve a specialist-only correction.
      shortest = remediationTail({...task,documentationOnlyRemediation:true})
    } else {
      // Mirror the ordinary findings decision before it creates the review delta.
      // Implementation Markdown stays writable by remediate, with full reconciliation.
      const correction = {...task,stage:'remediate',remediationSkill:null,
        documentationOnlyRemediation:false,findingBatches:null,
        pendingDocumentationRemediation:owners.has('openapi') ? {findings} : null,
        reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]}}
      shortest = shortestCorrectionTail(correction,[],false,true,false,store)
    }
  }
  return forecastRoute(task,prefix,tail,shortest)
}
export function scheduledActivityModel(store,key) {
  if (!store?.get || !key) return null
  try {
    const record = store.get('scheduled-models',key)
    return record?.pending ? record : null
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

export function projectForStart(project,settings) {
  if (settings == null) return project
  const {activityModel,...inherited} = project
  return Object.keys(settings).length ? {...inherited,activityModel:settings} : inherited
}

export function stageProjection(task, usage, used, estimate, correctionSteps = estimate ? remediationForecast(task)?.steps : null, store, models = new Map()) {
  if (estimate) task = remediationWorkflow(task)
  const done = ['completed','ready_for_manual_review','incomplete'].includes(task.status) || ['closed','archived'].includes(task.organization?.state)
  const offset = (task.stageIndex ?? 0) + Number(['awaiting_plan_approval','awaiting_changes_approval','running'].includes(task.status) && !task.lintProposalId)
  const assessing = task.stage === 'documentation-check' && task.status === 'running' && !task.lintProposalId
  const afterChange = task.status === 'awaiting_changes_approval' || ['execute','simplify'].includes(task.stage)
  let steps = done ? [] : correctionSteps ?? forecastSteps(task,(task.stages || []).slice(offset),offset,{assessing,afterChange})
  const samples = new Map()
  const seen = new Set()
  for (const row of usage.stages) {
    if (!row.usage || row.attemptId && seen.has(row.attemptId)) continue
    if (row.attemptId) seen.add(row.attemptId)
    const key = JSON.stringify([row.stage,row.provider,models.get(row) ?? null])
    const tokens = row.usage.total - (usage.tokenBasis === 'uncached_output' ? row.usage.cached ?? 0 : 0)
    const prior = samples.get(key)
    samples.set(key,{low:Math.min(prior?.low ?? tokens,tokens),high:Math.max(prior?.high ?? tokens,tokens),count:(prior?.count || 0)+1,
      unknownCache:Boolean(prior?.unknownCache || row.usage.cached === null && row.usage.input)})
  }
  let history
  const historical = new Map()
  const resolve = ({stage,stageIndex,conditional}) => {
    const context = {...task,stageIndex}
    const {provider,model} = stagePolicy(task.project || {},stage,task.risk,{},context)
    const key = JSON.stringify([stage,provider,model ?? null])
    let sample = samples.get(key)
    if (!sample && store && !done && model) {
      if (!historical.has(key)) {
        history ??= comparableHistory(store,task)
        const matching = history.filter(row=>row.stage===stage && row.provider===provider && row.model===model)
        const values = matching.map(({usage:record})=>record.total-(usage.tokenBasis==='uncached_output'?record.cached ?? 0:0))
        historical.set(key,values.length?{low:Math.min(...values),high:Math.max(...values),count:values.length,
          unknownCache:matching.some(row=>row.usage.cached===null && row.usage.input>0),source:'local_history'}:null)
      }
      sample = historical.get(key)
    }
    return {stage,provider,conditional,sample:sample || null}
  }
  if (!estimate && task.status === 'awaiting_plan_approval') {
    const plan = task.plan
    if (task.target === 'workspace' && plan?.paths?.length &&
        (!plan.documentation || ['openApi','other'].every(kind => Array.isArray(plan.documentation[kind]?.paths)))) {
      // Skipped stages retain their slots in the configured sequence.
      const writable = proposalPaths({...task,stage:'execute'})
      const generated = new Set((plan.externalArtifacts || []).map(item => item.path))
      const canSimplify = writable.some(path => !generated.has(path))
      steps = steps.filter(step => (step.stage !== 'execute' || writable.length > 0) &&
        (step.stage !== 'simplify' || canSimplify))
    }
  }
  const schedules = projectionSchedules(task,steps).map(schedule => schedule.map(resolve))
  const rows = schedules[0]
  const totals = schedules.map(schedule => {
    const counts = {}
    let low = 0, high = 0, unknown = 0
    for (const row of schedule) {
      counts[row.provider] = (counts[row.provider] || 0) + 1
      if (!row.sample) unknown++
      else {
        low += row.sample.low
        high += row.sample.high
      }
    }
    return {counts,low,high,unknown}
  })
  // Provider maxima can come from different schedules. Never add those maxima
  // together to estimate attempts or tokens for a single execution.
  const calls = {}, minimumCalls = {}
  for (const provider of new Set(totals.flatMap(total => Object.keys(total.counts)))) {
    const counts = totals.map(total => total.counts[provider] || 0)
    calls[provider] = Math.max(...counts)
    const minimum = Math.min(...counts)
    if (minimum) minimumCalls[provider] = minimum
  }
  const low = Math.min(...totals.map(total => total.low))
  const high = Math.max(...totals.map(total => total.high))
  const unknownStages = Math.max(...totals.map(total => total.unknown))
  const attempts = task.attempts || 0
  const rounds = (task.remediationRounds || 0) + Number(Boolean(estimate) && task.status === 'awaiting_findings_decision')
  const limits = task.limits
  const risks = {attempts:attempts+rows.length > limits.maxAttempts,
    rounds:rounds > limits.maxRemediationRounds,
    providers:Object.keys(calls).filter(key => limits.maxCallsPerProvider && (used[key] || 0)+calls[key] > limits.maxCallsPerProvider),
    tokens:!unlimitedTokens(limits.tokens) && usage.budgetTokens+high > limits.tokens}
  return {rows,calls,minimumCalls,used,minimumAttempts:attempts+rows.filter(row => !row.conditional).length,
    projectedAttempts:attempts+rows.length,rounds,countedTokens:usage.budgetTokens,
    tokens:{low,high:unknownStages ? null : high,observedHigh:high,unknownStages,
      uncertain:Boolean(unknownStages || usage.unattributed || usage.unknownCacheInput || schedules.some(schedule => schedule.some(row => row.sample?.unknownCache || row.sample?.count < 2)))},
    risks,warning:Boolean(risks.attempts || risks.rounds || risks.providers.length || risks.tokens)}
}

export function budgetView(task, events = [], store, scheduled = scheduledActivityModel(store,task.id)?.settings) {
  // Keep model identities private to projection. Historical usage and approval
  // digests continue to describe the stored activity, including prior attempts.
  const models = new Map()
  const usage = taskUsage(task, events, models)
  const stopReason = budgetStop(task,events)
  const used = stageCalls(events)
  const calls = task.limits.maxCallsPerProvider ? {callsByProvider:used,blockedProvider:task.budgetProvider} : {}
  const {estimate = null, steps = null} = remediationForecast(task,store) ?? {}
  const effective = scheduled == null ? task : {...task,project:projectForStart(task.project,scheduled)}
  const projection = stageProjection(effective,usage,used,estimate,steps,store,models)
  return { usage, ...calls, limits: task.limits, tokens: usage.total, attempts: task.attempts, projection,
    exhausted: Boolean(stopReason), stopReason, tokenPolicy: usage.tokenPolicy, remediationEstimate:estimate,
    digest: digest([task.id, task.status, task.stage, task.limits, task.tokens, task.attempts, task.runtime, usage, calls]) }
}
function increasedLimits(task, input) {
  assert(input && Object.keys(input).every(key => ['tokens','maxAttempts','maxRemediationRounds','minutes','tokenBasis','maxCallsPerProvider'].includes(key)), 'Select supported budget limits.')
  const limits = { ...task.limits, ...input }
  assert(validTokenLimit(limits.tokens) && (unlimitedTokens(limits.tokens) ||
    (!unlimitedTokens(task.limits.tokens) && limits.tokens>=task.limits.tokens)), 'Budget limits may only increase within supported bounds.')
  for (const [key, max] of [['maxAttempts',50],['minutes',180]]) {
    assert(Number.isInteger(limits[key]) && limits[key] >= task.limits[key] && limits[key] <= max, 'Budget limits may only increase within supported bounds.')
  }
  if (Object.hasOwn(input,'maxCallsPerProvider')) {
    assert(Number.isInteger(input.maxCallsPerProvider) && input.maxCallsPerProvider >= task.limits.maxCallsPerProvider &&
      input.maxCallsPerProvider <= 50, 'Provider call limit may only increase within supported bounds.')
  }
  if (input.maxRemediationRounds !== undefined) {
    assert(Number.isInteger(input.maxRemediationRounds) && limits.maxRemediationRounds >= task.limits.maxRemediationRounds &&
      limits.maxRemediationRounds <= (task.profile === 'hotfix' ? 1 : 5), 'Invalid remediation round limit.')
  }
  assert(['total','uncached_output'].includes(limits.tokenBasis||'total'), 'Invalid token budget basis.')
  assert(limits.maxAttempts > task.attempts, 'The stage limit must exceed recorded attempts.')
  return limits
}
export function canReuseDocumentationAssessment(task) {
  if (task.stage !== 'documentation-check' || task.status !== 'revision_required' || !isDocumentationScopeHold(task.error)) return false
  const record = task.results.at(-1)
  if (record?.stage !== task.stage || record.baseline !== task.baseline) return false
  const result = record.result
  if ([result.questions, result.findings, result.proposals, result.uncertainties].some(items => items?.length)) return false
  const topics = [result.documentation?.openApi, result.documentation?.other]
  return topics.some(item => item?.status === 'current') && topics.every(item => ['current','not_applicable'].includes(item?.status))
}
// A plan rejected only for its documentation impact keeps its recorded output as history.
// Retry stays limited to read-only plan rows that reproduce the recorded error.
function rejectedDocumentationPlan(task) {
  if (!/^Invalid documentation impact: (?:openApi|other)$/.test(task.error || '') || task.results.at(-1)?.stage !== 'plan' ||
    !task.results.every(row => row.baseline === task.baseline)) return false
  const rows = task.results.filter(row => row.stage !== 'intake')
  return rows.every((row, index) => {
    const result = row.result || {}
    if (row.stage !== 'plan' || [result.proposals, result.questions, result.uncertainties].some(items => items?.length)) return false
    try { documentationImpact(result.documentation, Array.isArray(result.paths) ? result.paths : []) }
    catch (error) { return index === rows.length - 1 ? error.message === task.error : error.message.startsWith('Invalid documentation impact: ') }
    return false
  })
}
export class TaskRecovery {
  constructor(store, workflows) { this.store=store; this.workflows=workflows }
  paused(key) {
    const task=this.store.get('tasks',key)
    assert(!['running','queued','completed','ready_for_manual_review'].includes(task.status) && !['closed','archived'].includes(task.organization?.state), 'Select a paused active task.')
    assert(!this.workflows.active.has(key) && !this.workflows.reserved.has(task.cwd), 'The workspace is active.')
    return task
  }
  planRetryPreview(input) {
    const task=this.paused(input.taskId)
    const preserve=input.preserveQuestions===true
    const open=(task.questionCheckpoints||[]).filter(q=>q.status==='open')
    if(preserve){
      assert(input.tokens===undefined && task.runtime?.digest && task.runtime.digest!==this.workflows.runtime.digest &&
        task.questions?.length && open.length===task.questions.length && task.results.at(-1)?.stage==='plan' &&
        open.every(q=>q.stage==='plan' && q.baseline===task.baseline && task.questions.includes(q.text)) &&
        task.questions.every(text=>open.some(q=>q.text===text)) &&
        this.workflows.reservationHistoryIntact(task.id),'Check unanswered planning questions and runner change.')
    }
    assert(task.projectId===input.projectId && task.profile==='feature' && task.target==='workspace' &&
      task.contractVersion===2 && task.status===(preserve?'awaiting_answers':'failed') && task.stage==='plan' && task.stages[task.stageIndex]==='plan' &&
      !task.plan && !task.pendingOutput && !task.proposalIds.length && !task.autoConduct && !task.delegateLintFixes &&
      !task.delegateProposals && !task.currentResearch && !task.splitId && !task.splitParentId &&
      (task.results.every(row=>(row.stage==='intake' || (preserve && row.stage==='plan')) && row.baseline===task.baseline) ||
        (!preserve && rejectedDocumentationPlan(task))) &&
      (preserve || (!task.questions?.length && !open.length)),'Select a failed feature plan without unresolved decisions or writes.')
    const workspace=this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    const frozen=this.store.get('snapshots',task.snapshotId)
    assert(workspace.path===task.cwd && workspaceDigest(task.cwd)===task.baseline &&
      digest(frozen.files)===frozen.digest && !this.workflows.instructionStatus(task).changed,'Planning evidence changed.')
    const replay=activityReplay(this.store,task)
    const last=replay.attempts.at(-1)
    const provider=stagePolicy(task.project,'plan',task.risk,{},task).provider
    assert(replay.consistent && !replay.applied.length && last?.stage==='plan' && last.provider===provider &&
      ['codex','claude','gemini'].includes(provider) && !this.store.forTasks('proposals',new Set([task.id])).length,
      'Check the planning history and provider.')
    const events=this.store.stageUsageEvents(task.id)
    const calls=stageCalls(events)[provider]
    const usage=taskUsage(task,events)
    const tokens=input.tokens===undefined ? task.limits.tokens : input.tokens
    const available=unlimitedTokens(task.limits.tokens)
      ? input.tokens===undefined
      : validTokenLimit(tokens) && !unlimitedTokens(tokens) && tokens>=task.limits.tokens && tokens>usage.budgetTokens
    assert(Number.isInteger(calls) && calls<50 && task.attempts<50 && available,'Choose an available planning budget.')
    const limits=preserve ? task.limits : {...task.limits,maxAttempts:task.attempts+1,maxCallsPerProvider:calls+1,
      tokens,tokenPolicy:'pause_before_call',autoRepair:false}
    const packet={taskId:task.id,projectId:task.projectId,stage:'plan',provider,revision:task.baseSha,baseline:task.baseline,
      instructionDigest:frozen.digest,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime,
      ...(preserve && {preserveQuestions:true,questions:task.questions,workspaceId:task.workspaceId}),
      previousLimits:task.limits,limits,recordedTokens:usage.budgetTokens,stateDigest:digest(task),history:replay.integrity?.hash}
    return {...packet,digest:digest(packet)}
  }
  preparePlanRetry(input) {
    const packet=this.planRetryPreview(input)
    assert(input.digest===packet.digest && input.acceptRuntime===true && input.confirm===true && input.note?.trim(),
      'Confirm the planning runner and exact limits.')
    const task=this.store.get('tasks',packet.taskId)
    if(packet.preserveQuestions){
      task.runtime=packet.currentRuntime
      this.workflows.save(task,'planning_runner_accepted',{previousRuntime:packet.previousRuntime,currentRuntime:task.runtime,
        digest:packet.digest,note:input.note.trim()})
      return {id:task.id,status:task.status,stage:task.stage}
    }
    task.budgetDecisions ||= []
    task.budgetDecisions.push({at:now(),before:task.limits,after:packet.limits,note:input.note,digest:packet.digest})
    task.runtime=packet.currentRuntime
    task.limits=packet.limits
    task.status='draft'
    task.error=null
    delete task.budgetProvider
    this.workflows.save(task,'plan_retry_prepared',packet)
    return {id:task.id,status:task.status,stage:task.stage}
  }
  budget(input) {
    const task=this.paused(input.taskId)
    assert(input.digest === budgetView(task,this.store.stageUsageEvents(task.id)).digest, 'Budget changed. Review the current limits.')
    assert(input.note?.trim(), 'Record the budget decision reason.')
    const before={...task.limits};task.limits=increasedLimits(task,input.limits)
    task.budgetDecisions ||= [];task.budgetDecisions.push({at:now(),before,after:task.limits,note:input.note.trim(),digest:input.digest})
    this.workflows.save(task,'budget_increased',{before,after:task.limits,note:input.note.trim()})
    return task
  }
  omissionPreview(key) {
    const task=this.paused(key)
    assert(task.schemaVersion===1 && task.target==='workspace' && task.stage==='documentation' && task.status==='revision_required', 'Select a rejected documentation stage.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(task.stages[task.stageIndex]===task.stage && workspaceDigest(task.cwd)===task.baseline, 'Workspace or stage changed.')
    const {approval,digest:planDigest,...plan}=task.plan||{}
    assert(approval?.digest===planDigest && digest(plan)===planDigest, 'The approved plan changed.')
    const frozen=this.store.get('snapshots',task.snapshotId)
    assert(frozen.digest===task.plan.instructionDigest && digest(frozen.files)===frozen.digest, 'Frozen instructions changed.')
    const proposals=(task.proposalIds||[]).map(id=>this.store.get('proposals',id))
    assert(proposals.every(proposal=>['applied','rejected'].includes(proposal.status)), 'Resolve pending proposal decisions first.')
    const rejected=proposals.filter(proposal=>proposal.status==='rejected' && !(task.documentationDecisions||[]).some(decision=>decision.proposalId===proposal.id&&decision.baseline===task.baseline))
    assert(rejected.length,'No rejected documentation to omit.')
    const allowed=task.documentation?.other?.paths||[]
    for(const proposal of rejected){
      assert(proposalDigest(proposal)===proposal.digest && proposal.decision?.digest===proposal.digest && proposal.decision.decision==='reject', 'Rejected proposal changed.')
      assert(proposal.changes.length && proposal.changes.every(change=>allowed.includes(change.path)&&task.plan.documentation.other.paths.includes(change.path)), 'Only rejected approved documentation can be omitted.')
    }
    const packet={taskId:key,baseline:task.baseline,planDigest,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime,
      proposals:rejected.map(proposal=>({id:proposal.id,digest:proposal.digest,paths:proposal.changes.map(change=>change.path),rejection:proposal.decision})),nextStage:task.stages[task.stageIndex+1]||'done'}
    packet.digest=digest([task,frozen.digest,proposals,packet])
    return packet
  }
  omitDocumentation(input) {
    const preview=this.omissionPreview(input.taskId)
    assert(input.digest===preview.digest && input.note?.trim() && input.acceptRuntime===true, 'Confirm the displayed documentation omission.')
    const task=this.store.get('tasks',input.taskId)
    task.documentationDecisions ||= []
    for(const proposal of preview.proposals)task.documentationDecisions.push({decision:'omit',proposalId:proposal.id,proposalDigest:proposal.digest,paths:proposal.paths,baseline:task.baseline,note:input.note.trim(),originalRejection:proposal.rejection,at:now(),digest:preview.digest,previousRuntime:preview.previousRuntime,currentRuntime:preview.currentRuntime})
    task.runtime=this.workflows.runtime;task.error=null
    this.workflows.next(task)
    this.workflows.save(task,'documentation_omission_accepted',{digest:preview.digest,paths:preview.proposals.flatMap(proposal=>proposal.paths),note:input.note.trim()})
    this.workflows.pump()
    return task
  }
  verifyGuideAuthority(task, preview, proposal) {
    const amended = task.guideAmendment
    const original = amended ? task.planRevisions?.at(-1)?.plan : task.plan
    const {approval,digest:recorded,...body} = original || {}
    const consent = approval?.guideConsent
    const frozen = this.store.get('snapshots',task.snapshotId)
    const events = this.store.events(task.id)
    const approved = events.findLast(event => event.type === 'plan_approved')
    const replay = activityReplay(this.store,task)
    assert(consent && !task.guideRevoked && task.autoConduct && task.delegateProposals &&
      approval.actor === 'local_operator' && approval.conduct === 'automatic' && approval.digest === recorded &&
      recorded === digest(body) && consent.planDigest === recorded && consent.taskId === task.id &&
      consent.baseline === original.baseline && consent.instructionDigest === frozen.digest &&
      original.instructionDigest === frozen.digest && digest(frozen.files) === frozen.digest &&
      approved && digest(approved.data) === digest(approval) && replay.consistent &&
      !events.slice(events.indexOf(approved)+1).some(event => event.type === 'proposal_delegation_changed' &&
        (!event.data.enabled || !event.data.autoConduct)), 'Review the original guide authorization.')
    assert(!task.feedbackProtocol && !task.plan.feedback && !task.source?.feedback && !task.automaticHold &&
      !task.questions?.length && !task.questionCheckpoints?.some(item => item.status === 'open') &&
      !task.pendingOutput && !task.pendingRecipient && !task.pendingTriage && !task.currentResearch &&
      !task.hookRecovery && !task.nativeHookCheckpoint && !task.findingBatches?.length &&
      !task.documentationDecisions?.length && !task.externalArtifacts?.length && !task.plan.externalArtifacts?.length &&
      !task.plan.details?.deletionPaths?.some(path => consent.files.some(file => file.path === path)) &&
      !pendingRequiredFindings(task).length && !this.workflows.instructionStatus(task).changed &&
      !this.workflows.scheduledModel(task.id) && !['closed','archived'].includes(task.organization?.state),
      'Resolve outstanding decisions before delegating documentation.')
    this.workflows.assertRuntime(task)
    this.workflows.checkDependencies(task)
    this.workflows.verifyProtectedExecution(task)
    const runtime = stagePolicy(task.project,'documentation',task.risk,{},task)
    const {provider} = runtime
    assert(consent.provider === provider && consent.policy === this.workflows.subscriptionPolicy(task) &&
      consent.model === digest(task.project.activityModel ?? {}) && consent.grant === (task.subscriptionGrantDigest ?? null) &&
      (!task.subscriptionStartDigest || task.subscriptionPolicyDigest === consent.policy &&
        task.subscriptionModelDigest === consent.model && task.subscriptionRecipients?.some(row => row.stage === 'documentation' && row.provider === provider)) &&
      !this.workflows.requiresDecisionsRouting(task,[runtime],this.workflows.decisions?.config() || {}),
      'Confirm the documentation execution recipient again.')
    const records = task.proposalIds.map(id => this.store.get('proposals',id))
    assert(records.every(item => item.taskId === task.id && item.root === task.cwd && item.target === 'workspace' &&
      item.digest === proposalDigest(item) && (item.status === 'applied' && replay.applied.includes(item.id) ||
        proposal && item.status === 'pending' && amended.proposals?.some(row => row.id === item.id && row.digest === item.digest))) &&
      replay.applied.every(id => task.proposalIds.includes(id)), 'Review the proposal history before changing scope.')
    const inventoryTask = amended ? {...task,plan:original,planRevisions:[],guideAmendment:undefined} : task
    const inventory = guideInventory(inventoryTask,frozen,original)
    const verify = path => {
      const file = consent.files.find(item => item.path === path)
      const current = inventory.find(item => item.path === path)
      assert(file && current && digest(file) === digest(current), 'A guide is outside the selection or has changed.')
    }
    if (proposal) {
      const {approval:currentApproval,digest:currentDigest,...currentPlan} = task.plan
      const receipt = events.findLast(event => event.type === 'documentation_scope_amended')
      assert(amended && amended.planDigest === currentDigest && currentDigest === digest(currentPlan) &&
        currentApproval.digest === currentDigest && currentApproval.actor === 'delegated_documentation' &&
        currentApproval.amendmentDigest === amended.digest && receipt?.data.digest === amended.digest &&
        receipt.data.authorization === digest(consent) && amended.authorization === digest(consent) &&
        amended.assessment === digest(task.results.findLast(item => item.stage === 'documentation-check')) &&
        task.stage === 'documentation' && amended.proposals?.some(item => item.id === proposal.id && item.digest === proposal.digest) &&
        proposal.changes.every(change => amended.added.includes(change.path) && proposalPaths(task).includes(change.path) &&
          typeof change.before === 'string' && typeof change.after === 'string' && !change.after.includes('\0')),
        'Review this documentation proposal separately.')
      for (const change of proposal.changes) verify(change.path)
      return
    }
    const impact = preview.impact
    const added = preview.scope.added
    assert(!amended && !task.planRevisions?.length && preview.priorDigest === recorded &&
      impact.openApi.status !== 'required' && impact.other.status === 'required' && added.length &&
      added.length === impact.other.paths.length && new Set(impact.other.paths).size === added.length &&
      impact.other.paths.every(path => added.includes(path)) &&
      digest(preview.plan.documentation.openApi) === digest(original.documentation.openApi) &&
      digest(preview.scope.implementation) === digest(proposalPaths({...task,stage:'execute'})) &&
      !task.results.at(-1).result.uncertainties?.length && !task.results.at(-1).result.proposals?.length &&
      !exhausted(dailyBudget(this.store)) && !budgetStop(task,this.store.stageUsageEvents(task.id),provider) &&
      task.attempts < task.limits.maxAttempts, 'Review this documentation extension manually.')
    for (const path of added) verify(path)
    return consent
  }
  amendmentPreview(key) {
    const task = this.paused(key)
    this.workflows.assertRuntime(task)
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(task.target==='workspace' && task.stages[task.stageIndex]===task.stage, 'Select the current workspace stage.')
    const record = task.results.at(-1)
    assert(task.status==='revision_required' && task.stage==='documentation-check' && isDocumentationScopeHold(task.error) &&
      record?.stage===task.stage && record.baseline===task.baseline && workspaceDigest(task.cwd)===task.baseline, 'Select the current documentation scope hold.')
    const {approval,digest:priorDigest,...prior} = task.plan
    assert(approval?.digest===priorDigest && digest(prior)===priorDigest, 'Approved plan changed.')
    const impact = documentationImpact(record.result.documentation,record.result.paths,true)
    assert(!record.result.questions?.length && !Object.values(impact).some(item=>item.status==='human_decision'), 'Resolve open documentation decisions first.')
    assert(documentationWritesExpand(impact,prior.documentation), 'No documentation extension to approve.')
    const documentation = structuredClone(prior.documentation)
    const implementation = prior.paths.filter(path=>!['other','openApi'].some(kind=>documentation[kind].paths.includes(path)))
    for (const kind of ['openApi','other']) {
      const next = impact[kind]
      if (next.status!=='required') continue
      for (const path of next.paths) {
        safePath(task.cwd,path)
        assertProposalPath(task.project,'workspace',path,next.paths)
        assert(!implementation.includes(path) && (!task.splitOwnedPaths || task.splitOwnedPaths.includes(path)), 'Documentation would change existing file ownership: '+path)
      }
      documentation[kind] = {...next,paths:[...new Set([...documentation[kind].paths,...next.paths])],
        targets:[...new Set([...documentation[kind].targets,...next.targets])]}
    }
    const paths = [...new Set([...prior.paths,...documentation.openApi.paths,...documentation.other.paths])]
    documentationImpact(documentation,paths)
    if (impact.openApi.status==='required') documentationSkill(task.project,this.store.get('snapshots',task.snapshotId))
    const plan = {...prior,paths,documentation,baseline:task.baseline}
    const scope = {implementation, openApi:documentation.openApi.paths,other:documentation.other.paths,
      added:paths.filter(path=>!prior.paths.includes(path)),retained:prior.paths,removed:[]}
    const checks = {retainedAssessment:record.stage, stagesAfterDocumentation:task.stages.slice(task.stageIndex+1).filter(stage=>['quality','review','understanding'].includes(stage))}
    const preview = {taskId:key,priorDigest,baseline:task.baseline,plan,scope,impact,checks,
      operatorDigest:digest(task),assessmentDigest:digest(record),currentPlan:task.plan}
    return {...preview,digest:digest(preview)}
  }
  amendDocumentation(input, actor = 'local_operator') {
    const preview = this.amendmentPreview(input.taskId)
    assert(input.digest===preview.digest && typeof input.note==='string' && input.note.trim(), 'Approve the displayed scope amendment.')
    const task = this.store.get('tasks',input.taskId)
    assert(!task.feedbackProtocol && !task.plan.feedback && digest(task) === preview.operatorDigest &&
      !task.questions?.length && !task.questionCheckpoints?.some(item => item.status === 'open'),
      'Review the current documentation decision.')
    this.workflows.checkDependencies(task)
    const delegated = actor === 'delegated_documentation'
    const consent = delegated ? this.verifyGuideAuthority(task,preview) : null
    const authorization = consent ? digest(consent) : undefined
    const planDigest = digest(preview.plan)
    const decision = {actor,priorDigest:preview.priorDigest,amendmentDigest:preview.digest,
      baseline:preview.baseline,added:preview.scope.added,...(authorization && {authorization})}
    task.planRevisions ||= []
    task.planRevisions.push({plan:task.plan,note:input.note,at:now(),...decision})
    if (delegated) task.guideAmendment = {digest:preview.digest,planDigest,authorization,
      assessment:preview.assessmentDigest,added:preview.scope.added}
    else if (task.plan.approval.guideConsent) task.guideRevoked = true
    task.plan = {...preview.plan,digest:planDigest,approval:{digest:planDigest,...decision,note:input.note,at:now()}}
    task.documentation = preview.impact
    task.error = null
    this.workflows.next(task)
    this.workflows.save(task,'documentation_scope_amended',{digest:preview.digest,planDigest,scope:preview.scope,...decision})
    this.workflows.pump()
    return task
  }
  documentationPreview(key) {
    const task=this.paused(key)
    assert(task.schemaVersion===1 && task.contractVersion===2 && task.target==='workspace' && (task.status==='failed' || task.status==='revision_required' && isDocumentationScopeHold(task.error)) && task.stage==='documentation-check', 'Select a failed documentation assessment.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(task.stages[task.stageIndex]===task.stage && workspaceDigest(task.cwd)===task.baseline, 'Workspace or stage changed.')
    assert(task.attempts<task.limits.maxAttempts, 'Task stage limit exhausted.')
    const {approval,digest:planDigest,...plan}=task.plan||{}
    assert(approval?.digest===planDigest && digest(plan)===planDigest, 'The approved plan changed.')
    const frozen=this.store.get('snapshots',task.snapshotId)
    assert(frozen.digest===task.plan.instructionDigest && digest(frozen.files)===frozen.digest, 'Frozen instructions changed.')
    const proposals=(task.proposalIds||[]).map(id=>this.store.get('proposals',id))
    assert(proposals.every(proposal=>proposal.status==='applied'), 'Resolve proposal decisions before retrying documentation.')
    const reuseAssessment = canReuseDocumentationAssessment(task)
    if (task.status === 'revision_required') {
      assert(reuseAssessment, 'Documentation still requires a scope decision.')
      const result = task.results.at(-1).result
      documentationImpact(result.documentation, result.paths, true)
    }
    const packet={taskId:key,stage:task.stage,baseline:task.baseline,planDigest,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime,error:task.error,reuseAssessment}
    packet.digest=digest([task,frozen.digest,proposals,packet])
    return packet
  }
  retryDocumentation(input) {
    const preview=this.documentationPreview(input.taskId)
    assert(input.digest===preview.digest && input.note?.trim() && input.acceptRuntime===true, 'Confirm the displayed documentation retry and runner.')
    const task=this.store.get('tasks',input.taskId)
    task.documentationRetryDecisions ||= []
    task.documentationRetryDecisions.push({...preview,at:now(),note:input.note.trim()})
    task.runtime=this.workflows.runtime
    if (preview.reuseAssessment) {
      task.documentation = task.results.at(-1).result.documentation
      task.error = null
      this.workflows.next(task)
      this.workflows.save(task,'documentation_assessment_reused',{digest:preview.digest,note:input.note.trim()})
      this.workflows.pump()
      return task
    }
    // Re-run only the failed read-only stage; retain plan/proposal decisions verbatim.
    this.workflows.save(task,'documentation_retry_authorized',{digest:preview.digest,note:input.note.trim()})
    return this.workflows.enqueue(task.id)
  }
  prepare(key, restoredFile) {
    const task=this.paused(key)
    assert(task.schemaVersion===1 && task.contractVersion===2 && task.target==='workspace' && task.stage==='execute' && task.status==='revision_required', 'Only a stopped standalone implementation can recover retained proposals.')
    assert(task.error==='A etapa informou trabalho pendente. Confira os desvios e crie uma continuação.', 'This hold is not an incomplete delivery.')
    assert(task.workspaceId, 'An owned workspace is required.')
    this.workflows.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(workspaceDigest(task.cwd)===task.baseline, 'Workspace changed. Retained proposals cannot be recovered.')
    assert(!(task.proposalIds||[]).length && !this.store.list('proposals').some(item=>item.taskId===key), 'Existing proposal decisions must not be bypassed.')
    const record=task.results.at(-1),result=record?.result
    assert(record?.stage===task.stage && record.baseline===task.baseline, 'Retained result does not match the current baseline.')
    assert(result?.deliveryDetails?.remainingWork?.length && (result.proposals?.length || restoredFile) && !result.questions?.length && !result.findings?.length && !result.uncertainties?.length, 'Review unresolved questions or findings before recovery.')
    validateStageContract(task,result)
    const { approval, digest:planDigest, ...plan }=task.plan||{}
    assert(task.plan?.baseline===task.baseline && approval?.digest===planDigest && digest(plan)===planDigest, 'The approved plan changed.')
    const frozen=this.store.get('snapshots',task.snapshotId)
    assert(frozen.digest===task.plan.instructionDigest && digest(frozen.files)===frozen.digest, 'Frozen instructions changed.')
    const paths=new Set()
    let suggestions = result.proposals
    if (restoredFile !== undefined) {
      assert(!suggestions.length && result.paths?.length === 1 && restoredFile?.path === result.paths[0],
        'Select the single missing file identified by the executor.')
      assert(typeof restoredFile.content === 'string' && Buffer.byteLength(restoredFile.content) <= 1024 * 1024,
        'Restored output must be a text file of at most 1 MB.')
      const hashes = result.deliveryDetails.completedItems.join(' ').match(/\b[a-f0-9]{64}\b/gi) || []
      const sha256 = digest(restoredFile.content)
      assert(hashes.length === 1 && hashes[0].toLowerCase() === sha256, 'Restored file does not match the recorded SHA-256.')
      suggestions = [{ title: 'Restore verified executor output', reason: result.summary, evidence: [sha256],
        changes: [{ path: restoredFile.path, content: restoredFile.content }] }]
    }
    const proposals=suggestions.map(suggestion=>{
      for(const change of suggestion.changes){assert(!paths.has(change.path),'Retained proposals overlap.');paths.add(change.path)}
      return buildProposal(task,task.project,task.cwd,suggestion,proposalPaths(task))
    })
    const runtimeChanged=task.runtime?.digest!==this.workflows.runtime.digest
    const packet={taskId:key,stage:task.stage,baseline:task.baseline,plan:task.plan,remainingWork:result.deliveryDetails.remainingWork,
      proposals:proposals.map(({id,createdAt,...proposal})=>proposal),budget:budgetView(task,this.store.stageUsageEvents(task.id),this.store),runtimeChanged,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime}
    // Background readiness reports do not change the retained delivery.
    const {workspaceValidation, ...retainedTask}=task
    packet.digest=digest([retainedTask,frozen.digest,packet])
    return {task,proposals,packet}
  }
  preview(key, restoredFile) { return this.prepare(key, restoredFile).packet }
  recover(input) {
    const taskBefore=this.paused(input.taskId),release=this.workflows.resourceLock(taskBefore.cwd)
    try {
      const {task,proposals,packet}=this.prepare(input.taskId, input.restoredFile)
      assert(packet.digest===input.digest,'Recovery preview changed. Review it again.')
      assert(input.note?.trim() && input.confirmComplete===true,'Confirm that current-stage implementation is complete and record the reason.')
      assert(!packet.runtimeChanged || input.acceptRuntime===true,'Explicitly accept the displayed runner change and renew the plan approval.')
      assert(Array.isArray(input.classifications) && input.classifications.length===packet.remainingWork.length && input.classifications.every(value=>['host_approval','later_stage','external_validation'].includes(value)), 'Classify every remaining item; unfinished implementation cannot be recovered.')
      const limits=increasedLimits(task,input.limits||{})
      const decision={at:now(),digest:packet.digest,note:input.note.trim(),classifications:input.classifications,remainingWork:packet.remainingWork,
        previousRuntime:task.runtime,currentRuntime:this.workflows.runtime,previousPlanApproval:task.plan.approval,previousLimits:task.limits,limits}
      task.recoveryDecisions ||= [];task.recoveryDecisions.push(decision)
      task.runtime=this.workflows.runtime;task.limits=limits
      task.plan.approval={...task.plan.approval,at:decision.at,note:decision.note,recoveryDigest:packet.digest,runtimeDigest:task.runtime.digest}
      task.proposalIds=proposals.map(proposal=>proposal.id);task.status='awaiting_changes_approval';task.error=null
      try {
        for(const proposal of proposals)this.store.put('proposals',proposal)
        this.store.put('tasks',task)
      } catch(error) {
        const saved=this.store.get('tasks',task.id)
        for(const proposal of proposals)if(!saved.proposalIds?.includes(proposal.id)){try{unlinkSync(this.store.path('proposals',proposal.id))}catch{}}
        throw error
      }
      this.store.event(task,'retained_delivery_recovered',decision)
      return task
    } finally { release() }
  }
}
