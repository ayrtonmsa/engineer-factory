import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {PassThrough} from 'node:stream'
import {makeSut,paused} from './parity-fixture.mjs'
import {snapshot} from '../src/projects.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {git,writeJson} from '../src/files.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {Closed,confirmDialog,withDialogContext} from '../factory/local-dialog.mjs'

function fixture(t,results=[]){
  const sut=makeSut(t,results,async()=>({status:'ready'}))
  const projectId=sut.project.id
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={scope:()=>[projectId],ui,command:(...args)=>sut.app.command(...args)}
  const call=(name,args={})=>dispatch(ctx,'factory_'+name,{projectId,...args})
  return {...sut,call,ctx,ui,projectId}
}

test('MCP plans against the frozen skill and requires separate local approval for the selected delivery',async t=>{
  const sut=fixture(t,[{summary:'Fixture',questions:[],groups:[{message:'fix: fixture',paths:['file.txt'],reason:'Behavior'}],excluded:[]}])
  const {app,ui,call,workspace,ctx,projectId}=sut
  ctx.client=createClient(app.store.root,'manual')
  const projects=join(app.store.root,'clients',ctx.client,'projects.json')
  writeJson(projects,[projectId])
  const skill='.codex/skills/repo-commit'
  mkdirSync(join(sut.repository,skill),{recursive:true})
  writeFileSync(join(sut.repository,skill,'SKILL.md'),'Fixture commit')
  sut.task.project.instructionPaths.push(skill)
  const frozen=snapshot(sut.task.project)
  app.store.put('snapshots',frozen)
  sut.task.snapshotId=frozen.id
  app.store.put('tasks',sut.task)
  writeFileSync(join(workspace.path,'file.txt'),'after')
  const {id,cwd}=paused(sut)
  const head=()=>git(cwd,['rev-parse','HEAD'])
  const before=head()
  ui.confirm=()=>false
  await assert.rejects(call('commit_preview',{id}),Closed)
  assert.equal(sut.calls.length,0)
  ui.confirm=()=>{writeJson(projects,[]);return true}
  await assert.rejects(call('commit_preview',{id}),/access changed/)
  assert.equal(sut.calls.length,0)
  writeJson(projects,[projectId])
  ui.confirm=()=>true
  const plan=await call('commit_preview',{id})
  assert.equal(plan.status,'pending')
  assert.deepEqual(await call('commit_preview',{id,deliveryId:plan.deliveryId}),plan)
  assert.equal(sut.calls.length,1)
  const args={id,deliveryId:plan.deliveryId,digest:plan.digest,note:'Synthetic approval'}
  await assert.rejects(call('commit',{...args,digest:'0'.repeat(64)}),/changed/)
  ui.confirm=()=>false
  await assert.rejects(call('commit',args),Closed)
  assert.equal(head(),before)
  ui.confirm=(_,packet)=>packet.details.plan.digest===plan.digest
  const result=await call('commit',args)
  assert.equal(result.status,'completed')
  assert.deepEqual(result.commits,[head()])
  assert.notEqual(head(),before)
  await assert.rejects(call('commit',args))
})

test('MCP cleanup rejects stale or cancelled previews and retains the branch',async t=>{
  const {root,repository,call,ui}=fixture(t)
  const path=join(root,'linked')
  git(repository,['worktree','add','-b','fixture-linked','--',path,'HEAD'])
  const preview=await call('cleanup_preview')
  const item=preview.candidates.find(row=>row.branch==='fixture-linked')
  assert.equal(item?.status,'eligible')
  const args={candidateIds:[item.id],digest:preview.digest}
  ui.confirm=()=>false
  await assert.rejects(call('cleanup',args),Closed)
  await assert.rejects(call('cleanup',{...args,digest:'0'.repeat(64)}),/changed/)
  assert.ok(existsSync(path))
  ui.confirm=(_,packet)=>packet.details.candidates[0].path===path
  const result=await call('cleanup',args)
  assert.equal(result.results[0].status,'removed')
  assert.ok(!existsSync(path))
  assert.ok(git(repository,['rev-parse','fixture-linked']))
})

test('batch reviews inherit saved models and permit isolated explicit overrides',async t=>{
  const {ctx,app,call}=fixture(t)
  const stages={quality:{provider:'gemini',model:'gemini-4-neon-high',reasoning:'high'},review:{provider:'claude',model:'claude-opus-5-5',reasoning:'high'}}
  app.store.put('settings',{id:'routing',mode:'mixed',defaultProvider:'codex',stages})
  const send=ctx.command
  ctx.command=async(name,input)=>{
    if(name==='source.import')return {id:'source',items:[{}],errors:[]}
    if(name==='git.prepare-imported-pr')return {id:'snapshot',headSha:'head',digest:'digest'}
    if(name==='factory.match-pr')return null
    if(name==='task.create'){
      const {projectId,profile,goal,provider,stageProviders,limits,limitSelection}=input
      return send(name,{projectId,profile,goal,provider,stageProviders,limits,limitSelection})
    }
    if(name==='task.start')return {}
    return send(name,input)
  }
  for(const overrides of [{},{stageProviders:{quality:'codex'}},{provider:'codex'}]){
    const {rows:[row]}=await call('review_batch',{urls:['https://github.com/example/fixture/pull/1'],goal:'Review',...overrides})
    assert.equal(row.status,'started',JSON.stringify(row))
    for(const [stage,saved] of Object.entries(stages)){
      const selected=row.stages.find(item=>item.stage===stage)
      const override=overrides.stageProviders?.[stage] || overrides.provider
      assert.equal(selected.provider,override || saved.provider)
      if(!override)assert.equal(selected.model,saved.model)
    }
  }
})

test('parallel local prompts share a lock and keep separate activity titles',async()=>{
  const titles=[]
  await Promise.all(['alpha','beta'].map(name=>withDialogContext([name,'review'],async()=>{
    await Promise.resolve()
    await confirmDialog('Confirm',{},new AbortController().signal,(bin,args)=>{
      assert.ok([bin,...args].includes('/usr/bin/flock'))
      titles.push(args.find(arg=>arg.startsWith('--title=')))
      const child=new PassThrough()
      child.stdin=new PassThrough()
      queueMicrotask(()=>child.emit('close',0))
      return child
    })
  })))
  assert.deepEqual(titles.sort(),['--title=Engineer Factory · alpha · review','--title=Engineer Factory · beta · review'])
})
