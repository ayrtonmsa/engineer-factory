import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, openSync, readSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { assert, digest, inside, now, readJson, safePath, workspaceDigest, writeJson } from './files.mjs'
import { acquireProcessLock } from './process-lock.mjs'
import { compareDependencies, lintPreflight, parsePackageManifest, pnpmWorkspaceRoot, resolveValidationExecutable, resolveWorkspaceModulePath, validationSystem, workspaceModules } from './lint-preflight.mjs'
import { probeWorkspaceLint } from './activity-lint.mjs'
import { focusedTestRecipeDigest, focusedTestTool, mergeOnlyRecipe, probeFocusedSandbox, recipeModes as modes, sandboxedRecipe } from './focused-tests.mjs'

const exec = promisify(execFile)
const cacheName = 'validation-dependencies'
const installTimeout = 300_000
const managerVersionPattern = /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/
const runtime = [process.platform,process.arch,process.version,process.versions.modules]

function physicalPath(path) {
  try { return realpathSync(path) }
  catch (error) {
    if (error.code !== 'ENOENT' || lstatSync(path,{throwIfNoEntry:false})) throw error
    return join(physicalPath(dirname(path)),basename(path))
  }
}

const managerMount = '/factory-manager'

function managerSandbox(environment, staging, distribution) {
  const { dirs } = validationSystem()
  const systemFiles = ['/etc/resolv.conf','/etc/hosts','/etc/nsswitch.conf','/etc/ssl/certs'].filter(existsSync)
  return ['--die-with-parent','--unshare-all',...(staging ? ['--share-net'] : []),'--new-session','--clearenv',
    '--dev','/dev','--proc','/proc','--tmpfs','/tmp',
    ...[...dirs,...systemFiles].flatMap(path=>['--ro-bind',path,path]),
    ...(distribution ? ['--ro-bind',distribution,managerMount] : []),
    ...(staging ? ['--bind',staging,'/install'] : []),
    ...Object.entries(environment).flatMap(([key,value])=>['--setenv',key,value]),
    '--chdir',staging ? '/install' : '/tmp','--']
}

function corepackDistribution(name, version, home) {
  if (!['pnpm','yarn'].includes(name) || !managerVersionPattern.test(version || '') || !isAbsolute(home)) return null
  try {
    const distribution = safePath(home,join('v1',name,version))
    if (!lstatSync(distribution).isDirectory()) return null
    const receipt = safePath(distribution,'.corepack')
    if (!lstatSync(receipt).isFile()) return null
    const bytes = readFileSync(receipt)
    const {locator,bin} = JSON.parse(bytes)
    if (locator?.name !== name || locator.reference?.split('+')[0] !== version) return null
    // Modern Yarn is stored as a single yarn.js file. Tarball distributions record their launcher path.
    const entry = Array.isArray(bin) ? (name === 'yarn' && bin.includes(name) ? 'yarn.js' : null) : bin?.[name]
    if (typeof entry !== 'string') return null
    const launcher = safePath(distribution,entry)
    if (!lstatSync(launcher).isFile()) return null
    return {distribution,launcherArgs:[join(managerMount,relative(distribution,launcher))],
      fingerprint:digest([distribution,digest(bytes),digest(readFileSync(launcher))])}
  } catch { return null }
}

function matchesManagerVersion(name, requested, observed) {
  if (typeof observed !== 'string' || !managerVersionPattern.test(observed)) return false
  if (!requested) return true
  if (name !== 'npm' || !/^(0|[1-9]\d*)$/.test(requested)) return requested === observed
  const stable = /^(0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.exec(observed)
  return stable?.[1] === requested
}

// Prefer the running Node installation, then fixed system layouts. Never search
// the project, an ambient PATH or a package-manager download cache for npm.
// Only inspect canonical, owner-controlled NVM prefixes under the local home.
export function nvmPrefixes(home = homedir()) {
  const root = join(home,'.nvm/versions/node')
  const owned = path => {
    const stat = lstatSync(path)
    return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o002)
  }
  try {
    if (realpathSync(root) !== root || (lstatSync(home).mode & 0o027) || ![home,join(home,'.nvm'),dirname(root),root].every(owned)) return []
    return readdirSync(root).filter(v=>/^v\d+\.\d+\.\d+$/.test(v))
      .sort((a,b)=>b.localeCompare(a,'en',{numeric:true})).map(v=>join(root,v))
      .filter(prefix=>owned(prefix)).slice(0,32)
  } catch { return [] }
}
function npmLocations() {
  const prefix = dirname(dirname(realpathSync(process.execPath)))
  return [...new Set([prefix,'/usr/local','/usr'])].map(root=>[root,'lib/node_modules/npm'])
    .concat([['/usr','share/nodejs/npm']],nvmPrefixes().filter(root=>root!==prefix).map(root=>[root,'lib/node_modules/npm']))
}

function npmDistribution(root, layout, requested) {
  const entry = 'bin/npm-cli.js'
  if (!isAbsolute(root) || realpathSync(root) !== root) return null
  const distribution = safePath(root,layout)
  if (!lstatSync(distribution).isDirectory()) return null
  const launcher = safePath(distribution,entry)
  const manifest = safePath(distribution,'package.json')
  if (!lstatSync(launcher).isFile() || !lstatSync(manifest).isFile()) return null
  if (realpathSync(join(root,'bin/npm')) !== launcher) return null
  const pkg = readJson(manifest)
  if (pkg.name !== 'npm' || ![entry,'./'+entry].includes(pkg.bin?.npm) ||
      !matchesManagerVersion('npm',requested,pkg.version)) return null
  const fingerprint = artifactTreeDigest(distribution,[distribution],null,true)
  return {distribution,launcherArgs:[join(managerMount,entry)],fingerprint,version:pkg.version}
}

async function npmIdentity(requested, signal, locations, probeVersion) {
  const executable = realpathSync(process.execPath)
  for (const [root,layout] of locations) {
    signal?.throwIfAborted()
    try {
      const candidate = npmDistribution(root,layout,requested)
      if (!candidate) continue
      const {distribution,launcherArgs,fingerprint,version} = candidate
      const {stdout} = await probeVersion(executable,launcherArgs,distribution)
      signal?.throwIfAborted()
      if (stdout.trim() !== version) continue
      // Reject changes during the probe as well as changes between approvals.
      if (npmDistribution(root,layout,requested)?.fingerprint !== fingerprint) continue
      return {executable,...candidate}
    } catch (error) {
      if (signal?.aborted) throw error
      // An absent or unverifiable installation cannot authorize another path.
    }
  }
  throw new Error('Cannot verify a matching local npm installation. Check the declared version and Bubblewrap.')
}

export async function managerIdentity(name, signal, requestedVersion, {
  corepackHome = process.env.COREPACK_HOME ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(),'.cache'),'node','corepack'),
  probe = exec,
  npmRoots,
} = {}) {
  const { path } = validationSystem()
  const env = { PATH:path.join(':'), HOME:'/tmp', COREPACK_ENABLE_NETWORK:'0', COREPACK_ENABLE_AUTO_PIN:'0', COREPACK_DEFAULT_TO_LATEST:'0' }
  const probeVersion = (executable,launcherArgs,distribution) =>
    probe('bwrap',[...managerSandbox(env,null,distribution),executable,...launcherArgs,'--version'],
      {signal,timeout:10_000,maxBuffer:4096})
  if (name === 'npm') return npmIdentity(requestedVersion,signal,npmRoots ?? npmLocations(),probeVersion)
  const cached = corepackDistribution(name,requestedVersion,corepackHome)
  const tool = cached ? null : resolveValidationExecutable('/tmp',name,{path})
  assert(cached || tool.command,'Install the matching package manager on the Factory host.')
  try {
    const executable = cached ? realpathSync(process.execPath) : tool.command
    const launcherArgs = cached?.launcherArgs || []
    const { stdout } = await probeVersion(executable,launcherArgs,cached?.distribution)
    const fingerprint = cached?.fingerprint ?? digest([tool.fingerprint,digest(readFileSync(tool.physical))])
    return { executable, launcherArgs, distribution:cached?.distribution, fingerprint, version:stdout.trim() }
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('Cannot verify the package manager version. Check Bubblewrap and the locally installed executable.')
  }
}

async function runManager({ executable,launcherArgs = [],distribution,args,env,staging,signal }) {
  await exec('bwrap',[...managerSandbox(env,staging,distribution),executable,...launcherArgs,...args],{signal,timeout:installTimeout,killSignal:'SIGKILL',maxBuffer:256*1024})
}

function installPolicy(managerName, modernYarn) {
  const args = managerName === 'npm' ? ['ci','--ignore-scripts','--no-audit','--no-fund']
    : managerName === 'pnpm' ? ['install','--frozen-lockfile','--ignore-scripts','--store-dir','/install/.cache/pnpm','--config.enable-global-virtual-store=false']
    : modernYarn ? ['install','--immutable','--mode=skip-build'] : ['install','--frozen-lockfile','--ignore-scripts']
  const env = {
    PATH:validationSystem().path.join(':'), HOME:'/install/.home', TMPDIR:'/tmp', CI:'true',
    XDG_CACHE_HOME:'/install/.cache', XDG_CONFIG_HOME:'/install/.home', XDG_DATA_HOME:'/install/.home',
    COREPACK_ENABLE_NETWORK:'0', COREPACK_ENABLE_AUTO_PIN:'0',
    npm_config_userconfig:'/dev/null', npm_config_globalconfig:'/install/.home/empty-global.npmrc', npm_config_cache:'/install/.cache/npm', npm_config_ignore_scripts:'true',
    YARN_CACHE_FOLDER:'/install/.cache/yarn', YARN_ENABLE_GLOBAL_CACHE:'false', YARN_ENABLE_SCRIPTS:'false', YARN_ENABLE_TELEMETRY:'false',
    ...(modernYarn ? {YARN_NODE_LINKER:'node-modules'} : {}),
  }
  return {args,env,scripts:'disabled',timeoutMs:installTimeout}
}

// pnpm records workspace links as dependency versions relative to each importer.
// Exempt only generated importer entries whose destinations will be staged.
function pnpmInputsWithoutWorkspaceLinks(text, cwd, members) {
  const staged = new Set(members.map(member=>resolve(cwd,member)))
  let inImporters = false
  let importer = null
  let inDependencies = false
  let dependency = false
  return text.split('\n').map(line=>{
    if (!line.trim() || /^\s*#/.test(line)) return line
    if (/^\S/.test(line)) {
      inImporters = /^importers:\s*$/.test(line)
      importer = null
      return line
    }
    if (!inImporters) return line
    if (/^  \S/.test(line)) {
      const key = /^  (.+):\s*$/.exec(line)?.[1]
      importer = key?.replace(/^(['"])(.*)\1$/, '$2')
      inDependencies = false
      dependency = false
    } else if (/^    \S/.test(line)) {
      inDependencies = /^    (?:dependencies|devDependencies|optionalDependencies):\s*$/.test(line)
      dependency = false
    } else if (/^      \S/.test(line)) {
      dependency = /^      .+:\s*$/.test(line)
    }
    if (!members.includes(importer) || !inDependencies || !dependency) return line
    const version = /^        version: +(?:(['"])link:([^'"]+)\1|link:([^\s'"#]+))\s*$/.exec(line)
    const link = version?.[2] ?? version?.[3]
    if (!link || isAbsolute(link) || link.includes('\\')) return line
    const from = resolve(cwd,importer)
    const destination = resolve(from,link)
    if (!staged.has(destination) || (relative(from,destination) || '.') !== link.replace(/^\.\//,'')) return line
    return ''
  }).join('\n')
}

function assertInstallInputs(cwd, target) {
  assert(target.lock && (!target.packageManagerDeclared || target.lock.version), 'Select one supported lockfile and a matching packageManager version.')
  for (const member of target.members) {
    for (const name of ['.npmrc','.yarnrc','.yarnrc.yml','.yarn','.pnpmfile.cjs','pnpmfile.cjs','.pnpmfile.js','patches']) {
      const input = join(member,name)
      try {
        const path = join(cwd,input)
        const stat = lstatSync(path,{throwIfNoEntry:false})
        if (!stat) continue
        if (name === '.yarnrc.yml' && target.lock.manager === 'yarn' && stat.isFile() && /^\s*nodeLinker:\s*node-modules\s*$/.test(readFileSync(path,'utf8'))) continue
      } catch {
        throw new Error('Cannot read dependency input. Check access to ' + input + '.')
      }
      throw new Error('Workspace package-manager configuration requires external preparation. Check ' + input + '.')
    }
  }
  for (const [path,bytes] of target.files) {
    const text = bytes.toString()
    if (basename(path) === 'package.json') {
      const pkg = parsePackageManifest(bytes,path)
      assert(!pkg.pnpm?.patchedDependencies && !pkg.pnpm?.configDependencies, 'Package manager extensions require external preparation.')
    }
    // Exclude only the pnpm setting key and keep its value visible to both checks.
    const inspected = target.lock.manager === 'pnpm' && path === target.lock.path
      ? pnpmInputsWithoutWorkspaceLinks(text,cwd,target.members).replace(/^[ \t]*excludeLinksFromLockfile:(?=[ \t]|$)/gm,'') : text
    const credentials = /https?:\/\/[^/\s"']+@|[?&](?:token|password|secret|key|signature|auth)\s*=/i
    // An escaped delimiter can end in a digit immediately before a protocol.
    const externalSpec = /(?:git\+|git:|github:|gitlab:|bitbucket:|file:|link:|portal:|patch:|exec:)/i
    assert(!credentials.test(inspected) && !externalSpec.test(inspected), 'Dependency input requires external preparation. Check ' + path + '.')
    if (target.lock.manager === 'pnpm' && path.endsWith('pnpm-workspace.yaml')) {
      const settings = pnpmWorkspaceRoot(bytes)
      const customSettings = ['configDependencies','patchedDependencies','pnpmfile','globalPnpmfile','registries',
        'storeDir','virtualStoreDir','enableGlobalVirtualStore','nodeLinker']
      assert(!customSettings.some(key=>settings.has(key)), 'Custom pnpm configuration requires external preparation.')
    }
  }
}

function contentHash(path) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  try {
    const hash=createHash('sha256'),buffer=Buffer.allocUnsafe(65536)
    for(let length;(length=readSync(fd,buffer))>0;)hash.update(buffer.subarray(0,length))
    return hash.digest('hex')
  } finally {closeSync(fd)}
}

function installedArtifacts(root, members, strong=false) {
  const modules = workspaceModules(root,root,members)
  const pending = []
  for (const {target} of modules) {
    const stat = lstatSync(target,{throwIfNoEntry:false})
    if (!stat) continue
    assert(stat.isDirectory(),'Expected an installed dependency directory.')
    pending.push(target)
  }
  return artifactTreeDigest(root,pending,modules,strong)
}

function artifactTreeDigest(root,pending,modules,strong) {
  const hash = createHash('sha256')
  while (pending.length) {
    const path = pending.pop()
    const stat = lstatSync(path)
    // Manager trees must be self-contained and writable only by a trusted owner.
    if (modules === null && !stat.isSymbolicLink()) {
      assert((stat.uid === 0 || stat.uid === process.getuid()) && !(stat.mode & 0o022),'Unsafe package manager ownership or permissions.')
    }
    const entry = [relative(root,path),stat.mode]
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort().reverse()) pending.push(join(path,name))
    } else if (stat.isSymbolicLink()) {
      const link = readlinkSync(path)
      assert(!isAbsolute(link) && inside(root,resolve(dirname(path),link)),'Installed dependency link escapes its installation.')
      try {
        assert(inside(root,realpathSync(path)),'Installed dependency link escapes its installation.')
      } catch (error) {
        if (error.code !== 'ENOENT' || modules === null) throw error
        // A member's source executable can exist only in the target checkout.
        const destination = resolveWorkspaceModulePath(root,path,modules)
        assert(destination && !destination.inModules,'Installed dependency link is incomplete.')
      }
      entry.push(link)
    } else {
      assert(stat.isFile(),'Unexpected installed dependency entry.')
      entry.push(stat.size,strong ? contentHash(path) : stat.mtimeMs)
    }
    hash.update(JSON.stringify(entry)+'\n')
  }
  return hash.digest('hex')
}

function hasVerifiedInstallation(directory, inventory, independent=false) {
  try {
    if (!lstatSync(directory).isDirectory() || !lstatSync(join(directory,'.complete.json')).isFile() ||
        !lstatSync(join(directory,'node_modules')).isDirectory()) return false
    const receipt = readJson(join(directory,'.complete.json'))
    if (receipt.inventory !== inventory.key || receipt.lockfileDigest !== inventory.lock?.sha256 ||
        digest(receipt.runtime) !== digest(runtime) || receipt.variant !== basename(directory) ||
        typeof receipt.artifacts !== 'string') return false
    return Boolean(receipt.independent)===independent &&
      receipt.artifacts === installedArtifacts(directory,inventory.members,independent)
  } catch { return false }
}

const readinessActions = {
  eslint_not_declared:'Declare ESLint in the workspace manifest if lint validation is needed.',
  recipe_not_declared:'Configure a project recipe if you need this mode.',
  binary_not_found:'Make the configured command available and recheck.',
  permission_denied:'Check the executable permission on the binary.',
  incompatible_dependencies:'Review the differences or preview an installation.',
  unverified_packages:'Check the installed versions of ESLint and its plugins.',
  no_representative_file:'Include a suitable JavaScript or TypeScript file in the workspace.',
  ignored_file:'Adjust the ESLint configuration for the selected file.',
  probe_limit_reached:'The ESLint probe reached its file limit. Review ignore rules and recheck, or let review lint the actual changed files.',
  plugin_resolution_failed:'Check that the target parser and plugins are available.',
  eslint_config_failed:'Check the workspace ESLint configuration.',
  sandbox_unavailable:'Check Bubblewrap and mounts on the host.',
  invalid_dependency_inputs:'Check manifests and lockfiles in both checkouts.',
}

function publicTool(tool) {
  return {status:tool.status,reason:tool.reason}
}

function publicInstallError(error) {
  if (error.code || error.syscall || error.path || error.stderr !== undefined || Number.isInteger(error.status)) {
    return new Error('Cannot verify the workspace installation inputs. Check checkout and private state access, then generate a new preview.')
  }
  return error
}

class ExpiredInstallApproval extends Error {
  constructor() { super('Installation preview expired. Generate a new preview.') }
}

export class WorkspaceDependencies {
  constructor(store,projects,{ installRunner = runManager, resolveManager = managerIdentity, focusedSandboxProbe = probeFocusedSandbox } = {}) {
    this.store = store
    this.projects = projects
    this.installRunner = installRunner
    this.resolveManager = resolveManager
    this.focusedSandboxProbe = focusedSandboxProbe
    this.checks = new Map()
    this.approvals = new Map()
    this.jobs = new Map()
    this.closing = false
    for (const task of store.tasksWhere(row => row.installing)) {
      if(task.verificationPreparation?.status==='running')this.recordInstall(task.id,task.verificationPreparation.digest,'interrupted',undefined,true)
      if (task.workspaceInstall?.status === 'running') this.recordInstall(task.id,task.workspaceInstall.digest,'interrupted')
    }
  }

  get idle() { return !this.checks.size && !this.approvals.size && !this.jobs.size }

  verify(task,{requirePrepared = true} = {}) {
    const workspace = task.workspaceId && this.projects.assertWorkspace(task.projectId,task.workspaceId)
    assert(workspace && workspace.path === task.cwd && (!requirePrepared || task.workspaceValidation), 'This activity has no prepared implementation workspace.')
    return workspace
  }

  cacheRoot(task) {
    const owners = [task.cwd,task.project.repository,...this.store.list('projects').map(project=>project.repository),...this.store.list('workspaces').map(workspace=>workspace.path)]
      .filter(Boolean).map(physicalPath)
    const state = realpathSync(this.store.root)
    const local = join(state,cacheName)
    const outside = path=>owners.every(owner=>!inside(owner,path))
    const candidate = outside(physicalPath(local)) ? local : join(homedir(),'.local','state','engineer-factory',digest(state),cacheName)
    const physical = physicalPath(candidate)
    assert(physical === candidate && outside(physical), 'No private cache location is available outside the registered checkouts.')
    return physical
  }

  cachedRoot(task,target,variant) {
    if (!target.lock || typeof variant !== 'string' || !/^[a-f\d]{64}$/.test(variant)) return null
    try {
      const candidate = safePath(this.cacheRoot(task),join(target.lock.sha256,variant))
      if (hasVerifiedInstallation(candidate,target)) return candidate
    } catch { /* No verified private installation. */ }
    return null
  }

  withCurrentTestRecipes(task) {
    if (task.target !== 'workspace' || !task.projectId) return task
    let project
    try { project = this.store.get('projects',task.projectId) }
    catch (error) { if (error.code === 'ENOENT') return task; throw error }
    return {...task, project:{...task.project, testRecipes:project.testRecipes, testRecipesDigest:project.testRecipesDigest}}
  }

  context(task,variant = task.workspaceInstall?.variant) {
    let inputs
    let origin = 'none'
    let root = null
    let installation
    try {
      inputs = compareDependencies(task.cwd,task.project.repository)
      if (inputs.target.pkg) {
        if (!inputs.differences.length && !variant) {
          root = task.project.repository
          origin = 'principal'
        } else {
          root = this.cachedRoot(task,inputs.target,variant)
          if (root) origin = 'private_cache'
        }
      }
      installation = lintPreflight(task.cwd,task.project.repository,{inputs,dependencyRoot:root,frozenInstall:origin==='private_cache'})
    } catch {
      installation = {status:'invalid_inputs',reason:'invalid_dependency_inputs'}
      root = null
      origin = 'none'
    }
    const members = inputs?.target.members || ['.']
    const modules = workspaceModules(task.cwd,root,members)
    const activeModes=modes.filter(mode=>mode!=='full' || task.project?.testRecipes?.full)
    const tools = Object.fromEntries(activeModes.map(mode=>[mode,focusedTestTool(task,mode,modules)]))
    const recipeDigests = Object.fromEntries(activeModes.map(mode=>[mode,focusedTestRecipeDigest(task.project?.testRecipes?.[mode])]))
    const identity = digest([task.workspaceId,task.baseline,inputs?.target.key,inputs?.source?.key,origin,root,
      installation.status,installation.reason,installation.binary?.fingerprint,...(installation.prettier?[installation.prettier.fingerprint]:[]),installation.packages,recipeDigests,
      activeModes.map(mode=>[tools[mode].status,tools[mode].reason,tools[mode].fingerprint])])
    return {inputs,origin,modules,installation,tools,recipeDigests,identity}
  }

  async check(task,{signal,variant,persist = true,selected = ['eslint',...modes],useCurrentRecipes = false} = {}) {
    if (useCurrentRecipes) task = this.withCurrentTestRecipes(task)
    this.verify(task,{requirePrepared:persist})
    assert(!this.closing,'Factory is shutting down.')
    this.checks.get(task.id)?.abort()
    const controller = new AbortController()
    this.checks.set(task.id,controller)
    const activeSignal = signal ? AbortSignal.any([controller.signal,signal]) : controller.signal
    try {
      const observedBaseline = workspaceDigest(task.cwd)
      const context = this.context(task,variant)
      if (variant) assert(context.origin === 'private_cache','The approved dependency installation is unavailable.')
      const checks = Object.fromEntries(Object.keys(context.tools).map(mode=>[mode,publicTool(context.tools[mode])]))
      const invalidInputs = context.installation.status === 'invalid_inputs'
      if (selected.includes('eslint')) {
        checks.eslint = invalidInputs
          ? {status:'config_resolution_failed',reason:'invalid_dependency_inputs'}
          : await probeWorkspaceLint(task,context.installation,activeSignal)
      }
      const sandboxChecks = []
      for (const mode of Object.keys(context.tools)) {
        if (!selected.includes(mode) || !sandboxedRecipe(mode) || checks[mode].status !== 'ready') continue
        if (invalidInputs && mergeOnlyRecipe(mode)) {
          checks[mode] = {status:'config_resolution_failed',reason:'invalid_dependency_inputs'}
        } else {
          sandboxChecks.push(mode)
        }
      }
      if (sandboxChecks.length && checks.eslint?.status !== 'ready' &&
          !(await this.focusedSandboxProbe(task,context.modules,activeSignal))) {
        for (const mode of sandboxChecks) checks[mode] = {status:'config_resolution_failed',reason:'sandbox_unavailable'}
      }
      activeSignal.throwIfAborted()
      const latest = this.store.get('tasks',task.id)
      this.verify(latest,{requirePrepared:persist})
      const current = useCurrentRecipes ? this.withCurrentTestRecipes(latest) : latest
      assert(latest.cwd === task.cwd && latest.workspaceId === task.workspaceId && latest.baseline === task.baseline &&
        workspaceDigest(latest.cwd) === observedBaseline && this.context(current,variant).identity === context.identity,
      'Workspace validation inputs changed. Run the check again.')
      const differences = context.inputs?.differences || []
      const actions = Object.fromEntries(Object.entries(checks).flatMap(([name,{reason}])=>
        Object.hasOwn(readinessActions,reason) ? [[name,readinessActions[reason]]] : []))
      const report = {version:1,status:'checked',baseline:observedBaseline,identity:digest([context.identity,checks]),checkedAt:now(),
        packages:context.inputs?.target.pkg ? 'declared' : context.inputs ? 'not_declared' : 'unavailable',
        dependencyOrigin:context.origin,differences,canInstall:Boolean(context.inputs?.target.lock && (differences.length || this.needsPrivateLint(task,context.inputs))),
        manager:context.inputs?.target.lock?.manager ?? null,requestedVersion:context.inputs?.target.lock?.version ?? null,
        checks,actions,recipeDigests:context.recipeDigests}
      if (persist) {
        this.store.put('tasks',{...latest,workspaceValidation:report})
        if (latest.workspaceValidation.identity !== report.identity) this.store.event(latest,'workspace_validation_checked',report)
      }
      return {context,report}
    } finally {
      if (this.checks.get(task.id) === controller) this.checks.delete(task.id)
    }
  }

  verificationDependencies(task,target) {
    const receipt=task.verificationInstall
    if (!receipt || !target.lock || receipt.inventory!==target.key) return null
    assert(/^[a-f0-9]{64}$/.test(receipt.variant),'Invalid verifier installation.')
    const root=safePath(this.cacheRoot(task),join(target.lock.sha256,receipt.variant))
    assert(hasVerifiedInstallation(root,target,true) && readJson(join(root,'.complete.json')).artifacts===receipt.artifacts,
      'Verifier dependencies changed. Prepare them again.')
    return {root,artifacts:receipt.artifacts}
  }

  needsPrivateLint(task,inputs) {
    if (!task.lintBeforeReview || !inputs?.target.lock || inputs.differences.length) return false
    return lintPreflight(task.cwd,task.project.repository,{inputs}).status==='no_verified_installation'
  }

  async installPlan(task, signal, independent=false) {
    this.verify(task)
    const { target,differences } = compareDependencies(task.cwd,task.project.repository)
    if(independent)assert(task.status==='ready_for_manual_review' && task.finalDigest===task.baseline &&
      task.baseline===workspaceDigest(task.cwd),'Select an unchanged reviewed implementation.')
    assert(independent || differences.length || this.needsPrivateLint(task,compareDependencies(task.cwd,task.project.repository)),'Private installation requires different dependency inputs or an unverified principal ESLint installation.')
    assertInstallInputs(task.cwd,target)
    const observedBaseline = workspaceDigest(task.cwd)
    const cacheRoot = this.cacheRoot(task)
    const manager = await this.resolveManager(target.lock.manager,signal,target.lock.version)
    signal?.throwIfAborted()
    assert(matchesManagerVersion(target.lock.manager,target.lock.version,manager.version), 'Install the package manager version declared by packageManager.')
    const modernYarn = target.lock.manager === 'yarn' && Number(manager.version.split('.')[0]) >= 2
    if (target.lock.manager === 'yarn') {
      const modernLock = /^__metadata:\s*$/m.test(target.files.get(target.lock.path).toString())
      assert(modernLock === modernYarn,'Use the Yarn family matching the target lockfile.')
    }
    const policy = installPolicy(target.lock.manager,modernYarn)
    const variant = digest([...(independent?['independent-v1',task.id]:[]),target.key,target.lock,manager.executable,manager.fingerprint,manager.version,runtime,policy,
      ...(manager.distribution ? [manager.distribution,manager.launcherArgs] : [])])
    const logical = join(cacheName,target.lock.sha256,variant)
    const body = {...(independent?{independent:true,network:true}:{}),taskId:task.id,workspaceId:task.workspaceId,inventoryDigest:target.key,lockfile:target.lock.path,
      lockfileDigest:target.lock.sha256,manager:target.lock.manager,version:manager.version,command:target.lock.manager,args:policy.args,
      scripts:policy.scripts,timeoutMs:policy.timeoutMs,destination:'factory-private:/' + logical}
    const latest = this.store.get('tasks',task.id)
    this.verify(latest)
    const current = compareDependencies(latest.cwd,latest.project.repository)
    assert(latest.cwd === task.cwd && latest.workspaceId === task.workspaceId && workspaceDigest(latest.cwd) === observedBaseline &&
      (independent || current.differences.length || this.needsPrivateLint(latest,current)) && current.target.key === target.key && this.cacheRoot(latest) === cacheRoot,
    'Workspace changed while preparing the installation preview.')
    assertInstallInputs(latest.cwd,current.target)
    return {task:latest,target,manager,policy,variant,cacheRoot,observedBaseline,independent,
      directory:join(cacheRoot,target.lock.sha256,variant),view:{...body,digest:digest([body,cacheRoot,task.cwd,observedBaseline])}}
  }

  async preview(task,independent=false) {
    try { return (await this.installPlan(task,undefined,independent)).view }
    catch (error) { throw publicInstallError(error) }
  }

  recordInstall(id, approvedDigest, status, variant, independent=false) {
    const task = this.store.get('tasks',id)
    const field=independent?'verificationPreparation':'workspaceInstall'
    if (status !== 'running' && (task[field]?.digest !== approvedDigest || task[field].status !== 'running')) return
    const selected = variant ?? task[field]?.variant
    const workspaceInstall = {digest:approvedDigest,status,at:now(),...(selected ? {variant:selected} : {})}
    this.store.put('tasks',{...task,[field]:workspaceInstall})
    this.store.event(task,(independent?'verification_install_':'workspace_install_') + status,workspaceInstall)
  }

  async approve(task,{digest:expected,note,independent},busy) {
    assert(typeof note === 'string' && note.trim() && note.length <= 4000,'Record explicit approval of the displayed installation.')
    assert(!this.closing && !this.approvals.has(task.id),'An installation decision is already active for this activity.')
    const controller = new AbortController()
    this.approvals.set(task.id,controller)
    let plan,job
    const signal = controller.signal
    const release = () => {
      if (job && job.waiters.delete(task.id) && !job.waiters.size) job.controller.abort()
    }
    signal.addEventListener('abort',release,{once:true})
    try {
      plan = await this.installPlan(task,signal,independent===true)
      assert(expected === plan.view.digest,'Installation preview expired. Generate a new preview.')
      assert(!busy() && !['closed','archived'].includes(plan.task.organization?.state),'Activity is busy or closed.')
      this.recordInstall(task.id,expected,'running',undefined,plan.independent)
      job = this.jobs.get(plan.directory)
      if (job?.controller.signal.aborted) {
        await job.promise.catch(()=>{})
        signal.throwIfAborted()
        job = this.jobs.get(plan.directory)
      }
      if (!job) {
        job = {controller:new AbortController(),waiters:new Map()}
        this.jobs.set(plan.directory,job)
      }
      const waiter = {plan,busy,signal}
      job.waiters.set(task.id,waiter)
      job.promise ??= this.install(plan,job).finally(()=>{ this.jobs.delete(plan.directory) })
      await new Promise((resolve,reject)=>{
        const cancel = ()=>reject(signal.reason)
        signal.addEventListener('abort',cancel,{once:true})
        job.promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',cancel))
      })
      signal.throwIfAborted()
      const latest = this.store.get('tasks',task.id)
      this.verify(latest)
      if (!this.installEligible(latest,waiter) || workspaceDigest(latest.cwd) !== plan.observedBaseline ||
          compareDependencies(latest.cwd,latest.project.repository).target.key !== plan.target.key) throw new ExpiredInstallApproval()
      if(plan.independent){
        assert(hasVerifiedInstallation(plan.directory,plan.target,true),'Unverified verifier installation.')
        const {artifacts}=readJson(join(plan.directory,'.complete.json'))
        const verificationInstall={inventory:plan.target.key,variant:plan.variant,artifacts,digest:expected}
        this.store.put('tasks',{...latest,verificationInstall})
        this.recordInstall(task.id,expected,'completed',plan.variant,true)
        return {status:'completed',verificationInstall}
      }
      const {report} = await this.check(latest,{signal,variant:plan.variant})
      signal.throwIfAborted()
      if (!this.installEligible(this.store.get('tasks',task.id),waiter)) throw new ExpiredInstallApproval()
      this.recordInstall(task.id,expected,'completed',plan.variant)
      return {status:'completed',validation:report}
    } catch (error) {
      if (plan?.view.digest === expected) this.recordInstall(task.id,expected,signal.aborted ? 'interrupted' : 'failed',undefined,plan.independent)
      if (signal.aborted) throw new Error('Workspace dependency installation was cancelled.')
      throw publicInstallError(error)
    } finally {
      release()
      this.approvals.delete(task.id)
    }
  }

  installEligible(task,{plan,busy,signal}) {
    const install=plan.independent?task.verificationPreparation:task.workspaceInstall
    return !signal.aborted && task.cwd === plan.task.cwd && task.workspaceId === plan.task.workspaceId &&
      install?.digest === plan.view.digest && install.status === 'running' &&
      !['closed','archived'].includes(task.organization?.state) && !busy()
  }

  async revalidateInstallation(job) {
    for (const [id,waiter] of job.waiters) {
      const latest = this.store.get('tasks',id)
      if (!this.installEligible(latest,waiter)) continue
      let current
      try { current = await this.installPlan(latest,waiter.signal,waiter.plan.independent) }
      catch { continue }
      if (current.view.digest === waiter.plan.view.digest && this.installEligible(current.task,waiter)) return current
    }
    job.controller.signal.throwIfAborted()
    throw new ExpiredInstallApproval()
  }

  async install(plan,job) {
    const {signal} = job.controller
    const {target,cacheRoot,directory,variant} = plan
    let locked = false
    const lock = directory + '.lock'
    const staging = directory + '.staging'
    try {
      assert(this.cacheRoot(plan.task) === cacheRoot,'Private installation location changed.')
      mkdirSync(cacheRoot,{recursive:true,mode:0o700})
      safePath(cacheRoot,join(target.lock.sha256,variant))
      mkdirSync(dirname(directory),{recursive:true,mode:0o700})
      const deadline = Date.now() + installTimeout + 15_000
      while (!locked) {
        signal.throwIfAborted()
        try { acquireProcessLock(lock,'workspace-dependencies'); locked = true }
        catch (error) {
          if (Date.now() >= deadline || (error.code !== 'EEXIST' && !/Another server process/.test(error.message))) throw error
          await delay(200,undefined,{signal})
        }
      }
      if (hasVerifiedInstallation(directory,target,plan.independent)) {
        await this.revalidateInstallation(job)
        signal.throwIfAborted()
        return
      }
      rmSync(staging,{recursive:true,force:true})
      mkdirSync(staging,{mode:0o700})
      for (const [relative,bytes] of target.files) {
        const path = safePath(staging,relative)
        mkdirSync(dirname(path),{recursive:true,mode:0o700})
        writeFileSync(path,bytes,{mode:0o600})
      }
      for (const name of ['.home','.cache','node_modules']) mkdirSync(join(staging,name),{mode:0o700})
      const authorized = await this.revalidateInstallation(job)
      signal.throwIfAborted()
      const {executable,launcherArgs,distribution} = authorized.manager
      await this.installRunner({executable,launcherArgs,distribution,...authorized.policy,staging,signal})
      signal.throwIfAborted()
      for (const name of ['.home','.cache']) rmSync(join(staging,name),{recursive:true,force:true})
      for (const [path,bytes] of target.files) assert(lstatSync(safePath(staging,path)).isFile() && readFileSync(safePath(staging,path)).equals(bytes),'Frozen dependency input changed.')
      assert(lstatSync(join(staging,'node_modules')).isDirectory(),'Package manager did not prepare node_modules.')
      const artifacts = installedArtifacts(staging,target.members,plan.independent)
      writeJson(join(staging,'.complete.json'),{inventory:target.key,lockfileDigest:target.lock.sha256,runtime,variant,artifacts,...(plan.independent && {independent:true})})
      assert(this.cacheRoot(plan.task) === cacheRoot,'Private installation location changed.')
      rmSync(directory,{recursive:true,force:true})
      renameSync(staging,directory)
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof ExpiredInstallApproval) throw error
      throw new Error('Private dependency installation failed. Verify the frozen lockfile, package manager and registry access, then generate a new preview.')
    } finally {
      if (locked) {
        try { rmSync(staging,{recursive:true,force:true}) }
        finally { unlinkSync(lock) }
      }
    }
  }

  cancel(id) {
    const controller = this.approvals.get(id)
    if (!controller) return false
    controller.abort()
    const {workspaceInstall:pending,verificationPreparation}=this.store.get('tasks',id)
    if(verificationPreparation?.status==='running')this.recordInstall(id,verificationPreparation.digest,'interrupted',undefined,true)
    if (pending?.status === 'running') this.recordInstall(id,pending.digest,'interrupted')
    return true
  }

  close() {
    this.closing = true
    for (const id of this.approvals.keys()) this.cancel(id)
    for (const controller of this.checks.values()) controller.abort()
  }
}
