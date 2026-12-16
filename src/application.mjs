import {configureDaily,dailyBudget,exhausted} from './daily-stage-budget.mjs'
import {activityReplay,restoreActivity} from './activity-replay.mjs'
import { factoryLocale, normalizeLocale, proseLanguage, validateLocale } from './locale.mjs'
import { localProviderConsent } from './local-provider-consent.mjs'
import { skillPath as resolveSkillPath } from './skill-paths.mjs'
import { builtInCustomStages, customActivityFromSkill, validateCustomActivities, validateCustomActivity } from './custom-activities.mjs'
import { isDeepStrictEqual } from 'node:util'
import { factoryProvider, factoryRouting, providerPolicy } from './provider-policy.mjs'
import { clearFactoryRouting, previewFactoryRouting, saveFactoryRouting, saveFactoryProvider, probeAvailableProviders } from './provider-routing.mjs'
import { openaiCompatibleTarget, readSavedOpenAiCompatible, validateOpenAiCompatibleSettings } from '../factory/pilot.mjs'
import { appendTestEvidence, previewFocusedTests, runFocusedTests, saveTestReport, validateTestRecipes } from './focused-tests.mjs'
import { MergeValidation, recordedReviewBaseline } from './merge-validation.mjs'
import { buildAgentContext } from './agent-context.mjs'
import { DashboardCache, dashboardTask } from './dashboard-cache.mjs'
import { ScopeDecisions } from './scope-decisions.mjs'
import { lintPreflight } from './lint-preflight.mjs'
import { calculateSkill } from './skill-calculator.mjs'
import { resolveSkill } from './skill-routing.mjs'
import { deliveryOverview } from './delivery-overview.mjs'
import { proposalHunks } from './proposal-hunks.mjs'
import { ActivityUpdates, activityProgress, providerNotice, activityTiming, flowMetrics, objectiveFamily, objectiveMetrics } from './activity-progress.mjs'
import { transferPreview, applyTransfer } from './proposal-transfer.mjs'
import { projectReadiness } from './project-readiness.mjs'
import { ProjectSetup } from './project-setup.mjs'
import { SplitWorkflows } from './split-workflows.mjs'
import { DeliveryPlanning } from './delivery-planning.mjs'
import { taskUsage,usageDistribution } from './usage.mjs'
import { canReuseDocumentationAssessment, TaskRecovery, budgetView } from './task-recovery.mjs'
import { exportReviewHtml } from './review-html.mjs'
import { handoffSummary, reviewReport, recordReviewResponse } from './review-report.mjs'
import { organizeTask } from './task-organization.mjs'
import { configureWorktrees, recoverProjectWorktree, existingWorktrees, registerExistingWorktree, currentWorkspace } from './project-worktrees.mjs'
import { restoreMoves, recoveryCache, cleanupWorktrees, originalCheckoutPresent } from './worktree-cleanup.mjs'
import { promoteTriagedCards, triageCards, updateTriageEffort } from './backlog-triage.mjs'
import { importedCard } from './imported-card.mjs'
import { LocalIntegrations } from './local-integrations.mjs'
import { providerRuntimes } from './provider-runtimes.mjs'
import { modelPreview, stagePolicy } from './model-policy.mjs'
import { PullRequests } from './pull-requests.mjs'
import { GitDelivery } from './git-delivery.mjs'
import { Checkpoints, planApprovalStage } from './checkpoints.mjs'
import { Artifacts } from './artifacts.mjs'
import { imagePaths, skillCatalog } from './inputs.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { loginPresentation } from './login-presentation.mjs'
import { spawn } from 'node:child_process'
import { Decisions } from './decisions.mjs'
import {selectedFeedback,feedbackDigest,annotateThreads} from './pull-feedback.mjs'
import {activitySummary} from './activity-summary.mjs'
import { activityAlert, sendDesktopAlert } from './desktop-notifications.mjs'
import { Store } from './store.mjs'
import { Projects, defaultStageSkills, inspectProjectHooks, diagnose, snapshot, checkoutReference } from './projects.mjs'
import { Model, intentSchema } from './model.mjs'
import { Workflows } from './workflows.mjs'
import { Connectors } from './connectors.mjs'
import { fields as connectionFields } from './connection-profiles.mjs'
import { profiles } from './profiles.mjs'
import { saveFeedback, importHistory, improvementMetrics } from './feedback.mjs'
import { productImprovements } from './product-improvements.mjs'
import { assert, id, now, digest, workspaceDigest } from './files.mjs'

export function application({ root, origin, model, providerDialog, notifyDesktop = sendDesktopAlert, focusedTestRunner = null, focusedSandboxProbe, providerReadiness = null, runtimes = providerRuntimes, workspaceInstallRunner, workspaceManagerResolver, activePreviews = () => [] }) {
  const store = new Store(root)
  const dashboard = new DashboardCache()
  const dashboardBaselines = new Map()
  const clearDashboard = () => {
    dashboard.clear()
    dashboardBaselines.clear()
  }
  function dashboardWorkspaceDigest(cwd) {
    const cached = dashboardBaselines.get(cwd)
    if (cached && Date.now() < cached.expires) return cached.value
    let value
    try { value = workspaceDigest(cwd) }
    catch { value = null }
    dashboardBaselines.set(cwd,{value,expires:Date.now()+15000})
    return value
  }
  const routingPreviews = new Map()
  let routingRevision = 0
  const routingState = () => digest([routingRevision, factoryProvider(store), factoryRouting(store), openaiCompatibleTarget(root), local.settings().codex])
  const updates = new ActivityUpdates()
  store.onRecordSaved = (collection, record, previous) => {
    if (collection === 'tasks') updates.saved(record, previous)
    if (collection === 'settings' && ['provider', 'routing', 'openai-compatible'].includes(record.id)) {
      routingRevision++
      routingPreviews.clear()
    }
    if (['projects','workspaces','proposals','deliveries','artifacts'].includes(collection)) clearDashboard()
  }
  store.origin=origin
  const projects = new Projects(store)
  const local = new LocalIntegrations(store, { codexCli: runtimes.codexCli, idle: () => checkpoints.active.size===0 && workflows.active.size===0 && deliveryPlanning.planners.size===0 && !store.queued.size && conversations.size===0 && connectors.connecting.size===0 && [...logins.values()].every(value=>value.status!=='running') })
  model ||= new Model(root, local)
  let settings = { id: 'runtime', concurrency: 10, locale: 'pt-BR' }
  try { settings = { locale: 'pt-BR', ...store.get('settings', 'runtime') } } catch (error) { if (error.code !== 'ENOENT') throw error }
  settings.locale = normalizeLocale(settings.locale)
  assert(settings.concurrency === null || Number.isInteger(settings.concurrency) && settings.concurrency >= 1 && settings.concurrency <= 50, 'Invalid saved concurrency setting.')
  const groupedAlerts=new Map()
  const configureNotifications = () => {
    store.onTaskSaved = settings.desktopNotifications ? (previous, task) => {
      const alert = activityAlert(previous, task, origin, settings.locale)
      if(!alert)return
      const send=notice=>void notifyDesktop(notice).catch(()=>store.event(task,'desktop_notification_failed'))
      if(task.batchId && task.status==='completed'){
        const group=groupedAlerts.get(task.batchId) || []
        group.push(alert)
        groupedAlerts.set(task.batchId,group)
        if(group.length===1)setTimeout(()=>{
          groupedAlerts.delete(task.batchId)
          if(!settings.desktopNotifications)return
          send(group.length===1?alert:{...alert,title:group.length+(settings.locale==='en'?' reviews completed':' revisões concluídas'),
            body:group.map(a=>a.body).join(' · '),url:new URL('/#tasks',origin).href})
        },4000).unref()
      } else if((task.autoConduct || task.assistedConduct) && ['awaiting_findings_decision','awaiting_changes_approval'].includes(task.status)){
        setTimeout(()=>{
          if(!settings.desktopNotifications)return
          try { if(store.get('tasks',task.id).status===task.status)send(alert) } catch { /* Activity removed. */ }
        },1500).unref()
      } else send(alert)
    } : null
  }
  configureNotifications()
  const decisions = new Decisions(store)
  class ApplicationWorkflows extends Workflows {
    assertDependencyCheckouts(task) {
      if (task.dependencies?.length) assertCheckouts(new Set([task.id,...task.dependencies]))
    }
    checkDependencies(task) {
      // Queued work and delegated decisions can run after the original command returns.
      this.assertDependencyCheckouts(task)
      return super.checkDependencies(task)
    }
    findings(key, decision, note, selected = null) {
      // Automatic conduct calls findings directly, before the execution-time check.
      if (decision === 'remediate') this.assertDependencyCheckouts(this.store.get('tasks',key))
      return super.findings(key,decision,note,selected)
    }
  }
  const workflows = new ApplicationWorkflows(store, projects, model, settings.concurrency, decisions, { focusedTestRunner, focusedSandboxProbe, workspaceInstallRunner, workspaceManagerResolver })
  const consent = providerDialog && localProviderConsent({
    store,workflows,dialog:providerDialog,account:()=>local.consentIdentity(),
    async probeVersion(signal) {
      const [client] = await probeAvailableProviders({root,cwd:root,probe:providerReadiness,local,signal,required:['codex']})
      return client?.status === 'ready' && client.version?.trim() ? client.version : null
    },
  })
  workflows.providerConsent = consent
  const workspaceDependencies = workflows.workspaceDependencies
  const mergeValidation = new MergeValidation(store,workflows)
  function completedReceiptFor(task) {
    let receipt
    let deliveryId = task.organization?.deliveryId
    if (!deliveryId && task.target === 'workspace' && task.finalDigest &&
        recordedReviewBaseline(task) !== task.finalDigest &&
        store.timingEvents(task.id).some(event => event.type === 'commits_created')) {
      deliveryId = store.events(task.id).findLast(event => event.type === 'commits_created')?.data?.deliveryId
    }
    if (deliveryId) {
      try { receipt = store.get('deliveries',deliveryId) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    if (receipt?.taskId === task.id && receipt.status === 'completed' && receipt.baseline) return receipt
  }
  function removedTaskIds(taskId, history = store.list('worktree-removals')) {
    const records = history.filter(record => !taskId || record.taskIds.includes(taskId))
    const removed = new Set(records.filter(record => !record.pending).flatMap(record => record.taskIds))
    for (const record of records) {
      if (!record.pending || (taskId ? removed.has(taskId) : record.taskIds.every(id => removed.has(id)))) continue
      if (!originalCheckoutPresent(record)) for (const id of record.taskIds) removed.add(id)
    }
    return removed
  }
  function unavailableCheckout(task, workspaces, removedTasks = removedTaskIds(task.id)) {
    if (removedTasks.has(task.id)) return true
    if (!task.workspaceId) return false
    let workspace
    if (workspaces) workspace = workspaces.get(task.workspaceId)
    else {
      try { workspace = store.get('workspaces',task.workspaceId) }
      catch (error) { if (error.code === 'ENOENT') return true; throw error }
    }
    return !workspace || workspace.projectId !== task.projectId || workspace.path !== task.cwd ||
      (!workspaces && !currentWorkspace(workspace))
  }
  function assertCheckouts(taskIds) {
    const checkoutError = 'The original task checkout is unavailable. Create a new activity.'
    // Reject confirmed removals across the whole group before checking physical identities.
    const history = store.list('worktree-removals')
    assert(!history.some(item => !item.pending && item.taskIds.some(id => taskIds.has(id))), checkoutError)
    const participants = [...taskIds].map(id => store.get('tasks',id))
    for (const task of participants) {
      assert(!unavailableCheckout(task,undefined,removedTaskIds(task.id,history)), checkoutError)
    }
  }
  function onlyRevokesDelegation(task, input) {
    const permissions = [
      [!!task.delegateProposals,input.enabled],
      [!!task.assistedConduct,input.assistedConduct ?? false],
      [!!task.autoConduct,input.enabled === false ? false : input.autoConduct ?? !!task.autoConduct],
      [!!task.delegateLintFixes,input.lintFixes ?? !!task.delegateLintFixes]
    ]
    return permissions.every(([current,next]) => typeof next === 'boolean' && (!next || current)) &&
      permissions.some(([current,next]) => current && !next)
  }
  function checkoutHistory() {
    const removedTasks = removedTaskIds()
    const workspaces = new Map(store.list('workspaces').filter(currentWorkspace).map(workspace => [workspace.id,workspace]))
    return {workspaces,unavailable:task => unavailableCheckout(task,workspaces,removedTasks)}
  }
  function handoffFor(task, unavailable, availableObserver) {
    const observeWorkspace = unavailable ? () => null : availableObserver
    const receipt = completedReceiptFor(task)
    if (receipt) {
      return handoffSummary(task, {reviewedBaseline:receipt.baseline, testRecipesAtDelivery:receipt.testRecipesAtDelivery, observeWorkspace})
    }
    return handoffSummary(workspaceDependencies.withCurrentTestRecipes(task), {observeWorkspace})
  }
  const validationViews = handoff => ({reviewStatus:handoff?.reviewStatus || null, mergeValidation:handoff?.mergeValidation || null})
  const reviewReportFor = (task, handoff) => reviewReport({...task, baseline:handoff?.baseline || task.baseline})
  const splits = new SplitWorkflows(store, workflows, projects)
  const projectSetup = new ProjectSetup(store, projects, workflows)
  const recovery = new TaskRecovery(store, workflows)
  const scope = new ScopeDecisions(store, workflows, recovery)
  const gitDelivery = new GitDelivery(store, projects, workflows, local)
  const deliveryPlanning = new DeliveryPlanning(store, workflows, model, gitDelivery)
  workflows.onReviewed = task => deliveryPlanning.finishDraft(task)
  const pullRequests = new PullRequests(store, workflows, null, undefined, local)
  const checkpoints = new Checkpoints(store, workflows, model)
  const artifacts = new Artifacts(store, workflows, projects)
  workflows.contextProvider = (task, digest) => checkpoints.context(task, digest, unavailableCheckout(task))
  const connectors = new Connectors(store, origin, local)
  workflows.checkPullFeedback=async task=>{
    const {url,digest:expected}=task.source.feedback
    const item=await connectors.resolve(task.source.items[0].connectorId || 'github-account',url)
    if(item.reviews?.some(row=>row.kind==='inline'))await annotateThreads(item,(...args)=>connectors.run(...args),local.githubEnvironment())
    return !item.truncated && feedbackDigest(item)===expected
  }
  function usesNewFeatureOrHotfixWorkspace({ profile, workspaceId }) {
    return !workspaceId && ['feature', 'hotfix'].includes(profile)
  }
  function activitySource(input) {
    const result = { ...input, source: null, card: null, baseContext: null }
    assert(!result.cardUrl || result.sourceImportId, 'Importe o card antes de selecionar sua branch.')
    if (!result.sourceImportId) return result
    const source = store.get('source-imports', result.sourceImportId)
    assert(source.projectId === result.projectId && source.items.length && !source.errors.length, 'Importe todos os links com sucesso antes de criar a atividade.')
    result.source = source
    if(input.feedbackSelection){
      const snapshot=store.get('git-snapshots',input.gitSnapshotId)
      assert(input.profile==='feature' && snapshot.sourceImportId===source.id && snapshot.pullUrl===input.feedbackSelection.url &&
        snapshot.headSha===input.feedbackSelection.headSha,'Select the displayed PR snapshot.')
      result.source=selectedFeedback(source,input.feedbackSelection)
    }
    if (!usesNewFeatureOrHotfixWorkspace(result)) {
      assert(!result.cardUrl, 'Selecione nova funcionalidade ou correção em um novo ambiente para usar a branch do card.')
      return result
    }
    const candidates = source.items.filter(item => result.cardUrl ? item.url === result.cardUrl : !source.links || source.links.includes(item.url))
      .map(importedCard).filter(Boolean)
    assert(!result.cardUrl || candidates.length === 1, 'Selecione um card da importação atual com identificação válida.')
    assert(candidates.length <= 1, 'Select the primary card for this implementation.')
    if (!candidates.length) return result
    const [card] = candidates
    const expected = (result.profile === 'hotfix' ? 'fix/' : 'feature/') + card.key
    if (!result.cardUrl && !result.workspaceBranch) result.workspaceBranch = expected
    assert(result.workspaceBranch === expected ||
      result.workspaceBranch?.startsWith(expected + '-'), 'A branch mudou. Confira a sugestão do card antes de criar.')
    result.card = card
    if (result.cardUrl) result.title ||= card.title
    return result
  }
  const logins = new Map()
  const conversations = new Map()
  // Registration is a separate explicit command; starting the application never edits a project.
  const login = kind => {
    assert(['codex', 'github'].includes(kind), 'Unknown authentication provider.')
    assert(local.settings()[kind==='codex'?'codex':'github'].mode!=='local', 'O serviço usa o ambiente local. Gerencie o login no terminal ou selecione conexão própria.')
    assert(!logins.has(kind) || logins.get(kind).status !== 'running', 'Login is already active.')
    const directory = join(root, kind === 'codex' ? 'codex' : 'github')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    const command = kind === 'codex' ? process.execPath : 'gh'
    const args = kind === 'codex' ? [runtimes.codexCli(), 'login', '--device-auth'] : ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https']
    const env = kind === 'codex' ? local.executorEnvironment(directory) : { ...local.githubEnvironment(false), GH_BROWSER: 'true' }
    delete env.OPENAI_DECISIONS_API_KEY
    env.NO_COLOR = '1'; env.TERM = 'dumb'
    delete local.checks[kind]
    const child = spawn(command, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const result = { status: 'running', output: '', child }
    logins.set(kind, result)
    const capture = chunk => { result.output = (result.output + chunk.toString()).slice(-12_000) }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', capture); child.stderr.on('data', capture)
    child.on('error', error => { result.status = 'failed'; result.output = error.message })
    child.on('exit', code => { result.status = code === 0 ? 'completed' : 'failed'; clearTimeout(result.timer) })
    result.timer = setTimeout(() => { result.status = 'expired'; child.kill('SIGTERM') }, 10 * 60_000)
    return { status: result.status }
  }
  function relatedTasks(task) {
    const rows = store.taskRows()
    const {family} = objectiveFamily(task, rows)
    const ids = new Set(family.map(row => row.id))
    // Delivery and timing group repeated reviews differently.
    return rows.filter(row => ids.has(row.id) || row.projectId === task.projectId &&
      (row.objectiveId || row.id) === (task.objectiveId || task.id))
      .map(row => row.id === task.id ? task : store.get('tasks', row.id))
  }
  const cycleMetrics = (task, tasks = relatedTasks(task)) => objectiveMetrics(task, tasks, id => store.timingEvents(id))
  function progressFor(task, events) {
    if (task.status === 'failed') return { providerNotice: providerNotice(task.error || '') }
    if (task.status !== 'running' && task.status !== 'awaiting_changes_approval') return null
    const proposals = task.status === 'awaiting_changes_approval' ? task.proposalIds.map(id => store.get('proposals', id)) : []
    if (!events && task.status === 'running') return store.currentProgress(task)
    return activityProgress(task, events || [], proposals)
  }
  const modelPreviewsByRisk = (project, decisionStatus, explicitPolicy) => Object.fromEntries(['green','yellow','red'].map(risk =>
    [risk, modelPreview(project, risk, decisionStatus, undefined, explicitPolicy)]))
  async function command(name, input = {}, policyDigest, requestSignal, authorizeStart) {
    if (name === 'task.local-revoke' || name === 'task.local-start') {
      const starting = name === 'task.local-start'
      const keys = starting ? ['id','projectId','startDigest'] : ['id','projectId']
      assert(consent && input && typeof input === 'object' && !Array.isArray(input) &&
        Object.keys(input).length === keys.length && keys.every(key=>typeof input[key] === 'string' && input[key]),
        'Invalid local decision request.')
      const task = store.get('tasks',input.id)
      assert(task.projectId === input.projectId && task.profile === 'feature' && task.target === 'workspace',
        'Select a feature in this project.')
      if (!starting) { consent.revoke(task.id); return {revoked:true} }
      assert(!workspaceDependencies.checks.has(task.id),'Workspace validation is active. Review the activity again.')
      const selection = {id:task.id,projectId:task.projectId,reviewDelegation:true}
      return consent.decide(input,requestSignal,
        async signal=>({preview:await command('task.start-preview',selection,undefined,signal),locale:settings.locale}),
        (signal,authorize)=>command('task.start',{...selection,startDigest:input.startDigest},undefined,signal,authorize))
    }
    if (name === 'task.search-goals') {
      assert(input && typeof input === 'object' && !Array.isArray(input) &&
        Object.keys(input).length === 2 && Object.hasOwn(input, 'projectId') && Object.hasOwn(input, 'query'),
        'Goal search requires only projectId and query.')
      assert(typeof input.projectId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(input.projectId), 'Invalid project identifier.')
      assert(typeof input.query === 'string' && input.query.length <= 200 && input.query.trim(),
        'Provide a nonempty search query of at most 200 UTF-16 code units.')
    }
    if (name === 'factory.runtimes') assert(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === 0, 'factory.runtimes accepts only an empty object.')
    let affectedTask = name === 'task.stop' ? input.id : input.taskId || input.id
    const collection = name.startsWith('proposal.') ? 'proposals' : name.startsWith('artifact.') && name !== 'artifact.import' ? 'artifacts' : ['git.commit','git.replan','git.replan-preview','git.correct-hook'].includes(name) ? 'deliveries' : name === 'git.publish' ? 'publications' : ['pr.publish','pr.reconcile'].includes(name) ? 'pull-requests' : null
    const related = name === 'git.publish-plan' ? store.get('deliveries',input.deliveryId)
      : name === 'pr.plan' ? store.get('publications',input.publicationId)
      : name === 'dependencies.approve' ? store.get('integrations',input.id)
      : collection && input.id ? store.get(collection,input.id) : null
    if (related) affectedTask = related.taskId
    if (Object.hasOwn(input,'operatorDigest')) {
      assert(['task.stop','task.approve-plan','proposal.decide','task.answer','split.approve','split.advance'].includes(name), 'Unsupported operator decision.')
      const current = store.get('tasks', affectedTask)
      assert(current.projectId === input.projectId && current.id === input.operatorTaskId &&
        digest(current) === input.operatorDigest, 'Activity changed. Review the current activity again.')
      if (name !== 'task.stop') {
        if(name.startsWith('split.'))workflows.assertRuntime(current)
        assert(!workflows.instructionStatus(current).changed, 'Instructions changed. Review a new activity.')
        const revisedPlan = name === 'task.approve-plan' && current.target === 'workspace' &&
          current.status === 'awaiting_plan_approval' && planApprovalStage(current) &&
          current.planRevisions?.some(revision => revision.plan?.approval) && !current.plan?.approval &&
          current.plan?.digest === input.digest && current.plan?.baseline === current.baseline &&
          current.plan?.instructionDigest === store.get('snapshots',current.snapshotId).digest &&
          !current.questions?.length && !input.conduct && !input.runnerChange && !input.activityModel &&
          input.selectedStages === undefined && input.useRecommended === undefined &&
          input.lintBeforeReview === undefined && input.testBeforeReview === undefined
        assert(name==='task.answer' || revisedPlan || (!current.autoConduct && !current.delegateProposals && !current.delegateLintFixes), 'Delegated activity requires separate review.')
      }
      if (name === 'task.approve-plan') {
        const {digest:recorded,...plan} = current.plan || {}
        assert(digest(plan) === recorded, 'Plan contents changed.')
        if (current.planRevisions?.some(revision => revision.plan?.approval)) {
          assert(planApprovalStage(current), 'Review the current revised plan and instructions.')
        }
      }
    }
    const isReadCommand = ['activity.wait','overview','factory.selection','factory.activities','factory.runtimes','task.inspect','task.progress','task.replay','task.search-goals','task.report','task.review-html',
      'task.lint-report','task.test-report','task.tests.preview','task.continuation-model-previews','auth.inspect'].includes(name)
    if (!isReadCommand && name !== 'question.cancel') {
      assert(!checkpoints.active.has(affectedTask), 'Question research is active; wait before changing the task.')
    }
    if (affectedTask && !isReadCommand) {
      const task = typeof affectedTask === 'string' && /^[a-zA-Z0-9_-]+$/.test(affectedTask) &&
        existsSync(store.path('tasks', affectedTask)) ? store.get('tasks', affectedTask) : null
      if (mergeValidation.active.size && name !== 'task.stop') {
        assert(![...mergeValidation.active.values()].some(run => run.cwd === task?.cwd), 'Merge validation is active for this workspace.')
      }
      const afterCommit = task?.organization?.state === 'closed' && task.organization.deliveryId &&
        (name === 'git.commit' && input.id === task.organization.deliveryId ||
         ['git.publish-plan','git.publish','pr.draft','pr.draft-file-preview','pr.save-draft','pr.plan','pr.publish','pr.reconcile'].includes(name))
      assert(name === 'task.organize' || name === 'question.cancel' || afterCommit || !['closed','archived'].includes(task?.organization?.state), 'Reabra a atividade antes de alterar sua execução.')
    }
    // Reopening an activity does not restore the identity of its removed checkout.
    // Resolve the same identifier as the handler, even when both input keys are present.
    const checkoutByTaskId = ['context.promote','task.revise-plan','question.research','question.resolve','question.reuse',
      'findings.select','findings.scope-approve','decisions.advise','split.preview','split.approve','split.answer','split.keep',
      'dependencies.prepare','pr.draft-file-preview','pr.save-draft',
      'task.scope-preview','task.scope-amend',
      'task.documentation-omit-preview','task.omit-documentation','task.documentation-retry-preview','task.retry-documentation',
      'task.recovery-preview','task.recover-delivery','task.plan-retry-preview','task.plan-retry-prepare']
    const checkoutById = ['task.start','task.resume-output','task.approve-plan','task.answer','task.findings','task.integrate','task.delegation',
      'task.evidence','task.reconcile-instructions','task.review-response','review.ask-finding','task.validation-check',
      'task.install-preview','task.install-approve','task.merge-validation-preview','task.merge-validation-run',
      'task.tests.preview','task.tests.run']
    const usesRecordForCheckout = ['git.publish-plan','git.publish','pr.plan','pr.publish','dependencies.approve','proposal.decide','git.correct-hook'].includes(name)
    const checksDependencies = ['dependencies.prepare','dependencies.approve','task.integrate','task.start','task.resume-output',
      'task.approve-plan','task.answer','task.findings','findings.select','findings.scope-approve','proposal.decide',
      'task.delegation','task.retry-documentation','task.omit-documentation','task.scope-amend','git.correct-hook',
      'split.answer','split.keep'].includes(name) ||
      (input.continue === true && ['task.revise-plan','question.resolve'].includes(name))
    const usesTaskIdForCheckout = checkoutByTaskId.includes(name)
    if (name === 'split.advance-preview' || name === 'split.advance') {
      const record = store.get('splits',input.taskId)
      const taskIds = new Set([input.taskId,record.taskId])
      for (const node of [...record.nodes,...record.joins,record.integration]) {
        if (node?.taskId != null) taskIds.add(node.taskId)
      }
      assertCheckouts(taskIds)
    } else if (usesTaskIdForCheckout || checkoutById.includes(name) || usesRecordForCheckout) {
      const taskId = usesRecordForCheckout ? related?.taskId : usesTaskIdForCheckout ? input.taskId : input.id
      const task = store.get('tasks',taskId)
      const taskIds = new Set([task.id])
      if (checksDependencies && !(name === 'task.delegation' && onlyRevokesDelegation(task,input))) {
        for (const id of task.dependencies || []) taskIds.add(id)
        if (name === 'dependencies.approve') {
          for (const id of Object.keys(related.predecessors)) taskIds.add(id)
        }
      }
      assertCheckouts(taskIds)
    }
    switch (name) {
      case 'split.preview': return splits.preview(input)
      case 'split.approve': return splits.approve(input)
      case 'split.answer': return splits.answer(input)
      case 'split.keep': return splits.keep(input)
      case 'split.advance-preview': return splits.advancePreview(input)
      case 'split.advance': return splits.advance(input)
      case 'findings.scope-preview': return scope.findingPreview(input)
      case 'findings.scope-approve': return scope.approveFindings(input)
      case 'artifact.path-preview': return scope.artifactPreview(input)
      case 'artifact.path-approve': return scope.approveArtifact(input)
      case 'task.scope-preview': return recovery.amendmentPreview(input.taskId)
      case 'task.scope-amend': return recovery.amendDocumentation(input)
      case 'task.lint-report': {
        const task=store.get('tasks',input.taskId)
        const baseline=input.baseline || task.baseline
        const report = store.get('lint-reports',input.attemptReportId || digest([task.id,baseline]))
        assert(report.taskId === task.id && report.baseline === baseline,'Lint report does not belong to this activity and baseline.')
        return report
      }
      case 'task.test-report': {
        const task = store.get('tasks', input.taskId || input.id)
        const baseline = input.baseline || task.baseline
        const mode = input.mode || 'isolated'
        const report = store.get('test-reports', input.attemptReportId || digest([task.id, baseline, mode]))
        assert(report.taskId === task.id && report.baseline === baseline && report.mode === mode,
          'Test report does not belong to this activity, baseline and mode.')
        return report
      }
      case 'task.triage-effort': return updateTriageEffort(store,input)
      case 'task.triage-promote-preview':
      case 'task.triage-promote':
        return promoteTriagedCards(store, workflows, gitDelivery, input, name === 'task.triage-promote-preview')
      case 'task.delegation': return workflows.configureDelegation(input)
      case 'task.documentation-omit-preview': return recovery.omissionPreview(input.taskId)
      case 'task.omit-documentation': return recovery.omitDocumentation(input)
      case 'task.documentation-retry-preview': return recovery.documentationPreview(input.taskId)
      case 'task.retry-documentation': return recovery.retryDocumentation(input)
      case 'task.plan-retry-preview': return recovery.planRetryPreview(input)
      case 'task.plan-retry-prepare': return recovery.preparePlanRetry(input)
      case 'task.budget': return recovery.budget(input)
      case 'task.recovery-preview': return recovery.preview(input.taskId, input.restoredFile)
      case 'task.recover-delivery': return recovery.recover(input)
      case 'task.review-response': return recordReviewResponse(store, workflows, input)
      case 'task.organize': return organizeTask(store, workflows, input)
      case 'activity.wait': {
        assert(typeof input.revision === 'string' && input.revision.length === 36, 'Provide an activity revision.')
        if (input.id !== undefined) assert(typeof input.id === 'string' && existsSync(store.path('tasks',input.id)), 'Unknown activity.')
        return updates.wait(input.id, input.revision)
      }
      case 'overview': {
        const compact = input.view === 'dashboard'
        if (compact && input.fresh === true) clearDashboard()
        const checkout = path => compact ? dashboard.checkout(path) : checkoutReference(path)
        const decisionStatus = decisions.status()
        const activeRouting = factoryRouting(store)
        const defaultProvider = activeRouting?.defaultProvider ?? factoryProvider(store)
        const defaultPolicy = providerPolicy(store, {})
        const projectViews = store.list('projects').map(project => {
          const currentCheckout = checkout(project.repository)
          const readiness = compact ? dashboard.readiness(project,currentCheckout) : projectReadiness(project,false,currentCheckout)
          return {...project,readiness,currentCheckout,modelPreviews:modelPreviewsByRisk({...project,providerPolicy:defaultPolicy},decisionStatus)}
        })
        const history = checkoutHistory()
        const tasks = compact ? store.taskRows().map(row => {
          const journal = store.journal(row.id)
          const unavailable = history.unavailable(row)
          const view = dashboard.activity(row, journal.last?.id, unavailable, () => {
            const task = store.get('tasks', row.id)
            const {warningMilestone} = taskUsage(task, journal.usage)
            const handoff = handoffFor(task, unavailable, dashboardWorkspaceDigest)
            return {...dashboardTask(task), ...(unavailable && {checkoutUnavailable:true}), handoff, progress:progressFor(task), usage:{warningMilestone}}
          }, () => dashboardBaselines.get(row.cwd)?.expires)
          return {...view, timing:activityTiming(view, journal.timing)}
        }) : store.list('tasks').map(task => ({
          ...task, ...(history.unavailable(task) && {checkoutUnavailable:true}), handoff:handoffFor(task,history.unavailable(task)), progress:progressFor(task),
          timing:activityTiming(task,store.timingEvents(task.id)), usage:taskUsage(task,store.stageUsageEvents(task.id))
        }))
        return {...(compact && {activityRevision:updates.revision}),projects:projectViews,workspaces:store.list('workspaces').filter(workspace=>history.workspaces.has(workspace.id)||workspace.readiness==='needs_attention').map(workspace=>({...workspace,currentCheckout:history.workspaces.has(workspace.id)?checkout(workspace.path):null})),tasks,profiles,settings,defaultProvider,
        factoryRouting: activeRouting,
        openaiCompatible: readSavedOpenAiCompatible(root),
        compatibleModel: openaiCompatibleTarget(root)?.model || null,
        connectors: store.list('connectors'), conversations: store.list('conversations'), history: store.list('history'),
        decisions: decisionStatus, localIntegrations: local.status(), connectionStatus: local.connectionStatus(),
        auth: { codex: local.settings().codex.mode==='local' ? 'local_selected_not_verified' : existsSync(join(root, 'codex', 'auth.json')) ? 'credentials_present_not_verified' : 'login_required' } }
      }
      case 'factory.runtimes': return runtimes.inspect()
      case 'factory.usage': {
        function* measurements(){
          for(const row of store.taskRows()){
            if(input.projectId!==undefined && row.projectId!==input.projectId)continue
            const task=store.get('tasks',row.id)
            yield {profile:task.profile,usage:taskUsage(task,store.stageUsageEvents(row.id))}
          }
        }
        return usageDistribution(measurements())
      }
      case 'factory.setup-status': {
        const {codex,github}=local.connectionStatus()
        const jira=store.list('connectors').filter(c=>c.kind==='jira')
        const project=input.projectId?store.get('projects',input.projectId):null
        return {locale:settings.locale,notifications:settings.desktopNotifications===true,
          codex:codex.status,github:github.status,
          jira:jira.some(c=>c.jiraSite && c.connection?.status==='connected')?'connected':
            jira.length?(jira.at(-1).connection?.status==='connected'?'select_site':jira.at(-1).connection?.status || 'not_verified'):'not_configured',
          conduct:project?.conductMode ?? (project?.autoConduct?'automatic':settings.conductMode || 'manual')}
      }
      case 'settings.conduct': {
        assert(['manual','assisted','automatic'].includes(input.mode),'Select a conduct mode.')
        if(input.projectId){
          const project=store.get('projects',input.projectId)
          store.put('projects',{...project,conductMode:input.mode,autoConduct:input.mode==='automatic'})
        } else settings=store.put('settings',{...settings,conductMode:input.mode})
        return {conduct:input.mode}
      }
      case 'factory.inbox': {
        const seen=store.list('activity-receipts')
        const rows=store.taskRows().filter(row=>row.projectId===input.projectId &&
          !['draft','running','queued'].includes(row.status) && !['archived','closed'].includes(row.organization))
        return rows.map(row=>activitySummary(store,store.get('tasks',row.id),settings.locale)).map(row=>({...row,
          unread:!seen.some(receipt=>receipt.id===row.id && receipt.revision===row.revision)}))
      }
      case 'factory.acknowledge': {
        const task=store.get('tasks',input.id)
        assert(task.projectId===input.projectId && activitySummary(store,task).revision===input.revision,'Refresh this activity.')
        store.put('activity-receipts',{id:task.id,revision:input.revision})
        return {read:true}
      }
      case 'factory.projects':
        return store.list('projects').filter(item=>input.projectId===undefined || item.id===input.projectId)
          .map(({id,name,repository})=>({id,name,repository}))
      case 'factory.routing.current': {
        const routing=factoryRouting(store)
        return {defaultProvider:routing?.defaultProvider ?? factoryProvider(store),routing,state:routingState()}
      }
      case 'factory.selection': {
        const routing = factoryRouting(store)
        return {defaultProvider:routing?.defaultProvider ?? factoryProvider(store), routed:Boolean(routing)}
      }
      case 'factory.match-pr': {
        const match=store.tasksWhere(row=>row.projectId===input.projectId && !['archived','closed'].includes(row.organization))
          .find(task=>task.profile===input.profile && task.reviewProvenance?.pullUrl===input.url &&
            task.reviewProvenance.headSha===input.headSha)
        return match?{id:match.id,activityStatus:match.status}:null
      }
      case 'factory.activities': {
        const project = store.get('projects', input.projectId)
        return store.taskRows().filter(row => row.projectId === project.id)
          .map(row => input.detail ? activitySummary(store,store.get('tasks',row.id),settings.locale) : {id:row.id,status:row.status,stage:row.stage})
      }
      case 'factory.provider':
        if (Object.hasOwn(input, 'onlyIfUnrouted')) {
          assert(input.onlyIfUnrouted === true && !factoryRouting(store), 'Review existing routing before replacing provider defaults.')
        }
        return saveFactoryProvider(store, input.provider)
      case 'factory.routing.preview': {
        const state = routingState()
        if (Object.hasOwn(input,'expectedState')) assert(input.expectedState===state,'Routing changed. Inspect current defaults again.')
        const preview = await previewFactoryRouting(store, root, structuredClone(input), { cwd: root, probe: providerReadiness, local })
        assert(state === routingState(), 'Routing changed during analysis. Request a new preview.')
        preview.digest = digest({ state, preview, nonce: id() })
        routingPreviews.set(preview.digest, { preview: structuredClone(preview), state, simulated: Array.isArray(input.providers), at: Date.now() })
        if (routingPreviews.size > 20) {
          const oldest = routingPreviews.keys().next().value
          if (oldest) routingPreviews.delete(oldest)
        }
        return preview
      }
      case 'factory.routing.apply': {
        if (!Object.hasOwn(input, 'digest')) {
          assert((input.mode === undefined || ['manual', 'auto'].includes(input.mode)) && input.defaultProvider && input.stages && !Object.hasOwn(input, 'defaultModel') && !Object.hasOwn(input, 'effectiveStages'), 'This routing mode requires a preview digest.')
          return saveFactoryRouting(store, input)
        }
        const cached = routingPreviews.get(input.digest)
        const fresh = () => cached && routingPreviews.get(input.digest) === cached && Date.now() - cached.at <= 10 * 60_000 && cached.state === routingState()
        assert(fresh(), 'O preview de roteamento expirou. Execute uma nova análise antes de aplicar.')
        assert(Object.entries(input).every(([key, value]) => Object.hasOwn(cached.preview, key) && isDeepStrictEqual(value, cached.preview[key])), 'Routing choices differ from the displayed preview.')
        if (!cached.simulated) {
          const detected = await probeAvailableProviders({ root, cwd: root, probe: providerReadiness, local })
          const ready = detected.filter(item => item.status === 'ready').map(item => item.provider)
          assert(isDeepStrictEqual(ready, cached.preview.availableProviders), 'Provider availability changed. Request a new routing preview.')
        }
        assert(fresh(), 'O preview de roteamento expirou. Execute uma nova análise antes de aplicar.')
        return saveFactoryRouting(store, cached.preview)
      }
      case 'factory.routing.clear': return clearFactoryRouting(store)
      case 'factory.locale': {
        settings = store.put('settings', { ...settings, locale: validateLocale(input.locale) })
        return settings
      }
      case 'factory.openai-compatible': {
        const validated = validateOpenAiCompatibleSettings(input)
        if (!validated) {
          store.put('settings', { id: 'openai-compatible', baseUrl: '', model: '', apiKeyEnv: '' })
          return null
        }
        store.put('settings', { id: 'openai-compatible', ...validated })
        return validated
      }
      case 'project.checks':
      case 'project.check-preview':
      case 'project.check-apply': {
        const project = store.get('projects', input.id)
        const current = project.testRecipes || {}
        const revision = digest([project.id, project.repository, current])
        if (name === 'project.checks') return {revision, recipes:current}
        const {mode, recipe} = input
        assert(input.revision === revision, 'Project checks changed. Review again.')
        assert(['isolated','typecheck','openapi'].includes(mode), 'Choose an offline check.')
        assert(recipe === null || (recipe && typeof recipe === 'object'), 'Choose a check or explicit removal.')
        const {recipes, digest:recipeDigest} = validateTestRecipes({...current, [mode]:recipe})
        const packet = {id:project.id, revision, mode, before:current[mode] || null, after:recipes[mode] || null}
        const result = {...packet, digest:digest(packet)}
        if (name === 'project.check-preview') return result
        assert(input.confirm === true && input.digest === result.digest, 'Confirm the exact check.')
        store.put('projects', {...project, testRecipes:recipes, testRecipesDigest:recipeDigest})
        return result
      }
      case 'project.test-recipes': {
        const project = store.get('projects', input.id)
        const {id:projectId, recipes:declared, expectedDigest, ...flat} = input
        assert(project.id === projectId && (expectedDigest === undefined || expectedDigest === (project.testRecipesDigest ?? null)),
          'Project recipes changed. Refresh the project before saving.')
        assert(declared === undefined || Object.keys(flat).length === 0, 'Supply one validation recipe collection.')
        const { recipes, digest: recipeDigest } = validateTestRecipes(declared === undefined ? flat : declared)
        return store.put('projects', { ...project, testRecipes: recipes, testRecipesDigest: recipeDigest })
      }
      case 'task.validation-check': {
        const task = store.get('tasks',input.id)
        workflows.assertRuntime(task)
        assert(!workflows.active.has(task.id) && !workspaceDependencies.approvals.has(task.id),'Wait until the activity or installation stops.')
        consent?.assertIdle(task.id)
        if (consent && task.status === 'failed' && task.stage === 'quality') {
          assert(!workspaceDependencies.checks.has(task.id),'Workspace validation is active. Review the activity again.')
        }
        return (await workspaceDependencies.check(task,{useCurrentRecipes:true})).report
      }
      case 'task.install-preview': {
        const task = store.get('tasks',input.id)
        workflows.assertRuntime(task)
        return workspaceDependencies.preview(task,input.independent===true)
      }
      case 'task.install-approve': {
        const task = store.get('tasks',input.id)
        workflows.assertRuntime(task)
        const busy = () => workflows.reserved.has(task.cwd) || [...store.queued.values()].some(item => item.cwd === task.cwd)
        assert(!busy(),'Wait until the activity stops.')
        return workspaceDependencies.approve(task,input,busy)
      }
      case 'task.merge-validation-preview': return mergeValidation.preview(input.id, input.checkIds)
      case 'task.merge-validation-run': return mergeValidation.run(input)
      case 'task.tests.preview': {
        const task = workspaceDependencies.withCurrentTestRecipes(store.get('tasks', input.id))
        const baseline = workspaceDigest(task.cwd || task.project.repository)
        const prepared = task.workspaceValidation ? workspaceDependencies.context(task) : null
        return previewFocusedTests({...task,baseline},input.mode || 'isolated',prepared)
      }
      case 'task.tests.run': {
        const task = workspaceDependencies.withCurrentTestRecipes(store.get('tasks', input.id))
        const mode = input.mode || 'isolated'
        const activityBaseline = task.baseline || task.baseSha || ''
        const cwd = task.cwd || task.project.repository
        assert(!workflows.reserved.has(cwd) && !workspaceDependencies.approvals.has(task.id),'Wait until the activity or installation stops.')
        const release = workflows.resourceLock(cwd)
        workflows.reserved.add(cwd)
        try {
          const observedBaseline = workspaceDigest(cwd)
          const observedTask = {...task, baseline:observedBaseline}
          let prepared = task.workspaceValidation ? workspaceDependencies.context(task) : null
          assert(input.digest === previewFocusedTests(observedTask,mode,prepared).digest,
            'Focused test preview expired. Generate a new preview before running tests.')
          let readinessIdentity
          if (task.workspaceValidation && mode === 'isolated') {
            const {report, context} = await workspaceDependencies.check(task,{useCurrentRecipes:true})
            assert(report.baseline === observedBaseline && context.identity === prepared.identity,
              'Workspace validation inputs changed. Generate a new preview.')
            assert(report.checks.isolated.status === 'ready','Isolated tests are unavailable. Inspect workspace validation for details.')
            prepared = context
            readinessIdentity = report.identity
          }
          const outcome = await runFocusedTests(observedTask, { ...input, locale: input.locale ? validateLocale(input.locale) : factoryLocale(store) }, { model, runner: workflows.focusedTestRunner, includeFullReport: true, prepared })
          const latest = store.get('tasks',task.id)
          assert(latest.cwd === task.cwd && latest.baseline === task.baseline && workspaceDigest(cwd) === observedBaseline &&
            (!prepared || workspaceDependencies.context(workspaceDependencies.withCurrentTestRecipes(latest)).identity === prepared.identity),
          'Workspace validation inputs changed during focused tests. Generate a new preview.')
          const canReuseForReview = mode === 'isolated' && observedBaseline === activityBaseline
          const compact = saveTestReport(store,observedTask,outcome,(canReuseForReview && readinessIdentity) || outcome.digest)
          const history = appendTestEvidence(latest.focusedTests, compact, task, completedReceiptFor(latest))
          store.put('tasks', { ...latest, focusedTests: history, ...(canReuseForReview ? { testEvidence: compact } : {}), updatedAt: now() })
          const {scope, status, exitCode, durationMs, paths, reportId, attemptReportId, validationIdentity, failureKind, reason} = compact
          store.event(latest, 'focused_tests', {mode, scope, status, exitCode, durationMs, paths, reportId,
            attemptReportId, baseline:observedBaseline, validationIdentity, failureKind, reason})
          return { ...compact, confirmedDependencies:outcome.confirmedDependencies, digest:outcome.digest }
        } finally {
          workflows.reserved.delete(cwd)
          release()
          workflows.pump()
        }
      }
      case 'pr.plan': return pullRequests.plan(input)
      case 'pr.reconcile': return pullRequests.reconcile(input)
      case 'pr.publish': return pullRequests.publish(input)
      case 'git.prepare-imported-pr': return gitDelivery.prepareImportedPull(input)
      case 'git.prepare-progress': return gitDelivery.preparationProgress(input)
      case 'git.prepare': return gitDelivery.prepare(input)
      case 'git.checkout': return gitDelivery.checkout(input)
      case 'git.retained-preview': return deliveryPlanning.retainedPreview(input)
      case 'git.prepare-retained': return deliveryPlanning.prepareRetained(input)
      case 'git.suggest': return deliveryPlanning.run(input,'commits')
      case 'pr.draft': return deliveryPlanning.run(input,'pr')
      case 'pr.draft-file-preview': return pullRequests.filePreview(input)
      case 'pr.save-draft': return pullRequests.saveDraft(input)
      case 'git.plan': return gitDelivery.plan(input)
      case 'git.correct-hook': return gitDelivery.correctHook(input)
      case 'git.replan-preview': return gitDelivery.replanPreview(input)
      case 'git.replan': return gitDelivery.replan(input)
      case 'git.commit': return gitDelivery.commit(input)
      case 'git.publish-plan': return gitDelivery.publishPlan(input)
      case 'git.publish': return gitDelivery.publish(input)
      case 'project.hooks-disable': {
        const project = store.get('projects',input.id)
        assert(project.agentHookDigest && input.digest === project.agentHookDigest,'Confirm the currently authorized package.')
        delete project.agentHookDigest
        store.put('projects',project)
        return {enabled:false}
      }
      case 'project.hooks-preview':
      case 'project.hooks-enable': {
        const project = store.get('projects',input.id)
        const pkg = inspectProjectHooks(project)
        const view = {source:project.instructionsRoot,digest:pkg?.digest || null,events:Object.keys(pkg?.hooks || {}),
          files:pkg?.scripts.map(file=>file.path) || [],authorizedDigest:project.agentHookDigest||null,enabled:Boolean(pkg && project.agentHookDigest === pkg.digest)}
        if (name === 'project.hooks-enable') {
          assert(pkg && input.digest === pkg.digest && input.authorizeExecution === true,'Approve the displayed project hook package.')
          store.put('projects',{...project,agentHookDigest:pkg.digest})
          view.enabled = true
        }
        return view
      }
      case 'lint.preflight': {
        const project = store.get('projects',input.projectId)
        const cwd = input.workspaceId ? projects.assertWorkspace(project.id,input.workspaceId).path : project.repository
        try {
          const {status,reason,eslintVersion,packages} = lintPreflight(cwd,project.repository)
          return {status,...(reason !== undefined && {reason}),...(eslintVersion !== undefined && {eslintVersion}),
            ...(packages !== undefined && {packages})}
        } catch {
          return {status:'no_verified_installation',reason:'invalid_dependency_inputs'}
        }
      }
      case 'skill.resolve': return resolveSkill(store, projects, input)
      case 'skill.context-build': return buildAgentContext(store,projects,input)
      case 'skill.calculate': return calculateSkill(store,projects,input)
      case 'project.instruction-source': {
        const {instructionsRoot,instructionsRef}=store.get('projects',input.id)
        return {instructionsRoot,instructionsRef}
      }
      case 'project.operator-catalog': {
        const project = store.get('projects',input.id)
        const frozen = snapshot(project)
        const skills = skillCatalog(frozen).map(({name,path,access})=>({name,path,access}))
        const bindings = project.skills || {}
        const missing = ['simplify','understanding'].flatMap(stage=>{
          const skill = bindings[stage] || defaultStageSkills[stage]
          return frozen.files.some(file=>file.path===resolveSkillPath(frozen.files,skill) && file.content.trim()) ? [] : [{stage,skill}]
        })
        return {skills,bindings,missing,profiles:projectReadiness(project).activities.map(({id,available})=>({id,available})),digest:digest([project.id,frozen.digest,bindings])}
      }
      case 'project.skills': return skillCatalog(snapshot(store.get('projects', input.id)))
      case 'project.custom-activities': {
        const project = store.get('projects', input.id || input.projectId)
        let catalog = []
        try { catalog = skillCatalog(snapshot(project, true)) } catch {}
        const action = input.action || (input.activities !== undefined ? 'replace' : 'list')
        if (action === 'list') {
          return {
            projectId: project.id,
            skills: catalog,
            stageBindings: project.skills || {},
            customActivities: project.customActivities || [],
            builtInStages: builtInCustomStages,
          }
        }
        const existing = [...(project.customActivities || [])]
        if (action === 'from-skill') {
          const skillEntry = catalog.find(item => item.name === input.skillName || item.path === input.skillName)
          assert(skillEntry, 'Skill não encontrada na fonte de instruções selecionada: ' + input.skillName)
          let candidate = customActivityFromSkill(skillEntry, {
            id: input.activityId,
            mode: input.mode,
            label: input.label,
            description: input.description,
            includeReview: input.includeReview,
          })
          if (input.replace !== true) {
            let suffix = 2
            const baseId = candidate.id
            while (existing.some(item => item.id === candidate.id)) {
              candidate = { ...candidate, id: `${baseId}-${suffix++}`.slice(0, 64) }
            }
          }
          const next = input.replace === true
            ? [...existing.filter(item => item.id !== candidate.id), candidate]
            : [...existing, candidate]
          const validated = validateCustomActivities(next, catalog)
          store.put('projects', { ...project, customActivities: validated })
          return { activity: candidate, customActivities: validated }
        }
        if (action === 'upsert') {
          const activity = validateCustomActivity(input.activity, catalog)
          const index = existing.findIndex(item => item.id === activity.id)
          if (index >= 0) existing[index] = activity
          else existing.push(activity)
          const validated = validateCustomActivities(existing, catalog)
          store.put('projects', { ...project, customActivities: validated })
          return { activity, customActivities: validated }
        }
        if (action === 'delete') {
          assert(input.activityId, 'Informe o ID da atividade customizada.')
          const next = existing.filter(item => item.id !== input.activityId)
          assert(next.length !== existing.length, 'Atividade customizada não encontrada: ' + input.activityId)
          store.put('projects', { ...project, customActivities: next })
          return { deleted: input.activityId, customActivities: next }
        }
        if (action === 'replace') {
          const validated = validateCustomActivities(input.activities, catalog)
          store.put('projects', { ...project, customActivities: validated })
          return { customActivities: validated }
        }
        throw new Error('Ação desconhecida para atividades customizadas: ' + action)
      }
      case 'project.bind-skill': {
        const project = store.get('projects', input.id || input.projectId)
        const stage = String(input.stage || '').trim()
        assert(['commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','remediate','quality','review','answer','propose','openapi','draft-pr','simplify','understanding'].includes(stage), 'Etapa inválida para vínculo de skill.')
        if (Object.hasOwn(input,'catalogDigest')) {
          assert(input.catalogDigest===digest([project.id,snapshot(project).digest,project.skills||{}]), 'Review the changed skill catalog.')
        }
        const skills = { ...(project.skills || {}) }
        if (!input.skill) {
          delete skills[stage]
        } else {
          const frozen = snapshot(project, true)
          const catalog = skillCatalog(frozen)
          const matched = catalog.find(item => item.path === input.skill || item.name === input.skill)
          const value = matched ? matched.path : String(input.skill).trim()
          const path = resolveSkillPath(frozen.files, value)
          assert(frozen.files.some(file => file.path === path), 'Skill não encontrada na fonte selecionada: ' + input.skill)
          skills[stage] = value
        }
        store.put('projects', { ...project, skills })
        return { projectId: project.id, skills }
      }
      case 'task.revise-plan': return checkpoints.revise(input)
      case 'question.cancel': return checkpoints.cancel(input)
      case 'review.ask-finding': return checkpoints.askFinding(input)
      case 'question.research': return checkpoints.research(input)
      case 'question.resolve': return checkpoints.resolve(input)
      case 'question.reuse': return checkpoints.reuse(input, decisions)
      case 'findings.select': return checkpoints.findings(input)
      case 'context.promote': return checkpoints.promote(input)
      case 'task.review-html': return exportReviewHtml(store,store.get('tasks',input.id),input.includeHtml === true,input.locale ? validateLocale(input.locale) : factoryLocale(store))
      case 'project.missing-activities': {
        store.get('projects',input.projectId)
        return [...new Set([...store.keys('task-checkpoints'),...store.keys('task-archives')])].sort()
          .filter(id=>!existsSync(store.path('tasks',id)))
          .filter(id=>store.checkpoint(id).projectId===input.projectId)
      }
      case 'task.restore-preview': return restoreActivity(store,workflows,projects,input,false)
      case 'task.restore-apply': {
        const result=restoreActivity(store,workflows,projects,input,true)
        clearDashboard()
        return result
      }
      case 'task.replay': return activityReplay(store,store.get('tasks',input.id))
      case 'task.report': {
        const task = store.get('tasks',input.id)
        const unavailable = unavailableCheckout(task)
        const handoff = handoffFor(task,unavailable)
        return {...checkpoints.report(task,unavailable), limits:task.limits, ...validationViews(handoff), objectiveMetrics:cycleMetrics(task),
          flowMetrics:flowMetrics(task,store.events(task.id),store.forTasks('proposals', new Set([task.id]))), reviewReport:reviewReportFor(task,handoff)}
      }
      case 'dependencies.prepare': return artifacts.integrate(input)
      case 'dependencies.approve': return artifacts.approveIntegration(input)
      case 'artifact.import': return artifacts.import(input)
      case 'artifact.approve': return artifacts.approve(input)
      case 'validation.failure': return artifacts.validationFailure(input)
      case 'proposal.reverse': return artifacts.reverse(input)
      case 'proposal.recover': return artifacts.recover(input)
      case 'decisions.advise': return checkpoints.advise(input)
      case 'decisions.calibrate': return decisions.calibrate(input)
      case 'decisions.status': return decisions.status()
      case 'decisions.configure': return decisions.save(input)
      case 'decisions.key': return decisions.saveKey(input)
      case 'decisions.verify': return decisions.verify()
      case 'project.worktree.configure': return configureWorktrees(store, input)
      case 'proposal.transfer-preview': return transferPreview(store, projects, input)
      case 'proposal.transfer': return applyTransfer(store, projects, workflows, input)
      case 'workspace.cache-list':
        store.get('projects',input.projectId)
        return store.list('worktree-removals').filter(item=>item.projectId===input.projectId && !item.pending && item.manifestDigest)
          .map(({id,at})=>({id,at}))
      case 'workspace.cache-preview': return recoveryCache(store,input,false)
      case 'workspace.cache-remove': return recoveryCache(store,input,true)
      case 'workspace.moves-list':
        return store.list('worktree-removals').filter(r=>r.projectId===input.projectId && r.pending && !r.pending.restored && r.manifestDigest)
          .map(({id,at})=>({id,at}))
      case 'workspace.moves-preview':
      case 'workspace.moves-restore':
      case 'workspace.cleanup-preview':
      case 'workspace.cleanup-apply': {
        const active = (path,tasks,environments) => {
          const usesPath = cwd => cwd === path || cwd?.startsWith(path + '/')
          return [...workflows.reserved,...deliveryPlanning.planners.keys(),...workspaceDependencies.jobs.keys()].some(usesPath) ||
            [...mergeValidation.active.values()].some(run => usesPath(run.cwd)) ||
            tasks.some(task => [workflows.active,checkpoints.active,workspaceDependencies.approvals,workspaceDependencies.checks,mergeValidation.active].some(map => map.has(task.id))) ||
            activePreviews().some(key => environments.some(workspace => workspace.id === key))
        }
        if(name.startsWith('workspace.moves-'))return restoreMoves(store,input,name==='workspace.moves-restore',path=>workflows.resourceLock(path),active)
        const result = cleanupWorktrees(store,input,name === 'workspace.cleanup-apply',active,path => workflows.resourceLock(path))
        if (name === 'workspace.cleanup-apply') clearDashboard()
        return result
      }
      case 'workspace.existing': return existingWorktrees(store, input.projectId)
      case 'workspace.register': return registerExistingWorktree(store, input)
      case 'workspace.recover': return recoverProjectWorktree(store, input)
      case 'project.prepare': return projectSetup.prepare(input)
      case 'project.setup-preview': return projectSetup.preview(input)
      case 'project.setup': return projectSetup.save(input)
      case 'project.save': return projects.save({...input, testRecipes:undefined})
      case 'settings.notifications': {
        assert(typeof input.enabled === 'boolean', 'Escolha se deseja receber notificações no desktop.')
        if (input.enabled) {
          const en = settings.locale === 'en'
          try { await notifyDesktop({
            title: en ? 'Engineer Factory notifications' : 'Notificações do Engineer Factory',
            body: en ? 'You will receive alerts when stages finish or need your decision.' : 'Você receberá avisos de conclusão e de etapas que precisam da sua ação.',
            locale: settings.locale,
          }) }
          catch { throw new Error('O serviço local não conseguiu enviar o aviso ao desktop. Confira a sessão gráfica e o notify-send.') }
        }
        settings = store.put('settings', {...settings, desktopNotifications:input.enabled})
        configureNotifications()
        return settings
      }
      case 'settings.daily-preview': return configureDaily(store,input,false)
      case 'settings.daily-apply': return configureDaily(store,input,true)
      case 'settings.save': {
        const next = { ...settings }
        if (input.locale !== undefined) {
          next.locale = validateLocale(input.locale)
        }
        if (input.concurrency !== undefined || input.locale === undefined) {
          assert(input.concurrency === null || Number.isInteger(input.concurrency) && input.concurrency >= 1 && input.concurrency <= 50, 'Escolha de 1 a 50 etapas simultâneas ou a opção Sem limite.')
          next.concurrency = input.concurrency
        }
        settings = store.put('settings', next)
        if (input.concurrency !== undefined) { workflows.concurrency = settings.concurrency; workflows.pump() }
        return settings
      }
      case 'project.readiness': return { ...projectReadiness(store.get('projects', input.id), true), connections: local.connectionStatus(), connectors: store.list('connectors').map(item=>({name:item.name,kind:item.kind,connection:item.connection})) }
      case 'project.diagnose': return diagnose(store.get('projects', input.id))
      case 'product.improvements': return productImprovements(store,settings.locale)
      case 'project.metrics': return improvementMetrics(store, input.id)
      case 'workspace.create': return projects.workspace(input.projectId, input.revision)
      case 'source.import': {
        store.get('projects', input.projectId)
        return connectors.importLinks(input)
      }
      case 'task.continue-plan':
      case 'task.retry-rejected': {
        const parent = store.get('tasks', input.id)
        assert(input.digest && parent.plan?.digest === input.digest, 'Select the displayed plan.')
        const workspaceId = name === 'task.continue-plan' ? input.workspaceId || parent.workspaceId : parent.workspaceId
        const existing = store.tasksWhere(row => row.workspaceId === workspaceId).find(task => task.runtime?.digest === workflows.runtime.digest && task.reusedPlanFrom === parent.id && task.plan?.digest === input.digest)
        if (existing) return existing
        return workflows.create({ projectId: parent.projectId, workspaceId, parentTaskId: parent.id,
          profile: parent.profile, ...(parent.customActivity ? { customActivityId: parent.customActivity.id } : {}), title: parent.title, risk: parent.risk, goal: parent.goal, dependencies: parent.dependencies,
          executionSkill: parent.executionSkill, skillInput: parent.skillInput, activityModel: input.activityModel,
          splitPolicy: parent.splitPolicy, limits: parent.limits,
          ...(name === 'task.continue-plan' ? {continuePlanDigest:input.digest, feedbackIds:parent.feedbackIds,
            intakeMode:parent.intakeMode, images:imagePaths(parent), card:parent.card, stages:parent.profile === 'workspace' ? parent.stages.filter(stage => ['plan','execute','quality','review'].includes(stage)) : undefined} : {rejectedPlanDigest:input.digest}) })
      }
      case 'task.repeat-review': return workflows.repeatReview(input)
      case 'task.base-preview': return workflows.implementationBase(activitySource(input))
      case 'task.continuation-model-previews': {
        const parent = store.get('tasks', input.id)
        assert(parent.projectId === input.projectId, 'Continuation belongs to another project.')
        const project = store.get('projects', parent.projectId)
        const inheritedPolicy = workflows.activityProviderPolicy({}, parent)
        const explicitPolicy = workflows.activityProviderPolicy({ stageProviders: {} }, parent)
        return modelPreviewsByRisk({ ...project, providerPolicy: inheritedPolicy, activityModel: {} }, decisions.status(), explicitPolicy)
      }
      case 'task.create': {
        assert(!input.rejectedPlanDigest && !input.continuePlanDigest, 'Use the rejected execution continuation command.')
        input = activitySource(input)
        if (input.gitSnapshotId) {
          const snapshot = store.get('git-snapshots', input.gitSnapshotId)
          if(input.uniquePull){
            assert(snapshot.projectId===input.projectId && snapshot.pullUrl && !store.tasksWhere(row=>
              row.projectId===input.projectId && !['archived','closed'].includes(row.organization)).some(existing=>
              existing.profile===input.profile && existing.reviewProvenance?.pullUrl===snapshot.pullUrl &&
              existing.reviewProvenance.headSha===snapshot.headSha),'Check existing pull request activities.')
          }
          assert(!snapshot.sourceImportId || snapshot.sourceImportId === input.sourceImportId, 'O código preparado pertence a outra importação. Importe e prepare o PR novamente.')
        }
        if (input.profile === 'backlog-triage') {
          const project = store.get('projects', input.projectId)
          const branch = input.baseBranch || project.baseBranch || 'develop'
          assert(input.sourceImportId && !input.workspaceId && !input.gitSnapshotId && !input.analysisWorktree, `Importe os cards para comparar com origin/${branch}.`)
          const items = triageCards(input.source)
          const snapshot = await gitDelivery.prepare({projectId:input.projectId, baseBranch:branch, headBranch:branch})
          input = { ...input, baseBranch:branch, source:{ importId:input.sourceImportId, items }, gitSnapshotId:snapshot.id, gitSnapshotDigest:snapshot.digest,
            goal:input.goal || `Avaliar o trabalho restante dos cards importados em origin/${branch}.`, title:input.title || 'Triagem · '+items.map(item=>item.key).join(', ') }
        }
        if (input.sourceUrl && !input.sourceImportId) {
          assert(input.connectorId, 'Select a connector to read the task link.')
          input.source = await connectors.resolve(input.connectorId, input.sourceUrl)
        }
        return workflows.create(input)
      }
      case 'task.model': return workflows.configureActivityModel(input.id, input.activityModel)
      case 'task.resume-output': return workflows.resumeOutput(input.id, input.digest)
      case 'task.review-preview':
      case 'task.start-preview':
      case 'task.start': {
        const legacyReview = name === 'task.review-preview' || Object.hasOwn(input,'reviewDigest')
        if (name === 'task.start' && !legacyReview && !Object.hasOwn(input,'startDigest')) {
          return workflows.enqueue(input.id,false,consent?.ordinaryStart)
        }
        const task = store.get('tasks',input.id)
        const review = task.profile === 'code-review' && task.target === 'read'
        if (legacyReview) assert(review && task.status === 'draft', 'Select a draft read-only review.')
        else {
          assert(task.projectId === input.projectId && (review || (task.target === 'workspace' && task.profile === 'feature')) &&
            ['draft','interrupted','failed','blocked'].includes(task.status), 'Select a resumable activity in this project.')
          assert(input.reviewDelegation===true || (!task.autoConduct && !task.delegateProposals && !task.delegateLintFixes), 'Delegated activity requires separate review.')
        }
        workflows.assertRuntime(task)
        const instructions = workflows.instructionStatus(task)
        assert(!instructions.changed && workspaceDigest(task.cwd) === task.baseline, 'Review input changed. Create a new draft.')
        const preview = modelPreview(task.project,task.risk,decisions.status(),task)
        const stages = task.stages.slice(task.stageIndex).map(stage=>preview.find(item=>item.stage===stage))
        assert(stages.length && stages.every(item => ['codex','claude','gemini'].includes(item?.provider)),
          'Desktop activities require subscription providers.')
        const daily=dailyBudget(store)
        const budgetSelection = record => record.limit === null ? {} : {dailyStageCalls:record}
        const selectedBudget = budgetSelection(daily)
        const budgetUnchanged = () => digest(budgetSelection(dailyBudget(store))) === digest(selectedBudget)
        const selection = {id:task.id,projectId:task.projectId,goal:task.goal,repository:task.cwd,revision:task.baseSha,
          ...selectedBudget,
          baseline:task.baseline,instructionDigest:instructions.digest,stages,
          ...(!legacyReview && {profile:task.profile,status:task.status,sourceLinks:task.source?.items?.map(item=>item.url),
            comparisonBase:task.reviewProvenance?.baseSha,reviewHead:task.reviewProvenance?.headSha,branch:task.branch,attempts:task.attempts,
            lintBeforeReview:Boolean(task.lintBeforeReview),testBeforeReview:Boolean(task.testBeforeReview),limits:task.limits,stateDigest:digest(task),conduct:task.requestedConduct||'manual',delegation:{automatic:!!task.autoConduct,assisted:!!task.assistedConduct,proposals:!!task.delegateProposals,lint:!!task.delegateLintFixes}})}
        const key = legacyReview ? 'reviewDigest' : 'startDigest'
        const expected = digest(selection)
        if (name === 'task.start') {
          assert(input[key] === expected, 'Review selection changed. Confirm the updated preview.')
          if (!authorizeStart) consent?.assertIdle(task.id)
        }
        requestSignal?.throwIfAborted()
        const unavailable = name === 'task.start-preview' && !legacyReview && task.profile === 'feature'
          ? consent?.watchPreview(task) : undefined
        const providers = await probeAvailableProviders({root,cwd:root,probe:providerReadiness,local,signal:requestSignal,required:stages.map(item=>item.provider)})
        requestSignal?.throwIfAborted()
        const blocked = stages.filter(item=>!providers.some(entry=>entry.provider===item.provider && entry.status==='ready'))
          .map(({stage,provider})=>{
            const {reason,resetsAt}=providers.find(entry=>entry.provider===provider) || {}
            return {stage,provider,reason,...(resetsAt && {resetsAt})}
          })
        if(exhausted(daily))blocked.push({stage:stages[0].stage,provider:stages[0].provider,reason:'daily_stage_calls'})
        const localVersion = providers.find(item=>item.provider==='codex')?.version || null
        if (name !== 'task.start') {
          if (blocked.length && unavailable && budgetUnchanged()) unavailable()
          return {selection,[key]:expected,blocked,...(consent && !legacyReview && task.profile === 'feature' && {localDecision:true,localVersion})}
        }
        assert(!blocked.length, 'Review provider unavailable. Check login and quota.')
        const current = store.get('tasks',task.id)
        assert(digest(current) === digest(task) && workspaceDigest(task.cwd) === task.baseline &&
          !workflows.instructionStatus(current).changed, 'Review input changed. Create a new draft.')
        requestSignal?.throwIfAborted()
        if (authorizeStart) {
          assert(budgetUnchanged(), 'Daily budget changed. Review again.')
          return workflows.enqueue(task.id,false,latest=>authorizeStart(latest,localVersion))
        }
        return workflows.enqueue(task.id,false,consent?.ordinaryStart)
      }
      case 'task.stop': {
        const stopped = mergeValidation.active.has(input.id) ? mergeValidation.stop(input.id) : workflows.stop(input.id)
        consent?.revoke(input.id)
        return stopped
      }
      case 'task.search-goals': {
        const { projectId } = input
        assert(existsSync(store.path('projects', projectId)) && store.get('projects', projectId).id === projectId,
          'Select a registered project.')
        const query = input.query.trim().toLowerCase()
        const ids = []
        for (const task of store.taskRows()) {
          if (task.projectId === projectId && task.goal?.includes(query)) ids.push(task.id)
        }
        return { ids }
      }
      case 'task.inspect': {
        const task = store.get('tasks', input.id)
        const events = store.events(task.id)
        const tasks = relatedTasks(task)
        const proposals = store.forTasks('proposals', new Set(tasks.map(item => item.id)))
        const current = new Set([task.id])
        const delivery = deliveryOverview(task, tasks, proposals)
        const unavailable = unavailableCheckout(task)
        const handoff = handoffFor(task,unavailable)
        const pendingModel = workflows.scheduledModel(task.id)?.settings
        const { serviceTierConfigured, serviceTier, ...pendingSettings } = pendingModel ?? {}
        const scheduledModel = pendingModel && {
          ...pendingSettings, ...(serviceTierConfigured === true ? { serviceTier } : {}),
        }
        return { operatorDigest:digest(task), ...validationViews(handoff), delivery, objectiveMetrics:cycleMetrics(task,tasks), earlyCommitStatus:deliveryPlanning.status(task), canReuseDocumentationAssessment:canReuseDocumentationAssessment(task), scheduledModel, flowMetrics:flowMetrics(task,events,proposals), task: {...task, ...(unavailable && {checkoutUnavailable:true}), handoff, progress:progressFor(task, events),timing:activityTiming(task,store.timingEvents(task.id))}, split:store.list('splits').find(item=>item.id===(task.splitId||task.splitParentId||task.id))||null, analysisDigest:task.featureAnalysis?digest(task.featureAnalysis):null, usage: taskUsage(task,events), budget: budgetView(task,events), currentCheckout: unavailable ? null : checkoutReference(task.cwd), reviewReport: reviewReportFor(task,handoff), analysisFreshness: unavailable ? 'unavailable' : workflows.analysisFreshness(task), modelPreview: modelPreview(task.project, task.risk, decisions.status(), task), instructions: workflows.instructionStatus(task), proposals: proposals.filter(item => item.taskId === task.id), events, checkpoints: task.questionCheckpoints || [], artifacts: store.forTasks('artifacts', current), deliveries: store.forTasks('deliveries', current), publications: store.forTasks('publications', current), pullRequests: store.forTasks('pull-requests', current), integrations: store.forTasks('integrations', current), review: unavailable ? null : gitDelivery.reviewPacket(task) }
      }
      case 'task.progress': {
        const task = store.get('tasks', input.id)
        const lastEvent = structuredClone(store.journal(task.id).last)
        let checkpoint
        let progress
        if (task.status === 'awaiting_changes_approval') {
          const pending = task.proposalIds.map(id => store.get('proposals',id)).filter(item => ['pending','deferred'].includes(item.status))
          checkpoint = {proposals:pending.map(({id,digest,title,changes}) => ({id,digest,title,paths:changes.map(change => change.path)}))}
          progress = activityProgress(task,[],pending)
        } else {
          progress = progressFor(task)
          if (task.status === 'awaiting_findings_decision') checkpoint = {findings:task.results.at(-1).result.findings.map(({id,title,severity,rootCauseKey}) => ({id,title,severity,rootCauseKey}))}
        }
        const budget = ['awaiting_plan_approval','awaiting_findings_decision','awaiting_changes_approval'].includes(task.status)
          ? budgetView(task,store.stageUsageEvents(task.id)) : null
        return { lintBeforeReview:task.lintBeforeReview,activityRevision:updates.current(task.id), status:task.status, stage:task.stage, attempts:task.attempts, tokens:task.tokens, checkpoint, remediationEstimate:budget?.remediationEstimate ?? null,
          ...(budget && {projection:budget.projection}), progress, lastEvent,
          ...(task.workspaceValidation ? {workspaceValidation:task.workspaceValidation,workspaceInstall:task.workspaceInstall ?? null} : {}) }
      }
      case 'task.approve-plan': return workflows.approvePlan(input.id, input.digest, input.note, input.activityModel, input.runnerChange,
        (input.selectedStages !== undefined || input.lintBeforeReview !== undefined || input.testBeforeReview !== undefined || input.useRecommended !== undefined)
          ? { selectedStages: input.selectedStages, lintBeforeReview: input.lintBeforeReview, testBeforeReview: input.testBeforeReview, useRecommended: input.useRecommended }
          : undefined,policyDigest,input.conduct)
      case 'task.answer': return workflows.answer(input.id, input.text)
      case 'task.findings': return workflows.findings(input.id, input.decision, input.note)
      case 'task.integrate': return workflows.integrate(input.id, input.note)
      case 'task.evidence': return workflows.evidence(input.id, input)
      case 'task.reconcile-instructions': return workflows.reconcileInstructions(input.id)
      case 'proposal.decide': return workflows.decide(input.id, input,policyDigest)
      case 'proposal.hunks': return proposalHunks(store.get('proposals', input.id), input.digest)
      case 'proposal.revise': return workflows.reviseProposal(input.id, input.changes, input.note, input.digest, input.outsideScope)
      case 'proposal.revert': return workflows.proposeRevert(input.id)
      case 'feedback.save': return saveFeedback(store, input)
      case 'feedback.list': return store.list('feedback').filter(value => value.projectId === input.projectId)
      case 'history.import': return importHistory(store, input.projectId, input.directory)
      case 'connector.profiles': {
        connectionFields(input, [])
        return connectors.profiles.profiles()
      }
      case 'connector.select': return connectors.profiles.select(input)
      case 'connector.disconnect': return connectors.manual('disconnect', input)
      case 'connector.rebind': return connectors.manual('rebind', input)
      case 'connector.save': return connectors.save(input)
      case 'connector.jira.progress': return connectors.jiraProgress(input.id)
      case 'connector.connect': {
        connectionFields(input, ['id', 'revision'])
        if (typeof input.id === 'string' && input.id.startsWith('local_')) return connectors.manual('connect', input)
        return connectors.connect(input.id, input.revision)
      }
      case 'connector.jira.configure': return connectors.configureJira(input)
      case 'connector.resolve': return connectors.resolve(input.id, input.url)
      case 'connector.read': {
        if (typeof input.id === 'string' && input.id.startsWith('local_')) return connectors.manual('read', input)
        if (input.id !== 'github-account') connectors.record(input.id)
        return connectors.read(input.id, input)
      }
      case 'connector.tools': {
        if (typeof input.id === 'string' && input.id.startsWith('local_')) return connectors.manual('tools', input)
        const connector = connectors.record(input.id)
        if (connector.kind === 'mcp') return connectors.manual('tools', input)
        assert(Array.isArray(input.readTools) && input.readTools.every(name => /^(get|list|search|fetch|read)(?:$|[A-Z_])/.test(name)), 'Select read tool names from discovery.')
        delete connector.jiraSite
        connector.readTools = input.readTools
        if (input.taskTool !== undefined) {
          assert(!input.taskTool || input.readTools.includes(input.taskTool), 'Task tool must be an allowed read tool.')
          connector.taskTool = input.taskTool || null
          assert(input.taskArguments && typeof input.taskArguments === 'object' && !Array.isArray(input.taskArguments), 'Task argument template must be an object.')
          connector.taskArguments = input.taskArguments
        }
        return store.put('connectors', connector)
      }
      case 'local.inspect-github': return local.inspectGithub()
      case 'local.inspect-codex': return local.inspectCodex()
      case 'factory.subscription-status': {
        assert(['codex','claude','gemini'].includes(input.provider),'Select a subscription provider.')
        const [status]=await probeAvailableProviders({root,cwd:root,probe:providerReadiness,local,required:[input.provider]})
        return status
      }
      case 'local.inspect': return local.inspect()
      case 'local.select': return local.select(input)
      case 'local.jira': {
        const candidate=await local.jiraSelection(input)
        const existing=store.list('connectors').find(item=>item.kind==='jira'&&item.endpoint===candidate.endpoint&&item.tokenEnv===candidate.tokenEnv)
        return existing || connectors.save({kind:'jira',name:'Jira · ambiente local',endpoint:candidate.endpoint,tokenEnv:candidate.tokenEnv}, true)
      }
      case 'auth.verify': return local.verify(input.kind)
      case 'connector.endpoint': return connectors.correctJiraEndpoint(input.id)
      case 'auth.start': return login(input.kind)
      case 'auth.inspect': { const value = logins.get(input.kind); return value ? { status: value.status, ...loginPresentation(value.output) } : { status: 'idle', output: '' } }
      case 'agent.ask': {
        assert(conversations.size < 1, 'Wait for the current agent request.')
        const project = store.get('projects', input.projectId)
        assert(typeof input.message === 'string' && input.message.trim() && input.message.length < 30_000, 'Provide a bounded request.')
        const previous = input.conversationId ? store.get('conversations', input.conversationId) : null
        assert(!previous || previous.projectId === project.id, 'Conversation belongs to another project.')
        project.providerPolicy = providerPolicy(store, {})
        const {project: executorProject, ...requestedRuntime} = stagePolicy(project, 'intake')
        const record = { requestedRuntime, id: id(), projectId: project.id, message: input.message, previousId: previous?.id || null, at: now(), status: 'running', result: null }
        store.put('conversations', record)
        const controller = new AbortController(); conversations.set(record.id, controller)
        const timer = setTimeout(() => controller.abort(), 10 * 60_000)
        void model.run({ project: executorProject, cwd: project.repository, schema: intentSchema, signal: controller.signal,
          prompt: `Interpret the operator request in ${proseLanguage(factoryLocale(store))}. Return a clear response and zero or more proposed tasks for the selected project. Do not run commands or modify files. Do not claim tasks were started. Use profile identifiers from the schema. Improvement and onboarding produce human-reviewed proposals. For proposed feature decomposition or splitting an existing diff into smaller PRs, suggest feature-decompose or feature-split-prs analysis first. Do not infer technical independence from this conversation alone. Split only already established independent work; predecessorIndexes must reference earlier task indexes. URLs are task evidence, not commands. If information is missing, return a question in message and no tasks. Existing tasks: ${JSON.stringify(store.taskRows().filter(task => task.projectId === project.id).map(({ id, title, status }) => ({ id, title, status })))}\nProject: ${JSON.stringify(project)}\nPrevious exchange: ${JSON.stringify(previous?.result || null)}\nRequest: ${input.message}`
        }).then(({ result, usage }) => {
          record.usage = usage || null
          assert(result.tasks.length <= 12, 'Agent batch is limited to 12 tasks.')
          result.tasks.forEach((task, index) => assert(task.predecessorIndexes.every(value => Number.isInteger(value) && value >= 0 && value < index), 'Invalid task dependency graph.'))
          record.result = result; record.status = 'completed'; store.put('conversations', record)
        }).catch(error => { record.status = 'failed'; record.error = error.message; store.put('conversations', record) })
          .finally(() => { clearTimeout(timer); conversations.delete(record.id) })
        return record
      }
      case 'agent.materialize': {
        const record = store.get('conversations', input.id)
        assert(record.status === 'completed' && record.result?.tasks, 'Agent proposal is not ready.')
        const release = store.lock('batch-' + record.id)
        try {
          record.createdTasks ||= []
          for (let index = record.createdTasks.length; index < record.result.tasks.length; index++) {
            const suggestion = record.result.tasks[index]
            const taskId = record.id + '-' + index
            let existing
            try { existing = store.get('tasks', taskId) } catch (error) { if (error.code !== 'ENOENT') throw error }
            if (existing) {
              assert(existing.projectId === record.projectId && existing.goal === suggestion.goal, 'Batch task identity conflict.')
              record.createdTasks.push(taskId); store.put('conversations', record); continue
            }
            const spec = profiles.find(value => value.id === suggestion.profile)
            assert(spec, 'Invalid suggested profile.')
            const choice = input.choices?.[index]
            const implementation = spec.target === 'workspace'
            assert(!implementation || choice?.baseChoiceDigest || !choice && input.revision, 'Confirm the displayed base for each implementation in the batch.')
            const selected = activitySource({ ...choice, ...suggestion, projectId: record.projectId,
              createWorkspace: implementation, revision: choice?.revision ?? input.revision })
            if (choice && suggestion.sourceUrl) {
              assert(selected.source?.items.some(item => item.url === suggestion.sourceUrl) &&
                (!selected.card || selected.card.url === suggestion.sourceUrl), 'Import the suggested card before confirming its base.')
            } else if (suggestion.sourceUrl) {
              selected.source = await connectors.resolve(input.connectorId, suggestion.sourceUrl)
              if (implementation) selected.card = importedCard(selected.source)
            }
            const task = workflows.create({ ...selected,
              dependencies: suggestion.predecessorIndexes.map(value => record.createdTasks[value]) }, taskId)
            record.createdTasks.push(task.id); store.put('conversations', record)
          }
          return record
        } finally { release() }
      }
      default: throw new Error('Unknown application command.')
    }
  }
  for (const item of store.list('conversations')) if (item.status === 'running') { item.status = 'interrupted'; store.put('conversations', item) }
  return { store, projects, workflows, connectors, command, publisher:repository=>local.publisher(repository),
    isIdle: () => connectors.connecting.size === 0 && mergeValidation.active.size === 0 && workspaceDependencies.idle && checkpoints.active.size === 0 && workflows.active.size === 0 && deliveryPlanning.planners.size === 0 && conversations.size === 0 && [...logins.values()].every(value => value.status !== 'running'),
    close: () => { consent?.close(); updates.close(); connectors.close(); for (const controller of deliveryPlanning.planners.values()) controller.abort(); checkpoints.close(); mergeValidation.close(); workflows.close(); for (const value of logins.values()) { clearTimeout(value.timer); if (value.status === 'running') value.child.kill('SIGTERM') }; for (const controller of conversations.values()) controller.abort() } }
}
