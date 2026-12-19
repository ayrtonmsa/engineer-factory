import { hookEvidence } from './git-hooks.mjs'
import { acquireProcessLock } from './process-lock.mjs'
import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync, unlinkSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { assert, digest, git, id, now, safePath } from './files.mjs'

export const common = root => realpathSync(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
export const admin = root => realpathSync(git(root, ['rev-parse', '--absolute-git-dir']))

export function withWorktreeLock(project, operation, run) {
  const lock = join(common(project.repository), 'engineer-loop-worktree-create.lock')
  acquireProcessLock(lock, 'worktree-' + operation + ':' + project.id)
  try { return run() } finally { unlinkSync(lock) }
}

export function currentWorkspace(workspace) {
  if (!workspace?.path || !existsSync(workspace.path)) return false
  if (workspace.kind !== 'project-worktree') return true
  try {
    if (realpathSync(workspace.path) !== workspace.path || !lstatSync(join(workspace.path,'.git')).isFile()) return false
    const marker = ownershipMarker(admin(workspace.path))
    if (!lstatSync(marker).isFile()) return false
    const owner = JSON.parse(readFileSync(marker,'utf8'))
    return owner.projectId === workspace.projectId && owner.workspaceId === workspace.id && owner.path === workspace.path
  } catch { return false }
}

export function ownershipMarker(directory) {
  const previous = join(directory, 'engineer-loop-owner')
  return existsSync(previous) ? previous : join(directory, 'engineer-factory-owner')
}

export function configureWorktrees(store, input) {
  const project = store.get('projects', input.projectId)
  const skillPath = input.skillPath || '.codex/skills/repo-worktree/SKILL.md'
  const skill = safePath(project.instructionsRoot, skillPath)
  assert(lstatSync(skill).isFile(), 'A skill de worktrees não foi encontrada na fonte configurada.')
  const scripts = (input.scriptPaths || []).map(path => ({ path, digest: digest(readFileSync(safePath(project.instructionsRoot, path))) }))
  assert(!input.createScript || scripts.some(item => item.path === input.createScript), 'Inclua o wrapper entre os arquivos verificados.')
  assert(Array.isArray(input.args || []) && (input.args || []).every(value => typeof value === 'string' && !value.includes('\0')), 'Invalid wrapper arguments.')
  const allowed = new Set(['{branch}', '{path}', '{base}', '{sha}', '{repository}'])
  assert((input.args || []).every(value => !value.includes('{') || allowed.has(value)), 'Invalid wrapper placeholder.')
  if (input.createScript) assert(['{branch}','{path}','{sha}'].every(value => input.args.includes(value)), 'O wrapper deve receber branch, caminho e SHA explícitos.')
  project.worktree = { skillPath, skillDigest: digest(readFileSync(skill)), createScript: input.createScript || null, scripts, args: input.args || [], configuredAt: now() }
  return store.put('projects', project)
}

function checkRecipe(project) {
  const recipe = project.worktree
  if(project.instructionsRef){const sha=git(project.instructionsRoot,['rev-parse','--verify',project.instructionsRef+'^{commit}']);for(const item of [{path:recipe.skillPath,digest:recipe.skillDigest},...recipe.scripts]){const content=execFileSync('git',['-C',project.instructionsRoot,'show',sha+':'+item.path],{stdio:['ignore','pipe','pipe'],maxBuffer:1024*1024});assert(digest(content)===item.digest,'O procedimento de worktree mudou na branch de instruções. Use Configurar → Conferir branch e atualizar.')}}
  assert(digest(readFileSync(safePath(project.instructionsRoot, recipe.skillPath))) === recipe.skillDigest, 'A skill de worktrees mudou. Confira e configure a integração novamente.')
  for (const item of recipe.scripts) assert(digest(readFileSync(safePath(project.instructionsRoot, item.path))) === item.digest, 'O wrapper de worktrees mudou. Confira e configure a integração novamente.')
}

export function assertProjectWorktree(store, project, workspace) {
  const root = safePath(project.repository, '.worktrees')
  assert(realpathSync(root) === root && realpathSync(workspace.path) === join(root, workspace.slug), 'O caminho da worktree mudou.')
  assert(common(workspace.path) === common(project.repository), 'A worktree não pertence ao repositório configurado.')
  assert(git(workspace.path, ['symbolic-ref', '--short', 'HEAD']) === workspace.branch, 'A branch da worktree mudou. Confira antes de continuar.')
  const registered = git(project.repository, ['worktree','list','--porcelain']).split('\n').includes('worktree ' + workspace.path)
  assert(registered, 'A worktree não está registrada no Git.')
  const marker = JSON.parse(readFileSync(ownershipMarker(admin(workspace.path)), 'utf8'))
  assert(marker.projectId === project.id && marker.workspaceId === workspace.id && marker.path === workspace.path, 'Identificação da worktree inválida.')
  return workspace
}

export function existingWorktrees(store, projectId) {
  const project = store.get('projects', projectId)
  assert(project.worktree, 'Configure as worktrees do projeto primeiro.')
  const directory = safePath(project.repository, '.worktrees')
  const environments = store.list('workspaces').filter(item => item.projectId === projectId && (item.readiness === 'needs_attention' || currentWorkspace(item)))
  const records = git(project.repository, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')
  const candidates = []
  for (const record of records) {
    const fields = record.split('\0')
    const path = fields.find(value => value.startsWith('worktree '))?.slice(9)
    const branch = fields.find(value => value.startsWith('branch refs/heads/'))?.slice(18)
    if (!path || !branch || dirname(path) !== directory || !existsSync(path)) continue
    const workspace = environments.find(item => item.path === path)
    if (workspace && workspace.readiness !== 'ready') continue
    const head = fields.find(value => value.startsWith('HEAD '))?.slice(5)
    if (!workspace && existsSync(ownershipMarker(admin(path)))) continue
    const dirty = Boolean(git(path, ['status', '--porcelain']))
    candidates.push({ path, branch, head, dirty, workspaceId: workspace?.id || null })
  }
  return candidates
}

export function assertExistingCheckout(project, candidate) {
  const path = safePath(project.repository, '.worktrees/' + basename(candidate.path))
  assert(path === candidate.path && realpathSync(git(path, ['rev-parse','--show-toplevel'])) === path &&
    common(path) === common(project.repository) && git(path, ['symbolic-ref','--short','HEAD']) === candidate.branch &&
    git(path, ['rev-parse','HEAD']) === candidate.head, 'O destino mudou. Confira a worktree novamente.')
}

export function registerExistingWorktree(store, input) {
  const project = store.get('projects', input.projectId)
  return withWorktreeLock(project,'register',() => {
    const candidate = existingWorktrees(store, project.id).find(item => item.path === input.path)
    assert(candidate && candidate.branch === input.branch && candidate.head === input.head, 'A worktree mudou. Confira a branch e o commit novamente.')
    if (candidate.workspaceId) return assertProjectWorktree(store, project, store.get('workspaces', candidate.workspaceId))
    const slug = basename(candidate.path)
    assertExistingCheckout(project, candidate)
    const path = candidate.path
    const marker = ownershipMarker(admin(path))
    const workspace = { id: id(), projectId: project.id, kind: 'project-worktree', path, slug, branch: candidate.branch,
      base: candidate.head, revision: candidate.branch, createdAt: now(), readiness: 'ready', origin:'registered', hooksAtSetup:hookEvidence(project.repository), bootstrap: 'operator_pending' }
    writeFileSync(marker, JSON.stringify({projectId: project.id, workspaceId: workspace.id, path}), {flag: 'wx', mode: 0o600})
    try {
      assertProjectWorktree(store, project, workspace)
      return store.put('workspaces', workspace)
    } catch (error) { unlinkSync(marker); throw error }
  })
}

export function pullWorkspaceChoice(store,project,snapshot) {
  const {headBranch:branch,headSha:head} = snapshot
  assert(!snapshot.fork,'Fork PR. Confirm a separate workspace branch and delivery destination.')
  assert(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch) && !branch.includes('..'),'Unsupported branch. Select an explicit alternative.')
  const repo=project.repository
  git(repo,['check-ref-format','--branch',branch])
  const local='refs/heads/'+branch, tracking='refs/remotes/origin/'+branch
  const refs=git(repo,['for-each-ref','--format=%(refname) %(objectname) %(upstream)',local,tracking])
    .split('\n').map(row=>row.split(' ')).filter(([name])=>name===local || name===tracking)
  assert(refs.every(([,sha,upstream])=>sha===head && (!upstream || upstream===tracking)),
    'Local branch, upstream or tracking ref differs from the PR. Reconcile before continuing.')
  const attached=git(repo,['worktree','list','--porcelain','-z']).split('\0\0').find(row=>row.split('\0').includes('branch '+local))
  if(attached){
    const candidate=project.worktree && existingWorktrees(store,project.id).find(row=>row.branch===branch)
    assert(candidate && candidate.head===head && !candidate.dirty && !attached.split('\0').some(field=>field.startsWith('locked')),
      'PR checkout is dirty, locked or outside the configured worktrees. Preserve local work and select a compatible checkout.')
    assertExistingCheckout(project,candidate)
    assert(!git(candidate.path,['status','--porcelain','--untracked-files=all','--ignore-submodules=none']),'PR checkout has local changes.')
    const state=git(candidate.path,['rev-parse','--absolute-git-dir'])
    assert(!['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer'].some(file=>existsSync(join(state,file))),
      'Finish the pending Git operation first.')
    assert(!store.list('tasks').some(task=>task.cwd===candidate.path && !['ready_for_manual_review','cancelled','completed'].includes(task.status) &&
      !['closed','archived'].includes(task.organization?.state)),'Another activity holds this checkout.')
    return {mode:'reuse',...candidate}
  }
  const exists=refs.some(([name])=>name===local)
  assert(!store.list('workspaces').some(item=>item.projectId===project.id && item.branch===branch &&
    (item.readiness==='needs_attention' || currentWorkspace(item))),'Existing workspace needs attention before PR recovery.')
  assert(project.worktree || !refs.length,'Configure linked worktrees to recover the PR branch.')
  return {mode:exists?'attach':project.worktree?'create':'clone',branch,head}
}

export function openPullWorkspace(store,project,snapshot,choice,projects) {
  assert(digest(pullWorkspaceChoice(store,project,snapshot))===digest(choice),'PR checkout changed. Confirm again.')
  if(choice.mode==='reuse'){
    const workspace=registerExistingWorktree(store,{...choice,projectId:project.id})
    const current=pullWorkspaceChoice(store,project,snapshot)
    assert(current.mode==='reuse' && current.workspaceId===workspace.id && current.path===choice.path,'PR checkout changed during registration.')
    if(snapshot.baseSha){
      git(project.repository,['-c','core.hooksPath=/dev/null','fetch','--no-tags','--no-write-fetch-head','--',
        snapshot.directory,snapshot.baseSha])
    }
    return workspace
  }
  if(choice.mode==='clone')return projects.workspace(project.id,choice.head,snapshot.directory,choice.branch)
  return withWorktreeLock(project,'pr-fix',()=>{
    assert(digest(pullWorkspaceChoice(store,project,snapshot))===digest(choice),'PR checkout changed.')
    return createLockedWorktree(store,project,choice.head,snapshot.directory,choice.branch,choice.mode)
  })
}

export function createProjectWorktree(store, project, revision, sourceRepository, branchName) {
  return withWorktreeLock(project,'create',() => createLockedWorktree(store, project, revision, sourceRepository, branchName))
}

function createLockedWorktree(store, project, revision, sourceRepository, branchName, pullMode) {
  checkRecipe(project)
  const key = id(), branch = branchName || 'activity/' + key.slice(0, 8), slug = branch.replaceAll('/', '-')
  assert(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch) && !branch.includes('..'), 'Invalid worktree branch.')
  const directory = safePath(project.repository, '.worktrees/' + slug)
  assert(!existsSync(directory), 'O caminho da worktree já existe. Selecione o ambiente existente; nada será sobrescrito.')
  if(!pullMode) assert(!git(project.repository, ['for-each-ref','--format=%(refname)', 'refs/heads/' + branch, 'refs/remotes/origin/' + branch]).trim(), 'A branch já existe. Selecione um ambiente existente.')
  const sha = git(sourceRepository || project.repository, ['rev-parse','--verify', revision + '^{commit}'])
  // Import objects from a previously prepared private snapshot without moving project branches.
  if (sourceRepository) {
    git(project.repository, ['-c','protocol.ext.allow=never','-c','core.hooksPath=/dev/null','fetch','--no-write-fetch-head','--no-tags','--',sourceRepository,`refs/heads/head:refs/engineer-factory/${key}/head`,`refs/heads/base:refs/engineer-factory/${key}/base`])
    assert(git(project.repository,['rev-parse',`refs/engineer-factory/${key}/head`]) === sha, 'O snapshot de código mudou.')
  }
  mkdirSync(safePath(project.repository,'.worktrees'), { recursive:true })
  const workspace = { id:key, projectId:project.id, kind:'project-worktree', path:directory, slug, branch, base:sha, revision, origin:'created', instructionSource:project.instructionsRoot, skillDigest:project.worktree.skillDigest, createdAt:now(), readiness:'preparing' }
  store.put('workspaces', workspace)
  try {
    let preparation=null
    if(pullMode==='attach'){
      // An existing branch must never enter a wrapper that creates a new ref.
      git(project.repository,['-c','core.hooksPath=/dev/null','worktree','add','--',directory,branch])
    } else if (project.worktree.createScript) {
      const values = {'{branch}':branch,'{path}':directory,'{base}':revision,'{sha}':sha,'{repository}':project.repository}
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/API_KEY|TOKEN|SECRET|PASSWORD/i.test(name)))
      const output=execFileSync(process.execPath,[safePath(project.instructionsRoot,project.worktree.createScript),...project.worktree.args.map(value=>values[value] ?? value)],{cwd:project.repository,env,timeout:120_000,maxBuffer:2_000_000,stdio:['ignore','pipe','pipe']})
      try{preparation=JSON.parse(output.toString())}catch{}
    } else git(project.repository,['-c','core.hooksPath=/dev/null','worktree','add','-b',branch,'--',directory,sha])
    assert(common(directory) === common(project.repository), 'O wrapper criou um ambiente em outro repositório.')
    assert(git(directory,['symbolic-ref','--short','HEAD']) === branch && git(directory,['rev-parse','HEAD']) === sha, 'O wrapper não preservou a branch e o SHA apresentados.')
    writeFileSync(ownershipMarker(admin(directory)),JSON.stringify({projectId:project.id,workspaceId:key,path:directory}),{flag:'wx',mode:0o600})
    workspace.hooksAtSetup = hookEvidence(project.repository)
    workspace.readiness = 'ready'
    const environment = preparation?.environment || (['copied','reused'].includes(preparation?.envTest) ? 'prepared' : null)
    const dependenciesPrepared = ['installed','seeded','reused'].includes(preparation?.nodeModules)
    workspace.bootstrap = project.worktree.createScript && environment === 'prepared' && dependenciesPrepared ? 'wrapper_completed' : 'operator_pending'
    if(preparation)workspace.preparation={nodeModules:preparation.nodeModules||null,environment,envTest:preparation.envTest||null,codexContext:preparation.codexContext||null}
    workspace.context = { source:project.instructionsRoot, mode:'explicit_source' }
    return store.put('workspaces',workspace)
  } catch {
    // User-visible worktrees are never auto-removed after a partial bootstrap or task failure.
    workspace.readiness = 'needs_attention'; store.put('workspaces',workspace)
    throw new Error('Preparação da worktree incompleta em ' + directory + '. O ambiente foi preservado. Confira branch, arquivos e bootstrap antes de recuperar.')
  }
}

export function recoverProjectWorktree(store, input) {
  const workspace = store.get('workspaces', input.id), project = store.get('projects', workspace.projectId)
  assert(workspace.kind === 'project-worktree' && workspace.readiness === 'needs_attention' && input.note?.trim(), 'Confirme a preparação manual do ambiente pendente.')
  const path = safePath(project.repository, '.worktrees/' + workspace.slug)
  assert(realpathSync(path) === workspace.path && common(path) === common(project.repository), 'A worktree não corresponde ao projeto.')
  assert(git(path,['symbolic-ref','--short','HEAD']) === workspace.branch && git(path,['rev-parse','HEAD']) === workspace.base, 'A branch ou o SHA da worktree mudou.')
  assert(!git(path,['status','--porcelain']).trim(), 'Revise as alterações locais antes de recuperar o ambiente.')
  const marker = ownershipMarker(admin(path))
  if (!existsSync(marker)) writeFileSync(marker,JSON.stringify({projectId:project.id,workspaceId:workspace.id,path}),{flag:'wx',mode:0o600})
  assertProjectWorktree(store,project,workspace)
  workspace.readiness='ready';workspace.bootstrap='operator_confirmed';workspace.recovery={note:input.note,at:now()}
  return store.put('workspaces',workspace)
}
