import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {chmodSync,statSync,readFileSync,writeFileSync} from 'node:fs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {proposalDigest} from '../src/proposals.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {activityLintPaths} from '../src/activity-lint.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {taskFromPrompt,failingFocusedTestRunner,recordTriageProviders,runQueuedRecovery,displayedExecution,operations,postExecuteTriageFixture,postExecuteTriageProject,approvedRecoveryPlan} from './assistant-fixture.mjs'

for(const retained of ['creation','edit','deletion','missing','missing-tracked','rule-unavailable','rule-missing','rule-retained'])for(const remaining of [3,4])test('retained '+retained+' requires simplification before triage with '+remaining+' attempts',async t=>{
  const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t)
  const missingTracked=retained==='missing-tracked'
  const ruleScenario=retained.startsWith('rule-')
  const task=read(),path=missingTracked?'file.txt':'later.test.js'
  const rule='.gitignore',originalRule='# Synthetic initial rule\n',updatedRule='# Synthetic reviewed rule\n'
  if(ruleScenario){
    writeFileSync(join(task.cwd,rule),originalRule)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic transmission rule'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),'')
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    assert.throws(()=>git(task.cwd,['check-ignore','-q','--',path]),error=>error.status===1)
  }
  if(missingTracked){
    git(task.cwd,['config','core.autocrlf','false'])
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--',path]),'')
    assert.equal(git(task.cwd,['show',task.baseSha+':'+path]),'before')
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),'before')
  }
  const {project,frozen}=postExecuteTriageProject(app,repository,task,missingTracked?'^file\\.txt$':'\\.test\\.js$')
  const missingOnly=retained==='missing' || missingTracked || retained==='rule-unavailable'
  const implementation=ruleScenario?[path,rule]:missingOnly?[path]:[path,'file.txt']
  const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest,
    deletionPaths:retained==='deletion'?['file.txt']:undefined})
  save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
    baseSha:task.baseSha,baseline:task.baseline,
    snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
    lintBeforeReview:false,testBeforeReview:true,
    limits:{...task.limits,maxAttempts:task.attempts+remaining+2,tokenPolicy:'pause_before_call'}})
  const clean={summary:'Synthetic transmission',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
  const creation={title:'Retain the test',reason:'Exercise partial transmission',changes:[{path,content:'export const regression = true\n'}]}
  const tracked={title:'Update the tracked file',reason:'Exercise partial transmission',changes:[{
    path:'file.txt',baseSha256:digest('before'),...(retained==='deletion'?{deleteFile:true}:
      {edits:[{search:'before',replacement:'after',startLine:null}]})}]}
  const ruleEdit={title:'Update the ignore rule',reason:'Exercise exact transmission scope',changes:[{
    path:rule,baseSha256:digest(originalRule),edits:[{search:originalRule,replacement:updatedRule,startLine:null}]}]}
  const [first,second]=ruleScenario?(retained==='rule-missing'?[creation,ruleEdit]:[ruleEdit,creation]):
    retained==='creation' || missingTracked?[creation,tracked]:[tracked,creation]
  const missing=second.changes[0].path
  const incomplete={completedItems:missingOnly?[]:['Prepared '+first.changes[0].path],deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
  results.push({...clean,paths:missingOnly?[missing]:plan.paths,proposals:missingOnly?[]:[first],deliveryDetails:incomplete},
    {...clean,deliveryDetails:incomplete})
  app.workflows.enqueue(activity.id)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const paused=read()
  assert.equal(paused.status,'revision_required',paused.error)
  assert.equal(paused.baseline,task.baseline)
  assert.equal(paused.plan.approval.digest,plan.digest)
  assert.equal(paused.pendingOutput.planDigest,plan.digest)
  assert.deepEqual(paused.pendingOutput.missing,[missing])
  assert.equal(paused.pendingOutput.records.length,missingOnly?0:1)
  if(ruleScenario){
    assert(paused.plan.paths.includes(rule))
    assert.equal(paused.pendingOutput.missing.includes(rule),retained==='rule-missing')
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),originalRule)
    if(retained==='rule-unavailable')assert.deepEqual(paused.pendingOutput.records,[])
  }
  if(!missingOnly)assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[first])
  assert.equal(paused.proposalIds.length,0)
  assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
  assert.equal(calls.length,2)
  assert.deepEqual(previewFocusedTests(paused).paths,[path])
  assert.throws(()=>app.workflows.resumeOutput(activity.id,'stale'),/current incomplete/)
  assert.equal((await call('diagnose',activity)).recovery,'resume_output')
  assert.deepEqual(read(),paused)
  const reachesTests=remaining===4
  probes.length=0
  let selection
  ui.confirm=(_,packet)=>{
    selection=displayedExecution(packet).selection
    assert.deepEqual(packet.details.missing,[missing])
    assert.equal(packet.details.planDigest,plan.digest)
    return true
  }
  results.push({...clean,paths:[missing],proposals:[second]},{...clean},{...clean,documentation:plan.documentation})
  if(reachesTests)results.push({...clean})
  await call('resume',activity)
  assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesTests?['gemini']:[])
  assert.equal(probes.includes('gemini'),reachesTests)
  assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
  assert(!requests.includes('task.start') && !requests.includes('task.stop'))
  assert.equal(calls.length,2)
  const triage=recordTriageProviders(app,'Synthetic transmission failure')
  await runQueuedRecovery(app)
  const finished=read(),events=app.store.events(activity.id)
  assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
  assert.equal(finished.attempts,finished.limits.maxAttempts)
  assert.equal(finished.pendingOutput,undefined)
  assert.equal(finished.baseline,workspaceDigest(task.cwd))
  assert.equal(finished.plan.approval.digest,plan.digest)
  const resumed=taskFromPrompt(calls[2])
  assert.deepEqual(resumed.writablePaths,[missing])
  assert.deepEqual(resumed.proposalBaseHashes,missing===rule?{[rule]:digest(originalRule)}:
    missing==='file.txt'?{'file.txt':digest('before')}:{})
  const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
  assert.equal(applied.length,missingOnly?1:2)
  assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
  if(!missingTracked)assert.equal(readFileSync(join(task.cwd,path),'utf8'),creation.changes[0].content)
  if(retained==='deletion')assert.equal(statSync(join(task.cwd,'file.txt'),{throwIfNoEntry:false}),undefined)
  else assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),retained==='missing' || ruleScenario?'before':'after')
  if(ruleScenario){
    const changedRule=retained!=='rule-unavailable'
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),changedRule?updatedRule:originalRule)
    assert.deepEqual(applied.flatMap(item=>item.changes.map(change=>change.path)).sort(),
      (changedRule?[path,rule]:[path]).sort())
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
  }
  if(missingTracked){
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),path)
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
  }
  const expected=['execute','execute','execute','simplify','documentation-check',...(reachesTests?['quality']:[])]
  assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
    expected.map(stage=>[stage,'codex']))
  assert.equal(calls.length,expected.length)
  assert.deepEqual(triage,reachesTests?['gemini']:[])
  assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
})

for(const name of ['resume','answer'])for(const mode of ['new','existing','mutable']){
  test(`${name} shares ${mode} Git visibility across lint and triage without retransmission`,async t=>{
    const unavailable=new Set(['claude','gemini'])
    const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),ordinary='new.txt',path='later.test.js',rule='.gitignore'
    const mutable=mode==='mutable',existing=mode!=='new'
    const original='Original test\n',content='Updated test\n',rules=path+'\n'
    writeFileSync(join(task.cwd,rule),rules)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic fixed exclusion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,ordinary),'Original ordinary file\n')
    if(existing)writeFileSync(join(task.cwd,path),original)
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),ordinary+'\0')
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const implementation=[ordinary,path,...(mutable?[rule]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest})
    save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const before=read(),input={...activity,...operations[name].fields}
    assert.equal(before.pendingOutput,undefined)
    assert.equal(before.plan.approval.digest,plan.digest)
    assert.equal(app.workflows.instructionStatus(before).changed,false)
    assert.deepEqual(previewFocusedTests(before).paths,[])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),before)
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    if(mutable){
      await assert.rejects(call(name,input),error=>error.code==='subscription')
      assert.equal(selection,undefined)
      assert.deepEqual(read(),before)
      assert(probes.includes('claude') || probes.includes('gemini'))
      unavailable.clear()
    }
    probes.length=0
    const edit=(path,search,replacement)=>({path,baseSha256:digest(search),edits:[{search,replacement,startLine:null}]})
    const changes=[edit(ordinary,'Original ordinary file\n','Updated ordinary file\n'),
      existing?edit(path,original,content):{path,content}]
    if(mutable)changes.push(edit(rule,rules,'# Reveal the test\n'))
    const clean={summary:'Synthetic visibility',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    results.push({...clean,paths:implementation,proposals:[{title:'Update inventory',reason:'Check Git visibility',changes}]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    await call(name,input)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),mutable?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),mutable?['gemini']:[])
    assert.equal(probes.includes('claude'),mutable)
    assert.equal(probes.includes('gemini'),mutable)
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic visibility failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      [ordinary,...(mutable?[path]:[])].sort())
    assert.deepEqual(finished.lintEvidence.paths,mutable?[path]:[])
    if(!mutable)assert.equal(finished.lintEvidence.status,'no_matching_files')
    assert.deepEqual(finished.lintEvidence.diagnostics,[])
    assert.deepEqual(previewFocusedTests(finished).paths,mutable?[path]:[])
    assert.deepEqual(triage,mutable?['gemini']:[])
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      ['execute','simplify','documentation-check','quality'].map(stage=>[stage,'codex']))
    assert.equal(calls.length,4)
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type) ||
      event.data?.reason==='execution_recipient_changed'))
  })
}

for(const mode of ['exact','changed','executable','mode-disabled','fallback','review-base','conversion','staged',
  'crlf-fallback','crlf-visible']){
  for(const remaining of [3,4])test(`retained tracked ${mode} selects review recipients with ${remaining} attempts`,async t=>{
    const crlf=mode==='crlf-fallback' || mode==='crlf-visible'
    const fallback=mode==='fallback' || mode==='crlf-fallback',differentBase=mode==='review-base'
    const changed=mode==='changed' || mode==='executable'
    const uncertain=mode==='conversion' || mode==='staged' || crlf
    const review=remaining===4 || fallback
    // The short route can select the planned test without a changed lint target.
    const repair=remaining===4 && (changed || differentBase || uncertain)
    const tests=repair || fallback
    const unavailable=new Set([...(repair?[]:['claude']),...(tests?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',ordinary='new.txt',mergeBase=task.baseSha
    const original='const original = true\n',local='const local = true\n'
    const after=mode==='changed'?'const changed = true\n':crlf?original.replace('\n','\r\n'):original
    git(task.cwd,['config','core.autocrlf','false'])
    git(task.cwd,['config','core.fileMode',String(mode!=='mode-disabled')])
    writeFileSync(join(task.cwd,'.gitignore'),path+'\n'+(fallback?ordinary+'\n':''))
    writeFileSync(join(task.cwd,path),original)
    if(mode==='conversion' || crlf){
      writeFileSync(join(task.cwd,'.gitattributes'),path+' text\n')
      git(task.cwd,['add','--','.gitattributes'])
    }
    git(task.cwd,['add','-f','--','.gitignore',path])
    git(task.cwd,['commit','-m','Synthetic tracked restoration'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,path),local)
    if(mode==='executable' || mode==='mode-disabled')chmodSync(join(task.cwd,path),0o755)
    if(mode==='staged')git(task.cwd,['add','--',path])
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),path)
    if(crlf){
      assert.notEqual(after,original)
      assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: set')
      assert.equal(after.replace('\r\n','\n'),original)
    }
    assert.deepEqual(activityLintPaths(task),[path])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[path,ordinary],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      ...(differentBase && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic tracked restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const retained={title:'Restore tracked file',reason:'Compare with the implementation base',changes:[{
      path,baseSha256:digest(local),edits:[{search:local,replacement:after,startLine:null}],
    }]}
    const incomplete={completedItems:['Prepared '+path],deviations:[],remainingWork:['Transmit '+ordinary],missingOutputPaths:[ordinary]}
    results.push({...clean,paths:[path,ordinary],proposals:[retained],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[ordinary])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[retained])
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),local)
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{
      selection=displayedExecution(packet).selection
      assert.deepEqual(packet.details.missing,[ordinary])
      assert.equal(packet.details.planDigest,plan.digest)
      return true
    }
    results.push({...clean,paths:[ordinary],proposals:[{title:'Create ordinary file',reason:'Check review fallback',
      changes:[{path:ordinary,content:'Ordinary change\n'}]}]})
    if(!fallback)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),tests?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),tests)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic tracked test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(finished.plan.approval.digest,plan.digest)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),after)
    assert.equal(readFileSync(join(task.cwd,ordinary),'utf8'),'Ordinary change\n')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),changed?path:'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),fallback?[]:[ordinary])
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[ordinary])
    if(!fallback){
      const simplify=taskFromPrompt(calls[3])
      assert.equal(simplify.writablePaths.includes(path),changed)
      assert(simplify.writablePaths.includes(ordinary))
    }
    const actual=changed || differentBase
    assert.deepEqual(activityLintPaths(finished),actual?[path]:[])
    assert.deepEqual(previewFocusedTests(finished).paths,actual || fallback?[path]:[])
    if(review){
      assert.deepEqual(finished.lintEvidence.paths,actual?[path]:[])
      if(!actual)assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
    }
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type)))
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,2)
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    const expected=['execute','execute','execute',...(fallback?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert.deepEqual(triage,review && (actual || fallback)?['gemini']:[])
    assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}

for(const visible of [false,true])for(const remaining of [3,4]){
  test(`restored attributes verify the actual ${visible?'visible':'empty'} diff with ${remaining} attempts`,async t=>{
    const unavailable=new Set(remaining===3?['gemini','claude']:[])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',rule='.gitattributes',ordinary='new.txt'
    const original='const value = true\n',converted='const value = true\r\n'
    const attributes=path+' text\n',local='# Conversion disabled\n'
    git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,rule),attributes)
    writeFileSync(join(task.cwd,path),original)
    git(task.cwd,['add','--',rule,path])
    git(task.cwd,['commit','-m','Synthetic text conversion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,rule),local)
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: unspecified')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),rule)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),original)
    assert.notEqual(converted,original)
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const implementation=[rule,path,...(visible?[ordinary]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic conversion',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const retained={title:'Restore text conversion',reason:'Restore the tracked attributes',changes:[{
      path:rule,baseSha256:digest(local),edits:[{search:local,replacement:attributes,startLine:null}]},
      ...(visible?[{path:ordinary,content:'Visible change\n'}]:[])]}
    const incomplete={completedItems:['Prepared attributes'],deviations:[],remainingWork:['Transmit '+path],missingOutputPaths:[path]}
    results.push({...clean,paths:implementation,proposals:[retained],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[path])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[retained])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[path],proposals:[{title:'Restore line endings',reason:'Exercise Git normalization',changes:[{
      path,baseSha256:digest(original),edits:[{search:original,replacement:converted,startLine:null}]}]}]})
    if(visible)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.equal(selection.verifyAfterApplication,true)
    assert.equal(selection.stages.some(item=>item.stage==='test-triage'),remaining===4)
    assert.equal(probes.includes('gemini'),remaining===4)
    assert.equal(probes.includes('claude'),remaining===4)
    assert.equal(calls.length,2)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    const triage=recordTriageProviders(app,'Synthetic normalized failure')
    let runs=0
    app.workflows.focusedTestRunner=async()=>{runs++;return failingFocusedTestRunner()}
    await runQueuedRecovery(app)
    const applied=read()
    assert.equal(applied.pendingOutput,undefined)
    assert.equal(applied.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),converted)
    assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: set')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),visible?[ordinary]:[])
    assert.deepEqual(activityLintPaths(applied),[])
    assert.deepEqual(previewFocusedTests(applied).paths,visible?[]:[path])
    assert.equal(runs,visible?0:1)
    const stages=()=>app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage)
    if(!visible && remaining===3){
      assert.equal(applied.status,'blocked',applied.error)
      assert.equal(applied.stage,'quality')
      assert.equal(applied.pendingRecipient.stage,'test-triage')
      assert.equal(applied.pendingRecipient.provider,'gemini')
      assert.equal(applied.pendingTriage.attemptReportId,applied.testEvidence.attemptReportId)
      assert.deepEqual(stages(),['execute','execute','execute','documentation-check'])
      assert.deepEqual(triage,[])
      assert.equal(probes.includes('gemini'),false)
      const report=app.store.get('test-reports',applied.pendingTriage.attemptReportId)
      assert.equal(report.baseline,applied.baseline)
      assert.equal(report.triage,null)
      assert.match(report.stdout,/synthetic failure/)
      assert(!JSON.stringify(applied.testEvidence).includes('synthetic failure'))
      app.workflows.concurrency=0
      await assert.rejects(app.command('task.start',{id:activity.id}),/pending work/)
      await assert.rejects(call('resume',activity),error=>error.code==='subscription')
      assert.deepEqual(read(),applied)
      unavailable.clear()
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return false}
      await assert.rejects(call('resume',activity),Closed)
      assert.deepEqual(selection.reconfirmation,{stage:'test-triage',provider:'gemini',reason:'pending_test_failure',attemptReportId:report.attemptReportId})
      assert.deepEqual(read(),applied)
      assert.equal(runs,1)
      ui.confirm=()=>true
      await call('resume',activity)
      await runQueuedRecovery(app)
      assert.equal(read().pendingTriage,undefined)
      assert.equal(read().pendingRecipient,undefined)
      assert.equal(read().testEvidence.attemptReportId,report.attemptReportId)
      assert.equal(app.store.get('test-reports',report.attemptReportId).triage.summary,'Synthetic normalized failure')
      assert.deepEqual(read().proposalIds,applied.proposalIds)
      assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    }
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(runs,visible?0:1)
    assert.deepEqual(triage,visible?[]:['gemini'])
    const expected=['execute','execute','execute',...(visible?['simplify']:[]),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(stages(),expected)
    assert.equal(calls.length,expected.length)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,visible?0:1)
  })
}
