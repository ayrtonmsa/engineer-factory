// Inspect package metadata only. Never load project JavaScript or install packages here.
import { accessSync, constants, existsSync, globSync, lstatSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, join, matchesGlob, relative, resolve } from 'node:path'
import { assert, digest, git, inside, safePath } from './files.mjs'

const locks = { 'npm-shrinkwrap.json':'npm', 'package-lock.json':'npm', 'pnpm-lock.yaml':'pnpm', 'yarn.lock':'yarn' }
const modulePath = dir => join(dir, 'node_modules')

function dependencyFile(root, name) {
  let path, stat
  const message = 'Cannot read dependency input. Check access to ' + name + '.'
  try {
    path = safePath(root,name)
    stat = lstatSync(path,{throwIfNoEntry:false})
  } catch { throw new Error(message) }
  if (!stat) return null
  assert(stat.isFile(),'Expected a regular dependency input. Check ' + name + '.')
  try { return readFileSync(path) }
  catch { throw new Error(message) }
}

const invalidPnpmPackages = 'Unsupported pnpm workspace package declaration.'
const pnpmSingleQuoted = /'(?:[^'\x00-\x1f]|'')*'/
const pnpmDoubleQuoted = /"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/
const pnpmQuotedScalar = pnpmSingleQuoted.source + '|' + pnpmDoubleQuoted.source
const pnpmLineEnd = '(?:[ \\t]*|[ \\t]+#.*)$'
const pnpmBlockEntry = new RegExp('^(' + pnpmQuotedScalar + '|[A-Za-z0-9_./-][^\\x00-\\x1f\\x7f]*?)' + pnpmLineEnd)
const pnpmInlineEnd = new RegExp('^' + pnpmLineEnd)

function pnpmPattern(scalar) {
  let pattern = scalar
  if (scalar.startsWith("'")) pattern = scalar.slice(1,-1).replace(/''/g,"'")
  else if (scalar.startsWith('"')) pattern = JSON.parse(scalar)
  else {
    assert(!/^-(?:[ \t]|$)|:(?:[ \t]|$)/.test(scalar) && Number.isNaN(Number(scalar)) &&
      !/^(?:null|true|false|[+-]?\.(?:inf|nan))$/i.test(scalar), invalidPnpmPackages)
  }
  assert(pattern && !/[\x00-\x1f\x7f]/.test(pattern), invalidPnpmPackages)
  return pattern
}

function pnpmInlinePatterns(text) {
  // Read a single-line sequence of strings. Unsupported YAML forms fail the inventory.
  const entry = new RegExp('[ \\t]*(' + pnpmQuotedScalar + '|[A-Za-z0-9_./-][\\w./*?+@!%#~-]*)?[ \\t]*([,\\]])', 'y')
  entry.lastIndex = 1
  const patterns = []
  while (true) {
    const match = entry.exec(text)
    assert(match, invalidPnpmPackages)
    const [,scalar,separator] = match
    if (scalar !== undefined) patterns.push(pnpmPattern(scalar))
    if (separator === ']') {
      assert(pnpmInlineEnd.test(text.slice(entry.lastIndex)), invalidPnpmPackages)
      return patterns
    }
    assert(scalar !== undefined, invalidPnpmPackages)
  }
}

export function pnpmWorkspaceRoot(bytes) {
  const entries = new Map()
  const content = bytes.toString().replace(/^\uFEFF/,'').split(/\r\n?|\n/)
    .filter(line=>!(/^[ \t]*(?:#|$)/.test(line)))
  if (/^---(?:[ \t]*|[ \t]+#.*)$/.test(content[0])) content.shift()
  if (/^\.\.\.(?:[ \t]*|[ \t]+#.*)$/.test(content.at(-1))) content.pop()
  if (!content.length || (content.length === 1 && /^\{\}(?:[ \t]*|[ \t]+#.*)$/.test(content[0].trim()))) return entries

  // A block mapping can be indented and can have indentationless sequence values.
  const indent = /^ */.exec(content[0])[0]
  const rootKey = /^(?:([\w.-]+)|'([\w.-]+)'|"([\w.-]+)")[ \t]*:(?=[ \t]|$)/
  let current
  for (const line of content) {
    assert(line.startsWith(indent) && !/^ *\t/.test(line), invalidPnpmPackages)
    const nested = line.slice(indent.length)
    const match = rootKey.exec(nested)
    if (match) {
      const key = match[1] ?? match[2] ?? match[3]
      assert(!entries.has(key), invalidPnpmPackages)
      current = {value:nested.slice(match[0].length).trim(), following:[]}
      entries.set(key,current)
    } else {
      assert(current && (nested.startsWith(' ') || /^-(?:[ \t]|$)/.test(nested)), invalidPnpmPackages)
      current.following.push(nested)
    }
  }
  return entries
}

function pnpmPatterns(bytes) {
  if (!bytes) return []
  const packages = pnpmWorkspaceRoot(bytes).get('packages')
  if (!packages) return ['**']
  const {value,following} = packages
  if (value.startsWith('[')) {
    assert(!following.length, invalidPnpmPackages)
    return pnpmInlinePatterns(value)
  }
  assert((!value || value.startsWith('#')) && following.length, invalidPnpmPackages)
  const indent = /^ */.exec(following[0])[0]
  return following.map(line=>{
    const item = /^( *)-[ \t]+(.+)$/.exec(line)
    assert(item && item[1] === indent, invalidPnpmPackages)
    const scalar = pnpmBlockEntry.exec(item[2])
    assert(scalar, invalidPnpmPackages)
    return pnpmPattern(scalar[1])
  })
}

export function parsePackageManifest(bytes, path) {
  let manifest
  try { manifest = JSON.parse(bytes) }
  catch { throw new Error('Invalid package manifest JSON. Check ' + path + '.') }
  assert(manifest && typeof manifest === 'object' && !Array.isArray(manifest), 'Expected a package manifest object. Check ' + path + '.')
  return manifest
}

export function dependencyInventory(root) {
  const files = new Map()
  const read = path => {
    const bytes = dependencyFile(root,path)
    if (bytes) files.set(path,bytes)
    return bytes
  }
  const manifest = read('package.json')
  if (!manifest) return { pkg:null, files, members:['.'], key:digest([]), lock:null }
  const pkg = parsePackageManifest(manifest,'package.json')
  const declared = pkg.workspaces?.packages ?? pkg.workspaces ?? []
  assert(Array.isArray(declared) && declared.every(item => typeof item === 'string'), 'Invalid workspace package patterns.')
  const workspace = read('pnpm-workspace.yaml')
  const configured = new Set([...declared,...pnpmPatterns(workspace)])
  const patterns = [...configured].map(item => item.replace(/^\.\//,'').replace(/\/$/,''))
  for (const pattern of patterns) {
    const body = pattern.replace(/^!/,'')
    assert(body && !isAbsolute(body) && !body.includes('\\') && !body.split('/').includes('..'), 'Unsafe workspace package pattern.')
  }
  const included = patterns.filter(item => !item.startsWith('!'))
  const excluded = patterns.filter(item => item.startsWith('!')).map(item=>item.slice(1))
  const members = ['.']
  if (included.length) {
    const candidates = globSync(included.map(item=>item+'/package.json'), { cwd:root, exclude:['**/node_modules','**/.git','**/.yarn','**/.data'] })
    for (const path of [...new Set(candidates)].sort()) {
      const member = dirname(path)
      if (member === '.' || member.split('/').some(part=>['.git','node_modules','.yarn','.data'].includes(part)) || excluded.some(item=>matchesGlob(member,item))) continue
      if (read(path)) members.push(member)
    }
  }
  const rootLocks = Object.keys(locks).filter(path=>read(path))
  for (const member of members.slice(1)) {
    for (const name of ['pnpm-workspace.yaml',...Object.keys(locks)]) read(join(member,name))
  }
  const npmMajor = typeof pkg.packageManager === 'string' && /^(npm)@(0|[1-9]\d*)$/.exec(pkg.packageManager)
  const requested = npmMajor || /^(npm|pnpm|yarn)@(\d+\.\d+\.\d+(?:-[\w.-]+)?)(?:\+sha(?:224|256|384|512)\.[a-f\d]+)?$/i.exec(pkg.packageManager || '')
  const selected = npmMajor && rootLocks.length !== 1 ? []
    : requested ? rootLocks.filter(path=>locks[path]===requested[1]) : rootLocks
  const lockPath = selected.length === 2 && selected.includes('npm-shrinkwrap.json') && selected.includes('package-lock.json')
    ? 'npm-shrinkwrap.json' : selected.length === 1 ? selected[0] : null
  const lock = lockPath && { path:lockPath, manager:locks[lockPath], version:requested?.[2] || null, sha256:digest(files.get(lockPath)) }
  const key = digest([...files].sort(([left],[right])=>left < right ? -1 : left > right ? 1 : 0).map(([path,bytes])=>[path,digest(bytes)]))
  return { pkg, files, members, key, lock, packageManagerDeclared:pkg.packageManager !== undefined }
}

export function compareDependencies(cwd, principal) {
  const target = dependencyInventory(cwd)
  if (!target.pkg) return { target, source:null, differences:[] }
  if (cwd === principal) return { target, source:target, differences:[] }
  const source = dependencyInventory(principal)
  const paths = [...new Set([...target.files.keys(),...source.files.keys()])].sort()
  const differences = paths.flatMap(path=>{
    const left = source.files.get(path), right = target.files.get(path)
    if (left && right && left.equals(right)) return []
    return [{ path, change:!left ? 'added' : !right ? 'removed' : 'changed' }]
  })
  return { target, source, differences }
}

export function workspaceModules(cwd, root, members = ['.']) {
  return members.map(member=>({
    target:modulePath(join(cwd,member)),
    source:root && modulePath(join(root,member)),
  }))
}

export function validationSystem() {
  const node = realpathSync(process.execPath)
  const dirs = [...new Set(['/usr','/bin','/lib','/lib64',dirname(node),dirname(process.execPath)])].filter(existsSync)
  const path = [...new Set([dirname(process.execPath),dirname(node),'/usr/local/bin','/usr/bin','/bin'])]
  return { dirs, path }
}

// Resolve relative symlinks where Bubblewrap mounts them. Member source files
// come from the target checkout even when the link lives in another installation.
export function resolveWorkspaceModulePath(cwd, candidate, modules, { allowAbsoluteRootLink = false } = {}) {
  if (!inside(cwd,candidate)) return null
  const mountFor = path=>modules.find(item=>inside(item.target,path))
  const onHost = (path,mount)=>mount ? join(mount.source,relative(mount.target,path)) : path
  let path = cwd
  let parts = relative(cwd,candidate).split('/')
  let links = 0
  while (parts.length) {
    const part = parts.shift()
    if (!part || part === '.') continue
    const next = resolve(path,part)
    if (!inside(cwd,next)) return null
    const mount = mountFor(next)
    if (mount && !mount.source) return null
    const physical = onHost(next,mount)
    const stat = lstatSync(physical,{throwIfNoEntry:false})
    if (next === mount?.target && !stat?.isDirectory()) return null
    if (!stat) {
      if (parts.includes('..')) return null
      path = join(next,...parts)
      break
    }
    if (stat.isSymbolicLink()) {
      const link = readlinkSync(physical)
      if (++links > 40) return null
      if (isAbsolute(link)) {
        // Only historical lint can run from the original root installation.
        if (!allowAbsoluteRootLink || mount?.target !== modulePath(cwd)) return null
        const absoluteLinkRoot = realpathSync.native(mount.source)
        const destination = realpathSync.native([physical,...parts].join('/'))
        if (!inside(absoluteLinkRoot,destination)) return null
        return {physical:destination,inModules:true,absoluteLinkRoot}
      }
      parts = [...link.split('/'),...parts]
      continue
    }
    if (parts.length && !stat.isDirectory()) return null
    path = next
  }
  const mount = mountFor(path)
  if (mount ? !mount.source : !modules.some(item=>dirname(item.target) !== cwd && inside(dirname(item.target),path))) return null
  return {physical:onHost(path,mount),inModules:Boolean(mount)}
}

// Return the namespace path and verify the corresponding file on the host.
export function resolveValidationExecutable(cwd, command, { modules = [], integration = false, path, allowAbsoluteRootLink = false } = {}) {
  const system = validationSystem()
  const search = path || (integration ? (process.env.PATH || '').split(delimiter) : [join(cwd,'node_modules/.bin'),...system.path])
  const candidates = command.includes('/') ? [resolve(cwd,command)] : search.map(dir=>resolve(cwd,dir,command))
  let permissionDenied = false
  for (const candidate of candidates) {
    const mount = modules.find(item=>inside(item.target,candidate))
    const systemPath = system.dirs.some(dir=>inside(dir,candidate))
    if (!integration && !mount && !systemPath && !inside(cwd,candidate)) continue
    if (mount && !mount.source) continue
    try {
      const mounted = mount && resolveWorkspaceModulePath(cwd,candidate,modules,{allowAbsoluteRootLink})
      if (mount && !mounted) continue
      const canonical = realpathSync(mounted?.physical || candidate)
      const absoluteLinkRoot = mounted?.absoluteLinkRoot
      if (absoluteLinkRoot && !inside(absoluteLinkRoot,canonical)) continue
      if (!integration && !mount && !systemPath && !inside(realpathSync(cwd),canonical)) continue
      if (!integration && !mount && systemPath && !system.dirs.some(dir=>inside(dir,canonical))) continue
      const stat = statSync(canonical)
      if (!stat.isFile()) continue
      if (!(stat.mode & 0o111)) { permissionDenied = true; continue }
      accessSync(canonical,constants.X_OK)
      return { command:absoluteLinkRoot ? canonical : candidate, physical:canonical,
        fingerprint:digest([canonical,stat.mode,stat.size,stat.ctimeMs]), ...(absoluteLinkRoot && {absoluteLinkRoot}) }
    } catch (error) {
      if (error.code === 'EACCES' || error.code === 'EPERM') permissionDenied = true
    }
  }
  return { reason:permissionDenied ? 'permission_denied' : 'binary_not_found' }
}

export function validationSandbox(cwd, modules, {additionalReadOnlyPaths = [], overlays = [], precreatedMounts = false} = {}) {
  const { dirs, path } = validationSystem()
  const mounts = []
  for (const { target,source } of modules) {
    if (source === target) continue
    const current = lstatSync(target,{throwIfNoEntry:false})
    assert(!current || current.isDirectory(), 'Workspace dependency mount target must be a directory.')
    const available = source && lstatSync(source,{throwIfNoEntry:false})?.isDirectory()
    if (available) mounts.push('--ro-bind',source,target)
    else if (current) mounts.push('--tmpfs',target,'--remount-ro',target)
  }
  return ['--die-with-parent','--unshare-all','--new-session','--clearenv','--dev','/dev','--proc','/proc','--tmpfs','/tmp',
    ...[...new Set([...dirs,...additionalReadOnlyPaths])].flatMap(path=>['--ro-bind',path,path]),
    ...(mounts.length && !precreatedMounts ? ['--overlay-src',cwd,'--tmp-overlay',cwd,...mounts] : ['--ro-bind',cwd,cwd,...mounts]),
    '--setenv','PATH',[join(cwd,'node_modules/.bin'),...path].join(':'),'--setenv','HOME','/tmp',
    '--setenv','NODE_PATH',join(cwd,'node_modules'),'--chdir',cwd,
    ...overlays,'--remount-ro',cwd,'--']
}

export function* representativeLintFiles(cwd, preferredPaths = []) {
  const candidates = git(cwd,['ls-files','--cached','--others','--exclude-standard','-z','--','.',' :(exclude)node_modules'.trim()])
  const paths = new Set(candidates.split('\0').sort())
  const preferred = preferredPaths.filter(path=>paths.has(path))
  for (const path of new Set([...preferred,...paths])) {
    if (!/\.[cm]?[jt]sx?$/.test(path) || /(?:^|\/)node_modules\//.test(path) || /(?:^|\/)(?:eslint\.config|\.eslintrc)\./.test(path)) continue
    let regular
    try { regular = lstatSync(safePath(cwd,path),{throwIfNoEntry:false})?.isFile() } catch { continue }
    if (regular) yield path
  }
}

export function lintPreflight(cwd, principal = cwd, options = {}) {
  let inputs = options.legacy ? null : options.inputs
  const manifest = inputs ? null : dependencyFile(options.legacy ? principal : cwd,'package.json')
  const pkg = manifest ? parsePackageManifest(manifest,'package.json') : inputs?.target.pkg
  if (!pkg) return {status:'not_declared'}
  const deps = Object.entries({...pkg.dependencies,...pkg.devDependencies})
    .filter(([name]) => /^(?:@[\w.-]+\/)?(?:eslint(?:-[\w.-]+)?|parser)$/.test(name) && (name.includes('eslint')))
  if (!deps.some(([name]) => name === 'eslint')) return {status:'not_declared'}
  if (!options.legacy) inputs ??= compareDependencies(cwd,principal)
  const dependencyRoot = options.dependencyRoot === undefined ? (options.legacy || !inputs.differences.length ? principal : null) : options.dependencyRoot
  if (!dependencyRoot) return {status:'no_verified_installation',reason:'incompatible_dependencies',checked:[]}
  // Historical lint reads the principal's root lock and discovers mounts from the target's tracked manifests.
  const lock = options.legacy
    ? ['yarn.lock','pnpm-lock.yaml','package-lock.json'].find(name=>existsSync(join(principal,name)))
    : inputs.target.lock?.path
  const lockBytes = lock && (options.legacy ? dependencyFile(principal,lock) : inputs.target.files.get(lock))
  const members = options.legacy
    ? [...new Set(['.',...git(cwd,['ls-files','-z','--','*/package.json']).split('\0').filter(Boolean).map(dirname)])]
      .filter(member=>existsSync(join(cwd,member)))
    : inputs.target.members
  const modules = workspaceModules(cwd,dependencyRoot,members)
  const binary = resolveValidationExecutable(cwd,join(cwd,'node_modules/.bin/eslint'),{
    modules,allowAbsoluteRootLink:options.legacy && dependencyRoot === principal,
  })
  if (!binary.command) return {status:'no_verified_installation',reason:binary.reason,checked:[]}
  const prettierRange = pkg.devDependencies?.prettier ?? pkg.dependencies?.prettier
  const versions = new Map()
  if (lock === 'yarn.lock') {
    let selectors=[]
    for (const line of lockBytes.toString().split(/\r?\n/)) {
      if (/^\S.*:$/.test(line)) selectors=line.slice(0,-1).replace(/^"|"$/g,'').split(/,\s+/).map(key=>key.replace(/^"|"$/g,'').replace(/@npm:/,'@'))
      const version=line.match(/^  version(?::| )\s*["']?([^"'\s]+)["']?\s*$/)
      if(version) for(const selector of selectors) versions.set(selector,version[1])
    }
  }
  if (lock === 'package-lock.json' || lock === 'npm-shrinkwrap.json') {
    const {packages={}} = JSON.parse(lockBytes)
    const declared={...packages['']?.dependencies,...packages['']?.devDependencies}
    for(const [name,range] of [...deps,["prettier",prettierRange]]) {
      if(declared[name]===range) versions.set(name+'@'+range,packages['node_modules/'+name]?.version)
    }
  }
  if (lock === 'pnpm-lock.yaml') {
    const importer = lockBytes.toString().match(/^  \.:\s*\n([\s\S]*?)(?=^  \S|^\S|(?![\s\S]))/m)?.[1] || ''
    for (const match of importer.matchAll(/^      ['"]?([^'"\n]+?)['"]?:\n        specifier: (.+)\n        version: (\d+\.\d+\.\d+(?:-[\w.-]+)?)/gm)) {
      versions.set(match[1]+'@'+match[2].replace(/^['"]|['"]$/g,''),match[3])
    }
  }
  const checked=[]
  const mismatches=[]
  const packages={}
  for(const [name,range] of deps) {
    const expected=/^\d+\.\d+\.\d+$/.test(range)?range:versions.get(name+'@'+range)
    const path=join(dependencyRoot,'node_modules',name,'package.json')
    const installed=existsSync(path) && inside(realpathSync(dependencyRoot),realpathSync(path)) ? JSON.parse(readFileSync(path,'utf8')).version : null
    packages[name]=installed
    if(!installed || (expected ? installed!==expected : !options.frozenInstall)) mismatches.push({name,range,expected:expected||null,installed})
  }
  // An optional formatter must not prevent independent ESLint checks.
  let prettier
  if (!mismatches.length && !options.legacy && typeof prettierRange==='string') {
    try {
      const expected=versions.get('prettier@'+prettierRange)
      const directory=join(realpathSync(dependencyRoot),'node_modules/prettier')
      const metadata=join(directory,'package.json')
      const binary=resolveValidationExecutable(cwd,join(cwd,'node_modules/.bin/prettier'),{modules})
      if(expected && realpathSync(metadata)===metadata && binary.command && inside(directory,binary.physical)){
        const pkg=JSON.parse(readFileSync(metadata,'utf8'))
        const bin=typeof pkg.bin==='string'?pkg.bin:pkg.bin?.prettier
        if(pkg.name==='prettier' && pkg.version===expected && bin && join(directory,bin)===binary.physical)
          prettier={command:binary.command,version:expected,fingerprint:binary.fingerprint}
      }
    } catch { /* missing or incompatible formatter */ }
  }
  if(!mismatches.length) return {status:'matched',cwd,...(prettier && {prettier}),dependencyRoot,bin:binary.command,binary,modules,checked,eslintVersion:packages.eslint,packages}
  checked.push({root:dependencyRoot,mismatches})
  return {status:'no_verified_installation',reason:'unverified_packages',checked}
}
