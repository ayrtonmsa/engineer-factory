import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync,symlinkSync,mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {factoryApplication} from '../factory/application.mjs'
import {workspaceDigest,git} from '../src/files.mjs'
import {makeSut} from './parity-fixture.mjs'
import {probeFocusedSandbox} from '../src/focused-tests.mjs'

async function reviewed(t,options={}) {
  const {app:original,task,project,root}=makeSut(t)
  original.close()
  const app=factoryApplication({...options,root:join(root,'data'),origin:'http://localhost'})
  t.after(()=>app.close())
  const save=(name,text)=>writeFileSync(join(task.cwd,name),text)
  save('file.txt','after')
  save('.gitignore','ignored.txt\n')
  save('ignored.txt','private')
  save('check.mjs',`
    import assert from 'node:assert/strict'
    import * as fs from 'node:fs'
    import os from 'node:os'
    assert.equal(fs.existsSync('.git'),false)
    assert.equal(fs.existsSync('ignored.txt'),false)
    assert.equal(fs.readFileSync('file.txt','utf8'),'after')
    assert.throws(()=>fs.writeFileSync('file.txt','mutation'))
    assert.ok(Object.keys(os.networkInterfaces()).every(name=>name==='lo'))
    assert.equal(process.env.SSH_AUTH_SOCK,undefined)
  `)
  const baseline=workspaceDigest(task.cwd)
  app.store.put('tasks',{...task,status:'ready_for_manual_review',baseline,finalDigest:baseline,
    results:[{stage:'review',baseline,result:{summary:'review'}}]})
  await app.command('project.test-recipes',{id:project.id,recipes:{
    isolated:{command:'node',args:['check.mjs']},typecheck:{command:'./missing',args:[]}}})
  const input={projectId:project.id,id:task.id}
  return {app,task,save,input,preview:()=>app.command('verification.preview',input)}
}

test('independent verification checks reviewed bytes and reports missing gates',async t=>{
  const {app,task,input,preview}=await reviewed(t)
  const packet=await preview()
  assert.equal(packet.revision,git(task.cwd,['rev-parse','HEAD']))
  assert.ok(packet.notRun.includes('integration'))
  const result=await app.command('verification.run',{...input,digest:packet.digest,confirm:true})
  if(await probeFocusedSandbox(task,[])) assert.equal(result.results[0].status,'passed',JSON.stringify(result.results))
  else {
    assert.equal(result.results[0].status,'not_run')
    assert.equal(result.results[0].reason,'sandbox_unavailable')
  }
  assert.equal(result.results[1].reason,'executable_unavailable')
  assert.deepEqual(await app.command('verification.report',input),result)
  await assert.rejects(app.command('verification.report',{...input,projectId:'other'}))
})

test('verification refuses stale approvals and changed review contents',async t=>{
  const {app,save,input,preview}=await reviewed(t)
  const {digest}=await preview()
  await assert.rejects(app.command('verification.run',{...input,digest}),/Confirm/)
  await app.command('project.test-recipes',{id:input.projectId,isolated:{command:'node',args:['--version']}})
  await assert.rejects(app.command('verification.run',{...input,digest,confirm:true}),/Confirm/)
  save('file.txt','changed')
  await assert.rejects(preview(),/changed/)
  assert.equal(await app.command('verification.report',input),null)
})

test('verification refuses credentials and symbolic links',async t=>{
  const {task,save,preview}=await reviewed(t)
  symlinkSync('file.txt',join(task.cwd,'linked'))
  await assert.rejects(preview(),/Symbolic/)
  save('.env','fixture')
  await assert.rejects(preview(),/protected/)
})

test('the verifier uses a separately approved frozen installation even when principal inputs match',async t=>{
  let installs=0
  const {app,task,save,preview,input}=await reviewed(t,{
    workspaceManagerResolver:async()=>({executable:'/fixture/npm',version:'10.0.0',fingerprint:'fixture'}),
    workspaceInstallRunner:async ({staging,args,env})=>{
      installs++
      assert.ok(args.includes('--ignore-scripts'))
      assert.equal(env.HOME,'/install/.home')
      assert.notEqual(env.npm_config_userconfig,env.npm_config_globalconfig)
      assert.equal(env.GH_TOKEN,undefined)
      const bin=join(staging,'node_modules','.bin')
      mkdirSync(bin)
      writeFileSync(join(bin,'eslint'),'#!/usr/bin/env node\n'+
        'if(!process.argv.includes("check.mjs") || !process.argv.includes("--no-fix"))process.exit(1)',{mode:0o700})
      writeFileSync(join(staging,'node_modules','proof.txt'),'independent')
    },
  })
  const manifest=JSON.stringify({name:'fixture',devDependencies:{eslint:'9.0.0'}})
  for(const directory of [task.cwd,task.project.repository]){
    writeFileSync(join(directory,'package.json'),manifest)
    writeFileSync(join(directory,'package-lock.json'),'{"lockfileVersion":3}')
    mkdirSync(join(directory,'node_modules'))
    writeFileSync(join(directory,'node_modules','proof.txt'),'untrusted')
  }
  save('.gitignore','ignored.txt\nnode_modules/\n')
  save('check.mjs',`
    import {readFileSync,writeFileSync} from 'node:fs'
    import assert from 'node:assert/strict'
    assert.equal(readFileSync('node_modules/proof.txt','utf8'),'independent')
    assert.throws(()=>writeFileSync('node_modules/proof.txt','edit'))
    assert.equal(process.env.GH_TOKEN,undefined)
  `)
  const baseline=workspaceDigest(task.cwd)
  const current=app.store.get('tasks',task.id)
  app.store.put('tasks',{...current,baseline,finalDigest:baseline,results:[{...current.results[0],baseline}]})
  const before=await preview()
  const plan=await app.command('task.install-preview',{id:task.id,independent:true})
  assert.equal(plan.independent,true)
  assert.equal(plan.network,true)
  const approve=digest=>app.command('task.install-approve',{id:task.id,independent:true,digest,note:'Approve synthetic dependencies'})
  await assert.rejects(approve('stale'))
  assert.equal(installs,0)
  const result=await approve(plan.digest)
  assert.equal(installs,1)
  const after=await preview()
  assert.notEqual(before.digest,after.digest)
  assert.equal(after.dependencies.artifacts,result.verificationInstall.artifacts)
  assert.equal(app.store.get('tasks',task.id).workspaceInstall,undefined)
  const run=digest=>app.command('verification.run',{...input,digest,confirm:true})
  await assert.rejects(run(before.digest),/Confirm/)
  const report=await run(after.digest)
  if(await probeFocusedSandbox(task,[])){
    assert.deepEqual(report.results.slice(0,2).map(r=>[r.mode,r.status]),[['eslint','passed'],['isolated','passed']])
  } else assert.ok(report.results.every(r=>r.status==='not_run'))
  assert.equal(readFileSync(join(task.cwd,'node_modules/proof.txt'),'utf8'),'untrusted')
  const path=join(app.workflows.workspaceDependencies.cacheRoot(task),after.dependencies.lockfileDigest,result.verificationInstall.variant,'node_modules/proof.txt')
  writeFileSync(path,'compromised')
  await assert.rejects(preview(),/dependencies changed/)
})

test('the desktop isolation probe uses the host sandbox without accepting an operator command',async t=>{
  const {app}=await reviewed(t)
  const probe=await app.command('verification.status',{cwd:'/missing',command:'invalid'})
  assert.equal(probe.available,await probeFocusedSandbox({cwd:new URL('../factory',import.meta.url).pathname},[]))
  assert.equal(probe.reason,probe.available?null:'sandbox_unavailable')
})

test('a split aggregate requires current offline gates before commit planning and rechecks the report on delivery',async t=>{
  const {app,task,input,preview}=await reviewed(t)
  const saved=app.store.get('tasks',task.id)
  app.store.put('tasks',{...saved,splitAggregate:true})
  const plan=()=>app.command('git.plan',{taskId:task.id,groups:[{message:'Fixture aggregate',paths:['file.txt','check.mjs','.gitignore']}]})
  await assert.rejects(plan(),/independent verification/)
  const run=async()=>app.command('verification.run',{...input,digest:(await preview()).digest,confirm:true})
  await run()
  await assert.rejects(plan(),/did not pass/)
  await app.command('project.test-recipes',{id:input.projectId,recipes:{isolated:{command:'node',args:['check.mjs']}}})
  await assert.rejects(plan(),/independent verification/)
  const report=await run()
  if(report.results[0].status!=='passed'){
    assert.equal(report.results[0].reason,'sandbox_unavailable')
    await assert.rejects(plan(),/did not pass/)
    return
  }
  const packet=await plan()
  assert.equal(packet.aggregateEvidence.reportId,report.id)
  await run()
  const stopped=await app.command('git.commit',{id:packet.id,digest:packet.digest,note:'Fixture only',hooksAuthorized:true})
  assert.equal(stopped.status,'failed')
  assert.match(stopped.failureReason,/verification changed/)
  assert.deepEqual(stopped.completed,[])
  assert.equal(git(task.cwd,['rev-parse','HEAD']),report.preview.revision)
})

test('full suite has project scope, requires independent evidence and rejects path filtering',async t=>{
  const {aggregateEvidence}=await import('../factory/independent-checks.mjs')
  const {app,input,preview}=await reviewed(t)
  const full={command:'node',args:['check.mjs']}
  const configure=recipe=>app.command('project.test-recipes',{id:input.projectId,recipes:{full:recipe}})
  await assert.rejects(configure({...full,pathPattern:'test'}),/without changed-path/)
  await assert.rejects(configure({...full,args:['check.mjs','{paths}']}),/without changed-path/)
  await configure(full)
  const task=app.store.get('tasks',input.id)
  assert.throws(()=>aggregateEvidence(app.store,task),/full suite/)
  const packet=await preview()
  assert.equal(packet.checks.find(check=>check.mode==='full').scope,'project')
  const report=await app.command('verification.run',{...input,digest:packet.digest,confirm:true})
  if(report.results.every(item=>item.status==='passed')){
    assert.equal(aggregateEvidence(app.store,task).reportId,report.id)
  } else {
    assert.equal(report.results[0].reason,'sandbox_unavailable')
    assert.throws(()=>aggregateEvidence(app.store,task),/did not pass/)
  }
})
