import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git,workspaceDigest,digest } from '../src/files.mjs'

function makeSut(t,kind='feature-split-prs'){
  const root=mkdtempSync(join(tmpdir(),'engineer-split-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repository=join(root,'repo');mkdirSync(repository);git(root,['init','-b','develop',repository]);git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(repository,'AGENTS.md'),'Fixture policy');writeFileSync(join(repository,'shared.txt'),'before\n')
  for(const skill of ['repo-feature-decompose','repo-feature-split-prs']){mkdirSync(join(repository,'.codex/skills',skill),{recursive:true});writeFileSync(join(repository,'.codex/skills',skill,'SKILL.md'),'Read only fixture assessment')}
  git(repository,['add','.']);git(repository,['commit','-m','Fixture'])
  const app=application({root:join(root,'data'),origin:'http://localhost',model:{run(){throw Error('Unexpected model')}}});t.after(()=>app.close());app.workflows.pump=()=>{}
  const project=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md','.codex/skills']});const workspace=app.projects.workspace(project.id,'HEAD')
  const task=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:kind,goal:'Preserve the feature behavior'})
  const slice=(id,paths,dependsOn=[])=>({id,parentFeature:task.id,title:id,paths,dependsOn,branch:'feature/'+id,startRef:'proposed',worktree:'proposed',prTarget:dependsOn.length===1?'feature/'+dependsOn[0]:'develop',acceptanceCriteria:['Observable '+id],validation:['CI pending'],edits:[]})
  const save=slices=>{task.status='completed';task.featureAnalysis={kind,decision:'split',reason:'Independent useful outcomes',baseRole:'Minimal foundation',evidence:['shared.txt'],slices,waves:slices.map(item=>[item.id]),integrationOrder:slices.map(item=>item.id),risks:[],openQuestions:[],baseline:workspaceDigest(task.cwd),instructionDigest:app.store.get('snapshots',task.snapshotId).digest};app.store.put('tasks',task)}
  const preview=()=>app.command('split.preview',{taskId:task.id})
  const approve=async()=>{const packet=await preview();return app.command('split.approve',{taskId:task.id,digest:packet.digest,note:'Approve exact destinations and extraction'})}
  const advance=async()=>{const packet=await app.command('split.advance-preview',{taskId:task.id});return app.command('split.advance',{taskId:task.id,digest:packet.digest,note:'Approve exact prerequisite heads and content'})}
  const reviewed=(node,changes={})=>{const child=app.store.get('tasks',node.taskId);for(const [path,value] of Object.entries(changes))writeFileSync(join(child.cwd,path),value);git(child.cwd,['config','user.name','Fixture']);git(child.cwd,['config','user.email','fixture@example.invalid']);git(child.cwd,['add','.']);git(child.cwd,['commit','-m','Reviewed fixture part']);child.status='ready_for_manual_review';child.stage='done';child.baseline=child.finalDigest=workspaceDigest(child.cwd);app.store.put('tasks',child);return child}
  return {app,task,workspace,repository,save,slice,preview,approve,advance,reviewed}
}

test('approved extraction preserves the source and opens dependencies only from reviewed committed heads',async t=>{
  const s=makeSut(t);writeFileSync(join(s.task.cwd,'shared.txt'),'foundation\n');writeFileSync(join(s.task.cwd,'child.txt'),'consumer\n')
  s.save([s.slice('base',['shared.txt']),s.slice('child',['child.txt'],['base'])]);const fingerprint=workspaceDigest(s.task.cwd),packet=await s.preview()
  await assert.rejects(s.app.command('split.approve',{taskId:s.task.id,digest:'stale',note:'approve'}),/exact/)
  assert.equal(s.app.store.list('workspaces').length,1)
  let record=await s.approve();assert.ok(record.nodes[0].taskId);assert.equal(record.nodes[1].taskId,null);assert.equal(workspaceDigest(s.task.cwd),fingerprint)
  assert.equal((await s.app.command('split.advance-preview',{taskId:s.task.id})).ready.length,0)
  const base=s.reviewed(record.nodes[0]);record=await s.advance();const child=s.app.store.get('tasks',record.nodes[1].taskId)
  assert.equal(child.baseSha,git(base.cwd,['rev-parse','HEAD']));assert.equal(child.splitParentId,s.task.id);assert.equal(child.splitPolicy,false);assert.equal(readFileSync(join(child.cwd,'child.txt'),'utf8'),'consumer\n')
  s.reviewed(record.nodes[1]);record=await s.advance();assert.ok(record.integration.taskId)
  const integrated=s.reviewed(record.integration);assert.equal(readFileSync(join(integrated.cwd,'shared.txt'),'utf8'),'foundation\n');assert.equal(readFileSync(join(integrated.cwd,'child.txt'),'utf8'),'consumer\n')
  record=await s.advance();assert.equal(record.state,'completed');assert.equal(s.app.store.get('tasks',s.task.id).splitDelivery.taskId,integrated.id);assert.equal(workspaceDigest(s.task.cwd),fingerprint)
  assert.equal(packet.sourceFingerprint,fingerprint)
})

test('multiple prerequisites require a reviewed integration before dependent creation',async t=>{
  const s=makeSut(t,'feature-decompose');s.save([s.slice('a',['a.txt']),s.slice('b',['b.txt']),s.slice('consumer',['c.txt'],['a','b'])])
  let record=await s.approve();s.reviewed(record.nodes[0],{'a.txt':'A'});s.reviewed(record.nodes[1],{'b.txt':'B'})
  record=await s.advance();assert.equal(record.nodes[2].taskId,null);assert.equal(record.joins.length,1)
  const joined=s.reviewed(record.joins[0]);record=await s.advance();const child=s.app.store.get('tasks',record.nodes[2].taskId)
  assert.equal(child.baseSha,git(joined.cwd,['rev-parse','HEAD']));assert.equal(readFileSync(join(child.cwd,'a.txt'),'utf8'),'A');assert.equal(readFileSync(join(child.cwd,'b.txt'),'utf8'),'B')
})

test('shared-file extraction requires ordered semantic edits and exact reconstruction',async t=>{
  const s=makeSut(t);writeFileSync(join(s.task.cwd,'shared.txt'),'final\n');const a=s.slice('a',['shared.txt']),b=s.slice('b',['shared.txt'],['a'])
  s.save([a,b]);await assert.rejects(s.preview(),/Shared files/)
  a.edits=[{path:'shared.txt',before:'before\n',after:'middle\n'}];b.edits=[{path:'shared.txt',before:'middle\n',after:'wrong\n'}];s.save([a,b]);await assert.rejects(s.preview(),/does not preserve/)
  b.edits[0].after='final\n';s.save([a,b]);let record=await s.approve();s.reviewed(record.nodes[0]);record=await s.advance();assert.equal(readFileSync(join(s.app.store.get('tasks',record.nodes[1].taskId).cwd,'shared.txt'),'utf8'),'final\n')
})

test('source drift, unsafe paths, unowned changes and executable extraction fail before allocation',async t=>{
  const s=makeSut(t);writeFileSync(join(s.task.cwd,'shared.txt'),'after');writeFileSync(join(s.task.cwd,'new.txt'),'new');s.save([s.slice('a',['shared.txt']),s.slice('b',['new.txt'])]);const packet=await s.preview()
  writeFileSync(join(s.task.cwd,'new.txt'),'drift');await assert.rejects(s.app.command('split.approve',{taskId:s.task.id,digest:packet.digest,note:'approve'}),/source or instructions changed/)
  s.save([s.slice('a',['shared.txt']),s.slice('b',['../escape'])]);await assert.rejects(s.preview(),/exact paths/)
  s.save([s.slice('a',['shared.txt']),s.slice('b',['missing.txt'])]);await assert.rejects(s.preview(),/every source change/)
  s.save([s.slice('a',['shared.txt']),s.slice('b',['new.txt'])]);chmodSync(join(s.task.cwd,'new.txt'),0o755);await assert.rejects(s.preview(),/executable/)
  assert.equal(s.app.store.list('workspaces').length,1)
})

test('partial destination failure is visible and retry reuses its worktree',async t=>{
  const s=makeSut(t);writeFileSync(join(s.task.cwd,'shared.txt'),'after');writeFileSync(join(s.task.cwd,'new.txt'),'new');s.save([s.slice('a',['shared.txt']),s.slice('b',['new.txt'],['a'])])
  const original=s.app.workflows.create.bind(s.app.workflows);s.app.workflows.create=()=>{throw Error('Simulated persistence outage')}
  await assert.rejects(s.approve(),/outage/);let record=s.app.store.get('splits',s.task.id);const workspace=record.nodes[0].workspaceId;assert.ok(workspace);assert.equal(record.nodes[0].state,'blocked')
  s.app.workflows.create=original;record=await s.advance();assert.equal(record.nodes[0].workspaceId,workspace);assert.ok(record.nodes[0].taskId);assert.equal(s.app.store.list('workspaces').length,2)
})

test('declining a split continues the same pending plan without allocating child activities',async t=>{
  const s=makeSut(t,'feature-decompose');s.save([s.slice('a',['a.txt']),s.slice('b',['b.txt'])]);s.task.status='awaiting_split_decision';s.task.splitReturn='plan';s.task.plan={digest:'approved-later'};s.app.store.put('tasks',s.task)
  const result=await s.app.command('split.keep',{taskId:s.task.id,digest:digest(s.task.featureAnalysis),note:'Keep cohesive work together'})
  assert.equal(result.id,s.task.id);assert.equal(result.status,'awaiting_plan_approval');assert.equal(result.plan.digest,'approved-later');assert.equal(s.app.store.list('tasks').length,1)
})

test('changed aggregate cannot complete extraction even after a new simulated review and commit',async t=>{
  const s=makeSut(t);writeFileSync(join(s.task.cwd,'shared.txt'),'after');writeFileSync(join(s.task.cwd,'new.txt'),'new');s.save([s.slice('a',['shared.txt']),s.slice('b',['new.txt'])])
  let record=await s.approve();s.reviewed(record.nodes[0]);s.reviewed(record.nodes[1]);record=await s.advance();s.reviewed(record.integration,{'new.txt':'unexpected correction'})
  await assert.rejects(s.advance(),/aggregate differs/);assert.equal(s.app.store.get('splits',s.task.id).state,'active')
})

test('standalone split questions can be answered and reassessed in the same activity',async t=>{
  const s=makeSut(t,'feature-decompose');s.save([]);s.task.featureAnalysis.decision='needs_decision';s.task.featureAnalysis.openQuestions=['Which contract is stable?'];s.app.store.put('tasks',s.task)
  const result=await s.app.command('split.answer',{taskId:s.task.id,digest:digest(s.task.featureAnalysis),text:'Use the approved shared contract'})
  assert.equal(result.id,s.task.id);assert.equal(result.status,'queued');assert.equal(result.stage,'feature-decompose');assert.equal(result.answers.at(-1).text,'Use the approved shared contract');assert.equal(s.app.store.list('tasks').length,1)
})

test('extraction preserves UTF-8 BOM, trailing newlines and deletions through reconstruction',async t=>{
  const s=makeSut(t),content='\uFEFFação\n\n';rmSync(join(s.task.cwd,'shared.txt'));writeFileSync(join(s.task.cwd,'new.txt'),content)
  s.save([s.slice('remove',['shared.txt']),s.slice('add',['new.txt'])]);let record=await s.approve();s.reviewed(record.nodes[0]);s.reviewed(record.nodes[1]);record=await s.advance();const final=s.reviewed(record.integration);record=await s.advance()
  assert.equal(record.state,'completed');assert.deepEqual(readFileSync(join(final.cwd,'new.txt')),Buffer.from(content));assert.equal(git(final.cwd,['ls-files','shared.txt']),'')
})

test('split concurrency is approval-bound and a failed stage releases its slot',async t=>{
  const s=makeSut(t,'feature-decompose')
  s.task.limits.tokenPolicy='pause_before_call'
  s.save(['a','b','c'].map(key=>s.slice(key,[key+'.txt'])))
  const {workflows,store}=s.app
  const input={taskId:s.task.id}
  await assert.rejects(s.app.command('split.preview',{...input,maxParallel:0}),/concurrency/)
  const packet=await s.preview()
  assert.equal(packet.maxParallel,2)
  await assert.rejects(s.app.command('split.approve',{...input,maxParallel:3,digest:packet.digest,note:'Changed concurrency'}),/exact/)
  const record=await s.approve()
  const tasks=record.nodes.map(item=>store.get('tasks',item.taskId))
  assert.equal(new Set(tasks.map(task=>task.cwd)).size,3)
  assert.ok(tasks.every(task=>task.limits.tokenPolicy==='pause_before_call' && !task.autoConduct && !task.delegateProposals))
  const started=[],release=[]
  workflows.concurrency=null
  workflows.perform=async task=>{
    started.push(task.id)
    await new Promise((resolve,reject)=>release.push({resolve,reject}))
    task.status='awaiting_plan_approval'
    store.put('tasks',task)
  }
  delete workflows.pump
  workflows.pump()
  assert.equal(started.length,2)
  assert.equal(workflows.active.size,2)
  release[0].reject(new Error('Fixture interruption'))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(store.get('tasks',started[0]).status,'failed')
  assert.equal(started.length,3)
  assert.equal(workflows.active.size,2)
  release[1].resolve()
  release[2].resolve()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(workflows.activeSplits.size,0)
  assert.equal(workflows.active.size,0)
})

test('aggregate review retains the exact approved integration digest',async t=>{
  const s=makeSut(t,'feature-decompose')
  s.save([s.slice('a',['a.txt']),s.slice('b',['b.txt'])])
  const record=await s.approve()
  s.reviewed(record.nodes[0],{'a.txt':'first'})
  s.reviewed(record.nodes[1],{'b.txt':'second'})
  const taskId=s.task.id
  const preview=await s.app.command('split.advance-preview',{taskId})
  const updated=await s.app.command('split.advance',{taskId,digest:preview.digest,note:'Reviewed exact aggregate'})
  const integrated=s.app.store.get('tasks',updated.integration.taskId)
  assert.equal(integrated.plan.approval.sourceSplitDigest,preview.digest)
  assert.notEqual(preview.digest,record.approval.digest)
  assert.equal(integrated.lintBeforeReview,true)
  assert.ok(integrated.stages.includes('review'))
})

test('a real approved fixture delivery closes the child and still satisfies its dependent',async t=>{
  const s=makeSut(t,'feature-decompose')
  s.save([s.slice('first',['a.txt']),s.slice('second',['b.txt'],['first'])])
  const record=await s.approve()
  const task=s.app.store.get('tasks',record.nodes[0].taskId)
  writeFileSync(join(task.cwd,'a.txt'),'fixture')
  git(task.cwd,['config','user.name','Fixture'])
  git(task.cwd,['config','user.email','fixture@example.invalid'])
  task.status='ready_for_manual_review'
  task.stage='done'
  task.baseline=task.finalDigest=workspaceDigest(task.cwd)
  s.app.store.put('tasks',task)
  const plan=await s.app.command('git.plan',{taskId:task.id,groups:[{message:'Fixture part',paths:['a.txt']}]})
  const receipt=await s.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Synthetic test only',hooksAuthorized:true})
  assert.equal(receipt.status,'completed')
  assert.equal(s.app.store.get('tasks',task.id).organization.state,'closed')
  const preview=()=>s.app.command('split.advance-preview',{taskId:s.task.id})
  assert.equal((await preview()).ready[0].sha,receipt.completed[0].sha)
  s.app.store.put('deliveries',{...receipt,taskId:'another'})
  assert.equal((await preview()).ready.length,0)
  s.app.store.put('deliveries',receipt)
  const updated=await s.advance()
  assert.equal(updated.nodes[1].startSha,receipt.completed[0].sha)
})

test('two isolated slices integrate and pass a real offline check before the coordinator accepts the delivery',async t=>{
  const {verificationPreview,verifyIndependently}=await import('../factory/independent-checks.mjs')
  const s=makeSut(t,'feature-decompose')
  const {app,task}=s
  await app.command('project.test-recipes',{id:task.projectId,recipes:{isolated:{command:'node',args:['check.mjs']}}})
  s.save([s.slice('value',['value.mjs']),s.slice('consumer',['check.mjs'])])
  let split=await s.approve()
  const first=s.reviewed(split.nodes[0],{'value.mjs':'export const value=42'})
  const second=s.reviewed(split.nodes[1],{'check.mjs':"import {value} from './value.mjs'; if(value!==42)process.exit(1)"})
  assert.notEqual(first.cwd,second.cwd)
  split=await s.advance()
  const aggregate=app.store.get('tasks',split.integration.taskId)
  assert.equal(aggregate.splitAggregate,true)
  const baseline=workspaceDigest(aggregate.cwd)
  app.store.put('tasks',{...aggregate,status:'ready_for_manual_review',stage:'done',baseline,finalDigest:baseline,
    results:[{stage:'review',baseline,result:{summary:'Synthetic review'}}]})
  const input={id:aggregate.id,projectId:task.projectId}
  const plan=()=>app.command('git.plan',{taskId:aggregate.id,groups:[{message:'Fixture combined check',paths:['value.mjs','check.mjs']}]})
  await assert.rejects(plan(),/independent verification/)
  const {digest}=verificationPreview(app,input)
  const report=await verifyIndependently(app,{...input,digest,confirm:true},new AbortController().signal)
  if(report.results[0].reason==='sandbox_unavailable'){
    await assert.rejects(plan(),/did not pass/)
    return
  }
  assert.equal(report.results[0].status,'passed',JSON.stringify(report.results))
  git(aggregate.cwd,['config','user.name','Fixture'])
  git(aggregate.cwd,['config','user.email','fixture@example.invalid'])
  const packet=await plan()
  const receipt=await app.command('git.commit',{id:packet.id,digest:packet.digest,note:'Isolated fixture only',hooksAuthorized:true})
  assert.equal(receipt.status,'completed',receipt.failureReason)
  const ready=await app.command('split.advance-preview',{taskId:task.id})
  assert.equal(ready.integration.evidence.reportId,report.id)
  t.diagnostic("Offline combined check passed and verified receipt matched the committed aggregate.")
  assert.equal((await s.advance()).state,'completed')
})
