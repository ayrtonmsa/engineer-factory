import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {statSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {proposalDigest} from '../src/proposals.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {activityLintPaths} from '../src/activity-lint.mjs'
import {taskFromPrompt,recordTriageProviders,runQueuedRecovery,displayedExecution,operations,postExecuteTriageFixture,postExecuteTriageProject,approvedRecoveryPlan} from './assistant-fixture.mjs'

for(const mode of ['planned','outside','excluded','nested','diagnostic','missing-rule','retained-rule',
  'missing-outside','retained-outside','clean-planned','limit-visible','limit-excluded','over-limit-excluded'])for(const remaining of [3,4]){
  test(`retained restoration ${mode} selects lint and triage with ${remaining} attempts`,async t=>{
    const mutable=mode.startsWith('missing-') || mode.startsWith('retained-')
    const missingRule=mode.startsWith('missing-')
    const cleanPlanned=mode==='clean-planned'
    const bounded=mode.includes('limit-')
    const owned=!mode.endsWith('outside'),revealed=!mode.endsWith('excluded') && !cleanPlanned,nested=mode==='nested'
    const reachesReview=remaining===4,repair=reachesReview && owned && revealed
    const unavailable=new Set([...(repair?[]:['claude']),...(reachesReview && revealed?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),ordinary='new.txt',prefix=nested?'nested/':'',rule=prefix+'.gitignore',path=prefix+'later.test.js'
    const exclusions=bounded?'a*.tmp\n':''
    const original=exclusions+(mutable?'later.test.js\n':revealed || cleanPlanned?'# Base visibility\n':'later.test.js\n')
    const local=cleanPlanned?'unrelated.tmp\n':mutable?original:exclusions+'later.test.js\n# Local exclusion\n'
    const finalRule=mutable?'# Reveal the existing test\n':original
    const source='const value = 1; function read(value) { return value }\n'
    if(nested)mkdirSync(join(task.cwd,'nested'),{recursive:true})
    git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,rule),original)
    if(cleanPlanned)writeFileSync(join(task.cwd,path),source)
    git(task.cwd,['add','--',rule,...(cleanPlanned?[path]:[])])
    git(task.cwd,['commit','-m','Synthetic restored lint visibility'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,rule),local)
    if(!cleanPlanned)writeFileSync(join(task.cwd,path),source)
    if(bounded){
      const count=mode==='over-limit-excluded'?64:63
      const ignored=Array.from({length:count},(_,index)=>'a'+String(index).padStart(3,'0')+'.tmp')
      for(const file of ignored)writeFileSync(join(task.cwd,file),'Ignored fixture\n')
      assert.deepEqual(git(task.cwd,['ls-files','--others','--ignored','--exclude-standard','-z']).split('\0').filter(Boolean),
        [...ignored,path])
    }
    task.baseline=workspaceDigest(task.cwd)
    if(cleanPlanned){
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
      assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--',path]),'')
      assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),'')
    }else{
      assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),'')
    }
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),mutable?'':rule)
    assert.deepEqual(activityLintPaths(task),[])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[rule,ordinary,...(owned?[path]:[])],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const ruleProposal={title:'Update the exclusion rule',reason:'Check revealed files',changes:[{
      path:rule,baseSha256:digest(local),edits:[{search:local,replacement:finalRule,startLine:null}]}]}
    const ordinaryProposal={title:'Create ordinary file',reason:'Keep a visible diff',changes:[{path:ordinary,content:'Visible change\n'}]}
    const proposal=missingRule?ordinaryProposal:ruleProposal
    const missing=missingRule?rule:ordinary
    const incomplete={completedItems:['Prepared '+proposal.changes[0].path],deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
    results.push({...clean,paths:[rule,ordinary],proposals:[proposal],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[missing])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[proposal])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[missing],proposals:[missingRule?ruleProposal:ordinaryProposal]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    await call('resume',activity)
    if(cleanPlanned || mode==='over-limit-excluded'){
      assert.equal(selection.verifyAfterApplication,true)
      assert(plan.paths.includes(path))
      assert(unavailable.has('gemini') && unavailable.has('claude'))
    }
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesReview && revealed?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),reachesReview && revealed)
    assert.equal(requests.filter(command=>command==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic revealed test failure')
    const diagnostic=(mode==='diagnostic' || (mutable && owned)) && reachesReview
    if(diagnostic)app.workflows.assessActivityLint=async current=>{
      const paths=activityLintPaths(current)
      assert.deepEqual(paths,[path])
      return {changes:[],evidence:{baseline:current.baseline,status:'errors',paths,errors:1,warnings:0,onChangedLines:1,
        diagnostics:[{path,line:1,column:32,severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}}
    }
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),finalRule)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),source)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),mutable?rule:'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      [ordinary,...(revealed?[path]:[])].sort())
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[missing])
    if(missingRule)assert.equal(resumed.proposalBaseHashes[rule],digest(local))
    const simplified=taskFromPrompt(calls[3])
    assert.equal(simplified.writablePaths.includes(rule),mutable)
    assert.equal(simplified.writablePaths.includes(path),owned && revealed)
    if(cleanPlanned){
      assert.deepEqual(simplified.writablePaths,[ordinary])
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
    }
    assert.deepEqual(activityLintPaths(finished),revealed?[path]:[])
    assert.deepEqual(previewFocusedTests(finished).paths,revealed?[path]:[])
    assert.deepEqual(triage,reachesReview && revealed && !diagnostic?['gemini']:[])
    assert.equal(events.filter(event=>event.type==='local_lint_repair_scheduled').length,Number(diagnostic))
    assert(!events.some(event=>event.type==='lint_fixes_proposed' || event.data?.reason==='execution_recipient_changed'))
    const expected=['execute','execute','execute','simplify','documentation-check',diagnostic?'remediate':'quality'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,stage==='remediate'?'claude':'codex']))
    assert.equal(calls.length,expected.length)
    if(diagnostic)assert.equal(calls.at(-1).project.provider,'claude')
  })
}

for(const mode of ['untracked','tracked','fallback','review-only'])for(const remaining of [3,4]){
  test(`retained ${mode} test deletion without rule restoration has ${remaining} attempts`,async t=>{
    const tracked=mode==='tracked',fallback=mode==='fallback',reviewOnly=mode==='review-only'
    const reachesReview=fallback || remaining===4
    const repair=tracked && reachesReview,tests=(tracked || fallback || reviewOnly) && reachesReview
    const unavailable=new Set([...(repair?[]:['claude']),...(tests?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',ordinary='new.txt',source='export const value = 1\n'
    writeFileSync(join(task.cwd,path),source)
    let mergeBase
    if(reviewOnly){
      git(task.cwd,['add','--',path])
      git(task.cwd,['commit','-m','Synthetic review base'])
      mergeBase=git(task.cwd,['rev-parse','HEAD'])
      git(task.cwd,['rm','--',path])
      git(task.cwd,['commit','-m','Synthetic implementation base'])
      task.baseSha=git(task.cwd,['rev-parse','HEAD'])
      writeFileSync(join(task.cwd,path),source)
    }
    if(tracked || fallback){
      const file=tracked?path:'.gitignore'
      if(fallback)writeFileSync(join(task.cwd,file),ordinary+'\n')
      git(task.cwd,['add','--',file])
      git(task.cwd,['commit','-m','Synthetic deletion inventory'])
      task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    }
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['ls-files','--cached','--',path]),tracked?path:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','--',path]),tracked?'':path)
    assert.deepEqual(activityLintPaths(task),tracked?[]:[path])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[path,ordinary],deletionPaths:[path],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,...(reviewOnly && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic deletion',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const deletion={title:'Remove test',reason:'Exercise retained deletion',changes:[{path,baseSha256:digest(source),deleteFile:true}]}
    const incomplete={completedItems:['Prepared deletion'],deviations:[],remainingWork:['Transmit ordinary file'],missingOutputPaths:[ordinary]}
    results.push({...clean,paths:[path,ordinary],proposals:[deletion],deliveryDetails:incomplete},{...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.deepEqual(paused.pendingOutput.missing,[ordinary])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[deletion])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[ordinary],proposals:[{title:'Create ordinary file',reason:'Check fallback',
      changes:[{path:ordinary,content:'Synthetic ordinary change\n'}]}]})
    if(!fallback)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),tests?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),tests)
    assert.equal(requests.filter(command=>command==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic deletion test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),tracked?path:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard']),fallback?'':ordinary)
    assert.deepEqual(activityLintPaths(finished),[])
    assert.deepEqual(previewFocusedTests(finished).paths,tracked || fallback || reviewOnly?[path]:[])
    assert.deepEqual(triage,tests?['gemini']:[])
    if(reachesReview){
      assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
    }
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[ordinary])
    if(!fallback){
      const simplified=taskFromPrompt(calls[3])
      assert.equal(simplified.writablePaths.includes(path),tracked)
    }
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,2)
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    const expected=['execute','execute','execute',...(fallback?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type) ||
      event.data?.reason==='execution_recipient_changed'))
  })
}

for(const name of ['resume','answer'])for(const owned of [false,true]){
  test(`${name} includes only approved lint repairs when an exclusion changes without editing the test (${owned})`,async t=>{
    const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
    const task=read(),rule='.gitignore',path='later.test.js',ordinary='new.txt'
    const before='later.test.js\n',after='# Reveal the existing test\n'
    writeFileSync(join(task.cwd,rule),before)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic mutable exclusion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,path),'export const value = 1\n')
    task.baseline=workspaceDigest(task.cwd)
    assert.deepEqual(activityLintPaths(task),[])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[rule,ordinary,...(owned?[path]:[])],instructionDigest:frozen.digest})
    save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const initial=read()
    assert.equal(initial.plan.approval.digest,plan.digest)
    assert.equal(app.workflows.instructionStatus(initial).changed,false)
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),initial)
    const clean={summary:'Synthetic visibility change',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    results.push({...clean,paths:[rule,ordinary],proposals:[{title:'Reveal existing test',reason:'Exercise lint ownership',changes:[
      {path:rule,baseSha256:digest(before),edits:[{search:before,replacement:after,startLine:null}]},
      {path:ordinary,content:'Visible ordinary file\n'}]}]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),owned?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),['gemini'])
    assert.equal(probes.includes('claude'),owned)
    assert(probes.includes('gemini'))
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic revealed test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.deepEqual(activityLintPaths(finished),[path])
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
    assert.deepEqual(triage,['gemini'])
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['execute','simplify','documentation-check','quality'])
    assert.equal(calls.length,4)
    assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}
