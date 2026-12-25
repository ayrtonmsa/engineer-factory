import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { DeliveryCheck } from '../src/delivery-check.mjs'
import { dispatch, tools } from '../factory/assistant-actions.mjs'
import { Closed } from '../factory/local-dialog.mjs'
import { git, now, workspaceDigest } from '../src/files.mjs'
import { buildProposal, decideProposal } from '../src/proposals.mjs'
import { makeSut as makeBase } from './parity-fixture.mjs'

const slug = 'acme/widget'

function makeSut(t) {
  const sut = makeBase(t)
  const {app,repository,root} = sut
  git(repository, ['remote','add','origin','https://github.com/' + slug + '.git'])
  mkdirSync(join(root,'data','github'), {recursive:true})
  writeFileSync(join(root,'data','github','hosts.yml'), 'synthetic fixture')
  const pulls = [], trees = new Map(), requests = []
  app.connectors.run = async (command, args) => {
    assert.equal(command, 'gh')
    requests.push(args)
    if (sut.offline) throw new Error('private-provider-detail')
    const endpoint = args.at(-1)
    if (endpoint.includes('/git/trees/')) return {stdout:JSON.stringify(trees.get(endpoint.match(/trees\/([a-f0-9]+)/)[1]))}
    const head = new URL('https://fixture.invalid/' + endpoint).searchParams.get('head')
    return {stdout:JSON.stringify(pulls.filter(item => 'acme:' + item.head.ref === head))}
  }
  function activity({name = 'feature/one', files = {'file.txt':'reviewed'}, sharing, baseBranch = 'develop'} = {}) {
    const {store} = app
    const cwd = sharing?.cwd || join(root,'trees',name.replaceAll('/','-'))
    if (!sharing) git(repository, ['worktree','add','-b',name,cwd,'develop'])
    const workspaceId = sharing?.workspaceId || randomUUID()
    const baseSha = git(cwd, ['rev-parse','HEAD'])
    if (!sharing) store.put('workspaces', {id:workspaceId, projectId:sut.project.id, path:cwd, branch:name, base:baseSha, createdAt:now()})
    const key = randomUUID()
    const task = {...store.get('tasks',sut.task.id), id:key, objectiveId:key, title:'Synthetic ' + name, workspaceId, cwd, branch:name,
      baseBranch:typeof baseBranch === 'function' ? baseBranch(baseSha) : baseBranch, baseSha, createdAt:now(), proposalIds:[],
      status:'ready_for_manual_review', plan:{paths:Object.keys(files), approval:{note:'Fixture approval'}, digest:'plan'}}
    return apply(task, files)
  }
  function apply(task, files) {
    const {store} = app
    const proposal = buildProposal(task, sut.project, task.cwd, {title:'Reviewed change', reason:'Fixture',
      changes:Object.entries(files).map(([path,content]) => ({path,content}))}, Object.keys(files))
    store.put('proposals', proposal)
    decideProposal(store, proposal, 'approve', proposal.digest, 'Fixture approval')
    task.proposalIds.push(proposal.id)
    task.baseline = task.finalDigest = workspaceDigest(task.cwd)
    return store.put('tasks', task)
  }
  function pull(task, state, headSha, overrides = {}) {
    const repo = {full_name:slug}
    const value = {number:7, state:state === 'open' ? 'open' : 'closed', merged_at:state === 'merged' ? new Date(Date.now() + 1000).toISOString() : null,
      closed_at:state === 'open' ? null : new Date(Date.now() + 1000).toISOString(),
      head:{ref:task.branch, sha:headSha, repo}, base:{ref:'develop', repo}, ...overrides}
    pulls.push(value)
    return value
  }
  const check = async task => (await app.command('task.delivery-check', {projectId:sut.project.id, ids:[task.id]})).items[0]
  const preview = (...tasks) => app.command('task.delivery-close-preview', {projectId:sut.project.id, ids:tasks.map(task => task.id)})
  const close = (view, tasks, extra = {}) => app.command('task.delivery-close', {projectId:sut.project.id, ids:view.items.map(item => item.id),
    selectedIds:tasks.map(task => task.id), digest:view.digest, confirm:true, note:'Delivered by hand', ...extra})
  return Object.assign(sut, {pulls, trees, requests, activity, apply, pull, check, preview, close})
}

function commit(cwd, files = {}, message = 'Fixture change') {
  for (const [path,content] of Object.entries(files)) writeFileSync(join(cwd,path), content)
  git(cwd, ['add','-A'])
  git(cwd, ['commit','-m',message])
  return git(cwd, ['rev-parse','HEAD'])
}
const track = (sut, name, commitSha) => git(sut.repository, ['update-ref','refs/remotes/origin/' + name,commitSha])
const merge = (sut, branch) => {
  git(sut.repository, ['merge','--no-ff','-m','Merge fixture',branch])
  return git(sut.repository, ['rev-parse','HEAD'])
}
const state = (sut, task) => [sut.repository,task.cwd].map(cwd => [git(cwd,['for-each-ref']),git(cwd,['rev-parse','HEAD']),
  git(cwd,['status','--porcelain']),readFileSync(git(cwd,['rev-parse','--path-format=absolute','--git-path','index'])).toString('base64')])

for (const kind of ['merge','squash','rebase']) {
  test('recognizes a ' + kind + ' by content without changing the project', async t => {
    const sut = makeSut(t)
    const task = sut.activity({files:{'file.txt':'reviewed','new.txt':'added'}})
    git(task.cwd, ['add','file.txt']); git(task.cwd, ['commit','-m','First'])
    const tip = commit(task.cwd)
    commit(sut.repository, {'other.txt':'parallel work'})
    if (kind === 'merge') merge(sut, task.branch)
    if (kind === 'squash') { git(sut.repository, ['merge','--squash',task.branch]); commit(sut.repository) }
    if (kind === 'rebase') git(sut.repository, ['cherry-pick',tip + '~1',tip])
    commit(sut.repository, {'file.txt':'later edit'})
    const before = state(sut, task)
    const item = await sut.check(task)
    assert.equal(item.state, 'merged', JSON.stringify(item))
    assert.equal(item.eligible, true)
    assert.equal(item.preselected, true)
    assert.deepEqual(item.atRisk, [])
    assert.equal(item.evidence.proof.kind, 'base')
    assert.ok(item.checkedAt)
    assert.deepEqual(state(sut, task), before)
  })
}

test('a real revert on the remote base is undetermined', async t => {
  const sut = makeSut(t), task = sut.activity()
  commit(task.cwd)
  merge(sut, task.branch)
  const reverted = commit(sut.repository, {'file.txt':'before'})
  track(sut, 'develop', reverted)
  git(sut.repository, ['reset','--hard','HEAD~1'])
  const item = await sut.check(task)
  assert.equal(item.state, 'undetermined')
  assert.ok(item.reasons.includes('base_reverted'))
  assert.equal(item.eligible, false)
})

test('a stale or diverged local base does not look like a revert', async t => {
  const sut = makeSut(t), task = sut.activity()
  commit(task.cwd)
  track(sut, 'develop', merge(sut, task.branch))
  git(sut.repository, ['reset','--hard','HEAD~1'])
  assert.equal((await sut.check(task)).state, 'merged')
  commit(sut.repository, {'local.txt':'only on the local base'})
  const item = await sut.check(task)
  assert.equal(item.state, 'merged', JSON.stringify(item))
  assert.equal(item.evidence.proof.ref, 'refs/remotes/origin/develop')
  assert.equal(item.eligible, true)
})

test('a merge that exists only in the local base is not delivery', async t => {
  const sut = makeSut(t), task = sut.activity()
  track(sut, 'develop', git(sut.repository, ['rev-parse','develop']))
  commit(task.cwd)
  const merged = merge(sut, task.branch)
  const item = await sut.check(task)
  assert.equal(item.state, 'local_changes_only', JSON.stringify(item))
  assert.equal(item.eligible, false)
  assert.equal(item.preselected, false)
  assert.deepEqual(item.atRisk, [{path:'file.txt', kind:'unpushed'}])
  track(sut, 'develop', merged)
  assert.equal((await sut.check(task)).eligible, true)
})

test('finds the project base when the activity records its own branch or a commit', async t => {
  const sut = makeSut(t)
  for (const [name,baseBranch] of [['feature/own','feature/own'],['feature/sha',value => value],['feature/prefix',value => value.slice(0,12)]]) {
    const task = sut.activity({name, baseBranch})
    const head = commit(task.cwd)
    track(sut, name, head)
    sut.pull(task, 'open', head)
    const item = await sut.check(task)
    assert.equal(item.evidence.base, 'develop')
    assert.equal(item.state, 'pull_request_open', JSON.stringify(item))
    assert.equal(item.eligible, true)
    assert.equal(item.preselected, false)
  }
})

test('an unknown base stays unknown and skips the pull request lookup', async t => {
  const sut = makeSut(t), task = sut.activity({baseBranch:'missing'})
  sut.app.store.put('projects', {...sut.app.store.get('projects',sut.project.id), baseBranch:task.branch})
  commit(task.cwd)
  const item = await sut.check(task)
  assert.equal(item.evidence.base, null)
  assert.ok(item.reasons.includes('base_unknown'))
  assert.equal(item.pullStatus, 'unknown')
  assert.equal(item.eligible, false)
  assert.equal(sut.requests.length, 0)
})

test('recognizes an intermediate commit of a merge whose file changed later', async t => {
  const sut = makeSut(t), first = sut.activity({files:{'file.txt':'one'}})
  const delivered = commit(first.cwd)
  const second = sut.activity({files:{'file.txt':'two'}, sharing:first})
  commit(second.cwd)
  merge(sut, first.branch)
  const item = await sut.check(first)
  assert.equal(item.state, 'merged', JSON.stringify(item))
  assert.equal(item.evidence.proof.commit, delivered)
  assert.deepEqual(item.atRisk, [])
  assert.equal(item.eligible, true)
  assert.equal((await sut.check(second)).state, 'merged')
})

test('content restored inside the same merge is not proof', async t => {
  const sut = makeSut(t), task = sut.activity()
  commit(task.cwd)
  commit(task.cwd, {'file.txt':'before'})
  merge(sut, task.branch)
  const item = await sut.check(task)
  assert.equal(item.state, 'undetermined')
  assert.ok(item.reasons.includes('base_reverted'))
  assert.equal(item.eligible, false)
})

test('a merged pull request without the reviewed content is undetermined', async t => {
  const sut = makeSut(t), task = sut.activity()
  git(task.cwd, ['checkout','--','file.txt'])
  const head = commit(task.cwd, {'other.txt':'unrelated'})
  track(sut, task.branch, head)
  sut.pull(task, 'merged', head)
  const item = await sut.check(task)
  assert.equal(item.state, 'undetermined', JSON.stringify(item))
  assert.ok(item.reasons.includes('content_not_proven'))
  assert.equal(item.pull.state, 'merged')
  assert.equal(item.eligible, false)
})

test('pull request state controls eligibility', async t => {
  const sut = makeSut(t), task = sut.activity()
  const head = commit(task.cwd)
  track(sut, task.branch, head)
  assert.equal((await sut.check(task)).state, 'pushed_without_pull_request')
  const pull = sut.pull(task, 'open', head)
  let item = await sut.check(task)
  assert.equal(item.state, 'pull_request_open')
  assert.equal(item.pull.number, 7)
  assert.equal(item.eligible, true)
  assert.equal(item.preselected, false)
  Object.assign(pull, {state:'closed', closed_at:new Date(Date.now()+1000).toISOString()})
  item = await sut.check(task)
  assert.equal(item.pull.state, 'closed')
  assert.equal(item.eligible, false)
  merge(sut, task.branch)
  item = await sut.check(task)
  assert.equal(item.state, 'merged')
  assert.equal(item.eligible, true)
  assert.equal(item.preselected, false)
  assert.ok(sut.requests.every(args => args.slice(0,3).join(' ') === 'api --method GET'))
})

test('a closed pull request does not hide unpushed work', async t => {
  const sut = makeSut(t), task = sut.activity()
  const head = commit(task.cwd, {'extra.txt':'local only'})
  const pull = sut.pull(task, 'closed', head)
  commit(sut.repository, {'file.txt':'reviewed'})
  let item = await sut.check(task)
  assert.equal(item.pull.state, 'closed')
  assert.equal(item.evidence.contentInBase, true)
  assert.deepEqual(item.atRisk, [{path:'extra.txt', kind:'unpushed'}], JSON.stringify(item))
  assert.ok(item.reasons.includes('local_work_at_risk'))
  assert.equal(item.eligible, false)
  for (const change of [{state:'open', closed_at:null},{state:'closed', merged_at:new Date(Date.now() + 1000).toISOString()}]) {
    Object.assign(pull, change)
    item = await sut.check(task)
    assert.deepEqual(item.atRisk, [], JSON.stringify(item))
    assert.equal(item.eligible, true)
  }
})

test('an open pull request without the approved paths is not eligible', async t => {
  const sut = makeSut(t), task = sut.activity()
  git(task.cwd, ['checkout','--','file.txt'])
  const head = commit(task.cwd, {'other.txt':'unrelated'})
  track(sut, task.branch, head)
  sut.pull(task, 'open', head)
  const item = await sut.check(task)
  assert.equal(item.state, 'pull_request_open')
  assert.equal(item.changedAfterReview, false)
  assert.equal(item.eligible, false)
})

test('forks and ambiguous pull requests are not confirmed', async t => {
  const sut = makeSut(t), task = sut.activity(), head = commit(task.cwd)
  track(sut, task.branch, head)
  const pull = sut.pull(task, 'open', head)
  pull.head.repo = {full_name:'other/widget'}
  assert.equal((await sut.check(task)).eligible, false)
  pull.head.repo = {full_name:slug}
  sut.pull(task, 'open', head, {number:8})
  const item = await sut.check(task)
  assert.equal(item.pullStatus, 'unknown')
  assert.ok(item.reasons.includes('pull_request_ambiguous'))
  assert.equal(item.eligible, false)
})

test('compares a head that exists only on GitHub', async t => {
  const sut = makeSut(t), task = sut.activity(), head = 'a'.repeat(40)
  const blob = git(sut.repository, ['hash-object',join(task.cwd,'file.txt')])
  sut.pull(task, 'open', head)
  sut.trees.set(head, {truncated:false, tree:[{path:'file.txt', type:'blob', sha:blob}]})
  let item = await sut.check(task)
  assert.equal(item.eligible, true, JSON.stringify(item))
  assert.deepEqual(item.atRisk, [])
  sut.trees.get(head).truncated = true
  item = await sut.check(task)
  assert.equal(item.eligible, false)
  assert.ok(item.reasons.includes('github_tree_truncated'))
})

for (const status of ['open','merged']) {
  test('reports edits after review with the pull request ' + status, async t => {
    const sut = makeSut(t), task = sut.activity()
    const head = commit(task.cwd, {'file.txt':'adjusted by the operator'})
    track(sut, task.branch, head)
    sut.pull(task, status, head)
    let item = await sut.check(task)
    assert.equal(item.state, status === 'open' ? 'pull_request_open' : 'merged', JSON.stringify(item))
    assert.equal(item.changedAfterReview, true)
    assert.deepEqual(item.differingPaths, ['file.txt'])
    assert.equal(item.eligible, true)
    assert.equal(item.preselected, false)

    writeFileSync(join(task.cwd,'file.txt'), 'uncommitted')
    item = await sut.check(task)
    assert.equal(item.eligible, false)
    assert.equal(item.changedAfterReview, false)
    assert.deepEqual(item.atRisk, [{path:'file.txt', kind:'uncommitted'}])

    commit(task.cwd)
    item = await sut.check(task)
    assert.equal(item.eligible, false)
    assert.deepEqual(item.atRisk, [{path:'file.txt', kind:'unpushed'}])
  })
}

test('local work blocks every activity that shares the worktree', async t => {
  const sut = makeSut(t), first = sut.activity()
  commit(first.cwd)
  const second = sut.activity({files:{'second.txt':'second'}, sharing:first})
  commit(second.cwd)
  merge(sut, first.branch)
  let view = await sut.preview(first, second)
  assert.ok(view.items.every(item => item.eligible && !item.preselected), JSON.stringify(view.items))
  assert.deepEqual(view.items[0].sharedWith, [second.id])
  writeFileSync(join(first.cwd,'notes.txt'), 'not saved elsewhere')
  view = await sut.preview(first, second)
  for (const item of view.items) {
    assert.equal(item.eligible, false)
    assert.deepEqual(item.atRisk, [{path:'notes.txt', kind:'untracked'}])
  }
  await assert.rejects(sut.close(view, [first]), /eligible/)
})

test('dirty content already on the base is not at risk', async t => {
  const sut = makeSut(t), task = sut.activity()
  commit(sut.repository, {'file.txt':'reviewed'})
  const item = await sut.check(task)
  assert.equal(item.evidence.worktree, 'dirty')
  assert.deepEqual(item.atRisk, [])
  assert.equal(item.eligible, true, JSON.stringify(item))
})

test('an already pushed shared branch gives an activity without applied proposals no changes', async t => {
  const sut = makeSut(t), first = sut.activity()
  track(sut, first.branch, commit(first.cwd))
  const id = randomUUID()
  const second = sut.app.store.put('tasks', {...first, id, objectiveId:id, proposalIds:[]})
  const item = await sut.check(second)
  assert.equal(second.baseSha, first.baseSha)
  assert.deepEqual(item.sharedWith, [first.id])
  assert.equal(item.pullStatus, 'none')
  assert.equal(item.state, 'no_changes', JSON.stringify(item))
  assert.ok(item.reasons.includes('no_reviewed_content'))
  assert.equal(item.eligible, false)
  assert.equal((await sut.check(first)).state, 'pushed_without_pull_request')
})

test('activities without applied proposals or with read-only access have no changes', async t => {
  const sut = makeSut(t), task = sut.activity()
  git(task.cwd, ['checkout','--','file.txt'])
  for (const [change,reason] of [[{proposalIds:[]},'no_reviewed_content'],[{target:'read'},'read_only_activity']]) {
    sut.app.store.put('tasks', {...task, ...change})
    const view = await sut.preview(task), [item] = view.items
    assert.equal(item.state, 'no_changes', JSON.stringify(item))
    assert.ok(item.reasons.includes(reason))
    assert.equal(item.eligible, false)
    await assert.rejects(sut.close(view, [task]), /eligible/)
  }
})

test('only the last applied content of a path proves delivery', async t => {
  const sut = makeSut(t), task = sut.activity({files:{'file.txt':'first version'}})
  sut.apply(task, {'file.txt':'final version'})
  commit(sut.repository, {'file.txt':'first version'})
  let item = await sut.check(task)
  assert.equal(item.evidence.contentInBase, false, JSON.stringify(item))
  assert.equal(item.eligible, false)
  commit(sut.repository, {'file.txt':'final version'})
  item = await sut.check(task)
  assert.equal(item.state, 'merged', JSON.stringify(item))
  assert.equal(item.eligible, true)
})

test('a missing worktree or branch is never evidence of delivery', async t => {
  const sut = makeSut(t), lost = sut.activity({name:'feature/lost'}), done = sut.activity({name:'feature/done'})
  git(sut.repository, ['worktree','remove','--force',lost.cwd])
  git(sut.repository, ['branch','-D',lost.branch])
  let item = await sut.check(lost)
  assert.equal(item.state, 'undetermined')
  assert.equal(item.eligible, false)
  assert.ok(item.reasons.includes('worktree_missing'))
  commit(done.cwd)
  merge(sut, done.branch)
  git(sut.repository, ['worktree','remove',done.cwd])
  item = await sut.check(done)
  assert.equal(item.state, 'merged')
  assert.equal(item.eligible, true)
})

test('compares a private clone with the registered repository', async t => {
  const sut = makeSut(t), {store} = sut.app
  const task = store.get('tasks', sut.task.id)
  task.plan = {paths:['file.txt'], approval:{note:'Fixture approval'}, digest:'plan'}
  task.status = 'ready_for_manual_review'
  sut.apply(task, {'file.txt':'reviewed'})
  commit(task.cwd)
  assert.equal((await sut.check(task)).state, 'local_changes_only')
  commit(sut.repository, {'file.txt':'reviewed'})
  const item = await sut.check(task)
  assert.equal(item.state, 'merged', JSON.stringify(item))
  assert.equal(item.eligible, true)
})

test('GitHub failures keep local evidence and hide provider details', async t => {
  const sut = makeSut(t), task = sut.activity(), head = commit(task.cwd)
  track(sut, task.branch, head)
  sut.pull(task, 'open', head)
  sut.offline = true
  let item = await sut.check(task)
  assert.equal(item.state, 'undetermined')
  assert.equal(item.pullStatus, 'unknown')
  assert.equal(item.evidence.contentInRemoteBranch, true)
  assert.ok(item.reasons.includes('github_unavailable'))
  assert.equal(item.eligible, false)
  assert.ok(!JSON.stringify(item).includes('private-provider-detail'))
  merge(sut, task.branch)
  item = await sut.check(task)
  assert.equal(item.state, 'merged')
  assert.equal(item.eligible, true)
})

test('a stale preview closes nothing', async t => {
  const sut = makeSut(t), task = sut.activity(), head = commit(task.cwd)
  track(sut, task.branch, head)
  const pull = sut.pull(task, 'open', head)
  const untouched = () => assert.equal(sut.app.store.get('tasks',task.id).organization?.state, undefined)
  let view = await sut.preview(task)
  pull.state = 'closed'
  await assert.rejects(sut.close(view, [task]), /changed/)
  pull.state = 'open'
  sut.offline = true
  await assert.rejects(sut.close(view, [task]), /changed/)
  sut.offline = false
  writeFileSync(join(task.cwd,'late.txt'), 'late')
  await assert.rejects(sut.close(view, [task]), /changed/)
  commit(task.cwd)
  await assert.rejects(sut.close(view, [task]), /changed/)
  git(task.cwd, ['reset','--hard',head])
  view = await sut.preview(task)
  sut.app.store.put('tasks', {...sut.app.store.get('tasks',task.id), title:'Renamed'})
  await assert.rejects(sut.close(view, [task]), /changed/)
  view = await sut.preview(task)
  await assert.rejects(sut.close(view, [task], {confirm:false}), /Confirm/)
  await assert.rejects(sut.close(view, [task], {note:' '}), /reason/)
  untouched()
})

function deliveryClient(sut) {
  const projectId = sut.project.id, requests = [], dialogs = []
  const ctx = {scope:() => [projectId], ui:{tr:(_,en) => en, confirm:async (label,packet) => {
    dialogs.push({label,packet:structuredClone(packet)})
    return true
  }}, command:async (name,input) => {
    requests.push({name,input:structuredClone(input)})
    return sut.app.command(name,input)
  }}
  const call = (name,input = {}) => dispatch(ctx, 'factory_delivery_' + name, {projectId,...input})
  return {ctx,call,requests,dialogs,projectId}
}

test('MCP pages outside deliveries and limits preview paths without exposing private evidence', async t => {
  const sut = makeSut(t), task = sut.activity(), client = deliveryClient(sut)
  const head = commit(task.cwd, {'file.txt':'adjusted by hand'})
  track(sut, task.branch, head)
  sut.pull(task, 'open', head)
  const page = await client.call('check')
  assert.equal(page.offset, 0)
  assert.match(page.listDigest, /^[a-f0-9]{64}$/)
  assert.equal(page.listDigest,(await client.call('check')).listDigest)
  assert.equal(page.nextOffset, null)
  const row = page.items.find(item => item.id === task.id)
  assert.equal(row.state, 'pull_request_open')
  assert.equal(row.pull.number, 7)
  assert.equal(row.pull.state, 'open')
  assert.equal(row.differingPathsCount, 1)
  assert.equal(row.differingPaths, undefined)
  const ids = [task.id], preview = await client.call('check', {ids})
  assert.match(preview.digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(preview.items[0].differingPaths, ['file.txt'])
  assert.deepEqual(preview.items[0].reviewedPaths, ['file.txt'])
  assert.equal(preview.items[0].changedAfterReview, true)
  assert.equal(client.dialogs.length, 0)
  sut.offline = true
  const offline = await client.call('check', {ids})
  assert.ok(offline.items[0].reasons.includes('github_unavailable'))
  for (const result of [page,preview,offline]) {
    const output = JSON.stringify(result)
    assert.ok(!output.includes(sut.root))
    assert.doesNotMatch(output, /private-provider-detail|taskDigest|localDigest|synthetic fixture/)
  }
  assert.equal(tools.find(tool => tool.name === 'factory_delivery_check').annotations.readOnlyHint, true)
  assert.equal(tools.find(tool => tool.name === 'factory_delivery_close').annotations.readOnlyHint, false)
  for (const input of [{ids:[]},{ids:[task.id,task.id]},{ids,offset:0},{offset:-1},{ids,confirm:true},
    {ids:Array.from({length:21},(_,index) => 'item-' + index)}]) {
    await assert.rejects(client.call('check',input), {code:'invalid_fields'})
  }
  await assert.rejects(client.call('check',{projectId:'unshared'}), {code:'scope_required'})
  const send = client.ctx.command
  const allowed = Array.from({length:12},(_,index) => 'file-' + index)
  client.ctx.command = async (name,input) => {
    if (name !== 'task.delivery-close-preview') return send(name,input)
    const paths = ['/private/file','.env','../outside','credentials.json',...allowed]
    return {projectId:client.projectId,digest:preview.digest,items:[{...preview.items[0],title:sut.root,
      sharedWith:[],differingPaths:paths,atRisk:paths.map(path => ({path,kind:'untracked'})),atRiskCount:paths.length,
      evidence:{reviewedPaths:paths,localDigest:'private-provider-detail'}}]}
  }
  const limited = await client.call('check',{ids})
  const sample = allowed.slice(0,10)
  assert.deepEqual(limited.items[0].atRisk, sample.map(path => ({path,kind:'untracked'})))
  assert.equal(limited.items[0].atRiskCount, 16)
  assert.equal(limited.items[0].differingPathsCount, 16)
  assert.equal(limited.items[0].reviewedPathsCount, 16)
  assert.deepEqual(limited.items[0].differingPaths, sample)
  assert.deepEqual(limited.items[0].reviewedPaths, sample)
  assert.doesNotMatch(JSON.stringify(limited), /private-provider-detail|\/private\/|\.env|credentials|outside/)
  const bounded = client.ctx.command
  client.ctx.command = async (name,input) => {
    const result = await bounded(name,input)
    if (name === 'task.delivery-close-preview') result.items[0].differingPaths = Array(10).fill('a'.repeat(9000))
    return result
  }
  const large = await client.call('check',{ids})
  assert.equal(large.pathsOmitted, true)
  assert.equal(large.items[0].differingPaths, undefined)
  assert.equal(large.items[0].differingPathsCount, 10)
  assert.ok(Buffer.byteLength(JSON.stringify(large)) < 96000)
})

test('MCP binds the entire local decision and preserves worktrees, branches and files', async t => {
  const sut = makeSut(t), first = sut.activity(), client = deliveryClient(sut)
  const head = commit(first.cwd)
  track(sut, first.branch, head)
  sut.pull(first, 'open', head)
  const local = sut.activity({name:'feature/local', files:{'local.txt':'keep this work'}})
  const ids = [first.id,local.id], preview = await client.call('check',{ids})
  assert.equal(preview.items[0].eligible, true)
  assert.equal(preview.items[1].eligible, false)
  assert.ok(preview.items[1].atRiskCount > 0)
  const input = {ids,selectedIds:[first.id],digest:preview.digest,note:'Delivered by hand'}
  const before = [state(sut,first),state(sut,local)]
  const writes = () => client.requests.filter(request => request.name === 'task.delivery-close')
  for (const patch of [{digest:'0'.repeat(64)},{selectedIds:[local.id]},{selectedIds:[first.id,local.id]},{selectedIds:['foreign']}]) {
    await assert.rejects(client.call('close',{...input,...patch}), {code:'delivery_changed'})
  }
  for (const patch of [{selectedIds:[]},{selectedIds:[first.id,first.id]},{note:' '},{remoteOnly:true},{confirm:true}]) {
    await assert.rejects(client.call('close',{...input,...patch}), {code:'invalid_fields'})
  }
  await assert.rejects(client.call('close',{...input,projectId:'unshared'}), {code:'scope_required'})
  assert.equal(client.dialogs.length, 0)
  const approve = client.ctx.ui.confirm
  client.ctx.ui.confirm = () => false
  await assert.rejects(client.call('close',input), Closed)
  client.ctx.ui.confirm = (_,packet) => { packet.details.selectedIds.push(local.id); return true }
  await assert.rejects(client.call('close',input), {code:'delivery_changed'})
  assert.equal(writes().length, 0)
  client.ctx.ui.confirm = approve
  const result = await client.call('close',input)
  assert.deepEqual(result.results, [{id:first.id,status:'closed'}])
  assert.equal(writes().length, 1)
  assert.deepEqual(writes()[0].input, {projectId:client.projectId,...input,confirm:true})
  const details = client.dialogs[0].packet.details
  assert.deepEqual(details.ids, ids)
  assert.deepEqual(details.selectedIds, [first.id])
  assert.equal(details.digest, input.digest)
  assert.equal(details.note, input.note)
  assert.deepEqual(details.items.map(item => item.id), ids)
  assert.ok(details.items[0].evidence.proof)
  assert.ok(details.items[1].atRisk.some(item => item.path === 'local.txt'))
  assert.equal(sut.app.store.get('tasks',first.id).organization.state, 'closed')
  assert.notEqual(sut.app.store.get('tasks',local.id).organization?.state, 'closed')
  assert.deepEqual([state(sut,first),state(sut,local)], before)
  assert.equal(readFileSync(join(local.cwd,'local.txt'),'utf8'), 'keep this work')
  assert.equal(readFileSync(join(first.cwd,'file.txt'),'utf8'), 'reviewed')
})

test('MCP refuses changed delivery evidence before approval and after the desktop decision', async t => {
  const sut = makeSut(t), task = sut.activity(), client = deliveryClient(sut)
  track(sut, task.branch, commit(task.cwd))
  sut.pull(task, 'open', git(task.cwd,['rev-parse','HEAD']))
  const ids = [task.id], preview = await client.call('check',{ids})
  const input = {ids,selectedIds:ids,digest:preview.digest,note:'Check evidence'}
  const path = join(task.cwd,'late.txt')
  writeFileSync(path, 'local work')
  await assert.rejects(client.call('close',input), {code:'delivery_changed'})
  assert.equal(client.dialogs.length, 0)
  assert.equal(client.requests.some(request => request.name === 'task.delivery-close'), false)
  assert.equal(readFileSync(path,'utf8'), 'local work')
  const second = sut.activity({name:'feature/second',files:{'second.txt':'second'}})
  const head = commit(second.cwd)
  track(sut, second.branch, head);sut.pull(second, 'open', head)
  const next = await client.call('check',{ids:[second.id]})
  client.ctx.ui.confirm = () => { writeFileSync(join(second.cwd,'late.txt'),'new local work');return true }
  const send = client.ctx.command
  client.ctx.command = async (name,args) => {
    try { return await send(name,args) }
    catch (error) {
      if (name === 'task.delivery-close' && /changed/.test(error.message)) throw Object.assign(new Error('changed'),{code:'changed'})
      throw error
    }
  }
  await assert.rejects(client.call('close',{...input,ids:[second.id],selectedIds:[second.id],digest:next.digest}), {code:'delivery_changed'})
  for (const item of [task,second]) assert.notEqual(sut.app.store.get('tasks',item.id).organization?.state, 'closed')
  assert.equal(readFileSync(join(second.cwd,'late.txt'),'utf8'), 'new local work')
})

for (const outcome of ['partial','timeout','lost']) {
  test('MCP reports a ' + outcome + ' closure response without replay', async t => {
    const sut = makeSut(t), client = deliveryClient(sut), first = sut.activity()
    const second = sut.activity({name:'feature/two',files:{'second.txt':'second'}})
    for (const task of [first,second]) { commit(task.cwd);merge(sut,task.branch) }
    const ids = [first.id,second.id], preview = await client.call('check',{ids})
    const input = {ids,selectedIds:ids,digest:preview.digest,note:'Reviewed outside delivery'}
    const send = client.ctx.command
    let writes = 0
    client.ctx.command = async (name,args) => {
      if (name !== 'task.delivery-close') return send(name,args)
      writes++
      if (outcome === 'partial') return {projectId:client.projectId,results:[{id:first.id,status:'closed'},
        {id:second.id,status:'failed',reason:'activity_changed_or_active',diagnostic:'private-provider-detail'}]}
      await send(name,args)
      if (outcome === 'timeout') throw Object.assign(new Error('timeout'),{name:'TimeoutError'})
      throw Object.assign(new Error('private-provider-detail'),{code:'service_unavailable'})
    }
    if (outcome === 'partial') {
      const result = await client.call('close',input)
      assert.deepEqual(result.results,[{id:first.id,status:'closed'},{id:second.id,status:'failed',reason:'activity_changed_or_active'}])
    } else {
      await assert.rejects(client.call('close',input), {code:'uncertain'})
      assert.equal(sut.app.store.get('tasks',first.id).organization.state,'closed')
    }
    assert.equal(writes,1)
    assert.equal(client.dialogs.length,1)
  })
}

test('closure preserves the record and can be reopened', async t => {
  const sut = makeSut(t), task = sut.activity(), head = commit(task.cwd)
  track(sut, task.branch, head)
  sut.pull(task, 'open', head)
  const before = sut.app.store.get('tasks', task.id)
  const view = await sut.preview(task)
  assert.deepEqual(await sut.close(view, [task]), {projectId:sut.project.id, results:[{id:task.id, status:'closed'}]})
  const {organization,...closed} = sut.app.store.get('tasks', task.id)
  assert.equal(organization.state, 'closed')
  assert.match(organization.note, /Delivered by hand/)
  assert.match(organization.note, /#7 \(open\)/)
  const {organization:ignored,...original} = before
  assert.deepEqual(closed, original)
  await assert.rejects(sut.check(task), /open activities/)
  await sut.app.command('task.organize', {id:task.id, action:'reopen', note:'Work continues'})
  assert.equal((await sut.check(task)).state, 'pull_request_open')
})

test('a failed item keeps the earlier closures of the batch', async t => {
  const sut = makeSut(t), {store} = sut.app
  const first = sut.activity(), second = sut.activity({name:'feature/two', files:{'second.txt':'second'}})
  for (const task of [first,second]) { commit(task.cwd); merge(sut, task.branch) }
  // The second activity changes after the first closure of the same batch.
  const command = async (name, input) => {
    const result = await sut.app.command(name, input)
    store.put('tasks', {...store.get('tasks',second.id), title:'Renamed'})
    return result
  }
  const service = new DeliveryCheck({store, command, run:async () => assert.fail('GitHub is disconnected'),
    local:{connectionStatus:() => ({github:{status:'login_required'}}), githubEnvironment:() => ({})}})
  const ids = [first.id,second.id]
  const view = await service.preview({projectId:sut.project.id, ids})
  assert.ok(view.items.every(item => item.eligible), JSON.stringify(view.items))
  const {results} = await service.close({projectId:sut.project.id, ids, selectedIds:ids, digest:view.digest, confirm:true, note:'Delivered by hand'})
  assert.deepEqual(results, [{id:first.id, status:'closed'},{id:second.id, status:'failed', reason:'activity_changed_or_active'}])
  assert.equal(store.get('tasks',first.id).organization.state, 'closed')
  assert.notEqual(store.get('tasks',second.id).organization?.state, 'closed')
})

test('running activities cannot be closed', async t => {
  const sut = makeSut(t), task = sut.activity()
  commit(task.cwd)
  merge(sut, task.branch)
  sut.app.store.put('tasks', {...task, status:'running'})
  const view = await sut.preview(task)
  assert.ok(view.items[0].reasons.includes('activity_active'))
  await assert.rejects(sut.close(view, [task]), /eligible/)
})

test('overview and inspection only read the last result', async t => {
  const sut = makeSut(t), {app,repository} = sut
  // Inspection requires a workspace owned by Factory.
  const workspace = app.projects.workspace(sut.project.id, 'develop', null, 'feature/one')
  const task = sut.activity({sharing:{cwd:workspace.path, workspaceId:workspace.id}})
  git(workspace.path, ['config','user.name','Fixture'])
  git(workspace.path, ['config','user.email','fixture@example.invalid'])
  commit(task.cwd)
  git(repository, ['fetch',workspace.path,task.branch])
  merge(sut, 'FETCH_HEAD')
  const draft = app.store.get('tasks', sut.task.id)
  for (let index = 0; index < 200; index++) app.store.put('tasks', {...draft, id:'synthetic-' + index})
  const row = async () => (await app.command('overview', {view:'dashboard'})).tasks.find(item => item.id === task.id)
  assert.equal(Object.hasOwn(await row(), 'outsideDelivery'), false)
  await sut.check(task)
  const requests = sut.requests.length
  assert.equal((await row()).outsideDelivery.state, 'merged')
  assert.equal((await row()).outsideDelivery.stale, false)
  const inspected = await app.command('task.inspect', {id:task.id})
  assert.deepEqual(inspected.outsideDelivery.evidence.reviewedPaths, ['file.txt'])
  assert.equal(sut.requests.length, requests)
  app.store.put('tasks', app.store.get('tasks', task.id))
  assert.equal((await row()).outsideDelivery.stale, true)
  const page = await app.command('task.delivery-check', {projectId:sut.project.id})
  assert.equal(page.items.length, 50)
  assert.equal(page.nextOffset, 50)
  const nextPage = () => app.command('task.delivery-check', {projectId:sut.project.id, offset:50})
  assert.equal((await nextPage()).listDigest, page.listDigest)
  app.store.put('tasks', {...draft, id:'synthetic-0', organization:{state:'closed'}})
  app.store.put('tasks', {...draft, id:'synthetic-new'})
  const changed = await nextPage()
  assert.equal(changed.total, page.total)
  assert.notEqual(changed.listDigest, page.listDigest)
})

test('uses only read commands and reports limits as undetermined', async t => {
  const sut = makeSut(t), task = sut.activity(), commands = []
  commit(sut.repository, {'file.txt':'first'})
  commit(sut.repository, {'file.txt':'second'})
  const execute = promisify(execFile)
  const options = {store:sut.app.store, command:sut.app.command, run:async () => assert.fail('GitHub is disconnected'),
    local:{connectionStatus:() => ({github:{status:'login_required'}}), githubEnvironment:() => ({})}}
  const input = {projectId:sut.project.id, ids:[task.id]}
  const limited = new DeliveryCheck({...options, limits:{commits:1}, execute:(file,args,settings) => {
    commands.push(args[args.indexOf('-C') + 2])
    assert.equal(settings.env.GIT_OPTIONAL_LOCKS, '0')
    assert.equal(settings.env.GIT_NO_LAZY_FETCH, '1')
    return execute(file, args, settings)
  }})
  const [item] = (await limited.check(input)).items
  assert.equal(item.state, 'undetermined')
  assert.ok(item.reasons.includes('history_limit'))
  assert.ok(item.reasons.includes('github_login_required'))
  const allowed = ['rev-parse','for-each-ref','status','ls-files','ls-tree','rev-list','merge-base','log','cat-file','remote']
  assert.ok(commands.length && commands.every(name => allowed.includes(name)))
  const slow = new DeliveryCheck({...options, execute:async () => { throw Object.assign(new Error('timeout'), {killed:true}) }})
  const [timedOut] = (await slow.check(input)).items
  assert.equal(timedOut.state, 'undetermined')
  assert.ok(timedOut.reasons.includes('git_timeout'))
  assert.equal(timedOut.eligible, false)
})

test('rejects extra fields, foreign activities and unapproved selections', async t => {
  const sut = makeSut(t), task = sut.activity(), {app} = sut
  await assert.rejects(app.command('task.delivery-check', {projectId:sut.project.id, extra:true}), /Invalid delivery check input/)
  await assert.rejects(app.command('task.delivery-check', {projectId:'missing'}), /registered project/)
  await assert.rejects(app.command('task.delivery-close-preview', {projectId:sut.project.id, ids:['missing']}), /this project/)
  app.store.put('tasks', {...task, id:'foreign', projectId:'another'})
  await assert.rejects(app.command('task.delivery-close-preview', {projectId:sut.project.id, ids:['foreign']}), /this project/)
  const view = await sut.preview(task)
  assert.equal(view.items[0].state, 'local_changes_only')
  await assert.rejects(sut.close(view, [task]), /eligible/)
  await assert.rejects(sut.close(view, [{id:'foreign'}]), /displayed preview/)
})
