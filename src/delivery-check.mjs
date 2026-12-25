import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { lstat, readFile, readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { assert, digest, now } from './files.mjs'

// Recognize work that was committed, pushed or merged outside Factory. Every
// repository access is a bounded read. Closure reuses task.organize.
const defaults = {
  command: 5000, run: 60_000, git: 4, github: 2, githubTimeout: 15_000,
  branches: 20, page: 50, commits: 200, candidates: 20, paths: 500, pulls: 30, merged: 3,
  fileBytes: 5 * 1024 * 1024, output: 20 * 1024 * 1024, shown: 100, remembered: 1000,
}
const readCommands = new Set(['rev-parse','for-each-ref','status','ls-files','ls-tree','rev-list','merge-base','log','cat-file','remote'])
const globals = ['--no-replace-objects','--literal-pathspecs','-c','core.fsmonitor=false','-c','core.quotePath=false',
  '-c','log.showSignature=false','-c','log.follow=false']
const logFormat = ['-z','--raw','--no-abbrev','--no-renames','--format=%x01%H %ct']
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const identifier = /^[a-zA-Z0-9_-]{1,128}$/
const closedStates = ['closed','archived']

class Unknown extends Error {
  constructor(reason) { super(reason); this.reason = reason }
}

function limiter(size) {
  let active = 0
  const waiting = []
  return async run => {
    if (active >= size) await new Promise(resolve => waiting.push(resolve))
    else active++
    try { return await run() }
    finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}

function gitEnvironment() {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/API_KEY|TOKEN|SECRET|PASSWORD/i.test(name) &&
    !/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|TRACE.*)$/.test(name)))
  return {...inherited, GIT_OPTIONAL_LOCKS:'0', GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0', LC_ALL:'C'}
}

// A merge can print one raw section per parent. The new object is always the
// value in that commit, so sections of the same commit can be combined.
function parseLog(raw) {
  const commits = new Map()
  for (const chunk of raw.split('\x01').slice(1)) {
    const header = /^([0-9a-f]{40,64}) (\d+)/.exec(chunk)
    if (!header) throw new Unknown('git_unavailable')
    const commit = commits.get(header[1]) || {sha:header[1], time:Number(header[2]), changes:new Map()}
    commits.set(commit.sha, commit)
    for (const [,ids,path] of chunk.matchAll(/:+(?:[0-7]{6} )+((?:[0-9a-f]{40,64} )+)[A-Z]+\d*\0([^\0]+)\0/g)) {
      const object = ids.trim().split(' ').at(-1)
      commit.changes.set(path, /^0+$/.test(object) ? null : object)
    }
  }
  return [...commits.values()]
}

const sameValues = (left, right) => [...right].every(([path,value]) => left.get(path) === value)

class DeliveryRun {
  constructor(service, project) {
    this.service = service
    this.limits = service.limits
    this.store = service.store
    this.project = project
    this.root = project.repository
    this.deadline = Date.now() + this.limits.run
    this.memo = new Map()
    this.branches = new Set()
    this.rows = this.store.taskRows()
    this.workspaces = new Map(this.store.list('workspaces').map(item => [item.id,item]))
  }

  once(key, build) {
    if (!this.memo.has(key)) this.memo.set(key, build())
    return this.memo.get(key)
  }

  // Identical reads are shared by every activity in this run.
  git(root, args) {
    return this.once('git:' + JSON.stringify([root,args]), () => this.service.gitSlot(async () => {
      assert(readCommands.has(args[0]) && (args[0] !== 'remote' || args[1] === 'get-url'), 'Unsupported Git read.')
      const remaining = this.deadline - Date.now()
      if (remaining <= 0) throw new Unknown('time_limit')
      try {
        const {stdout} = await this.service.execute('git', [...globals,'-C',root,...args], {encoding:'utf8',
          timeout:Math.min(this.limits.command, remaining), maxBuffer:this.limits.output, env:gitEnvironment()})
        return {code:0, stdout}
      } catch (error) {
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Unknown('git_output_limit')
        if (error.killed || error.code === 'ETIMEDOUT') throw new Unknown('git_timeout')
        if (typeof error.code === 'number') return {code:error.code, stdout:''}
        throw new Unknown('git_unavailable')
      }
    }))
  }
  async read(root, args) {
    const {code,stdout} = await this.git(root, args)
    if (code !== 0) throw new Unknown('git_unavailable')
    return stdout
  }

  prepare() {
    return this.once('prepare', async () => {
      const [format,refs,origin] = await Promise.all([
        this.read(this.root, ['rev-parse','--show-object-format']),
        this.read(this.root, ['for-each-ref','--format=%(objectname) %(objecttype) %(refname)','refs/heads','refs/remotes']),
        this.git(this.root, ['remote','get-url','origin']),
      ])
      this.format = format.trim() === 'sha256' ? 'sha256' : 'sha1'
      this.refs = new Map()
      for (const line of refs.split('\n').filter(Boolean)) {
        const [object,type,name] = line.split(' ')
        if (type === 'commit') this.refs.set(name, object)
      }
      this.slug = origin.code === 0 ?
        origin.stdout.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/)?.[1] || null : null
    })
  }

  blob(content) {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    return createHash(this.format).update('blob ' + bytes.length + '\0').update(bytes).digest('hex')
  }
  async exists(root, commit) {
    if (!sha.test(commit || '')) return false
    return (await this.git(root, ['cat-file','-e',commit + '^{commit}'])).code === 0
  }
  // Private clones keep their own objects. The registered repository comes first.
  async locate(commit, worktree) {
    if (await this.exists(this.root, commit)) return this.root
    if (worktree.status === 'present' && await this.exists(worktree.path, commit)) return worktree.path
    return null
  }
  async ancestor(root, older, newer) {
    if (older === newer) return true
    const {code} = await this.git(root, ['merge-base','--is-ancestor',older,newer])
    if (code > 1) throw new Unknown('git_unavailable')
    return code === 0
  }
  async within(older, newer, worktree) {
    if (older === newer) return true
    const root = await this.locate(newer, worktree)
    return Boolean(root) && await this.exists(root, older) && await this.ancestor(root, older, newer)
  }
  async tree(root, commit, paths) {
    const values = new Map(paths.map(path => [path,null]))
    if (!paths.length) return values
    const raw = await this.read(root, ['ls-tree','-z','--full-tree',commit,'--',...paths])
    for (const row of raw.split('\0').filter(Boolean)) {
      const at = row.indexOf('\t'), path = row.slice(at + 1)
      const [,type,object] = row.slice(0, at).split(' ')
      if (values.has(path)) values.set(path, type === 'blob' ? object : type + ':' + object)
    }
    return values
  }
  async history(tip, since, paths) {
    if (!paths.length) return {commits:[], limited:false}
    const commits = parseLog(await this.read(this.root, ['log',...logFormat,'--full-history','--diff-merges=separate',
      '--max-count=' + (this.limits.commits + 1),tip,'^' + since,'--',...paths]))
    return {commits, limited:commits.length > this.limits.commits}
  }

  worktree(cwd) {
    return this.once('worktree:' + cwd, async () => {
      if (!cwd || !existsSync(cwd)) return {status:'missing', dirty:[]}
      const top = await this.git(cwd, ['rev-parse','--show-toplevel'])
      let same = false
      try { same = top.code === 0 && realpathSync(top.stdout.trimEnd()) === realpathSync(cwd) } catch { /* Removed while reading. */ }
      if (!same) return {status:'unreadable', dirty:[]}
      const [head,name,status] = await Promise.all([
        this.read(cwd, ['rev-parse','--verify','HEAD^{commit}']),
        this.read(cwd, ['rev-parse','--symbolic-full-name','HEAD']),
        this.read(cwd, ['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=none','--no-renames']),
      ])
      const ref = name.trim()
      return {status:'present', path:cwd, head:head.trim(), branch:ref.startsWith('refs/heads/') ? ref.slice(11) : null,
        dirty:await this.dirty(cwd, status)}
    })
  }
  // An undefined object means that the content cannot be proven elsewhere.
  async dirty(cwd, status) {
    const entries = status.split('\0').filter(Boolean).map(row => ({x:row[0], y:row[1], path:row.slice(3)}))
    if (entries.length > this.limits.paths) return entries.map(({path}) => ({path, kind:'uncommitted', objects:[undefined]}))
    const staged = entries.filter(({x}) => ![' ','?'].includes(x)).map(({path}) => path)
    const index = new Map()
    if (staged.length) {
      for (const row of (await this.read(cwd, ['ls-files','-s','-z','--',...staged])).split('\0').filter(Boolean)) {
        const at = row.indexOf('\t')
        index.set(row.slice(at + 1), row.slice(0, at).split(' ')[1])
      }
    }
    const result = []
    for (const {x,y,path} of entries) {
      const conflict = x === 'U' || y === 'U' || x + y === 'AA' || x + y === 'DD'
      const objects = []
      if (conflict) objects.push(undefined)
      else {
        if (![' ','?'].includes(x)) objects.push(index.get(path) ?? null)
        if (y !== ' ') objects.push(await this.disk(cwd, path))
      }
      result.push({path, kind:x === '?' ? 'untracked' : 'uncommitted', objects})
    }
    return result
  }
  async disk(cwd, path) {
    if (path.includes('\ufffd') || path.endsWith('/')) return undefined
    const file = join(cwd, path)
    try {
      const stat = await lstat(file)
      if (stat.isSymbolicLink()) return this.blob(await readlink(file, {encoding:'buffer'}))
      if (!stat.isFile() || stat.size > this.limits.fileBytes) return undefined
      return this.blob(await readFile(file))
    } catch (error) {
      return ['ENOENT','ENOTDIR'].includes(error.code) ? null : undefined
    }
  }

  async api(endpoint) {
    return this.service.githubSlot(async () => {
      const remaining = this.deadline - Date.now()
      if (remaining <= 0) throw new Unknown('time_limit')
      let output
      try {
        output = await this.service.run('gh', ['api','--method','GET','--hostname','github.com',endpoint],
          {encoding:'utf8', timeout:Math.min(this.limits.githubTimeout, remaining), maxBuffer:this.limits.output,
            env:this.service.local.githubEnvironment()})
      } catch (error) {
        // Provider diagnostics can contain account details. Return a fixed reason only.
        throw new Unknown(error.killed || error.code === 'ETIMEDOUT' ? 'github_timeout' : 'github_unavailable')
      }
      try { return JSON.parse(output.stdout) } catch { throw new Unknown('github_invalid_response') }
    })
  }
  // One request per branch. Selection by base and activity happens afterwards.
  pulls(branch) {
    return this.once('pulls:' + branch, async () => {
      if (!this.slug) throw new Unknown('github_remote_unsupported')
      if (this.service.local.connectionStatus().github.status === 'login_required') throw new Unknown('github_login_required')
      if (this.branches.size >= this.limits.branches) throw new Unknown('github_limit')
      this.branches.add(branch)
      const owner = this.slug.split('/')[0]
      const rows = await this.api('repos/' + this.slug + '/pulls?head=' + encodeURIComponent(owner + ':' + branch) +
        '&state=all&sort=created&direction=desc&per_page=' + this.limits.pulls)
      if (!Array.isArray(rows)) throw new Unknown('github_invalid_response')
      if (rows.length >= this.limits.pulls) throw new Unknown('pull_request_ambiguous')
      return rows.map(row => {
        if (!Number.isSafeInteger(row?.number) || !['open','closed'].includes(row.state) || !sha.test(row.head?.sha || '') ||
            typeof row.head.ref !== 'string' || typeof row.base?.ref !== 'string') throw new Unknown('github_invalid_response')
        const own = [row.head.repo,row.base.repo].every(repo => repo?.full_name?.toLowerCase() === this.slug.toLowerCase())
        return {number:row.number, state:row.state === 'open' ? 'open' : row.merged_at ? 'merged' : 'closed', headSha:row.head.sha,
          base:row.base.ref, url:'https://github.com/' + this.slug + '/pull/' + row.number,
          own:own && row.head.ref === branch, endedAt:row.merged_at || row.closed_at || null}
      })
    })
  }
  async pullFor(branch, base, createdAt) {
    if (!branch) return {status:'unknown', reason:'branch_unknown', pulls:[]}
    if (!base) return {status:'unknown', reason:'base_unknown', pulls:[]}
    let rows
    try { rows = await this.pulls(branch) }
    catch (error) {
      if (error instanceof Unknown) return {status:'unknown', reason:error.reason, pulls:[]}
      throw error
    }
    const matching = rows.filter(row => row.own && row.base === base)
    if (rows.length && !matching.length) return {status:'unknown', reason:'pull_request_other_target', pulls:[]}
    // A pull request that ended before this activity existed cannot deliver it.
    const current = matching.filter(row => row.state === 'open' || !(Date.parse(row.endedAt) < createdAt * 1000))
    const open = current.filter(row => row.state === 'open')
    if (open.length > 1) return {status:'unknown', reason:'pull_request_ambiguous', pulls:[]}
    if (open.length) return {status:'confirmed', pulls:open}
    const merged = current.filter(row => row.state === 'merged').sort((a,b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))
    if (merged.length) return {status:'confirmed', pulls:merged.slice(0, this.limits.merged)}
    return current.length ? {status:'confirmed', pulls:current.slice(0, 1)} : {status:'none', pulls:[]}
  }
  async headValues(pull, worktree, paths) {
    if (!paths.length) return new Map()
    const root = await this.locate(pull.headSha, worktree)
    if (root) return this.tree(root, pull.headSha, paths)
    const remote = await this.once('tree:' + pull.headSha, async () => {
      const value = await this.api('repos/' + this.slug + '/git/trees/' + pull.headSha + '?recursive=1')
      if (!Array.isArray(value?.tree)) throw new Unknown('github_invalid_response')
      if (value.truncated !== false) throw new Unknown('github_tree_truncated')
      return new Map(value.tree.filter(item => item.type === 'blob').map(item => [item.path,item.sha]))
    })
    return new Map(paths.map(path => [path,remote.get(path) ?? null]))
  }

  // The reviewed content is the last applied content per path of this activity.
  reviewed(task) {
    const applied = []
    for (const key of task.proposalIds || []) {
      let proposal
      try { proposal = this.store.get('proposals', key) }
      catch (error) { if (error.code === 'ENOENT') throw new Unknown('proposal_unavailable'); throw error }
      if (proposal.taskId === task.id && proposal.status === 'applied' && proposal.target === 'workspace' && proposal.root === task.cwd) applied.push(proposal)
    }
    const time = item => item.appliedAt || item.decision?.at || item.createdAt || ''
    applied.sort((a,b) => time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0)
    const values = new Map(), previous = new Map()
    for (const {changes} of applied) for (const {path,before,after} of changes) {
      if (!previous.has(path)) previous.set(path, new Set([before === null ? null : this.blob(before)]))
      values.set(path, after === null ? null : this.blob(after))
    }
    if (values.size > this.limits.paths) throw new Unknown('reviewed_path_limit')
    return {values, previous}
  }
  // Registered checkouts can record their own branch as the base and revisions can
  // record a commit. Only a known, different branch identifies a base.
  base(task, branch) {
    return [task.baseBranch,this.project.baseBranch].find(name => typeof name === 'string' && name && name !== branch &&
      (this.refs.has('refs/heads/' + name) || this.refs.has('refs/remotes/origin/' + name))) || null
  }
  // A merge that exists only in the local base has not been delivered. The local
  // base counts only when no remote base is known.
  baseTips(base) {
    const ref = ['refs/remotes/origin/' + base,'refs/heads/' + base].find(name => this.refs.has(name))
    return base && ref ? [{ref, sha:this.refs.get(ref)}] : []
  }
  // Decide delivery and reversal from the history of this ref alone.
  async verdict(tip, since, values, previous, createdAt) {
    const paths = [...values.keys()]
    const {commits,limited} = await this.history(tip.sha, since, paths)
    const matching = commits.filter(commit => commit.time >= createdAt && sameValues(values, commit.changes))
    const found = []
    for (const commit of matching.slice(0, this.limits.candidates)) {
      if (sameValues(await this.tree(this.root, commit.sha, paths), values)) found.push(commit)
    }
    const incomplete = limited || matching.length > this.limits.candidates
    if (!found.length) return {status:'absent', limited:incomplete}
    const current = await this.tree(this.root, tip.sha, paths)
    if (sameValues(current, values)) return {status:'delivered', ref:tip.ref, commit:found.at(-1).sha}
    const restores = (path,value) => previous.get(path)?.has(value) && !previous.get(path).has(values.get(path))
    if ([...current].some(([path,value]) => restores(path, value))) return {status:'reverted'}
    const restored = commits.filter(commit => [...commit.changes].some(([path,value]) => restores(path, value)))
    for (const commit of found) {
      let kept = true
      for (const other of restored) {
        if (!await this.ancestor(this.root, other.sha, commit.sha)) { kept = false; break }
      }
      if (kept) return {status:'delivered', ref:tip.ref, commit:commit.sha}
    }
    return {status:'reverted'}
  }

  async risk(task, {worktree,branch,tips,since,pull}) {
    const claims = [], items = []
    let commits = 0, limited = false
    for (const {path,kind,objects} of worktree.dirty) for (const object of objects) claims.push({path, kind, object})
    const queue = [worktree.head,branch && this.refs.get('refs/heads/' + branch),await this.cloneTip(worktree, branch)]
    const seen = new Set()
    for (const tip of queue) {
      if (!tip || seen.has(tip)) continue
      seen.add(tip)
      if (pull && pull.state !== 'closed' && await this.within(tip, pull.headSha, worktree)) continue
      const root = await this.locate(tip, worktree)
      if (!root) throw new Unknown('git_unavailable')
      let known = []
      if (root === this.root) known = ['--not','--remotes',...tips.map(item => item.sha)]
      else if (await this.exists(root, task.baseSha)) {
        known = ['--not',task.baseSha]
        // A private clone has no remote refs. Check its starting point in the registered repository.
        if (await this.exists(this.root, task.baseSha)) queue.push(task.baseSha)
      }
      const missing = parseLog(await this.read(root, ['log',...logFormat,'--diff-merges=combined',
        '--max-count=' + (this.limits.commits + 1),tip,...known,'--']))
      if (!missing.length) continue
      commits += missing.length
      const paths = [...new Set(missing.flatMap(commit => [...commit.changes.keys()]))]
      if (missing.length > this.limits.commits || paths.length > this.limits.paths) { limited = true; continue }
      for (const [path,object] of await this.tree(root, tip, paths)) claims.push({path, kind:'unpushed', object})
    }
    const provable = claims.filter(claim => claim.object !== undefined)
    const paths = [...new Set(provable.map(claim => claim.path))]
    const proofs = []
    if (paths.length > this.limits.paths) limited = true
    else if (paths.length) {
      for (const tip of tips) {
        const current = await this.tree(this.root, tip.sha, paths)
        const past = since ? (await this.history(tip.sha, task.baseSha, paths)).commits : []
        proofs.push(({path,object}) => current.get(path) === object ||
          past.some(commit => commit.changes.has(path) && commit.changes.get(path) === object))
      }
      if (pull && pull.state !== 'closed') {
        try {
          const head = await this.headValues(pull, worktree, paths)
          proofs.push(({path,object}) => head.get(path) === object)
        } catch (error) { if (!(error instanceof Unknown)) throw error }
      }
    }
    for (const claim of claims) {
      if (claim.object !== undefined && proofs.some(proof => proof(claim))) continue
      if (!items.some(item => item.path === claim.path && item.kind === claim.kind)) items.push({path:claim.path, kind:claim.kind})
    }
    return {items, commits, limited}
  }
  async cloneTip(worktree, branch) {
    if (worktree.status !== 'present' || !branch) return null
    const {code,stdout} = await this.git(worktree.path, ['rev-parse','--verify','--quiet','refs/heads/' + branch + '^{commit}'])
    return code === 0 ? stdout.trim() : null
  }

  // Operator edits after the review are accepted only on the activity branch itself.
  async changedAfterReview(task, {worktree,branch,tips,pull,values,risk,peers}) {
    if (!pull || pull.state === 'closed' || worktree.status !== 'present' || worktree.dirty.length || worktree.branch !== branch ||
        risk.items.length || risk.limited) return false
    const root = await this.locate(pull.headSha, worktree)
    if (!root || !await this.within(worktree.head, pull.headSha, worktree)) return false
    const approved = task.plan?.approval ? [...values.keys()].filter(path => task.plan.paths?.includes(path)) : []
    if (!approved.length) return false
    let from = null
    if (await this.exists(root, task.baseSha) && await this.ancestor(root, task.baseSha, pull.headSha)) from = task.baseSha
    else if (!peers.some(peer => peer.plan?.paths?.some(path => values.has(path)))) {
      for (const tip of tips) {
        if (!await this.exists(root, tip.sha)) continue
        const {code,stdout} = await this.git(root, ['merge-base',tip.sha,pull.headSha])
        if (code === 0) { from = stdout.trim(); break }
      }
    }
    if (!from) return false
    const [before,after] = await Promise.all([this.tree(root, from, approved),this.tree(root, pull.headSha, approved)])
    return approved.every(path => before.get(path) !== after.get(path))
  }

  peers(task, branch) {
    return this.rows.filter(row => row.id !== task.id && row.projectId === task.projectId &&
      (row.cwd === task.cwd || branch && this.workspaces.get(row.workspaceId)?.branch === branch))
      .map(row => this.once('task:' + row.id, () => this.store.get('tasks', row.id))).filter(peer => peer.target === 'workspace')
  }

  async evaluate(task) {
    const item = {id:task.id, title:task.title, state:'undetermined', eligible:false, preselected:false, changedAfterReview:false,
      differingPaths:[], atRisk:[], atRiskCount:0, sharedWith:[], reasons:[], pullStatus:'unknown', pull:null, evidence:{},
      taskDigest:digest(task), checkedAt:now()}
    try { await this.classify(task, item) }
    catch (error) {
      item.state = 'undetermined'
      item.eligible = item.preselected = item.changedAfterReview = false
      this.reason(item, error instanceof Unknown ? error.reason : 'check_failed')
    }
    return item
  }
  reason(item, value) { if (value && !item.reasons.includes(value)) item.reasons.push(value) }

  async classify(task, item) {
    if (task.target === 'read') {
      item.state = 'no_changes'
      this.reason(item, 'read_only_activity')
      return
    }
    if (task.target !== 'workspace') throw new Unknown('unsupported_target')
    await this.prepare()
    const branch = task.branch || this.workspaces.get(task.workspaceId)?.branch || null
    const peers = this.peers(task, branch)
    item.sharedWith = peers.filter(peer => !closedStates.includes(peer.organization?.state)).map(peer => peer.id)
    const {values,previous} = this.reviewed(task)
    const paths = [...values.keys()]
    const createdAt = Math.floor(Date.parse(task.createdAt) / 1000) || 0
    const base = this.base(task, branch)
    const tips = this.baseTips(base)
    const worktree = await this.worktree(task.cwd)
    const originRoot = await this.locate(task.baseSha, worktree)
    const since = originRoot === this.root
    if (originRoot) for (const [path,value] of await this.tree(originRoot, task.baseSha, paths)) previous.get(path).add(value)
    // Content equal to an earlier state proves nothing about this activity.
    const effective = Boolean(originRoot) && paths.some(path => !previous.get(path).has(values.get(path)))
    const localTip = branch && (this.refs.get('refs/heads/' + branch) || await this.cloneTip(worktree, branch)) || null
    const remoteTip = branch && this.refs.get('refs/remotes/origin/' + branch) || null
    const contains = async tip => tip && paths.length ? sameValues(await this.tree(await this.locate(tip, worktree), tip, paths), values) : null
    item.evidence = {branch, base, baseRefs:tips, reviewedPaths:paths, head:worktree.head || null,
      worktree:worktree.status === 'present' ? worktree.dirty.length ? 'dirty' : 'clean' : worktree.status,
      localBranch:localTip, remoteBranch:remoteTip,
      contentInBranch:await contains(localTip), contentInRemoteBranch:await contains(remoteTip), contentInBase:false,
      localDigest:digest([worktree.head || null,worktree.dirty.map(({path,kind,objects}) => [path,kind,objects.map(object => object === undefined ? 'unreadable' : object)])]),
      proof:null}
    if (!base) this.reason(item, 'base_unknown')
    if (worktree.status !== 'present') this.reason(item, 'worktree_' + worktree.status)
    if (!paths.length) this.reason(item, 'no_reviewed_content')
    else if (!originRoot) this.reason(item, 'activity_base_unavailable')
    else if (!effective) this.reason(item, 'no_net_change')

    const lookup = await this.pullFor(branch, base, createdAt)
    item.pullStatus = lookup.status
    this.reason(item, lookup.reason)
    let pull = lookup.pulls[0] || null, head = null, headMatch = false
    for (const candidate of lookup.pulls) {
      if (!paths.length) break
      let content
      try { content = await this.headValues(candidate, worktree, paths) }
      catch (error) {
        if (!(error instanceof Unknown)) throw error
        this.reason(item, error.reason)
        continue
      }
      if (candidate === pull) head = content
      if (effective && sameValues(content, values)) { pull = candidate; head = content; headMatch = true; break }
    }
    if (pull) item.pull = {number:pull.number, state:pull.state, url:pull.url, base:pull.base, headSha:pull.headSha}

    const risk = await this.risk(task, {worktree, branch, tips, since, pull})
    item.atRisk = risk.items.slice(0, this.limits.shown)
    item.atRiskCount = risk.items.length
    item.evidence.unpushedCommits = risk.commits
    if (risk.items.length) this.reason(item, 'local_work_at_risk')
    if (risk.limited) this.reason(item, 'local_work_limit')

    let limited = risk.limited, proof = null, reverted = false
    const inspectBase = async content => {
      const verdicts = []
      for (const tip of tips) verdicts.push(await this.verdict(tip, task.baseSha, content, previous, createdAt))
      if (verdicts.some(verdict => verdict.limited)) { limited = true; this.reason(item, 'history_limit') }
      if (verdicts.some(verdict => verdict.status === 'reverted')) reverted = true
      return verdicts.find(verdict => verdict.status === 'delivered') || null
    }
    if (effective && since) {
      const delivered = await inspectBase(values)
      if (delivered && !reverted) {
        proof = {kind:'base', ref:delivered.ref, commit:delivered.commit}
        item.evidence.contentInBase = true
      }
    }
    if (!reverted && !proof && pull && pull.state !== 'closed') {
      if (headMatch) proof = {kind:'pull_request', commit:pull.headSha}
      else if (effective && head && await this.changedAfterReview(task, {worktree, branch, tips, pull, values, risk, peers})) {
        if (pull.state === 'merged' && since) await inspectBase(head)
        if (!reverted) {
          item.changedAfterReview = true
          item.differingPaths = paths.filter(path => head.get(path) !== values.get(path))
          proof = {kind:'changed_after_review', commit:pull.headSha}
        }
      }
    }
    item.evidence.proof = proof

    if (reverted) this.reason(item, 'base_reverted')
    else if (proof?.kind === 'base') item.state = 'merged'
    else if (pull?.state === 'open') {
      item.state = 'pull_request_open'
      if (!proof) this.reason(item, 'content_not_proven')
    } else if (pull?.state === 'merged') {
      if (proof) item.state = 'merged'
      else this.reason(item, 'content_not_proven')
    } else if (pull) this.reason(item, 'pull_request_closed')
    else if (await this.pushed(remoteTip, task, since, tips, paths)) {
      if (item.pullStatus === 'none') item.state = 'pushed_without_pull_request'
      else this.reason(item, 'pushed_pull_request_unknown')
    } else if (risk.items.length) item.state = 'local_changes_only'
    else if (!effective && originRoot && worktree.status === 'present' && !worktree.dirty.length) item.state = 'no_changes'
    else if (paths.length) this.reason(item, 'content_not_proven')
    if (limited && !proof && item.state !== 'pull_request_open') item.state = 'undetermined'
    if (pull?.state === 'closed') this.reason(item, 'pull_request_closed')

    const busy = ['running','queued'].includes(task.status) || Boolean(task.currentResearch) || this.service.busy(task)
    if (busy) this.reason(item, 'activity_active')
    item.eligible = Boolean(proof) && ['merged','pull_request_open'].includes(item.state) && !risk.items.length && !risk.limited &&
      worktree.status !== 'unreadable' && !busy
    item.preselected = item.eligible && item.state === 'merged' && !item.changedAfterReview && !item.sharedWith.length &&
      (!pull || pull.state === 'merged')
  }
  // A remote branch counts only when it carries commits of its own on the reviewed paths.
  async pushed(remoteTip, task, since, tips, paths) {
    if (!remoteTip || !since || !paths.length) return false
    return Boolean((await this.read(this.root, ['rev-list','--max-count=1',remoteTip,'^' + task.baseSha,
      ...tips.map(tip => '^' + tip.sha),'--',...paths])).trim())
  }
}

function checkFields(input, required, optional = []) {
  assert(input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).every(key => required.includes(key) || optional.includes(key)) &&
    required.every(key => Object.hasOwn(input, key)), 'Invalid delivery check input.')
}
function checkIds(ids, limit) {
  assert(Array.isArray(ids) && ids.length >= 1 && ids.length <= limit && new Set(ids).size === ids.length &&
    ids.every(key => typeof key === 'string' && identifier.test(key)), 'Select between 1 and ' + limit + ' distinct activities.')
}

export class DeliveryCheck {
  constructor({store,command,local,run,busy = () => false,execute = promisify(execFile),limits = {}}) {
    Object.assign(this, {store, command, local, run, busy, execute, limits:{...defaults,...limits}})
    this.gitSlot = limiter(this.limits.git)
    this.githubSlot = limiter(this.limits.github)
    this.latest = new Map()
  }
  project(key) {
    assert(typeof key === 'string' && identifier.test(key) && existsSync(this.store.path('projects', key)), 'Select a registered project.')
    return this.store.get('projects', key)
  }
  async inspect(project, ids) {
    const rows = new Map(this.store.taskRows().map(row => [row.id,row]))
    const selected = ids.map(key => {
      const row = rows.get(key)
      assert(row?.projectId === project.id, 'Select activities from this project.')
      assert(!closedStates.includes(row.organization), 'Select open activities.')
      return {row, task:this.store.get('tasks', key)}
    })
    const run = new DeliveryRun(this, project)
    const items = await Promise.all(selected.map(({task}) => run.evaluate(task)))
    items.forEach((item,index) => {
      this.latest.delete(item.id)
      this.latest.set(item.id, {item, row:selected[index].row})
    })
    while (this.latest.size > this.limits.remembered) this.latest.delete(this.latest.keys().next().value)
    return items
  }
  async check(input) {
    checkFields(input, ['projectId'], ['ids','offset'])
    const project = this.project(input.projectId)
    const offset = input.offset ?? 0
    assert(Number.isSafeInteger(offset) && offset >= 0, 'Invalid delivery check offset.')
    if (input.ids !== undefined) {
      checkIds(input.ids, this.limits.page)
      assert(input.offset === undefined, 'Choose activities or an offset.')
    }
    const all = input.ids || this.store.taskRows().filter(row => row.projectId === project.id && !closedStates.includes(row.organization)).map(row => row.id)
    const ids = all.slice(offset, offset + this.limits.page)
    const items = await this.inspect(project, ids)
    return {projectId:project.id, checkedAt:now(), total:all.length, offset,
      ...(input.ids === undefined && {listDigest:digest(['open-activities',project.id,all])}),
      nextOffset:offset + ids.length < all.length ? offset + ids.length : null, items}
  }
  async packet(projectId, ids) {
    const project = this.project(projectId)
    checkIds(ids, this.limits.page)
    const items = await this.inspect(project, ids)
    const evidence = items.map(({checkedAt,...item}) => item).sort((a,b) => a.id < b.id ? -1 : 1)
    return {items, digest:digest(['outside-delivery',project.id,evidence])}
  }
  async preview(input) {
    checkFields(input, ['projectId','ids'])
    const packet = await this.packet(input.projectId, input.ids)
    return {projectId:input.projectId, checkedAt:now(), digest:packet.digest, items:packet.items}
  }
  async close(input) {
    checkFields(input, ['projectId','ids','selectedIds','digest','confirm','note'])
    assert(input.confirm === true, 'Confirm the displayed closure.')
    assert(typeof input.note === 'string' && input.note.trim() && input.note.length <= 1000, 'Provide a closure reason of at most 1000 characters.')
    checkIds(input.ids, this.limits.page)
    checkIds(input.selectedIds, this.limits.page)
    assert(input.selectedIds.every(key => input.ids.includes(key)), 'Select activities from the displayed preview.')
    const packet = await this.packet(input.projectId, input.ids)
    assert(typeof input.digest === 'string' && packet.digest === input.digest, 'Delivery evidence changed. Review a new preview.')
    const selected = input.selectedIds.map(key => packet.items.find(item => item.id === key))
    assert(selected.every(item => item.eligible), 'Select only eligible activities.')
    const current = item => digest(this.store.get('tasks', item.id)) === item.taskDigest
    assert(selected.every(current), 'An activity changed. Review a new preview.')
    const results = []
    for (const item of selected) {
      try {
        assert(current(item), 'Activity changed.')
        await this.command('task.organize', {id:item.id, action:'close', note:closureNote(input.note, item)})
        results.push({id:item.id, status:'closed'})
      } catch { results.push({id:item.id, status:'failed', reason:'activity_changed_or_active'}) }
    }
    return {projectId:input.projectId, results}
  }
  // Read the last result from memory. This never reaches Git or GitHub.
  projection(key, detail = false) {
    const saved = this.latest.get(key)
    if (!saved) return {}
    const {item} = saved
    const stale = this.store.rows?.get(key) !== saved.row
    if (detail) return {outsideDelivery:{...structuredClone(item), stale}}
    const {state,eligible,changedAfterReview,atRiskCount,pullStatus,checkedAt} = item
    return {outsideDelivery:{state, eligible, changedAfterReview, atRiskCount, pullStatus, checkedAt, stale,
      pull:item.pull && {number:item.pull.number, state:item.pull.state, url:item.pull.url}, shared:item.sharedWith.length > 0, reasons:[...item.reasons]}}
  }
}

function closureNote(note, item) {
  const {proof} = item.evidence
  const facts = ['Outside delivery: ' + item.state + '.','Evidence commit: ' + proof.commit + (proof.ref ? ' on ' + proof.ref : '') + '.']
  if (item.pull) facts.push('Pull request #' + item.pull.number + ' (' + item.pull.state + ') at ' + item.pull.headSha + '.')
  if (item.changedAfterReview) facts.push('Delivered with changes after review.')
  if (item.sharedWith.length) facts.push('Shared branch or worktree.')
  return note.trim() + '\n\n' + facts.join(' ').slice(0, 900)
}
