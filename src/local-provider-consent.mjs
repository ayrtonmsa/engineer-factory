import { assert, digest, workspaceDigest } from './files.mjs'
import { proposalDigest } from './proposals.mjs'
import { imagePaths } from './inputs.mjs'
import { stagePolicy } from './model-policy.mjs'
import { budgetStop } from './usage.mjs'
import { dailyBudget } from './daily-stage-budget.mjs'

const lifetime = 30 * 60_000
const changed = 'Local authorization changed. Review the activity again.'

function selectionIdentity(task, account, version) {
  return digest([task.id, task.projectId, task.workspaceId, task.cwd, task.project,
    task.baseSha, task.branch, task.runtime, task.snapshotId, task.goal, task.source,
    task.images, task.feedbackIds, task.dependencies, task.limits, task.requestedConduct,
    task.risk, task.locale, task.lintBeforeReview, task.testBeforeReview, account, version])
}

function contextIdentity(state, sources, locale) {
  return digest([state.baseline,state.stageIndex,state.plan,state.stages,state.workspaceValidation?.identity,
    state.lintEvidence,state.testEvidence,state.validationEvidence ?? [],state.patternReview,state.proposalIds,
    state.documentation,state.results,state.integration,state.snapshotId,state.delegateLintFixes,
    state.delegateProposals,state.assistedConduct,state.autoConduct,
    locale,sources.context,sources.feedback])
}

function failedIdentity(task) {
  const {updatedAt, workspaceValidation, ...state} = task
  const validation = workspaceValidation && {...workspaceValidation, checkedAt:undefined}
  return digest([state, validation])
}

function runtimeIdentity(runtime) {
  return digest([runtime.provider,runtime.model,runtime.reasoning,runtime.serviceTier,
    runtime.requestedServiceTier,runtime.serviceTierApplied])
}

// This closure is owned by one service process. No capability is serialized.
export function localProviderConsent({store, workflows, account, dialog, probeVersion, clock = Date.now}) {
  const grants = new Map()
  const decisions = new Map()
  const dispatches = new Map()
  // A technical receipt can only originate in this process, before the adapter sends.
  const unsent = new WeakSet()
  function clientIdentity() {
    try { return workflows.finalCodexIdentity?.() ?? null }
    catch { return null }
  }
  let closed = false
  const taskFor = id => store.get('tasks',id)
  const audit = (task,action,attemptId) => store.event(task,'local_provider_consent',
    {action,...(attemptId && {attemptId})})
  const current = grant => !closed && clock() < grant.expires &&
    (grants.get(grant.id) === grant || (dispatches.get(grant.id) === grant && !grant.revoked)) &&
    dailyBudget(store).limit === grant.dailyLimit
  function assertIdle(id) {
    assert(!closed && !decisions.has(id) && !dispatches.has(id), 'A local decision is already active.')
  }
  function watchPreview(task) {
    const grant = grants.get(task.id)
    if (!['failed','unsent'].includes(grant?.phase) || decisions.has(task.id)) return
    const probe = Symbol()
    grant.probe = probe
    return () => {
      if (grants.get(task.id) === grant && grant.probe === probe && !decisions.has(task.id) &&
          digest(taskFor(task.id)) === digest(task)) revoke(task.id,'unavailable')
    }
  }
  function ordinaryStart(task) {
    assertIdle(task.id)
    revoke(task.id,'ordinary_start')
  }
  const journal = id => {
    const value = store.journal(id,true)
    assert(value.integrity?.intact === true,changed)
    return value.last?.id
  }
  function revoke(id, reason = 'revoked') {
    const grant = grants.get(id)
    grants.delete(id)
    decisions.get(id)?.abort()
    const dispatch = dispatches.get(id)
    if (dispatch) dispatch.revoked = true
    if (grant) audit(taskFor(id),reason,grant.attemptId)
  }
  function approved(task,grant) {
    const {approval,digest:recorded,...plan} = task.plan || {}
    if (!approval || approval.actor !== 'local_operator' || approval.digest !== recorded ||
        digest(plan) !== recorded || approval.conduct !== task.requestedConduct ||
        !task.delegateProposals || !(task.autoConduct || task.assistedConduct) ||
        task.planRevisions?.length || task.remediationRounds || task.hookRecovery ||
        task.pendingOutput || task.automaticHold || task.questions?.length ||
        task.organization?.state === 'closed' || task.organization?.state === 'archived' ||
        task.plan.instructionDigest !== grant.instructions || task.plan.baseline !== grant.baseline ||
        task.plan.externalArtifacts?.length || task.documentationDecisions?.length ||
        task.findingDecisions?.length || task.answers?.length || workflows.scheduledModel(task.id)) return false
    if (grant.plan && grant.plan !== digest(task.plan)) return false
    return task.proposalIds.every(id => {
      const proposal = store.get('proposals',id)
      return proposal.taskId === task.id && proposal.root === task.cwd && proposal.target === 'workspace' &&
        proposal.status === 'applied' && proposal.decision?.decision === 'approve' &&
        proposal.decision.digest === proposal.digest && proposalDigest(proposal) === proposal.digest &&
        proposal.changes.every(change => plan.paths.includes(change.path))
    })
  }
  function same(task,grant,version) {
    const identity = account()
    return current(grant) && identity && grant.identity === selectionIdentity(task,identity,version) &&
      task.stage === 'quality' && task.stages[task.stageIndex] === 'quality' &&
      task.stages.filter(stage => stage === 'quality').length === 1 &&
      task.stages.slice(task.stageIndex+1).includes('review') && approved(task,grant) &&
      !workflows.instructionStatus(task).changed && workspaceDigest(task.cwd) === task.baseline
  }
  function matchesContext(task,grant,expected = grant.context) {
    try {
      const sources = workflows.promptSources(task,grant.instructions)
      return contextIdentity(task,sources,workflows.promptLocale(task)) === expected
    } catch { return false }
  }
  function available(task,grant,runtime = stagePolicy(task.project,task.stage,task.risk,{},task)) {
    return runtimeIdentity(runtime) === grant.quality &&
      !budgetStop(task,store.stageUsageEvents(task.id),runtime.provider)
  }
  function eligible(task,grant,version) {
    try {
      return ['failed','unsent'].includes(grant?.phase) && grant.sentVersion === version && grant.sentVersion === grant.version &&
        (!grant.technical || (grant.phase === 'unsent' && grant.client && clientIdentity() === grant.client)) &&
        task.status === 'failed' && same(task,grant,version) &&
        matchesContext(task,grant) && failedIdentity(task) === grant.failed &&
        journal(task.id) === grant.last &&
        available(task,grant) && !workflows.active.has(task.id)
    } catch { return false }
  }
  async function decide(input,signal,prepare,start) {
    const {id,projectId,startDigest} = input
    assertIdle(id)
    const controller = new AbortController()
    decisions.set(id,controller)
    const cancellation = AbortSignal.any([controller.signal,AbortSignal.timeout(300000),...(signal ? [signal] : [])])
    const prior = grants.get(id)
    // Older availability probes no longer own this decision.
    if (prior) delete prior.probe
    let committed = false
    let stale = false
    try {
      cancellation.throwIfAborted()
      const {preview,locale} = await prepare(cancellation)
      cancellation.throwIfAborted()
      stale = preview.startDigest !== startDigest
      assert(!stale && !preview.blocked.length,changed)
      const version = preview.localVersion
      const task = taskFor(id)
      assert(task.projectId === projectId && digest(task) === preview.selection.stateDigest,changed)
      const identity = account()
      const quality = preview.selection.stages.filter(item => item.stage === 'quality')
      const retry = eligible(task,prior,version)
      const offer = !retry && task.status === 'draft' && task.contractVersion === 2 &&
        task.profile === 'feature' && task.target === 'workspace' && task.workspaceId &&
        !task.parentTaskId && !task.splitParentId && !task.project.agentHookDigest &&
        !task.attempts && !task.plan && !task.results.length && !task.proposalIds.length &&
        ['automatic','assisted'].includes(task.requestedConduct) && identity && version &&
        quality.length === 1 && quality[0].provider === 'codex' && quality[0].model &&
        preview.selection.stages.some(item => item.stage === 'review')
      if (!retry) grants.delete(id)
      const last = journal(id)
      const client = offer ? clientIdentity() : null
      const mode = retry ? prior.technical ? 'technical-resume' : 'resume' : offer ? 'offer' : 'ordinary'
      const dailyLimit = preview.selection.dailyStageCalls?.limit ?? null
      const choice = await dialog({mode,preview,locale,minutes:lifetime/60000,technicalAvailable:Boolean(client)},cancellation)
      const technical = choice === 'technical'
      const expires = choice === 'allow' || technical ? clock() + lifetime : null
      cancellation.throwIfAborted()
      if (choice === 'revoke' || choice === 'cancel') return {started:false}
      assert(retry ? choice === 'resume' : choice === 'send' || (offer && (choice === 'allow' || (technical && client))),changed)
      const result = await start(cancellation,(latest,finalVersion) => {
        cancellation.throwIfAborted()
        assert(!closed && decisions.get(id) === controller && journal(id) === last &&
          digest(latest) === digest(task) && finalVersion === version && account() === identity,changed)
        if (retry) {
          assert(eligible(latest,prior,finalVersion),changed)
          grants.delete(id)
          dispatches.set(id,{...prior,revoked:false})
          audit(latest,'resumed',prior.attemptId)
        } else if (choice === 'allow' || technical) {
          assert(clock() < expires && dailyBudget(store).limit === dailyLimit,changed)
          if (technical) assert(client && clientIdentity() === client && !cancellation.aborted,changed)
          grants.set(id,{id,phase:'intent',expires,dailyLimit,version,technical,client,
            identity:selectionIdentity(latest,identity,version),quality:runtimeIdentity(quality[0]),
            baseline:latest.baseline,instructions:preview.selection.instructionDigest})
          audit(latest,technical?'technical_allowed':'allowed')
        }
      })
      committed = true
      return {started:true,id:result.id}
    } finally {
      if (decisions.get(id) === controller) {
        decisions.delete(id)
        // An unrelated stale preview cannot consume a valid pending grant.
        if (!committed && (!stale || cancellation.aborted)) {
          dispatches.delete(id)
          if (grants.delete(id)) audit(taskFor(id),'cancelled',prior?.attemptId)
        }
      }
    }
  }
  function observe(task,event) {
    const retry = dispatches.get(task.id)
    if (retry && event === 'queued') retry.queueEvent = store.journal(task.id).last.id
    const grant = grants.get(task.id)
    if (!grant) return
    if (!current(grant) || !['queued','stage_started','stage_output_recorded','stage_finished',
      'plan_approved','proposal_decided','lint_assessed','focused_tests_assessed',
      'project_patterns_assessed','decision_assessed'].includes(event) ||
      !['queued','running','awaiting_plan_approval','awaiting_changes_approval'].includes(task.status)) {
      revoke(task.id,'invalidated')
      return
    }
    if (event === 'plan_approved') {
      if (grant.phase !== 'intent' || !approved(task,grant)) return revoke(task.id,'invalidated')
      grant.plan = digest(task.plan)
      grant.phase = 'approved'
    }
  }
  function originalQualityProbe(task,attemptId,runtime,signal) {
    const grant = grants.get(task.id)
    if (!attemptId || task.stage !== 'quality' || grant?.phase !== 'approved' ||
        !current(grant) || runtimeIdentity(runtime) !== grant.quality) return
    return async () => {
      signal.throwIfAborted()
      let version
      try { version = await probeVersion(signal) }
      catch { signal.throwIfAborted() }
      signal.throwIfAborted()
      if (grants.get(task.id) !== grant) return
      if (!version || version !== grant.version || !current(grant) || grant.phase !== 'approved') {
        revoke(task.id,'invalidated')
        return
      }
      return {grant,attemptId,version}
    }
  }
  function checkQueuedRetry(task,validation) {
    const retry = dispatches.get(task.id)
    if (!retry) return
    const reusable = evidence => evidence?.baseline === task.baseline &&
      (!validation || evidence.validationIdentity === validation.identity)
    assert(validation?.identity === task.workspaceValidation?.identity &&
      (!task.lintBeforeReview || reusable(task.lintEvidence)) &&
      (!task.testBeforeReview || !task.project.testRecipes?.isolated || reusable(task.testEvidence)),changed)
    function verifyQueue(version,runtime) {
      const latest = taskFor(task.id)
      assert(latest.status === 'queued' && latest.attempts === task.attempts &&
        retry.queueEvent && journal(task.id) === retry.queueEvent &&
        same(latest,retry,version) && matchesContext(latest,retry) &&
        available(latest,retry,runtime),changed)
    }
    verifyQueue(retry.version)
    // Check the live client after routing, then revalidate synchronously before reservation.
    return {
      probeVersion,
      verify(version,runtime,sources,locale) {
        assert(version && version === retry.version,changed)
        verifyQueue(version,runtime)
        assert(selectionIdentity(task,account(),version) === retry.identity &&
          contextIdentity(task,sources,locale) === retry.context,changed)
        retry.observedVersion = version
      },
    }
  }
  function attempt(task,attemptId,runtime,repair,signal,sources,locale,original) {
    const retry = dispatches.get(task.id)
    const grant = retry || grants.get(task.id)
    if (!grant || (!retry && task.stage !== 'quality')) return
    const version = retry ? retry.observedVersion : original?.version
    const context = contextIdentity(task,sources,locale)
    const valid = () => !signal.aborted && current(grant) &&
      task.stage === 'quality' && !repair && attemptId && runtimeIdentity(runtime) === grant.quality &&
      version && version === grant.version &&
      (retry ? version === retry.sentVersion : grant.phase === 'approved' &&
        original?.grant === grant && original.attemptId === attemptId) && sameScope()
    function sameScope() {
      const latest = taskFor(task.id)
      return latest.status === 'running' && latest.stage === task.stage && latest.attempts === task.attempts &&
        latest.baseline === task.baseline && approved(latest,grant) &&
        selectionIdentity(latest,account(),version) === grant.identity &&
        !workflows.instructionStatus(latest).changed && workspaceDigest(latest.cwd) === latest.baseline &&
        matchesContext(latest,grant,context) &&
        journal(task.id) && store.stageUsageEvents(task.id).findLast(item => item.type === 'runtime_selected')?.data.attemptId === attemptId
    }
    if (!valid()) {
      if (retry) throw new Error(changed)
      revoke(task.id,'invalidated')
      return
    }
    if (retry) assert(context === retry.context && attemptId !== retry.attemptId,changed)
    return {
      beforeSend(input) {
        imagePaths(task)
        const fingerprint = digest(input)
        const observed = grant.client ? clientIdentity() : null
        const checkReservation = () => {
          const latest = taskFor(task.id)
          const events = store.stageUsageEvents(task.id)
          const reservation = events.findLast(event=>event.type==='runtime_selected')
          return reservation?.data.attemptId === attemptId && reservation.data.provider === runtime.provider &&
            digest(latest.limits) === digest(task.limits) && latest.runtime?.digest === task.runtime?.digest &&
            !budgetStop(latest,events.filter(event=>event!==reservation),runtime.provider,{started:true})
        }
        if (retry) {
          assert((!grant.client || observed === grant.client) && valid() && checkReservation() &&
            fingerprint === retry.input && current(grant),changed)
          dispatches.delete(task.id)
          audit(task,'dispatched',attemptId)
        } else if (grant.technical) {
          assert(valid() && checkReservation() && current(grant),changed)
          if (!observed) {
            const error = new Error('Codex client verification unavailable before sending. Check the installation and resume locally.')
            unsent.add(error)
            Object.assign(grant,{input:fingerprint,context,sentVersion:version,attemptId,phase:'preflight',error})
            throw error
          }
          assert(observed === grant.client,changed)
          grants.delete(task.id)
          audit(task,'technical_sent',attemptId)
        } else if (valid() && (!grant.client || observed === grant.client)) {
          grant.input = fingerprint
          grant.context = context
          grant.sentVersion = version
          grant.attemptId = attemptId
          grant.phase = 'sent'
        } else revoke(task.id,'invalidated')
      },
      capacity(error) {
        if (!retry && current(grant) && grant.phase === 'sent' && !signal.aborted) grant.error = error
      },
    }
  }
  function failed(task,error,signal) {
    dispatches.delete(task.id)
    const grant = grants.get(task.id)
    if (!grant) return
    try {
      const technical = grant.technical && grant.phase === 'preflight' && unsent.has(error)
      if (!signal.aborted && task.status === 'failed' && (technical || (!grant.technical && grant.phase === 'sent')) &&
          grant.error === error && grant.attemptId && grant.sentVersion && grant.sentVersion === grant.version &&
          same(task,grant,grant.sentVersion) && matchesContext(task,grant)) {
        delete grant.error
        grant.failed = failedIdentity(task)
        audit(task,technical?'verified_unsent':'capacity',grant.attemptId)
        grant.last = journal(task.id)
        grant.phase = technical?'unsent':'failed'
        return
      }
    } catch {
      // Unavailable proof must not replace the provider failure already saved by the queue.
    }
    try { revoke(task.id,'invalidated') }
    catch { /* revoke removes the grant before accessing the audit log. */ }
  }
  return {decide,revoke,assertIdle,watchPreview,ordinaryStart,observe,originalQualityProbe,checkQueuedRetry,attempt,failed,
    finish:id=>dispatches.delete(id),
    close() {
      closed = true
      for (const controller of decisions.values()) controller.abort()
      grants.clear()
      for (const dispatch of dispatches.values()) dispatch.revoked = true
    },
  }
}
