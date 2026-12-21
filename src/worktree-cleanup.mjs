import { createHash } from 'node:crypto'
import { constants, chmodSync, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, readSync, readdirSync, realpathSync, renameSync, symlinkSync, unlinkSync, writeFileSync, writeSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, digest, git, id, inside, now, readJson, writeJson } from './files.mjs'
import { admin, common, ownershipMarker, withWorktreeLock } from './project-worktrees.mjs'

const draft = 'pr-description.md'
const runtime = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const operations = ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','REBASE_HEAD','BISECT_START','rebase-apply','rebase-merge','sequencer','index.lock','HEAD.lock','locked']
const statusArgs = ['-c','core.fsmonitor=false','status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=none']
const identity = stat => [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
const statOf = path => lstatSync(path, {bigint:true})
const physical = path => {
  try { return realpathSync(path) } catch { return resolve(path) }
}

function inventory(project) {
  const root = project.repository
  assert(realpathSync(root) === root && realpathSync(git(root,['rev-parse','--show-toplevel'])) === root && admin(root) === common(root), 'Select the registered principal checkout.')
  const records = git(root,['worktree','list','--porcelain','-z']).split('\0\0').filter(Boolean).map(record => {
    const fields = record.split('\0').filter(Boolean)
    const value = prefix => fields.find(field => field.startsWith(prefix))?.slice(prefix.length)
    return {path:value('worktree '),head:value('HEAD '),branch:value('branch refs/heads/'),detached:fields.includes('detached'),
      locked:fields.some(field => field === 'locked' || field.startsWith('locked ')),
      prunable:fields.some(field => field === 'prunable' || field.startsWith('prunable '))}
  })
  assert(records[0]?.path === root && records.every(item => item.path && isAbsolute(item.path) && !item.path.includes('\ufffd')), 'Invalid Git worktree inventory.')
  return records
}

function readRegular(path, destination, algorithm = 'sha256', blob = false) {
  const input = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let output
  try {
    const before = fstatSync(input, {bigint:true})
    assert(before.isFile(), 'Expected a regular file.')
    const hash = createHash(algorithm)
    if (blob) hash.update('blob ' + before.size + '\0')
    if (destination) output = openSync(destination, 'wx', 0o600)
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let count, size = 0n
    while ((count = readSync(input, buffer, 0, buffer.length, null))) {
      hash.update(buffer.subarray(0,count))
      size += BigInt(count)
      if (output !== undefined) {
        let offset = 0
        while (offset < count) {
          const written = writeSync(output, buffer, offset, count - offset)
          assert(written > 0, 'Incomplete preservation copy.')
          offset += written
        }
      }
    }
    const after = fstatSync(input, {bigint:true})
    assert(size === before.size && before.ctimeNs === after.ctimeNs && before.mtimeNs === after.mtimeNs && before.mode === after.mode, 'File changed during inspection.')
    return hash.digest('hex')
  } finally {
    closeSync(input)
    if (output !== undefined) closeSync(output)
  }
}

function safeLink(root, path, target) {
  if (!target || isAbsolute(target) || target.includes('\ufffd')) return false
  const destination = resolve(dirname(path),target)
  if (!inside(root,destination) || inside(join(root,'.git'),destination)) return false
  let current = root
  for (const part of relative(root,destination).split('/').filter(Boolean)) {
    current = join(current,part)
    try { if (lstatSync(current).isSymbolicLink()) return false }
    catch (error) { if (error.code !== 'ENOENT') throw error; break }
  }
  // Reject intermediate links even when a later '..' would hide them lexically.
  current = dirname(path)
  for (const part of target.split('/')) {
    if (!part || part === '.') continue
    current = resolve(current,part)
    if (!inside(root,current) || inside(join(root,'.git'),current)) return false
    try { if (lstatSync(current).isSymbolicLink()) return false }
    catch (error) { if (error.code !== 'ENOENT') throw error }
  }
  return true
}

export function assertNoMounts(root) {
  // Device numbers alone do not detect bind mounts.
  const data = readFileSync('/proc/self/mountinfo','utf8')
  assert(data.endsWith('\n') && !data.includes('\ufffd') && !data.includes('\0'), 'Mount information unavailable.')
  let hasRoot = false
  for (const line of data.slice(0,-1).split('\n')) {
    const fields = line.split(' '), separator = fields.indexOf('-',6)
    // nsfs can expose a namespace identifier as the root, but the mount point is still a path.
    const namespaceRoot = fields[separator + 1] === 'nsfs' && /^(?:net|mnt|pid|user|uts|ipc|cgroup|time):\[\d+\]$/.test(fields[3])
    assert(separator >= 6 && fields.length >= separator + 4 && fields.every(Boolean) &&
      /^\d+$/.test(fields[0]) && /^\d+$/.test(fields[1]) && /^\d+:\d+$/.test(fields[2]) &&
      (isAbsolute(fields[3]) || namespaceRoot) && isAbsolute(fields[4]) && !/\\(?!040|011|012|134)/.test(fields[4]), 'Invalid mount information.')
    const mount = fields[4].replace(/\\([0-7]{3})/g, (_,octal) => String.fromCharCode(parseInt(octal,8)))
    assert(resolve(mount) === mount, 'Invalid mount path.')
    if (mount === '/') hasRoot = true
    assert(!inside(root,mount), 'Mounted checkout tree.')
  }
  assert(hasRoot, 'Mount information unavailable.')
}

function sortedEntryNames(directory, encodingError) {
  return readdirSync(directory,{encoding:'buffer'}).map(bytes => {
    const name = bytes.toString('utf8')
    assert(Buffer.from(name).equals(bytes), encodingError)
    return name
  }).sort()
}

function looksLikeBareRepository(names) {
  return names.includes('HEAD') && names.includes('objects') && names.includes('refs')
}

export function dependencyState(root, device, linkRoot) {
  assert(inside(linkRoot,root) && realpathSync(root) === root, 'Invalid dependency directory.')
  assertNoMounts(root)
  const before = statOf(root)
  assert(before.isDirectory() && before.dev === device, 'Unsupported dependency filesystem.')
  const hash = createHash('sha256')
  const links = new Set()
  const allocation = {logicalBytes:0,singleLinkAllocatedBytes:0,multiLinkAllocatedBytes:0}
  function visit(directory) {
    const names = sortedEntryNames(directory,'Unsupported dependency filename.')
    assert(!names.some(name => name.toLowerCase() === '.git') && !looksLikeBareRepository(names), 'Nested dependency repository.')
    for (const name of names) {
      const path = join(directory,name), stat = statOf(path)
      assert(stat.dev === device && (stat.isDirectory() || stat.isFile() || stat.isSymbolicLink()), 'Unsafe dependency entry.')
      assert(!['.pnpm-store','pnpm-store'].includes(name),'Shared package store must stay in place.')
      if (stat.isFile()) {
        allocation.logicalBytes+=Number(stat.size)
        const field=stat.nlink===1n?'singleLinkAllocatedBytes':'multiLinkAllocatedBytes'
        if (stat.nlink===1n || !links.has(stat.ino)) allocation[field]+=Number(stat.blocks*512n)
        if (stat.nlink>1n) links.add(stat.ino)
      }
      let target = null
      if (stat.isSymbolicLink()) {
        target = readlinkSync(path,'utf8')
        assert(safeLink(linkRoot,path,target), 'Unsafe dependency link.')
      }
      // Stream metadata only. Never open dependency files or retain their names in the preview.
      hash.update(JSON.stringify([relative(root,path),identity(stat),String(stat.mode),String(stat.size),String(stat.mtimeNs),String(stat.ctimeNs),target]) + '\n')
      if (stat.isDirectory()) visit(path)
    }
  }
  visit(root)
  const after = statOf(root)
  assert(digest(identity(before)) === digest(identity(after)) && before.ctimeNs === after.ctimeNs && before.mtimeNs === after.mtimeNs, 'Dependency directory changed.')
  return {identity:identity(before),mode:Number(before.mode & 0o7777n),mtime:String(before.mtimeNs),metadata:hash.digest('hex'),allocation}
}

function ignoredDirectory(root,key) {
  try { git(root,['check-ignore','-q','--',key + '/']); return true }
  catch (error) { if (error.status === 1) return false; throw error }
}

function inspectFiles(root, blockers, state) {
  const tracked = new Map()
  const algorithm = git(root,['rev-parse','--show-object-format'])
  assert(['sha1','sha256'].includes(algorithm), 'Unsupported object format.')
  for (const row of git(root,['ls-files','-v','--stage','-z']).split('\0').filter(Boolean)) {
    const match = /^([A-Za-z]) (\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(row)
    assert(match && !match[5].includes('\ufffd'), 'Invalid index entry.')
    const [,flag,mode,oid,stage,name] = match
    if (stage !== '0') blockers.add('conflict')
    if (flag !== 'H') blockers.add('index')
    if (mode === '160000') blockers.add('submodule')
    tracked.set(name,{mode,oid})
  }
  if (tracked.has('.gitmodules')) blockers.add('submodule')
  if (blockers.size) return {}
  const trackedParents = new Set()
  for (const name of tracked.keys()) {
    for (let parent = dirname(name); parent !== '.'; parent = dirname(parent)) trackedParents.add(parent)
  }
  const status = git(root,statusArgs).split('\0').filter(Boolean)
  const untrackedDraft = status.length === 1 && status[0] === '?? ' + draft && !tracked.has(draft)
  if (status.length && !untrackedDraft) blockers.add('modified')
  const files = [], directories = [], seen = new Set(), pending = [], exclusions = []
  const rootStat = statOf(root)
  function walk(directory) {
    const entries = sortedEntryNames(directory,'Unsupported filename encoding.')
    if (directory !== root && looksLikeBareRepository(entries)) blockers.add('nested')
    for (const name of entries) {
      const path = join(directory,name), key = relative(root,path)
      if (key === '.git') continue
      if (['.pnpm-store','pnpm-store'].includes(name)) { blockers.add('unsafe'); continue }
      if (name.toLowerCase() === '.git') { blockers.add('nested'); continue }
      const stat = statOf(path), mode = Number(stat.mode & 0o7777n)
      if (stat.dev !== rootStat.dev) { blockers.add('unsafe'); continue }
      if (stat.isDirectory()) {
        if (tracked.get(key)?.mode === '160000') { blockers.add('submodule'); continue }
        if (name === 'node_modules' && !tracked.has(key) && !trackedParents.has(key) && ignoredDirectory(root,key)) {
          exclusions.push(':(top,exclude,literal)' + key)
          if (blockers.size) continue
          assert(stat.dev === statOf(state).dev, 'Private recovery requires the same filesystem.')
          const tree = dependencyState(path,rootStat.dev,root)
          files.push({path:key,kind:'directory',ignored:true,tree,ctime:String(stat.ctimeNs)})
          continue
        }
        directories.push({path:key,mode})
        walk(path)
        continue
      }
      const index = tracked.get(key)
      if (!stat.isFile() && !stat.isSymbolicLink()) { blockers.add('unsafe'); continue }
      let target
      if (stat.isSymbolicLink()) {
        target = readlinkSync(path,'utf8')
        if (!safeLink(root,path,target)) { blockers.add('unsafe'); continue }
      }
      if (index) {
        seen.add(key)
        const link = index.mode === '120000'
        if (link !== stat.isSymbolicLink() || (!link && !['100644','100755'].includes(index.mode))) { blockers.add('modified'); continue }
        const oid = link ? createHash(algorithm).update('blob ' + Buffer.byteLength(target) + '\0').update(target).digest('hex') : readRegular(path,null,algorithm,true)
        if (oid !== index.oid || (!link && Boolean(mode & 0o111) !== (index.mode === '100755'))) blockers.add('modified')
        continue
      }
      if (key === draft && !stat.isFile()) { blockers.add('modified'); continue }
      pending.push({key,path,mode,target})
    }
  }
  walk(root)
  if ([...tracked.keys()].some(name => !seen.has(name))) blockers.add('modified')
  if (blockers.size) return {}
  const ignored = new Set(git(root,['ls-files','--others','--ignored','--exclude-standard','-z','--',...exclusions]).split('\0').filter(Boolean))
  const preserved = new Set()
  for (const {key,path,mode,target} of pending) {
    if (!ignored.has(key) && !(key === draft && untrackedDraft)) { blockers.add('modified'); continue }
    files.push({path:key,mode,kind:target === undefined ? 'file' : 'link',
      ...(target === undefined ? {sha256:readRegular(path)} : {target}),ignored:ignored.has(key)})
    preserved.add(key)
  }
  if ([...ignored].some(name => !preserved.has(name))) blockers.add('unsafe')
  if (untrackedDraft && !preserved.has(draft)) blockers.add('modified')
  files.sort((a,b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
  return {files,directories,untrackedDraft,index:digest([...tracked]),status:digest(status)}
}

function taskBlocksCleanup(task) {
  return ['running','queued'].includes(task.status) || task.currentResearch ||
    (task.status !== 'completed' && !['archived','closed'].includes(task.organization?.state))
}

function checkoutIdentity(path, directory) {
  return [identity(statOf(path)),identity(statOf(directory)),identity(statOf(join(path,'.git'))),directory,digest(readFileSync(join(path,'.git')))]
}

// A pending removal is historical unless the original checkout can still be proven.
export function originalCheckoutPresent(record) {
  if (!record.pending) return false
  try {
    const {path,identity:expected} = record.pending
    const directory = expected[3]
    // Check the administrative directory first, before touching a potentially reused path.
    if (digest(identity(statOf(directory))) !== digest(expected[1])) return false
    if (digest(identity(statOf(path))) !== digest(expected[0])) return false
    if (digest(identity(statOf(join(path,'.git')))) !== digest(expected[2])) return false
    return realpathSync(path) === path && realpathSync(directory) === directory &&
      digest(checkoutIdentity(path,directory)) === digest(expected) &&
      realpathSync(readFileSync(join(directory,'gitdir'),'utf8').trimEnd()) === join(path,'.git')
  } catch { return false }
}

function assess(context, record, records) {
  const {store,project,active,projects,workspaces,allTasks} = context
  const {path,branch,head} = record
  const blockers = new Set()
  const item = {path,branch:branch || null,head:head || null,detached:record.detached,files:[],directories:[]}
  if (path === project.repository) blockers.add('principal')
  if (record.locked) blockers.add('locked')
  if (record.prunable) blockers.add('prunable')
  if (!existsSync(path)) blockers.add('missing')
  if (!head || Boolean(branch) === record.detached || records.some(other => other !== record && (other.path === path || (branch && other.branch === branch)))) blockers.add('conflict')
  if (records.some(other => other !== record && inside(path,other.path))) blockers.add('nested')
  if ([runtime,process.cwd(),realpathSync(store.root)].some(root => inside(path,root))) blockers.add('runtime')
  if (projects.some(other => [other.repository,other.instructionsRoot].filter(Boolean).some(root => inside(path,physical(root))))) blockers.add('protected')
  const environments = workspaces.filter(workspace => workspace.path && inside(path,physical(workspace.path)))
  const owned = environments.filter(workspace => workspace.path === path)
  if (environments.length !== owned.length || owned.length > 1) blockers.add('ownership')
  const workspace = owned[0]
  if (workspace) item.workspace = workspace
  const tasks = allTasks.filter(task => (task.cwd && inside(path,physical(task.cwd))) || environments.some(workspace => workspace.id === task.workspaceId))
  item.taskIds = tasks.map(task => task.id).sort()
  if (tasks.some(taskBlocksCleanup)) blockers.add('activity')
  if (context.workingDirectories.some(cwd=>inside(path,cwd)) || active(path,tasks,environments)) blockers.add('active')
  try {
    if (!blockers.size) {
      assertNoMounts(path)
      assert(realpathSync(path) === path && lstatSync(path).isDirectory() && lstatSync(join(path,'.git')).isFile(), 'Invalid checkout root.')
      const directory = admin(path), shared = common(project.repository)
      assert(common(path) === shared && dirname(directory) === join(shared,'worktrees') && realpathSync(git(path,['rev-parse','--show-toplevel'])) === path, 'Invalid linked checkout.')
      assert(realpathSync(readFileSync(join(directory,'gitdir'),'utf8').trimEnd()) === join(path,'.git'), 'Invalid reverse link.')
      assert(git(path,['rev-parse','--verify','HEAD^{commit}']) === head && git(path,['rev-parse','--symbolic-full-name','HEAD']) === (branch ? 'refs/heads/' + branch : 'HEAD'), 'Checkout changed.')
      item.identity = checkoutIdentity(path,directory)
      if (operations.some(name => existsSync(join(directory,name))) || existsSync(join(shared,'packed-refs.lock'))) blockers.add('operation')
      if (existsSync(join(directory,'modules'))) blockers.add('submodule')
      const marker = ownershipMarker(directory)
      if (workspace || existsSync(marker)) {
        if (!workspace || workspace.kind !== 'project-worktree' || workspace.projectId !== project.id || workspace.branch !== branch || workspace.readiness !== 'ready' || !lstatSync(marker).isFile()) blockers.add('ownership')
        else {
          const owner = readJson(marker)
          if (owner.projectId !== project.id || owner.workspaceId !== workspace.id || owner.path !== path) blockers.add('ownership')
          item.owner = digest(owner)
        }
      }
      if (!blockers.size) {
        assertNoMounts(path)
        Object.assign(item,inspectFiles(path,blockers,realpathSync(store.root)))
      }
    }
  } catch { blockers.add('unsafe') }
  item.blockers = [...blockers].sort()
  item.id = digest([project.id,path,item.identity,head,branch])
  return item
}

// External shells and development servers are not necessarily Factory jobs.
// Only use visible working directories as an additional veto, never as proof of idleness.
function visibleWorkingDirectories() {
  if(process.platform!=='linux')return []
  const paths=[]
  for(const pid of readdirSync('/proc')) {
    if(!/^\d+$/.test(pid))continue
    try { paths.push(readlinkSync('/proc/'+pid+'/cwd')) } catch { /* inaccessible or already exited */ }
  }
  return paths
}

function snapshot(context, selectedPath) {
  const records = inventory(context.project)
  const {store} = context
  const current = {...context,workingDirectories:visibleWorkingDirectories(),projects:store.list('projects'),workspaces:store.list('workspaces'),allTasks:store.list('tasks')}
  return records.filter(record => !selectedPath || record.path === selectedPath).map(record => assess(current,record,records))
}

// Same-device renames preserve every dependency inode. Allocation is scoped
// per directory. Hard links can span directories, so never sum them as freed.
function preservationSpace(item) {
  return {
    action:'recover',dependencyBytesReleased:0,filesystemBytesReleased:null,
    dependencies:item.files.filter(file=>file.kind==='directory')
      .map(file=>({path:file.path,...file.tree.allocation})),
    pythonSources:item.files.filter(file=>/\.py[wi]?$/i.test(file.path)).length,
    pythonCaches:item.files.filter(file=>/(^|\/)__pycache__\/.*\.py[co]$/i.test(file.path)).length,
  }
}

function publicItem(item) {
  const {id,path,head,branch,detached,blockers} = item
  return {id,path,head,branch,detached,blockers,status:blockers.length ? 'blocked' : 'eligible',
    space:blockers.length ? null : preservationSpace(item),
    preserve:item.files.map(file => ({path:file.path,kind:file.kind,ignored:file.ignored}))}
}

function verifyCopy(directory, item, moved = false) {
  const manifest = readJson(join(directory,'manifest.json'))
  assert(digest(manifest.item) === digest(item), 'Preservation manifest changed.')
  const root = join(directory,'files')
  for (const entry of item.files) {
    if (entry.kind === 'directory') {
      if (moved) {
        const path = join(root,entry.path)
        assert(inside(root,path) && digest(dependencyState(path,statOf(root).dev,root)) === digest(entry.tree), 'Preserved dependency directory changed.')
      }
      continue
    }
    const path = join(root,entry.path), stat = lstatSync(path)
    assert((stat.mode & 0o7777) === entry.mode, 'Preserved permissions changed.')
    if (entry.kind === 'link') assert(stat.isSymbolicLink() && readlinkSync(path) === entry.target, 'Preserved link changed.')
    else assert(stat.isFile() && readRegular(path) === entry.sha256, 'Preserved content changed.')
  }
}

function preserve(context, item, key) {
  const state = realpathSync(context.store.root)
  const directory = join(state,'worktree-recovery-' + key)
  assert(!inside(item.path,directory), 'Unsafe preservation location.')
  for (const project of context.store.list('projects')) {
    if (inside(project.repository,directory)) git(project.repository,['check-ignore','-q','--',directory])
  }
  mkdirSync(directory,{mode:0o700})
  const root = join(directory,'files')
  mkdirSync(root,{mode:0o700})
  for (const entry of item.files) {
    if (entry.kind === 'directory') continue
    const source = join(item.path,entry.path), target = join(root,entry.path)
    assert(realpathSync(dirname(source)) === dirname(source) && inside(item.path,source) && inside(root,target), 'Unsafe preservation path.')
    mkdirSync(dirname(target),{recursive:true,mode:0o700})
    if (entry.kind === 'link') {
      assert(readlinkSync(source) === entry.target && safeLink(item.path,source,entry.target), 'Link changed.')
      symlinkSync(entry.target,target)
    } else {
      assert(readRegular(source,target) === entry.sha256, 'File changed during preservation.')
      chmodSync(target,entry.mode)
    }
  }
  writeJson(join(directory,'manifest.json'),{version:1,createdAt:now(),projectId:context.project.id,item})
  if (item.untrackedDraft) writeFileSync(join(directory,'draft-exclude'),'/' + draft + '\n',{flag:'wx',mode:0o600})
  verifyCopy(directory,item)
  return directory
}

function moveDependencies(directory, item, dependencies) {
  const root = join(directory,'files')
  for (const entry of dependencies) {
    const source = join(item.path,entry.path), target = join(root,entry.path)
    assert(inside(item.path,source) && inside(root,target) && realpathSync(source) === source, 'Unsafe dependency source.')
    mkdirSync(dirname(target),{recursive:true,mode:0o700})
    assert(realpathSync(dirname(target)) === dirname(target), 'Unsafe recovery parent.')
    const before = statOf(source)
    assert(before.isDirectory() && before.dev === statOf(dirname(target)).dev && digest(identity(before)) === digest(entry.tree.identity) && String(before.ctimeNs) === entry.ctime, 'Dependency identity changed.')
    assertNoMounts(item.path)
    assertNoMounts(source)
    assert(!lstatSync(target,{throwIfNoEntry:false}), 'Recovery destination exists.')
    // The private destination is exclusive. Never fall back to a recursive copy or deletion.
    renameSync(source,target)
    assert(digest(identity(statOf(target))) === digest(entry.tree.identity), 'Dependency move changed identity.')
  }
}

function recheck(context, item) {
  const current = snapshot(context,item.path)
  assert(current.length === 1 && !current[0].blockers.length && digest(current[0]) === digest(item), 'Cleanup candidate changed.')
}

// The durable intent lists every move before the first rename. On restart
// decide what is still outstanding from inode identities, not a progress counter.
function interruptedMoves(store,record){
  assert(record.pending && originalCheckoutPresent(record),'Original checkout unavailable.')
  const dir=join(realpathSync(store.root),'worktree-recovery-'+record.id)
  assert(realpathSync(dir)===dir,'Recovery directory changed.')
  const manifest=readJson(join(dir,'manifest.json'))
  const {item}=manifest
  assert(record.manifestDigest && digest(manifest)===record.manifestDigest &&
    manifest.projectId===record.projectId && item.path===record.pending.path &&
    digest(item.identity)===digest(record.pending.identity),'Recovery identity changed.')
  assertNoMounts(item.path)
  assertNoMounts(dir)
  const moves=[]
  for(const entry of item.files.filter(file=>file.kind==='directory')){
    const from=join(dir,'files',entry.path),to=join(item.path,entry.path)
    assert(inside(join(dir,'files'),from) && inside(item.path,to) &&
      realpathSync(dirname(to))===dirname(to),'Unsafe restoration path.')
    const saved=statOfOptional(from),live=statOfOptional(to)
    assert(Boolean(saved)!==Boolean(live) && (saved||live).isDirectory() &&
      digest(identity(saved||live))===digest(entry.tree.identity),'Refusing to overwrite changed dependencies.')
    if(saved){
      assert(realpathSync(from)===from,'Recovery path changed.')
      moves.push({from,to,identity:entry.tree.identity})
    }
  }
  return moves
}
function undoMoves(store,record,moves){
  for(const {from,to,identity:expected} of moves){
    assert(originalCheckoutPresent(record) && realpathSync(from)===from &&
      realpathSync(dirname(to))===dirname(to) && !statOfOptional(to) &&
      digest(identity(statOf(from)))===digest(expected),'Restore selection changed.')
    renameSync(from,to)
  }
  assert(!interruptedMoves(store,record).length,'Recovery incomplete.')
  store.put('worktree-removals',{...record,pending:{...record.pending,restored:true}})
}
export function restoreMoves(store,input,apply,lockWorkspace,active){
  const project=store.get('projects',input.projectId)
  return withWorktreeLock(project,'cleanup',()=>{
    const record=store.get('worktree-removals',input.recoveryId)
    assert(record.projectId===project.id && !record.pending?.restored,'Select a pending recovery.')
    const moves=interruptedMoves(store,record)
    const packet={projectId:project.id,recoveryId:record.id,paths:moves.map(m=>m.to),digest:digest([record,moves])}
    if(!apply)return packet
    assert(input.confirm===true && packet.digest===input.digest,'Confirm the current restoration.')
    const path=record.pending.path
    assert(!active(path,store.list('tasks').filter(t=>t.cwd===path),store.list('workspaces').filter(w=>w.path===path)),'Checkout busy.')
    const release=lockWorkspace(path)
    try{undoMoves(store,record,moves);return {...packet,restored:true}}finally{release()}
  })
}

function removeOne(context, item) {
  const {store,project,lockWorkspace} = context
  const result = {id:item.id,status:'failed'}
  let release, intent, phase = 'busy'
  try {
    release = lockWorkspace(item.path)
    phase = 'stale'
    recheck(context,item)
    phase = 'preservation'
    const key = id()
    const directory = preserve(context,item,key)
    result.recoveryId = key
    if (item.detached) {
      phase = 'reference'
      const ref = 'refs/engineer-factory/recovery/' + key
      git(project.repository,['update-ref',ref,item.head,'0'.repeat(item.head.length)])
      result.recoveryRef = ref
      assert(git(project.repository,['rev-parse','--verify',ref]) === item.head, 'Recovery reference changed.')
    }
    phase = 'preservation'
    verifyCopy(directory,item)
    const args = ['-c','core.fsmonitor=false']
    if (item.untrackedDraft) {
      const exclude = join(directory,'draft-exclude')
      assert(lstatSync(exclude).isFile() && readFileSync(exclude,'utf8') === '/' + draft + '\n', 'Draft exclusion changed.')
      // Only the verified root draft may be treated as ignored by this Git process.
      args.push('-c','core.excludesFile=' + exclude)
    }
    const removal = {id:key,projectId:project.id,workspaceId:item.workspace?.id || null,taskIds:item.taskIds}
    if (item.taskIds.length || item.files.some(file=>file.kind==='directory')) {
      phase = 'record'
      const pending = {...removal,at:now(),manifestDigest:digest(readJson(join(directory,'manifest.json'))),pending:{path:item.path,identity:item.identity}}
      store.put('worktree-removals',pending)
      assert(digest(store.get('worktree-removals',key)) === digest(pending), 'Removal history could not be verified.')
    }
    phase = 'stale'
    recheck(context,item)
    const dependencies = item.files.filter(file => file.kind === 'directory')
    if (dependencies.length) {
      phase = 'preservation'
      intent=store.get('worktree-removals',key)
      moveDependencies(directory,item,dependencies)
      verifyCopy(directory,item,true)
      phase = 'stale'
      // The only permitted change is the absence of the directories now in recovery.
      recheck(context,{...item,files:item.files.filter(file => file.kind !== 'directory')})
      for (const entry of dependencies) assert(!lstatSync(join(item.path,entry.path),{throwIfNoEntry:false}), 'Dependency directory reappeared.')
    }
    if (result.recoveryRef) assert(git(project.repository,['rev-parse','--verify',result.recoveryRef]) === item.head, 'Recovery reference changed.')
    assertNoMounts(item.path)
    phase = 'git'
    git(project.repository,[...args,'worktree','remove','--',item.path])
    result.status = 'removed'
    result.space=preservationSpace(item)
    phase = 'record'
    assert(!existsSync(item.path) && !inventory(project).some(record => record.path === item.path), 'Removal could not be confirmed.')
    store.put('worktree-removals',{...removal,at:now(),manifestDigest:digest(readJson(join(directory,'manifest.json')))})
    if (item.workspace) {
      const current = store.get('workspaces',item.workspace.id)
      assert(digest(current) === digest(item.workspace), 'Workspace record changed.')
      unlinkSync(store.path('workspaces',current.id))
    }
  } catch {
    result.reason=phase
    if(intent && result.status==='failed'){
      try{
        undoMoves(store,intent,interruptedMoves(store,intent))
        result.dependencies='restored'
      }catch{result.dependencies='manual_recovery_required'}
    }
  }
  finally { if (release) { try { release() } catch { result.reason ||= 'busy' } } }
  return result
}

export function cleanupWorktrees(store, input, apply, active, lockWorkspace) {
  const allowed = apply ? ['projectId','candidateIds','digest','confirm'] : ['projectId']
  assert(input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length === allowed.length && allowed.every(key => Object.hasOwn(input,key)) && typeof input.projectId === 'string' && /^[a-zA-Z0-9_-]+$/.test(input.projectId), 'Invalid cleanup request.')
  if (apply) assert(input.confirm === true && typeof input.digest === 'string' && Array.isArray(input.candidateIds) && input.candidateIds.length > 0 && input.candidateIds.every(value => typeof value === 'string') && new Set(input.candidateIds).size === input.candidateIds.length, 'Confirm a nonempty, unique cleanup selection.')
  const project = store.get('projects',input.projectId)
  const context = {store,project,active,lockWorkspace}
  function inspect() {
    let items
    try { items = snapshot(context) } catch { throw new Error('Unable to verify the registered Git worktree inventory.') }
    const fingerprint = digest([project.id,project.repository,items])
    if (!apply) return {projectId:project.id,digest:fingerprint,candidates:items.map(publicItem)}
    assert(fingerprint === input.digest, 'Cleanup preview expired. Request a new preview.')
    const selected = input.candidateIds.map(key => items.find(item => item.id === key))
    assert(selected.every(item => item && !item.blockers.length), 'Invalid or blocked cleanup selection.')
    return {projectId:project.id,results:selected.map(item => removeOne(context,item))}
  }
  if (!apply) return inspect()
  return withWorktreeLock(project,'cleanup',inspect)
}

// Only completed recoveries created with a bound manifest are eligible.
// Dependency trees have no trusted installation baseline and stay in recovery.
function recoveredCaches(store,projectId,record) {
  assert(record.projectId===projectId && record.manifestDigest && !record.pending,'Unavailable recovery.')
  const directory=join(realpathSync(store.root),'worktree-recovery-'+record.id)
  assert(realpathSync(directory)===directory,'Invalid recovery directory.')
  assertNoMounts(directory)
  const file=join(directory,'manifest.json')
  assert(lstatSync(file).isFile(),'Invalid recovery manifest.')
  const manifest=readJson(file)
  assert(manifest.projectId===projectId && digest(manifest)===record.manifestDigest,'Recovery manifest changed.')
  const root=join(directory,'files')
  const candidates=[]
  for(const entry of manifest.item.files){
    if(entry.kind!=='file' || !entry.ignored ||
      !/(^|\/)__pycache__\/[\w-]+\.cpython-\d{2,3}(?:\.opt-[12])?\.pyc$/.test(entry.path))continue
    const path=join(root,entry.path)
    const stat=statOfOptional(path)
    if(!stat)continue
    assert(inside(root,path) && realpathSync(path)===path && stat.isFile() && stat.nlink===1n &&
      stat.dev===statOf(directory).dev && readRegular(path)===entry.sha256,'Recovered cache changed.')
    const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    try{
      const header=Buffer.alloc(16)
      if(readSync(fd,header,0,16,0)!==16 || header.readUInt16LE(2)!==0x0a0d ||
        ![0,1,3].includes(header.readUInt32LE(4)))continue
    }finally{closeSync(fd)}
    candidates.push({path:entry.path,sha256:entry.sha256,identity:identity(stat),
      changed:String(stat.ctimeNs),allocatedBytes:Number(stat.blocks*512n)})
  }
  return candidates
}

function statOfOptional(path) {
  return lstatSync(path,{bigint:true,throwIfNoEntry:false})
}

export function recoveryCache(store,input,apply) {
  const {projectId,recoveryId}=input
  const project=store.get('projects',projectId)
  function inspect(){
    const record=store.get('worktree-removals',recoveryId)
    assert(record.id===recoveryId,'Recovery ID mismatch.')
    const candidates=recoveredCaches(store,project.id,record)
    const packet={projectId,recoveryId,manifestDigest:record.manifestDigest,candidates}
    const fingerprint=digest(packet)
    if(!apply)return {...packet,candidates:candidates.map(item=>({...item,digest:digest([fingerprint,item.path])}))}
    const entry=candidates.find(item=>item.path===input.path)
    assert(entry && input.confirm===true && input.digest===digest([fingerprint,entry.path]),'Confirm one unchanged recovery cache.')
    const path=join(realpathSync(store.root),'worktree-recovery-'+recoveryId,'files',entry.path)
    const parent=openSync(dirname(path),constants.O_DIRECTORY|constants.O_NOFOLLOW)
    try{
      const target='/proc/self/fd/'+parent+'/'+entry.path.split('/').at(-1)
      const stat=statOf(target)
      assert(realpathSync(target)===path && stat.isFile() && stat.nlink===1n &&
        digest(identity(stat))===digest(entry.identity) && String(stat.ctimeNs)===entry.changed,'Cache identity changed.')
      unlinkSync(target)
    }finally{closeSync(parent)}
    return {projectId,recoveryId,path:entry.path,status:'removed',allocatedBytes:entry.allocatedBytes,filesystemBytesReleased:null}
  }
  return apply?withWorktreeLock(project,'cache',inspect):inspect()
}
