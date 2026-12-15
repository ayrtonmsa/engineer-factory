import {activityReplay} from './activity-replay.mjs'
import {stagePolicy} from './model-policy.mjs'
import { taskUsage, budgetStop, stageCalls } from './usage.mjs'
import { unlinkSync } from 'node:fs'
import { assert, digest, now, safePath, workspaceDigest } from './files.mjs'
import { assertProposalPath, buildProposal, proposalDigest } from './proposals.mjs'
import { documentationImpact, documentationSkill, documentationWritesExpand, isDocumentationScopeHold, proposalPaths, remediationTail } from './documentation.mjs'
import { validateStageContract } from './stage-contract.mjs'

// Forecast the configured route before triage, using the mandatory findings only.
export function remediationEstimate(task) {
  if (task.stage === 'remediate' && task.status === 'awaiting_changes_approval' && task.proposedRemediationPaths) {
    const tail = remediationTail(task, task.reviewDelta ? [...(task.reviewDelta.paths || []), ...task.proposedRemediationPaths] : [])
    const stages = [...(task.pendingDocumentationRemediation ? ['remediate'] : []), ...tail]
    const projectedAttempts = task.attempts + stages.length
    return {stages, projectedAttempts, additionalAttempts:Math.max(0,projectedAttempts-task.limits.maxAttempts)}
  }
  if (task.status !== 'awaiting_findings_decision' || !task.plan || task.target !== 'workspace' ||
      !['quality','review'].includes(task.stage) || task.remediationRounds >= task.limits.maxRemediationRounds) return null
  const findings = task.results.at(-1)?.result.findings.filter(item => item.severity === 'required') || []
  if (!findings.length) return null
  const docs = findings.some(item => item.remediationSkill === 'repo-openapi-docs')
  const implementation = findings.some(item => item.remediationSkill !== 'repo-openapi-docs')
  const docOnly = docs && !implementation && task.documentation && !task.hookRecovery
  const prefix = ['remediate', ...(docs && implementation ? ['remediate'] : [])]
  const stages = [...prefix, ...remediationTail({...task, documentationOnlyRemediation:docOnly})]
  const projectedAttempts = task.attempts + stages.length
  const estimate = { stages, projectedAttempts, additionalAttempts:Math.max(0,projectedAttempts - task.limits.maxAttempts) }
  if (implementation && task.documentation && !task.hookRecovery) {
    const shortest = remediationTail({...task, documentationOnlyRemediation:true})
    estimate.minimumAttempts = task.attempts + prefix.length + shortest.length
    estimate.confirmedStages = [...prefix, ...shortest]
    estimate.conditionalStages = stages.slice(prefix.length, stages.length - shortest.length)
  }
  return estimate
}
export function budgetView(task, events = []) {
  const usage = taskUsage(task, events)
  const stopReason = budgetStop(task,events)
  const calls = task.limits.maxCallsPerProvider ? {callsByProvider:stageCalls(events),blockedProvider:task.budgetProvider} : {}
  return { usage, ...calls, limits: task.limits, tokens: usage.total, attempts: task.attempts,
    exhausted: Boolean(stopReason), stopReason, tokenPolicy: usage.tokenPolicy, remediationEstimate:remediationEstimate(task),
    digest: digest([task.id, task.status, task.stage, task.limits, task.tokens, task.attempts, task.runtime, usage, calls]) }
}
function increasedLimits(task, input) {
  assert(input && Object.keys(input).every(key => ['tokens','maxAttempts','maxRemediationRounds','minutes','tokenBasis','maxCallsPerProvider'].includes(key)), 'Select supported budget limits.')
  const limits = { ...task.limits, ...input }
  for (const [key, max] of [['tokens',10000000],['maxAttempts',50],['minutes',180]]) {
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
    assert(task.projectId===input.projectId && task.profile==='feature' && task.target==='workspace' &&
      task.contractVersion===2 && task.status==='failed' && task.stage==='plan' && task.stages[task.stageIndex]==='plan' &&
      !task.plan && !task.pendingOutput && !task.proposalIds.length && !task.autoConduct && !task.delegateLintFixes &&
      !task.delegateProposals && !task.currentResearch && !task.questions?.length && !task.splitId && !task.splitParentId &&
      task.results.every(row=>row.stage==='intake' && row.baseline===task.baseline) &&
      !task.questionCheckpoints?.some(q=>q.status==='open'),'Select a failed feature plan without unresolved decisions or writes.')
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
    const tokens=input.tokens ?? task.limits.tokens
    assert(Number.isInteger(calls) && calls<50 && task.attempts<50 && Number.isSafeInteger(tokens) &&
      tokens>=task.limits.tokens && tokens>usage.budgetTokens && tokens<=10000000,'Choose an available planning budget.')
    const limits={...task.limits,maxAttempts:task.attempts+1,maxCallsPerProvider:calls+1,
      tokens,tokenPolicy:'pause_before_call',autoRepair:false}
    const packet={taskId:task.id,projectId:task.projectId,stage:'plan',provider,revision:task.baseSha,baseline:task.baseline,
      instructionDigest:frozen.digest,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime,
      previousLimits:task.limits,limits,recordedTokens:usage.budgetTokens,stateDigest:digest(task),history:replay.integrity?.hash}
    return {...packet,digest:digest(packet)}
  }
  preparePlanRetry(input) {
    const packet=this.planRetryPreview(input)
    assert(input.digest===packet.digest && input.acceptRuntime===true && input.confirm===true && input.note?.trim(),
      'Confirm the planning runner and exact limits.')
    const task=this.store.get('tasks',packet.taskId)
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
    const preview = {taskId:key,priorDigest,baseline:task.baseline,plan,scope,impact,checks}
    return {...preview,digest:digest(preview)}
  }
  amendDocumentation(input) {
    const preview = this.amendmentPreview(input.taskId)
    assert(input.digest===preview.digest && input.note?.trim(), 'Approve the displayed scope amendment.')
    const task = this.store.get('tasks',input.taskId)
    task.planRevisions ||= []
    task.planRevisions.push({plan:task.plan,note:input.note,at:now(),amendmentDigest:preview.digest})
    const planDigest = digest(preview.plan)
    task.plan = {...preview.plan,digest:planDigest,approval:{digest:planDigest,amendmentDigest:preview.digest,note:input.note,actor:'local_operator',at:now()}}
    task.documentation = preview.impact
    task.error = null
    this.workflows.next(task)
    this.workflows.save(task,'documentation_scope_amended',{digest:preview.digest,planDigest,scope:preview.scope})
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
      proposals:proposals.map(({id,createdAt,...proposal})=>proposal),budget:budgetView(task,this.store.stageUsageEvents(task.id)),runtimeChanged,previousRuntime:task.runtime,currentRuntime:this.workflows.runtime}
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
