import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {chmodSync,statSync,readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {proposalDigest} from '../src/proposals.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {activityLintPaths} from '../src/activity-lint.mjs'
import {taskFromPrompt,recordTriageProviders,runQueuedRecovery,displayedExecution,operations,postExecuteTriageFixture,postExecuteTriageProject,approvedRecoveryPlan} from './assistant-fixture.mjs'

export function registerVisibilityCases(values){
for(const name of values){
  for(const mode of ['negation','no-parent','no-deletion','global','global-miss','global-local-override','global-no-deletion','global-default','info-override','still-ignored','revealed','revealed-ordinary','hidden-test','revealed-planned','revealed-deletable','executable','mode-disabled'])for(const remaining of [3,4]){
    test(`${name} checks ${mode} visibility with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const external=mode.startsWith('global') || mode==='info-override'
      const task=read(),localRule=external || ['negation','no-parent','no-deletion'].includes(mode)
      const prohibited=mode==='no-deletion' || mode==='global-no-deletion'
      const hidden=['negation','global','global-default'].includes(mode)
      const executable=['executable','mode-disabled'].includes(mode)
      const path=executable?'file.txt':localRule?'nested/.gitignore':'.gitignore'
      const ordinary=mode==='revealed-ordinary'
      const plannedReveal=mode==='revealed-planned' || mode==='revealed-deletable'
      const hiddenTest=mode==='hidden-test'
      const local=localRule?'nested/local.txt':ordinary?'local.txt':'local.test.js'
      const planned='later.test.js'
      let baseSha=task.baseSha,original='before',edited='Local change'
      if(executable){
        git(task.cwd,['config','core.fileMode',String(mode==='executable')])
        chmodSync(join(task.cwd,path),0o755)
        if(mode==='mode-disabled')writeFileSync(join(task.cwd,path),edited)
        else edited=original
      }else{
        mkdirSync(join(task.cwd,'nested'),{recursive:true})
        if(external){
          const config=join(app.store.root,'synthetic-config')
          mkdirSync(join(config,'git'),{recursive:true})
          const file=join(config,'git','ignore')
          writeFileSync(file,mode==='global-miss'?'nested/other.txt\n':'nested/local.txt\n')
          if(mode==='global-default'){
            for(const [key,value] of Object.entries({XDG_CONFIG_HOME:config,GIT_CONFIG_GLOBAL:join(config,'empty-config')})){
              const old=process.env[key]
              process.env[key]=value
              t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
            }
          }else git(task.cwd,['config','core.excludesFile',file])
          if(mode==='info-override'){
            const info=git(task.cwd,['rev-parse','--path-format=absolute','--git-path','info/exclude'])
            writeFileSync(info,'!nested/local.txt\n')
          }
        }
        original=localRule?(external?(mode==='global-local-override'?'!nested/local.txt\n':'# No local exclusion\n'):
          mode==='no-parent'?'# No exclusion\n':'nested/local.txt\n'):
          mode==='revealed' || ordinary || plannedReveal?'# Visible in base\n':'local.test.js\n'
        writeFileSync(join(task.cwd,'.gitignore'),original)
        git(task.cwd,['add','--','.gitignore'])
        git(task.cwd,['commit','-m','Synthetic visibility rules'])
        baseSha=git(task.cwd,['rev-parse','HEAD'])
        edited=localRule?'!local.txt\n':hiddenTest?'# Local exclusion removed\n':local+'\n# Changed comment\n'
        writeFileSync(join(task.cwd,path),edited)
        writeFileSync(join(task.cwd,local),'Preserved content')
      }
      const baseline=workspaceDigest(task.cwd)
      const {project,frozen}=postExecuteTriageProject(app,repository,task,executable?'^file\\.txt$':'\\.test\\.js$')
      const deletable=localRule && !prohibited
      if(external)assert(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local))
      if(ordinary || plannedReveal)assert(git(task.cwd,['ls-files','--others','--ignored','--exclude-standard','-z']).split('\0').includes(local))
      if(hiddenTest)assert(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local))
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:plannedReveal?[path,local]:localRule || ordinary?[path,planned]:[path],
        instructionDigest:frozen.digest,deletionPaths:deletable?[path]:mode==='revealed-deletable'?[local]:undefined})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseSha,baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:false,testBeforeReview:true,limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      const clean={summary:'Synthetic visibility',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const change={path,baseSha256:digest(edited),...(deletable?{deleteFile:true}:{edits:[{search:edited,
        replacement:prohibited?'!local.txt\n# Keep the rule\n':mode==='executable'?'After':original,startLine:null}]})}
      const changes=[change]
      if(mode==='revealed-deletable')changes.push({path:local,baseSha256:digest(Buffer.from('Preserved content')),deleteFile:true})
      results.push({...clean,paths:changes.map(item=>item.path),proposals:[{title:'Synthetic change',reason:'Check visibility',changes}]})
      const simplify=prohibited || mode==='executable' || mode==='revealed-planned'
      if(simplify)results.push({...clean})
      results.push({...clean,documentation:plan.documentation})
      while(results.length<remaining)results.push({...clean})
      const reachable=remaining===4 || hidden || ['revealed','revealed-deletable','mode-disabled'].includes(mode)
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachable?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachable)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic assertion failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      const expected=['execute',...(simplify?['simplify']:[]),'documentation-check','quality','review'].slice(0,remaining)
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),expected)
      assert.equal(calls.length,expected.length)
      const actual=expected.includes('quality') && (hidden || plannedReveal || ['revealed','executable','mode-disabled'].includes(mode))
      assert.deepEqual(triage,actual?['gemini']:[])
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      if(mode==='revealed-deletable')assert.equal(statSync(join(task.cwd,local),{throwIfNoEntry:false}),undefined)
      else if(!executable)assert.equal(readFileSync(join(task.cwd,local),'utf8'),'Preserved content')
      if(hiddenTest || plannedReveal){
        const inventory=git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
        assert.deepEqual(inventory,mode==='revealed-planned'?[local]:[])
        assert.equal(git(task.cwd,['diff','--name-only',baseSha,'--']),'')
        assert.deepEqual(previewFocusedTests(finished).paths,hiddenTest?[]:[local])
        assert.equal(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'),!simplify)
        assert.equal(finished.attempts,finished.limits.maxAttempts)
      }
      if(hidden)assert.deepEqual(previewFocusedTests(finished).paths,[planned])
      if(external){
        const visible=git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local)
        assert.equal(visible,!hidden)
        if(!hidden)assert.deepEqual(previewFocusedTests(finished).paths,[])
      }
      if(ordinary){
        assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),[local])
        assert.equal(git(task.cwd,['diff','--name-only',baseSha,'--']),'')
        assert.deepEqual(previewFocusedTests(finished).paths,[])
        assert(!expected.includes('simplify'))
      }
      if(mode==='still-ignored')assert.deepEqual(previewFocusedTests(finished).paths,[])
      if(mode==='executable')assert.equal(statSync(join(task.cwd,path)).mode & 0o111,0o111)
    })
  }
}
}

export function registerCreationCases(values){
for(const source of values)for(const scenario of [
  'visible','ignored','deletable','ignored-test','visible-test','tracked-test','fallback-test',
  'lint-ignored-test','lint-existing-test','lint-visible-test','lint-tracked-test','lint-fallback-test',
  'lint-restored-new-test','lint-restored-existing-test','lint-mutable-new-test','lint-mutable-existing-test',
  'lint-restored-excluded-test','lint-restored-revealed-test','lint-review-base-test',
])for(const remaining of [3,4]){
  test(`${source} ordinary creation is ${scenario} before planned test fallback with ${remaining} attempts`,async t=>{
    const lint=scenario.startsWith('lint-'),visibility=scenario.replace(/^lint-/,'')
    const existing=visibility.endsWith('existing-test')
    const restoredRule=visibility.startsWith('restored-'),mutableRule=visibility.startsWith('mutable-')
    const revealed=visibility==='restored-revealed-test'
    const deferred=revealed || visibility==='restored-excluded-test'
    const retainedRule=restoredRule || mutableRule
    const differentBase=visibility==='review-base-test'
    const unavailable=restoredRule || differentBase?new Set(['claude','gemini']):new Set()
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='new.txt',planned='later.test.js',mergeBase=task.baseSha
    const paired=visibility.endsWith('-test'),companion=paired?planned:'ignored-companion.txt'
    const retained=source==='retained',ignored=visibility==='ignored' || visibility==='fallback-test'
    const deletable=visibility==='deletable',tracked=visibility==='tracked-test'
    const visibleTest=visibility==='visible-test' || tracked
    const rules=(visibility==='visible-test' || revealed?'# Visible test\n':companion+'\n')+(ignored?path+'\n':'')
    const rule='.gitignore',localRules=deferred?companion+'\nunrelated.tmp\n':rules+'# Local comment\n'
    const retainedRules=mutableRule?rules+'# Retained comment\n':rules
    if(retainedRule)git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,'.gitignore'),rules)
    git(task.cwd,['add','--','.gitignore'])
    if(tracked){
      writeFileSync(join(task.cwd,companion),'Original test\n')
      git(task.cwd,['add','-f','--',companion])
    }
    git(task.cwd,['commit','-m','Synthetic mandatory creation visibility'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    if(differentBase){
      assert.notEqual(mergeBase,task.baseSha)
      for(const base of [mergeBase,task.baseSha]){
        assert.equal(git(task.cwd,['ls-tree','-z',base,'--',':(literal)'+companion]),'')
      }
      assert.equal(git(task.cwd,['ls-files','--cached','--',companion]),'')
      assert.equal(statSync(join(task.cwd,companion),{throwIfNoEntry:false}),undefined)
      assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
      assert.equal(git(task.cwd,['diff','--name-only',mergeBase,'--']),rule)
    }
    if(retainedRule)writeFileSync(join(task.cwd,rule),localRules)
    if(existing){
      writeFileSync(join(task.cwd,companion),'Original test\n')
      assert.equal(git(task.cwd,['ls-files','--',companion]),'')
      assert.equal(readFileSync(join(task.cwd,companion),'utf8'),'Original test\n')
    }
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),retainedRule?rule:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),'')
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    if(deferred){
      assert.equal(statSync(join(task.cwd,companion),{throwIfNoEntry:false}),undefined)
      assert.equal(git(task.cwd,['ls-files','--cached','--',companion]),'')
      assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
      assert.equal(retainedRules,rules)
      assert.notEqual(localRules,retainedRules)
    }
    if(ignored)assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
    else assert.throws(()=>git(task.cwd,['check-ignore','-q','--',path]),error=>error.status===1)
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',lint)
    if(paired){
      if(tracked)assert.equal(git(task.cwd,['ls-files','--',companion]),companion)
      else if(visibleTest)assert.throws(()=>git(task.cwd,['check-ignore','-q','--',companion]),error=>error.status===1)
      else assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
    }
    const implementation=[path,planned,...(retained && !paired?[companion]:[]),...(retainedRule?[rule]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest,deletionPaths:deletable?[path]:[]})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      ...(differentBase && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),
      splitPolicy:false,autoConduct:true,delegateProposals:true,lintBeforeReview:lint,testBeforeReview:true,
      ...(lint && {risk:'yellow',delegateLintFixes:true}),
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic mandatory creation',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const content='Synthetic ordinary file\n'
    const create=file=>({title:'Prepare inventory file',reason:'Check the resulting inventory',changes:[{
      path:file,...((tracked || existing) && file===companion?{baseSha256:digest('Original test\n'),
        edits:[{search:'Original test\n',replacement:content,startLine:null}]}:{content}),
    }]})
    const missing=retained?companion:path
    const first=retained?path:paired?companion:null
    const ruleEdit=(before,after)=>({path:rule,baseSha256:digest(before),edits:[{search:before,replacement:after,startLine:null}]})
    const prepared=first?[create(first)]:[]
    if(retainedRule)prepared[0].changes.push(ruleEdit(localRules,retainedRules))
    const preparedPaths=prepared.flatMap(item=>item.changes.map(change=>change.path))
    const incomplete={completedItems:preparedPaths.map(file=>'Prepared '+file),deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
    results.push({...clean,paths:[...preparedPaths,missing],proposals:prepared,deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[missing])
    assert.equal(paused.pendingOutput.records.length,Number(Boolean(first)))
    if(first)assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,prepared)
    if(retainedRule){
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),localRules)
      assert.equal(paused.pendingOutput.missing.includes(rule),false)
      assert.equal(prepared[0].changes[1].baseSha256,digest(localRules))
    }
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.deepEqual(previewFocusedTests(paused).paths,retainedRule || differentBase?[]:[planned])
    if(differentBase){
      assert.equal(paused.reviewProvenance.mergeBase,mergeBase)
      assert.deepEqual(activityLintPaths(paused),[])
      assert(unavailable.has('claude') && unavailable.has('gemini'))
    }
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    const reachesReview=ignored || remaining===4
    const selectedTest=visibleTest || mutableRule || revealed
    const reachesTests=reachesReview && (ignored || deletable || selectedTest)
    const previewTests=reachesTests && !deferred
    const reachesRepair=lint && reachesReview && selectedTest && !deferred
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{
      selection=displayedExecution(packet).selection
      assert.deepEqual(packet.details.missing,[missing])
      assert.equal(packet.details.planDigest,plan.digest)
      return true
    }
    results.push({...clean,paths:[missing],proposals:[create(missing)]})
    if(mutableRule)results.push({...clean,paths:[rule],proposals:[{title:'Reveal the test during simplification',
      reason:'The retained rule remains changed',changes:[ruleEdit(retainedRules,'# Visible after simplification\n')]}]})
    else if(!ignored)results.push(deletable?{...clean,paths:[path],proposals:[{title:'Remove ordinary file',
      reason:'Exercise approved reversal',changes:[{path,baseSha256:digest(content),deleteFile:true}]}]}:{...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    if(deferred){
      assert.equal(selection.verifyAfterApplication,true)
      assert(unavailable.has('claude') && unavailable.has('gemini'))
    }
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),previewTests?['gemini']:[])
    assert.equal(probes.includes('gemini'),previewTests)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),reachesRepair?['claude']:[])
    assert.equal(probes.includes('claude'),reachesRepair)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic planned test failure')
    await runQueuedRecovery(app)
    const reconfirm=revealed && reachesReview
    if(reconfirm){
      const held=read()
      assert.equal(held.status,'blocked',held.error)
      assert.equal(held.stage,'quality')
      assert.equal(held.attempts,held.limits.maxAttempts-1)
      assert.equal(held.pendingOutput,undefined)
      assert.equal(held.pendingRecipient.stage,'test-triage')
      assert.equal(held.pendingRecipient.provider,'gemini')
      assert.equal(held.pendingTriage.attemptReportId,held.testEvidence.attemptReportId)
      assert.deepEqual(held.lintEvidence.paths,[companion])
      assert.deepEqual(previewFocusedTests(held).paths,[companion])
      assert.deepEqual(triage,[])
      assert.equal(probes.includes('gemini'),false)
      assert.equal(probes.includes('claude'),false)
      assert.equal(calls.length,5)
      app.workflows.concurrency=0
      await assert.rejects(call('resume',activity),error=>error.code==='subscription')
      assert.deepEqual(read(),held)
      unavailable.delete('gemini')
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call('resume',activity)
      assert.deepEqual(selection.reconfirmation,{stage:'test-triage',provider:'gemini',reason:'pending_test_failure',
        attemptReportId:held.pendingTriage.attemptReportId})
      assert.equal(probes.includes('claude'),false)
      assert.equal(calls.length,5)
      await runQueuedRecovery(app)
      assert.deepEqual(read().proposalIds,held.proposalIds)
      assert.equal(read().testEvidence.attemptReportId,held.testEvidence.attemptReportId)
      assert.equal(read().pendingTriage,undefined)
      assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    }
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(finished.plan.approval.digest,plan.digest)
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[missing])
    if(existing && missing===companion)assert.equal(resumed.proposalBaseHashes[companion],digest('Original test\n'))
    if(lint && reachesReview){
      assert.deepEqual(finished.lintEvidence.paths,selectedTest?[companion]:[])
      if(!selectedTest)assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
      assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type)))
    }
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,1+Number(Boolean(first))+Number(deletable || mutableRule))
    if(retainedRule){
      const simplify=taskFromPrompt(calls[3])
      assert.equal(simplify.writablePaths.includes(rule),mutableRule)
      assert(simplify.writablePaths.includes(path))
      if(deferred)assert.equal(simplify.writablePaths.includes(companion),revealed)
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),mutableRule?'# Visible after simplification\n':rules)
    }
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    if(deletable)assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    else assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    if(retained || paired)assert.equal(readFileSync(join(task.cwd,companion),'utf8'),content)
    if(!paired)assert.equal(statSync(join(task.cwd,planned),{throwIfNoEntry:false}),undefined)
    const untracked=ignored || deletable?[]:[path]
    if(visibility==='visible-test' || mutableRule || revealed)untracked.push(companion)
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      untracked.sort())
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),tracked?companion:mutableRule?rule:'')
    if(differentBase){
      assert.equal(git(task.cwd,['diff','--name-only',mergeBase,'--']),rule)
      assert.deepEqual(activityLintPaths(finished),[])
      assert.deepEqual(taskFromPrompt(calls[3]).writablePaths,[path])
      assert(!probes.includes('gemini') && !probes.includes('claude'))
    }
    assert.deepEqual(previewFocusedTests(finished).paths,ignored || deletable || selectedTest?[planned]:[])
    const expected=['execute','execute','execute',...(ignored?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert.deepEqual(triage,reachesTests?['gemini']:[])
    if(deferred){
      assert.deepEqual(activityLintPaths(finished),revealed?[companion]:[])
      assert.equal(events.filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,Number(reconfirm))
      assert.equal(events.filter(event=>event.type==='focused_test_triage_started').length,Number(reconfirm))
      assert.equal(events.filter(event=>event.data?.reason==='execution_recipient_changed').length,Number(reconfirm))
    }else assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}
}
