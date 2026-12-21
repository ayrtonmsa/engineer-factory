import { isSkillStage, validateCustomActivities } from './custom-activities.mjs'
import { modelStages, validateServiceTier } from './model-policy.mjs'
import { skillPath as resolveSkillPath, skillRootPrefixes } from './skill-paths.mjs'
import { prTemplatePaths } from './pr-template.mjs'
import { hookPackage, hookPaths } from './agent-hooks.mjs'
import { reviewPolicy, reviewPolicyPath } from './project-pattern-review.mjs'
import { createProjectWorktree, assertProjectWorktree, ownershipMarker, currentWorkspace } from './project-worktrees.mjs'
import { tmpdir } from 'node:os'
import { closeSync, writeSync, openSync, unlinkSync, rmSync, existsSync, readdirSync, lstatSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, isAbsolute, posix, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { assert, git, gitRoot, digest, id, now, safePath, inside, readJson } from './files.mjs'

export const defaultInstructionPaths = ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md', '.codex/skills', '.claude/skills', '.agents/skills', '.gemini/skills', 'skills', 'docs/ARCHITECTURE.md', 'docs/CONVENTIONS.md', 'docs/TESTING.md', 'docs/API_CONTRACT.md']
export const defaultStageSkills = { 'commit-plan':'repo-commit',intake:'repo-feature-brainstorm', 'feature-decompose': 'repo-feature-decompose', 'feature-split-prs': 'repo-feature-split-prs', simplify: 'repo-simplify', understanding: 'repo-delivery-understanding', plan: 'repo-plan', execute: 'repo-execute', remediate: 'repo-execute', quality: 'repo-quality', review: 'repo-code-review', answer: 'repo-qna', 'draft-pr': 'repo-pr-write', openapi: 'repo-openapi-docs' }
const forbidden = /(^|\/)(node_modules|\.git|\.env[^/]*|\.npmrc|credentials|auth\.json|runs)(\/|$)/i

export const maxWorkspaceBranchLength = 150

export function instructionPathKey(project, path) {
  return project.instructionsRef ? posix.normalize(path) : path
}

export function matchesSelectedInstructionPath(project, pathKey, selectedKey) {
  const prefix = project.instructionsRef && selectedKey.endsWith('/') ? selectedKey : selectedKey + '/'
  return pathKey === selectedKey || pathKey.startsWith(prefix)
}

export function instructionRevision(project) {
  if(!project.instructionsRef)return null
  assert(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(project.instructionsRef)&&!project.instructionsRef.includes('..'),'Selecione uma branch de instruções válida.')
  return git(project.instructionsRoot,['rev-parse','--verify',project.instructionsRef+'^{commit}'])
}

// Use a finite input descriptor so synchronous batch reads always see EOF.
function readBlobs(root, entries, total) {
  const file = join(tmpdir(), 'factory-blobs-' + id())
  const fd = openSync(file, 'wx+', 0o600)
  try {
    unlinkSync(file)
    const input = Buffer.from(entries.map(entry => entry.sha + '\n').join(''))
    let written = 0
    while (written < input.length) written += writeSync(fd, input, written, input.length - written, written)
    return execFileSync('git', ['-C', root, 'cat-file', '--batch'], {
      stdio:[fd, 'pipe', 'pipe'], maxBuffer: total + entries.length * 96, timeout: 30_000,
    })
  } finally { closeSync(fd) }
}

// Pin the tree once and frame blobs by byte count, including empty files and trailing newlines.
function pinnedInstructions(project, revision) {
  const root = project.instructionsRoot
  const tree = git(root, ['ls-tree', '-rlz', revision, '--', ...project.instructionPaths])
  if (!tree) return []
  let total = 0
  const entries = tree.split('\0').filter(Boolean).map(row => {
    const tab = row.indexOf('\t')
    const path = row.slice(tab + 1)
    const [mode, type, sha, length] = row.slice(0, tab).split(/ +/)
    assert(tab > 0 && type === 'blob' && mode !== '120000' && !forbidden.test(path), 'Unsupported selected instruction path: ' + path)
    const size = Number(length)
    assert(Number.isSafeInteger(size) && size >= 0 && size < 1024 * 1024, 'Unsupported instruction file: ' + path)
    total += size
    assert(total <= 3 * 1024 * 1024, 'Instruction selection exceeds 3 MB.')
    return {path, sha, size}
  })
  const output = readBlobs(root, entries, total)
  const decoder = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true})
  let offset = 0
  const files = entries.map(({path, sha, size}) => {
    const end = output.indexOf(10, offset)
    assert(end >= offset && output.toString('utf8', offset, end) === sha + ' blob ' + size, 'Unexpected instruction blob: ' + path)
    const bytes = output.subarray(end + 1, end + 1 + size)
    offset = end + 2 + size
    assert(output[offset - 1] === 10 && !bytes.includes(0), 'Unsupported instruction file: ' + path)
    const content = decoder.decode(bytes)
    return {path, content, digest:digest(content)}
  })
  assert(offset === output.length, 'Unexpected trailing instruction data.')
  return files.sort((a,b) => a.path.localeCompare(b.path))
}

export function instructionFiles(project, revision = instructionRevision(project)) {
  if (project.instructionsRef) return pinnedInstructions(project, revision)
  const root = realpathSync(project.instructionsRoot)
  const files = new Map()
  const visit = name => {
    assert(!forbidden.test(name), 'Sensitive or generated instruction path is not allowed.')
    const path = safePath(root, name)
    if (!existsSync(path)) return
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const entry of readdirSync(path).sort()) visit(name + '/' + entry)
    } else {
      assert(stat.isFile() && stat.size < 1024 * 1024, 'Instruction file is unsupported or too large: ' + name)
      const content = readFileSync(path, 'utf8')
      assert(!content.includes('\0'), 'Binary instruction files are not supported.')
      files.set(name, content)
    }
  }
  project.instructionPaths.forEach(visit)
  const result = [...files].sort(([a], [b]) => a.localeCompare(b)).map(([path, content]) => ({ path, content, digest: digest(content) }))
  assert(result.reduce((size, file) => size + Buffer.byteLength(file.content), 0) <= 3 * 1024 * 1024, 'Instruction selection exceeds 3 MB. Narrow the project instruction paths.')
  return result
}

export function inspectProjectHooks(project, revision = instructionRevision(project)) {
  const files = instructionFiles({...project,instructionPaths:hookPaths}, revision)
  return hookPackage(files)
}

export function snapshot(project, allowEmpty = false) {
  const pinned = instructionRevision(project)
  const paths = [...new Set([...project.instructionPaths,reviewPolicyPath])]
  const files = instructionFiles({...project,instructionPaths:paths}, pinned)
  if (project.includeInstructionReferences) {
    // Only conventional guides named by the registered entry or selected skills.
    // Never follow arbitrary links, relative traversal, or a target checkout.
    const known = new Set(files.map(file=>file.path))
    let extraBytes=0, referencedCount=0
    // Iteration includes newly appended guides. Cycles terminate at known paths.
    for (const file of files) {
      if (file.path !== instructionPathKey(project, project.entryInstruction) && !file.path.endsWith('/SKILL.md') &&
          !/^(?:RTK\.md|(?:\.(?:codex|claude|agents|gemini)|docs)\/(?:policies\/)?[\w.-]+\.md)$/.test(file.path)) continue
      const refs=/(?:^|[\s`'"(])@?(?:\.\/)?(RTK\.md|(?:\.(?:codex|claude|agents|gemini)\/|docs\/)(?:(?:rules|RULES|COMMANDS|commands)|policies\/[a-zA-Z0-9][\w-]{0,99})\.md)(?=$|[\s`'"),.:;#])/gm
      for (const [,path] of file.content.matchAll(refs)) {
        if (known.has(path))continue
        assert(++referencedCount<=64,'Too many instruction references.')
        known.add(path)
        const regular = pinned
          ? /^100(?:644|755) blob /.test(git(project.instructionsRoot, ['ls-tree', pinned, '--', path]))
          : lstatSync(safePath(project.instructionsRoot, path), {throwIfNoEntry:false})?.isFile()
        if (!regular)continue
        const extra = instructionFiles({...project, instructionPaths:[path]}, pinned)
        assert(extra.length === 1 && extra[0].path === path, 'Expected one instruction guide.')
        extraBytes+=Buffer.byteLength(extra[0].content)
        assert(extraBytes<=3*1024*1024,'Instruction selection exceeds 3 MB.')
        files.push(extra[0])
      }
    }
    files.sort((a,b)=>a.path.localeCompare(b.path))
    assert(files.reduce((sum,file)=>sum+Buffer.byteLength(file.content),0)<=3*1024*1024,'Instruction selection exceeds 3 MB.')
  }
  const prTemplates = prTemplatePaths(project,pinned,files)
  const extraTemplates = prTemplates.filter(path=>!files.some(file=>file.path===path))
  if (extraTemplates.length) {
    // A declared template must identify a file, never recursively import a directory.
    const regularTemplates = extraTemplates.filter(path=>{
      if (pinned) {
        const entry=git(project.instructionsRoot,['ls-tree',pinned,'--',path])
        return /^100(?:644|755) blob /.test(entry)
      }
      return lstatSync(safePath(project.instructionsRoot,path),{throwIfNoEntry:false})?.isFile()
    })
    if (regularTemplates.length) files.push(...instructionFiles({...project,instructionPaths:regularTemplates},pinned))
    files.sort((a,b)=>a.path.localeCompare(b.path))
    assert(files.reduce((sum,file)=>sum+Buffer.byteLength(file.content),0)<=3*1024*1024,'Instruction selection exceeds 3 MB.')
  }
  const {verifier} = reviewPolicy(files)
  if (verifier && !files.some(file => file.path === verifier.path)) {
    files.push(...instructionFiles({...project,instructionPaths:[verifier.path]}, pinned))
    files.sort((a,b)=>a.path.localeCompare(b.path))
    assert(files.reduce((sum,file)=>sum+Buffer.byteLength(file.content),0)<=3*1024*1024,'Instruction selection exceeds 3 MB.')
  }
  if (!allowEmpty) {
    const hasInstruction = path => {
      const key = instructionPathKey(project, path)
      return files.some(file => file.path === key)
    }
    assert(hasInstruction(project.entryInstruction), 'Selected instruction entry is missing. Prepare the project first. No worktree fallback is permitted.')
    for (const path of project.requiredInstructionPaths || []) {
      assert(hasInstruction(path), 'Required selected-source instruction is missing: ' + path)
    }
  }
  let revision = null
  try { revision = pinned||git(project.instructionsRoot, ['rev-parse', 'HEAD']) } catch {}
  let agentHooks
  if (project.agentHookDigest) {
    agentHooks = inspectProjectHooks(project, pinned)
    assert(agentHooks?.digest === project.agentHookDigest, 'Project hooks changed. Review the new package before starting an activity.')
  }
  return { ...(prTemplates.length && {prTemplates}), ...(agentHooks && {agentHooks}), id: id(), at: now(), source: project.instructionsRoot, ref:project.instructionsRef||null, revision, instructionPaths: [...project.instructionPaths], digest: agentHooks ? digest([files,agentHooks.digest]) : digest(files), files }
}

export function checkoutReference(directory) {
  try {
    const rows = git(directory, ['status','--porcelain=v2','--branch','--no-ahead-behind','-z']).split('\0')
    const commit = rows.find(row => row.startsWith('# branch.oid '))?.slice(13)
    const branch = rows.find(row => row.startsWith('# branch.head '))?.slice(14)
    if (!commit || commit === '(initial)' || !branch) return null
    return { commit, branch: branch === '(detached)' ? null : branch, dirty: rows.some(row => row && !row.startsWith('# ')) }
  } catch { return null }
}

export function diagnose(project, files = instructionFiles(project)) {
  const manifestPath = join(project.repository, 'package.json')
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : {}
  const deps = { ...manifest.dependencies, ...manifest.devDependencies }
  const entryKey = instructionPathKey(project, project.entryInstruction)
  const hasInstructions = files.some(file => file.path === entryKey)
  const scripts = Object.entries(manifest.scripts ?? {}).map(([name, command]) => ({ name, command, executable: false,
    risk: /pkill|killall|rm\s+-|migrat|--fix|docker|deploy|push/i.test(command) ? 'requires_explicit_review' : 'not_authorized' }))
  return { projectId: project.id, at: now(), stack: { language: deps.typescript ? 'TypeScript' : manifestPath && existsSync(manifestPath) ? 'JavaScript' : 'detect_from_source', persistence: deps.prisma || deps['@prisma/client'] ? 'prisma' : deps.typeorm ? 'typeorm' : deps.sequelize ? 'sequelize' : 'unknown' },
    readiness: { discovery: true, planning: hasInstructions, implementation: hasInstructions, validation: 'external_evidence_required' },
    instructionFiles: files.map(({ path, digest }) => ({ path, digest })), scripts,
    gaps: hasInstructions ? [] : ['Selected instruction entry is missing: ' + project.entryInstruction],
    dirty: Boolean(git(project.repository, ['status', '--porcelain'])), revision: git(project.repository, ['rev-parse', 'HEAD']) }
}

export function expectedImplementationBranch({ baseBranch, hotfixBaseBranch }, profile) {
  if (profile === 'hotfix' && hotfixBaseBranch) return hotfixBaseBranch
  return baseBranch || 'develop'
}

export function projectBaseBranches(input, previous) {
  const baseBranch = input.baseBranch || previous?.baseBranch || 'develop'
  const hotfixBaseBranch = input.hotfixBaseBranch === undefined ? previous?.hotfixBaseBranch ?? null : input.hotfixBaseBranch
  const valid = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(value) && !value.includes('..')
  assert(valid(baseBranch), 'Invalid default base branch.')
  assert(hotfixBaseBranch === null || valid(hotfixBaseBranch), 'Invalid hotfix base branch.')
  if (input.hotfixBaseBranch !== undefined && hotfixBaseBranch !== null) {
    assert(hotfixBaseBranch.length <= 151, 'Invalid hotfix base branch.')
    try {
      git(input.repository || previous?.repository, ['check-ref-format', '--branch', hotfixBaseBranch])
    } catch {
      throw new Error('Invalid hotfix base branch.')
    }
  }
  return { baseBranch, hotfixBaseBranch }
}

function availableBranches(repository,refs) {
  return new Set(git(repository, ['for-each-ref', '--format=%(refname) %(objecttype) %(symref)', ...refs], {GIT_NO_LAZY_FETCH:'1'})
    .split('\n').map(row => row.split(' '))
    .filter(([name, type, symbolic]) => refs.includes(name) && type === 'commit' && !symbolic)
    .map(([name]) => name))
}

export function implementationRevision(repository, revision, expected) {
  assertLocalRevision(revision)
  if (revision !== expected || revision === 'HEAD') return revision
  const names = ['refs/heads/'+revision,'refs/remotes/origin/'+revision]
  const available = availableBranches(repository,names)
  return names.find(name => available.has(name)) || revision
}

export function guidedBaseBranch(repository, requested, previous) {
  const selected = requested || previous?.baseBranch
  const origin = 'refs/remotes/origin/'
  const local = 'refs/heads/'
  const conventional = ['main', 'master', 'develop']
  const environment = { GIT_NO_LAZY_FETCH: '1' }
  let target = ''
  if (!selected) {
    try {
      target = git(repository, ['symbolic-ref', '--quiet', '--no-recurse', origin + 'HEAD'], environment)
    } catch (error) {
      if (error.status !== 1) throw error
    }
  }
  const candidate = target.startsWith(origin) ? target.slice(origin.length) : ''
  const valid = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._/-]{0,150}$/.test(value) && !value.includes('..') && value !== 'HEAD'
  if (selected) assert(valid(selected), 'Invalid default base branch.')
  const refs = selected ? [local + selected, origin + selected] : conventional.map(name => local + name)
  if (valid(candidate)) refs.push(target)
  const commits = availableBranches(repository,refs)
  if (selected) {
    assert(commits.has(local + selected) || commits.has(origin + selected), 'The selected base branch is unavailable locally.')
    return selected
  }
  if (valid(candidate) && commits.has(target)) return candidate
  const matches = conventional.filter(name => commits.has(local + name))
  assert(matches.length === 1, 'Choose a base branch explicitly.')
  return matches[0]
}

function assertLocalRevision(revision) {
  assert(typeof revision === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,150}$/.test(revision), 'Select a local revision.')
}

export function revisionCommit(repository, revision) {
  assertLocalRevision(revision)
  return git(repository, ['rev-parse', '--verify', revision + '^{commit}'], {GIT_NO_LAZY_FETCH:'1'})
}

export function projectInstructionSelection(input, previous, instructionsRoot) {
  const instructionPaths = input.instructionPaths ?? previous?.instructionPaths ?? defaultInstructionPaths
  const entryInstruction = input.entryInstruction || previous?.entryInstruction || 'AGENTS.md'
  const requiredInstructionPaths = input.requiredInstructionPaths ?? previous?.requiredInstructionPaths ?? [entryInstruction]
  assert(Array.isArray(instructionPaths) && instructionPaths.length > 0 && instructionPaths.length < 100, 'Select instruction paths.')
  assert(Array.isArray(requiredInstructionPaths), 'Required instruction paths must be an array.')
  for (const path of [...instructionPaths, entryInstruction, ...requiredInstructionPaths]) {
    if (input.instructionsRef) {
      assert(typeof path === 'string' && path.length > 0 && !isAbsolute(path) && !path.includes('\\') && !path.includes('\0'), 'Invalid relative path.')
      const target = resolve(instructionsRoot, path)
      assert(target !== instructionsRoot && inside(instructionsRoot, target), 'Path escapes its owner.')
    } else {
      safePath(instructionsRoot, path)
    }
  }
  const selectedPaths = instructionPaths.map(path => instructionPathKey(input, path))
  const requiredPaths = new Set([entryInstruction, ...requiredInstructionPaths])
  for (const path of requiredPaths) {
    const key = instructionPathKey(input, path)
    assert(selectedPaths.some(selected => matchesSelectedInstructionPath(input, key, selected)),
      'Include the required file in the instruction selection: ' + path)
  }
  return { instructionPaths, entryInstruction, requiredInstructionPaths }
}

export function stageModelSettings(input, previous) {
  const inherited = input === undefined
  const stages = (inherited ? previous?.stageModels : input) ?? {}
  assert(stages && typeof stages === 'object' && !Array.isArray(stages), 'Invalid per-stage model configuration.')
  return Object.fromEntries(Object.entries(stages).map(([stage, value]) => {
    assert((modelStages.includes(stage) || isSkillStage(stage)) && value && typeof value === 'object' && !Array.isArray(value),
      'Invalid per-stage model configuration.')
    const { serviceTier, ...settings } = value
    const hasTier = (!inherited || previous?.stageServiceTierConfigured === true) && Object.hasOwn(value, 'serviceTier')
    if (hasTier) validateServiceTier(serviceTier)
    assert((settings.model !== undefined || settings.reasoning !== undefined || hasTier) &&
      (settings.model === undefined || typeof settings.model === 'string' && /^[a-zA-Z0-9._:/-]{1,100}$/.test(settings.model)) &&
      (settings.reasoning === undefined || ['low','medium','high','xhigh'].includes(settings.reasoning)),
    'Invalid per-stage model configuration.')
    return [stage, hasTier ? value : settings]
  }))
}

export class Projects {
  constructor(store) { this.store = store; for (const workspace of store.list('workspaces')) if (workspace.kind === 'project-worktree' && workspace.readiness === 'preparing') store.put('workspaces', {...workspace, readiness:'needs_attention'}) }
  save(input) {
    const repository = gitRoot(input.repository)
    assert(isAbsolute(input.instructionsRoot), 'Instruction source must be an absolute directory.')
    const instructionsRoot = realpathSync(input.instructionsRoot)
    const previous = input.id ? this.store.get('projects', input.id) : null
    const { instructionPaths, entryInstruction, requiredInstructionPaths } = projectInstructionSelection(input, previous, instructionsRoot)
    const selectedFiles=input.instructionsRef?instructionFiles({instructionsRoot,instructionsRef:input.instructionsRef,instructionPaths}):null
    const selectedPaths = selectedFiles && new Set(selectedFiles.map(file => file.path))
    const skills = input.skills ?? Object.fromEntries(Object.entries(defaultStageSkills).filter(([, name]) => selectedPaths?selectedPaths.has(resolveSkillPath(selectedPaths,name)):skillRootPrefixes.some(prefix=>existsSync(safePath(instructionsRoot, prefix+name+'/SKILL.md')))))
    assert(skills && typeof skills === 'object' && !Array.isArray(skills), 'Skill bindings must be an object.')
    for (const [stage, name] of Object.entries(skills)) {
      assert(['commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','remediate','quality','review','answer','propose','openapi','draft-pr','simplify','understanding'].includes(stage) && typeof name === 'string', 'Invalid project skill binding.')
      if (name.includes('/')) { safePath(instructionsRoot, name); assert(name.endsWith('/SKILL.md'), 'Select a SKILL.md file.') }
      else assert(/^[a-z][a-z0-9-]+$/.test(name), 'Invalid project skill name.')
    }
    const stageModels = stageModelSettings(input.stageModels, previous)
    const project = { id: input.id || id(), name: String(input.name || repository.split('/').at(-1)).slice(0, 100), repository, instructionsRoot, instructionPaths, requiredInstructionPaths, entryInstruction,
      skills, instructionsRef:input.instructionsRef||null, stageModels, riskModel: input.riskModel || '', model: String(input.model || ''), reasoning: input.reasoning ?? (input.id ? previous.reasoning || 'medium' : 'auto'), createdAt: previous?.createdAt ?? now(), contractVersion: 1 }
    if (Object.values(stageModels).some(value => Object.hasOwn(value, 'serviceTier'))) project.stageServiceTierConfigured = true
    if(previous?.conductMode && (input.autoConduct===undefined || input.autoConduct===previous.autoConduct)) project.conductMode=previous.conductMode
    else if(input.autoConduct!==undefined) project.conductMode=input.autoConduct?'automatic':'manual'
    project.autoConduct = input.autoConduct ?? (input.id ? previous.autoConduct ?? false : false)
    assert(typeof project.autoConduct === 'boolean', 'Invalid automatic activity setting.')
    project.automaticRouting = input.automaticRouting ?? (input.id ? previous.automaticRouting ?? false : !input.model)
    assert(typeof project.automaticRouting === 'boolean', 'Invalid automatic model routing.')
    project.customActivities = input.customActivities !== undefined ? validateCustomActivities(input.customActivities) : (previous?.customActivities || [])
    if (previous?.testRecipes && input.testRecipes === undefined) {
      project.testRecipes = previous.testRecipes
      project.testRecipesDigest = previous.testRecipesDigest ?? null
    }
    Object.assign(project, projectBaseBranches(input, previous))
    assert(!project.riskModel || /^[a-zA-Z0-9._-]{1,100}$/.test(project.riskModel), 'Invalid protected-stage model.')
    assert(['auto', 'low', 'medium', 'high', 'xhigh'].includes(project.reasoning), 'Unknown reasoning effort.')
    if (previous) {
      if (previous.repository === repository && previous.instructionsRoot === instructionsRoot && previous.instructionsRef === project.instructionsRef && previous.agentHookDigest) project.agentHookDigest = previous.agentHookDigest
      if (Object.hasOwn(previous, 'worktree')) project.worktree = previous.worktree
    }
    return this.store.put('projects', project)
  }
  workspace(projectId, revision, sourceRepository = null, branchName = null, isolatedClone = false) {
    const project = this.store.get('projects', projectId)
    assertLocalRevision(revision)
    if (branchName && !(project.worktree && /^review\/PR-[0-9]+-[a-f0-9]{8}$/.test(branchName))) {
      assert(branchName.length <= maxWorkspaceBranchLength && /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branchName) && !branchName.includes('..'), 'Invalid branch name.')
      git(project.repository,['check-ref-format','--branch',branchName])
      assert(!this.store.list('workspaces').some(item => item.projectId === projectId && item.branch === branchName && (item.readiness === 'needs_attention' || currentWorkspace(item))), 'Já existe um ambiente para esta branch. Selecione o ambiente existente.')
      for (const ref of ['refs/heads/' + branchName, 'refs/remotes/origin/' + branchName]) {
        assert(!git(project.repository, ['for-each-ref', '--format=%(refname)', ref]).trim(), 'Esta branch já existe no repositório. Selecione um ambiente existente ou outra atividade.')
      }
    }
    if (project.worktree && !isolatedClone) return createProjectWorktree(this.store, project, revision, sourceRepository, branchName)
    const source = sourceRepository || project.repository
    const sha = git(source, ['rev-parse', '--verify', revision + '^{commit}'])
    const key = id()
    const directory = join(this.store.root, 'workspaces', key)
    mkdirSync(join(this.store.root, 'workspaces'), { recursive: true, mode: 0o700 })
    try {
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', 'clone', isolatedClone ? '--local' : '--no-hardlinks', '--no-checkout', '--', source, directory], { timeout: 120_000, maxBuffer: 1024 * 1024 })
    git(directory, ['-c', 'core.hooksPath=/dev/null', 'checkout', ...(branchName ? ['-b', branchName] : ['--detach']), sha])
    git(directory, ['remote', 'remove', 'origin'])
    writeFileSync(ownershipMarker(join(directory, '.git')), project.id + '\n', { flag: 'wx', mode: 0o600 })
    return this.store.put('workspaces', { id: key, projectId, path: realpathSync(directory), base: sha, revision, branch: branchName, createdAt: now() })
    } catch (error) {
      // This fresh random destination belongs only to this synchronous attempt.
      rmSync(directory, { recursive: true, force: true })
      rmSync(this.store.path('workspaces', key), { force: true })
      throw error
    }
  }
  discardNewWorkspace(workspace) {
    const owned = this.assertWorkspace(workspace.projectId, workspace.id)
    assert(owned.path === workspace.path && !this.store.list('tasks').some(task => task.workspaceId === owned.id), 'Workspace is in use.')
    if (owned.kind === 'project-worktree') return // Preserve editor-visible work after task persistence failures.
    rmSync(owned.path, { recursive: true })
    rmSync(this.store.path('workspaces', owned.id))
  }
  assertWorkspace(projectId, workspaceId) {
    const workspace = this.store.get('workspaces', workspaceId)
    assert(workspace.projectId === projectId, 'Workspace belongs to another project.')
    if (workspace.kind === 'project-worktree') {
      assert(workspace.readiness === 'ready', 'A worktree precisa de preparação ou recuperação manual.')
      return assertProjectWorktree(this.store, this.store.get('projects', projectId), workspace)
    }
    const base = realpathSync(join(this.store.root, 'workspaces'))
    assert(inside(base, realpathSync(workspace.path)), 'Workspace owner changed.')
    assert(readFileSync(ownershipMarker(join(workspace.path, '.git')), 'utf8').trim() === projectId, 'Missing workspace ownership marker.')
    return workspace
  }
}
