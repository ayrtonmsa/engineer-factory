import { existsSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { assert, digest, gitRoot, id, now, readJson, safePath, writeJson } from './files.mjs'
import { acquireProcessLock } from './process-lock.mjs'
import { resolveActivityLimits } from './activity-summary.mjs'
import { SUBSCRIPTION_PROVIDERS } from './provider-routing.mjs'
import { secret } from './workspace-context.mjs'

const sources = 'full-auto-enrollments'
const attempts = 'full-auto-enrollment-attempts'
const checks = 'full-auto-enrollment-checks'
const lifetime = 300000
const bounds = {tokens:[1000,10000000],maxAttempts:[1,50],maxCallsPerProvider:[1,50],maxRemediationRounds:[0,5]}
const criteria = ['client','parent','repositories','paths','providers','limits']
const changed = 'Full Auto enrollment changed. Review the current authorization.'
const pinned = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const validRevision = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)

export function isApprovalRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
}

function exact(value, keys) {
  assert(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value,key)),
    'Unexpected enrollment input.')
}

function distinct(values, maximum) {
  assert(Array.isArray(values) && values.length && values.length <= maximum &&
    new Set(values).size === values.length && values.every(value => typeof value === 'string' && !secret.test(value)),
    'Choose distinct bounded enrollment values.')
  return [...values].sort()
}

function directory(path) {
  assert(typeof path === 'string' && isAbsolute(path) && path.length <= 4096 && path !== dirname(path) &&
    !/[\x00-\x1f\x7f]/.test(path) && !secret.test(path) && realpathSync(path) === path,
    'Choose an existing canonical directory without links.')
  const stat = lstatSync(path,{bigint:true})
  assert(stat.isDirectory(),'Choose a directory.')
  return digest([String(stat.dev),String(stat.ino),String(stat.birthtimeNs)])
}

function clientFile(root,client,name) {
  assert(typeof client === 'string' && /^engineer-factory-[0-9a-f]{16}$/.test(client),'Invalid connection.')
  return safePath(root,join('clients',client,name))
}

function withGrantLock(root,client,operation) {
  const lock = clientFile(root,client,'projects.lock')
  acquireProcessLock(lock,'project-sharing')
  try { return operation() } finally { unlinkSync(lock) }
}

function connectionState(root,client) {
  const path = clientFile(root,client,'grant.json')
  const grant = readJson(path)
  const stat = lstatSync(path,{bigint:true})
  const projects = clientFile(root,client,'projects.json')
  const shared = readJson(projects)
  const scope = lstatSync(projects,{bigint:true})
  assert(grant?.active === true && grant.name === client && typeof grant.kind === 'string' && grant.kind &&
    stat.isFile() && scope.isFile() && Array.isArray(shared) && new Set(shared).size === shared.length &&
    shared.every(key => typeof key === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(key)),
    'Select an active administrative connection.')
  return {grant,shared,identity:digest([grant,String(stat.dev),String(stat.ino),String(stat.ctimeNs)]),
    revision:digest([shared,String(scope.dev),String(scope.ino),String(scope.ctimeNs)])}
}

function revisionFile(root,client,projectId) {
  return clientFile(root,client,'project-'+digest([client,projectId])+'.json')
}

function grantRevision(root,client,projectId) {
  const path = revisionFile(root,client,projectId)
  const stat = lstatSync(path,{throwIfNoEntry:false})
  if (!stat) return null
  assert(stat.isFile(),changed)
  const revision = readJson(path)
  assert(validRevision(revision),changed)
  return revision
}

// All MCP sharing paths use this writer. Only an individual addition can leave a handoff proof.
export function grantProject(root,client,projectId,pending,saveProof = writeJson) {
  assert(typeof projectId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(projectId),'Invalid project identifier.')
  return withGrantLock(root,client,()=>{
    const before = connectionState(root,client)
    const proof = clientFile(root,client,'enrollment-share.json')
    if (existsSync(proof)) unlinkSync(proof)
    if (before.shared.includes(projectId)) return false
    const shared = [...before.shared,projectId]
    const revision = id()
    // Rotate before restoring access, even when enrollment preparation was unavailable.
    writeJson(revisionFile(root,client,projectId),revision)
    writeJson(clientFile(root,client,'projects.json'),shared)
    if (!pending || pending.scopeDigest !== digest(before.shared) || typeof pending.digest !== 'string') return false
    // Access has committed. A failed optional handoff must not report a failed grant.
    try {
      const after = connectionState(root,client)
      if (before.identity !== after.identity || digest(after.shared) !== digest(shared)) return false
      saveProof(proof,digest([client,projectId,pending.digest,before.identity,before.revision,
        digest(before.shared),digest(shared),after.revision,revision]))
      return true
    } catch { return false }
  })
}

export function enrollmentService({store,workflows,routingState,validClient,checkPath,load,build,packet,save,recordLoss}) {
  const previews = new Map()
  const shares = new Map()
  // Remember independently established identities only for loss attribution.
  // Eviction or restart must never turn an isolated receipt into proof of a digest.
  const confirmed = new Map()
  const source = client => existsSync(store.path(sources,client)) ? store.get(sources,client) : null
  const connection = client => connectionState(store.root,client)

  function preview(input, nonce, issuedAt, previous) {
    const {client,parent} = input
    const parentIdentity = directory(parent)
    const repositories = distinct(input.repositories,50)
    assert(repositories.every(name => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/.test(name)),
      'Choose exact direct child repository names without wildcards.')
    const providers = distinct(input.providers,SUBSCRIPTION_PROVIDERS.length)
    assert(providers.every(provider => SUBSCRIPTION_PROVIDERS.includes(provider)),
      'Choose subscription providers only.')
    const paths = distinct(input.paths,50)
    for (const path of paths) checkPath({instructionPaths:[]},path,true)
    exact(input.limits,Object.keys(bounds))
    const limits = {}
    for (const [key,[min,max]] of Object.entries(bounds)) {
      const value = input.limits[key]
      assert(Number.isSafeInteger(value) && value >= min && value <= max,'Choose finite supported enrollment limits.')
      limits[key] = value
    }
    const body = {version:1,client,nonce,issuedAt,previous,parent,parentIdentity,repositories,paths,providers,limits,
      connectionDigest:connection(client).identity,routingDigest:routingState(),runtimeDigest:workflows.runtime.digest,
      mode:'persistent',profile:'feature',subscriptionOnly:true,destination:'ready_for_manual_review',
      restrictions:['future_registrations_only','first_individual_share_only','no_implicit_sharing','no_mobile_trust',
        'no_deletions','no_external_artifacts','no_install','no_provider_fallback','no_paid_credits','no_commit','no_push','no_publication']}
    return {...body,digest:digest(body)}
  }

  function current(client) {
    const record = source(client)
    assert(record && record.id === client && !Object.hasOwn(record,'revokedAt') && !Object.hasOwn(record,'invalidatedAt'),changed)
    // An interrupted check must block this approval even after its inputs are restored.
    const key = digest([client,record.digest])
    const path = store.path(checks,key)
    const interrupted = lstatSync(path,{throwIfNoEntry:false})
    if (!interrupted) store.put(checks,{id:key})
    let verified = false
    try {
      assert(!interrupted,changed)
      const {id:_,approval,approvedAt,...saved} = record
      const at = Date.parse(approvedAt)
      assert(saved.client === client && Number.isSafeInteger(saved.issuedAt) && saved.issuedAt > 0 &&
        at >= saved.issuedAt && at < saved.issuedAt+lifetime && at <= Date.now() &&
        isApprovalRecord(approval) && digest(approval) === digest({actor:'local_operator',digest:saved.digest,at:approvedAt}) &&
        digest(saved) === digest(preview(saved,saved.nonce,saved.issuedAt,saved.previous)),changed)
      verified = true
      return record
    } finally {
      // Leave the check in place if invalidation cannot be persisted.
      if (!verified) store.put(sources,{...record,invalidatedAt:now()})
      unlinkSync(path)
    }
  }

  function status(client) {
    const policy = source(client)
    if (!policy) return {status:'disabled',policy:null}
    if (Object.hasOwn(policy,'revokedAt')) return {status:'revoked',policy}
    try { return {status:'active',policy:current(client)} }
    catch {
      const stale = source(client)
      assert(stale && Object.hasOwn(stale,'invalidatedAt'),
        'Full Auto enrollment verification could not be saved. Check local storage and inspect enrollment again.')
      return {status:'stale',policy:stale}
    }
  }

  function candidate(client, projectId, nonce, issuedAt, before = null) {
    return buildCandidate(current(client),projectId,nonce,issuedAt,before)
  }

  function buildCandidate(policy,projectId,nonce,issuedAt,before) {
    const {client} = policy
    const project = store.get('projects',projectId)
    const repository = project.repository
    const created = Date.parse(project.createdAt)
    assert(project.id === projectId && created > Date.parse(policy.approvedAt) && created <= issuedAt &&
      dirname(repository) === policy.parent && policy.repositories.includes(basename(repository)) &&
      safePath(policy.parent,basename(repository)) === repository && gitRoot(repository) === repository,
      'Project is outside the future enrollment criteria.')
    const repositoryIdentity = directory(repository)
    const owner = {client,projectId,paths:policy.paths,mode:'persistent'}
    const proposed = before ? build(owner,nonce,issuedAt,digest([before.grant,projectId])) : packet(owner,nonce,issuedAt)
    const {limits} = resolveActivityLimits(store,{projectId,profile:'feature'})
    assert(proposed.routes.every(route => policy.providers.includes(route.provider)) &&
      Object.entries(policy.limits).every(([key,max]) => Number.isSafeInteger(limits[key]) && limits[key] <= max),
      'Project routes or effective limits exceed enrollment constraints.')
    const {digest:_,...body} = proposed
    const derived = {...body,enrollmentDigest:policy.digest,repositoryIdentity}
    return {...derived,digest:digest(derived)}
  }

  function remember(proof) {
    if (!confirmed.has(proof.id) && confirmed.size >= 256) confirmed.delete(confirmed.keys().next().value)
    confirmed.set(proof.id,{policyDigest:proof.policyDigest,receiptDigest:digest(proof)})
  }

  function matchesGrant(proof,client,projectId) {
    try {
      const revision = grantRevision(store.root,client,projectId)
      return revision === null ? !Object.hasOwn(proof,'grantRevision') : proof.grantRevision === revision
    } catch {
      return false
    }
  }

  function matchesCandidate(body,calculated,known) {
    if (known) return known.policyDigest === calculated
    const {client,projectId,nonce,issuedAt} = body
    if (!validRevision(nonce) || !Number.isSafeInteger(issuedAt) || issuedAt <= 0 || issuedAt > Date.now()) return false
    try {
      // Rebuild all fields without starting a source check or reentering load through accessDigest.
      const enrollment = source(client)
      if (enrollment?.id !== client || enrollment.client !== client || enrollment.digest !== body.enrollmentDigest) return false
      return buildCandidate(enrollment,projectId,nonce,issuedAt,connection(client)).digest === calculated
    } catch {
      return false
    }
  }

  function derivedIdentity(projectId,client,policy) {
    const key = digest([projectId,client])
    let proof
    try {
      const receipt = lstatSync(store.path(attempts,key),{throwIfNoEntry:false})
      if (receipt) proof = receipt.isFile() ? store.get(attempts,key) : null
    } catch {
      // Unreadable receipt evidence must still reach pair quarantine.
      proof = null
    }
    const recorded = proof?.id === key && pinned(proof.policyDigest) ? proof.policyDigest : null
    const identity = hash => ({projectId,client,digest:hash})
    // Only a missing file or the initial handoff marker lacks evidence of a completed derivation.
    const initial = proof?.id === key && typeof proof.attemptedAt === 'string' && Object.keys(proof).length === 2
    const known = confirmed.get(key)
    const completed = Boolean(known) || (proof !== undefined && !initial)
    const receiptOnly = () => {
      if (!completed) return {derived:null}
      // The revision identifies a grant, but cannot authenticate a policy digest on its own.
      const supported = recorded && matchesGrant(proof,client,projectId) &&
        known?.policyDigest === recorded && known.receiptDigest === digest(proof)
      return {derived:identity(supported ? recorded : null)}
    }
    // read() only supplies a stored value for the pair collection, never for a legacy fallback.
    if (policy === undefined) return receiptOnly()

    const {id:storedId,approvedAt,approval,digest:hash,revokedAt,...body} = policy ?? {}
    const calculated = digest(body)
    const marked = Object.hasOwn(body,'enrollmentDigest') || Object.hasOwn(body,'repositoryIdentity')
    const structured = isApprovalRecord(approval)
    const enrollmentApproval = structured && approval.actor === 'full_auto_enrollment'
    const manual = !marked && hash === calculated && structured &&
      digest(approval) === digest({actor:'local_operator',digest:hash,at:approvedAt})

    if (storedId !== key || body.projectId !== projectId || body.client !== client) {
      // Only a self-consistent packet belonging to another pair can be set aside.
      const foreignOwner = storedId !== key && validClient(body.client) && typeof body.projectId === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(body.projectId) && storedId === digest([body.projectId,body.client])
      const derivedPacket = foreignOwner && enrollmentApproval && matchesCandidate(body,calculated,confirmed.get(storedId)) &&
        digest(approval) === digest({
        actor:'full_auto_enrollment',enrollmentDigest:body.enrollmentDigest,digest:hash,at:approvedAt
      })
      if (foreignOwner && hash === calculated && hash !== recorded &&
        typeof approvedAt === 'string' && (manual || derivedPacket)) return receiptOnly()
      return {derived:identity(null)}
    }

    // A conflicting attempt cannot invalidate an independently approved manual packet.
    if (manual) return hash === recorded ? {conflict:true} : {}
    if (!marked && !enrollmentApproval && !completed) return {}

    const approved = enrollmentApproval && pinned(approval.enrollmentDigest) &&
      (approval.enrollmentDigest === body.enrollmentDigest || (recorded && approval.enrollmentDigest === proof.enrollmentDigest)) &&
      typeof approval.at === 'string' && (approval.at === approvedAt || (recorded && approval.at === proof.approvedAt)) &&
      pinned(approval.digest) ? approval.digest : null

    // Reconstruction takes nonce and issue time from the record. Without prior confirmation,
    // require every durable claim to agree with the reconstructed policy and its grant.
    const claims = [recorded,approved,hash].filter(pinned)
    const approvalTime = typeof approvedAt === 'string' ? Date.parse(approvedAt) : NaN
    const supported = known
      ? claims.includes(calculated) && claims.filter(value => value !== calculated).length <= 1
      : hash === calculated && recorded === calculated && enrollmentApproval &&
        approvalTime >= body.issuedAt && approvalTime < body.issuedAt+lifetime && approvalTime <= Date.now() &&
        digest(approval) === digest({
          actor:'full_auto_enrollment',enrollmentDigest:body.enrollmentDigest,digest:hash,at:approvedAt
        }) && proof.enrollmentDigest === body.enrollmentDigest && proof.approvedAt === approvedAt &&
        matchesGrant(proof,client,projectId)
    return {derived:identity(supported && matchesCandidate(body,calculated,known) ? calculated : null)}
  }

  function verify(policy) {
    const {projectId,client,nonce,issuedAt,approvedAt} = policy
    const key = digest([projectId,client])
    const proof = store.get(attempts,key)
    assert(proof.id === key && proof.policyDigest === policy.digest && proof.approvedAt === approvedAt &&
      proof.enrollmentDigest === policy.enrollmentDigest && policy.mode === 'persistent' &&
      matchesGrant(proof,client,projectId),changed)
    const checked = candidate(client,projectId,nonce,issuedAt)
    if (checked.digest === policy.digest) remember(proof)
    return checked
  }

  function share(name, input) {
    const preparing = name === 'full-auto.enrollment-prepare'
    exact(input,['client','projectId',preparing ? 'repository' : 'digest'])
    const {client,projectId} = input
    assert(typeof projectId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(projectId),'Invalid project identifier.')
    const key = digest([projectId,client])
    if (preparing) {
      const before = withGrantLock(store.root,client,()=>{
        const state = connection(client)
        if (state.shared.includes(projectId)) return null
        const {policy,derived} = load(projectId,client)
        if (policy) {
          if (derived) recordLoss(derived,true)
          return null
        }
        // An earlier independent grant also consumes the first-share opportunity.
        return grantRevision(store.root,client,projectId) === null ? state : null
      })
      if (!before || !source(client) || existsSync(store.path(attempts,key))) return null
      const project = store.get('projects',projectId)
      assert(project.repository === input.repository,changed)
      const issuedAt = Date.now()
      // A failed or interrupted first handoff never grants a retry on a later share.
      store.put(attempts,{id:key,attemptedAt:now()})
      const proposed = candidate(client,projectId,id(),issuedAt,before)
      const scopeDigest = digest(before.shared)
      const expected = digest([...before.shared,projectId])
      const binding = digest([proposed.digest,scopeDigest,expected,before.identity,before.revision])
      for (const [key,item] of shares) if (item.until <= Date.now()) shares.delete(key)
      assert(shares.size < 256,'Too many pending enrollment decisions.')
      shares.set(key,{proposed,expected,binding,scopeDigest,identity:before.identity,revision:before.revision,until:issuedAt+lifetime})
      return {digest:binding,scopeDigest}
    }
    const pending = shares.get(key)
    shares.delete(key)
    assert(pending && pending.binding === input.digest && pending.until > Date.now(),changed)
    return withGrantLock(store.root,client,()=>{
      const path = clientFile(store.root,client,'enrollment-share.json')
      assert(existsSync(path) && lstatSync(path).isFile(),changed)
      const proof = readJson(path)
      unlinkSync(path)
      const after = connection(client)
      const revision = grantRevision(store.root,client,projectId)
      assert(revision && after.identity === pending.identity && digest(after.shared) === pending.expected &&
        proof === digest([client,projectId,pending.binding,pending.identity,pending.revision,
          pending.scopeDigest,pending.expected,after.revision,revision]) && !load(projectId,client).policy,changed)
      const {nonce,issuedAt} = pending.proposed
      const checked = candidate(client,projectId,nonce,issuedAt)
      const approvedAt = now()
      const final = connection(client)
      assert(checked.digest === pending.proposed.digest && Date.parse(approvedAt) >= issuedAt && Date.now() < pending.until &&
        final.identity === pending.identity && final.revision === after.revision && digest(final.shared) === pending.expected &&
        grantRevision(store.root,client,projectId) === revision && !load(projectId,client).policy,changed)
      const enrollmentDigest = checked.enrollmentDigest
      const receipt = {id:key,policyDigest:checked.digest,enrollmentDigest,approvedAt,grantRevision:revision}
      store.put(attempts,receipt)
      save({id:key,...checked,approvedAt,approval:{actor:'full_auto_enrollment',enrollmentDigest,digest:checked.digest,at:approvedAt}})
      remember(receipt)
      return {status:'derived'}
    })
  }

  function handle(name,input) {
    assert(validClient(input?.client),'Select a trusted administrative connection.')
    const {client} = input
    if (name === 'full-auto.enrollment-prepare' || name === 'full-auto.enrollment-complete') return share(name,input)
    if (name === 'full-auto.enrollment-status') {
      exact(input,['client'])
      return structuredClone(status(client))
    }
    const previous = source(client)
    if (name === 'full-auto.enrollment-preview') {
      exact(input,criteria)
      assert(!previous || previous.revokedAt,'Revoke the previous enrollment first.')
      const packet = preview(input,id(),Date.now(),digest(previous))
      previews.set(client,packet)
      return structuredClone(packet)
    }
    exact(input,['client','digest','confirm'])
    assert(input.confirm === true && typeof input.digest === 'string','Confirm the displayed enrollment locally.')
    if (name === 'full-auto.enrollment-disable') {
      assert(previous?.id === client && !previous.revokedAt && previous.digest === input.digest,changed)
      previews.delete(client)
      store.put(sources,{...previous,revokedAt:now()})
      return status(client)
    }
    assert(name === 'full-auto.enrollment-enable','Unknown enrollment command.')
    const pending = previews.get(client)
    previews.delete(client)
    assert(pending && pending.digest === input.digest && pending.previous === digest(previous) &&
      Date.now() < pending.issuedAt+lifetime,changed)
    const checked = preview(pending,pending.nonce,pending.issuedAt,pending.previous)
    const approvedAt = now()
    assert(checked.digest === input.digest && Date.parse(approvedAt) >= pending.issuedAt && Date.now() < pending.issuedAt+lifetime,changed)
    store.put(sources,{id:client,...checked,approvedAt,approval:{actor:'local_operator',digest:checked.digest,at:approvedAt}})
    return status(client)
  }

  return {handle,verify,derivedIdentity}
}
