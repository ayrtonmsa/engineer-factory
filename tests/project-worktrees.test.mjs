import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync, readlinkSync, chmodSync, statSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { digest, git, workspaceDigest } from '../src/files.mjs'
import { GitDelivery } from '../src/git-delivery.mjs'
import { PullRequests } from '../src/pull-requests.mjs'
import { prepareProposal } from '../src/proposals.mjs'

function makeSut(t){
  const root=mkdtempSync(join(tmpdir(),'engineer-linked-')),repository=join(root,'repository')
  mkdirSync(repository);git(repository,['init','-b','develop']);git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  mkdirSync(join(repository,'.codex/skills/repo-worktree'),{recursive:true})
  writeFileSync(join(repository,'AGENTS.md'),'Fixture instructions')
  writeFileSync(join(repository,'.codex/skills/repo-worktree/SKILL.md'),'One branch per worktree; preserve manual work.')
  writeFileSync(join(repository,'.gitignore'),'.worktrees/\n')
  writeFileSync(join(repository,'file.txt'),'before');git(repository,['add','.']);git(repository,['commit','-m','Base'])
  const app=application({root:join(root,'data'),origin:'http://127.0.0.1:4328',model:{run(){throw Error('Unexpected provider')}}})
  const project=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md','.codex/skills'],baseBranch:'develop'})
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true})})
  const configure=input=>app.command('project.worktree.configure',{projectId:project.id,...input})
  return {root,repository,app,project,configure}
}

function cleanupSut(t){
  const sut=makeSut(t),projectId=sut.project.id
  const preview=()=>sut.app.command('workspace.cleanup-preview',{projectId})
  const apply=(view,items,extra={})=>sut.app.command('workspace.cleanup-apply',{projectId,candidateIds:items.map(item=>item.id),digest:view.digest,confirm:true,...extra})
  function add(name,detached=false){
    const path=join(sut.root,name)
    git(sut.repository,['worktree','add',...(detached?['--detach']:['-b',name]),'--',path,'HEAD'])
    return path
  }
  return {...sut,preview,apply,add}
}

async function withBuiltinMocks(t, methods, run){
  const mocks=[]
  try{
    for(const [target,name,wrap] of methods){
      const original=target[name]
      mocks.push(t.mock.method(target,name,wrap(original)))
    }
    syncBuiltinESMExports()
    return await run()
  }finally{
    for(const mock of mocks.reverse())mock.mock.restore()
    syncBuiltinESMExports()
  }
}

function withCheckoutReads(t,path,run){
  const reads=[]
  const observes=file=>typeof file==='string'&&(file===path||file.startsWith(path+'/'))
  const watch=name=>[fs,name,original=>(file,...args)=>{
    if(observes(file))reads.push([name,file])
    return original(file,...args)
  }]
  return withBuiltinMocks(t,[
    ...['existsSync','realpathSync','lstatSync','readFileSync','readdirSync','openSync'].map(watch),
    [childProcess,'execFileSync',execute=>(file,args,...options)=>{
      if(file==='git'&&args.some(observes))reads.push(['git',...args])
      return execute(file,args,...options)
    }]
  ],()=>run(reads))
}

const mountInfoPath='/proc/self/mountinfo'
function mountField(path){
  return path.replaceAll('\\','\\134').replaceAll(' ','\\040').replaceAll('\t','\\011').replaceAll('\n','\\012')
}
function mountInfo(...paths){
  return ['/',...paths].map((path,index)=>{
    return `${index+1} 1 8:1 / ${mountField(path)} rw - ext4 /dev/fixture rw\n`
  }).join('')
}

test('cleanup rejects mounts anywhere in a candidate before traversal and fails closed on invalid mount information',async t=>{
  const sut=cleanupSut(t),path=sut.add('mount-check')
  const local=join(path,'local data'),modules=join(path,'node_modules')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'local data/\nnode_modules/\n')
  mkdirSync(local);mkdirSync(modules)
  writeFileSync(join(local,'original'),'untouched')
  const namespaceMount=(point,root='net:[1234]',type='nsfs')=>`98 34 0:4 ${root} ${mountField(point)} rw shared:1 - ${type} nsfs rw\n`
  const external='/run/netns/demo'
  let data=mountInfo(path+'-sibling'),traversals=0
  await withBuiltinMocks(t,[
    [fs,'readFileSync',read=>(file,...args)=>{
      if(file!==mountInfoPath)return read(file,...args)
      if(data===null)throw Error('Synthetic mount information failure')
      return data
    }],
    [fs,'readdirSync',read=>(file,...args)=>{
      if(file===path||file.startsWith(path+'/'))traversals++
      return read(file,...args)
    }],
    [childProcess,'execFileSync',execute=>(file,args,...options)=>{
      if(file==='git'&&args[0]==='-C'&&args[1]===path)traversals++
      return execute(file,args,...options)
    }]
  ],async()=>{
    const candidate=async()=> (await sut.preview()).candidates.find(item=>item.path===path)
    assert.equal((await candidate()).status,'eligible')
    assert.ok(traversals>0)
    data=mountInfo()+namespaceMount(external)
    traversals=0
    assert.equal((await candidate()).status,'eligible')
    assert.ok(traversals>0)
    for(const value of [
      mountInfo()+namespaceMount(path),
      mountInfo()+namespaceMount(local),
      mountInfo()+namespaceMount(join(modules,'nested')),
      mountInfo()+namespaceMount(external,'net:[1234]','ext4'),
      mountInfo()+namespaceMount(external,'net:[invalid]'),
      mountInfo()+namespaceMount(external,'relative'),
      mountInfo()+namespaceMount('relative'),
      mountInfo()+namespaceMount('/run/netns/../demo'),
      namespaceMount(external),
      mountInfo(path),mountInfo(local),mountInfo(join(local,'original')),mountInfo(modules),mountInfo(join(modules,'nested')),
      null,'','invalid\n','1 1 8:1 / / rw\n',mountInfo().trimEnd(),mountInfo()+'2 1 8:1 / /bad\\999 rw - ext4 /dev/fixture rw\n'
    ]){
      data=value;traversals=0
      const item=await candidate()
      assert.equal(item.status,'blocked')
      assert.ok(item.blockers.includes('unsafe'))
      assert.equal(traversals,0)
    }
  })
  assert.equal(readFileSync(join(local,'original'),'utf8'),'untouched')
})

test('cleanup rechecks all mounts after preview and after preservation',async t=>{
  const sut=cleanupSut(t),path=sut.add('late-mount'),local=join(path,'local')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'local/\n')
  mkdirSync(local);writeFileSync(join(local,'original'),'recoverable')
  let mounted=false,afterCopy=false,removals=0
  await withBuiltinMocks(t,[
    [fs,'readFileSync',read=>(file,...args)=>{
      if(file===mountInfoPath)return mounted?mountInfo(local):mountInfo()
      const value=read(file,...args)
      if(afterCopy&&typeof file==='string'&&file.startsWith(join(sut.app.store.root,'worktree-recovery-'))&&file.endsWith('/manifest.json'))mounted=true
      return value
    }],
    [childProcess,'execFileSync',execute=>(file,args,...options)=>{
      if(file==='git'&&args.at(-1)===path&&args.at(-3)==='remove'){
        removals++;throw Error('Unexpected removal')
      }
      return execute(file,args,...options)
    }]
  ],async()=>{
    const view=await sut.preview(),item=view.candidates.find(entry=>entry.path===path)
    assert.equal(item.status,'eligible')
    mounted=true
    await assert.rejects(sut.apply(view,[item]),/preview expired/)
    mounted=false;afterCopy=true
    const [result]=(await sut.apply(view,[item])).results
    assert.equal(mounted,true)
    assert.equal(result.id,item.id);assert.equal(result.status,'failed');assert.equal(result.reason,'stale')
    assert.ok(result.recoveryId)
    assert.equal(readFileSync(join(sut.app.store.root,'worktree-recovery-'+result.recoveryId,'files','local','original'),'utf8'),'recoverable')
    assert.equal(removals,0)
  })
  assert.equal(readFileSync(join(local,'original'),'utf8'),'recoverable')
  assert.ok(existsSync(join(path,'.git')))
})

for(const failure of ['preservation','git'])test(`cleanup isolates a synthetic ${failure} failure and retains recoverable data`,async t=>{
  const sut=cleanupSut(t),first=sut.add('failed-item'),second=sut.add('successful-item')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'local/\nnode_modules/\n')
  mkdirSync(join(first,'local'));mkdirSync(join(first,'node_modules'))
  writeFileSync(join(first,'local','original'),'private fixture')
  writeFileSync(join(first,'node_modules','unique'),'dependency fixture')
  const originalInode=statSync(join(first,'node_modules'),{bigint:true}).ino
  writeFileSync(join(first,'pr-description.md'),'draft fixture')
  const view=await sut.preview(),items=[first,second].map(path=>view.candidates.find(item=>item.path===path))
  assert.ok(items.every(item=>item.status==='eligible'))
  const attempts=[]
  let failedOpen=false,recovery,verifiedBeforeRemoval=false
  const result=await withBuiltinMocks(t,[
    [fs,'openSync',open=>(file,flags,...args)=>{
      if(flags==='wx'&&typeof file==='string'&&file.startsWith(join(sut.app.store.root,'worktree-recovery-'))&&file.endsWith('/files/local/original')){
        recovery=file.slice(0,-'/files/local/original'.length)
        if(failure==='preservation'){
          failedOpen=true
          throw Object.assign(Error('Synthetic preservation failure'),{code:'ENOSPC'})
        }
      }
      return open(file,flags,...args)
    }],
    [childProcess,'execFileSync',execute=>(file,args,...options)=>{
      if(file==='git'&&args[0]==='-C'&&args[1]===sut.repository&&args.at(-4)==='worktree'&&args.at(-3)==='remove'&&args.at(-2)==='--'){
        attempts.push(args.at(-1))
        if(args.at(-1)===first){
          if(failure==='git'){
            const manifest=JSON.parse(readFileSync(join(recovery,'manifest.json'),'utf8'))
            verifiedBeforeRemoval=manifest.item.id===items[0].id&&
              readFileSync(join(recovery,'files','local','original'),'utf8')==='private fixture'&&
              readFileSync(join(recovery,'files','pr-description.md'),'utf8')==='draft fixture'&&
              readFileSync(join(recovery,'files','node_modules','unique'),'utf8')==='dependency fixture'
          }
          throw Error('Synthetic Git refusal')
        }
      }
      return execute(file,args,...options)
    }]
  ],()=>sut.apply(view,items))
  assert.deepEqual(result.results.map(({id,status,reason})=>({id,status,reason})),[
    {id:items[0].id,status:'failed',reason:failure},
    {id:items[1].id,status:'removed',reason:undefined}
  ])
  assert.deepEqual(attempts,failure==='preservation'?[second]:[first,second])
  assert.equal(failedOpen,failure==='preservation')
  assert.ok(existsSync(join(first,'.git')));assert.equal(existsSync(second),false)
  assert.equal(readFileSync(join(first,'local','original'),'utf8'),'private fixture')
  assert.equal(readFileSync(join(first,'pr-description.md'),'utf8'),'draft fixture')
  assert.equal(readFileSync(join(first,'file.txt'),'utf8'),'before')
  const [failed,success]=result.results
  const history=sut.app.store.list('worktree-removals')
  assert.equal(history.length,failure==='git'?2:1)
  const completed=history.find(record=>record.id===success.recoveryId)
  assert.equal(completed.projectId,sut.project.id)
  assert.ok(completed.manifestDigest && !completed.pending)
  if(failure==='preservation'){
    assert.equal(result.results[0].recoveryId,undefined)
    assert.equal(readFileSync(join(first,'node_modules','unique'),'utf8'),'dependency fixture')
    assert.equal(existsSync(join(recovery,'manifest.json')),false)
  }else{
    assert.equal(verifiedBeforeRemoval,true)
    assert.equal(recovery,join(sut.app.store.root,'worktree-recovery-'+result.results[0].recoveryId))
    assert.equal(JSON.parse(readFileSync(join(recovery,'manifest.json'),'utf8')).item.id,items[0].id)
    assert.equal(readFileSync(join(recovery,'files','local','original'),'utf8'),'private fixture')
    assert.equal(readFileSync(join(recovery,'files','pr-description.md'),'utf8'),'draft fixture')
    const restored=history.find(record=>record.id===failed.recoveryId)
    assert.equal(failed.dependencies,'restored')
    assert.equal(restored.pending.restored,true)
    assert.equal(restored.pending.path,first)
    assert.equal(restored.projectId,sut.project.id)
    assert.equal(restored.manifestDigest,digest(JSON.parse(readFileSync(join(recovery,'manifest.json'),'utf8'))))
    assert.deepEqual(statSync(join(first,'node_modules'),{bigint:true}).ino,originalInode)
    assert.equal(readFileSync(join(first,'node_modules','unique'),'utf8'),'dependency fixture')
    assert.equal(existsSync(join(recovery,'files','node_modules')),false)
    assert.deepEqual(await sut.app.command('workspace.moves-list',{projectId:sut.project.id}),[])
  }
})

function createCwdOnlyAnalysis(sut,path,goal){
  const skill=join(sut.repository,'.codex/skills/repo-feature-split-prs')
  mkdirSync(skill,{recursive:true});writeFileSync(join(skill,'SKILL.md'),'Analyze the selected checkout only.')
  return sut.app.command('task.create',{projectId:sut.project.id,profile:'feature-split-prs',analysisWorktree:path,goal})
}

for(const scenario of ['questions','coordinator'])test(`cleanup blocks split commands for a removed cwd-only ${scenario} checkout`,async t=>{
  const sut=cleanupSut(t),path=sut.add('split-history')
  const {app,project}=sut
  const task=await createCwdOnlyAnalysis(sut,path,'Assess the split source')
  const taskId=task.id,baseline=workspaceDigest(path)
  assert.equal(task.workspaceId,null);assert.equal(task.cwd,path)
  const questions=scenario==='questions'
  task.status=questions?'completed':'awaiting_parts'
  task.featureAnalysis={kind:task.profile,decision:questions?'needs_decision':'split',baseline,
    openQuestions:questions?['Which contract is stable?']:[],slices:[],instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  if(!questions)task.splitId=taskId
  app.store.put('tasks',task)
  let approval
  if(questions){
    approval={taskId,digest:digest(task.featureAnalysis),text:'Use the approved shared contract'}
  }else{
    app.store.put('splits',{id:taskId,taskId,projectId:project.id,projectDigest:digest(app.store.get('projects',project.id)),
      state:'active',kind:task.profile,source:path,sourceFingerprint:baseline,baseSha:git(path,['rev-parse','HEAD']),
      nodes:[{id:'first',taskId:null,state:'waiting',dependsOn:[]}],joins:[],integration:null})
    const packet=await app.command('split.advance-preview',{taskId})
    assert.deepEqual(packet.ready.map(node=>node.id),['first'])
    approval={taskId,digest:packet.digest,note:'Approve the displayed split progress'}
    await app.command('task.organize',{id:taskId,action:'archive',note:'Archive the split coordinator'})
  }
  const view=await sut.preview(),item=view.candidates.find(candidate=>candidate.path===path)
  assert.equal(item.status,'eligible')
  const result=await sut.apply(view,[item])
  assert.equal(result.results[0].status,'removed');assert.equal(existsSync(path),false)
  if(!questions){
    const reopened=await app.command('task.organize',{id:taskId,action:'reopen',note:'Inspect the split history'})
    assert.equal(reopened.organization.state,'active');assert.equal(reopened.status,'awaiting_parts')
  }
  const pump=t.mock.method(app.workflows,'pump',()=>{})
  const enqueue=t.mock.method(app.workflows,'enqueue',()=>{throw Error('Unexpected enqueue')})
  const unavailable=/original task checkout is unavailable/i
  async function assertBlocked(){
    const before=app.store.get('tasks',taskId),splits=app.store.list('splits')
    const events=app.store.events(taskId)
    await withCheckoutReads(t,path,async reads=>{
      const inspection=await app.command('task.inspect',{id:taskId})
      assert.equal(inspection.task.checkoutUnavailable,true)
      assert.equal(inspection.analysisFreshness,'unavailable')
      if(questions){
        assert.equal(inspection.analysisDigest,approval.digest)
        await assert.rejects(()=>app.command('split.answer',approval),unavailable)
      }else{
        await assert.rejects(()=>app.command('split.advance-preview',{taskId}),unavailable)
        await assert.rejects(()=>app.command('split.advance',approval),unavailable)
      }
      assert.deepEqual(reads,[])
    })
    assert.equal(enqueue.mock.callCount(),0);assert.equal(pump.mock.callCount(),0)
    assert.deepEqual(app.store.get('tasks',taskId),before)
    assert.deepEqual(app.store.list('splits'),splits)
    assert.deepEqual(app.store.events(taskId),events)
    assert.equal(app.store.list('tasks').length,1)
  }
  try{
    await assertBlocked()
    git(sut.repository,['worktree','add','--',path,'split-history'])
    assert.equal(workspaceDigest(path),baseline)
    await assertBlocked()
  }finally{enqueue.mock.restore();pump.mock.restore()}
})

async function waitForSplitIdle(app,message){
  for(let attempt=0;attempt<250&&!app.isIdle();attempt++)await new Promise(resolve=>setTimeout(resolve,10))
  assert.ok(app.isIdle(),message)
}

async function reviewedSplitSut(t){
  const sut=cleanupSut(t),{app,project}=sut
  await sut.configure()
  t.mock.method(app.workflows,'pump',()=>{})
  const create=branch=>app.command('task.create',{projectId:project.id,profile:'feature',goal:'Prepare a linked split fixture',createWorkspace:true,workspaceBranch:branch,revision:'develop'})
  const parent=await create('feature/SPLIT-1'),part=await create('feature/SPLIT-2')
  await waitForSplitIdle(app,'Timed out waiting for the initial workspace dependency checks.')
  const taskId=parent.id,owner=app.store.get('tasks',taskId),child=app.store.get('tasks',part.id)
  owner.status='awaiting_parts';owner.splitId=taskId
  app.store.put('tasks',owner)
  const startSha=git(child.cwd,['rev-parse','HEAD'])
  writeFileSync(join(child.cwd,'file.txt'),'reviewed prerequisite')
  git(child.cwd,['add','file.txt']);git(child.cwd,['commit','-m','Reviewed prerequisite'])
  const head=git(child.cwd,['rev-parse','HEAD'])
  assert.notEqual(head,startSha)
  child.status='ready_for_manual_review';child.stage='done';child.splitParentId=taskId
  child.baseline=child.finalDigest=workspaceDigest(child.cwd)
  app.store.put('tasks',child)
  const first={id:'first',taskId:child.id,workspaceId:child.workspaceId,startSha,state:'created',dependsOn:[],paths:['file.txt'],branch:'feature/SPLIT-2'}
  const next={id:'next',title:'Prepare the dependent',taskId:null,workspaceId:null,state:'waiting',dependsOn:['first'],paths:['next.txt'],branch:'feature/SPLIT-3',prTarget:first.branch,acceptanceCriteria:['Use the reviewed prerequisite']}
  const record={id:taskId,taskId,projectId:project.id,projectDigest:digest(app.store.get('projects',project.id)),state:'active',kind:'feature-decompose',
    source:owner.cwd,sourceFingerprint:workspaceDigest(owner.cwd),baseSha:startSha,baseBranch:'develop',nodes:[first,next],joins:[],integration:null}
  app.store.put('splits',record)
  const packet=await app.command('split.advance-preview',{taskId})
  assert.equal(packet.predecessors.first.head,head)
  assert.deepEqual(packet.ready.map(item=>[item.id,item.sha]),[['next',head]])
  const approval={taskId,digest:packet.digest,note:'Approve the reviewed prerequisite commit'}
  return {...sut,taskId,child,head,record,approval}
}

function recreateReviewedCheckout({repository,child,record,head}){
  git(repository,['worktree','add','--',child.cwd,record.nodes[0].branch])
  assert.equal(git(child.cwd,['rev-parse','HEAD']),head)
  assert.equal(workspaceDigest(child.cwd),child.finalDigest)
}

test('split advancement prepares a waiting dependent from the original reviewed checkout',async t=>{
  const {app,taskId,head,approval}=await reviewedSplitSut(t)
  await assert.rejects(()=>app.command('split.advance',{...approval,digest:'stale'}),/current predecessor SHAs/)
  assert.equal(app.store.get('splits',taskId).nodes[1].taskId,null)
  assert.equal(app.store.list('workspaces').length,2)
  const advanced=await app.command('split.advance',approval)
  const dependent=app.store.get('tasks',advanced.nodes[1].taskId)
  assert.equal(dependent.splitParentId,taskId);assert.equal(dependent.baseSha,head)
  assert.equal(git(dependent.cwd,['rev-parse','HEAD']),head)
  assert.equal(readFileSync(join(dependent.cwd,'file.txt'),'utf8'),'reviewed prerequisite')
  await waitForSplitIdle(app,'Timed out waiting for the dependent workspace check.')
})

test('split advancement rejects removed participants before reading any checkout or changing progress',async t=>{
  const sut=await reviewedSplitSut(t),{app,repository,taskId,child,record,approval}=sut
  const reopened=await removeReviewedCheckout(sut)
  assert.equal(reopened.organization.state,'active');assert.equal(reopened.status,'ready_for_manual_review')
  const enqueue=t.mock.method(app.workflows,'enqueue',()=>{throw Error('Unexpected enqueue')})
  const state=()=>({tasks:app.store.list('tasks'),splits:app.store.list('splits'),workspaces:app.store.list('workspaces'),
    events:[app.store.events(taskId),app.store.events(child.id)],worktrees:git(repository,['worktree','list','--porcelain']),
    branches:git(repository,['for-each-ref','--format=%(refname) %(objectname)','refs/heads/'])})
  async function assertBlocked(){
    const before=state(),unavailable=/original task checkout is unavailable/i
    await withCheckoutReads(t,repository,async reads=>{
      await assert.rejects(()=>app.command('split.advance-preview',{taskId}),unavailable)
      await assert.rejects(()=>app.command('split.advance',approval),unavailable)
      assert.deepEqual(reads,[])
    })
    assert.equal(enqueue.mock.callCount(),0);assert.equal(app.workflows.pump.mock.callCount(),0)
    assert.deepEqual(state(),before)
    assert.equal(existsSync(join(repository,'.worktrees','feature-SPLIT-3')),false)
  }
  async function assertHistory(){
    await withCheckoutReads(t,child.cwd,async reads=>{
      const inspection=await app.command('task.inspect',{id:child.id})
      const report=await app.command('task.report',{id:child.id})
      assert.equal(inspection.task.checkoutUnavailable,true);assert.equal(inspection.currentCheckout,null)
      assert.equal(inspection.task.status,'ready_for_manual_review')
      assert.ok(inspection.events.some(event=>event.type==='task_organized'))
      assert.equal(report.taskId,child.id);assert.equal(report.status,'ready_for_manual_review')
      assert.equal(report.baseline,child.finalDigest);assert.deepEqual(reads,[])
    })
  }
  await assertBlocked();await assertHistory()
  recreateReviewedCheckout(sut)
  assert.equal(readFileSync(join(child.cwd,'file.txt'),'utf8'),'reviewed prerequisite')
  await assertBlocked();await assertHistory()
  // Isolate each indirect role so the original node cannot trigger the guard for it.
  const [first,next]=record.nodes
  const waiting={...first,taskId:null,workspaceId:null,state:'waiting'}
  const aggregate={...first,id:'join-next',aggregate:true,forSlice:'next'}
  app.store.put('splits',{...record,nodes:[waiting,next],joins:[aggregate]})
  await assertBlocked()
  app.store.put('splits',{...record,nodes:[waiting,next],integration:{...aggregate,id:'integration',forSlice:null}})
  await assertBlocked()
})

async function removeReviewedCheckout(sut,closed=false){
  const {app,child}=sut
  if(!closed)await app.command('task.organize',{id:child.id,action:'archive',note:'Archive the original checkout'})
  const view=await sut.preview(),item=view.candidates.find(value=>value.path===child.cwd)
  assert.equal(item.status,'eligible')
  assert.equal((await sut.apply(view,[item])).results[0].status,'removed')
  assert.equal(existsSync(child.cwd),false)
  if(!closed)return app.command('task.organize',{id:child.id,action:'reopen',note:'Retain the historical decision'})
}

async function withRemovedReviewedCheckout(t,sut,check,{closed=false}={}){
  const {app,child,repository,taskId}=sut
  await removeReviewedCheckout(sut,closed)
  const collections=['tasks','workspaces','splits','integrations','proposals','deliveries','publications','pull-requests']
  const state=()=>({records:collections.map(name=>app.store.list(name)),events:[app.store.events(taskId),app.store.events(child.id)],
    worktrees:git(repository,['worktree','list','--porcelain'])})
  for(const replacement of [false,true]){
    if(replacement)recreateReviewedCheckout(sut)
    const before=state(),pumpCalls=app.workflows.pump.mock.callCount()
    await withCheckoutReads(t,repository,async reads=>{
      await check(async(name,input)=>{
        await assert.rejects(()=>app.command(name,input),/original task checkout is unavailable/i)
      })
      assert.deepEqual(reads,[])
    })
    assert.equal(app.workflows.pump.mock.callCount(),pumpCalls)
    assert.deepEqual(state(),before)
    await withCheckoutReads(t,child.cwd,async reads=>{
      assert.equal((await app.command('task.inspect',{id:child.id})).task.checkoutUnavailable,true)
      assert.equal((await app.command('task.report',{id:child.id})).taskId,child.id)
      assert.deepEqual(reads,[])
    })
  }
}

test('publication and draft export reject a removed delivery before reading or publishing',async t=>{
  const sut=await reviewedSplitSut(t),{app,child,taskId,head}=sut
  const delivery={id:'completed-delivery',taskId:child.id,status:'completed',baseline:child.finalDigest}
  app.store.put('deliveries',delivery)
  child.organization={state:'closed',deliveryId:delivery.id}
  child.prDraft={title:'Reviewed fixture',body:'Synthetic delivery evidence',baseline:child.finalDigest,head}
  app.store.put('tasks',child)
  const plan={deliveryId:delivery.id,remote:'https://github.com/fixture/example.git',branch:'feature/reviewed'}
  const pending=await app.command('git.publish-plan',plan)
  const published={...pending,id:'published-fixture',status:'published'}
  app.store.put('publications',published)
  const request={publicationId:published.id,title:child.prDraft.title,body:child.prDraft.body,baseBranch:'develop'}
  const pull=await app.command('pr.plan',request)
  const draft=await app.command('pr.draft-file-preview',{taskId:child.id})
  const note='Approve the exact synthetic record'
  await assert.rejects(()=>app.command('git.publish',{id:pending.id,digest:'stale',note}),/exact remote/)
  await assert.rejects(()=>app.command('pr.publish',{id:pull.id,digest:'stale',note}),/exact PR/)
  await assert.rejects(()=>app.command('pr.save-draft',{taskId:child.id,digest:'stale',note}),/changed/)
  const unexpected=()=>{throw Error('Unexpected publication dispatch')}
  const push=t.mock.method(GitDelivery.prototype,'publish',unexpected)
  const publish=t.mock.method(PullRequests.prototype,'publish',unexpected)
  await withRemovedReviewedCheckout(t,sut,async blocked=>{
    await blocked('git.publish-plan',{...plan,taskId,id:taskId})
    await blocked('git.publish',{id:pending.id,taskId,digest:pending.digest,note})
    await blocked('pr.plan',{...request,taskId,id:taskId})
    await blocked('pr.publish',{id:pull.id,taskId,digest:pull.digest,note})
    await blocked('pr.draft-file-preview',{taskId:child.id,id:taskId})
    await blocked('pr.save-draft',{taskId:child.id,id:taskId,digest:draft.digest,note})
    assert.equal(push.mock.callCount(),0);assert.equal(publish.mock.callCount(),0)
  },{closed:true})
  assert.equal(existsSync(join(child.cwd,'pr-description.md')),false)
})

async function dependencyCheckoutSut(t){
  const sut=await reviewedSplitSut(t),{app,taskId,child}=sut
  const target=app.store.get('tasks',taskId)
  target.status='draft';target.dependencies=[child.id];delete target.splitId
  app.store.put('tasks',target)
  const integration=await app.command('dependencies.prepare',{taskId})
  assert.equal(integration.predecessors[child.id],child.finalDigest)
  assert.deepEqual(integration.changes.map(change=>change.path),['file.txt'])
  return {...sut,target,integration}
}

async function automaticDependencySut(t){
  const sut=await dependencyCheckoutSut(t),{app,target}=sut
  const task=await app.command('task.integrate',{id:target.id,note:'Record reviewed prerequisite integration'})
  const finding={id:'required-fix',rootCauseKey:'fixture-fix',title:'Correct the dependent fixture',severity:'required',disposition:'must_fix_in_scope',repairPaths:['file.txt']}
  const none={status:'not_applicable',reason:'No documentation change',paths:[],targets:[],evidence:['file.txt']}
  const plan={paths:['file.txt'],baseline:task.baseline,externalArtifacts:[],documentation:{openApi:{...none},other:{...none}},
    instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  const planDigest=digest(plan)
  Object.assign(task,{status:'awaiting_findings_decision',stage:'quality',stageIndex:task.stages.indexOf('quality'),
    plan:{...plan,digest:planDigest,approval:{digest:planDigest,note:'Approve the dependent fixture plan'}},
    autoConduct:true,delegateProposals:true,delegateLintFixes:true,remediationRounds:0,findingDecisions:[],
    results:[{stage:'quality',baseline:task.baseline,result:{findings:[finding]}}]})
  task.limits.maxRemediationRounds=2
  app.store.put('tasks',task)
  return {...sut,task,finding}
}

test('automatic conduct schedules one remediation with the original reviewed predecessor',async t=>{
  const {app,task,finding}=await automaticDependencySut(t)
  const calls=app.workflows.pump.mock.callCount()
  app.workflows.conduct(task)
  const current=app.store.get('tasks',task.id)
  assert.equal(current.status,'queued');assert.equal(current.stage,'remediate')
  assert.equal(current.remediationRounds,1);assert.equal(current.automaticHold,undefined)
  assert.deepEqual(current.selectedFindings,[finding])
  assert.equal(current.findingDecisions.length,1)
  assert.equal(current.findingDecisions[0].decision,'remediate')
  assert.deepEqual(current.findingDecisions[0].ids,[finding.id])
  assert.equal(app.workflows.pump.mock.callCount(),calls+1)
})

test('automatic conduct holds removed predecessors before consuming a finding decision or remediation round',async t=>{
  const sut=await automaticDependencySut(t),{app,task,child}=sut
  await removeReviewedCheckout(sut)
  for(const replacement of [false,true]){
    if(replacement)recreateReviewedCheckout(sut)
    app.store.put('tasks',task)
    const calls=app.workflows.pump.mock.callCount(),events=app.store.events(task.id).length
    await withCheckoutReads(t,child.cwd,async reads=>{
      app.workflows.conduct(app.store.get('tasks',task.id))
      assert.deepEqual(reads,[])
    })
    const current=app.store.get('tasks',task.id)
    assert.match(current.automaticHold,/original task checkout is unavailable/i)
    assert.equal(current.status,task.status);assert.equal(current.stage,task.stage)
    assert.equal(current.stageIndex,task.stageIndex);assert.equal(current.remediationRounds,0)
    assert.deepEqual(current.findingDecisions,[]);assert.equal(current.selectedFindings,undefined)
    assert.deepEqual(current.plan,task.plan);assert.deepEqual(current.results,task.results)
    assert.deepEqual(app.store.events(task.id).slice(events).map(event=>event.type),['automatic_action_held'])
    assert.equal(app.workflows.pump.mock.callCount(),calls)
  }
})

test('delegation revocations retain plan checks and cannot restart work with a removed predecessor',async t=>{
  const sut=await automaticDependencySut(t),{app,task,child}=sut
  await removeReviewedCheckout(sut)
  const change=input=>app.command('task.delegation',{id:task.id,planDigest:task.plan.digest,...input})
  for(const replacement of [false,true]){
    if(replacement)recreateReviewedCheckout(sut)
    app.store.put('tasks',task)
    const calls=app.workflows.pump.mock.callCount()
    await withCheckoutReads(t,child.cwd,async reads=>{
      await assert.rejects(()=>change({enabled:false,planDigest:'stale'}),/current idle implementation plan/)
      assert.deepEqual(app.store.get('tasks',task.id),task)
      const lint=await change({enabled:true,autoConduct:true,lintFixes:false})
      assert.equal(lint.delegateLintFixes,false);assert.equal(lint.delegateProposals,true)
      await Promise.resolve()
      assert.match(app.store.get('tasks',task.id).automaticHold,/original task checkout is unavailable/i)
      const manual=await change({enabled:true,autoConduct:false})
      assert.equal(manual.autoConduct,false);assert.equal(manual.delegateProposals,true)
      await assert.rejects(()=>change({enabled:true,autoConduct:true}),/original task checkout is unavailable/i)
      await assert.rejects(()=>change({enabled:false,lintFixes:true}),/original task checkout is unavailable/i)
      const revoked=await change({enabled:false})
      assert.equal(revoked.delegateProposals,false);assert.equal(revoked.autoConduct,false)
      await assert.rejects(()=>change({enabled:true}),/original task checkout is unavailable/i)
      await assert.rejects(()=>change({enabled:false,lintFixes:true}),/original task checkout is unavailable/i)
      await Promise.resolve()
      assert.deepEqual(reads,[])
    })
    const current=app.store.get('tasks',task.id)
    assert.equal(current.delegateProposals,false);assert.equal(current.autoConduct,false)
    assert.equal(current.delegateLintFixes,false);assert.deepEqual(current.plan,task.plan)
    assert.equal(current.status,task.status);assert.equal(current.stage,task.stage)
    assert.equal(current.remediationRounds,0);assert.deepEqual(current.findingDecisions,[])
    assert.equal(app.workflows.pump.mock.callCount(),calls)
  }
})

test('dependency approval retains exact digest checks and accepts the original reviewed predecessor',async t=>{
  const {app,target,integration}=await dependencyCheckoutSut(t)
  const input={id:integration.id,digest:integration.digest,note:'Integrate the reviewed fixture'}
  await assert.rejects(()=>app.command('dependencies.approve',{...input,digest:'stale'}),/exact dependency integration/)
  assert.equal(readFileSync(join(target.cwd,'file.txt'),'utf8'),'before')
  const integrated=await app.command('dependencies.approve',input)
  assert.equal(readFileSync(join(target.cwd,'file.txt'),'utf8'),'reviewed prerequisite')
  assert.doesNotThrow(()=>app.workflows.checkDependencies(integrated))
})

test('integration approval checks the persisted predecessor even when the current dependency list differs',async t=>{
  const sut=await dependencyCheckoutSut(t),{app,target,integration}=sut
  target.dependencies=[];app.store.put('tasks',target)
  await withRemovedReviewedCheckout(t,sut,async blocked=>{
    await blocked('dependencies.approve',{id:integration.id,taskId:target.id,digest:integration.digest,note:'Approve this integration'})
  })
  assert.equal(readFileSync(join(target.cwd,'file.txt'),'utf8'),'before')
})

test('removed dependency blocks integration, execution, continuations and delegated decisions without mutations',async t=>{
  const sut=await dependencyCheckoutSut(t),{app,target,child,integration}=sut
  const id=target.id,note='Use the reviewed prerequisite'
  const integrated=await app.command('task.integrate',{id,note})
  assert.equal(integrated.integration.predecessors[child.id],child.finalDigest)
  const proposal=prepareProposal(app.store,target,target.project,target.cwd,{title:'Dependent edit',reason:note,
    changes:[{path:'file.txt',content:'dependent result'}]},['file.txt'])
  const enqueue=t.mock.method(app.workflows,'enqueue',()=>{throw Error('Unexpected enqueue')})
  await withRemovedReviewedCheckout(t,sut,async blocked=>{
    await blocked('dependencies.prepare',{taskId:id})
    await blocked('dependencies.approve',{id:integration.id,taskId:id,digest:integration.digest,note})
    await blocked('task.integrate',{id,note})
    await blocked('task.start',{id})
    await blocked('task.resume-output',{id,digest:'approved-plan'})
    await blocked('proposal.decide',{id:proposal.id,taskId:id,decision:'approve',digest:proposal.digest,note})
    await blocked('task.delegation',{id,enabled:true,autoConduct:true,planDigest:'approved-plan'})
    await blocked('task.revise-plan',{taskId:id,continue:true,note})
    await blocked('question.resolve',{taskId:id,continue:true,note})
    await blocked('task.retry-documentation',{taskId:id,note})
    assert.throws(()=>app.workflows.checkDependencies(integrated),/original task checkout is unavailable/i)
    assert.equal(enqueue.mock.callCount(),0)
  })
  assert.equal(readFileSync(join(target.cwd,'file.txt'),'utf8'),'before')
  assert.equal(app.store.get('proposals',proposal.id).status,'pending')
})

test('split.keep preserves a reopened delivery decision when its original checkout is unavailable',async t=>{
  const sut=await reviewedSplitSut(t),{app,child,taskId}=sut
  child.status='awaiting_split_decision';child.splitReturn='delivery'
  child.stages=['review','understanding'];child.stageIndex=0;child.stage='review'
  child.featureAnalysis={kind:'feature-decompose',decision:'split',baseline:child.finalDigest,openQuestions:[],slices:[]}
  app.store.put('tasks',child)
  const approval={taskId:child.id,id:taskId,digest:digest(child.featureAnalysis),note:'Keep the reviewed delivery together'}
  await assert.rejects(()=>app.command('split.keep',{...approval,digest:'stale'}),/displayed split decision/)
  await withRemovedReviewedCheckout(t,sut,async blocked=>{
    await blocked('split.keep',approval)
  })
  const current=app.store.get('tasks',child.id)
  assert.equal(current.status,'awaiting_split_decision');assert.equal(current.splitReturn,'delivery')
  assert.equal(current.stage,'review');assert.equal(current.splitDecisions,undefined)
})

for(const failure of ['before','git','after','success'])test(`cleanup preserves cwd-only analysis history across ${failure} and restart`,async t=>{
  const sut=cleanupSut(t),path=sut.add('analysis-history')
  const task=await createCwdOnlyAnalysis(sut,path,'Assess existing changes')
  assert.equal(task.workspaceId,null);assert.equal(task.cwd,path)
  const context=await sut.app.command('context.promote',{taskId:task.id,kind:'knowledge',note:'Original analysis evidence',paths:['file.txt']})
  await sut.app.command('task.organize',{id:task.id,action:'archive',note:'Keep the analysis history'})
  const view=await sut.preview(),item=view.candidates.find(candidate=>candidate.path===path)
  assert.equal(item.status,'eligible')
  const put=sut.app.store.put.bind(sut.app.store)
  let attempted=false,recordFailure=false,linkedBeforeGit=false
  const mock=t.mock.method(sut.app.store,'put',(collection,value)=>{
    if(collection==='worktree-removals'&&((failure==='before'&&value.pending)||(failure==='after'&&!value.pending))){
      recordFailure=true
      throw Object.assign(Error('Synthetic removal record failure'),{code:'ENOSPC'})
    }
    return put(collection,value)
  })
  let result
  try{
    result=await withBuiltinMocks(t,[[childProcess,'execFileSync',execute=>(file,args,...options)=>{
      if(file==='git'&&args[1]===sut.repository&&args.at(-4)==='worktree'&&args.at(-3)==='remove'&&args.at(-2)==='--'&&args.at(-1)===path){
        attempted=true
        linkedBeforeGit=sut.app.store.list('worktree-removals').some(record=>record.pending?.path===path&&record.taskIds.includes(task.id))
        if(failure==='git')throw Error('Synthetic removal refusal')
      }
      return execute(file,args,...options)
    }]],()=>sut.apply(view,[item]))
  }finally{mock.mock.restore()}
  const [entry]=result.results
  assert.equal(entry.id,item.id)
  const removed=failure==='after'||failure==='success'
  assert.equal(entry.status,removed?'removed':'failed')
  assert.equal(entry.reason,failure==='success'?undefined:failure==='git'?'git':'record')
  assert.equal(recordFailure,failure==='before'||failure==='after')
  assert.equal(attempted,failure!=='before');assert.equal(linkedBeforeGit,attempted)
  assert.equal(existsSync(path),!removed)
  if(!removed)assert.equal(readFileSync(join(path,'file.txt'),'utf8'),'before')
  if(failure==='before')assert.deepEqual(sut.app.store.list('worktree-removals'),[])
  else{
    const record=sut.app.store.get('worktree-removals',entry.recoveryId)
    assert.ok(record.taskIds.includes(task.id))
    if(failure==='success')assert.equal(record.pending,undefined)
    else assert.equal(record.pending.path,path)
  }
  async function checkHistory(app,unavailable){
    await withCheckoutReads(t,path,async reads=>{
      const report=await app.command('task.report',{id:task.id})
      const inspection=await app.command('task.inspect',{id:task.id})
      assert.equal(Boolean(inspection.task.checkoutUnavailable),unavailable)
      assert.equal(report.context.find(value=>value.id===context.id).current,!unavailable)
      assert.deepEqual(app.workflows.contextProvider(task),report.context)
      if(unavailable){
        assert.equal(inspection.currentCheckout,null);assert.equal(inspection.review,null)
        assert.deepEqual(reads,[])
      }
    })
  }
  await checkHistory(sut.app,removed)
  const root=sut.app.store.root
  sut.app.close()
  const restarted=application({root,origin:'http://127.0.0.1:4328',model:{run(){throw Error('Unexpected provider')}}})
  try{
    await checkHistory(restarted,removed)
    if(removed){
      const enqueue=t.mock.method(restarted.workflows,'enqueue',()=>{throw Error('Unexpected enqueue')})
      const unavailable=/original task checkout is unavailable/i
      async function assertReopenedCheckoutBlocked(){
        await withCheckoutReads(t,path,async reads=>{
          const reopened=await restarted.command('task.organize',{id:task.id,action:'reopen',note:'Inspect archived analysis'})
          assert.equal(reopened.organization.state,'active')
          assert.equal(reopened.status,'draft')
          assert.equal(reopened.workspaceId,null)
          const promotion={taskId:task.id,kind:'knowledge',note:'Do not read replacement evidence',paths:['file.txt']}
          await assert.rejects(()=>restarted.command('context.promote',promotion),unavailable)
          await assert.rejects(()=>restarted.command('task.start',{id:task.id}),unavailable)
          await assert.rejects(()=>restarted.command('task.start',{id:task.id,taskId:'unrelated'}),unavailable)
          await assert.rejects(()=>restarted.command('task.tests.preview',{id:task.id}),unavailable)
          assert.equal(enqueue.mock.callCount(),0)
          assert.equal(restarted.store.get('tasks',task.id).status,'draft')
          assert.deepEqual(restarted.store.list('context').filter(value=>value.taskId===task.id).map(value=>value.id),[context.id])
          assert.deepEqual(reads,[])
        })
        await checkHistory(restarted,true)
      }
      try{
        await assertReopenedCheckoutBlocked()
        await restarted.command('task.organize',{id:task.id,action:'archive',note:'Keep historical analysis'})
        git(sut.repository,['worktree','add','--',path,'analysis-history'])
        assert.equal(readFileSync(join(path,'file.txt'),'utf8'),'before')
        assert.equal(workspaceDigest(path),task.baseline)
        await checkHistory(restarted,true)
        await assertReopenedCheckoutBlocked()
      }finally{enqueue.mock.restore()}
    }else{
      await restarted.command('task.organize',{id:task.id,action:'reopen',note:'Resume the original analysis'})
      const promoted=await restarted.command('context.promote',{taskId:task.id,kind:'knowledge',note:'Original checkout remains available',paths:['file.txt']})
      assert.equal(promoted.taskId,task.id)
      await checkHistory(restarted,false)
    }
  }finally{restarted.close()}
})

test('cleanup discovers external checkouts and binds selection to ignored contents without preview writes',async t=>{
  const sut=cleanupSut(t),path=sut.add('external'),other=sut.add('other')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'local/\nnode_modules/\n')
  mkdirSync(join(path,'local'));mkdirSync(join(path,'node_modules'))
  writeFileSync(join(path,'local','secret'),'synthetic-private-content');chmodSync(join(path,'local','secret'),0o640)
  writeFileSync(join(path,'node_modules','unique'),'local-only')
  chmodSync(join(path,'node_modules','unique'),0o640)
  symlinkSync('unique',join(path,'node_modules','alias'))
  const dependencyIdentity=statSync(join(path,'node_modules'),{bigint:true}).ino
  const fileIdentity=statSync(join(path,'node_modules','unique'),{bigint:true}).ino
  symlinkSync('secret',join(path,'local','alias'))
  writeFileSync(join(path,'pr-description.md'),'private draft')
  const before=git(sut.repository,['worktree','list','--porcelain','-z']),refs=git(sut.repository,['show-ref'])
  const view=await sut.preview(),item=view.candidates.find(item=>item.path===path)
  assert.equal(item.status,'eligible');assert.equal(item.branch,'external')
  assert.ok(view.candidates.find(item=>item.path===sut.repository).blockers.includes('principal'))
  assert.deepEqual(item.preserve.map(file=>file.path),['local/alias','local/secret','node_modules','pr-description.md'])
  assert.deepEqual(item.preserve.find(file=>file.kind==='directory'),{path:'node_modules',kind:'directory',ignored:true})
  assert.doesNotMatch(JSON.stringify(view),/node_modules\/unique|local-only/)
  assert.doesNotMatch(JSON.stringify(view),/synthetic-private-content|private draft/)
  assert.equal(git(sut.repository,['worktree','list','--porcelain','-z']),before);assert.equal(git(sut.repository,['show-ref']),refs)
  assert.equal(readdirSync(sut.app.store.root).some(name=>name.startsWith('worktree-recovery-')),false)
  for(const extra of [{confirm:false},{confirm:'true'},{digest:'old'},{candidateIds:[]},{candidateIds:[item.id,item.id]},{candidateIds:['unknown']},{path}])await assert.rejects(()=>sut.apply(view,[item],extra))
  await assert.rejects(()=>sut.apply(view,[item,view.candidates.find(candidate=>candidate.path===sut.repository)]))
  writeFileSync(join(path,'local','secret'),'replacement')
  await assert.rejects(()=>sut.apply(view,[item]),/expired/);assert.ok(existsSync(path))
  const fresh=await sut.preview(),result=await sut.apply(fresh,[fresh.candidates.find(item=>item.path===path)])
  const [removed]=result.results;assert.equal(removed.status,'removed');assert.equal(existsSync(path),false);assert.ok(existsSync(other))
  assert.equal(git(sut.repository,['rev-parse','refs/heads/external']),item.head)
  const copy=join(sut.app.store.root,'worktree-recovery-'+removed.recoveryId,'files')
  assert.equal(readFileSync(join(copy,'local','secret'),'utf8'),'replacement');assert.equal(statSync(join(copy,'local','secret')).mode&0o777,0o640)
  assert.equal(readlinkSync(join(copy,'local','alias')),'secret');assert.equal(readFileSync(join(copy,'node_modules','unique'),'utf8'),'local-only')
  assert.equal(statSync(join(copy,'node_modules'),{bigint:true}).ino,dependencyIdentity)
  assert.equal(statSync(join(copy,'node_modules','unique'),{bigint:true}).ino,fileIdentity)
  assert.equal(statSync(join(copy,'node_modules','unique')).mode&0o777,0o640)
  assert.equal(readlinkSync(join(copy,'node_modules','alias')),'unique')
  assert.equal(readFileSync(join(copy,'pr-description.md'),'utf8'),'private draft')
  assert.doesNotMatch(JSON.stringify(result),/replacement|private draft/)
})

test('cleanup blocks unsafe paths, operations, locks, nested repositories and tracked drafts',async t=>{
  const sut=cleanupSut(t)
  writeFileSync(join(sut.repository,'pr-description.md'),'tracked');git(sut.repository,['add','pr-description.md']);git(sut.repository,['commit','-m','Tracked draft'])
  const modified=sut.add('modified'),locked=sut.add('locked'),nested=sut.add('nested'),unsafe=sut.add('unsafe'),operation=sut.add('operation'),missing=sut.add('missing')
  writeFileSync(join(modified,'pr-description.md'),'manual')
  git(sut.repository,['worktree','lock',locked]);mkdirSync(join(nested,'inner'));git(join(nested,'inner'),['init'])
  symlinkSync(sut.repository,join(unsafe,'outside'))
  writeFileSync(join(git(operation,['rev-parse','--absolute-git-dir']),'MERGE_HEAD'),git(operation,['rev-parse','HEAD'])+'\n')
  rmSync(missing,{recursive:true})
  const view=await sut.preview()
  for(const [path,reason] of [[modified,'modified'],[locked,'locked'],[nested,'nested'],[unsafe,'unsafe'],[operation,'operation'],[missing,'missing']]){
    const item=view.candidates.find(item=>item.path===path)
    assert.ok(item.blockers.includes(reason),reason);await assert.rejects(()=>sut.apply(view,[item]))
  }
  assert.equal(readFileSync(join(modified,'pr-description.md'),'utf8'),'manual')
})

test('cleanup retains detached commits and isolates a stale item in a batch',async t=>{
  const sut=cleanupSut(t),first=sut.add('first'),second=sut.add('detached',true)
  writeFileSync(join(second,'file.txt'),'detached change');git(second,['add','file.txt']);git(second,['commit','-m','Detached fixture'])
  const head=git(second,['rev-parse','HEAD']),view=await sut.preview()
  const lock=sut.app.workflows.resourceLock.bind(sut.app.workflows)
  t.mock.method(sut.app.workflows,'resourceLock',path=>{
    const release=lock(path)
    if(path===first)writeFileSync(join(first,'late.txt'),'late change')
    return release
  })
  const result=await sut.apply(view,[first,second].map(path=>view.candidates.find(item=>item.path===path)))
  assert.equal(result.results[0].reason,'stale');assert.ok(existsSync(first));assert.equal(result.results[1].status,'removed')
  assert.equal(git(sut.repository,['rev-parse',result.results[1].recoveryRef]),head);assert.equal(existsSync(second),false)
})

for(const reviewed of [false,true])test(`cleanup protects active work and separates historical reports from path reuse (handoff: ${reviewed})`,async t=>{
  const sut=cleanupSut(t);await sut.configure()
  if(reviewed)await sut.app.command('project.test-recipes',{id:sut.project.id,isolated:{command:'node',args:['{paths}'],pathPattern:'^tests/'}})
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'feature',goal:'Bounded cleanup fixture',createWorkspace:true,workspaceBranch:'feature/TEST-1',revision:'develop'})
  for(let attempt=0;attempt<250&&!sut.app.isIdle();attempt++)await new Promise(resolve=>setTimeout(resolve,10))
  assert.ok(sut.app.isIdle(),'Timed out waiting for the initial workspace dependency check.')
  const candidate=view=>view.candidates.find(item=>item.path===task.cwd)
  assert.ok(candidate(await sut.preview()).blockers.includes('activity'))
  const context=await sut.app.command('context.promote',{taskId:task.id,kind:'knowledge',note:'Historical fixture',paths:['file.txt']})
  const saved=sut.app.store.get('tasks',task.id)
  saved.understanding={baseline:saved.baseline,objective:'Preserve historical evidence'}
  if(reviewed)Object.assign(saved,{status:'completed',finalDigest:saved.baseline})
  sut.app.store.put('tasks',saved)
  const before=await sut.app.command('task.report',{id:task.id})
  assert.equal(before.understanding.current,true)
  assert.equal(before.context.find(item=>item.id===context.id).current,true)
  assert.equal(Boolean(before.reviewStatus),reviewed)
  assert.equal(Boolean(before.mergeValidation),reviewed)
  async function assertHistoricalReport(){
    await withCheckoutReads(t,task.cwd,async reads=>{
      const report=await sut.app.command('task.report',{id:task.id})
      const inspection=await sut.app.command('task.inspect',{id:task.id})
      assert.equal(inspection.task.checkoutUnavailable,true)
      assert.deepEqual(report.understanding,{...saved.understanding,current:false})
      assert.deepEqual(report.context.find(item=>item.id===context.id),{...context,current:false})
      assert.deepEqual(sut.app.workflows.contextProvider(saved),report.context)
      assert.deepEqual(report.reviewStatus,inspection.reviewStatus)
      assert.deepEqual(report.mergeValidation,inspection.mergeValidation)
      assert.equal(Boolean(report.reviewStatus),reviewed)
      assert.equal(Boolean(report.mergeValidation),reviewed)
      if(reviewed)assert.equal(report.mergeValidation.checks.find(item=>item.id==='isolated').status,'unknown')
      assert.deepEqual(reads,[])
    })
  }
  await sut.app.command('task.organize',{id:task.id,action:'archive',note:'Preserve history'})
  assert.ok(existsSync(task.cwd))
  sut.app.workflows.active.set(task.id,new AbortController())
  try{assert.ok(candidate(await sut.preview()).blockers.includes('active'))}finally{sut.app.workflows.active.delete(task.id)}
  const view=await sut.preview();assert.equal(candidate(view).status,'eligible')
  const result=await sut.apply(view,[candidate(view)]);assert.equal(result.results[0].status,'removed')
  assert.throws(()=>sut.app.projects.assertWorkspace(sut.project.id,task.workspaceId))
  await assertHistoricalReport()
  git(sut.repository,['worktree','add','--',task.cwd,'feature/TEST-1'])
  const [existing]=await sut.app.command('workspace.existing',{projectId:sut.project.id})
  assert.equal(existing.workspaceId,null)
  const replacement=await sut.app.command('workspace.register',{projectId:sut.project.id,...existing})
  assert.notEqual(replacement.id,task.workspaceId)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
  await assertHistoricalReport()
  const history=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(history.task.checkoutUnavailable,true);assert.equal(history.currentCheckout,null);assert.equal(history.review,null)
  assert.equal(history.task.organization.state,'archived');assert.ok(history.events.some(event=>event.type==='task_organized'))
  const overview=await sut.app.command('overview',{view:'dashboard'})
  assert.equal(overview.tasks.find(item=>item.id===task.id).checkoutUnavailable,true)
  assert.deepEqual(overview.workspaces.map(item=>item.id),[replacement.id])
})

test('cleanup preserves relative monorepo dependency links across trees without copying their targets',async t=>{
  const sut=cleanupSut(t),path=sut.add('monorepo')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  const modules=join(path,'node_modules'),bin=join(path,'packages','pkg','node_modules','.bin')
  mkdirSync(join(modules,'tool'),{recursive:true});mkdirSync(bin,{recursive:true})
  writeFileSync(join(modules,'tool','bin'),'fixture tool')
  symlinkSync('../packages/pkg',join(modules,'pkg'))
  symlinkSync('../../../../node_modules/tool/bin',join(bin,'tool'))
  symlinkSync('../file.txt',join(modules,'tracked-target'))
  const candidate=view=>view.candidates.find(item=>item.path===path)
  const view=await sut.preview(),item=candidate(view)
  assert.equal(item.status,'eligible')
  assert.deepEqual(item.preserve.map(entry=>entry.path),['node_modules','packages/pkg/node_modules'])
  rmSync(join(modules,'tracked-target'));symlinkSync('../AGENTS.md',join(modules,'tracked-target'))
  await assert.rejects(()=>sut.apply(view,[item]),/expired/)
  assert.equal(readlinkSync(join(modules,'tracked-target')),'../AGENTS.md')
  const fresh=await sut.preview(),result=await sut.apply(fresh,[candidate(fresh)])
  const [removed]=result.results
  assert.equal(removed.status,'removed');assert.equal(existsSync(path),false)
  const copy=join(sut.app.store.root,'worktree-recovery-'+removed.recoveryId,'files')
  assert.equal(readlinkSync(join(copy,'node_modules','pkg')),'../packages/pkg')
  assert.equal(readlinkSync(join(copy,'packages','pkg','node_modules','.bin','tool')),'../../../../node_modules/tool/bin')
  assert.equal(readlinkSync(join(copy,'node_modules','tracked-target')),'../AGENTS.md')
  assert.equal(existsSync(join(copy,'AGENTS.md')),false)
  assert.equal(readFileSync(join(copy,'node_modules','tool','bin'),'utf8'),'fixture tool')
})

test('cleanup rejects dependency links through other links, Git metadata or outside the checkout',async t=>{
  const sut=cleanupSut(t),path=sut.add('dependency-boundaries'),modules=join(path,'node_modules')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  mkdirSync(modules)
  symlinkSync('..',join(modules,'workspace'))
  const candidate=view=>view.candidates.find(item=>item.path===path)
  assert.equal(candidate(await sut.preview()).status,'eligible')
  for(const target of [join(path,'file.txt'),'../../repository','../.git','../.git/../file.txt','workspace/../file.txt','workspace/.git']){
    const link=join(modules,'invalid')
    symlinkSync(target,link)
    const view=await sut.preview(),item=candidate(view)
    assert.ok(item.blockers.includes('unsafe'),target)
    await assert.rejects(()=>sut.apply(view,[item]),/blocked/)
    assert.equal(readlinkSync(link),target)
    rmSync(link)
  }
})

test('cleanup summarizes ignored dependency trees and rejects stale metadata and unsafe descendants',async t=>{
  const sut=cleanupSut(t),path=sut.add('dependencies')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  const tree=join(path,'packages','app','node_modules'),pkg=join(tree,'package')
  mkdirSync(pkg,{recursive:true})
  for(let index=0;index<128;index++)writeFileSync(join(pkg,'entry-'+index),'fixture')
  const candidate=view=>view.candidates.find(item=>item.path===path)
  const view=await sut.preview(),item=candidate(view)
  assert.equal(item.status,'eligible')
  assert.deepEqual(item.preserve,[{path:'packages/app/node_modules',kind:'directory',ignored:true}])
  writeFileSync(join(pkg,'entry-0'),'changed dependency')
  await assert.rejects(()=>sut.apply(view,[item]),/expired/)
  assert.ok(existsSync(tree))
  const fresh=await sut.preview()
  rmSync(tree,{recursive:true});mkdirSync(tree)
  await assert.rejects(()=>sut.apply(fresh,[candidate(fresh)]),/expired/)
  symlinkSync(sut.repository,join(tree,'outside'))
  assert.ok(candidate(await sut.preview()).blockers.includes('unsafe'))
  rmSync(join(tree,'outside'));mkdirSync(join(tree,'nested'))
  git(join(tree,'nested'),['init'])
  assert.equal(candidate(await sut.preview()).status,'blocked')
  assert.ok(existsSync(join(tree,'nested','.git')))
})

test('cleanup never moves tracked dependency trees or treats partially ignored directories as opaque',async t=>{
  const sut=cleanupSut(t)
  mkdirSync(join(sut.repository,'node_modules'))
  writeFileSync(join(sut.repository,'node_modules','tracked'),'tracked')
  git(sut.repository,['add','-f','node_modules/tracked']);git(sut.repository,['commit','-m','Tracked dependency fixture'])
  const path=sut.add('tracked-dependencies')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'/node_modules/\n/packages/node_modules/cache\n')
  writeFileSync(join(path,'node_modules','local'),'local')
  mkdirSync(join(path,'packages','node_modules'),{recursive:true})
  writeFileSync(join(path,'packages','node_modules','cache'),'cache')
  const candidate=view=>view.candidates.find(item=>item.path===path)
  const item=candidate(await sut.preview())
  assert.equal(item.status,'eligible')
  assert.deepEqual(item.preserve.map(file=>file.path),['node_modules/local','packages/node_modules/cache'])
  assert.ok(item.preserve.every(file=>file.kind==='file'))
  writeFileSync(join(path,'packages','node_modules','manual'),'manual')
  assert.ok(candidate(await sut.preview()).blockers.includes('modified'))
})

test('cleanup keeps moved dependencies in private recovery when a late change prevents removal',async t=>{
  const sut=cleanupSut(t),path=sut.add('late-dependencies'),tree=join(path,'node_modules')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  mkdirSync(tree);writeFileSync(join(tree,'unique'),'recoverable')
  const view=await sut.preview(),item=view.candidates.find(item=>item.path===path)
  const list=sut.app.store.list.bind(sut.app.store)
  let changed=false
  t.mock.method(sut.app.store,'list',collection=>{
    if(collection==='tasks'&&!changed&&!existsSync(tree)){
      changed=true
      mkdirSync(tree);writeFileSync(join(tree,'new'),'concurrent')
    }
    return list(collection)
  })
  const [result]=(await sut.apply(view,[item])).results
  assert.equal(changed,true);assert.equal(result.status,'failed');assert.equal(result.reason,'stale')
  assert.ok(result.recoveryId)
  assert.equal(readFileSync(join(sut.app.store.root,'worktree-recovery-'+result.recoveryId,'files','node_modules','unique'),'utf8'),'recoverable')
  assert.equal(readFileSync(join(tree,'new'),'utf8'),'concurrent')
  assert.ok(existsSync(join(path,'.git')))
})

test('cleanup reads task records once per preview and skips blocked dependency trees',async t=>{
  const sut=cleanupSut(t),path=sut.add('busy-dependencies');sut.add('available')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  mkdirSync(join(path,'node_modules'));symlinkSync(sut.repository,join(path,'node_modules','outside'))
  sut.app.store.put('tasks',{id:'busy-task',projectId:sut.project.id,cwd:path,status:'draft'})
  const list=sut.app.store.list.bind(sut.app.store)
  let reads=0
  t.mock.method(sut.app.store,'list',collection=>{if(collection==='tasks')reads++;return list(collection)})
  const view=await sut.preview(),item=view.candidates.find(item=>item.path===path)
  assert.equal(reads,1);assert.deepEqual(item.blockers,['activity']);assert.deepEqual(item.preserve,[])
})

test('cleanup matches cwd independently and rejects replacement after approval',async t=>{
  const sut=cleanupSut(t),path=sut.add('analysis')
  const task={id:'analysis-task',projectId:sut.project.id,cwd:path,workspaceId:null,status:'draft'}
  sut.app.store.put('tasks',task)
  const candidate=view=>view.candidates.find(item=>item.path===path)
  assert.ok(candidate(await sut.preview()).blockers.includes('activity'))
  sut.app.store.put('tasks',{...task,status:'completed'})
  const view=await sut.preview();assert.equal(candidate(view).status,'eligible')
  git(sut.repository,['worktree','remove','--',path]);git(sut.repository,['worktree','add','--',path,'analysis'])
  await assert.rejects(()=>sut.apply(view,[candidate(view)]),/expired/);assert.ok(existsSync(path))
})

test('linked environments are visible in the project, registered with Git, and preserve legacy clones',async t=>{
  const sut=makeSut(t)
  mkdirSync(join(sut.repository,'graphify-out'))
  writeFileSync(join(sut.repository,'graphify-out','graph.json'),'{}')
  git(sut.repository,['add','graphify-out/graph.json'])
  git(sut.repository,['commit','-m','Add graph fixture'])
  const legacy=sut.app.projects.workspace(sut.project.id,'develop')
  await sut.configure()
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'feature',goal:'Bounded change',createWorkspace:true,workspaceBranch:'feature/TEST-999-add-content',revision:'develop'})
  assert.equal(task.cwd,join(sut.repository,'.worktrees/feature-TEST-999-add-content'))
  assert.ok(existsSync(join(task.cwd,'graphify-out','graph.json')))
  assert.deepEqual(sut.app.store.get('workspaces',task.workspaceId).context,{
    source:sut.project.instructionsRoot, mode:'explicit_source',
  })
  assert.equal(git(task.cwd,['symbolic-ref','--short','HEAD']),'feature/TEST-999-add-content')
  assert.match(git(sut.repository,['worktree','list','--porcelain']),/feature-TEST-999/)
  assert.equal(git(sut.repository,['symbolic-ref','--short','HEAD']),'develop')
  assert.equal(sut.app.projects.assertWorkspace(sut.project.id,legacy.id).path,legacy.path)
  writeFileSync(join(task.cwd,'file.txt'),'manual edit')
  await assert.rejects(()=>sut.app.command('task.start',{id:task.id}),/Workspace changed/)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'manual edit')
  git(task.cwd,['checkout','-b','manual-branch'])
  assert.throws(()=>sut.app.projects.assertWorkspace(sut.project.id,task.workspaceId),/branch da worktree mudou/)
})

test('path collisions, symlink escapes and changed skills block before allocation',async t=>{
  const sut=makeSut(t);await sut.configure()
  mkdirSync(join(sut.repository,'.worktrees/feature-TEST-1'),{recursive:true});writeFileSync(join(sut.repository,'.worktrees/feature-TEST-1/keep'),'manual')
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-1'),/caminho.*existe/)
  assert.equal(readFileSync(join(sut.repository,'.worktrees/feature-TEST-1/keep'),'utf8'),'manual')
  writeFileSync(join(sut.repository,'.codex/skills/repo-worktree/SKILL.md'),'Changed skill')
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-2'),/skill.*mudou/)
  await sut.configure();rmSync(join(sut.repository,'.worktrees'),{recursive:true});symlinkSync(sut.root,join(sut.repository,'.worktrees'))
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-3'),/Symbolic/)
})

test('partial wrapper failure preserves a recoverable worktree without leaking subprocess diagnostics',async t=>{
  const sut=makeSut(t),script=join(sut.repository,'wrapper.cjs')
  writeFileSync(script,"const {execFileSync}=require('node:child_process');const [branch,path,sha]=process.argv.slice(2);execFileSync('git',['worktree','add','-b',branch,path,sha]);console.error('secret-value');process.exit(1)")
  git(sut.repository,['add','wrapper.cjs']);git(sut.repository,['commit','-m','Wrapper'])
  await sut.configure({createScript:'wrapper.cjs',scriptPaths:['wrapper.cjs'],args:['{branch}','{path}','{sha}']})
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-4'),error=>error.message.includes('preservado')&&!error.message.includes('secret-value'))
  const workspace=sut.app.store.list('workspaces')[0]
  assert.equal(workspace.readiness,'needs_attention');assert.ok(existsSync(workspace.path))
  assert.throws(()=>sut.app.projects.assertWorkspace(sut.project.id,workspace.id),/recuperação/)
  writeFileSync(join(workspace.path,'file.txt'),'manual edit')
  await assert.rejects(()=>sut.app.command('workspace.recover',{id:workspace.id,note:'Checked'}),/alterações locais/)
  writeFileSync(join(workspace.path,'file.txt'),'before')
  await sut.app.command('workspace.recover',{id:workspace.id,note:'Bootstrap checked manually'})
  assert.equal(sut.app.projects.assertWorkspace(sut.project.id,workspace.id).readiness,'ready')
  sut.app.projects.discardNewWorkspace(workspace)
  assert.ok(existsSync(workspace.path))
})

test('prepared remote review becomes a separate project worktree at its pinned head',async t=>{
  const sut=makeSut(t);await sut.configure()
  const remote=join(sut.root,'remote.git');mkdirSync(remote);git(remote,['init','--bare'])
  git(sut.repository,['remote','add','origin',remote]);git(sut.repository,['push','origin','develop'])
  git(sut.repository,['checkout','-b','feature']);writeFileSync(join(sut.repository,'file.txt'),'PR change');git(sut.repository,['add','.']);git(sut.repository,['commit','-m','Feature']);git(sut.repository,['push','origin','feature']);git(sut.repository,['checkout','develop'])
  const snapshot=await sut.app.command('git.prepare',{projectId:sut.project.id,baseBranch:'develop',headBranch:'feature'})
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'code-review',goal:'Review',gitSnapshotId:snapshot.id,gitSnapshotDigest:snapshot.digest})
  assert.ok(task.cwd.startsWith(join(sut.repository,'.worktrees/')))
  assert.equal(git(task.cwd,['rev-parse','HEAD']),snapshot.headSha)
  assert.equal(task.reviewProvenance.baseSha,snapshot.baseSha)
  assert.equal(git(sut.repository,['symbolic-ref','--short','HEAD']),'develop')
})

test('a confirmed pull creates its automatic worktree and binds an explicit branch to the preview', async t => {
  const { root, repository, app, project, configure } = makeSut(t)
  await configure()
  const remote = join(root, 'origin.git')
  git(repository, ['clone', '--bare', repository, remote])
  git(repository, ['remote', 'add', 'origin', remote])
  const baseSha = git(repository, ['rev-parse', 'develop'])
  git(repository, ['checkout', '-b', 'repair'])
  git(repository, ['commit', '--allow-empty', '-m', 'Pull head'])
  const headSha = git(repository, ['rev-parse', 'HEAD'])
  git(repository, ['push', 'origin', 'HEAD:refs/pull/42/head'])
  git(repository, ['checkout', 'develop'])

  const url = 'https://github.com/org/repo/pull/42'
  const pull = { base: { ref: 'develop', sha: baseSha }, head: { ref: 'repair', sha: headSha } }
  const sourceImportId = 'pull-import'
  app.store.put('source-imports', { id: sourceImportId, projectId: project.id, errors: [], items: [{ provider: 'github', kind: 'pull', url, pull }] })
  const delivery = new GitDelivery(app.store, app.projects, app.workflows)
  const snapshot = await delivery.prepare({ projectId: project.id, baseBranch: 'develop', headBranch: 'repair' },
    { headRef: 'refs/pull/42/head', expected: pull, pullUrl: url, sourceImportId })
  const input = { projectId: project.id, profile: 'hotfix', goal: 'Repair the imported pull', sourceImportId,
    gitSnapshotId: snapshot.id, gitSnapshotDigest: snapshot.digest }
  await assert.rejects(app.command('task.create', input), /Confirm the base selection/)
  const choice = await app.command('task.base-preview', input)
  assert.equal(choice.workspaceBranch, null)
  const confirmed = { ...input, baseChoiceDigest: choice.digest, baseOverrideNote: 'Keep the imported repair commit' }
  const named = { ...input, workspaceBranch: 'fix/TEST-42' }
  const namedChoice = await app.command('task.base-preview', named)
  await assert.rejects(app.command('task.create', { ...confirmed, baseChoiceDigest: namedChoice.digest,
    workspaceBranch: 'fix/TEST-43' }), /base selection changed/)
  assert.equal(app.store.list('workspaces').length, 0)
  const task = await app.command('task.create', confirmed)
  assert.equal(task.implementationBase.digest, choice.digest)
  assert.equal(task.implementationBase.workspaceBranch, null)
  assert.equal(git(task.cwd, ['symbolic-ref', '--short', 'HEAD']), 'review/PR-42-' + task.id.slice(0, 8))
  assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), headSha)
  const explicit = await app.command('task.create', { ...confirmed, ...named, baseChoiceDigest: namedChoice.digest })
  assert.equal(explicit.implementationBase.workspaceBranch, named.workspaceBranch)
  assert.equal(git(explicit.cwd, ['symbolic-ref', '--short', 'HEAD']), named.workspaceBranch)
  assert.equal(git(explicit.cwd, ['rev-parse', 'HEAD']), headSha)
})

test('existing worktree registration binds the displayed checkout and preserves local files', async t => {
  const { app, project, repository, configure } = makeSut(t)
  await configure()
  const path = join(repository, '.worktrees', 'manual')
  git(repository, ['worktree','add','-b','feature/manual',path])
  writeFileSync(join(path,'notes.md'),'operator notes')
  const [candidate] = await app.command('workspace.existing', {projectId:project.id})
  const input = {projectId:project.id, ...candidate}
  await assert.rejects(app.command('workspace.register', {...input, head:'obsolete'}), /worktree mudou/)
  const workspace = await app.command('workspace.register', input)
  assert.equal((await app.command('workspace.register', input)).id, workspace.id)
  const task = await app.command('task.create',{projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Implement in the selected checkout'})
  assert.equal(task.cwd,path)
  assert.equal(readFileSync(join(path,'notes.md'),'utf8'),'operator notes')
  await assert.rejects(app.command('workspace.register',{...input,path:repository}),/worktree mudou/)
})

test('transfer binds the reviewed content and destination, rejects conflicts and tolerates retries', async t => {
  const { app, project, repository, configure } = makeSut(t)
  await configure()
  const task = await app.command('task.create',{projectId:project.id,createWorkspace:true,revision:'develop',profile:'feature',goal:'Reviewed change'})
  const { prepareProposal, decideProposal } = await import('../src/proposals.mjs')
  const paths = ['file.txt','new.txt']
  const proposed = prepareProposal(app.store,task,task.project,task.cwd,{title:'Reviewed',reason:'Test',changes:paths.map(path=>({path,content:'after'}))},paths)
  decideProposal(app.store,proposed,'approve',proposed.digest,'Approved for source')
  app.store.put('tasks',{...task,status:'ready_for_manual_review',plan:{paths,approval:{note:'Approved'}},proposalIds:[proposed.id]})
  const path = join(repository,'.worktrees','destination')
  git(repository,['worktree','add','-b','feature/destination',path])
  const input = {id:proposed.id,path}
  const preview = await app.command('proposal.transfer-preview',input)
  writeFileSync(join(path,'new.txt'),'manual')
  await assert.rejects(app.command('proposal.transfer',{...input,digest:preview.digest,note:'Approved'}),/incompatível/)
  assert.equal(readFileSync(join(path,'file.txt'),'utf8'),'before')
  rmSync(join(path,'new.txt'))
  writeFileSync(join(path,'notes.txt'),'keep')
  await assert.rejects(app.command('proposal.transfer',{...input,digest:preview.digest,note:'Approved'}),/novamente/)
  const current = await app.command('proposal.transfer-preview',input)
  await app.command('proposal.transfer',{...input,digest:current.digest,note:'Approved'})
  for (const name of paths) assert.equal(readFileSync(join(path,name),'utf8'),'after')
  assert.equal(readFileSync(join(path,'notes.txt'),'utf8'),'keep')
  const replay = await app.command('proposal.transfer-preview',input)
  assert.equal((await app.command('proposal.transfer',{...input,digest:replay.digest,note:'Checked'})).status,'already_applied')
  assert.equal(app.store.list('transfers').length,1)
})

test('cleanup preserves edited dependencies, shared pnpm inodes, Python source and caches without claiming freed bytes',async t=>{
  const sut=cleanupSut(t),path=sut.add('space-check')
  const other=sut.add('other-branch')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n__pycache__/\n*.py\n')
  const modules=join(path,'node_modules')
  mkdirSync(modules)
  mkdirSync(join(other,'node_modules'))
  const store=join(sut.root,'.pnpm-store')
  mkdirSync(store)
  const shared=join(store,'shared')
  writeFileSync(shared,Buffer.alloc(8192,2))
  for(const target of [join(modules,'first'),join(modules,'second'),join(other,'node_modules','same')])
    fs.linkSync(shared,target)
  const edited=join(modules,'edited.js')
  writeFileSync(edited,'manual change')
  mkdirSync(join(path,'__pycache__'))
  writeFileSync(join(path,'__pycache__','module.pyc'),'bytecode')
  writeFileSync(join(path,'__pycache__','source.py'),'keep me')
  const view=await sut.preview()
  const item=view.candidates.find(entry=>entry.path===path)
  assert.equal(item.status,'eligible')
  assert.equal(item.space.pythonSources,1)
  assert.equal(item.space.pythonCaches,1)
  assert.deepEqual(item.space.dependencies,[{path:'node_modules',logicalBytes:16384+statSync(edited).size,
    singleLinkAllocatedBytes:statSync(edited).blocks*512,multiLinkAllocatedBytes:statSync(shared).blocks*512}])
  const [result]=(await sut.apply(view,[item])).results
  assert.equal(result.status,'removed')
  assert.equal(result.space.dependencyBytesReleased,0)
  assert.equal(result.space.filesystemBytesReleased,null)
  const preserved=join(sut.app.store.root,'worktree-recovery-'+result.recoveryId,'files')
  assert.equal(statSync(join(preserved,'node_modules','first')).ino,statSync(shared).ino)
  assert.equal(statSync(join(other,'node_modules','same')).ino,statSync(shared).ino)
  assert.equal(readFileSync(join(preserved,'node_modules','edited.js'),'utf8'),'manual change')
  assert.equal(readFileSync(join(preserved,'__pycache__','source.py'),'utf8'),'keep me')
  assert.equal(readFileSync(join(preserved,'__pycache__','module.pyc'),'utf8'),'bytecode')
  assert.ok(git(sut.repository,['rev-parse','refs/heads/space-check']))
})

test('cleanup never moves a local pnpm store with an ignored workspace',async t=>{
  const sut=cleanupSut(t),path=sut.add('protected-store')
  writeFileSync(join(sut.repository,'.git/info/exclude'),'.pnpm-store/\n')
  mkdirSync(join(path,'.pnpm-store'))
  writeFileSync(join(path,'.pnpm-store','shared'),'keep')
  const view=await sut.preview()
  const item=view.candidates.find(entry=>entry.path===path)
  assert.equal(item.status,'blocked')
  await assert.rejects(sut.apply(view,[item]),/blocked/)
  assert.equal(readFileSync(join(path,'.pnpm-store','shared'),'utf8'),'keep')
})

test('a visible process in a worktree invalidates a cleanup selection', {skip:process.platform!=='linux'},async t=>{
  const sut=cleanupSut(t),path=sut.add('busy-process')
  const before=await sut.preview()
  const item=before.candidates.find(entry=>entry.path===path)
  assert.equal(item.status,'eligible')
  const child=childProcess.spawn(process.execPath,['-e','process.stdout.write("ready");setTimeout(()=>{},30000)'],{cwd:path})
  t.after(()=>child.kill())
  await new Promise((resolve,reject)=>{child.once('error',reject);child.stdout.once('data',resolve)})
  const after=await sut.preview()
  assert.ok(after.candidates.find(entry=>entry.path===path).blockers.includes('active'))
  await assert.rejects(sut.apply(before,[item]),/expired/)
  assert.ok(existsSync(path))
})

test('recovery moves dependency bytes and only the last link releases allocated blocks',async t=>{
  const sut=cleanupSut(t), path=sut.add('allocation-probe')
  const modules=join(path,'node_modules')
  mkdirSync(modules)
  writeFileSync(join(sut.repository,'.git/info/exclude'),'node_modules/\n')
  const store=join(sut.root,'.pnpm-store')
  mkdirSync(store)
  const shared=join(store,'fixture')
  const bytes=4*1024*1024
  writeFileSync(shared,Buffer.alloc(bytes,7))
  fs.linkSync(shared,join(modules,'shared'))
  const exclusive=join(modules,'exclusive')
  writeFileSync(exclusive,Buffer.alloc(bytes,9))
  const original=statSync(exclusive)
  const view=await sut.preview()
  const candidate=view.candidates.find(item=>item.path===path)
  const [result]=(await sut.apply(view,[candidate])).results
  assert.equal(result.status,'removed')
  assert.equal(result.space.dependencyBytesReleased,0)
  const saved=join(sut.app.store.root,'worktree-recovery-'+result.recoveryId,'files','node_modules')
  assert.equal(statSync(join(saved,'exclusive')).ino,original.ino)
  assert.equal(statSync(shared).nlink,2)
  const available=()=>{
    const {bsize,bavail}=fs.statfsSync(saved)
    return bsize*bavail
  }
  // Only this synthetic fixture discards its own generated data. The product preserves it.
  const before=available()
  fs.unlinkSync(join(saved,'shared'))
  const afterShared=available()
  fs.unlinkSync(join(saved,'exclusive'))
  const afterExclusive=available()
  assert.equal(statSync(shared).nlink,1)
  assert.deepEqual(readFileSync(shared),Buffer.alloc(bytes,7))
  if(process.env.FACTORY_PRIVATE_TMPFS==='1'){
    assert.equal(fs.statfsSync(saved).type,0x01021994)
    assert.equal(afterShared-before,0)
    assert.equal(afterExclusive-afterShared,bytes)
    t.diagnostic(JSON.stringify({recovery:0,shared:afterShared-before,exclusive:afterExclusive-afterShared}))
  }
})

test('only one confirmed unchanged Python cache can leave a completed project recovery',async t=>{
  const sut=cleanupSut(t),path=sut.add('recovered-caches')
  const dir=join(path,'__pycache__')
  mkdirSync(dir)
  writeFileSync(join(sut.repository,'.git/info/exclude'),'__pycache__/\nnode_modules/\n')
  const pyc=Buffer.alloc(4096)
  pyc.set([203,13,13,10])
  for(const name of ['first.cpython-312.pyc','second.cpython-312.pyc','source.py'])writeFileSync(join(dir,name),pyc)
  writeFileSync(join(dir,'other.cpython-312.pyc'),'not a cache')
  const modules=join(path,'node_modules','__pycache__')
  mkdirSync(modules,{recursive:true})
  writeFileSync(join(modules,'edited.cpython-312.pyc'),pyc)
  const view=await sut.preview()
  const [result]=(await sut.apply(view,[view.candidates.find(item=>item.path===path)])).results
  const input={projectId:sut.project.id,recoveryId:result.recoveryId}
  const preview=()=>sut.app.command('workspace.cache-preview',input)
  const remove=fields=>sut.app.command('workspace.cache-remove',{...input,...fields})
  const [{id}]=await sut.app.command('workspace.cache-list',{projectId:input.projectId})
  assert.equal(id,result.recoveryId)
  const {candidates}=await preview()
  assert.equal(candidates.length,2)
  const [first,second]=candidates
  await assert.rejects(remove(first),/Confirm/)
  await assert.rejects(remove({...first,path:second.path,confirm:true}),/Confirm/)
  await assert.rejects(remove({...first,projectId:'wrong',confirm:true}))
  const approved={path:first.path,digest:first.digest,confirm:true}
  assert.equal((await remove(approved)).status,'removed')
  await assert.rejects(remove(approved),/Confirm/)
  await assert.rejects(remove({...second,confirm:true}),/Confirm/)
  const root=join(sut.app.store.root,'worktree-recovery-'+id,'files')
  assert.equal(existsSync(join(root,first.path)),false)
  assert.deepEqual(readFileSync(join(root,'__pycache__','source.py')),pyc)
  assert.deepEqual(readFileSync(join(root,'node_modules','__pycache__','edited.cpython-312.pyc')),pyc)
  const next=(await preview()).candidates[0]
  writeFileSync(join(root,next.path),'manual change')
  await assert.rejects(remove({...next,confirm:true}),/changed/)
  assert.equal(readFileSync(join(root,next.path),'utf8'),'manual change')
})

test('verified dependency packing preserves edits, mixed projects, hardlinks and independently restores an old recovery',async t=>{
  const {archivePreview,archiveApply,archiveRestore}=await import('../factory/recovery-archive.mjs')
  const {repository,app,project,add,preview,apply,root}=cleanupSut(t)
  const projectId=project.id
  const work=add('pack-safe')
  writeFileSync(join(repository,'.git/info/exclude'),'node_modules/\n')
  const modules=join(work,'node_modules')
  const shared=join(work,'shared/node_modules')
  mkdirSync(modules)
  mkdirSync(shared,{recursive:true})
  writeFileSync(join(modules,'edited.js'),'local change')
  writeFileSync(join(modules,'large'),Buffer.alloc(1200000,42))
  symlinkSync('edited.js',join(modules,'link'))
  const external=join(root,'store')
  writeFileSync(external,Buffer.alloc(1200000,1))
  fs.linkSync(external,join(shared,'data'))
  const view=await preview()
  const [result]=(await apply(view,[view.candidates.find(item=>item.path===work)])).results
  const {recoveryId}=result
  const store=app.store
  const record=store.get('worktree-removals',recoveryId)
  const dir=join(store.root,'worktree-recovery-'+recoveryId)
  const manifest=JSON.parse(readFileSync(join(dir,'manifest.json')))
  for(const file of manifest.item.files)if(file.tree)delete file.tree.allocation
  writeFileSync(join(dir,'manifest.json'),JSON.stringify(manifest))
  delete record.manifestDigest
  store.put('worktree-removals',record)
  const packet=archivePreview(store,{projectId})
  assert.equal(packet.candidates.length,1)
  assert.equal(packet.candidates[0].legacy,true)
  assert.equal(packet.skipped.length,1)
  assert.throws(()=>archiveApply(store,packet))
  assert.throws(()=>archiveApply(store,{...packet,confirm:true,projectId:'other'}))
  assert.throws(()=>archiveApply(store,{...packet,confirm:true,digest:'wrong'}))
  const outcome=archiveApply(store,{...packet,confirm:true})
  assert.deepEqual(outcome.blocked,[])
  assert.equal(outcome.packed.length,1)
  assert(!existsSync(join(dir,'files/node_modules')))
  assert.equal(statSync(external).nlink,2)
  const restore=archiveRestore(store,{projectId,recoveryId,path:'node_modules'})
  assert.throws(()=>archiveRestore(store,{...restore,sha256:'wrong',confirm:true}))
  const {destination}=archiveRestore(store,{...restore,confirm:true})
  assert.equal(readFileSync(join(destination,'node_modules/edited.js'),'utf8'),'local change')
  assert.equal(readlinkSync(join(destination,'node_modules/link')),'edited.js')
  assert.equal(archivePreview(store,{projectId}).archives.length,1)
  assert.equal(archiveApply(store,{...packet,confirm:true}).blocked.length,1)
  const archive=join(dir,readdirSync(dir).find(name=>name.endsWith('.zst')))
  fs.appendFileSync(archive,'corrupt')
  assert.throws(()=>archiveRestore(store,{...restore,confirm:true}),/Invalid archive/)
})

test('a changed recovery is blocked and a failed comparison keeps the original tree',async t=>{
  const {archivePreview,archiveApply}=await import('../factory/recovery-archive.mjs')
  const {repository,app,project,add,preview,apply}=cleanupSut(t)
  const work=add('pack-abort')
  writeFileSync(join(repository,'.git/info/exclude'),'node_modules/\n')
  mkdirSync(join(work,'node_modules'))
  writeFileSync(join(work,'node_modules','manual'),Buffer.alloc(1200000,7))
  const view=await preview()
  const [removed]=(await apply(view,[view.candidates.find(x=>x.path===work)])).results
  const args={projectId:project.id,recoveryId:removed.recoveryId}
  const packet={...archivePreview(app.store,args),confirm:true}
  assert.equal(packet.candidates.length,1)
  const dir=join(app.store.root,'worktree-recovery-'+removed.recoveryId)
  const file=join(dir,'files/node_modules/manual')
  await withBuiltinMocks(t,[[childProcess,'execFileSync',original=>(bin,args,options)=>{
    if(bin==='/usr/bin/tar' && args.includes('--compare'))throw Error('comparison failed')
    return original(bin,args,options)
  }]],async()=>{
    assert.equal(archiveApply(app.store,packet).blocked[0].reason,'comparison failed')
  })
  assert.equal(readFileSync(file).length,1200000)
  assert(!readdirSync(dir).some(name=>name.startsWith('dependency-')))
  writeFileSync(file,'new edit')
  assert.equal(archiveApply(app.store,packet).blocked.length,1)
  assert.equal(readFileSync(file,'utf8'),'new edit')
  assert.equal(archivePreview(app.store,args).candidates.length,0)
})

test('recovered dependency compression is a separate local decision after maintenance',async()=>{
  const {operatorActions}=await import('../factory/operator-actions.mjs')
  const calls=[]
  const item={id:'task',path:'checkout',status:'eligible'}
  const candidate={recoveryId:'example',bytes:2097152,path:'node_modules'}
  const packet={projectId:'project',digest:'selection',candidates:[candidate],archives:[]}
  const command=async(name,input)=>{
    if(name==='workspace.cleanup-preview')return {projectId:'project',digest:'cleanup',candidates:[item]}
    if(name==='workspace.cleanup-apply')return {results:[{id:'task',status:'removed',recoveryId:'example',space:{dependencies:[candidate]}}]}
    if(name==='factory.archive-preview'){
      assert.deepEqual(input,{projectId:'project',recoveryId:'example'})
      return packet
    }
    calls.push([name,input])
  }
  for(const approved of [false,true]){
    const choices=['maintenance','task','inspect','pack']
    const actions=operatorActions(command,{tr:(_,en)=>en,show(){},choose:()=>choices.shift(),confirm:(_,p)=>p.digest==='cleanup'||approved})
    await actions.settings('project')
    assert.equal(calls.length,Number(approved))
  }
  assert.deepEqual(calls,[['factory.archive-apply',{...packet,confirm:true}]])
})
