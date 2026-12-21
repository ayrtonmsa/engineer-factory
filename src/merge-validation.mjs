import { assert, digest, id, now, workspaceDigest } from './files.mjs'
import { activityLintExecutionOptions, activityLintPaths, assessActivityLint } from './activity-lint.mjs'
import { appendTestEvidence, mergeOnlyRecipe, previewValidationRecipe, runValidationRecipe, saveTestReport } from './focused-tests.mjs'
import { handoffSummary } from './review-report.mjs'

const unsafeText = /-----BEGIN [^-]*PRIVATE KEY-----|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA)[A-Za-z0-9_-]{8,}|\b(?:Bearer|Basic)\s+[A-Za-z0-9._+/=-]+|\b(?:token|password|passwd|secret|api[_-]?key|signature|credential)\s*[=:]\s*\S+|\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/i
const invalidEvidence = 'Use credential-free validation evidence and a plain run ID or HTTPS run URL without parameters.'

export function validationText(value, limit = 4000, allowUrl = false) {
  assert(typeof value === 'string' && value.length <= limit, invalidEvidence)
  let decoded = value.trim()
  for (let depth = 0; depth < 3; depth++) {
    assert(!unsafeText.test(decoded) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(decoded) &&
      (allowUrl || !/\b[a-z][a-z+.-]*:\/\//i.test(decoded)), invalidEvidence)
    if (!/%[a-f\d]{2}/i.test(decoded)) return value.trim()
    try { decoded = decodeURIComponent(decoded) } catch { throw new Error(invalidEvidence) }
  }
  throw new Error(invalidEvidence)
}

export function validationReference(value) {
  const reference = validationText(value, 2000, true)
  if (/^https:\/\//i.test(reference)) {
    const url = URL.parse(reference)
    assert(url?.protocol === 'https:' && url.hostname && !url.username && !url.password &&
      !/[\s@?#\\]/.test(reference) && !/%(?:2f|3f|23|40|5c|25)/i.test(reference), invalidEvidence)
    return url.href
  }
  assert(/^[a-z\d][a-z\d_. /-]*$/i.test(reference) && !reference.includes('//') &&
    !reference.split('/').some(part => ['.','..'].includes(part.trim())), invalidEvidence)
  return reference
}

const reviewedBaselineRequired = 'The workspace no longer matches a reviewed baseline. Create a continuation to validate its current content.'

export function recordedReviewBaseline(task) {
  const results = task.results || []
  const review = results.findLast(item => item.stage === 'review' && item.result) ||
    results.findLast(item => item.stage === 'quality' && item.result)
  if (!review) return undefined
  const assessment = review.result.reviewAssessment
  return review.baseline && (!assessment || assessment.reviewedBaseline === review.baseline) ? review.baseline : null
}

export function validationLink(task, input) {
  assert(input.failureKind === undefined || (input.status === 'failed' &&
    ['code','environment','not_started','unknown'].includes(input.failureKind)), 'Invalid validation failure cause.')
  const cause = input.failureKind ? {failureKind:input.failureKind} : {}
  if (input.validationItemId === undefined) return cause
  const invalidLink = 'Select a validation item on this baseline and confirm the result covers the entire item.'
  assert(input.coversItem === true, invalidLink)
  assert(recordedReviewBaseline(task) === input.digest, reviewedBaselineRequired)
  const validation = handoffSummary(task)?.mergeValidation
  const item = validation?.checks.find(check => check.id === input.validationItemId && check.kind !== 'external')
  assert(item && validation.baseline === input.digest, invalidLink)
  assert(item.status !== 'not_applicable', 'Evidence cannot be linked to a validation item that is not applicable.')
  const categories = {eslint:'lint', isolated:'unit', integration:'integration', full:'unit', typecheck:'typecheck', openapi:'openapi'}
  assert(item.kind !== 'local' || input.category === categories[item.id], 'Evidence category must match the selected check.')
  if (item.kind === 'local' && item.id !== 'eslint') {
    assert(item.recipeDigest && input.recipeDigest === item.recipeDigest,
      'The test recipe is missing or changed. Refresh the validation check and confirm the current recipe digest.')
  }
  return {...cause, validationItemId:item.id, coversItem:true, ...(item.recipeDigest && {recipeDigest:item.recipeDigest})}
}

export function saveLintReport(store, task, evidence) {
  const reportId = digest([task.id, task.baseline])
  const attemptReportId = id()
  const report = {taskId:task.id, ...evidence, reportId, attemptReportId}
  store.put('lint-reports', {...report, id:attemptReportId})
  store.put('lint-reports', {...report, id:reportId})
  return {...evidence, reportId, attemptReportId, diagnosticCount:evidence.diagnostics.length,
    diagnostics:evidence.diagnostics.filter((item, index) => item.changed || index < 50)}
}

const retryable = new Set(['pending','did_not_start'])

function evidenceIdentity(task) {
  return digest([task.validationEvidence, task.mergeValidationApproval, task.lintEvidence,
    task.testEvidence, task.focusedTests, task.workspaceValidation])
}

export class MergeValidation {
  constructor(store, workflows) {
    this.store = store
    this.workflows = workflows
    this.dependencies = workflows.workspaceDependencies
    this.active = new Map()
  }

  state(taskId) {
    const task = this.dependencies.withCurrentTestRecipes(this.store.get('tasks', taskId))
    const handoff = handoffSummary(task)
    assert(handoff && task.finalDigest && !['closed','archived'].includes(task.organization?.state),
      'Select an open activity that reached human review.')
    assert(task.status !== 'awaiting_findings_decision', 'Resolve pending findings before retrying merge validation.')
    this.workflows.assertRuntime(task)
    this.dependencies.verify(task, {requirePrepared:false})
    const recordedBaseline = recordedReviewBaseline(task)
    // Legacy and custom workflows can reach handoff without a recorded review stage.
    const reviewed = recordedBaseline === undefined
      ? !this.store.list('deliveries').some(receipt => receipt.taskId === task.id &&
        ['completed','superseded'].includes(receipt.status) && receipt.baseline !== handoff.baseline)
      : recordedBaseline === handoff.baseline
    assert(reviewed && task.baseline === handoff.baseline && workspaceDigest(task.cwd) === handoff.baseline,
      reviewedBaselineRequired)
    const context = this.dependencies.context(task)
    const identity = digest([context.identity, task.id, task.projectId, task.workspaceId, task.cwd,
      task.project.testRecipes, task.project.testRecipesDigest, task.status, task.lintBeforeReview,
      task.baseSha, task.reviewProvenance, task.plan?.paths, task.plan?.digest, handoff.reviewStatus,
      (task.results || []).filter(item => ['quality','review'].includes(item.stage))])
    return {task, handoff, context, identity}
  }

  plan(state, checkIds) {
    const {task, handoff, context, identity} = state
    const checks = [], excluded = []
    const explicit = checkIds !== undefined
    if (explicit) {
      const eligible = new Set(handoff.mergeValidation.checks
        .filter(item => item.kind === 'local' && retryable.has(item.status) &&
          (item.id === 'eslint' || item.recipeDigest)).map(item => item.id))
      assert(Array.isArray(checkIds) && checkIds.length > 0 && checkIds.length <= eligible.size &&
        new Set(checkIds).size === checkIds.length && checkIds.every(value => typeof value === 'string' && eligible.has(value)),
      'Select distinct eligible local validation checks.')
      if (checkIds.some(mergeOnlyRecipe)) assert(recordedReviewBaseline(task) === handoff.baseline, reviewedBaselineRequired)
    }
    for (const item of handoff.mergeValidation.checks) {
      if (item.kind !== 'local') {
        if (item.status !== 'passed') excluded.push({id:item.id, text:item.text, reason:'external_executor_required'})
        continue
      }
      if (!retryable.has(item.status)) {
        if (item.reason === 'no_matching_files' || explicit) excluded.push({id:item.id, reason:item.reason || 'not_pending'})
        continue
      }
      if (explicit ? !checkIds.includes(item.id) : mergeOnlyRecipe(item.id)) {
        excluded.push({id:item.id, reason:'not_selected'})
        continue
      }
      const lint = item.id === 'eslint'
      if (!lint && !task.project.testRecipes?.[item.id]) {
        excluded.push({id:item.id, reason:'recipe_not_declared'})
        continue
      }
      const preview = lint ? null : previewValidationRecipe(task, item.id, context)
      const paths = lint ? activityLintPaths(task) : preview.paths
      const tool = lint ? context.installation : context.tools[item.id]
      const available = lint ? tool.status === 'matched' : tool.status === 'ready'
      const noPaths = item.scope !== 'project' && !paths.length
      if (noPaths || (!available && !mergeOnlyRecipe(item.id))) {
        excluded.push({id:item.id, reason:noPaths ? 'no_matching_files' : tool.reason || tool.status})
        continue
      }
      const command = lint ? 'eslint' : preview.command
      const {args,timeoutMs} = lint ? activityLintExecutionOptions(paths) : preview
      checks.push({id:item.id, baseline:handoff.baseline, scope:item.scope, cwd:'.', command, args, paths,
        environment:item.id === 'integration' ? 'host' : 'sandbox',
        ...(item.recipeDigest && {recipeDigest:item.recipeDigest}),
        prerequisites:lint ? 'Bubblewrap and the resolved ESLint configuration.' : preview.prerequisites,
        requiresDependencyConfirmation:preview?.requiresDependencyConfirmation || false,
        readinessReason:available ? item.reason || null : tool.reason || tool.status, timeoutMs,
        executionDigest:preview?.digest || digest([context.identity, command, args])})
    }
    if (explicit) checks.sort((a,b) => checkIds.indexOf(a.id) - checkIds.indexOf(b.id))
    const view = {taskId:task.id, workspaceId:task.workspaceId, baseline:handoff.baseline,
      ...(explicit && {checkIds:[...checkIds]}), checks, excluded}
    return {...view, digest:digest([view, identity, handoff.mergeValidation, evidenceIdentity(task)])}
  }

  assertIdle(task) {
    assert(!this.workflows.closing && !this.workflows.reserved.has(task.cwd) && !this.dependencies.checks.has(task.id) &&
      !this.dependencies.approvals.has(task.id) && !this.store.list('tasks').some(item => item.cwd === task.cwd && item.status === 'queued'),
    'The workspace is busy. Wait before retrying merge validation.')
  }

  preview(taskId, checkIds) {
    const state = this.state(taskId)
    this.assertIdle(state.task)
    return this.plan(state, checkIds)
  }

  async run(input) {
    const note = validationText(input.note)
    assert(note, 'Record approval of the displayed merge validation checks.')
    const original = this.state(input.id)
    this.assertIdle(original.task)
    const {task, identity} = original
    const release = this.workflows.resourceLock(task.cwd)
    const controller = new AbortController()
    const {signal} = controller
    this.active.set(task.id, {controller, cwd:task.cwd})
    this.workflows.reserved.add(task.cwd)
    try {
      const locked = this.state(task.id)
      assert(locked.identity === identity && locked.task.cwd === task.cwd, 'Validation inputs changed. Generate a new preview.')
      const view = this.plan(locked, input.checkIds)
      assert(view.digest === input.digest, 'Merge validation preview expired. Generate a new preview.')
      assert(view.checks.length, 'There are no eligible local merge validation checks.')
      assert(!view.checkIds || view.checks.length === view.checkIds.length,
        'Some selected checks are unavailable. Review exclusions and select the checks again.')
      assert(!view.checks.some(check => check.requiresDependencyConfirmation) || input.confirmDependenciesReady === true,
        'Explicitly confirm that the required integration services are running.')
      const approval = {id:id(), digest:view.digest, baseline:view.baseline, note, at:now(), actor:'local_operator',
        confirmedDependencies:input.confirmDependenciesReady === true, checks:view.checks.map(check => check.id)}
      this.store.put('tasks', {...this.store.get('tasks', task.id), mergeValidationApproval:approval})
      this.store.event(task, 'merge_validation_approved', approval)
      let expectedEvidence = evidenceIdentity({...locked.task, mergeValidationApproval:approval})
      const assertCurrent = () => {
        const current = this.state(task.id)
        assert(current.task.cwd === task.cwd && current.task.workspaceId === view.workspaceId && current.identity === identity &&
          current.task.mergeValidationApproval?.id === approval.id && evidenceIdentity(current.task) === expectedEvidence,
        'Validation inputs changed. Generate a new preview.')
      }
      const results = []
      for (const check of view.checks) {
        if (signal.aborted) break
        assertCurrent()
        let result, prepared
        let validationIdentity = digest([identity, check.executionDigest])
        try {
          prepared = await this.dependencies.check(task, {signal, persist:false, selected:[check.id], useCurrentRecipes:true})
          validationIdentity = digest([prepared.report.identity, check.executionDigest])
          assertCurrent()
          assert(prepared.context.identity === locked.context.identity, 'Validation inputs changed. Generate a new preview.')
          signal.throwIfAborted()
          if (check.id === 'eslint') {
            result = (await assessActivityLint(task, signal, undefined, prepared, {prepareFixes:false})).evidence
          } else {
            const readiness = prepared.report.checks[check.id]
            result = readiness.status === 'ready'
              ? await runValidationRecipe(task, {mode:check.id, digest:check.executionDigest,
                confirmDependenciesReady:approval.confirmedDependencies, runTriage:false},
              {prepared:prepared.context, runner:this.workflows.focusedTestRunner, signal, includeFullReport:true})
              : this.unavailable(check, 'not_started', readiness.reason)
          }
        } catch (error) {
          assertCurrent()
          if (prepared && prepared.context.identity !== locked.context.identity) throw error
          result = signal.aborted ? this.unavailable(check, 'environment', 'process_interrupted')
            : prepared ? this.unavailable(check, 'unknown', 'validation_result_unavailable')
              : this.unavailable(check, 'not_started', 'validation_preparation_failed')
        }
        assertCurrent()
        if (signal.aborted) result = this.unavailable(check, 'environment', 'process_interrupted')
        const evidence = this.record(task, check, {...result, validationIdentity}, approval.id)
        expectedEvidence = evidenceIdentity(this.store.get('tasks', task.id))
        results.push({id:check.id, evidence})
      }
      return {status:signal.aborted ? 'interrupted' : 'completed', baseline:view.baseline, results,
        mergeValidation:handoffSummary(this.dependencies.withCurrentTestRecipes(this.store.get('tasks', task.id))).mergeValidation}
    } finally {
      this.active.delete(task.id)
      this.workflows.reserved.delete(task.cwd)
      release()
      this.workflows.pump()
    }
  }

  unavailable(check, failureKind, reason) {
    return {status:check.id === 'eslint' ? 'tool_failed' : 'failed', failureKind, reason, mode:check.id,
      scope:check.scope, paths:check.paths, command:check.command, args:check.args, exitCode:null, durationMs:0,
      errors:0, warnings:0, onChangedLines:0, diagnostics:[], ranAt:now()}
  }

  record(task, check, outcome, approvalId) {
    const result = {...outcome, validationItemId:check.id, source:'factory', approvalId, executionDigest:check.executionDigest}
    const lint = check.id === 'eslint'
    const latest = this.store.get('tasks', task.id)
    const evidence = lint ? saveLintReport(this.store, task, {...result, baseline:task.baseline})
      : saveTestReport(this.store, task, result, result.validationIdentity, {includeExcerpt:false})
    const update = lint ? {lintEvidence:evidence} : {
      focusedTests:appendTestEvidence(latest.focusedTests, evidence, task),
      ...(check.id === 'isolated' ? {testEvidence:evidence} : {}),
    }
    this.store.put('tasks', {...latest, ...update})
    this.store.event(latest, 'merge_validation_checked', {approvalId, check:check.id, baseline:task.baseline,
      reportId:evidence.reportId, attemptReportId:evidence.attemptReportId, validationIdentity:evidence.validationIdentity,
      recipeDigest:evidence.recipeDigest, executionDigest:evidence.executionDigest, source:evidence.source,
      status:evidence.status, failureKind:evidence.failureKind, reason:evidence.reason})
    return evidence
  }

  stop(taskId) { this.active.get(taskId)?.controller.abort(); return this.store.get('tasks', taskId) }
  close() { for (const {controller} of this.active.values()) controller.abort() }
}
