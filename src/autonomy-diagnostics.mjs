import {digest} from './files.mjs'
import {pendingRequiredFindings} from './task-recovery.mjs'
import {stageProvider} from './model-policy.mjs'
import {canTriageTestFailure,focusedTestRecipeDigest} from './focused-tests.mjs'
import {planApprovalStage} from './checkpoints.mjs'
import {documentationImpact,documentationWritesExpand,hasUnusedGuideConsent,isDocumentationScopeHold,
  isTestPath,omittedDocumentationPaths,proposalPaths} from './documentation.mjs'
import {assertProposalPath} from './proposals.mjs'

const providers=['codex','claude','gemini','openai-compatible']
const recipientStatuses=['draft','blocked','failed','interrupted']
const paused=[...recipientStatuses,'revision_required','awaiting_answers',
  'awaiting_plan_approval','awaiting_changes_approval','awaiting_findings_decision',
  'awaiting_split_decision','awaiting_artifacts','awaiting_artifact_approval']
const count=value=>Number.isSafeInteger(value) && value>=0
const present=value=>typeof value==='string' && value.trim().length>0
const isIdentifiedRequiredFinding=item=>item.severity==='required' && present(item.id)

// A provider maximum can belong to a different schedule from every other maximum.
function capacity(task,budget,add,includeDemand) {
  const {limits,attempts,remediationRounds}=task
  const {projection:p}=budget
  function compare(code,used,limit,minimum,projected,provider) {
    if(!includeDemand){
      // Stale findings cannot establish another call or round. Recorded usage remains independent.
      minimum=used
      projected=used
    }
    if(![used,limit,minimum,projected].every(count) || minimum<used || projected<minimum)return
    const minimumDeficit=Math.max(0,minimum-limit)
    const projectedDeficit=Math.max(0,projected-limit)
    const exhausted=used>=limit && (code==='attempts' || minimum>used || (!includeDemand && used>0) ||
      (code==='provider_calls' && budget.stopReason==='provider_calls' && budget.blockedProvider===provider))
    if(!projectedDeficit && !exhausted)return
    add(code,'local_operator',{...(provider && {provider}),minimumDeficit,projectedDeficit,
      risk:exhausted?'exhausted':minimumDeficit?'minimum':'conditional'})
  }
  compare('attempts',attempts,limits.maxAttempts,p.minimumAttempts,p.projectedAttempts)
  compare('remediation_rounds',remediationRounds,limits.maxRemediationRounds,p.rounds,p.rounds)
  if(count(limits.maxCallsPerProvider) && limits.maxCallsPerProvider>0){
    for(const provider of providers){
      const used=p.used[provider] ?? 0
      const minimum=p.minimumCalls[provider] ?? 0
      const projected=p.calls[provider] ?? 0
      if(![used,minimum,projected].every(count))continue
      compare('provider_calls',used,limits.maxCallsPerProvider,used+minimum,used+projected,provider)
    }
  }
  if(limits.tokenPolicy==='pause_before_call' && count(limits.tokens) && limits.tokens>0 &&
    count(p.countedTokens) && p.countedTokens>=limits.tokens)add('tokens','local_operator',{risk:'exhausted'})
}

function currentFindings(task,proposal) {
  const record=task.results?.at(-1)
  if(task.status!=='awaiting_findings_decision' || !task.baseline || !record ||
    ![task.stage,'validation.failure'].includes(record.stage) || !Array.isArray(record.result?.findings))return []
  if(record.stage==='simplify' && record.result.proposals?.length){
    if(!proposal?.applied || task.simplificationDecision===task.results.length)return []
  } else if(record.baseline!==task.baseline)return []
  const pending=pendingRequiredFindings(task)
  return pending.some(isIdentifiedRequiredFinding)?pending:[]
}

function recurring(task,findings) {
  const hold=task.automaticHoldContext
  return hold?.kind==='recurring_findings' && present(task.automaticHold) && hold.message===task.automaticHold &&
    hold.baseline===task.baseline && count(hold.round) && hold.round===task.remediationRounds &&
    Array.isArray(hold.causes) && findings.some(item=>{
      if(!isIdentifiedRequiredFinding(item))return false
      const cause=item.rootCauseKey || item.title
      return present(cause) && hold.causes.includes(cause)
    })
}

function matchesTestEvidence(task,marker) {
  const test=task.testEvidence
  return marker.stage===task.stage && ['quality','review'].includes(task.stage) &&
    present(marker.reportDigest) && present(marker.attemptReportId) && marker.attemptReportId===test?.attemptReportId &&
    task.baseline && test.baseline===task.baseline && test.mode==='isolated' &&
    (!marker.baseline || marker.baseline===task.baseline)
}

function incompatibleValidation(task,block) {
  const {workspaceValidation:ready,testEvidence:test}=task
  const recipe=task.project?.testRecipes?.isolated
  // A budget decision replaces the journal head but leaves the executor's validation hold intact.
  if(block==='test_validation_changed' || (task.status==='blocked' &&
    task.error==='Workspace validation changed. Restore the activity recipe and installation or run compatible isolated tests before resuming.'))return true
  if(test.recipeDigest && (!recipe || test.recipeDigest!==focusedTestRecipeDigest(recipe)))return true
  if(!ready)return false
  return ready.baseline!==task.baseline || ready.checks?.isolated?.status!=='ready' ||
    !present(ready.identity) || ready.identity!==test.validationIdentity ||
    (ready.recipeDigests && ready.recipeDigests.isolated!==test.recipeDigest)
}

function pendingRoute(task) {
  if(!present(task.pendingRouteChange?.digest))return false
  return recipientStatuses.includes(task.status) ||
    (task.status==='awaiting_answers' && task.profile==='feature' && task.target==='workspace' &&
      task.stage==='plan' && !task.plan && task.questions?.length>0)
}

function recipientFacts(task,block,add) {
  if(!recipientStatuses.includes(task.status))return
  const {pendingRecipient:recipient,pendingTriage:triage,testEvidence:test}=task
  const confirmed=task.subscriptionStartDigest && Array.isArray(task.subscriptionRecipients) &&
    task.subscriptionRecipients.find(item=>item?.stage===task.stage && item.attemptReportId && item.baseline===task.baseline)
  // New pending work supersedes a report retained by an interrupted protected start.
  const marker=triage || (recipient?.attemptReportId ? recipient : confirmed)
  if(marker){
    if(!matchesTestEvidence(task,marker))return
    if(incompatibleValidation(task,block)){
      add('test_validation_changed')
      return
    }
    const needsTriage=!test.triage && !test.triageMeta && canTriageTestFailure(test)
    if(!triage){
      if(!needsTriage && ['passed','failed'].includes(test.status))add('test_result_replaced')
      return
    }
    if(!needsTriage)return
    add('pending_test_failure')
  }
  // A plain marker is consumed by bindSubscriptionStart. A report marker has separate semantics.
  if(!recipient || recipient.attemptReportId || !task.subscriptionStartDigest || task.pendingRouteChange ||
    (recipient.baseline && recipient.baseline!==task.baseline) || !providers.includes(recipient.provider))return
  const stage=triage?'test-triage':task.stage
  if(recipient.stage!==stage || recipient.provider!==stageProvider(task.project,stage,task))return
  add('execution_recipient_changed','local_operator',{provider:recipient.provider})
}

function pendingDocumentationScope(task) {
  const {plan,stage}=task
  const record=task.results?.at(-1)
  const result=record?.result
  if(task.status!=='revision_required' || task.target!=='workspace' || stage!=='documentation-check' ||
    task.stages?.[task.stageIndex]!==stage || !isDocumentationScopeHold(task.error) ||
    record?.stage!==stage || record.baseline!==task.baseline || !Array.isArray(result?.paths) ||
    task.questions?.length || result.questions?.length || result.proposals?.length ||
    task.questionCheckpoints?.some(item=>item.status==='open') || task.feedbackProtocol || plan?.feedback ||
    task.preventionFollowup || !Array.isArray(plan?.paths))return false
  const {approval,digest:recorded,...body}=plan
  if(!recorded || approval?.digest!==recorded || digest(body)!==recorded)return false
  try {
    const approved=documentationImpact(plan.documentation,plan.paths)
    const impact=documentationImpact(result.documentation,result.paths,true)
    if(Object.values(impact).some(item=>item.status==='human_decision') ||
      !documentationWritesExpand(impact,approved))return false
    if(hasUnusedGuideConsent(task) && impact.openApi.status!=='required'){
      const {files}=approval.guideConsent
      const paths=impact.other.paths
      // An incomplete consent record cannot establish which guides were selected.
      if(!Array.isArray(files))return false
      if(impact.other.status==='required' && paths.length && new Set(paths).size===paths.length &&
        !result.uncertainties?.length && paths.every(path=>!plan.paths.includes(path) &&
          files.some(file=>file?.path===path)))return false
    }
    for(const kind of ['openApi','other']){
      const item=impact[kind]
      if(item.status!=='required')continue
      for(const path of item.paths){
        assertProposalPath(task.project,'workspace',path,item.paths)
        if(!present(path) || path.includes('\\') || path.includes('\0') ||
          path.split('/').some(part=>!part || part==='.' || part==='..') ||
          (plan.paths.includes(path) && !approved[kind].paths.includes(path)) ||
          (task.splitOwnedPaths && !task.splitOwnedPaths.includes(path)))return false
      }
    }
    return true
  } catch { return false }
}

function hasAutomaticFindingRoute(task,record,findings,proposal) {
  if(!task.autoConduct || !task.delegateProposals || record.stage==='validation.failure' ||
    !findings.every(item=>isIdentifiedRequiredFinding(item) && item.disposition==='must_fix_in_scope' &&
      Array.isArray(item.repairPaths) && item.repairPaths.length &&
      item.repairPaths.every(path=>task.plan?.paths?.includes(path))))return false
  if(!proposal?.applied)return true
  const paths=findings.flatMap(item=>item.repairPaths)
  if(!paths.some(path=>proposal.applied.has(path)))return true
  return hasAppliedTestRoute(task,record,findings,proposal,paths)
}

function hasAppliedTestRoute(task,record,findings,proposal,paths) {
  // An overlap can only enter the executor's isolated test verification route.
  // The executor still owns workspace checks, test execution and resolution.
  if(proposal.verificationIncomplete || !task.testBeforeReview || !task.project?.testRecipes?.isolated ||
    !task.stages?.slice(task.stageIndex+1).includes('quality') || task.hookRecovery || task.risk==='red' ||
    task.project.agentHookDigest || task.feedbackProtocol || task.merge || task.pendingTriage ||
    task.pendingRecipient || task.customActivity || task.plan.externalArtifacts?.length ||
    record.result.deliveryDetails?.remainingWork?.length || record.result.deliveryDetails?.missingOutputPaths?.length ||
    findings.some(item=>item.remediationSkill!=='repo-execute'))return false
  const allowed=proposalPaths({...task,stage:'remediate',remediationSkill:null})
  const omitted=omittedDocumentationPaths(task)
  return [...proposal.applied.keys()].every(path=>allowed.includes(path)) &&
    paths.every(path=>isTestPath(path) && proposal.applied.get(path) && !omitted.has(path))
}

function pendingGate(task,forecast,execution,findings,proposal) {
  if(execution.connectionBlock || task.currentResearch ||
    task.workspaceInstall?.status==='running' || task.verificationPreparation?.status==='running' ||
    proposal==='uncertain' || !task.baseline)return null
  const gate=forecast.find(item=>item.when==='pending')?.reason
  if(execution.humanDecision!=='pending' && gate!=='documentation_scope')return null
  if(gate==='human_review')return task.finalDigest===task.baseline?'human_review':null
  if(task.fullAuto || task.automaticHold || task.pendingOutput)return null
  const {plan}=task
  switch(gate){
    case 'awaiting_plan_approval': {
      if(!plan || plan.approval || !planApprovalStage(task) || task.questions?.length)return null
      const {digest:recorded,...body}=plan
      return body.baseline===task.baseline && recorded===digest(body)?'plan_approval':null
    }
    case 'awaiting_answers':
      return task.questionCheckpoints?.some(item=>item.status==='open' && item.stage===task.stage &&
        item.baseline===task.baseline && present(item.text) && task.questions?.includes(item.text))?'answer_required':null
    case 'awaiting_findings_decision': {
      if(!findings.length || task.questions?.length)return null
      const record=task.results.at(-1)
      if(record.result.questions?.length)return null
      return hasAutomaticFindingRoute(task,record,findings,proposal)?null:'findings_decision'
    }
    case 'awaiting_changes_approval':
      if(proposal!=='pending' || task.questions?.length || (task.lintProposalId && task.delegateLintFixes) ||
        (task.target==='workspace' && (!plan?.digest || plan.approval?.digest!==plan.digest)))return null
      return forecast.some(item=>item.reason==='proposal_changes' || item.reason==='instruction_changes')
        ? 'proposal_approval':null
    case 'awaiting_artifact_approval':
      return proposal==='pending' && plan?.digest && plan.approval?.digest===plan.digest?'artifact_approval':null
    case 'awaiting_split_decision':
      return task.featureAnalysis?.decision==='split' && task.featureAnalysis.baseline===task.baseline &&
        task.featureAnalysis.openQuestions?.length===0?'split_decision':null
    case 'documentation_scope':
      return pendingDocumentationScope(task)?'documentation_scope':null
    default:return null
  }
}

// Advisory facts only. Never return an action, a receipt or a field copied from free-form evidence.
export function autonomyDiagnostics(task,budget,forecast,execution,{block,proposal,now,routeMismatch}) {
  const {status,fullAuto}=task
  if(['closed','archived'].includes(task.organization?.state) ||
    (!paused.includes(status) && status!=='ready_for_manual_review'))return []
  const items=[]
  function add(code,owner='local_operator',details={}) {
    if(items.length<16 && !items.some(item=>item.code===code && item.provider===details.provider))
      items.push({code,owner,...details})
  }
  const findings=currentFindings(task,proposal)
  const routePending=pendingRoute(task)
  const wrongOrigin=routeMismatch && routePending
  const gate=wrongOrigin?null:pendingGate(task,forecast,execution,findings,proposal)
  if(status==='ready_for_manual_review'){
    if(gate)add(gate)
    return items
  }
  if(wrongOrigin || execution.connectionBlock==='originating_connection_required')add('originating_connection_required')
  if(status==='interrupted')add('interrupted')
  if(proposal==='uncertain')add('operation_uncertain')
  if(recurring(task,findings))add('recurring_findings')
  if (!wrongOrigin && !execution.connectionBlock && findings.length && proposal?.verificationIncomplete) {
    const policyBound=fullAuto?.runId && fullAuto.policyDigest && task.plan?.approval?.runId===fullAuto.runId &&
      task.plan.approval.policyDigest===fullAuto.policyDigest && task.plan.approval.conduct==='automatic'
    const failedTest=!fullAuto && task.testEvidence?.baseline===task.baseline &&
      task.testEvidence.mode==='isolated' && task.testEvidence.status==='failed' && present(task.testEvidence.attemptReportId)
    if (policyBound || failedTest) add('resolution_verification_incomplete')
  }
  if(fullAuto && status==='blocked' && task.fullAutoBlock==='full_auto_authorization_changed'){
    add('full_auto_authorization_changed')
  } else if(['administrative_access_changed','activity_model_changed','decisions_routing','test_validation_changed'].includes(block)){
    add(block)
  }
  if(fullAuto && typeof fullAuto.expiresAt==='string' && Date.parse(fullAuto.expiresAt)<=now)
    add('full_auto_authorization_expired')
  if(['subscription_quota','subscription_unverified','provider_login_required'].includes(execution.providerBlock) &&
    execution.provider===stageProvider(task.project,task.stage,task))
    add(execution.providerBlock,execution.providerBlock==='subscription_quota'?'provider':'local_operator')
  if(routePending)add('route_confirmation_required')
  recipientFacts(task,block,add)
  if(gate)add(gate)
  // An obsolete finding record cannot establish future correction demand.
  capacity(task,budget,add,status!=='awaiting_findings_decision' || findings.length>0)
  return items
}
