import {assert,digest,git,id,workspaceDigest} from '../src/files.mjs'
import {profiles} from '../src/profiles.mjs'
import {scopedProfile} from '../src/approval-forecast.mjs'
import {previewFocusedTests,focusedTestRecipeDigest} from '../src/focused-tests.mjs'
import {validationText,validationReference} from '../src/merge-validation.mjs'
import {reviewReport} from '../src/review-report.mjs'
import {secret,protectedPath} from '../src/workspace-context.mjs'

export const remoteErrors={
  remote_origin:'Use the originating administrative connection. If no origin is recorded, complete this operation locally.',
  remote_workspace:'Select an idle, open activity with a verified workspace and current instructions. Check workspace ownership locally.',
  remote_runtime:'The activity runner changed. Review local recovery options or create a continuation with the current runner before requesting another decision.',
  remote_replan:'The workspace changed after planning or authorization. Reconcile the checkout locally or create a continuation and review a new plan before resuming.',
  remote_predecessors:'Review all predecessors in this project and verify their unchanged checkouts before recording integration.',
  remote_report:'Read the current factory_report and select an existing question or finding key on this baseline.',
  remote_recipe:'Configure an isolated recipe with factory_isolated_tests and refresh workspace validation locally.',
  remote_preparation:'Run task.validation-check locally. Resolve the executable or dependency prerequisite and approve any necessary installation separately.',
  remote_sandbox:'Restore local Bubblewrap isolation and refresh workspace validation. Host execution is unavailable here.',
  remote_paths:'No eligible relative paths. Inspect the changed files and recipe selection locally.',
  remote_display:'The entire command or decision cannot be displayed safely. Inspect and confirm it locally.',
  remote_changed:'The decision or its evidence changed or expired. Inspect the activity and request a fresh preview.',
  remote_support:'This service does not support remote activity decisions. Finish active work, reopen Factory and reconnect.',
  remote_confirmation:'Use the local desktop or a trusted connection with elicitation.form for personal confirmation.',
  remote_uncertain:'Outcome unknown. Inspect the activity and its recorded evidence locally before another decision. Never retry automatically.',
}
const operations={factory_replay:'task.replay',factory_integrate:'task.integrate',factory_review_response:'task.review-response',
  factory_tests_preview:'task.tests.preview',factory_tests_run:'task.tests.run'}
export const scopeDecisionCommands=Object.freeze(['task.scope-preview','task.scope-amend'])
export const remoteTools=Object.keys(operations)
export const remoteWrites=['factory_integrate','factory_review_response','factory_tests_run']
export const remoteWriteCommands=remoteWrites.map(tool=>operations[tool])
const mobileWrites=new Set(['task.agent-review-preview','task.agent-review','task.scope-preview','task.scope-amend','settings.activity-apply','full-auto.enable','full-auto.disable','task.create','source.import','git.prepare-imported-pr','task.start','task.stop','task.approve-plan',
  'proposal.decide','findings.select','task.answer','task.resume-output','task.revise-plan','task.budget','task.evidence',
  'task.delegation','task.change-model','task.plan-retry-prepare','task.intake-resolve','task.intake-plan-prepare',
  'task.install-approve','verification.run','factory.acknowledge',...remoteWriteCommands])

export function administrativeSender({command,authorization,verify,liveScope,remote,defaults}){
  return async(name,input,requestSignal)=>{
    if(authorization && (mobileWrites.has(name) || remote && name==='task.inspect' && input?.remoteAction)){
      if(!defaults)await verify()
      liveScope()
      input={...input,mobileDecision:authorization}
    }
    return command(name,input,requestSignal)
  }
}

export const remoteCommand=(name,input)=>Object.values(operations).includes(name) ||
  name==='task.inspect' && Object.hasOwn(input,'remoteAction')
const pending=new WeakMap()
const pinned=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const identifier=value=>typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
const known=(value,values)=>values.includes(value)?value:'unknown'
const count=value=>Number.isSafeInteger(value) && value>=0?value:0
const stages=[...new Set([...profiles.flatMap(profile=>profile.stages),'simplify','documentation-check','documentation','openapi','remediate','test-triage','done'])]
const statuses=['draft','queued','running','interrupted','blocked','failed','revision_required','awaiting_answers','awaiting_plan_approval',
  'awaiting_changes_approval','awaiting_findings_decision','awaiting_split_decision','awaiting_parts','awaiting_artifacts',
  'awaiting_artifact_approval','ready_for_manual_review','completed','incomplete']
const issues=['journal_integrity_mismatch','missing_creation_frame','state_mismatch','proposal_recovery_required',
  'unverified_application','receipt_mismatch','missing_proposal']

function replaySummary(value,taskId,check){
  check(value?.id===taskId && value.version===1 && ['attempts','decisions','approvals','applied','issues'].every(key=>Array.isArray(value[key])),'remote_changed')
  const {state,integrity,attempts,decisions,approvals,applied}=value
  const recentLimit=5
  const recognized=issues.filter(issue=>value.issues.includes(issue))
  const consistent=value.consistent===true && !value.issues.length && integrity?.intact===true
  return {id:taskId,consistent,issues:recognized,unrecognizedIssues:value.issues.some(issue=>!issues.includes(issue)),
    integrity:{intact:integrity?.intact===true,linked:integrity?.linked===true},
    state:{status:known(state?.status,statuses),stage:known(state?.stage,stages),attempts:count(state?.attempts)},
    counts:{events:count(value.eventCount),attempts:attempts.length,decisions:decisions.length,approvals:approvals.length,applied:applied.length},
    recent:{attempts:attempts.slice(-recentLimit).map(row=>({stage:known(row?.stage,stages),provider:known(row?.provider,['codex','claude','gemini','openai-compatible'])})),
      decisions:decisions.slice(-recentLimit).map(row=>known(row?.decision,['approve','reject','defer'])),
      approvals:approvals.slice(-recentLimit).map(row=>known(row?.type,['plan_approved','budget_increased']))},
    next:consistent?known(value.next,['preview_resume','read_report','check_progress']):'inspect_records'}
}

function displayable(value){
  const text=JSON.stringify(value,null,2)
  assert(!secret.test(text) && Buffer.byteLength(text)<=80000,'remote_display')
}
function safeText(value,limit,reference=false){
  try {
    const text=reference && /^https:\/\//i.test(value)?validationReference(value):validationText(value,limit)
    assert(text && text.length<=limit && !/(?:^|[\s='"(])(?:~[/\\]|[a-z]:[/\\]|\/{1,2}[^/])|[\u202a-\u202e\u2066-\u2069]/i.test(text),'remote_display')
    return text
  } catch {throw new Error('remote_display')}
}
const reviewSource=value=>safeText(value,1000,true)
function testPreview(task,dependencies){
  assert(task.target==='workspace' && task.workspaceId && task.workspaceValidation,'remote_workspace')
  const current=dependencies.withCurrentTestRecipes(task)
  const recipe=current.project.testRecipes?.isolated
  assert(recipe,'remote_recipe')
  const prepared=dependencies.context(current)
  const isolatedRecipeDigest=focusedTestRecipeDigest(recipe)
  const readiness=task.workspaceValidation
  assert(readiness.checks?.isolated?.reason!=='sandbox_unavailable','remote_sandbox')
  assert(readiness.status==='checked' && readiness.baseline===task.baseline &&
    readiness.recipeDigests?.isolated===isolatedRecipeDigest && readiness.checks?.isolated?.status==='ready' &&
    prepared.tools.isolated?.status==='ready','remote_preparation')
  const preview=previewFocusedTests(current,'isolated',prepared)
  assert(preview.paths.length && preview.paths.every(path=>typeof path==='string' && path.length<=1024 &&
    !protectedPath.test(path) && !/[\\:\x00-\x1f\x7f]/.test(path) && !path.startsWith('-') &&
    path.split('/').every(part=>part && part!=='.' && part!=='..' && part===part.trim())),'remote_paths')
  const result={...preview,isolatedRecipeDigest,recipe:{mode:'isolated',command:recipe.command,args:recipe.args,
    pathPattern:recipe.pathPattern || '',prerequisites:preview.prerequisites,timeoutMs:preview.timeoutMs}}
  displayable(result)
  for(const text of [preview.command,...recipe.args,...preview.args,...preview.paths,preview.prerequisites]){
    if(!text)continue
    safeText(text,80000)
    assert(!/[\\\r\n]|(?:^|[\s=:'"\[,])(?:\/|~\/|\.\.(?:\/|$))|(?:^|\/)\.\.(?:\/|$)|%[a-f0-9]{2}|(?:token|password|secret|credential|api[-_]?key)(?:\s|=|$)/i.test(text),'remote_display')
  }
  if(recipe.pathPattern){
    safeText(recipe.pathPattern,1000)
    assert(!/(?:^|\^)\/|[a-z]:[\\/]|\\\\|[\r\n]/i.test(recipe.pathPattern),'remote_display')
  }
  return result
}

// Only the original, still-live object can enter the trusted form renderer.
export function remotePrompt(tool,details,projectId,client){
  const entry=pending.get(details)
  return Boolean(entry && entry.tool===tool && entry.binding===digest(details) && Date.now()<entry.until &&
    (projectId===undefined || entry.projectId===projectId) && (client===undefined || entry.client===client))
}

// A manual integration may establish the initial baseline before any implementation authorization.
function canSetInitialIntegrationBaseline(task){
  return !task.plan && !task.planRevisions?.some(row=>row.plan?.approval) &&
    !task.proposalIds?.length && !task.pendingOutput && !task.nativeHookCheckpoint &&
    task.stageIndex>=0 && task.stageIndex<=task.stages?.indexOf('plan') && task.stages[task.stageIndex]===task.stage
}

function matchesIntegration(integration,details){
  return integration?.workspaceDigest===details.observedBaseline && integration.head===details.head &&
    integration.note===details.note && digest(integration.predecessors)===digest(Object.fromEntries(details.predecessors.map(row=>[row.id,row.finalDigest])))
}

// All administrative reads and decisions pass through the same service-side grant check.
export function remoteRequest({name,input,access,mobile,receipts,store,workflows,dependencies,busy,unavailable,verify,signal}){
  const preparing=name==='task.inspect'
  const action=preparing?input.remoteAction:name
  const write=remoteWriteCommands.includes(action)
  const applying=write && !preparing
  const receipt=applying?receipts.get(input.confirmation):null
  if(applying)receipts.delete(input.confirmation)
  assert(access && (!preparing || write) && identifier(input.id) && identifier(input.projectId),'remote_origin')
  const fields=action==='task.integrate'?['note']:action==='task.review-response'?['digest','subject','text','source']:
    action==='task.tests.run'?['digest','mode','runTriage']:action==='task.tests.preview'?['mode']:[]
  const allowed=['assistantClient','projectId','id',...fields,...(preparing?['remoteAction']:[]),
    ...(applying?['operatorTaskId','operatorDigest','confirmation','confirm','decisionDigest']:[])]
  assert(Object.keys(input).length===allowed.length && allowed.every(key=>Object.hasOwn(input,key)),'remote_changed')
  if(action.startsWith('task.tests.'))assert(input.mode==='isolated' && (!write || input.runTriage===false),'remote_changed')
  const initial=store.get('tasks',input.id)
  const operatorDigest=digest(initial)
  const origin=task=>{
    assert(task.projectId===input.projectId && (!task.subscriptionGrantDigest || task.subscriptionGrantDigest===access.grantDigest) &&
      (!task.draftConnection || task.draftConnection===access.grantDigest),'remote_origin')
  }
  function authorize(task){
    signal?.throwIfAborted()
    origin(task)
    if(action!=='task.replay')assert(task.subscriptionGrantDigest===access.grantDigest ||
      scopedProfile(task) && task.draftConnection===access.grantDigest,'remote_origin')
    try {access.verify(task);return verify()}
    catch {throw new Error('remote_origin')}
  }
  const revision=authorize(initial)
  if(action==='task.replay')return {}
  function current(locked=false,report){
    const task=store.get('tasks',input.id)
    assert(authorize(task)===revision && digest(task)===digest(report?{...initial,workspaceValidation:report}:initial),'remote_changed')
    assert(!['queued','running'].includes(task.status) && !['closed','archived'].includes(task.organization?.state) &&
      !task.currentResearch && !busy(task,locked) && !unavailable(task) && task.cwd &&
      ![...store.queued.values()].some(row=>row.cwd===task.cwd),'remote_workspace')
    assert(!task.fullAuto || ['ready_for_manual_review','completed'].includes(task.status),'remote_workspace')
    try {
      workflows.assertRuntime(task)
      if(action==='task.integrate' || action.startsWith('task.tests.'))dependencies.verify(task,{requirePrepared:action!=='task.integrate'})
    } catch {
      throw new Error(task.runtime?.digest===workflows.runtime.digest?'remote_workspace':'remote_runtime')
    }
    const instructions=workflows.instructionStatus(task)
    assert(!instructions.changed && pinned(instructions.digest),'remote_workspace')
    const observed=workspaceDigest(task.cwd)
    assert(action==='task.integrate' || observed===task.baseline,'remote_changed')
    const details={operation:action,client:access.client,projectId:task.projectId,id:task.id,operatorDigest,
      instructionDigest:instructions.digest,baseline:task.baseline,observedBaseline:observed}
    if(action==='task.integrate'){
      assert(task.target==='workspace' && task.workspaceId && ['draft','blocked','interrupted'].includes(task.status), 'remote_workspace')
      assert(observed===task.baseline || canSetInitialIntegrationBaseline(task),'remote_replan')
      assert(task.dependencies?.length && task.dependencies.length<20 && new Set(task.dependencies).size===task.dependencies.length,'remote_predecessors')
      const predecessors=task.dependencies.map(key=>{
        assert(identifier(key) && key!==task.id,'remote_predecessors')
        const prior=store.get('tasks',key)
        origin(prior)
        assert(prior.id===key && ['ready_for_manual_review','completed'].includes(prior.status) && pinned(prior.finalDigest) &&
          !unavailable(prior) && !busy(prior) && !workflows.instructionStatus(prior).changed &&
          prior.finalDigest===workspaceDigest(prior.cwd),'remote_predecessors')
        return {id:key,status:prior.status,finalDigest:prior.finalDigest}
      })
      return {...details,head:git(task.cwd,['rev-parse','HEAD']),predecessors,note:safeText(input.note,4000),noMerge:true,started:false}
    }
    if(action==='task.review-response'){
      const report=reviewReport(task)
      assert(report && report.baseline===task.baseline && report.digest===input.digest &&
        (report.questions.includes(input.subject) || report.findings.some(row=>row.rootCauseKey===input.subject)),'remote_report')
      safeText(input.subject,4000)
      return {...details,digest:input.digest,subject:input.subject,text:safeText(input.text,10000),source:reviewSource(input.source),resolvesFindings:false}
    }
    const preview=testPreview(task,dependencies)
    assert(!write || input.digest===preview.digest,'remote_changed')
    return {...details,preview,runTriage:false,refreshWorkspaceValidation:true}
  }
  const details=current()
  if(!write)return {reply:details.preview}
  displayable(details)
  const decisionDigest=digest(details)
  const binding=digest([decisionDigest,revision,mobile || null])
  if(preparing){
    const confirmation=id(),expiresAt=Date.now()+900000
    receipts.set(confirmation,{binding,expiresAt})
    if(receipts.size>64)receipts.delete(receipts.keys().next().value)
    return {reply:{details,confirmation,expiresAt,decisionDigest}}
  }
  assert(input.confirm===true && input.operatorTaskId===initial.id && input.operatorDigest===operatorDigest &&
    input.decisionDigest===decisionDigest && receipt?.binding===binding && Date.now()<receipt.expiresAt,'remote_changed')
  const verifyIntegration=integration=>assert(matchesIntegration(integration,details),'remote_changed')
  let refreshed
  return {details,verifyIntegration,recheck(report,finished=false){
    if(report)refreshed=report
    assert((finished || Date.now()<receipt.expiresAt) && digest(current(true,refreshed))===decisionDigest,'remote_changed')
  }}
}

function testResult(result,preview,check){
  check(result?.mode==='isolated' && result.digest===preview.digest && result.baseline===preview.baseline &&
    result.recipeDigest===preview.isolatedRecipeDigest && pinned(result.reportId) && identifier(result.attemptReportId) &&
    ['passed','failed'].includes(result.status),'remote_uncertain')
  return {id:preview.taskId,mode:'isolated',status:result.status,baseline:result.baseline,digest:result.digest,
    recipeDigest:result.recipeDigest,reportId:result.reportId,attemptReportId:result.attemptReportId,
    ...(pinned(result.validationIdentity) && {validationIdentity:result.validationIdentity}),
    exitCode:Number.isSafeInteger(result.exitCode)?result.exitCode:null,durationMs:count(result.durationMs),
    ...(result.status==='failed' && {failureKind:known(result.failureKind,['code','environment','not_started','unknown']),
      reason:known(result.reason,['test_assertion_failed','test_environment_unavailable','sandbox_unavailable',
        'test_executable_unavailable','process_interrupted','cause_not_recorded'])})}
}

export function registerRemote({tool,activity,string,receipt,capabilities,check,AssistantError,Closed}){
  const definitions=[
    ['replay','Read bounded activity replay integrity and counts. No event history or approval authority.',{}],
    ['tests_preview','Inspect the complete isolated command, expanded arguments, paths and digest. No execution.',{}],
    ['integrate','Request personal confirmation of predecessor evidence already integrated into this workspace. Never merges or starts.',
      {note:string(4000)},'Registrar a integração já realizada, sem merge ou início','Record existing integration without merging or starting'],
    ['review_response','Request personal confirmation of an attributed response to a current factory_report question or finding. No approval.',
      {digest:receipt,subject:string(4000),text:string(10000),source:string(1000)},'Registrar resposta humana e fonte sem resolver apontamentos','Record human response and source without resolving findings'],
    ['tests_run','Request personal approval of an exact factory_tests_preview digest. Isolated only, without installation or model triage. Never retry automatically.',
      {digest:receipt},'Executar os testes isolados exibidos, sem instalação ou triagem por modelo','Run the displayed isolated tests without installation or model triage'],
  ]
  for(const [suffix,description,fields,pt,en] of definitions){
    const name='factory_'+suffix,operation=operations[name]
    tool(suffix,description,{...activity,...fields},{},async({command,approve,client,sessionVersion,ui},args)=>{
      const {projectId,id}=args
      check(typeof client==='string' && /^engineer-factory-[0-9a-f]{16}$/.test(client),'scope_required')
      const compatible=async()=>check((await capabilities(command,sessionVersion)).remoteSupported,'remote_support')
      let sent=false
      try {
        await compatible()
        if(operation==='task.replay')return replaySummary(await command(operation,{id,projectId}),id,check)
        if(operation==='task.tests.preview'){
          const preview=await command(operation,{id,projectId,mode:'isolated'})
          check(preview?.taskId===id && preview.mode==='isolated' && pinned(preview.digest) && pinned(preview.isolatedRecipeDigest),'remote_changed')
          displayable(preview)
          return preview
        }
        check(typeof ui.confirm==='function','remote_confirmation')
        const input={...args,...(operation==='task.tests.run' && {mode:'isolated',runTriage:false})}
        const {details,decisionDigest,confirmation,expiresAt}=await command('task.inspect',{...input,remoteAction:operation})
        check(details?.operation===operation && details.client===client && details.projectId===projectId && details.id===id &&
          pinned(details.operatorDigest) && pinned(details.baseline) && digest(details)===decisionDigest && identifier(confirmation) &&
          Number.isSafeInteger(expiresAt) && Date.now()<expiresAt && expiresAt<=Date.now()+900000,'remote_changed')
        if(operation==='task.tests.run')check(details.preview?.taskId===id && details.preview.digest===args.digest &&
          details.preview.mode==='isolated' && details.runTriage===false,'remote_changed')
        if(operation==='task.integrate')check(details.noMerge===true && details.note===args.note.trim() && details.predecessors?.length,'remote_changed')
        if(operation==='task.review-response')check(details.digest===args.digest && details.subject===args.subject &&
          details.text===args.text.trim() && details.source===reviewSource(args.source),'remote_changed')
        displayable(details)
        pending.set(details,{tool:name,projectId,client,binding:decisionDigest,until:expiresAt})
        try {
          check(await approve(pt,en,details)===true,'remote_confirmation')
          await compatible()
          check(remotePrompt(name,details,projectId,client),'remote_changed')
        } finally {pending.delete(details)}
        sent=true
        const request={...input,confirm:true,confirmation,decisionDigest,operatorTaskId:id,operatorDigest:details.operatorDigest}
        if(operation==='task.tests.run')return testResult(await command(operation,request,ui.signal),details.preview,check)
        const result=await command(operation,request)
        check(result?.id===id && result.projectId===projectId,'remote_uncertain')
        if(operation==='task.integrate'){
          check(result.baseline===details.observedBaseline && matchesIntegration(result.integration,details),'remote_uncertain')
          return {id,recorded:true,baseline:details.observedBaseline,predecessors:details.predecessors.length,noMerge:true,started:false}
        }
        const response=result.reviewResponses?.at(-1)
        check(response?.baseline===details.baseline && response.subject===details.subject && response.text===details.text && response.source===details.source,'remote_uncertain')
        return {id,recorded:true,baseline:details.baseline,resolvesFindings:false}
      } catch(error){
        if(error instanceof AssistantError || error instanceof Closed)throw error
        const code=error?.code || error?.message
        if(Object.hasOwn(remoteErrors,code))throw new AssistantError(code)
        if(code==='scope_required')throw new AssistantError('remote_origin')
        if(sent)throw new AssistantError('remote_uncertain')
        if(['AbortError','TimeoutError'].includes(error?.name))throw error
        throw new AssistantError(code==='service_unavailable'?'service_unavailable':'remote_changed')
      }
    },!remoteWrites.includes(name))
  }
}

export function profileCreation({id,target}){
  return {id,target,
    route:['feature','code-review'].includes(id)?'create_and_start':'confirmed_draft',
    requirements:[...(target==='workspace'?['revision']:[]),...(id==='feature'?['workspaceBranch']:[]),...(id==='backlog-triage'?['sourceImportId']:[]),
      ...(id==='fix-code-review'?['parentTaskId','findingIds']:[])]}
}

// Explicit discovery only. These entries never dispatch application commands.
export function remoteCoverage({remoteSupported:supported,compatible,recovery},catalog={}){
  const coverage={}
  function group(mode,tool,names,reason,prerequisite){
    for(const name of names.split(/\s+/).filter(Boolean))coverage[name]={mode,...(tool && {tool:'factory_'+tool}),reason,prerequisite}
  }
  const direct=(tool,names,reason='Bounded administrative read')=>group('direct',tool,names,reason,'Shared project when applicable')
  const decision=(tool,names,reason='Personal confirmation required')=>group('interactive_decision',tool,names,reason,'Eligible activity or selection and trusted operator UI')
  const local=(names,reason='No dedicated remote operation',prerequisite='Use the local application or CLI')=>group('local_only',null,names,reason,prerequisite)
  const unavailable=names=>local(names,'Required service capability unavailable','Update or reopen Factory, reconnect the administrative client and refresh capabilities')
  const recoveryRoute=(tool,names,route=decision)=>recovery.includes('factory_'+tool)?route(tool,names):unavailable(names)
  const recoveryOption=(tool,prerequisite)=>recovery.includes(tool) && {tool,prerequisite}
  function decisionRoutes(names,...options){
    const routes=options.filter(Boolean)
    if(!routes.length)return unavailable(names)
    const reason=compatible?'Personal confirmation within an eligible workflow':
      'Only the listed workflows are available. Recovery tools require a compatible service'
    for(const name of names.split(' '))coverage[name]={mode:'interactive_decision',...routes[0],reason,routes}
  }
  direct('capabilities','factory.capabilities')
  direct('onboard','factory.projects factory.routing.current factory.setup-status')
  direct('policies','automation.status')
  direct('inbox','factory.inbox')
  direct('activities','factory.activities')
  direct('subscription','factory.subscription-status')
  direct('catalog','project.operator-catalog factory.templates')
  direct('decision','task.inspect','Selected decision fields only')
  group('direct','decision','task.scope-preview','Documentation scope preview only','Originating connection and eligible documentation scope hold')
  direct('hooks','project.hooks-preview')
  direct('cleanup_preview','workspace.cleanup-preview')
  direct('delivery_check','task.delivery-check task.delivery-close-preview','Open activity status or a bounded closure preview')
  group('interactive_decision','delivery_close','task.delivery-close','Personal confirmation of the complete closure preview',
    'Shared project, current digest, eligible selection and local desktop dialog only')
  direct('report','task.report','Paged consolidated report only')
  recoveryRoute('change_model','task.change-model-preview',direct)
  direct('mobile','factory.mobile-preview','Current connection status only')
  // The dedicated action changes token defaults only and requires a compatible service.
  // The local desktop settings dialog remains the interactive route for every activity limit.
  const desktopDefaults={tool:'factory_configure',
    prerequisite:'Local desktop dialog only. Use section settings, then Budget defaults for new activities, on a shared project and confirm locally'}
  const tokenDefaults={tool:'factory_token_defaults',prerequisite:'Compatible service and shared project. Token defaults only, with personal confirmation for set'}
  for(const [name,mode] of [['settings.activity-preview','direct'],['settings.activity-apply','interactive_decision']]){
    const routes=compatible?[tokenDefaults,desktopDefaults]:[desktopDefaults]
    coverage[name]={mode:compatible?mode:'interactive_decision',...routes[0],
      reason:compatible?'The dedicated remote action covers token defaults only. Other activity limits use the interactive desktop route':
        'The dedicated token defaults action requires a compatible service. Only the interactive desktop route is available',routes}
  }
  direct('full_auto_policy','full-auto.status')
  group('direct','full_auto','full-auto.start','Previously authorized policy only','Current matching Full Auto policy')
  direct('prevention_list','task.prevention-list')
  direct('prevention_report','task.prevention-report')
  direct('prevention_preview','task.prevention-followup-preview')
  local('factory.acknowledge','The standard server reserves this command for Factory Review reports','Inspect the activity inbox locally. Marking an inbox revision as read requires a separate service route')
  decision('create','task.create source.import git.prepare-imported-pr factory.match-pr task.base-preview task.limits-preview','Part of confirmed creation. See profile routes')
  const starts=[
    compatible && {tool:'factory_decision',prerequisite:'Eligible existing activity and a fresh connection-bound start preview'},
    {tool:'factory_create',prerequisite:'New eligible activity during confirmed creation, without draftOnly. Confirm execution separately'},
    {tool:'factory_review_batch',prerequisite:'New PR review drafts in the confirmed batch. Confirm the displayed starts separately'},
    recoveryOption('factory_resume','Eligible existing activity with a fresh recovery preview and execution confirmation'),
  ]
  decisionRoutes('task.start',...starts)
  decisionRoutes('task.start-preview',...starts,
    recoveryOption('factory_answer','Ordinary pending answers requiring an execution preview'))
  decision('decision','task.stop task.approve-plan task.scope-amend proposal.decide findings.select')
  decision('decision','task.progress task.validation-check task.install-preview task.install-approve','Existing start workflow only. Private installation needs a separate decision')
  recoveryRoute('answer','task.answer')
  decisionRoutes('task.intake-resolve',
    recoveryOption('factory_answer','Eligible discovery question with its current question ID'),
    {tool:'factory_decision',prerequisite:'Omit operation for a feature awaiting a discovery answer. Confirm the displayed question and answer'})
  recoveryRoute('resume','task.resume-output task.intake-plan-preview task.intake-plan-prepare')
  decisionRoutes('task.plan-retry-preview task.plan-retry-prepare',
    recoveryOption('factory_resume','Eligible planning recovery with a note and the current runner preview'),
    {tool:'factory_decision',prerequisite:'Omit operation for a failed feature plan without a saved plan. Confirm the runner, limits and retry note'})
  recoveryRoute('revise_plan','task.revise-plan')
  recoveryRoute('evidence','task.evidence')
  decisionRoutes('task.budget',
    recoveryOption('factory_budget','Eligible activity with a current budget digest and an explicit limit decision'),
    {tool:'factory_decision',prerequisite:'Omit operation for an exhausted paused activity or an eligible additional remediation round. Confirm the displayed budget'})
  recoveryRoute('change_model','task.change-model')
  decision('delegation','task.delegation')
  decision('verify','verification.preview verification.report verification.run','Independent offline delivery verification')
  decision('agent_review','task.agent-review-preview task.agent-review')
  decision('commit_preview','git.suggest','Local planning approval only')
  decision('commit','git.commit','Separate local commit and hook approval')
  decision('cleanup','workspace.cleanup-apply')
  decision('hooks','project.hooks-enable project.hooks-disable')
  decision('provider','factory.routing.preview factory.routing.apply')
  decision('flow','factory.template-preview factory.template')
  decision('bind','project.bind-skill')
  decision('register','project.save project.example-preview project.example-create project.instruction-source')
  decision('register_batch','project.prepare')
  decision('skill','skill.edit-list skill.edit-preview skill.edit-apply')
  decision('isolated_tests','project.checks project.check-preview project.check-apply','Configure an isolated recipe only')
  decision('codex_speed','settings.codex-speed')
  decision('full_auto_policy','full-auto.preview full-auto.enable full-auto.disable')
  decision('mobile','factory.mobile-session','Enable a temporary session from the local UI')
  decision('setup','factory.locale settings.notifications settings.conduct','Local setup checklist')
  if(!compatible){
    unavailable(scopeDecisionCommands.join(' '))
    unavailable('task.delivery-check task.delivery-close-preview task.delivery-close')
    unavailable('task.approve-plan findings.select')
    unavailable('full-auto.status full-auto.start full-auto.preview full-auto.enable full-auto.disable')
    decision('decision','proposal.decide','Only rejection or deferral on the originating connection. Approval requires a compatible service')
  }
  for(const [tool,name] of Object.entries(operations)){
    const write=remoteWrites.includes(tool)
    if(!supported)unavailable(name)
    else group(write?'interactive_decision':'direct',tool.slice(8),name,
      name.startsWith('task.tests.')?'Isolated recipe only, no installation or triage':name==='task.integrate'?'Evidence only, no merge':name==='task.review-response'?'Attributed response only':'Sanitized replay summary',
      name==='task.replay'?'Shared project and matching recorded origin':write?'Originating connection and personal desktop or trusted mobile confirmation':'Originating connection and prepared workspace')
  }
  local(`auth.inspect auth.start auth.verify local.inspect local.inspect-codex local.inspect-github local.jira local.select
    factory.clients factory.mobile-apply factory.jira-accounts full-auto.enrollment-prepare full-auto.enrollment-complete
    full-auto.enrollment-status full-auto.enrollment-preview full-auto.enrollment-enable full-auto.enrollment-disable
    full-auto.batch-projects full-auto.batch-preview full-auto.batch-enable os.login`,
    'Credentials, enrollment and persistent trust stay local','Use the local account or assistant settings')
  local('git.publish git.publish-plan pr.plan pr.publish pr.reconcile','Remote publication is unavailable','Review and authorize publication locally')
  local(`activity.wait agent.ask agent.materialize artifact.approve artifact.import artifact.path-approve artifact.path-preview
    automation.disable automation.enable automation.preview automation.reconcile automation.sites automation.tick
    connector.connect connector.disconnect connector.endpoint connector.jira.configure connector.jira.progress connector.profiles
    connector.read connector.rebind connector.resolve connector.save connector.select connector.tools context.promote
    decisions.advise decisions.calibrate decisions.configure decisions.key decisions.status decisions.verify dependencies.approve dependencies.prepare
    factory.archive-apply factory.archive-list factory.archive-preview factory.archive-restore factory.cancel factory.cases factory.disk-preview
    factory.inspect factory.openai-compatible factory.overview factory.pilot factory.preview factory.preview-list factory.preview-start factory.preview-stop
    factory.provider factory.providers factory.review factory.routing.clear factory.runtimes factory.selection factory.self-register factory.self-status
    factory.start factory.template-create factory.template-save factory.upgrade-status factory.usage factory.worktrees feedback.list feedback.save
    findings.scope-approve findings.scope-preview git.checkout git.correct-hook git.plan git.prepare git.prepare-progress git.prepare-retained
    git.replan git.replan-preview git.retained-preview history.import lint.preflight overview pr.draft pr.draft-file-preview pr.save-draft product.improvements
    project.custom-activities project.diagnose project.metrics project.missing-activities project.readiness project.setup project.setup-preview
    project.skills project.test-recipes project.worktree.configure proposal.hunks proposal.recover proposal.reverse proposal.revert proposal.revise
    proposal.transfer proposal.transfer-preview question.cancel question.research question.resolve question.reuse review.ask-finding
    settings.daily-apply settings.daily-preview settings.save skill.calculate skill.context-build skill.edit-read skill.resolve source.card-snapshot
    split.advance split.advance-preview split.answer split.approve split.keep split.preview task.continuation-model-previews task.continue-plan
    task.documentation-omit-preview task.documentation-retry-preview task.findings task.lint-report task.merge-validation-preview task.merge-validation-run
    task.model task.omit-documentation task.organize task.reconcile-instructions task.recover-delivery task.recovery-preview task.repeat-review
    task.restore-apply task.restore-preview task.retry-documentation task.retry-rejected task.review-html task.review-preview task.search-goals
    task.test-report task.triage-effort task.triage-promote task.triage-promote-preview task.watch validation.failure verification.status
    workspace.cache-list workspace.cache-preview workspace.cache-remove workspace.create workspace.existing workspace.moves-list workspace.moves-preview
    workspace.moves-restore workspace.recover workspace.register task.local-start task.local-revoke task.prevention-followup-prepare`)
  const routes={}
  function route(kind,profile,requirements,draft=false){
    const available=catalog.profiles?.find(item=>item.id===profile)?.available
    routes[kind]={profile,mode:draft?'draft':'interactive_decision',tool:'factory_create',requirements,
      reason:draft?'Confirmed draft only':'Creation and execution have separate decisions',
      prerequisite:'Shared project and available profile',...(available!==undefined && {available})}
  }
  for(const {id,route:creation,requirements} of profiles.map(profileCreation))route(id,id,requirements,creation==='confirmed_draft')
  route('pr','code-review',['url'])
  route('pr-fix','feature',['url'])
  route('issue','feature',['url','revision'])
  route('merge-conflict','feature',['revision','mergeRevision','workspaceBranch'])
  route('custom','custom',['kind=workspace','customActivityId','revision'],true)
  for(const item of catalog.customActivities || []){
    if(!identifier(item.id))continue
    routes['custom:'+item.id]=item.target==='workspace'?{...routes.custom,available:item.available,customActivityId:item.id}:
      {mode:'local_only',available:item.available,reason:'The administrative custom draft route requires a workspace',prerequisite:'Create this read-only activity locally'}
  }
  return {supported,authorization:'Discoverability grants no access. Recheck project sharing, origin and current evidence for every request.',
    confirmation:'Use the desktop or a trusted elicitation.form connection for eligible decisions.',profiles:routes,operations:coverage}
}

export const catalogTransportBytes=96000
// Variable collections are paged in this fixed order. Every other catalog field is repeated on each page.
const catalogCollections=[['skills'],['bindings'],['customActivities'],['flows'],['remoteCoverage','profiles'],['remoteCoverage','operations']]
const utf8Bytes=value=>Buffer.byteLength(JSON.stringify(value) ?? 'null','utf8')

// Bounds the combined factory_catalog response by its exact UTF-8 transport size.
// Small catalogs are returned unchanged. Larger ones require explicit continuation and never drop an entry.
export function boundCatalog(full,{offset=0,digest:expected,check,maxBytes=catalogTransportBytes}){
  const snapshot=digest(full)
  check(offset===0 || expected!==undefined,'invalid_fields')
  check(expected===undefined || expected===snapshot,'catalog_changed')
  if(utf8Bytes(full)<=maxBytes){
    check(offset===0,'invalid_fields')
    return full
  }
  const read=path=>path.reduce((value,key)=>value?.[key],full)
  const entries=[]
  catalogCollections.forEach((path,collection)=>{
    const value=read(path)
    if(Array.isArray(value))for(const item of value)entries.push({collection,item})
    else if(value && typeof value==='object')for(const key of Object.keys(value))entries.push({collection,key,item:value[key]})
  })
  const total=entries.length
  const slot=(body,path)=>path.length===1?body:body[path[0]]
  function page(count){
    const body={...full,...(full.remoteCoverage && {remoteCoverage:{...full.remoteCoverage}})}
    for(const path of catalogCollections){
      const value=read(path)
      if(Array.isArray(value))slot(body,path)[path.at(-1)]=[]
      else if(value && typeof value==='object')slot(body,path)[path.at(-1)]={}
    }
    for(const {collection,key,item} of entries.slice(offset,offset+count)){
      const path=catalogCollections[collection],target=slot(body,path)[path.at(-1)]
      if(key===undefined)target.push(item)
      else target[key]=item
    }
    const nextOffset=offset+count<total?offset+count:null
    return {...body,continuation:{digest:snapshot,offset,nextOffset,returned:count,total,complete:nextOffset===null}}
  }
  // Size the repeated fields with the widest possible continuation so every page can make progress.
  const shell=page(0)
  const header=Math.max(...[total,null].map(nextOffset=>
    utf8Bytes({...shell,continuation:{digest:snapshot,offset:total,nextOffset,returned:total,total,complete:false}})))
  const costs=entries.map(({key,item})=>(key===undefined?0:utf8Bytes(key)+1)+utf8Bytes(item))
  check(header<=maxBytes && costs.every(cost=>header+cost<=maxBytes),'catalog_oversized')
  check(offset<total,'invalid_fields')
  const filled=new Set()
  let size=header,count=0
  for(let position=offset;position<total;position++){
    const {collection}=entries[position]
    const cost=costs[position]+(filled.has(collection)?1:0)
    if(size+cost>maxBytes)break
    filled.add(collection)
    size+=cost
    count++
  }
  let result=page(count)
  while(utf8Bytes(result)>maxBytes && count>1)result=page(--count)
  check(count>0 && utf8Bytes(result)<=maxBytes,'catalog_oversized')
  return result
}
