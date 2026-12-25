import { isUtf8 } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { basename, dirname, join, posix } from 'node:path'
import { replayEvents } from './activity-replay.mjs'
import { proposalPaths } from './documentation.mjs'
import { assert, digest, git, readJson, safePath, workspaceDigest } from './files.mjs'
import { proposalDigest } from './proposals.mjs'
import { changedReviewPaths } from './stage-contract.mjs'
import { isBlockedInstructionPath, secret } from './workspace-context.mjs'

export const pluginManifestPath = 'plugins/engineer-factory/.claude-plugin/plugin.json'
const maximumBytes = 16 * 1024
const releaseVersion = /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/
const unavailable = 'Plugin version evidence unavailable.'
const gitEnvironment = { GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }

// Raw review edits must never substitute for a protected plugin patch.
export function protectedPluginPath(path) {
  return typeof path === 'string' && posix.normalize(path).split('/').includes('.claude-plugin')
}

function manifestBytes(root) {
  const file = safePath(root, pluginManifestPath)
  const before = lstatSync(file)
  assert(before.isFile() && before.nlink === 1 && !(before.mode & 0o7111) &&
    before.size > 0 && before.size <= maximumBytes && realpathSync(file) === file, unavailable)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const bytes = Buffer.alloc(before.size + 1)
    const count = readSync(fd, bytes, 0, bytes.length, 0)
    const current = fstatSync(fd)
    const after = lstatSync(file)
    assert(count === before.size && [current, after].every(stat => stat.isFile() &&
      stat.dev === before.dev && stat.ino === before.ino && stat.nlink === 1 &&
      stat.mode === before.mode && stat.size === before.size && stat.ctimeMs === before.ctimeMs) &&
      safePath(root, pluginManifestPath) === file && realpathSync(file) === file, unavailable)
    return bytes.subarray(0, count)
  } finally { closeSync(fd) }
}

function treeBlob(root, revision) {
  const entry = git(root, ['--literal-pathspecs', 'ls-tree', '-z', revision, '--', pluginManifestPath], gitEnvironment)
  const match = /^100644 blob ([a-f0-9]{40})\t([^\0]+)\0$/.exec(entry)
  assert(match && match[2] === pluginManifestPath, unavailable)
  return match[1]
}

// The text Git helper trims trailing whitespace. Read the bounded blob as bytes instead.
function blobBytes(root, blob) {
  const size = Number(git(root, ['cat-file', '-s', blob], gitEnvironment))
  assert(Number.isSafeInteger(size) && size > 0 && size <= maximumBytes, unavailable)
  const bytes = execFileSync('git', ['-C', root, 'cat-file', 'blob', blob], {
    env: { PATH: process.env.PATH, ...gitEnvironment, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
    stdio: ['ignore', 'pipe', 'pipe'], timeout: 5000, maxBuffer: maximumBytes,
  })
  assert(bytes.length === size, unavailable)
  return bytes
}

function publicReference(host, project) {
  const root = realpathSync(host.productRoot)
  const inventory = join(root, 'self-source.json')
  const installed = lstatSync(inventory, {throwIfNoEntry:false})
  const bytes = manifestBytes(root)
  if (installed) {
    assert(installed.isFile() && installed.nlink === 1 && installed.size <= 8 * 1024 * 1024, unavailable)
    const files = readJson(inventory)
    const registration = host.store.get('settings', 'self-project')
    assert(registration.projectId === project.id && registration.source === digest(files) &&
      dirname(project.repository) === realpathSync(host.store.root) &&
      /^factory-source-[A-Za-z0-9]+$/.test(basename(project.repository)) &&
      files[pluginManifestPath] === digest(bytes), unavailable)
  } else {
    assert(project.repository === root && bytes.equals(blobBytes(root, treeBlob(root, 'HEAD'))), unavailable)
  }
  return bytes
}

function versionEnvelope(bytes) {
  assert(bytes.length > 0 && bytes.length <= maximumBytes && isUtf8(bytes) && !bytes.includes(0), unavailable)
  const text = bytes.toString('utf8')
  const value = JSON.parse(text)
  // Round-trip the lexical tokens, retaining whitespace inside strings. Duplicate keys,
  // escaped property names and noncanonical scalar encodings cannot survive this check.
  const compact = text.replace(/"(?:[^"\\]|\\.)*"|[\t\r\n ]+/g, token => token.startsWith('"') ? token : '')
  assert(value && typeof value === 'object' && !Array.isArray(value) && JSON.stringify(value) === compact &&
    typeof value.name === 'string' && value.name === 'engineer-factory' &&
    typeof value.version === 'string' && value.version.length <= 64 && releaseVersion.test(value.version) &&
    (text.match(/"version"\s*:/g) || []).length === 1 && !secret.test(text) &&
    !/"(?:password|passwd|secret|token|credentials?|authorization|api[_-]?key|private[_-]?key)"\s*:|\b(?:Bearer|Basic)\s+[\w.~+/=-]+|[a-z][a-z0-9+.-]*:\/\/[^\s/?#"'<>]+@/i.test(text), unavailable)
  const scalar = /("version"\s*:\s*")([0-9.]+)"/.exec(text)
  assert(scalar && scalar[2] === value.version, unavailable)
  const start = scalar.index + scalar[1].length
  return { version: value.version, prefix: text.slice(0, start), suffix: text.slice(start + value.version.length) }
}

function verifyDocumentationOmission(task, plan, baseline, {frame, data}, rejected) {
  const decisions = task.documentationDecisions.filter(item => item.digest === data.digest)
  const ids = frame.proposals.filter(id => rejected.has(id))
  assert(ids.length === rejected.size && new Set(ids).size === rejected.size, unavailable)
  // Reproduce the preview in proposal order using only confirmations already verified in the journal.
  const pending = ids.filter(id => !rejected.get(id).omittedOn.has(baseline))
  assert(pending.length && frame.baseline === baseline &&
    /^[a-f0-9]{64}$/.test(data.digest) && data.note?.trim() &&
    digest(pending) === digest(decisions.map(item => item.proposalId)) &&
    digest(data.paths) === digest(decisions.flatMap(item => item.paths)), unavailable)
  for (const decision of decisions) {
    const {proposal, omittedOn} = rejected.get(decision.proposalId)
    const paths = proposal.changes.map(change => change.path)
    // Only omissions on the current baseline constrain the current documentation assessment.
    assert(decision.decision === 'omit' && decision.baseline === baseline &&
      decision.proposalDigest === proposal.digest && decision.note === data.note &&
      digest(decision.originalRejection) === digest(proposal.decision) &&
      digest(decision.paths) === digest(paths) && paths.length &&
      paths.every(path => posix.normalize(path) !== pluginManifestPath && plan.paths.includes(path) &&
        plan.documentation.other.paths.includes(path) &&
        (baseline !== task.baseline || task.documentation.other.paths.includes(path))), unavailable)
    omittedOn.add(baseline)
  }
  return decisions.length
}

function verifyApprovedPlan({approval, digest: planDigest, ...plan}, frozen, frame, requireManifest) {
  assert(approval?.actor === 'local_operator' && typeof approval.note === 'string' && approval.note.trim() &&
    approval.digest === planDigest && digest(plan) === planDigest && plan.instructionDigest === frozen.digest &&
    frame.plan === planDigest && frame.approvedPlan === planDigest && frame.baseline === plan.baseline, unavailable)
  if (!requireManifest) return
  assert(proposalPaths({plan, stage:'execute'}).includes(pluginManifestPath) &&
    !plan.details?.deletionPaths?.includes(pluginManifestPath) &&
    !plan.externalArtifacts?.some(item => item.path === pluginManifestPath), unavailable)
}

function verifyScopeAmendment(task, revision, next, {type, data}, baseline) {
  const {plan: prior, amendmentDigest, note} = revision
  const {approval} = next
  assert(/^[a-f0-9]{64}$/.test(amendmentDigest) && amendmentDigest === data.digest &&
    approval.amendmentDigest === amendmentDigest && approval.note === note && next.baseline === baseline &&
    prior.paths.every((path, index) => next.paths[index] === path), unavailable)
  const added = next.paths.slice(prior.paths.length)
  if (type === 'documentation_scope_amended') {
    const implementation = prior.paths.filter(path =>
      !prior.documentation.openApi.paths.includes(path) && !prior.documentation.other.paths.includes(path))
    assert(data.planDigest === next.digest && digest(data.scope.implementation) === digest(implementation) &&
      digest(data.scope.retained) === digest(prior.paths) && !data.scope.removed.length &&
      digest(data.scope.added) === digest(added) &&
      digest(data.scope.openApi) === digest(next.documentation.openApi.paths) &&
      digest(data.scope.other) === digest(next.documentation.other.paths) &&
      [revision, approval, data].every(item => item.actor === 'local_operator' &&
        item.priorDigest === prior.digest && item.amendmentDigest === amendmentDigest &&
        item.baseline === baseline && digest(item.added) === digest(added)), unavailable)
    return
  }
  const {remediate, openapi, documentation} = data.routes
  const routes = [...remediate, ...openapi, ...documentation]
  const paths = [...new Set(routes.map(item => item.path))]
  const ids = new Set(routes.map(item => item.id))
  assert(paths.length && added.every(path => paths.includes(path)) &&
    paths.every(path => next.paths.includes(path)) &&
    ![...openapi, ...documentation].some(item => item.path === pluginManifestPath) &&
    task.findingDecisions?.some(item => item.decision === 'remediate' && item.baseline === baseline &&
      item.note === note && digest(item.paths) === digest(paths) &&
      new Set(item.ids).size === ids.size && item.ids.every(id => ids.has(id))), unavailable)
}

function appliedManifest(store, task, frozen) {
  const events = store.events(task.id)
  const replay = replayEvents(task.id, events)
  const latestApproval = events.findLast(event => event.type === 'plan_approved')
  const revisions = task.planRevisions || []
  const plans = [...revisions.map(item => item.plan), task.plan]
  assert(latestApproval && replay.created && replay.integrity?.intact &&
    store.matchesJournalHead(task.id, replay.integrity, events.at(-1)?.anchored) &&
    events.find(event => event.type === 'created')?.data.instructionDigest === frozen.digest &&
    digest(replay.state.proposals) === digest(task.proposalIds), unavailable)
  // Replanning retains applied proposals. Replay their receipts across approval boundaries,
  // but only the latest full approval and its amendments may authorize the manifest.
  let index = 0
  let approval
  let baseline
  let manifest
  const decided = new Set()
  const rejected = new Map()
  const hasUnresolvedRejection = () => [...rejected.values()].some(item => !item.omittedOn.size)
  let omitted = 0
  for (const event of events) {
    const {frame, data} = event
    if (event.type === 'plan_revision_requested') {
      const revision = revisions[index++]
      assert(frame && !frame.plan && !frame.approvedPlan && !hasUnresolvedRejection() && revision?.note?.trim() &&
        !Object.hasOwn(revision, 'amendmentDigest') && Boolean(revision.plan?.approval) === Boolean(approval) &&
        frame.proposals.length === decided.size && frame.proposals.every(id => decided.has(id)), unavailable)
      approval = undefined
    } else if (event.type === 'plan_approved') {
      assert(frame && !approval && digest(data) === digest(plans[index].approval), unavailable)
      approval = event
      verifyApprovedPlan(plans[index], frozen, frame, approval === latestApproval)
      baseline ??= frame.baseline
    } else if (event.type === 'documentation_scope_amended' || event.type === 'finding_scope_approved') {
      assert(frame && approval && index < revisions.length && !hasUnresolvedRejection(), unavailable)
      const revision = revisions[index++]
      verifyApprovedPlan(plans[index], frozen, frame, approval === latestApproval)
      verifyScopeAmendment(task, revision, plans[index], event, baseline)
    }
    if (!frame) {
      assert(event.type !== 'proposal_decided' && event.type !== 'documentation_omission_accepted', unavailable)
      continue
    }
    assert(frame.projectId === task.projectId && frame.revision === task.baseSha, unavailable)
    if (!approval) {
      assert(!frame.approvedPlan && (baseline === undefined || frame.baseline === baseline) &&
        event.type !== 'proposal_decided' && event.type !== 'documentation_omission_accepted', unavailable)
      continue
    }
    const plan = plans[index]
    assert(frame.plan === plan.digest && frame.approvedPlan === plan.digest, unavailable)
    if (event.type === 'documentation_omission_accepted') {
      omitted += verifyDocumentationOmission(task, plan, baseline, event, rejected)
    }
    if (event.type === 'proposal_decided' && ['approve', 'reject'].includes(data.decision?.decision)) {
      const proposal = store.get('proposals', data.proposalId)
      assert(!decided.has(proposal.id) && proposal.id === data.proposalId && task.proposalIds.includes(proposal.id) &&
        frame.proposals.includes(proposal.id) && proposal.taskId === task.id && proposal.projectId === task.projectId &&
        proposal.root === task.cwd && proposal.target === 'workspace' &&
        proposal.digest === proposalDigest(proposal) && proposal.decision?.digest === proposal.digest &&
        proposal.decision.note?.trim() && digest(proposal.decision) === digest(data.decision), unavailable)
      decided.add(proposal.id)
      if (proposal.decision.decision === 'reject') {
        assert(frame.stage === 'documentation' && frame.baseline === baseline && proposal.status === 'rejected' &&
          proposal.decision.actor === 'local_operator' && !proposal.appliedPaths?.length, unavailable)
        rejected.set(proposal.id, {proposal, omittedOn:new Set()})
        continue
      }
      assert(proposal.status === 'applied' && proposal.decision.decision === 'approve' &&
        ['local_operator', 'delegated_agent', 'delegated_lint'].includes(proposal.decision.actor) &&
        digest(proposal.appliedPaths) === digest(proposal.changes.map(change => change.path)), unavailable)
      for (const change of proposal.changes) {
        assert(plan.paths.includes(change.path), unavailable)
        if (posix.normalize(change.path) !== pluginManifestPath) continue
        assert(approval === latestApproval && !manifest && change.path === pluginManifestPath &&
          proposal.decision.actor !== 'delegated_lint', unavailable)
        manifest = {change, proposalDigest: proposal.digest}
      }
      baseline = frame.baseline
    }
    assert(frame.baseline === baseline, unavailable)
  }
  assert(approval === latestApproval && manifest && index === revisions.length && baseline === task.baseline &&
    !hasUnresolvedRejection() &&
    omitted === (task.documentationDecisions || []).length && task.proposalIds.length === decided.size &&
    task.proposalIds.every(id => decided.has(id)), unavailable)
  return manifest
}

// Derived for one review attempt. No read grant, raw manifest or reusable approval is returned.
export function verifiedPluginVersion(host, task, frozen, paths) {
  try {
    if (task.target !== 'workspace' || task.contractVersion !== 2 || !['quality', 'review'].includes(task.stage) ||
        !paths.includes(pluginManifestPath) || !task.plan?.approval || !task.workspaceId ||
        isBlockedInstructionPath(pluginManifestPath, task.project.instructionPaths)) return null
    const {store, projects} = host
    const current = store.get('tasks', task.id)
    const binding = item => digest([item.id, item.projectId, item.project.repository, item.project.instructionsRoot,
      item.workspaceId, item.cwd, item.target, item.stage, item.snapshotId, item.baseSha, item.reviewProvenance,
      item.baseline, item.plan, item.planRevisions, item.findingDecisions, item.proposalIds,
      item.documentation?.other, item.documentationDecisions, item.runtime?.digest])
    assert(binding(current) === binding(task) && current.runtime?.digest === host.runtime.digest, unavailable)
    const project = store.get('projects', task.projectId)
    const workspace = projects.assertWorkspace(task.projectId, task.workspaceId)
    const baseSha = task.reviewProvenance?.mergeBase || task.baseSha
    assert(project.id === task.projectId && task.project.id === project.id && project.repository === task.project.repository &&
      realpathSync(project.repository) === project.repository && project.instructionsRoot === task.project.instructionsRoot &&
      workspace.id === task.workspaceId && workspace.path === task.cwd && realpathSync(task.cwd) === task.cwd &&
      workspace.base === task.baseSha && digest(workspace.provenance ?? null) === digest(task.reviewProvenance ?? null) &&
      /^[a-f0-9]{40}$/.test(baseSha) && /^[a-f0-9]{40}$/.test(task.baseSha) &&
      (task.reviewProvenance?.mergeBase || task.reviewProvenance?.baseSha || task.baseSha) === baseSha &&
      git(task.cwd, ['rev-parse', 'HEAD'], gitEnvironment) === task.baseSha &&
      !git(task.cwd, ['replace', '-l'], gitEnvironment), unavailable)
    assert(frozen.id === task.snapshotId && frozen.source === project.instructionsRoot &&
      digest(store.get('snapshots', task.snapshotId)) === digest(frozen) &&
      frozen.digest === digest(frozen.agentHooks ? [frozen.files, frozen.agentHooks.digest] : frozen.files), unavailable)
    const {change, proposalDigest: appliedDigest} = appliedManifest(store, task, frozen)
    const reference = versionEnvelope(publicReference(host, project))
    const blob = treeBlob(task.cwd, baseSha)
    assert(treeBlob(task.cwd, task.baseSha) === blob &&
      git(task.cwd, ['--literal-pathspecs', 'ls-files', '-v', '--stage', '-z', '--', pluginManifestPath], gitEnvironment) ===
        'H 100644 ' + blob + ' 0\t' + pluginManifestPath + '\0', unavailable)
    const before = blobBytes(task.cwd, blob)
    const after = manifestBytes(task.cwd)
    const previous = versionEnvelope(before)
    const next = versionEnvelope(after)
    assert(previous.version !== next.version && previous.prefix === reference.prefix && previous.suffix === reference.suffix &&
      before.toString('utf8') === change.before && after.toString('utf8') === change.after &&
      Buffer.from(previous.prefix + next.version + previous.suffix).equals(after) &&
      changedReviewPaths(task).includes(pluginManifestPath) && workspaceDigest(task.cwd) === task.baseline, unavailable)
    return {kind: 'plugin_version_only', path: pluginManifestPath, oldVersion: previous.version, newVersion: next.version,
      baseSha, baseline: task.baseline, planDigest: task.plan.digest, proposalDigest: appliedDigest,
      beforeSha256: digest(before), afterSha256: digest(after)}
  } catch { return null }
}
