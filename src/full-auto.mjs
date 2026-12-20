import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { assert, digest, git, id, now, safePath, textFile, workspaceDigest } from './files.mjs'
import { instructionPathKey, matchesSelectedInstructionPath, snapshot } from './projects.mjs'
import { stagePolicy } from './model-policy.mjs'
import { SUBSCRIPTION_PROVIDERS } from './provider-routing.mjs'
import { resolveActivityLimits } from './activity-summary.mjs'
import { assertProposalPath, proposalDigest } from './proposals.mjs'
import { proposalPaths } from './documentation.mjs'
import { secret } from './workspace-context.mjs'

const legacyPolicies = 'full-auto-policies'
const policies = 'full-auto-delegations'
const previewLifetime = 300000
const policyKey = (projectId,client) => digest([projectId,client])
const validClient = client => typeof client === 'string' && /^engineer-factory-[0-9a-f]{16}$/.test(client)
const runs = 'full-auto-runs'
const lifetime = 24 * 60 * 60 * 1000
const stages = ['intake','plan','execute','simplify','documentation-check','openapi','documentation','quality','review','remediate','understanding']
const actor = 'full_auto_policy'

const accessLosses = 'full-auto-access-losses'
const accessLossKey = policy => digest([policy.projectId,policy.client,policy.digest])

function policyLimitsDigest({projectId,profile,limits,origins}) {
  return digest({projectId,profile,limits,origins})
}

function fields(input, names) {
  assert(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === names.length && names.every(name => Object.hasOwn(input,name)),
    'Unexpected Full Auto input.')
  assert(typeof input.projectId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(input.projectId), 'Invalid project identifier.')
}

function permitted(path, paths) {
  return paths.some(value => value.endsWith('/') ? path.startsWith(value) : path === value)
}

function checkPath(project, path, directory = false) {
  assert(typeof path === 'string' && path.length <= 500, 'Choose a bounded relative path.')
  const name = directory && path.endsWith('/') ? path.slice(0,-1) : path
  assert(/^[a-zA-Z0-9_@-][a-zA-Z0-9_@./-]*$/.test(name) &&
    name.split('/').every(part => part && !part.startsWith('.')), 'Choose an unambiguous relative path.')
  const key = instructionPathKey(project,name)
  assert(!project.instructionPaths.some(selected =>
    matchesSelectedInstructionPath(project,key,instructionPathKey(project,selected))),
    'Full Auto cannot modify selected instructions.')
  assertProposalPath(project,'workspace',name,[name])
  safePath(project.repository,name)
}

function recipients(project, limits) {
  const selected = [...stages]
  if (project.testRecipes?.isolated && !limits.maxCallsPerProvider) selected.push('test-triage')
  return selected.map(stage => {
    const {provider,model,reasoning,serviceTier,source} = stagePolicy(project,stage,'yellow',{}, {stage,results:[]})
    assert(SUBSCRIPTION_PROVIDERS.includes(provider), 'Full Auto requires subscription providers for every recipient.')
    return {stage,provider,model:model || null,reasoning:reasoning || null,serviceTier:serviceTier || null,source}
  })
}

export function fullAutoReceipt(task) {
  return {actor,policyDigest:task.fullAuto.policyDigest,runId:task.fullAuto.runId,
    ...(task.plan && {planDigest:task.plan.digest})}
}

export function verifyFullAutoPlan(task, policy) {
  const {approval,digest:recorded,...body} = task.plan || {}
  assert(recorded && recorded === digest(body) && body.details && body.paths?.length &&
    body.instructionDigest === policy.instructionDigest && !body.externalArtifacts?.length &&
    !body.details.deletionPaths?.length && !body.feedback && !task.externalArtifacts?.length &&
    !task.planRevisions?.length && !task.questions?.length && !task.automaticHold &&
    !task.results.at(-1)?.result.questions?.length, 'Full Auto requires an unchanged, unambiguous plan without deletions or artifacts.')
  assert(body.paths.every(path => {
    checkPath(task.project,path)
    safePath(task.cwd,path)
    return permitted(path,policy.paths)
  }), 'Full Auto plan exceeds the authorized paths.')
  if (!approval) {
    const result = task.results.at(-1)
    assert(task.status === 'awaiting_plan_approval' && task.stage === 'plan' &&
      result?.stage === 'plan' && result.baseline === task.baseline && body.baseline === task.baseline &&
      !result.result.uncertainties?.length && !result.result.findings?.some(item => item.severity === 'required') &&
      digest([...new Set(result.result.paths)]) === digest(body.paths) &&
      digest(result.result.planDetails) === digest(body.details), 'Full Auto plan evidence changed.')
  } else {
    assert(approval.actor === actor && approval.digest === recorded && approval.policyDigest === policy.digest &&
      approval.runId === task.fullAuto.runId && approval.conduct === 'automatic', 'Full Auto plan authorization changed.')
  }
}

export function verifyFullAutoProposal(task, proposal) {
  const receipt = task.fullAutoProposals?.find(item => item.id === proposal.id)
  const allowed = proposalPaths(task)
  assert(receipt && receipt.digest === proposal.digest && receipt.planDigest === task.plan.digest &&
    proposal.digest === proposalDigest(proposal) && proposal.status === 'pending' &&
    proposal.taskId === task.id && proposal.root === task.cwd && proposal.target === 'workspace' &&
    proposal.changes.length && proposal.changes.every(change => typeof change.after === 'string' &&
      task.plan.paths.includes(change.path) && allowed.includes(change.path) &&
      textFile(safePath(task.cwd,change.path)) === change.before),
    'Full Auto proposal changed, deletes content or exceeds the authorized stage.')
}

export function fullAutoService({store,workflows,command,routingState}) {
  const previews = new Map()
  const enabled = new Map()

  function read(projectId,client) {
    assert(validClient(client),'Select a trusted administrative connection.')
    const key = policyKey(projectId,client)
    if (existsSync(store.path(policies,key))) {
      const policy = store.get(policies,key)
      assert(policy.id === key && policy.projectId === projectId && policy.client === client,
        'Full Auto policy identity changed.')
      return policy
    }
    if (!existsSync(store.path(legacyPolicies,projectId))) return null
    const legacy = store.get(legacyPolicies,projectId)
    return legacy.projectId === projectId && legacy.client === client ? legacy : null
  }

  function localClient(projectId,expected) {
    const clients = new Set(store.list(policies).filter(item => item.projectId === projectId).map(item => item.client))
    if (existsSync(store.path(legacyPolicies,projectId))) clients.add(store.get(legacyPolicies,projectId).client)
    const matches = [...clients].filter(client => validClient(client) &&
      (expected === undefined || read(projectId,client)?.digest === expected))
    assert(matches.length <= 1,'Select the Full Auto client for this project.')
    return matches[0]
  }

  function accessDigest(projectId,client) {
    const connection = file => JSON.parse(textFile(safePath(store.root,join('clients',client,file))))
    const grant = connection('grant.json')
    const shared = connection('projects.json')
    const active = grant?.active === true && grant.name === client && Array.isArray(shared) && shared.includes(projectId)
    if (!active) {
      const key = policyKey(projectId,client)
      previews.delete(key)
      enabled.delete(key)
      const policy = read(projectId,client)
      if (policy?.version === 2 && !policy.revokedAt) {
        // A later share must not restore an authorization that lost access.
        const loss = accessLossKey(policy)
        if (!existsSync(store.path(accessLosses,loss))) store.put(accessLosses,{id:loss,at:now()})
      }
    }
    assert(active && shared.every(value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value)) &&
      new Set(shared).size === shared.length, 'Full Auto administrative access changed.')
    return digest([grant,projectId])
  }

  function packet({projectId,client,paths,mode = 'temporary'}, nonce, issuedAt) {
    assert(validClient(client), 'Select a trusted administrative connection.')
    assert(['temporary','persistent'].includes(mode) && Number.isSafeInteger(issuedAt) && issuedAt > 0,
      'Choose a valid Full Auto duration.')
    const expiresAt = mode === 'persistent' ? null : new Date(issuedAt+lifetime).toISOString()
    const project = store.get('projects',projectId)
    assert(project.id === projectId,'Project registration changed.')
    const grantDigest = accessDigest(projectId,client)
    assert(!project.worktree?.createScript && !project.agentHookDigest,
      'Full Auto requires workspace creation without a project wrapper or executable agent hooks.')
    assert(Array.isArray(paths) && paths.length && paths.length <= 50 && new Set(paths).size === paths.length,
      'Choose distinct files or safe directory prefixes.')
    for (const path of paths) checkPath(project,path,true)
    const branch = project.baseBranch || 'develop'
    const sha = git(project.repository,['rev-parse','--verify','refs/heads/'+branch+'^{commit}'])
    const frozen = snapshot({...project,includeInstructionReferences:true})
    const providerPolicy = workflows.activityProviderPolicy({})
    const limits = resolveActivityLimits(store,{projectId,profile:'feature'})
    const routes = recipients({...project,providerPolicy,activityModel:{}},limits.limits)
    assert(!paths.some(path => !path.endsWith('/') && frozen.files.some(file => file.path === path)),
      'Full Auto cannot modify frozen instructions.')
    assert(accessDigest(projectId,client) === grantDigest, 'Full Auto administrative access changed.')
    const body = {version:2,mode,issuedAt,nonce,projectId,client,paths:[...paths].sort(),branch,sha,
      grantDigest,projectDigest:digest(project),instructionDigest:frozen.digest,
      instructionRevision:frozen.revision,runtimeDigest:workflows.runtime.digest,routingDigest:routingState(),
      providerPolicyDigest:digest(providerPolicy),routes,limitsDigest:policyLimitsDigest(limits),expiresAt,
      profile:'feature',risk:'yellow',intakeMode:'compact',lintBeforeReview:true,
      testBeforeReview:Boolean(project.testRecipes?.isolated),splitPolicy:false,
      destination:'ready_for_manual_review',subscriptionOnly:true,
      restrictions:['no_deletions','no_external_artifacts','no_install','no_provider_fallback','no_paid_credits','no_commit','no_push','no_publication']}
    return {...body,digest:digest(body)}
  }

  function current(projectId,client,expected) {
    const policy = read(projectId,client)
    const key = policyKey(projectId,client)
    assert(policy?.version === 2 && policy.id === key && !Object.hasOwn(policy,'revokedAt') &&
      policy.digest === expected && typeof expected === 'string' &&
      !existsSync(store.path(accessLosses,accessLossKey(policy))) &&
      (policy.mode === 'persistent' ? policy.expiresAt === null :
        policy.mode === 'temporary' && enabled.get(key) === expected && Date.parse(policy.expiresAt) > Date.now()),
      'Full Auto authorization expired, was revoked or requires local confirmation after restart.')
    const {id:_,approvedAt,approval,...saved} = policy
    const approved = Date.parse(approvedAt)
    assert(typeof approvedAt === 'string' && approved >= policy.issuedAt && approved < policy.issuedAt+previewLifetime &&
      approved <= Date.now() && digest(approval ?? null) === digest({actor:'local_operator',digest:expected,at:approvedAt}) &&
      digest(saved) === digest(packet(policy,policy.nonce,policy.issuedAt)), 'Full Auto policy or execution inputs changed.')
    return policy
  }

  function status(projectId,client) {
    const policy = client === undefined ? null : read(projectId,client)
    if (!policy) return {status:'disabled',policy:null}
    let state = policy.revokedAt ? 'revoked' : policy.expiresAt !== null && Date.parse(policy.expiresAt) <= Date.now() ? 'expired' : 'active'
    if (state === 'active') {
      try { current(projectId,client,policy.digest) } catch { state = 'stale' }
    }
    return {status:state,policy}
  }

  async function start(input) {
    fields(input,['projectId','goal','assistantClient'])
    const {projectId,assistantClient,goal} = input
    assert(typeof goal === 'string' && goal.trim() && goal.length <= 12000 && !goal.includes('\0') && !secret.test(goal),
      'Provide one bounded, credential-free Full Auto goal.')
    const policy = current(projectId,assistantClient,read(projectId,assistantClient)?.digest)
    const runId = digest([policy.digest,goal.trim()])
    if (existsSync(store.path(runs,runId))) {
      const previous = store.get(runs,runId)
      return {id:previous.taskId || null,started:false,reason:'already_reserved',next:'factory_activities'}
    }
    const taskId = id()
    const run = {id:runId,policyDigest:policy.digest,projectId,taskId,at:now(),status:'reserved'}
    const limits = resolveActivityLimits(store,{projectId,profile:'feature'})
    const creation = {projectId,profile:'feature',goal:goal.trim(),baseOrigin:'local',revision:policy.branch,
      intakeMode:'compact',risk:'yellow',requestedConduct:'automatic',autoConduct:true,delegateLintFixes:true,
      lintBeforeReview:true,splitPolicy:false,limits:limits.limits,limitSelection:{digest:limits.digest,overrides:{}}}
    const base = workflows.implementationBase(creation)
    assert(!base.conflicts.length && base.headSha === policy.sha && policyLimitsDigest(limits) === policy.limitsDigest,
      'Full Auto base or limits changed.')
    current(projectId,assistantClient,policy.digest)
    store.put(runs,run)
    let created
    try {
      const binding = {policyDigest:policy.digest,runId,expiresAt:policy.expiresAt}
      created = workflows.create({...creation,baseChoiceDigest:base.digest},taskId,null,binding)
      const identity = task => digest([task.id,task.projectId,task.workspaceId,task.cwd,task.goal,task.baseSha,
        task.branch,task.project,task.snapshotId,task.implementationBase,task.limits,task.risk,task.fullAuto,
        task.lintBeforeReview,task.testBeforeReview,task.splitPolicy,task.profile,task.target])
      const initial = identity(created)
      run.status = 'created'
      run.identity = initial
      store.put(runs,run)
      const verify = task => {
        const active = current(projectId,assistantClient,policy.digest)
        const stored = store.get(runs,runId)
        assert(stored.id === runId && stored.projectId === projectId && ['created','started'].includes(stored.status) &&
          stored.taskId === task.id && stored.identity === initial && stored.policyDigest === active.digest &&
          identity(task) === initial && task.baseSha === active.sha && task.implementationBase?.actor === actor &&
          task.implementationBase.policyDigest === active.digest && task.implementationBase.digest === base.digest &&
          digest(task.project.providerPolicy) === active.providerPolicyDigest && task.runtime?.digest === active.runtimeDigest &&
          task.autoConduct && task.delegateProposals && task.delegateLintFixes && !task.assistedConduct &&
          !task.questions?.length && !task.automaticHold && !task.source && !task.merge && !task.stageSelection &&
          !task.hookRecovery && !task.pendingRouteChange && !workflows.scheduledModel(task.id) &&
          !['closed','archived'].includes(task.organization?.state) && !task.organization?.deliveryId &&
          !['ready_for_manual_review','completed','interrupted','failed'].includes(task.status),
          'Full Auto activity or delegation changed.')
        const workspace = workflows.projects.assertWorkspace(projectId,task.workspaceId)
        assert(workspace.path === task.cwd && workspace.base === active.sha &&
          git(task.cwd,['rev-parse','HEAD']) === active.sha && workspaceDigest(task.cwd) === task.baseline &&
          store.get('snapshots',task.snapshotId).digest === active.instructionDigest &&
          !workflows.instructionStatus(task).changed, 'Full Auto workspace or instructions changed.')
        assert(task.stages.includes('quality') && task.stages.includes('review') && task.stages.includes('understanding') &&
          task.stages.every(stage => active.routes.some(route => route.stage === stage)), 'Full Auto stage selection changed.')
        const route = active.routes.find(item => item.stage === task.stage)
        const actual = stagePolicy(task.project,task.stage,task.risk,{},task)
        assert(route && route.provider === actual.provider && route.model === (actual.model || null) &&
          route.serviceTier === (actual.serviceTier || null), 'Full Auto execution recipient changed.')
        if (task.plan) {
          verifyFullAutoPlan(task,active)
          const frozen = store.get('snapshots',task.snapshotId)
          assert(!task.plan.paths.some(path => frozen.files.some(file => file.path === path)),
            'Full Auto cannot modify frozen instructions.')
        }
        else assert(['intake','plan'].includes(task.stage), 'Full Auto requires a verified plan.')
        for (const key of task.proposalIds) {
          const proposal = store.get('proposals',key)
          assert(proposal.taskId === task.id && ['pending','applied'].includes(proposal.status) &&
            proposal.digest === proposalDigest(proposal), 'Full Auto stopped at a rejected, deferred or changed proposal.')
          if (proposal.status === 'applied') assert(proposal.decision?.actor === actor &&
            proposal.decision.policyDigest === active.digest && proposal.decision.planDigest === task.plan.digest &&
            proposal.decision.digest === proposal.digest, 'Full Auto proposal receipt changed.')
          else verifyFullAutoProposal(task,proposal)
        }
      }
      const selection = {projectId,id:taskId,assistantClient,reviewDelegation:true}
      await command('task.validation-check',{id:taskId})
      verify(store.get('tasks',taskId))
      const preview = await command('task.start-preview',selection)
      assert(!preview.blocked.length && !preview.selection.decisionsRouting &&
        preview.selection.stages.every(item => policy.routes.some(route => route.stage === item.stage &&
          route.provider === item.provider && route.model === (item.model || null) && route.serviceTier === (item.serviceTier || null))),
        'Full Auto subscription, budget or routing is unavailable.')
      verify(store.get('tasks',taskId))
      await command('task.start',{...selection,startDigest:preview.startDigest},undefined,undefined,undefined,verify)
      run.status = 'started'
      store.put(runs,run)
      return {id:taskId,started:true,next:'factory_progress'}
    } catch {
      run.status = 'blocked'
      store.put(runs,run)
      if (existsSync(store.path('tasks',taskId))) {
        const task = store.get('tasks',taskId)
        if (task.status === 'draft') {
          task.status = 'blocked'
          task.error = 'Full Auto start could not verify authorization, workspace, subscription or budget.'
          task.fullAutoBlock = 'full_auto_start_blocked'
          workflows.save(task,'blocked',{reason:task.fullAutoBlock})
        }
        return {id:taskId,started:false,reason:'full_auto_start_blocked',next:'factory_diagnose'}
      }
      throw new Error('Full Auto workspace creation failed. Inspect local activity records before retrying.')
    }
  }

  return function handle(name,input) {
    if (name === 'full-auto.start') return start(input)
    const {projectId} = input
    const explicit = Object.hasOwn(input,'client')
    const owner = explicit ? ['client'] : []
    if (explicit) assert(validClient(input.client),'Select a trusted administrative connection.')
    if (name === 'full-auto.status') {
      fields(input,['projectId',...owner])
      store.get('projects',projectId)
      return status(projectId,explicit ? input.client : localClient(projectId))
    }
    if (name === 'full-auto.preview') {
      fields(input,['projectId','client','paths',...(Object.hasOwn(input,'mode') ? ['mode'] : [])])
      const {client} = input
      const previous = status(projectId,client)
      assert(previous.status !== 'active','Revoke the active Full Auto policy first.')
      const preview = packet(input,id(),Date.now())
      for (const [key,item] of previews) if (item.until <= Date.now()) previews.delete(key)
      previews.set(policyKey(projectId,client),{preview,previous:digest(previous.policy),until:preview.issuedAt+previewLifetime})
      return structuredClone(preview)
    }
    if (name === 'full-auto.enable') {
      fields(input,['projectId','digest','confirm',...owner])
      const pending = explicit ? previews.get(policyKey(projectId,input.client)) :
        [...previews.values()].find(item => item.preview.projectId === projectId && item.preview.digest === input.digest)
      assert(input.confirm === true && pending && pending.until > Date.now() && pending.preview.digest === input.digest,
        'Confirm the current Full Auto preview locally.')
      const {preview} = pending
      const {client} = preview
      const key = policyKey(projectId,client)
      previews.delete(key)
      const previous = status(projectId,client)
      assert(previous.status !== 'active' && digest(previous.policy) === pending.previous,'Full Auto policy changed.')
      const checked = packet(preview,preview.nonce,preview.issuedAt)
      const approvedAt = now()
      assert(checked.digest === input.digest && Date.parse(approvedAt) >= preview.issuedAt &&
        Date.parse(approvedAt) < pending.until && Date.now() < pending.until,'Full Auto preview changed.')
      store.put(policies,{id:key,...checked,approvedAt,approval:{actor:'local_operator',digest:checked.digest,at:approvedAt}})
      if (checked.mode === 'temporary') enabled.set(key,checked.digest)
      else enabled.delete(key)
      return status(projectId,client)
    }
    assert(name === 'full-auto.disable','Unknown Full Auto command.')
    fields(input,['projectId','digest',...owner])
    const client = explicit ? input.client : localClient(projectId,input.digest)
    const policy = client && read(projectId,client)
    assert(policy && !policy.revokedAt && typeof input.digest === 'string' && policy.digest === input.digest,'Full Auto policy changed.')
    const key = policyKey(projectId,client)
    enabled.delete(key)
    previews.delete(key)
    store.put(policy.id === key ? policies : legacyPolicies,{...policy,revokedAt:now()})
    return status(projectId,client)
  }
}
