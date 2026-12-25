import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, unlinkSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git, digest, workspaceDigest } from '../src/files.mjs'
import { changeEvidence } from '../src/change-evidence.mjs'
import { checkoutReference, instructionFiles } from '../src/projects.mjs'
import { stagePrompt } from '../src/model.mjs'
import { activityProgress } from '../src/activity-progress.mjs'

function makeSut(t) {
  const directory = mkdtempSync(join(tmpdir(),'factory-latency-'))
  const root = join(directory,'data')
  const repository = join(directory,'fixture')
  mkdirSync(repository)
  const run = (...args) => git(repository, ['-c','core.hooksPath=/dev/null','-c','user.name=Fixture',
    '-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false',...args])
  run('init','-b','main')
  const commit = () => {
    run('add','.')
    run('commit','-m','Fixture')
    return run('rev-parse','HEAD')
  }
  const open = () => application({root, model:{run(){assert.fail('Unexpected model call')}}})
  const app = open()
  t.after(() => { app.close(); rmSync(directory,{recursive:true,force:true}) })
  const task = {id:'one',projectId:'fixture',stage:'answer',status:'running',attempts:1,limits:{minutes:5}}
  return { ...app, open, task, repository, run, commit }
}

test('batch reads preserve exact pinned bytes, ordering and checkouts across ref changes', t => {
  const {repository,run,commit} = makeSut(t)
  const texts = {'z.md':'','a.md':'\uFEFFñ\r\n\n','b.md':'same\n','c.md':'same\n','tab\tfile.md':'end'}
  for (const [path,content] of Object.entries(texts)) writeFileSync(join(repository,path), content)
  const base = commit()
  const project = {instructionsRoot:repository,instructionsRef:'main',instructionPaths:['.']}
  const expected = Object.entries(texts).sort(([a],[b])=>a.localeCompare(b)).map(([path,content])=>({path,content,digest:digest(content)}))
  assert.deepEqual(instructionFiles(project),expected)
  assert.deepEqual(checkoutReference(repository),{commit:base,branch:'main',dirty:false})
  writeFileSync(join(repository,'a.md'),'updated')
  assert.equal(checkoutReference(repository).dirty,true)
  assert.deepEqual(instructionFiles(project),expected)
  commit()
  assert.deepEqual(instructionFiles(project,base),expected)
  assert.equal(instructionFiles(project)[0].content,'updated')
  run('checkout','--detach',base)
  assert.deepEqual(checkoutReference(repository),{commit:base,branch:null,dirty:false})
})

test('batch reads reject invalid bytes, unsafe files and over-budget selections', t => {
  const {repository,commit} = makeSut(t)
  const read = (...instructionPaths) => instructionFiles({instructionsRoot:repository,instructionsRef:'main',instructionPaths})
  for (const [path,bytes] of [['bad',Buffer.from([0xff])],['nul','a\0b'],['.env','private'],['large',Buffer.alloc(1024*1024,97)]])
    writeFileSync(join(repository,path),bytes)
  for (let i=0;i<4;i++) writeFileSync(join(repository,'part'+i),Buffer.alloc(800000,97))
  symlinkSync('bad',join(repository,'link'))
  commit()
  for (const path of ['bad','nul','.env','large','link']) assert.throws(()=>read(path))
  assert.throws(()=>read('part0','part1','part2','part3'),/3 MB/)
  assert.deepEqual(read('absent'),[])
})

test('progress and compact cards follow appends without replaying history or sharing mutable responses',async t=>{
  const {store,task,command} = makeSut(t)
  store.put('tasks',task)
  store.event(task,'stage_started',{stage:'answer'})
  const dashboard = async () => (await command('overview',{view:'dashboard'})).tasks[0]
  const progress = () => command('task.progress',{id:task.id})
  const original = await dashboard()
  original.progress.lastAction.kind = 'changed'
  assert.equal((await dashboard()).progress.lastAction.kind,'stage_started')
  const read = store.events.bind(store)
  t.mock.method(store,'events',()=>assert.fail('Replayed the journal'))
  const get = t.mock.method(store,'get')
  await dashboard()
  assert.equal(get.mock.calls.filter(call=>call.arguments[0]==='tasks').length,0)
  for (const [type,data] of [
    ['model',{type:'activity',itemType:'command_execution',phase:'completed',file:'fixture.js'}],
    ['model',{type:'provider_notice',kind:'retry'}],
    ['model',{type:'usage',usage:{input_tokens:2,output_tokens:3}}],
    ['stage_started',{stage:'answer'}]
  ]) {
    store.event(task,type,data)
    const events = read(task.id)
    const view = await progress()
    assert.deepEqual(view.progress,activityProgress(task,events))
    assert.deepEqual(view.lastEvent,events.at(-1))
    view.lastEvent.data.type = 'mutated'
    assert.deepEqual((await progress()).lastEvent,events.at(-1))
    assert.deepEqual((await dashboard()).progress,view.progress)
  }
  store.put('tasks',{...task,status:'completed',tokens:1000000})
  assert.equal((await dashboard()).usage.warningMilestone,1)
  assert.equal((await dashboard()).progress,null)
})

test('compact cards expose only the last recognized provider and refresh on journal changes',async t=>{
  const {store,task,command} = makeSut(t)
  store.put('tasks',{...task,goal:'Private fixture goal',tokens:1000000})
  const dashboard = async () => (await command('overview',{view:'dashboard'})).tasks[0]
  const select = (attemptId,provider) => store.event(task,'runtime_selected',{
    stage:'answer',attemptId,provider,model:'private-fixture-model'
  })
  assert.deepEqual((await dashboard()).usage,{warningMilestone:1})
  select('unknown','unrecognized-fixture')
  assert.deepEqual((await dashboard()).usage,{warningMilestone:1})
  select('first','gemini')
  const first = await dashboard()
  assert.deepEqual(first.usage,{warningMilestone:1,lastProvider:'gemini'})
  assert.equal(Object.hasOwn(first,'goal'),false)
  assert.doesNotMatch(JSON.stringify(first),/Private fixture goal|private-fixture-model|unrecognized-fixture/)
  first.usage.lastProvider = 'changed'
  assert.equal((await dashboard()).usage.lastProvider,'gemini')
  const get = t.mock.method(store,'get')
  await dashboard()
  assert.equal(get.mock.calls.filter(call=>call.arguments[0]==='tasks').length,0)
  select('second','claude')
  assert.deepEqual((await dashboard()).usage,{warningMilestone:1,lastProvider:'claude'})
  select('legacy',null)
  assert.equal((await dashboard()).usage.lastProvider,'claude')
  select('third','openai-compatible')
  assert.equal((await dashboard()).usage.lastProvider,'openai-compatible')
  select('fourth','codex')
  assert.equal((await dashboard()).usage.lastProvider,'codex')
  assert.equal(Object.hasOwn((await dashboard()).usage,'stages'),false)
})

test('monitors wake for the selected transition, catch races and release on shutdown',async t=>{
  const {store,task,command,close} = makeSut(t)
  store.put('tasks',task)
  const progress = () => command('task.progress',{id:task.id})
  const {activityRevision:revision} = await progress()
  const wait = () => command('activity.wait',{id:task.id,revision})
  const pending = wait()
  store.put('tasks',{...task,id:'two'})
  store.put('tasks',{...task,tokens:10})
  assert.equal((await progress()).activityRevision,revision)
  const {activityRevision} = await command('overview',{view:'dashboard'})
  const global = command('activity.wait',{revision:activityRevision})
  store.put('tasks',{...task,status:'completed'})
  assert.notEqual((await global).revision,activityRevision)
  const updated = await pending
  assert.notEqual(updated.revision,revision)
  assert.deepEqual(await wait(),updated)
  const closing = command('activity.wait',{id:task.id,...updated})
  close()
  assert.deepEqual(await closing,updated)
})

test('stage, attempt and organization changes independently renew both monitor revisions',async t=>{
  const {store,task,command} = makeSut(t)
  let current = store.put('tasks',{...task,organization:{state:'open'}})
  const individual = async () => (await command('task.progress',{id:task.id})).activityRevision
  const global = async () => (await command('overview',{view:'dashboard'})).activityRevision
  t.mock.timers.enable({apis:['setTimeout']})
  for (const change of [{stage:'review'},{attempts:2},{organization:{state:'closed'}}]) {
    const before = await individual()
    const beforeGlobal = await global()
    const selected = command('activity.wait',{id:task.id,revision:before})
    const dashboard = command('activity.wait',{revision:beforeGlobal})
    current = store.put('tasks',{...current,...change})
    const after = await individual()
    const afterGlobal = await global()
    assert.notEqual(after,before)
    assert.notEqual(afterGlobal,beforeGlobal)
    assert.deepEqual(await selected,{revision:after})
    assert.deepEqual(await dashboard,{revision:afterGlobal})
    assert.deepEqual(await command('activity.wait',{id:task.id,revision:before}),{revision:after})
    assert.deepEqual(await command('activity.wait',{revision:beforeGlobal}),{revision:afterGlobal})
  }
})

test('selection indexes reflect rollback and restart without replaying queued work',async t=>{
  const {store,task,command,close,open} = makeSut(t)
  store.put('projects',{id:task.projectId})
  store.put('tasks',{...task,status:'queued',goal:'First goal'})
  const search = query => command('task.search-goals',{projectId:task.projectId,query})
  assert.deepEqual(await search('FIRST'),{ids:[task.id]})
  store.put('tasks',{...task,status:'queued',goal:'New goal'})
  assert.deepEqual(await search('first'),{ids:[]})
  const selected = () => store.forTasks('proposals',new Set([task.id]))
  store.put('proposals',{id:'proposal',taskId:'other'})
  assert.deepEqual(selected(),[])
  store.put('proposals',{id:'proposal',taskId:task.id})
  assert.equal(selected().length,1)
  unlinkSync(store.path('proposals','proposal'))
  assert.deepEqual(selected(),[])
  close()
  const restarted = open()
  t.after(()=>restarted.close())
  assert.equal(restarted.store.queued.size,0)
  assert.equal(restarted.store.get('tasks',task.id).status,'interrupted')
  const restart=restarted.store.events(task.id).at(-1)
  assert.equal(restart.type,'interrupted_on_restart')
  assert.equal(restart.data.previousStatus,'queued')
  assert.equal(restart.data.outcome,'inspect_receipts') // no matching queue checkpoint
  assert.deepEqual(await restarted.command('task.search-goals',{projectId:task.projectId,query:'new'}),{ids:[task.id]})
})

test('stage rules preserve relevant decisions and omit unrelated host procedures',()=>{
  const prompt = (stage,extra={}) => stagePrompt({profile:'feature',results:[],...extra},{},{files:[]},stage,{},[])
  assert.doesNotMatch(prompt('answer'),/For intake:|review-fix|TASK.hookRecovery|For continuation plans|For review findings|documentationDecisions/)
  assert.match(prompt('execute',{hookRecovery:{}}),/Never bypass/)
  assert.match(prompt('plan',{priorDelivery:{}}),/inheritedPlanPaths/)
  assert.match(prompt('review',{profile:'review-fix'}),/CHANGES_REQUESTED/)
  assert.match(prompt('quality'),/individual coverage entry/)
  assert.match(prompt('remediate'),/correct only those findings/)
  assert.match(prompt('documentation'),/approved non-HTTP documentation/)
})

test('batched diffs match ordered individual patches through deletions, quoted paths and unchanged files', async t=>{
  const {repository,run,commit} = makeSut(t)
  const {filePatches} = await import('../src/files.mjs')
  const names = Array.from({length:40},(_,i)=>'file '+i+'.txt')
  names.push('ü.txt','unchanged','tab\tname')
  for (const name of names) writeFileSync(join(repository,name),'old\n')
  const base = commit()
  for (const name of names) if (name !== 'unchanged') writeFileSync(join(repository,name),'diff --git a/fake b/fake\nnew\n  \n')
  unlinkSync(join(repository,names[3]))
  writeFileSync(join(repository,names[1]),Buffer.from([0,1]))
  const head = commit()
  const paths = [...names.toReversed(),'missing']
  const expected = paths.map(path=>({path,patch:run('--literal-pathspecs','diff','-U1','--no-ext-diff','--no-textconv','--no-renames',base,head,'--',path)}))
  assert.deepEqual([...filePatches(repository,[base,head],paths,1)],expected)
})

test('quality and review reuse persisted precedents only for the same workspace baseline',t=>{
  const {store,task,repository,commit} = makeSut(t)
  const target = 'create-order.mjs'
  const peer = 'update-order.mjs'
  const remaining = 'delete-order.mjs'
  for (const path of [target,peer,remaining]) writeFileSync(join(repository,path),'export default 1\n')
  const baseSha = commit()
  const frozen = {digest:digest('fixture instructions')}
  writeFileSync(join(repository,target),'export default 2\n')
  const quality = {...task,cwd:repository,baseSha,baseline:workspaceDigest(repository),stage:'quality'}
  const first = changeEvidence(store,quality,frozen)
  assert.deepEqual(first.paths,[target])
  assert.equal(first.precedents.status,'candidates')
  assert.deepEqual(first.precedents.candidates,[{path:target,peers:[remaining,peer]}])
  const [record] = store.list('change-evidence')
  assert.equal(first.summary.fullReport,store.path('change-evidence',record.id))
  assert.deepEqual(record.precedents,first.precedents)
  const get = t.mock.method(store,'get')
  const put = t.mock.method(store,'put')
  const review = {...quality,stage:'review'}
  const reused = changeEvidence(store,review,frozen)
  assert.deepEqual(reused,first)
  assert.ok(get.mock.calls.some(call=>call.arguments[0]==='change-evidence' && call.arguments[1]===record.id))
  assert.equal(put.mock.calls.filter(call=>call.arguments[0]==='change-evidence').length,0)
  writeFileSync(join(repository,peer),'export default 3\n')
  const baseline = workspaceDigest(repository)
  assert.notEqual(baseline,quality.baseline)
  const refreshed = changeEvidence(store,{...review,baseline},frozen)
  assert.notEqual(refreshed.summary.fullReport,first.summary.fullReport)
  assert.deepEqual(refreshed.paths.toSorted(),[target,peer].sort())
  assert.deepEqual(refreshed.summary.files.map(file=>file.path).sort(),[target,peer].sort())
  assert.equal(refreshed.precedents.status,'candidates')
  assert.deepEqual(refreshed.precedents.candidates,[{path:target,peers:[remaining]},{path:peer,peers:[remaining]}])
  const records = store.list('change-evidence')
  assert.equal(records.length,2)
  const updated = records.find(item=>item.baseline===baseline)
  assert.ok(updated)
  assert.notEqual(updated.id,record.id)
  assert.equal(refreshed.summary.fullReport,store.path('change-evidence',updated.id))
  assert.deepEqual(updated.precedents,refreshed.precedents)
  assert.deepEqual(store.get('change-evidence',record.id).precedents,first.precedents)
})

test('cached cards track a missing and restored checkout without a task save',async t=>{
  const {command,repository,commit} = makeSut(t)
  writeFileSync(join(repository,'AGENTS.md'),'Fixture')
  commit()
  const project = await command('project.save',{repository,instructionsRoot:repository})
  const workspace = await command('workspace.create',{projectId:project.id,revision:'HEAD'})
  const {id} = await command('task.create',{projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Check availability'})
  async function check(expected){
    const view = await command('overview',{view:'dashboard'})
    assert.equal(Boolean(view.tasks.find(row=>row.id===id).checkoutUnavailable),expected)
    assert.equal(Boolean((await command('task.inspect',{id})).task.checkoutUnavailable),expected)
  }
  await check(false)
  const moved = workspace.path+'-offline'
  renameSync(workspace.path,moved)
  try { await check(true) } finally { renameSync(moved,workspace.path) }
  await check(false)
})

test('activity.wait validates requests and frees all slots after timeout',async t=>{
  const {command,store,task} = makeSut(t)
  store.put('tasks',task)
  const {activityRevision:revision} = await command('task.progress',{id:task.id})
  await assert.rejects(command('activity.wait',{revision:'invalid'}),/activity revision/)
  await assert.rejects(command('activity.wait',{revision,id:'missing'}),/Unknown activity/)
  t.mock.timers.enable({apis:['setTimeout']})
  const {activityRevision:globalRevision} = await command('overview',{view:'dashboard'})
  const wait = () => command('activity.wait',{id:task.id,revision})
  const waitGlobal = () => command('activity.wait',{revision:globalRevision})
  const mixed = () => [...Array.from({length:64},wait),...Array.from({length:64},waitGlobal)]
  const pending = mixed()
  t.mock.timers.tick(14999)
  await assert.rejects(wait(),/Too many activity monitors/)
  await assert.rejects(waitGlobal(),/Too many activity monitors/)
  t.mock.timers.tick(1)
  assert.deepEqual(await Promise.all(pending),[
    ...Array(64).fill({revision}),...Array(64).fill({revision:globalRevision})
  ])
  const next = mixed()
  store.put('tasks',{...task,status:'completed'})
  const {activityRevision:updated} = await command('task.progress',{id:task.id})
  const {activityRevision:updatedGlobal} = await command('overview',{view:'dashboard'})
  assert.notEqual(updated,revision)
  assert.notEqual(updatedGlobal,globalRevision)
  assert.deepEqual(await Promise.all(next),[
    ...Array(64).fill({revision:updated}),...Array(64).fill({revision:updatedGlobal})
  ])
  const released = Array.from({length:128},()=>command('activity.wait',{id:task.id,revision:updated}))
  t.mock.timers.tick(15000)
  assert.deepEqual(await Promise.all(released),Array(128).fill({revision:updated}))
})
