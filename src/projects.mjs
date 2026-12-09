import { isSkillStage, validateCustomActivities } from './custom-activities.mjs'
import { skillPath as resolveSkillPath, skillRootPrefixes } from './skill-paths.mjs'
import { prTemplatePaths } from './pr-template.mjs'
import { hookPackage, hookPaths } from './agent-hooks.mjs'
import { reviewPolicy, reviewPolicyPath } from './project-pattern-review.mjs'
import { createProjectWorktree, assertProjectWorktree, ownershipMarker } from './project-worktrees.mjs'
import { rmSync, existsSync, readdirSync, lstatSync, readFileSync, realpathSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { execFileSync } from 'node:child_process'
import { assert, git, gitRoot, digest, id, now, safePath, inside, readJson } from './files.mjs'

export const defaultInstructionPaths = ['AGENTS.md', 'RTK.md', '.codex/skill-catalog.json', '.codex/engineer-loop/src/skill-catalog.mts', '.codex/rules.md', '.codex/COMMANDS.md', '.codex/agents', '.codex/policies', '.codex/skills', '.claude/skills', '.agents/skills', '.gemini/skills', 'skills', 'docs/RULES_SUMMARY.md', 'docs/ARCHITECTURE.md', 'docs/CONVENTIONS.md', 'docs/TESTING.md', 'docs/TOUR.md', 'docs/API_CONTRACT.md']
export const defaultStageSkills = { 'commit-plan':'repo-commit',intake:'repo-feature-brainstorm', 'feature-decompose': 'repo-feature-decompose', 'feature-split-prs': 'repo-feature-split-prs', simplify: 'repo-simplify', understanding: 'repo-delivery-understanding', plan: 'repo-plan', execute: 'repo-execute', remediate: 'repo-execute', quality: 'repo-quality', review: 'repo-code-review', answer: 'repo-qna', 'draft-pr': 'repo-pr-write', openapi: 'repo-openapi-docs' }
const forbidden = /(^|\/)(node_modules|\.git|\.env[^/]*|\.npmrc|credentials|auth\.json|runs)(\/|$)/i

export function instructionRevision(project) {
  if(!project.instructionsRef)return null
  assert(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(project.instructionsRef)&&!project.instructionsRef.includes('..'),'Selecione uma branch de instruções válida.')
  return git(project.instructionsRoot,['rev-parse','--verify',project.instructionsRef+'^{commit}'])
}

export function instructionFiles(project, revision = instructionRevision(project)) {
  if(project.instructionsRef){
    const files=[]
    const entries=git(project.instructionsRoot,['ls-tree','-r','-z',revision,'--',...project.instructionPaths]).split('\0').filter(Boolean)
    for(const entry of entries){const [metadata,path]=entry.split('\t'),[mode,type,sha]=metadata.split(' ');assert(type==='blob'&&mode!=='120000'&&!forbidden.test(path),'Unsupported selected instruction path: '+path);const bytes=execFileSync('git',['-C',project.instructionsRoot,'cat-file','blob',sha],{maxBuffer:1024*1024,stdio:['ignore','pipe','pipe']});assert(bytes.length<1024*1024&&!bytes.includes(0),'Unsupported instruction file: '+path);const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);files.push({path,content,digest:digest(content)})}
    assert(files.reduce((sum,file)=>sum+Buffer.byteLength(file.content),0)<=3*1024*1024,'Instruction selection exceeds 3 MB.');return files.sort((a,b)=>a.path.localeCompare(b.path))
  }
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
  assert(allowEmpty || files.some(file => file.path === project.entryInstruction), 'Selected instruction entry is missing. Prepare the project first. No worktree fallback is permitted.')
  if (!allowEmpty) for (const path of project.requiredInstructionPaths || []) assert(files.some(file => file.path === path), 'Required selected-source instruction is missing: ' + path)
  let revision = null
  try { revision = pinned||git(project.instructionsRoot, ['rev-parse', 'HEAD']) } catch {}
  let agentHooks
  if (project.agentHookDigest) {
    agentHooks = inspectProjectHooks(project, pinned)
    assert(agentHooks?.digest === project.agentHookDigest, 'Project hooks changed. Review the new package before starting an activity.')
  }
  return { ...(prTemplates.length && {prTemplates}), ...(agentHooks && {agentHooks}), id: id(), at: now(), source: project.instructionsRoot, ref:project.instructionsRef||null, revision, digest: agentHooks ? digest([files,agentHooks.digest]) : digest(files), files }
}

export function checkoutReference(directory) {
  try {
    const commit = git(directory, ['rev-parse', 'HEAD'])
    const branch = git(directory, ['rev-parse', '--abbrev-ref', 'HEAD'])
    return { commit, branch: branch === 'HEAD' ? null : branch, dirty: Boolean(git(directory, ['status', '--porcelain'])) }
  } catch { return null }
}

export function diagnose(project, files = instructionFiles(project)) {
  const manifestPath = join(project.repository, 'package.json')
  const manifest = existsSync(manifestPath) ? readJson(manifestPath) : {}
  const deps = { ...manifest.dependencies, ...manifest.devDependencies }
  const hasInstructions = files.some(file => file.path === project.entryInstruction)
  const scripts = Object.entries(manifest.scripts ?? {}).map(([name, command]) => ({ name, command, executable: false,
    risk: /pkill|killall|rm\s+-|migrat|--fix|docker|deploy|push/i.test(command) ? 'requires_explicit_review' : 'not_authorized' }))
  return { projectId: project.id, at: now(), stack: { language: deps.typescript ? 'TypeScript' : manifestPath && existsSync(manifestPath) ? 'JavaScript' : 'detect_from_source', persistence: deps.prisma || deps['@prisma/client'] ? 'prisma' : deps.typeorm ? 'typeorm' : deps.sequelize ? 'sequelize' : 'unknown' },
    readiness: { discovery: true, planning: hasInstructions, implementation: hasInstructions, validation: 'external_evidence_required' },
    instructionFiles: files.map(({ path, digest }) => ({ path, digest })), scripts,
    gaps: hasInstructions ? [] : ['Selected instruction entry is missing: ' + project.entryInstruction],
    dirty: Boolean(git(project.repository, ['status', '--porcelain'])), revision: git(project.repository, ['rev-parse', 'HEAD']) }
}

export class Projects {
  constructor(store) { this.store = store; for (const workspace of store.list('workspaces')) if (workspace.kind === 'project-worktree' && workspace.readiness === 'preparing') store.put('workspaces', {...workspace, readiness:'needs_attention'}) }
  save(input) {
    const repository = gitRoot(input.repository)
    assert(isAbsolute(input.instructionsRoot), 'Instruction source must be an absolute directory.')
    const instructionsRoot = realpathSync(input.instructionsRoot)
    const instructionPaths = input.instructionPaths ?? defaultInstructionPaths
    assert(Array.isArray(instructionPaths) && instructionPaths.length > 0 && instructionPaths.length < 100, 'Select instruction paths.')
    instructionPaths.forEach(path => safePath(instructionsRoot, path))
    const entryInstruction = input.entryInstruction || 'AGENTS.md'
    safePath(instructionsRoot, entryInstruction)
    const selectedFiles=input.instructionsRef?instructionFiles({instructionsRoot,instructionsRef:input.instructionsRef,instructionPaths}):null
    const requiredInstructionPaths = input.requiredInstructionPaths ?? [...new Set([entryInstruction, ...instructionPaths.filter(name => selectedFiles?selectedFiles.some(file=>file.path===name):existsSync(safePath(instructionsRoot, name)) && lstatSync(safePath(instructionsRoot, name)).isFile())])]
    assert(Array.isArray(requiredInstructionPaths), 'Required instruction paths must be an array.')
    requiredInstructionPaths.forEach(path => safePath(instructionsRoot, path))
    const skills = input.skills ?? Object.fromEntries(Object.entries(defaultStageSkills).filter(([, name]) => selectedFiles?selectedFiles.some(file=>file.path===resolveSkillPath(selectedFiles,name)):skillRootPrefixes.some(prefix=>existsSync(safePath(instructionsRoot, prefix+name+'/SKILL.md')))))
    assert(skills && typeof skills === 'object' && !Array.isArray(skills), 'Skill bindings must be an object.')
    for (const [stage, name] of Object.entries(skills)) {
      assert(['commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','remediate','quality','review','answer','propose','openapi','draft-pr','simplify','understanding'].includes(stage) && typeof name === 'string', 'Invalid project skill binding.')
      if (name.includes('/')) { safePath(instructionsRoot, name); assert(name.endsWith('/SKILL.md'), 'Select a SKILL.md file.') }
      else assert(/^[a-z][a-z0-9-]+$/.test(name), 'Invalid project skill name.')
    }
    const project = { id: input.id || id(), name: String(input.name || repository.split('/').at(-1)).slice(0, 100), repository, instructionsRoot, instructionPaths, requiredInstructionPaths, entryInstruction,
      skills, instructionsRef:input.instructionsRef||null, baseBranch: input.baseBranch || 'develop', stageModels: input.stageModels || {}, riskModel: input.riskModel || '', model: String(input.model || ''), reasoning: input.reasoning ?? (input.id ? this.store.get('projects', input.id).reasoning || 'medium' : 'auto'), createdAt: now(), contractVersion: 1 }
    project.autoConduct = input.autoConduct ?? (input.id ? this.store.get('projects', input.id).autoConduct ?? false : false)
    assert(typeof project.autoConduct === 'boolean', 'Invalid automatic activity setting.')
    project.automaticRouting = input.automaticRouting ?? (input.id ? this.store.get('projects', input.id).automaticRouting ?? false : !input.model)
    assert(typeof project.automaticRouting === 'boolean', 'Invalid automatic model routing.')
    for (const [stage, value] of Object.entries(project.stageModels)) {
      assert((['backlog-triage','commit-plan','intake','feature-decompose','feature-split-prs','plan','execute','quality','review','remediate','test-triage','answer','propose','openapi','documentation','documentation-check','draft-pr','simplify','understanding'].includes(stage) || isSkillStage(stage)) && value && (value.model !== undefined || value.reasoning !== undefined) && (value.model === undefined || typeof value.model === 'string' && /^[a-zA-Z0-9._:/-]{1,100}$/.test(value.model)) && (value.reasoning === undefined || ['low','medium','high','xhigh'].includes(value.reasoning)), 'Invalid per-stage model configuration.')
    }
    const previous = input.id ? this.store.get('projects', input.id) : null
    project.customActivities = input.customActivities !== undefined ? validateCustomActivities(input.customActivities) : (previous?.customActivities || [])
    if (previous?.testRecipes && input.testRecipes === undefined) project.testRecipes = previous.testRecipes
    assert(/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(project.baseBranch) && !project.baseBranch.includes('..'), 'Invalid default base branch.')
    assert(!project.riskModel || /^[a-zA-Z0-9._-]{1,100}$/.test(project.riskModel), 'Invalid protected-stage model.')
    assert(['auto', 'low', 'medium', 'high', 'xhigh'].includes(project.reasoning), 'Unknown reasoning effort.')
    if (previous) {
      if (previous.repository === repository && previous.instructionsRoot === instructionsRoot && previous.instructionsRef === project.instructionsRef && previous.agentHookDigest) project.agentHookDigest = previous.agentHookDigest
      project.worktree = previous.worktree
    }
    return this.store.put('projects', project)
  }
  workspace(projectId, revision, sourceRepository = null, branchName = null, isolatedClone = false) {
    const project = this.store.get('projects', projectId)
    assert(typeof revision === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,150}$/.test(revision), 'Select a local revision.')
    if (branchName && !(project.worktree && /^review\/PR-[0-9]+-[a-f0-9]{8}$/.test(branchName))) {
      assert(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,149}$/.test(branchName)&&!branchName.includes('..'),'Invalid branch name.');git(project.repository,['check-ref-format','--branch',branchName])
      assert(!this.store.list('workspaces').some(item => item.projectId === projectId && item.branch === branchName), 'Já existe um ambiente para esta branch. Selecione o ambiente existente.')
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
