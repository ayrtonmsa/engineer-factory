import {aggregateEvidence,verifyCommitTree} from '../factory/independent-checks.mjs'
import { hookInspectionKey } from './commit-preparation.mjs'
import { focusedTestRecipeDigest, hasMatchingRecipeFiles, recipeModes, validationScope } from './focused-tests.mjs'
import { hookEvidence, hookGit } from './git-hooks.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdirSync, readFileSync, existsSync, writeFileSync, rmSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { assert, git, fetchGit, id, now, digest, workspaceDigest, safePath, textFile } from './files.mjs'

class PullHistoryError extends Error {
  constructor(reason, refs) {
    super('O PR mudou desde a importação. Importe os links novamente para revisar os SHAs atuais.')
    this.failure = {reason, ...refs, nextAction:'refresh_pr_and_verify_refs'}
  }
}

// A pinned head and a single unchanged fork point identify the same three-dot diff.
function verifyPullHistory(directory, expected, baseSha, headSha) {
  const importedBaseSha = expected.base.sha
  const refs = {importedBaseSha, baseSha, importedHeadSha:expected.head.sha, headSha}
  const reject = reason => { throw new PullHistoryError(reason, refs) }
  if (headSha !== expected.head.sha) reject('head_changed')
  function forkPoint(left, right) {
    let result
    try { result = git(directory, ['merge-base', '--all', left, right]) }
    catch { reject('history_unavailable') }
    if (!/^[a-f0-9]{40}$/.test(result)) reject('ambiguous_merge_base')
    return result
  }
  const current = forkPoint(baseSha, headSha)
  if (importedBaseSha !== baseSha) {
    if (forkPoint(importedBaseSha, baseSha) !== importedBaseSha) reject('base_not_fast_forward')
    if (forkPoint(importedBaseSha, headSha) !== current) reject('merge_base_changed')
  }
  return current
}

const branch = value => { assert(typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,150}$/.test(value) && !value.includes('..') && !value.endsWith('.lock'), 'Invalid branch name.'); return value }
function remoteUrl(value) {
  assert(typeof value === 'string' && !/[\n\r\0]/.test(value), 'Invalid remote.')
  if (isAbsolute(value)) return value
  if (/^git@[a-zA-Z0-9.-]+:[a-zA-Z0-9_./-]+$/.test(value)) return value
  const url = new URL(value)
  assert(url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash, 'Use a credential-free HTTPS or SSH remote.')
  return value
}
export function verifyRemoteTarget(task,value,config,env,read=git){
  const evidence=value.verified
  assert(value.remote===evidence.remote && value.branch===evidence.branch && evidence.base!==value.branch,'Unapproved remote target.')
  assert(read(task.project.repository,[...config,'remote','get-url','--push','--all','origin'],env)===evidence.origin &&
    read(task.cwd,[...config,'-c','remote.factory-approved.url='+value.remote,'remote','get-url','--push','--all','factory-approved'],env)===value.remote &&
    read(task.cwd,[...config,'ls-remote','--get-url',value.remote],env)===value.remote,'Git destination changed.')
  const base='refs/heads/'+branch(evidence.base)
  assert(read(task.cwd,[...config,'ls-remote','--refs','--',value.remote,base,'refs/heads/'+value.branch],env)===evidence.baseSha+'\t'+base,
    'Remote base changed or delivery branch already exists.')
}
function normalizeCommitMessage(message) {
  return message.replace(/[ \t\r\f\v]+(?=\n|$)/g, '').replace(/\n+$/, '')
}
function commitMessageParts(message) {
  const normalized = normalizeCommitMessage(message)
  const subject = normalized.split('\n', 1)[0]
  return { subject, body: normalized.slice(subject.length) }
}

export class GitDelivery {
  constructor(store, projects, workflows, local = null) { this.preparations = new Map(); this.local = local; this.store = store; this.projects = projects; this.workflows = workflows }
  prepareImportedPull(input) {
    const source = this.store.get('source-imports', input.sourceImportId)
    assert(source.projectId === input.projectId, 'O contexto importado pertence a outro projeto.')
    const pulls = source.items.filter(item => item.provider === 'github' && item.kind === 'pull')
    const selected = input.url ? pulls.filter(item => item.url === input.url) : pulls
    assert(selected.length === 1, 'Selecione um único PR importado para definir o código da revisão.')
    const item = selected[0], url = new URL(item.url)
    const match = url.pathname.match(/^\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/)
    assert(url.protocol === 'https:' && url.hostname === 'github.com' && !url.username && !url.password && match, 'Link de PR inválido.')
    const project = this.store.get('projects', input.projectId)
    const remote = git(project.repository, ['remote', 'get-url', 'origin'])
    const repository = remote.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1]
    assert(repository?.toLowerCase() === `${match[1]}/${match[2]}`.toLowerCase(), 'O PR pertence a outro repositório. Selecione o projeto correspondente.')
    assert(item.pull?.base?.ref && item.pull?.head?.ref && /^[a-f0-9]{40}$/.test(item.pull.base.sha) && /^[a-f0-9]{40}$/.test(item.pull.head.sha), 'Importe novamente o PR para obter suas branches e SHAs.')
    return this.prepare({projectId:project.id,baseBranch:item.pull.base.ref,headBranch:item.pull.head.ref,requestId:input.requestId,diagnostics:input.diagnostics}, {headRef:`refs/pull/${match[3]}/head`,expected:item.pull,sourceImportId:source.id,pullUrl:item.url})
  }
  async prepare(input, pull = null) {
    const project = this.store.get('projects', input.projectId)
    const baseBranch = branch(input.baseBranch || project.baseBranch || 'develop')
    const headBranch = branch(input.headBranch || baseBranch)
    const remote = remoteUrl(git(project.repository, ['remote', 'get-url', input.remote || 'origin']))
    const requestId = input.requestId
    if (requestId) {
      assert(/^[a-zA-Z0-9-]{1,100}$/.test(requestId) && !this.preparations.has(requestId), 'Identificador de busca inválido ou já utilizado.')
      for (const [key, value] of this.preparations) if (this.preparations.size >= 100 && value.finished) this.preparations.delete(key)
      assert(this.preparations.size < 100, 'Aguarde as buscas em andamento.')
      this.preparations.set(requestId, { projectId:project.id, phase:'reusing', startedAt:Date.now(), finished:false })
    }
    const progress = update => { if (requestId) Object.assign(this.preparations.get(requestId), {percent:null}, update) }
    const key = id(), directory = join(this.store.root, 'git-snapshots', key)
    mkdirSync(join(this.store.root, 'git-snapshots'), { recursive: true, mode: 0o700 })
    try {
      const previous = this.store.list('git-snapshots').filter(item => item.projectId === project.id && item.remote === remote && existsSync(item.directory)).sort((a,b)=>b.at.localeCompare(a.at))[0]
      const seed = previous?.directory || project.repository
      let reusedObjects = false
      try {
        // Local cloning hard-links immutable objects where possible. Dissociation also
        // removes borrowed-object dependencies if the seed itself uses alternates.
        assert(git(seed, ['rev-parse','--is-shallow-repository']) === 'false', 'Shallow seed.')
        await promisify(execFile)('git', ['-c','protocol.ext.allow=never','clone','--bare','--local','--dissociate','--',seed,directory], {timeout:180_000,maxBuffer:2_000_000,env:{...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0'}})
        assert(!existsSync(join(directory,'objects','info','alternates')), 'Snapshot still borrows objects.')
        git(directory, ['remote','remove','origin'])
        reusedObjects = true
      } catch {
        // A missing, shallow or concurrently changed seed is only an optimization
        // failure. A fresh remote fetch remains mandatory and authoritative.
        rmSync(directory, {recursive:true,force:true})
        mkdirSync(directory, {mode:0o700}); git(directory, ['init','--bare'])
      }
      progress({phase:'fetching', reusedObjects})
      await fetchGit(directory, ['-c', 'protocol.ext.allow=never', 'fetch', '--progress', '--no-tags', '--', remote, `+refs/heads/${baseBranch}:refs/heads/base`, `+${pull?.headRef || `refs/heads/${headBranch}`}:refs/heads/head`], this.local?.githubEnvironment() || { GH_CONFIG_DIR: join(this.store.root,'github') }, undefined, progress)
      progress({phase:'verifying'})
      const baseSha = git(directory, ['rev-parse', 'refs/heads/base']), headSha = git(directory, ['rev-parse', 'refs/heads/head'])
      const importedBaseSha = pull?.expected.base.sha
      const advanced = Boolean(pull && importedBaseSha !== baseSha)
      const mergeBase = pull ? verifyPullHistory(directory, pull.expected, baseSha, headSha)
        : git(directory, ['merge-base', baseSha, headSha])
      for (const ref of git(directory, ['for-each-ref','--format=%(refname)']).split('\n').filter(Boolean)) if (!['refs/heads/base','refs/heads/head'].includes(ref)) git(directory, ['update-ref','-d',ref])
      const record = { id: key, projectId: project.id, directory, remote, baseBranch, headBranch, baseSha, headSha, mergeBase, ...(advanced && {importedBaseSha}), ...(pull ? {sourceImportId:pull.sourceImportId,pullUrl:pull.pullUrl,...(pull.expected.head.fork && {fork:true})} : {}), at: now() }
      record.digest = digest(record)
      this.store.put('git-snapshots', record)
      progress({phase:'completed',finished:true})
      return record
    } catch (error) {
      rmSync(directory, { recursive: true, force: true })
      progress({phase:'failed',finished:true})
      if (pull && input.diagnostics === true && error instanceof PullHistoryError) {
        return {failure:error.failure}
      }
      throw error
    }
  }
  preparationProgress(input) {
    const value = this.preparations.get(input.requestId)
    assert(value && value.projectId === input.projectId, 'Busca não encontrada para este projeto.')
    return { phase:value.phase, percent:value.percent ?? null, elapsedSeconds:Math.floor((Date.now()-value.startedAt)/1000), reusedObjects:value.reusedObjects ?? null, finished:value.finished }
  }
  checkout(input) {
    const record = this.store.get('git-snapshots', input.snapshotId)
    assert(record.digest === input.digest, 'Git snapshot changed.')
    const workspace = this.projects.workspace(record.projectId, record.headSha, record.directory)
    workspace.provenance = record
    return this.store.put('workspaces', workspace)
  }
  reviewPacket(task) {
    const workspace = task.workspaceId ? this.projects.assertWorkspace(task.projectId, task.workspaceId) : null
    const provenance = task.reviewProvenance || workspace?.provenance
    const base = provenance?.mergeBase || task.baseSha
    return { taskId: task.id, baseline: task.baseline, ...(task.splitTopology?{splitTopology:task.splitTopology,prTargetDiff:git(task.cwd,['diff','--no-ext-diff','--binary',task.splitTopology.targetSha])}:{}), provenance: provenance || { source: 'local_checkout', baseSha: base }, headSha: git(task.cwd, ['rev-parse', 'HEAD']), diff: git(task.cwd, ['diff', '--no-ext-diff', '--binary', base]), untracked: git(task.cwd, ['ls-files', '--others', '--exclude-standard']), instructionDigest: this.store.get('snapshots', task.snapshotId).digest }
  }
  plan(input, preparation = null) {
    const task = this.store.get('tasks', input.taskId)
    assert(task.target === 'workspace' && task.status === 'ready_for_manual_review', 'Git delivery requires a reviewed implementation.')
    this.projects.assertWorkspace(task.projectId, task.workspaceId)
    assert(workspaceDigest(task.cwd) === task.finalDigest, 'Reviewed workspace changed.')
    assert(!git(task.cwd, ['diff', '--cached', '--name-only']), 'Index must be empty before planning commits.')
    const changed = [...new Set([...git(task.cwd, ['diff', '--name-only', 'HEAD']).split('\n'), ...git(task.cwd, ['ls-files', '--others', '--exclude-standard']).split('\n')].filter(Boolean))].sort()
    assert(Array.isArray(input.groups) && input.groups.length && input.groups.length <= 20, 'Provide bounded commit groups.')
    const excluded=input.excluded||[]
    assert(Array.isArray(excluded)&&excluded.every(item=>changed.includes(item.path)&&item.reason?.trim()), 'Explain every excluded file.')
    const paths = []
    for (const group of input.groups) {
      assert(typeof group.message === 'string' && group.message.trim() && !group.message.includes('\0') && group.message.length < 10000, 'Provide a commit message.')
      assert(Array.isArray(group.paths) && group.paths.length && group.paths.every(path => changed.includes(path)), 'Commit contains an unchanged or unknown path.')
      paths.push(...group.paths)
    }
    const inventory=[...paths,...excluded.map(item=>item.path)]
    assert(new Set(inventory).size===inventory.length&&JSON.stringify(inventory.sort())===JSON.stringify(changed),'Every changed file must belong to exactly one commit group or explicit exclusion.')
    const record = { id: id(), taskId: task.id, groups: input.groups, excluded, summary:input.summary||'', baseline: task.finalDigest, head: git(task.cwd, ['rev-parse','HEAD']), tree: git(task.cwd, ['diff','--no-ext-diff','HEAD']), hooks: hookEvidence(task.project.repository), expectedFiles: Object.fromEntries(changed.map(path => [path, digest(textFile(safePath(task.cwd,path)))])), status: 'pending', completed: [], at: now() }
    const evidence=aggregateEvidence(this.store,task)
    if(evidence)record.aggregateEvidence=evidence
    if (preparation) {
      record.hookInspectionKey = preparation.hookKey
      record.instructionDigest = preparation.instructionDigest
      assert(hookInspectionKey(task,record.instructionDigest,changed)===record.hookInspectionKey,'Commit hook evidence changed.')
      if (preparation.draftId) {
        record.id = preparation.draftId
        if (existsSync(this.store.path('deliveries', record.id))) return this.store.get('deliveries', record.id)
      }
    }
    record.digest = digest(record)
    return this.store.put('deliveries', record)
  }
  commit(input) {
    const record = this.store.get('deliveries', input.id), task = this.store.get('tasks', record.taskId)
    if (record.status === 'completed' && input.digest === record.approval?.digest && input.hooksAuthorized === true && input.note?.trim()) return record
    assert(['pending','failed'].includes(record.status) && input.digest === record.digest && input.note?.trim() && input.hooksAuthorized === true, 'Approve the exact commit plan and hook execution explicitly.')
    assert(!this.workflows.active.has(task.id), 'Task is active.')
    this.projects.assertWorkspace(task.projectId, task.workspaceId)
    const release = this.workflows.resourceLock(task.cwd)
    try {
      const baseline = workspaceDigest(task.cwd)
      assert(digest(aggregateEvidence(this.store,task))===digest(record.aggregateEvidence??null),'Aggregate verification changed. Prepare a new commit plan.')
      assert(baseline === (record.retryBaseline || record.baseline), 'Commit workspace changed; prepare a new plan.')
      if (record.hookInspectionKey) assert(hookInspectionKey(task,record.instructionDigest,Object.keys(record.expectedFiles).sort())===record.hookInspectionKey,'Commit hook inputs changed. Prepare a new plan.')
      assert(!record.hooks.missingSetup && digest(hookEvidence(task.project.repository)) === digest(record.hooks), 'Project hooks are unconfigured or changed. Prepare a new commit plan after hook setup.')
      assert(Object.entries(record.expectedFiles).every(([path, hash]) => digest(textFile(safePath(task.cwd,path))) === hash), 'A hook or operator changed planned content; create a continuation and re-review.')
      const {testRecipes} = this.workflows.workspaceDependencies.withCurrentTestRecipes(task).project
      const testRecipesAtDelivery = testRecipes && Object.fromEntries(recipeModes.filter(mode=>mode!=='full' || testRecipes.full).map(mode => {
        const recipe = testRecipes[mode]
        if (!recipe) return [mode, null]
        const scope = validationScope(mode, recipe)
        const hasMatchingFiles = baseline === record.baseline ? hasMatchingRecipeFiles(task, recipe, scope) : null
        return [mode, {recipeDigest:focusedTestRecipeDigest(recipe), scope, hasMatchingFiles}]
      }))
      record.status = 'committing'; record.approval = { at: now(), note: input.note, digest: input.digest }; this.store.put('deliveries', record)
      const measure = (operation, args, groupIndex) => {
        const start = performance.now()
        let status = 'failed'
        try {
          hookGit(task.cwd,record.hooks,args)
          status = 'passed'
        } finally {
          this.store.event(task,'delivery_check_measured',{operation,status,deliveryId:record.id,groupIndex,
            durationMs:Math.round(performance.now()-start)})
        }
      }
      const excluded=record.excluded||[]
      const selected=record.groups.flatMap(group=>group.paths)
      const inventory=()=>[...new Set([...git(task.cwd,['diff','--name-only','HEAD']).split('\n'),...git(task.cwd,['ls-files','--others','--exclude-standard']).split('\n')].filter(Boolean))].sort()
      const hashes=()=>Object.fromEntries(Object.keys(record.expectedFiles).map(path=>[path,digest(textFile(safePath(task.cwd,path)))]))
      const unchangedOutside=(before,allowed)=>{const after=hashes();assert(Object.entries(before).every(([path,hash])=>allowed.includes(path)||after[path]===hash),'Hook changed an unapproved file.');return after}
      const ticket=(task.branch||task.codeReference?.branch||'').match(/[A-Z][A-Z0-9]*-\d+/)?.[0]
      // The NUL marker keeps git() from trimming the message before normalization.
      const readMessage = sha => commitMessageParts(git(task.cwd, ['show', '-s', '--encoding=UTF-8', '--format=%B%x00', sha]).slice(0, -1))
      const verifyMessage = ({ subject, body }, group) => {
        const approved = commitMessageParts(group.message)
        const ticketSubject = ticket && approved.subject.replace(/^([^:]+): /, `$1(${ticket}): `)
        assert(subject === approved.subject || subject === ticketSubject, 'Final commit subject differs from the approved message.')
        assert(body === approved.body, 'Final commit body differs from the approved message.')
      }
      for (const { index, sha } of record.completed) verifyMessage(readMessage(sha), record.groups[index])
      const remaining=record.groups.slice(record.completed.length).flatMap(group=>group.paths)
      assert(!git(task.cwd,['diff','--cached','--name-only']),'Index must be empty before commit execution.')
      // Run the real configured hook once against the entire remaining batch before creating commits.
      if(remaining.length){
        const before=hashes(),head=git(task.cwd,['rev-parse','HEAD'])
        hookGit(task.cwd,record.hooks,['--literal-pathspecs','add','--',...remaining])
        try{measure('batch_pre_commit',['hook','run','--ignore-missing','pre-commit'])}
        finally{
          assert(git(task.cwd,['rev-parse','HEAD'])===head,'Batch hook changed HEAD.')
          assert(digest(hookEvidence(task.project.repository))===digest(record.hooks),'Hook configuration changed.')
          unchangedOutside(before,remaining)
          assert(JSON.stringify(git(task.cwd,['diff','--cached','--name-only']).split('\n').filter(Boolean).sort())===JSON.stringify([...remaining].sort()),'Batch hook changed staged paths.')
        }
        hookGit(task.cwd,record.hooks,['reset','--quiet','HEAD','--',...remaining])
      }
      for (let index = record.completed.length; index < record.groups.length; index++) {
        const group=record.groups[index],before=hashes(),parent=git(task.cwd,['rev-parse','HEAD'])
        assert(JSON.stringify(inventory())===JSON.stringify([...record.groups.slice(index).flatMap(g=>g.paths),...excluded.map(item=>item.path)].sort()),'Remaining file inventory changed.')
        hookGit(task.cwd,record.hooks,['--literal-pathspecs','add','--',...group.paths])
        measure('git_commit',['-c','i18n.commitEncoding=UTF-8','commit','--cleanup=verbatim','-m',normalizeCommitMessage(group.message)],index)
        const sha = git(task.cwd, ['rev-parse', 'HEAD'])
        const message = readMessage(sha)
        const { subject } = message
        const actual=git(task.cwd,['diff-tree','--no-commit-id','--name-only','-r','HEAD']).split('\n').filter(Boolean).sort()
        record.completed.push({index,sha,subject});this.store.put('deliveries',record)
        assert(git(task.cwd,['rev-parse','HEAD^'])===parent&&sha!==parent&&JSON.stringify(actual)===JSON.stringify([...group.paths].sort()),'Commit paths differ from the approved step.')
        verifyMessage(message, group)
        unchangedOutside(before,group.paths)
        assert(digest(hookEvidence(task.project.repository))===digest(record.hooks),'Hook configuration changed.')
        assert(!git(task.cwd,['diff','--cached','--name-only']),'Hook left staged changes.')
      }
      assert(JSON.stringify(inventory())===JSON.stringify(excluded.map(item=>item.path).sort()),'Final inventory differs from approved exclusions.')
      if (testRecipesAtDelivery) record.testRecipesAtDelivery = testRecipesAtDelivery
      record.status = 'completed'; task.baseline = workspaceDigest(task.cwd); task.finalDigest = task.baseline
      if (task.status === 'ready_for_manual_review' && record.completed.length) {
        task.organization = { ...task.organization, state:'closed', deliveryId:record.id, updatedAt:now(),
          note:'Revisão humana concluída com a criação dos commits aprovados.' }
      }
      this.workflows.save(task, 'commits_created', { deliveryId: record.id, commits: record.completed })
    } catch (error) {
      record.failureReason=error.message.split('\n').slice(0,8).join('\n')
      record.status = 'failed'; record.retryBaseline = workspaceDigest(task.cwd)
      record.retryDiff = git(task.cwd,['diff','--no-ext-diff',record.head])
      record.digest = digest({ ...record, digest: undefined })
      record.error = 'Commit or hook failed. Inspect the owned workspace and index. No hooks were bypassed. Replan the remaining changes after resolving the reported failure.'
    } finally { this.store.put('deliveries', record); release() }
    return record
  }
  replanPreview(input){
    const record=this.store.get('deliveries',input.id),task=this.store.get('tasks',record.taskId)
    assert(record.status==='failed'&&!this.workflows.active.has(task.id),'Select a stopped failed commit plan.')
    this.projects.assertWorkspace(task.projectId,task.workspaceId)
    const staged=git(task.cwd,['diff','--cached','--name-only']).split('\n').filter(Boolean)
    const paths=record.groups.flatMap(group=>group.paths)
    assert(staged.every(path=>paths.includes(path)),'Unrelated staged files must be resolved before replanning.')
    const inventory=[...new Set([...git(task.cwd,['diff','--name-only','HEAD']).split('\n'),...git(task.cwd,['ls-files','--others','--exclude-standard']).split('\n')].filter(Boolean))]
    assert(inventory.every(path=>Object.hasOwn(record.expectedFiles,path)),'Unexpected changed files require separate review before replanning.')
    assert((record.excluded||[]).every(item=>digest(textFile(safePath(task.cwd,item.path)))===record.expectedFiles[item.path]),'Excluded files changed; review them separately.')
    const current=workspaceDigest(task.cwd)
    const packet={id:record.id,taskId:task.id,baseline:current,head:git(task.cwd,['rev-parse','HEAD']),error:record.failureReason||record.error,
      diff:git(task.cwd,['diff','--no-ext-diff',record.head]),files:paths.map(path=>({path,current:textFile(safePath(task.cwd,path))})),staged,completed:record.completed,paths}
    packet.digest=digest([packet,record.digest]);return packet
  }
  replan(input){
    const preview=this.replanPreview(input)
    assert(preview.digest===input.digest&&input.note?.trim(),'Approve the displayed failed-commit state before replanning.')
    const task=this.store.get('tasks',preview.taskId),record=this.store.get('deliveries',input.id)
    const release=this.workflows.resourceLock(task.cwd)
    try{
      assert(workspaceDigest(task.cwd)===preview.baseline,'Workspace changed.')
      if(preview.staged.length)hookGit(task.cwd,hookEvidence(task.project.repository),['--literal-pathspecs','reset','--quiet','HEAD','--',...preview.staged])
      record.status='superseded';record.replanDecision={digest:input.digest,note:input.note,at:now()};this.store.put('deliveries',record)
      task.baseline=task.finalDigest=workspaceDigest(task.cwd);task.commitPlanning=null
      this.workflows.save(task,'commit_replan_authorized',record.replanDecision);return task
    }finally{release()}
  }
  correctHook(input){
    const preview=this.replanPreview(input),task=this.store.get('tasks',preview.taskId)
    assert(preview.digest===input.digest&&input.acceptRuntime===true&&input.note?.trim(),'Confirm the displayed hook failure and current executor.')
    assert(task.plan?.approval&&task.remediationRounds<task.limits.maxRemediationRounds,'Approved correction scope or remediation allowance is unavailable.')
    assert(task.attempts<task.limits.maxAttempts,'Task stage limit exhausted.')
    const paths=preview.paths.filter(path=>task.plan.paths.includes(path))
    assert(paths.length&&task.stages.includes('simplify'),'No approved implementation scope for hook correction.')
    this.replan(input)
    const current=this.store.get('tasks',task.id)
    current.hookRecovery={paths,error:preview.error,note:input.note,previousRuntime:task.runtime,at:now()}
    current.runtime=this.workflows.runtime;current.stage='remediate';current.status='draft';current.remediationRounds++
    current.remediationSkill=null;current.selectedFindings=[]
    this.workflows.save(current,'hook_correction_authorized',current.hookRecovery)
    return this.workflows.enqueue(current.id)
  }
  publishPlan(input) {
    const record = this.store.get('deliveries', input.deliveryId), task = this.store.get('tasks', record.taskId)
    assert(record.status === 'completed' && task.finalDigest === workspaceDigest(task.cwd), 'Publication requires unchanged committed work.')
    const pull=task.implementationBase?.pullWorkspace && task.reviewProvenance
    const remote = remoteUrl(input.remote ?? pull?.remote), target = branch(input.branch ?? pull?.headBranch)
    if(pull)assert(remote===pull.remote && target===pull.headBranch && task.branch===target,'Review the original pull request destination.')
    const value = { id: id(), taskId: task.id, deliveryId: record.id, remote, branch: target, ...(input.verified && {verified:input.verified}), hooks:hookEvidence(task.project.repository,'push'), head: git(task.cwd, ['rev-parse','HEAD']), baseline: task.finalDigest, status: 'pending', at: now() }
    value.digest = digest(value); return this.store.put('publications', value)
  }
  publish(input) {
    const value = this.store.get('publications', input.id), task = this.store.get('tasks', value.taskId)
    assert(value.status === 'pending' && input.digest === value.digest && digest({...value,digest:undefined})===value.digest && input.note?.trim(), 'Approve the exact remote, branch and commit before publishing.')
    const release = this.workflows.resourceLock(task.cwd)
    try {
      assert(!this.workflows.active.has(task.id) && workspaceDigest(task.cwd) === value.baseline && git(task.cwd,['rev-parse','HEAD']) === value.head, 'Publication source changed.')
      // No force push, no remote configuration mutation and no implicit PR creation.
      const hooks = hookEvidence(task.project.repository,'push')
      assert(value.hooks && !hooks.missingSetup && digest(hooks)===digest(value.hooks),'Review the current principal pre-push hook before publishing.')
      const env=this.local?.githubEnvironment() || { GH_CONFIG_DIR: join(this.store.root,'github') }
      const config=['-c','protocol.ext.allow=never','-c','push.followTags=false','-c','push.recurseSubmodules=no']
      if(task.implementationBase?.pullWorkspace){
        const pull=task.reviewProvenance
        assert(value.remote===pull.remote && value.branch===pull.headBranch &&
          git(task.project.repository,['remote','get-url','origin'])===pull.remote &&
          git(task.cwd,[...config,'ls-remote','--refs','--',value.remote,'refs/heads/'+value.branch],env)===pull.headSha+'\trefs/heads/'+value.branch,
          'The original PR destination changed. Refresh the feedback before publishing.')
      }
      if(value.verified){
        const evidence=value.verified
        const report=this.store.get('independent-reports',evidence.reportId)
        assert(report.taskId===task.id && digest(report)===evidence.reportDigest && report.preview.revision===evidence.baseSha &&
          report.results.length && report.results.every(r=>r.status==='passed'),'Invalid publication evidence.')
        verifyCommitTree(task.cwd,value.head,report.preview)
        assert(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\.git$/.test(value.remote) &&
          value.branch===task.branch && value.branch!==evidence.base,'Unexpected delivery target.')
        config.push('-c','credential.helper=','-c','credential.helper=!/usr/bin/gh auth git-credential','-c','http.followRedirects=false')
        verifyRemoteTarget(task,value,config,env)
      }
      hookGit(task.cwd,hooks,[...config,'push','--',value.remote,`${value.head}:refs/heads/${value.branch}`],env)
      value.status = 'published'; value.approval = { note: input.note, at: now(), digest: input.digest }; this.store.put('publications', value)
      return value
    } finally { release() }
  }
}
