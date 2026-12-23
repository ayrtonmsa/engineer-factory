import {hookPackage} from '../src/agent-hooks.mjs'
import {application} from '../src/application.mjs'
import {git,workspaceDigest} from '../src/files.mjs'
import {installFixtureCli} from './native-cli-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Model, intentSchema } from '../src/model.mjs'
import { providerPolicy } from '../src/provider-policy.mjs'
import { stagePolicy } from '../src/model-policy.mjs'
import { Store } from '../src/store.mjs'
import { checkClaudeAllowance, claudeAllowanceTtlMs, claudeLimitReached, resetClaudeAllowanceCache } from '../factory/pilot.mjs'

function makeSut(t, provider) {
  const root = mkdtempSync(join(tmpdir(),'factory-native-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const record=installFixtureCli(t,provider,root)
  resetClaudeAllowanceCache()
  t.after(resetClaudeAllowanceCache)
  const store = new Store(join(root,'state'))
  const model = new Model(store.root, {prepareCodex(){assert.fail('Unexpected Codex access')}})
  return {store,model,record,root}
}

for(const provider of ['gemini','claude']) test(provider+' dispatches through its only installed CLI and rejects unknown billing state',async t=>{
  const {store,model,record}=makeSut(t,provider)
  let enabled=false
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(provider,'claude')
    assert.equal(url,'https://api.anthropic.com/api/oauth/usage')
    return Response.json({extra_usage:{is_enabled:enabled}})
  })
  store.put('settings',{id:'provider',provider:'codex'})
  const other=provider==='claude'?'gemini':'claude'
  const policy=providerPolicy(store,{provider:other,stageProviders:{answer:provider}})
  const project=stagePolicy({providerPolicy:policy},'answer').project
  assert.equal(stagePolicy({providerPolicy:policy},'propose').project.provider,other)
  const run=()=>model.run({project,prompt:'Synthetic prompt',schema:intentSchema})
  assert.deepEqual((await run()).result,{message:'Synthetic answer',tasks:[]})
  const calls=()=>readFileSync(record,'utf8').trim().split('\n').map(row=>JSON.parse(row))
  const args=calls().at(-1)
  if(provider==='gemini') assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).useG1Credits,false)
  else {
    assert.equal(args[args.indexOf('--setting-sources')+1],'')
    enabled=true
    await assert.rejects(run(),/unverified/)
    assert.equal(calls().filter(args=>args.includes('-p')).length,1)
  }
})

test('Gemini Quality subtracts setup and shutdown time while preserving the stage watchdog',async t=>{
  const {model,root,record}=makeSut(t,'gemini')
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const schedule=globalThis.setTimeout
  const delays=[]
  t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{
    delays.push(delay)
    return schedule(callback,delay,...args)
  })
  const run=options=>model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt',...options})
  const calls=()=>readFileSync(record,'utf8').trim().split('\n').map(row=>JSON.parse(row)).filter(args=>args.includes('--print-timeout'))
  for(const [remaining,expected] of [[2700000,'2670s'],[300000,'270s'],[25000,'22s'],[10999,'9s'],[10000,'9s'],[2000,'1s']]) {
    delays.length=0
    await run({qualityDeadline:now+remaining+750,beforeDispatch:()=>{now+=750}})
    const args=calls().at(-1)
    assert.equal(args[args.indexOf('--print-timeout')+1],expected)
    assert.equal(JSON.parse(args[args.indexOf('--settings')+1]).useG1Credits,false)
    assert.ok(delays.includes(remaining))
  }
  delays.length=0
  await run({})
  const args=calls().at(-1)
  assert.equal(args[args.indexOf('--print-timeout')+1],'8m')
  assert.ok(delays.includes(510000))
  const count=calls().length
  for(const qualityDeadline of [null,NaN,Infinity,'30000',now-1,now+1999]) {
    await assert.rejects(run({qualityDeadline}),/Invalid Gemini Quality deadline|Insufficient time remaining/)
  }
  await assert.rejects(run({qualityDeadline:now+2000,beforeDispatch:()=>{now++}}),/Insufficient time remaining/)
  const controller=new AbortController()
  await assert.rejects(run({qualityDeadline:now+60000,signal:controller.signal,beforeDispatch:()=>controller.abort()}),{name:'AbortError'})
  assert.equal(calls().length,count)
  assert.equal(existsSync(join(root,'gemini-stream.json')),false)
})

test('Gemini Quality rejects late completion, watchdog termination and cancellation after output',async t=>{
  const {model,root}=makeSut(t,'gemini')
  let now=1000
  t.mock.method(performance,'now',()=>now)
  const schedule=globalThis.setTimeout
  let expire
  t.mock.method(globalThis,'setTimeout',(callback,delay,...args)=>{
    if(delay===12345)expire=callback
    return schedule(callback,delay,...args)
  })
  const result={status:'SUCCESS',structured_output:{message:'Synthetic answer',tasks:[]}}
  for(const mode of ['late','watchdog','cancel','watchdog-cancel']) {
    const controller=new AbortController()
    const qualityDeadline=now+12345
    expire=undefined
    let observed=false
    writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({result,activity:true,delayMs:mode==='late'?0:1500}))
    const run=model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt',qualityDeadline,signal:controller.signal,onEvent:event=>{
      if(event.type!=='activity')return
      observed=true
      if(mode==='late')now=qualityDeadline+1
      if(mode.startsWith('watchdog')) {
        now=qualityDeadline
        expire()
      }
      if(mode.endsWith('cancel'))controller.abort()
    }})
    await assert.rejects(run,mode.endsWith('cancel')?{name:'AbortError'}:mode==='late'?/Gemini Quality deadline exceeded/:{code:'PROVIDER_TIMEOUT',message:'gemini CLI timed out.'})
    assert.equal(observed,true)
    assert.equal(typeof expire,'function')
  }
})

test('Gemini Quality distinguishes empty output, syntax, status and exit failures',async t=>{
  const {model,root}=makeSut(t,'gemini')
  const {InvalidReviewJson}=await import('../src/review-output.mjs')
  const events=[]
  const run=(result,code=0,qualityDeadline=performance.now()+60000)=>{
    writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({result,code}))
    return model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt',qualityDeadline,onEvent:event=>events.push(event)})
  }
  const usage={input_tokens:10,cache_read_tokens:4,output_tokens:2}
  const success={status:'SUCCESS',model:'synthetic',usage,detail:'SYNTHETIC_PRIVATE_MARKER'}
  for(const fields of [{},{response:null},{response:''},{structured_output:null,response:' \n\t '},{structured_output:null}]) {
    events.length=0
    await assert.rejects(run({...success,...fields}),{code:'GEMINI_NO_OUTPUT',message:'GEMINI_NO_OUTPUT: Gemini returned no Quality output.'})
    assert.deepEqual(events.filter(event=>event.type==='usage').map(event=>event.usage.input_tokens),[14])
    assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC_PRIVATE_MARKER/)
  }
  const answer={message:'Synthetic answer',tasks:[]}
  assert.deepEqual((await run({...success,structured_output:answer,response:'invalid'})).result,answer)
  assert.deepEqual((await run({...success,structured_output:null,response:JSON.stringify(answer)})).result,answer)
  await assert.rejects(run({...success,response:'{} trailing'}),InvalidReviewJson)
  await assert.rejects(run({...success,status:'ERROR',structured_output:answer}),/Incomplete provider result/)
  await assert.rejects(run({...success,structured_output:answer},17),{code:17,message:'gemini CLI failed.'})
  writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({result:{...success,response:''}}))
  await assert.rejects(model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt'}),InvalidReviewJson)
})

test('Gemini emits and returns usage including separately reported agy cache reads',async t=>{
  const {model,root}=makeSut(t,'gemini')
  writeFileSync(join(root,'gemini-usage.json'),JSON.stringify({
    input_tokens:2061, output_tokens:562, thinking_tokens:476, cache_read_tokens:7358, total_tokens:2623,
  }))
  const events=[]
  const {usage}=await model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt',onEvent:event=>events.push(event)})
  const expected={
    input_tokens:9419, cached_input_tokens:7358, cache_write_input_tokens:0, output_tokens:562, reasoning_output_tokens:476,
  }
  assert.deepEqual(usage,expected)
  assert.deepEqual(events.filter(event=>event.type==='usage'),[{type:'usage',usage:expected}])
})

test('Gemini classifies failures from the bounded stderr tail without exposing it',async t=>{
  const {model,root}=makeSut(t,'gemini')
  const events=[]
  const run=()=>model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt',onEvent:event=>events.push(event)})
  const failurePath=join(root,'gemini-failure.json')
  const filler='x'.repeat(128 * 1024)+'\n'
  const marker='SYNTHETIC_STDERR_SECRET'
  writeFileSync(failurePath,JSON.stringify({code:17,chunks:[filler,marker+'\nWeekly quo','ta exhausted\n']}))
  await assert.rejects(run,{code:17,message:'Gemini usage limit reached. Retry after it resets.'})
  writeFileSync(failurePath,JSON.stringify({code:23,chunks:['Weekly quota exhausted\n',filler,marker+'\nConnection closed\n']}))
  await assert.rejects(run,{code:23,message:'gemini CLI failed.'})
  writeFileSync(failurePath,JSON.stringify({code:1,chunks:['Disk quota exceeded\n']}))
  await assert.rejects(run,{code:1,message:'gemini CLI failed.'})
  assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC_STDERR_SECRET/)
})

test('Claude reuses a recent billing confirmation only while the usage endpoint is rate limited',async t=>{
  const {root}=makeSut(t,'claude')
  const home=join(root,'home')
  let now=1_000_000
  const clock=()=>now
  const reply=(status,body)=>async()=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(429,{}),clock),/unavailable/)
  assert.equal(await checkClaudeAllowance(home,undefined,reply(200,{extra_usage:{is_enabled:false}}),clock),'verified')
  now+=claudeAllowanceTtlMs-1
  assert.equal(await checkClaudeAllowance(home,undefined,reply(429,{}),clock),'cached')
  now+=2
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(429,{}),clock),/unavailable/)
  assert.equal(await checkClaudeAllowance(home,undefined,reply(200,{extra_usage:{is_enabled:false}}),clock),'verified')
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(200,{extra_usage:{is_enabled:true}}),clock),/enabled/)
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(429,{}),clock),/unavailable/)
  assert.equal(await checkClaudeAllowance(home,undefined,reply(200,{extra_usage:{is_enabled:false}}),clock),'verified')
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(401,{}),clock),{allowanceReason:'login_required'})
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(429,{}),clock),/unavailable/)
  assert.equal(await checkClaudeAllowance(home,undefined,reply(200,{extra_usage:{is_enabled:false}}),clock),'verified')
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(500,{}),clock),/unavailable/)
  await assert.rejects(checkClaudeAllowance(home,undefined,reply(429,{}),clock),/unavailable/)
})

test('Claude forwards the selected stage model and effort and records the model it reports',async t=>{
  const {model,record}=makeSut(t,'claude')
  t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const last=()=>JSON.parse(readFileSync(record,'utf8').trim().split('\n').at(-1))
  const chosen=await model.run({project:{provider:'claude',model:'opus',reasoning:'high'},schema:intentSchema,prompt:'Synthetic prompt'})
  assert.deepEqual([chosen.requestedModel,chosen.reportedModel],['opus','claude-main-fixture'])
  let args=last()
  assert.deepEqual([args[args.indexOf('--model')+1],args[args.indexOf('--effort')+1]],['opus','high'])
  const fallback=await model.run({project:{provider:'claude',model:null,reasoning:'default'},schema:intentSchema,prompt:'Synthetic prompt'})
  assert.equal(fallback.requestedModel,undefined)
  assert.equal(fallback.reportedModel,'claude-main-fixture')
  args=last()
  assert.ok(!args.includes('--model') && !args.includes('--effort'))
})

test('Claude usage-limit results are recognized without exposing other CLI output',()=>{
  assert.equal(claudeLimitReached(JSON.stringify({is_error:true,api_error_status:429,result:"You've hit your limit"})),true)
  assert.equal(claudeLimitReached(JSON.stringify({is_error:true,api_error_status:500})),false)
  assert.equal(claudeLimitReached('not json'),false)
  assert.equal(claudeLimitReached(undefined),false)
})

test('Claude transmits the exact image bytes in order without enabling file tools',async t=>{
  const {model,root,record}=makeSut(t,'claude')
  t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const samples=[['png','image/png'],['jpg','image/jpeg'],['webp','image/webp']]
  const images=samples.map(([extension])=>{
    const path=join(root,'attachment.'+extension)
    writeFileSync(path,extension)
    return path
  })
  await model.run({project:{provider:'claude'},schema:intentSchema,prompt:'Synthetic prompt',images})
  const actual=JSON.parse(readFileSync(join(root,'fixture-images')))
  assert.deepEqual(actual,samples.map(([data,media_type])=>({type:'base64',media_type,data:Buffer.from(data).toString('base64')})))
  const args=JSON.parse(readFileSync(record,'utf8').trim().split('\n').at(-1))
  assert.equal(args[args.indexOf('--tools')+1],'')
  assert.ok(images.every(path=>!args.includes(path)))
})

for(const provider of ['claude','gemini']) test(provider+' requires observed sandboxed hooks and cleans its workspace',async t=>{
  const {root,model,record}=makeSut(t,provider)
  const cwd=join(root,'project')
  mkdirSync(cwd)
  git(cwd,['init','-q'])
  t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const handler={type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}
  const hooks=Object.fromEntries(['SessionStart','UserPromptSubmit','Stop'].map(name=>[name,[{hooks:[handler]}]]))
  const agentHooks=hookPackage([{path:'.codex/hooks.json',content:JSON.stringify({hooks})},
    {path:'.codex/hooks/dispatcher.mjs',content:`import {readFileSync} from 'node:fs'
      const input=JSON.parse(readFileSync(0,'utf8'))
      if(process.cwd()!==input.cwd || process.env.HOME || !input.session_id)throw Error('Invalid sandbox')
      console.log(JSON.stringify({systemMessage:'fixture guidance'}))`}])
  const run=()=>model.run({project:{provider},agentHooks,cwd,schema:intentSchema,prompt:'Synthetic prompt'})
  const {projectHooks}=await run()
  assert.equal(existsSync(readFileSync(join(root,'fixture-workspace'),'utf8')),false)
  assert.equal(projectHooks.digest,agentHooks.digest)
  assert.deepEqual(projectHooks.events.map(({event,status})=>[event,status]),Object.keys(hooks).map(event=>[event,'completed']))
  writeFileSync(join(root,'omit-callbacks'),'')
  await assert.rejects(run(),/hook verification failed.*Missing:/)
  assert.equal(existsSync(readFileSync(join(root,'fixture-workspace'),'utf8')),false)
  if(provider==='gemini'){
    rmSync(join(root,'omit-callbacks'),{force:true})
    // agy has no compaction event: the hook is reported as unsupported instead of failing the stage.
    const unsupported=[]
    await model.run({project:{provider},agentHooks:{...agentHooks,hooks:{...hooks,PreCompact:hooks.Stop}},cwd,schema:intentSchema,prompt:'Synthetic prompt',onEvent:e=>unsupported.push(e)})
    assert.deepEqual(unsupported.find(e=>e.type==='project_hooks_unsupported')?.hooks,[{event:'PreCompact',reason:'event'}])
    const notices=[]
    writeFileSync(join(root,'reply.json'),JSON.stringify({summary:'Text only',paths:[],questions:[],proposals:[],findings:[],validationGaps:[],answerDetails:{shortAnswer:'Done',evidence:[],assumptions:[],unverified:[],recommendation:'Inspect visually'}}))
    const withImages=await model.run({project:{provider},cwd,images:['fixture.png'],prompt:'Inspect issue',onEvent:e=>notices.push(e)})
    assert.equal(withImages.omittedImages,1)
    assert.ok(notices.some(e=>e.type==='images_omitted'&&e.count===1))
    assert.ok(withImages.result.validationGaps.some(g=>/somente texto/.test(g)))
    assert.ok(withImages.result.answerDetails.unverified.some(g=>/somente texto/.test(g)))
  }
})

for (const stage of ['snapshotQuestion','snapshotProposal','snapshotValidation']) test('Gemini uses the frozen snapshot hook for '+stage,async t=>{
  const {root,model}=makeSut(t,'gemini')
  const cwd=join(root,'project')
  mkdirSync(cwd)
  git(cwd,['init','-q'])
  git(cwd,['-c','user.name=Test','-c','user.email=test@example.org','commit','--allow-empty','-m','fixture'])
  const group={hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}]}
  const hooks={SessionStart:[{...group,matcher:'startup|resume|clear'}],PreCompact:[group],PostCompact:[group],Stop:[group]}
  const pkg=hookPackage([{path:'.codex/hooks.json',content:JSON.stringify({hooks})},
    {path:'.codex/hooks/dispatcher.mjs',content:"console.log('{}')"},
    {path:'.codex/hooks/snapshot-review.mjs',content:"console.log(JSON.stringify({systemMessage:'snapshot advice'}))"}])
  writeFileSync(join(root,'expected-prompt'),'Fixture question\nPROJECT SNAPSHOT REVIEW\nsnapshot advice')
  const result=await model.run({project:{provider:'gemini'},evidence:{[stage]:true},agentHooks:pkg,cwd,schema:intentSchema,prompt:'Fixture question'})
  assert.deepEqual(result.projectHooks.events.map(row=>row.event),['SnapshotReview','SessionStart','Stop'])
})

test('Gemini delivery planning and checkpoint Q&A pass bounded evidence and use frozen snapshot hooks',async t=>{
  const {root,model}=makeSut(t,'gemini')
  const {workspaceContext}=await import('../src/workspace-context.mjs')
  const {hookInspectionEvidence}=await import('../src/commit-preparation.mjs')
  const repo=join(root,'repo')
  mkdirSync(repo)
  git(repo,['init','-b','develop'])
  git(repo,['config','user.name','Fixture'])
  git(repo,['config','user.email','fixture@example.invalid'])
  const write=(path,text,mode)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text,mode?{mode}:undefined)}
  const group={hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}]}
  const hooks={SessionStart:[{...group,matcher:'startup|resume|clear'}],UserPromptSubmit:[group],PreCompact:[group],PostCompact:[group],Stop:[group]}
  write('AGENTS.md','Fixture instructions')
  write('package.json',JSON.stringify({name:'fixture-app',scripts:{lint:'echo ok'},'lint-staged':{'*.txt':'echo lint'}}))
  write('.lintstagedrc.cjs',"module.exports = { '*.txt': ['echo ok'] }\n")
  write('commitlint.config.js',"module.exports = { rules: {} }\n")
  write('.husky/pre-commit','exit 0\n',0o755)
  write('.husky/_/pre-commit','#!/bin/sh\n. "$(dirname "$0")/h"\n',0o755)
  write('.husky/_/h','exit 0\n',0o755)
  write('file.txt','before')
  write('earlier.txt','v1')
  write('unrelated.txt','do not pack me')
  write('.codex/skills/repo-commit/SKILL.md','Plan commits')
  write('.codex/skills/repo-commit/references/scope-splitting.md','Split independent concerns cleanly')
  write('.codex/skills/repo-pr-write/SKILL.md','Write PR')
  write('.codex/skills/repo-qna/SKILL.md','Answer questions')
  write('.codex/hooks.json',JSON.stringify({hooks}))
  write('.codex/hooks/dispatcher.mjs',"console.log(JSON.stringify({systemMessage:'fixture guidance'}))")
  write('.codex/hooks/snapshot-review.mjs',"console.log(JSON.stringify({systemMessage:'snapshot advice'}))")
  git(repo,['add','.'])
  git(repo,['commit','-m','fixture baseline'])
  git(repo,['config','core.hooksPath','.husky/_'])

  const seen=[]
  const wrappedModel={async run(input){seen.push(input);return model.run(input)}}
  const app=application({root:join(root,'data'),origin:'http://127.0.0.1:4339',model:wrappedModel})
  t.after(()=>app.close())
  await app.command('factory.provider',{provider:'gemini'})
  const project=await app.command('project.save',{repository:repo,instructionsRoot:repo,instructionPaths:['AGENTS.md','.codex/skills'],model:''})
  const preview=await app.command('project.hooks-preview',{id:project.id})
  await app.command('project.hooks-enable',{id:project.id,digest:preview.digest,authorizeExecution:true})
  const workspace=app.projects.workspace(project.id,'HEAD')
  git(workspace.path,['config','user.name','Fixture'])
  git(workspace.path,['config','user.email','fixture@example.invalid'])

  // Earlier open reviewed activity on the same worktree at the same HEAD
  const earlierTask=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Earlier reviewed change'})
  const earlierRecord=app.store.get('tasks',earlierTask.id)
  earlierRecord.status='ready_for_manual_review'
  earlierRecord.plan={paths:['earlier.txt'],approval:{note:'Earlier approval'},digest:'earlier-plan'}
  app.store.put('tasks',earlierRecord)

  const task=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Update file.txt'})
  writeFileSync(join(workspace.path,'earlier.txt'),'v2')
  writeFileSync(join(workspace.path,'file.txt'),'after')
  writeFileSync(join(workspace.path,'added.txt'),'new content')
  writeFileSync(join(workspace.path,'scratch.txt'),'operator notes')
  const reviewed=app.store.get('tasks',task.id)
  reviewed.status='ready_for_manual_review'
  reviewed.plan={paths:['file.txt','added.txt'],approval:{note:'Fixture'},digest:'plan'}
  reviewed.baseline=workspaceDigest(reviewed.cwd)
  reviewed.finalDigest=reviewed.baseline
  reviewed.results=[{stage:'review',baseline:reviewed.baseline,result:{
    summary:'Reviewed fixture',paths:['file.txt'],questions:[],proposals:[],validationGaps:[],
    findings:[{rootCauseKey:'rc-1',title:'Check file.txt',priority:'medium',disposition:'optional',category:'design',
      location:'file.txt:1',reason:'Fixture reason',reproduction:'Inspect file.txt',prComment:'Check file.txt',
      evidence:['file.txt:1'],severity:'optional',recommendation:'Keep concise',remediationSkill:'repo-execute',repairPaths:['file.txt']}],
    reviewAssessment:{reviewedBaseline:reviewed.baseline,verdict:'approved_with_conditions',objectiveGate:'pass',remainingChecks:[],
      gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pass',reason:'Fixture',evidence:['file.txt']})),
      coverage:[{path:'file.txt',behavior:'Updated',evidence:['file.txt'],gaps:[]}],priorFindings:[]}
  }}]
  app.store.put('tasks',reviewed)

  // Verify diffOnly workspaceContext keeps only untracked in files[] and puts tracked edits in diff[]
  const head=git(reviewed.cwd,['rev-parse','HEAD'])
  const diffPacket=JSON.parse(workspaceContext(reviewed.cwd,reviewed.project,{snapshotValidation:true,diffOnly:true,paths:['added.txt','earlier.txt','file.txt'],baseSha:head}).split('\n').at(-1))
  assert.deepEqual(diffPacket.files.map(f=>f.path),['added.txt'])
  assert.deepEqual(diffPacket.diff.map(d=>d.path),['earlier.txt','file.txt'])
  assert.deepEqual(diffPacket.omitted,[])

  // Verify hookInspectionEvidence sanitizes secrets
  const secretCfg=join(workspace.path,'commitlint.secret.js')
  writeFileSync(secretCfg,'-----BEGIN PRIVATE ' + 'KEY-----\nfixture\n')
  const hookCheck=hookInspectionEvidence(repo,workspace.path)
  assert.ok(hookCheck.omitted.includes('commitlint.secret.js'))
  rmSync(secretCfg)

  // 1. git.suggest with Gemini + PreCompact/PostCompact + snapshot-review.mjs + skill references + hookEvidence + reviewedWorkspacePaths
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    hookInspection:{reusable:true,summary:'Verified .husky/pre-commit and .lintstagedrc.cjs from hookEvidence'},
    summary:'Grouped reviewed worktree changes',questions:[],
    groups:[{message:'feat: update fixture files',paths:['added.txt','earlier.txt','file.txt'],reason:'Reviewed branch work'}],
    excluded:[{path:'scratch.txt',reason:'Unreviewed operator scratch file'}]
  }))
  const suggested=await app.command('git.suggest',{taskId:task.id})
  assert.ok(suggested.commitPlanning?.deliveryId)
  const commitCall=seen.at(-1)
  assert.equal(commitCall.evidence?.snapshotValidation,true)
  assert.equal(commitCall.evidence?.diffOnly,true)
  assert.deepEqual(commitCall.evidence?.paths,['added.txt','earlier.txt','file.txt','scratch.txt'])
  assert.equal(commitCall.evidence?.baseSha,head)
  assert.match(commitCall.prompt,/SOURCE \.codex\/skills\/repo-commit\/references\/scope-splitting\.md/)
  assert.match(commitCall.prompt,/Split independent concerns cleanly/)
  const commitTaskPayload=JSON.parse(commitCall.prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS\n')[0])
  assert.deepEqual(commitTaskPayload.reviewedWorkspacePaths,['added.txt','earlier.txt','file.txt'])
  assert.ok(!commitTaskPayload.reviewedWorkspacePaths.includes('scratch.txt'))
  assert.ok(commitTaskPayload.inventory.hookEvidence.files.some(f=>f.path==='.husky/pre-commit'))
  assert.ok(commitTaskPayload.inventory.hookEvidence.files.some(f=>f.path==='.lintstagedrc.cjs'))
  assert.ok(commitTaskPayload.inventory.hookEvidence.files.some(f=>f.path==='commitlint.config.js'))
  assert.equal(app.store.list('hook-inspections').length,1)
  assert.equal(git(reviewed.cwd,['diff','--cached','--name-only']),'')

  // 2. review.ask-finding with Gemini + PreCompact/PostCompact + snapshot-review.mjs
  const report=await app.command('task.report',{id:task.id})
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Explained finding',paths:['file.txt'],questions:[],proposals:[],findings:[],validationGaps:[],
    answerDetails:{shortAnswer:'Confirmed in file.txt',evidence:['file.txt:1'],assumptions:[],unverified:[],recommendation:'No change needed'}
  }))
  const findingAnswer=await app.command('review.ask-finding',{id:task.id,digest:report.reviewReport.digest,finding:'rc-1',question:'Is file.txt safe?'})
  assert.equal(findingAnswer.answer.shortAnswer,'Confirmed in file.txt')
  assert.equal(seen.at(-1).evidence?.snapshotQuestion,true)
  assert.deepEqual(seen.at(-1).evidence?.paths,['file.txt'])

  // 3. question.research with Gemini + PreCompact/PostCompact + snapshot-review.mjs
  const questioning=app.store.get('tasks',task.id)
  questioning.status='awaiting_answers'
  questioning.questionCheckpoints=[{id:'q1',text:'Verify added.txt behavior',status:'open',stage:'plan',baseline:questioning.baseline,research:[]}]
  app.store.put('tasks',questioning)
  const researched=await app.command('question.research',{taskId:task.id,questionId:'q1',followup:'Check added.txt'})
  assert.equal(researched.research.length,1)
  assert.equal(seen.at(-1).evidence?.snapshotQuestion,true)
  assert.deepEqual(seen.at(-1).evidence?.paths,['file.txt','added.txt'])

  // 4. pr.draft after committing approved plan with Gemini + PreCompact/PostCompact + snapshot-review.mjs
  const ready=app.store.get('tasks',task.id)
  ready.status='ready_for_manual_review'
  app.store.put('tasks',ready)
  const delivery=app.store.get('deliveries',suggested.commitPlanning.deliveryId)
  const committed=await app.command('git.commit',{id:delivery.id,digest:delivery.digest,note:'Approve fixture commit',hooksAuthorized:true})
  assert.equal(committed.status,'completed')
  const reopened=app.store.get('tasks',task.id)
  delete reopened.organization
  app.store.put('tasks',reopened)
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Prepared PR draft',paths:['added.txt','earlier.txt','file.txt'],questions:[],proposals:[],findings:[],validationGaps:[],
    pullRequest:{title:'feat: update fixture files',body:'Updated file.txt, earlier.txt and added added.txt'}
  }))
  const drafted=await app.command('pr.draft',{taskId:task.id})
  assert.equal(drafted.prDraft.title,'feat: update fixture files')
  assert.equal(seen.at(-1).evidence?.snapshotValidation,true)
  assert.equal(seen.at(-1).evidence?.diffOnly,true)
  assert.deepEqual(seen.at(-1).evidence?.paths,['added.txt','earlier.txt','file.txt'])
  assert.equal(seen.at(-1).evidence?.baseSha,reopened.baseSha)
})

test('Gemini unblocks intake, read-only reviews, onboarding, skill references, standalone pr-draft, and large-repo inventory',async t=>{
  const {root,model}=makeSut(t,'gemini')
  const {workspaceContext}=await import('../src/workspace-context.mjs')
  const {stagePrompt}=await import('../src/model.mjs')
  const repo=join(root,'repo')
  mkdirSync(repo)
  git(repo,['init','-b','develop'])
  git(repo,['config','user.name','Fixture'])
  git(repo,['config','user.email','fixture@example.invalid'])
  const write=(path,text)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text)}
  const group={hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}]}
  const hooks={SessionStart:[{...group,matcher:'startup|resume|clear'}],UserPromptSubmit:[group],PreCompact:[group],PostCompact:[group],Stop:[group]}
  write('AGENTS.md','Fixture instructions')
  write('package.json','{"name":"fixture"}')
  for (let i=0;i<65;i++) write(`src/mod-${String(i).padStart(2,'0')}/item.ts`,`export const item${i} = ${i}\n`)
  write('src/feed/contributors.ts','export const contributors = 5\n')
  write('.codex/skills/repo-feature-brainstorm/SKILL.md','Brainstorm feature')
  write('.codex/skills/repo-feature-brainstorm/references/full-discovery.md','Discovery rubric')
  write('.codex/skills/repo-code-review/SKILL.md','Review code')
  write('.codex/skills/repo-code-review/references/team-review-rubric.md','Team review rubric')
  write('.codex/skills/repo-quality/SKILL.md','Quality audit')
  write('.codex/skills/repo-pr-write/SKILL.md','Write PR')
  write('.codex/skills/repo-delivery-understanding/SKILL.md','Explain delivery')
  write('.codex/skills/repo-feature-decompose/SKILL.md','Decompose feature')
  write('.codex/skills/repo-feature-split-prs/SKILL.md','Split PRs')
  write('.codex/hooks.json',JSON.stringify({hooks}))
  write('.codex/hooks/dispatcher.mjs',"console.log(JSON.stringify({systemMessage:'fixture guidance'}))")
  write('.codex/hooks/snapshot-review.mjs',"console.log(JSON.stringify({systemMessage:'snapshot advice'}))")
  git(repo,['add','.'])
  git(repo,['commit','-m','fixture baseline'])
  const baseCommit=git(repo,['rev-parse','HEAD'])

  // 1. Large-repo unscoped workspaceContext matches goal tokens and provides compact inventory instead of dumping all 66 files
  const unscoped=JSON.parse(workspaceContext(repo,{instructionPaths:['AGENTS.md','.codex']},{snapshotQuestion:true,questionGoal:'Investigate contributors ranking in feed'}).split('\n').at(-1))
  assert.ok(unscoped.files.some(f=>f.path==='src/feed/contributors.ts'))
  assert.ok(unscoped.files.length<=12)
  assert.ok(Array.isArray(unscoped.inventory) && unscoped.inventory.includes('src/feed/contributors.ts'))

  // 2. stagePrompt embeds frozen skill references/*.md for Gemini without pulling unrelated skills
  const seen=[]
  const wrappedModel={async run(input){seen.push(input);return model.run(input)}}
  const app=application({root:join(root,'data'),origin:'http://127.0.0.1:4340',model:wrappedModel})
  t.after(()=>app.close())
  await app.command('factory.provider',{provider:'gemini'})
  const project=await app.command('project.save',{repository:repo,instructionsRoot:repo,instructionPaths:['AGENTS.md','.codex/skills'],model:''})
  const preview=await app.command('project.hooks-preview',{id:project.id})
  await app.command('project.hooks-enable',{id:project.id,digest:preview.digest,authorizeExecution:true})

  // 3. skill.resolve runtimePreview reflects factory.provider=gemini
  const resolved=await app.command('skill.resolve',{cwd:repo,skill:'repo-pr-write'})
  assert.equal(resolved.command,'task.create')
  assert.equal(resolved.runtimePreview[0].provider,'gemini')

  // 4. Feature branch with a committed change for standalone pr-draft, audit, understanding, discovery, onboarding
  const workspace=app.projects.workspace(project.id,'HEAD')
  git(workspace.path,['config','user.name','Fixture'])
  git(workspace.path,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(workspace.path,'src/feed/contributors.ts'),'export const contributors = 8\n')
  git(workspace.path,['add','src/feed/contributors.ts'])
  git(workspace.path,['commit','-m','feat: update contributors limit'])

  const prTask=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'pr-draft',goal:'Draft PR for contributors'})
  assert.equal(prTask.baseSha,baseCommit)

  const settle=async id=>{
    for(let i=0;i<300;i++){
      const current=app.store.get('tasks',id)
      if(['completed','failed','awaiting_plan_approval','awaiting_changes_approval','ready_for_manual_review'].includes(current.status))return current
      await new Promise(resolve=>setTimeout(resolve,15))
    }
    throw new Error('Task timed out')
  }

  // Run standalone pr-draft with Gemini + PreCompact hooks
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Drafted PR',paths:['src/feed/contributors.ts'],questions:[],proposals:[],findings:[],validationGaps:[],
    pullRequest:{title:'feat: update contributors limit',body:'Updated limit from 5 to 8'}
  }))
  await app.command('task.start',{id:prTask.id})
  const donePr=await settle(prTask.id)
  assert.equal(donePr.status,'completed',donePr.error)
  assert.equal(seen.at(-1).evidence?.snapshotValidation,true)
  assert.equal(seen.at(-1).evidence?.diffOnly,true)
  assert.deepEqual(seen.at(-1).evidence?.paths,['src/feed/contributors.ts'])

  // Run discovery (intake) with Gemini + PreCompact hooks + frozen skill references/*.md
  const discTask=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'discovery',goal:'Explore contributors discovery'})
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Discovery complete',paths:['src/feed/contributors.ts'],questions:[],proposals:[],findings:[],validationGaps:[]
  }))
  await app.command('task.start',{id:discTask.id})
  const doneDisc=await settle(discTask.id)
  assert.equal(doneDisc.status,'completed',doneDisc.error)
  assert.equal(seen.at(-1).evidence?.snapshotQuestion,true)
  assert.match(seen.at(-1).prompt,/SOURCE \.codex\/skills\/repo-feature-brainstorm\/references\/full-discovery\.md/)
  assert.match(seen.at(-1).prompt,/Discovery rubric/)
  assert.doesNotMatch(seen.at(-1).prompt,/Team review rubric/)

  // Run audit (read-only quality+review) with Gemini + PreCompact hooks + preferDiff + skill references
  writeFileSync(join(workspace.path,'src/feed/contributors.ts'),'export const contributors = 10\n')
  const auditTask=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'audit',goal:'Audit contributors change'})
  const reviewBaseline=auditTask.baseline
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Audit pass',paths:['src/feed/contributors.ts'],questions:[],proposals:[],findings:[],validationGaps:[],
    reviewAssessment:{reviewedBaseline:reviewBaseline,verdict:'approved',objectiveGate:'pass',remainingChecks:[],
      gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pass',reason:'ok',evidence:['src/feed/contributors.ts']})),
      coverage:[{path:'src/feed/contributors.ts',behavior:'Updated constant',evidence:['src/feed/contributors.ts'],gaps:[]}],priorFindings:[]}
  }))
  await app.command('task.start',{id:auditTask.id})
  const doneAudit=await settle(auditTask.id)
  assert.equal(doneAudit.status,'completed',doneAudit.error)
  assert.equal(seen.at(-1).evidence?.snapshotValidation,true)
  assert.equal(seen.at(-1).evidence?.preferDiff,true)
  assert.match(seen.at(-1).prompt,/Team review rubric/)

  // Run onboarding (propose) with Gemini + PreCompact hooks
  const onboardTask=app.workflows.create({projectId:project.id,profile:'onboarding',goal:'Check repo instructions'})
  writeFileSync(join(root,'reply.json'),JSON.stringify({
    summary:'Instructions sufficient',paths:[],questions:[],proposals:[],findings:[],validationGaps:[],
    deliveryDetails:{completedItems:['Checked instructions'],deviations:[],remainingWork:[]}
  }))
  await app.command('task.start',{id:onboardTask.id})
  const doneOnboard=await settle(onboardTask.id)
  assert.equal(doneOnboard.status,'completed',doneOnboard.error)
  assert.equal(seen.at(-1).evidence?.snapshotStage,true)

  // Verify stagePrompt keeps unrelated skills out when embedding review references
  const snap=app.store.get('snapshots',auditTask.snapshotId)
  const reviewPrompt=stagePrompt({...auditTask,stage:'review'},auditTask.project,snap,'review',{},[])
  assert.match(reviewPrompt,/Team review rubric/)
  assert.doesNotMatch(reviewPrompt,/Discovery rubric/)
})

for (const provider of ['gemini','claude']) test(provider+' wires ephemeral factory_read MCP session on checkout stages and cleans up afterwards',async t=>{
  const {root,model,record}=makeSut(t,provider)
  t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const cwd=join(root,'repo')
  mkdirSync(cwd)
  git(cwd,['init','-b','develop'])
  git(cwd,['config','user.name','Fixture'])
  git(cwd,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(cwd,'app.ts'),'export const a = 1\n')
  git(cwd,['add','.'])
  git(cwd,['commit','-m','base'])
  const baseSha=git(cwd,['rev-parse','HEAD'])
  writeFileSync(join(cwd,'app.ts'),'export const a = 2\n')
  writeFileSync(join(root,'reply.json'),JSON.stringify({summary:'Inspected via MCP',paths:['app.ts'],questions:[],proposals:[],findings:[],validationGaps:[]}))

  await model.run({
    project:{provider,instructionPaths:['AGENTS.md']},
    evidence:{snapshotValidation:true,reviewOnly:true,preferDiff:true,paths:['app.ts'],baseSha},
    cwd,
    prompt:'Review app.ts',
  })

  const args=JSON.parse(readFileSync(record,'utf8').trim().split('\n').at(-1))
  const usedWorkspace=readFileSync(join(root,'fixture-workspace'),'utf8')
  assert.equal(existsSync(usedWorkspace),false,'ephemeral MCP workspace must be cleaned up')

  if (provider==='gemini') {
    const settings=JSON.parse(args[args.indexOf('--settings')+1])
    assert.deepEqual(settings.permissions.allow,['mcp(factory_read/*)'])
    assert.ok(settings.permissions.deny.includes('command(*)'))
    assert.ok(settings.permissions.deny.includes('read_file(*)'))
    assert.ok(settings.permissions.deny.includes('write_file(*)'))
    assert.ok(!settings.permissions.deny.includes('mcp(*)'))
  } else {
    assert.equal(args[args.indexOf('--tools')+1],'')
    assert.ok(args.includes('--strict-mcp-config'))
    const mcpArg=args[args.indexOf('--mcp-config')+1]
    assert.notEqual(mcpArg,'{"mcpServers":{}}')
    assert.equal(existsSync(mcpArg),false,'ephemeral claude mcp config must be cleaned up')
    assert.equal(args[args.indexOf('--allowedTools')+1],'mcp__factory_read__*')
  }

  // Packed review keeps MCP disabled
  await model.run({
    project:{provider,instructionPaths:['AGENTS.md']},
    evidence:{packedReview:true,paths:['app.ts'],baseSha},
    cwd,
    prompt:'CHECKOUT EVIDENCE packed review prompt',
  })
  const packedArgs=JSON.parse(readFileSync(record,'utf8').trim().split('\n').at(-1))
  if (provider==='gemini') {
    const settings=JSON.parse(packedArgs[packedArgs.indexOf('--settings')+1])
    assert.ok(settings.permissions.deny.includes('mcp(*)'))
    assert.equal(settings.permissions.allow,undefined)
  } else {
    assert.equal(packedArgs[packedArgs.indexOf('--mcp-config')+1],'{"mcpServers":{}}')
    assert.ok(!packedArgs.includes('--allowedTools'))
  }
})

for (const provider of ['gemini','claude']) for (const outcome of ['success','failure']) test(provider+' records batch read activity before cleanup on '+outcome,async t=>{
  const {root,model}=makeSut(t,provider)
  t.mock.method(globalThis,'fetch',async()=>Response.json({extra_usage:{is_enabled:false}}))
  const cwd=join(root,'repo')
  mkdirSync(cwd)
  git(cwd,['init','-b','develop'])
  git(cwd,['config','user.name','Fixture'])
  git(cwd,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(cwd,'app.ts'),'export const a = 1\n')
  git(cwd,['add','.'])
  git(cwd,['commit','-m','base'])
  const baseSha=git(cwd,['rev-parse','HEAD'])
  writeFileSync(join(root,'reply.json'),JSON.stringify({summary:'Inspected via MCP',paths:['app.ts'],questions:[],proposals:[],findings:[],validationGaps:[]}))
  writeFileSync(join(root,'mcp-calls.json'),JSON.stringify([
    {name:'read_file',arguments:{path:'app.ts'}},
    {name:'read_batch',arguments:{files:[{path:'app.ts'},{path:'.env'}],searches:[{query:'export'}]}},
  ]))
  if(outcome==='failure') {
    if(provider==='gemini')writeFileSync(join(root,'gemini-stream.json'),JSON.stringify({events:[],code:1}))
    else writeFileSync(join(root,'claude-envelope.json'),JSON.stringify({code:1}))
  }
  const events=[]
  const run=()=>model.run({project:{provider,instructionPaths:['AGENTS.md']},
    evidence:{snapshotValidation:true,reviewOnly:true,preferDiff:true,paths:['app.ts'],baseSha},
    cwd,prompt:'Review app.ts',onEvent:event=>events.push(event)})
  if(outcome==='failure')await assert.rejects(run())
  else assert.equal((await run()).result.summary,'Inspected via MCP')

  const replies=readFileSync(join(root,'mcp-replies.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
  const batch=JSON.parse(replies.find(reply=>reply.id===2).result.content[0].text)
  assert.deepEqual(batch.results.map(item=>item.status),['ok','error','ok'])
  assert.deepEqual(events.filter(event=>event.type==='read_activity'),
    [{type:'read_activity',calls:2,batchCalls:1,batchItems:3,rejectedItems:1}])
  assert.equal(existsSync(readFileSync(join(root,'fixture-workspace'),'utf8')),false)
})

test('inline question prompts allow factory_read MCP for Gemini and Claude and forbid tools for openai-compatible',async()=>{
  const {stagePrompt}=await import('../src/model.mjs')
  const frozen={digest:'fixture',files:[
    {path:'.codex/skills/repo-qna/SKILL.md',content:'Answer from evidence'},
    {path:'AGENTS.md',content:'Project rules'},
  ]}
  const task={profile:'question',goal:'Where are linked and unlinked defined?'}
  for (const provider of ['gemini','claude']) {
    const direct=stagePrompt(task,{skills:{answer:'repo-qna'},providerPolicy:{provider}},frozen,'answer',{},[])
    assert.match(direct,/factory_read/)
    assert.match(direct,/search_code/)
    assert.match(direct,/Prefer one read_batch call/)
    assert.match(direct,/Never add reads just to fill a batch/)
    assert.doesNotMatch(direct,/No edits or tool calls\./)

    const viaStageDefaults=stagePrompt(task,{skills:{answer:'repo-qna'},providerPolicy:{stageDefaults:{answer:{provider}}}},frozen,'answer',{},[])
    assert.match(viaStageDefaults,/factory_read/)
    assert.doesNotMatch(viaStageDefaults,/No edits or tool calls\./)
  }
  const openaiCompatible=stagePrompt(task,{skills:{answer:'repo-qna'},providerPolicy:{provider:'openai-compatible'}},frozen,'answer',{},[])
  assert.match(openaiCompatible,/No edits or tool calls\./)
  assert.doesNotMatch(openaiCompatible,/factory_read|read_batch/)
})

test('propose stagePrompt embeds frozen target skill files referenced by goal for inline providers without unrelated skills',async()=>{
  const {stagePrompt}=await import('../src/model.mjs')
  const frozen={digest:'fixture',files:[
    {path:'AGENTS.md',content:'Project rules'},
    {path:'.codex/skills/repo-commit/SKILL.md',content:'Commit skill body'},
    {path:'.codex/skills/repo-commit/references/scope-splitting.md',content:'Scope splitting body'},
    {path:'.codex/skills/repo-unrelated/SKILL.md',content:'Unrelated skill body'},
  ]}
  for (const provider of ['gemini','claude']) {
    const prompt=stagePrompt(
      {profile:'onboarding',results:[],goal:'Update repo-commit to group cohesive commits'},
      {providerPolicy:{provider}},
      frozen,
      'propose',
      {},
      []
    )
    assert.match(prompt,/Commit skill body/)
    assert.match(prompt,/Scope splitting body/)
    assert.doesNotMatch(prompt,/Unrelated skill body/)
  }
})

test('Gemini refuses exhausted or unverifiable quota before model dispatch',async t=>{
  const {root,record,model}=makeSut(t,'gemini')
  const weekly='Gemini Models\tWeekly Limit Remaining\t0%\t2030-01-02T00:00:00Z'
  const short='Gemini Models\tFive Hour Limit Remaining\t100%'
  const other='Claude and GPT models\tWeekly Limit Remaining\t90%'
  const run=()=>model.run({project:{provider:'gemini'},schema:intentSchema,prompt:'Synthetic prompt'})
  for(const text of [[weekly,short,other],[weekly,short.replace('100%','disabled')],[short,other],[short,weekly.replace('0%','n/a')],[short,short]]){
    writeFileSync(join(root,'quota.txt'),text.join('\n'))
    await assert.rejects(run,text.includes(weekly)?/included_usage_exhausted/:/included_usage_unverified/)
  }
  const calls=readFileSync(record,'utf8').trim().split('\n').map(row=>JSON.parse(row))
  assert.equal(calls.filter(args=>args.includes('--print-timeout')).length,0)
})
