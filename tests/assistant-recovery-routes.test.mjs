import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,mkdirSync,writeFileSync} from 'node:fs'
import {withContract} from './contract-fixture.mjs'
import {captureContinuation} from '../src/continuation-review.mjs'
import {validateStageContract} from '../src/stage-contract.mjs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {prepareProposal,decideProposal,proposalDigest} from '../src/proposals.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {reviewRequiringDecision,recordTriageProviders,runQueuedRecovery,recoveryFixture,displayedExecution,operations,lintRecoveryFixture,postExecuteTriageProject,approvedRecoveryPlan,hookRecoveryFixture} from './assistant-fixture.mjs'

for(const name of ['resume','answer'])test(name+' verifies hook receipts and all reachable providers before dispatch',async t=>{
  let unavailable=true
  const probes=[]
  const {app,read,save,call,activity,applied,configured,ui,requests,calls}=await hookRecoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const original={...configured,...(name==='answer'?operations.answer.patch:{})}
  const input={...activity,...operations[name].fields}
  const reset=()=>{
    app.store.put('tasks',original)
    app.store.put('proposals',applied)
    probes.length=0
  }
  reset()
  let dialogs=0,preview
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert(probes.includes('gemini') && probes.includes('claude'))
  assert.equal(dialogs,0)
  assert.deepEqual(read(),original)
  unavailable=false
  await assert.rejects(call(name,input),Closed)
  assert.equal(dialogs,1)
  assert.deepEqual(read(),original)
  assert.equal(preview.selection.stateDigest,digest(original))
  for(const [stage,provider] of [['remediate','gemini'],['documentation','claude'],['documentation-check','codex'],['quality','codex']]){
    const rows=preview.selection.stages.filter(row=>row.stage===stage)
    assert.equal(rows.length,1,stage)
    assert.equal(rows[0].provider,provider)
    assert.equal(rows[0].conditional,true)
  }
  for(const patch of [{autoConduct:false},{delegateProposals:false},{remediationRounds:original.limits.maxRemediationRounds}]){
    reset();save(patch)
    await assert.rejects(call(name,input),Closed)
    assert(!probes.includes('gemini') && !probes.includes('claude'))
    assert(!preview.selection.stages.some(row=>row.trigger==='delegated_findings'))
    assert.deepEqual(read().nativeHookCheckpoint,original.nativeHookCheckpoint)
  }
  reset();save({automaticHold:'Synthetic hold'})
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert.equal(probes.length,0)
  reset();save({project:{...original.project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}})
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.blockers,['execution_provider'])
  assert(!diagnosis.eligible.includes('factory_'+name))
  assert(!JSON.stringify(diagnosis).includes(original.cwd))
  assert(!JSON.stringify(diagnosis).includes(applied.digest))
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert.equal(probes.length,0)
  const checkpoint=original.nativeHookCheckpoint
  const beforeDialogs=dialogs
  for(const patch of [
    {nativeHookCheckpoint:{...checkpoint,stage:'quality'}},
    {nativeHookCheckpoint:{...checkpoint,baseline:'changed'}},
    {nativeHookCheckpoint:{...checkpoint,applied:[{id:applied.id,digest:'changed'}]}},
    {plan:{...original.plan,approval:{digest:'changed'}}},
    {plan:{...original.plan,summary:'Unapproved plan change'}}
  ]){
    reset();save(patch)
    const before=read()
    await assert.rejects(call(name,input),error=>error.code==='changed')
    assert.deepEqual(read(),before)
    assert.equal(probes.length,0)
  }
  for(const patch of [{title:'Changed after failure'},{decision:{...applied.decision,digest:'changed'}},{status:'rejected'}]){
    reset();app.store.put('proposals',{...applied,...patch})
    await assert.rejects(call(name,input),error=>error.code==='changed')
    assert.deepEqual(read(),original)
    assert.equal(probes.length,0)
  }
  assert.equal(dialogs,beforeDialogs)
  reset()
  ui.confirm=(_,packet)=>{
    displayedExecution(packet)
    app.store.put('proposals',{...applied,title:'Changed during consent'})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(read(),original)
  reset();save({limits:{...original.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
  app.store.event(read(),'runtime_selected',{attemptId:'previous-hook-repair',stage:'remediate',provider:'gemini'})
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await assert.rejects(call(name,input),error=>error.code==='budget')
  assert.equal(probes.length,0)
  assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
  assert.equal(calls.length,0)
  assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,1)
})

test('delivery hook reconciliation can reach another delegated correction after the hook restriction clears',async t=>{
  const {app,read,save,call,activity,ui,calls}=await recoveryFixture(t)
  const task=read()
  const plan=approvedRecoveryPlan(task,{other:true})
  const project={...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini'}}}
  save({status:'interrupted',stage:'remediate',stageIndex:task.stages.length,plan,project,
    hookRecovery:{paths:['file.txt']},remediationRounds:1,autoConduct:true,delegateProposals:true,lintBeforeReview:false})
  const before=read()
  assert(before.limits.maxRemediationRounds>before.remediationRounds)
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
  await assert.rejects(call('resume',activity),Closed)
  assert.deepEqual(read(),before)
  assert(preview.selection.stages.some(row=>row.stage==='documentation' && row.provider==='gemini'))
  const next=read()
  app.workflows.next(next)
  assert.equal(next.hookRecovery,null)
  assert.equal(next.stage,'simplify')
  assert.equal(calls.length,0)
})

for(const name of ['resume','answer']){
  for(const remaining of [2,3])test(`${name} checks triage only after a reachable test correction with ${remaining} attempts`,async t=>{
    const probes=[]
    const path='later.test.js'
    const review=reviewRequiringDecision('Add the missing regression','future-test')
    review.findings[0].repairPaths=[path]
    const clean={summary:'Synthetic result',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const results=[review,{...clean,paths:[path],proposals:[{title:'Add regression',reason:'Cover the selected finding',
      changes:[{path,content:'export const regression = true\n'}]}]}]
    if(remaining===3)results.push({...clean})
    const {app,activity,read,save,call,ui,calls}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },results,{implementation:['file.txt',path],other:false})
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'\\.test\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    save({...operations[name].patch,project,splitPolicy:false,workspaceValidation:undefined,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
    const before=read()
    assert.equal(before.limits.maxCallsPerProvider,undefined)
    assert.equal(before.plan.approval.digest,before.plan.digest)
    assert.doesNotThrow(()=>app.workflows.verifyHookRecovery(before))
    assert.deepEqual(previewFocusedTests(before).paths,[])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    assert.equal(selection.stages.some(item=>item.stage==='test-triage'),remaining===3)
    assert.equal(probes.includes('gemini'),remaining===3)
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic assertion')
    await runQueuedRecovery(app)
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.deepEqual(triage,remaining===3?['gemini']:[])
    assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['review','remediate','quality'].slice(0,remaining))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),'export const regression = true\n')
  })

  for(const [start,blocked] of [['documentation-check','quality'],['quality','review'],['documentation-check',null]]){
    test(`${name} rechecks focused transitions from ${start} with ${blocked || 'available'} capacity`,async t=>{
      const probes=[]
      const {app,activity,read,save,call,ui,repository,calls}=await recoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      })
      const task=read(),kind='feature-split-prs',path='file.txt'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      const project={...task.project,instructionPaths:['AGENTS.md','skills'],providerPolicy:{provider:'codex',
        stages:{quality:'gemini',review:'claude',[kind]:'codex'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const original=approvedRecoveryPlan(task,{instructionDigest:frozen.digest})
      const {approval,digest:previous,...body}=original
      body.details={reuseParentDocumentation:true,patternChecks:[{path,classification:'existing_pattern',precedentPath:path,
        reason:'Existing fixture',evidence:[path]}]}
      const key=digest(body),plan={...body,digest:key,approval:{...approval,digest:key}}
      assert.notEqual(previous,key)
      const assessment={reviewedBaseline:task.baseline,verdict:'approved',objectiveGate:'pass',remainingChecks:[],priorFindings:[],
        gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({
          name,status:'pass',reason:'Fixture evidence',evidence:[path]})),coverage:[{path,behavior:'Original fixture',evidence:[path],gaps:[]}]}
      const record={stage:'review',baseline:task.baseline,result:{summary:'Reviewed fixture',reviewAssessment:assessment,
        paths:[path],questions:[],findings:[],proposals:[],validationGaps:[]}}
      const parent={...task,id:'fixture-parent',project,snapshotId:frozen.id,status:'ready_for_manual_review',
        finalDigest:task.baseline,documentation:plan.documentation,results:[record]}
      app.store.put('tasks',parent)
      const priorReview={complete:true,structured:true,baseline:task.baseline,stages:[record],findings:[],validationGaps:[]}
      const current={...task,project,plan,parentTaskId:parent.id,priorReview,snapshotId:frozen.id}
      const anchor=captureContinuation(app.store,current)
      assert(anchor?.parentDocumentation)
      const proposal=prepareProposal(app.store,current,project,task.cwd,{title:'Update fixture',reason:'Exercise focused entry',
        changes:[{path,content:'reviewed'}]},plan.paths)
      const applied=decideProposal(app.store,proposal,'approve',proposal.digest,'Approve the fixture edit')
      assert.equal(applied.digest,proposalDigest(applied))
      const baseline=workspaceDigest(task.cwd)
      save({...operations[name].patch,project,plan,snapshotId:frozen.id,baseline,priorReview,parentTaskId:parent.id,
        continuationAnchor:anchor,proposalIds:[applied.id],stage:start,stageIndex:task.stages.indexOf(start),splitPolicy:true,
        risk:'yellow',lintBeforeReview:false,testBeforeReview:false,workspaceValidation:undefined,
        limits:{...task.limits,maxAttempts:task.attempts+2,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
      assert(app.workflows.reviewFocus(read()))
      assert.equal(app.workflows.instructionStatus(read()).changed,false)
      if(blocked)app.store.event(read(),'runtime_selected',{attemptId:'prior-focused',stage:blocked,provider:project.providerPolicy.stages[blocked]})
      const before=read()
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(item=>item.stage===kind),!blocked)
      assert.equal(calls.length,0)
      assert.equal(read().attempts,before.attempts)
      const reached=new Error('Focused review dispatched')
      app.workflows.model.run=async input=>{calls.push(input);throw reached}
      const perform=()=>app.workflows.perform(read(),new AbortController())
      if(blocked){
        await perform()
        assert.equal(read().status,'blocked')
        assert.equal(read().stage,blocked)
        assert.equal(read().budgetProvider,project.providerPolicy.stages[blocked])
        assert.equal(read().attempts,before.attempts)
        assert.equal(calls.length,0)
      }else{
        await assert.rejects(perform(),error=>error===reached)
        assert.deepEqual(calls.map(input=>input.project.provider),['claude'])
        assert.equal(read().attempts,before.attempts+1)
      }
      const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
      assert.equal(reservations.length,1)
      assert.equal(reservations[0].data.attemptId==='prior-focused',Boolean(blocked))
    })
  }

  for(const auxiliary of ['remediate','test-triage'])for(const [start,remaining,expected] of [
    ['documentation-check',1,false],['documentation-check',2,true],['quality',1,true],
  ])test(`${name} reaches ${auxiliary} from ${start} with ${remaining} attempts`,async t=>{
    const probes=[]
    const {app,activity,read,save,call,ui,calls,enableRepair,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    if(auxiliary==='remediate')enableRepair()
    const task=read()
    const plan=approvedRecoveryPlan(task,{implementation:['fixture.js']})
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'fixture\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{[auxiliary]:'gemini'}}}
    save({stage:start,stageIndex:task.stages.indexOf(start),project,plan,documentation:plan.documentation,
      workspaceValidation:undefined,autoConduct:false,delegateProposals:false,splitPolicy:false,
      lintBeforeReview:auxiliary==='remediate',testBeforeReview:auxiliary==='test-triage',
      limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
    const before=read()
    assert(before.stageIndex>=0)
    assert.equal(workspaceDigest(before.cwd),before.baseline)
    assert.equal(app.workflows.instructionStatus(before).changed,false)
    if(auxiliary==='test-triage')assert.deepEqual(previewFocusedTests(before).paths,['fixture.js'])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),before)
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,input)
    assert.equal(selection.stages.some(row=>row.stage===auxiliary && row.conditional),expected)
    assert.equal(probes.includes('gemini'),expected)
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
    app.workflows.assessActivityLint=async current=>({changes:[],evidence:{baseline:current.baseline,status:'errors',
      paths:['fixture.js'],errors:1,warnings:0,onChangedLines:1,diagnostics:[{path:'fixture.js',line:1,column:1,
        severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}})
    app.workflows.focusedTestRunner=async()=>({exitCode:1,durationMs:1,
      stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''})
    const reached=new Error('Synthetic dispatch observed')
    app.workflows.model.run=async request=>{
      calls.push(request)
      if(request.evidence?.testTriage)return {result:{summary:'Synthetic failure',failures:[]}}
      const stage=read().stage
      if(stage==='documentation-check')return {result:withContract(request,{summary:'Fixture assessment',paths:[],
        documentation:plan.documentation,questions:[],findings:[],proposals:[],validationGaps:[]})}
      throw reached
    }
    const perform=()=>app.workflows.perform(read(),new AbortController())
    if(start==='documentation-check')await perform()
    assert.equal(read().stage,'quality')
    if(!expected){
      await perform()
      assert.equal(read().status,'blocked')
      assert.deepEqual(calls.map(request=>request.project.provider),['codex'])
    }else{
      if(auxiliary==='remediate'){
        await perform()
        assert.equal(read().stage,'remediate')
      }
      await assert.rejects(perform(),error=>error===reached)
      assert.equal(calls.filter(request=>request.project.provider==='gemini').length,1)
      if(auxiliary==='test-triage')assert.equal(read().testEvidence.triageMeta.requestedRuntime.provider,'gemini')
    }
    const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
    assert.equal(reservations.length,remaining)
    assert.equal(reservations.some(event=>event.data.provider==='gemini'),expected && auxiliary==='remediate')
  })

  for(const mode of ['crossed','covered','policy','block-comment','template','oversized']){
    test(`${name} checks the same internal path and frozen policy before a four-call split route (${mode})`,async t=>{
      const probes=[],results=[]
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{other:false})
      const task=read(),path='internal/value.js',paths=[path,'file.txt']
      const prefix=mode==='block-comment'?'/* fixture */\n':mode==='template'?'const label = `fixture`\n':
        mode==='oversized'?'// '+ 'x'.repeat(8100)+'\n':''
      const source=prefix+'function value() {\n  return 1\n}\n'
      mkdirSync(join(task.cwd,'internal'),{recursive:true})
      writeFileSync(join(task.cwd,path),source)
      const baseline=workspaceDigest(task.cwd)
      const kind='feature-split-prs'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      if(mode==='policy'){
        mkdirSync(join(repository,'.codex'),{recursive:true})
        writeFileSync(join(repository,'.codex/review-policy.json'),JSON.stringify({version:1,lintRepairRules:['no-shadow']}))
      }
      const project={...task.project,providerPolicy:{provider:'codex',stages:{[kind]:'gemini'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:paths,instructionDigest:frozen.digest,
        patternChecks:paths.map(path=>({path,classification:'existing_pattern',precedentPath:path,reason:'Fixture pattern',evidence:[path]}))})
      const finding={...reviewRequiringDecision('Align the return','internal-route').findings[0],id:'internal-route',repairPaths:paths,
        priority:'medium',category:'Fixture',disposition:'must_fix_in_scope',
        attribution:{kind:'introduced',baseEvidence:'Original return',headEvidence:'Changed return',explanation:'Synthetic indentation finding'}}
      const clean={summary:'Synthetic assessment',questions:[],findings:[],proposals:[],uncertainties:[],validationGaps:[],paths:[]}
      const assessment={reviewedBaseline:baseline,verdict:'blocked',objectiveGate:'fail',remainingChecks:[],priorFindings:[],
        coverage:paths.map(item=>({path:item,behavior:'Inspect the approved fixture change',evidence:[item],
          gaps:item===path && mode==='crossed'?['Missing coverage']:[]})),
        gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({
          name,status:'pass',reason:'Checked the synthetic '+name+' boundary',evidence:[path]}))}
      validateStageContract({...task,stage:'quality',baseline,plan},{...clean,findings:[finding],reviewAssessment:assessment})
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('quality'),project,plan,baseline,
        snapshotId:frozen.id,nativeHookCheckpoint:null,splitPolicy:true,risk:'green',remediationRounds:1,
        selectedFindings:[finding],findingBatches:[{stage:'remediate',paths,findings:[finding]}],
        reviewDelta:{fromBaseline:baseline,paths:[],proposalIds:[]},documentation:plan.documentation,
        results:[{stage:'simplify',baseline,result:clean},
          {stage:'documentation-check',baseline,result:{...clean,documentation:plan.documentation}},
          {stage:'quality',baseline,result:{...clean,findings:[finding],reviewAssessment:assessment}}],
        limits:{...task.limits,maxAttempts:task.attempts+4,tokenPolicy:'pause_before_call'}})
      const before=read(),short=mode==='covered'
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.equal(workspaceDigest(before.cwd),baseline)
      assert.deepEqual(before.findingBatches[0].paths,paths)
      assert.equal(frozen.files.some(file=>file.path==='.codex/review-policy.json'),mode==='policy')
      const inspected=await app.command('task.inspect',{id:activity.id})
      const projection=inspected.budget.projection
      assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),short?['simplify','documentation-check']:[])
      for(const [command,input] of [['factory.activities',{projectId:activity.projectId,detail:true}],
        ['factory.inbox',{projectId:activity.projectId}]]){
        const row=(await app.command(command,input)).find(item=>item.id===activity.id)
        assert(row,command)
        assert.deepEqual(row.budget.projection,projection,command)
      }
      const compact=(await app.command('factory.activities',{projectId:activity.projectId})).find(item=>item.id===activity.id)
      assert.deepEqual(compact,{id:activity.id,status:before.status,stage:before.stage})
      assert.equal((await app.command('task.inspect',{id:activity.id})).budget.digest,inspected.budget.digest)
      results.push({...clean,paths:[path],proposals:[{title:'Align return',reason:'Resolve indentation',changes:[{path,
        baseSha256:digest(Buffer.from(source)),edits:[{search:'  return 1',replacement:'    return 1',startLine:null}]}]}]})
      if(!short)results.push({...clean},{...clean,documentation:plan.documentation})
      results.push({...clean},{...clean,splitAssessment:{recommended:true,reason:'Synthetic split',evidence:[path]}},
        {...clean,featureAnalysis:{decision:'keep_together',reason:'Fixture remains cohesive',baseRole:'Fixture',evidence:[path],
          slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage===kind),short)
      assert.equal(probes.includes('gemini'),short)
      assert.equal(calls.length,0)
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      const route=events.find(event=>event.type==='remediation_route').data
      assert.equal(route.reason,short?'verified_internal_indentation':'full_reconciliation')
      const expected=short?['remediate','quality','review',kind]:['remediate','simplify','documentation-check','quality']
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),expected)
      assert.equal(calls.some(request=>request.project.provider==='gemini'),short)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
    })
  }

  for(const deletion of [false,true]){
    test(`${name} uses planned tests only when the untracked correction can disappear (deletion ${deletion})`,async t=>{
      const probes=[],results=[],path='new.txt',later='later.test.js'
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{implementation:[path,later],other:false})
      const task=read()
      const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
      const plan=approvedRecoveryPlan(task,{implementation:[path,later],instructionDigest:frozen.digest,
        deletionPaths:deletion?[path]:[]})
      const finding={...reviewRequiringDecision('Correct the new file','new-file').findings[0],repairPaths:[path]}
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('quality'),project,plan,
        snapshotId:frozen.id,nativeHookCheckpoint:null,workspaceValidation:undefined,splitPolicy:false,
        testBeforeReview:true,lintBeforeReview:false,remediationRounds:1,selectedFindings:[finding],
        findingBatches:[{stage:'remediate',paths:[path],findings:[finding]}],documentation:plan.documentation,
        reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]},
        limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:1,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(workspaceDigest(before.cwd),before.baseline)
      assert.equal(git(before.cwd,['ls-files','--others','--exclude-standard','-z']),path+'\0')
      assert.deepEqual(previewFocusedTests(before).paths,[])
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      const clean={summary:'Synthetic correction',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const change={path,baseSha256:digest('reviewed'),...(deletion?{deleteFile:true}:
        {edits:[{search:'reviewed',replacement:'corrected',startLine:null}]})}
      results.push({...clean,paths:[path],proposals:[{title:'Correct the new file',reason:'Resolve the finding',changes:[change]}]},
        {...clean},{...clean,documentation:plan.documentation},{...clean})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage==='test-triage'),deletion)
      assert.equal(probes.includes('gemini'),deletion)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic fallback failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.deepEqual(previewFocusedTests(finished).paths,deletion?[later]:[])
      assert.deepEqual(triage,deletion?['gemini']:[])
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
        ['remediate','simplify','documentation-check','quality'])
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
    })
  }

  for(const [path,remaining,expected] of [['file.txt',4,false],['file.txt',6,true],['fixture.test.js',4,true]]){
    test(`${name} binds the active ${path} correction to the reachable split analysis with ${remaining} attempts`,async t=>{
      const probes=[],results=[]
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{implementation:[path],other:false})
      const task=read()
      const kind='feature-split-prs'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      const project={...task.project,providerPolicy:{provider:'codex',stages:{[kind]:'gemini'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const plan=approvedRecoveryPlan(task,{implementation:[path],instructionDigest:frozen.digest})
      const finding={...reviewRequiringDecision('Correct the fixture','active-route').findings[0],repairPaths:[path]}
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('review'),project,plan,
        snapshotId:frozen.id,nativeHookCheckpoint:null,splitPolicy:true,remediationRounds:1,
        selectedFindings:[finding],findingBatches:[{stage:'remediate',paths:[path],findings:[finding]}],
        reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]},documentation:plan.documentation,
        limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.equal(workspaceDigest(before.cwd),before.baseline)
      assert.deepEqual(before.findingBatches[0].paths,[path])
      const output=patch=>({summary:'Synthetic evidence',paths:[],questions:[],findings:[],proposals:[],validationGaps:[],...patch})
      results.push(output({paths:[path],proposals:[{title:'Correct fixture',reason:'Resolve finding',changes:[{path,
        baseSha256:digest(Buffer.from('reviewed')),edits:[{search:'reviewed',replacement:'corrected',startLine:null}]}]}]}))
      if(path==='file.txt')results.push(output({}),output({documentation:plan.documentation}))
      results.push(output({}),output({splitAssessment:{recommended:true,reason:'Synthetic split',evidence:[path]}}),
        output({featureAnalysis:{decision:'keep_together',reason:'Fixture remains cohesive',baseRole:'Fixture',evidence:[path],
          slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}}))
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage===kind),expected)
      assert.equal(probes.includes('gemini'),expected)
      assert.equal(calls.length,0)
      await runQueuedRecovery(app)
      const finished=read()
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      const events=app.store.events(activity.id)
      const dispatched=events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage)
      const route=['remediate',...(path==='file.txt'?['simplify','documentation-check']:[]),'quality','review',kind]
      assert.deepEqual(dispatched,route.slice(0,remaining))
      assert.equal(calls.some(request=>request.project.provider==='gemini'),expected)
      assert.equal(events.filter(event=>event.type==='remediation_route').length,1)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
    })
  }
}

test('verified hook resume dispatches the confirmed scheduled and conditional models through human handoff',async t=>{
  const results=[]
  const {app,read,save,call,activity,configured,ui,requests,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  save({status:'running'})
  await app.command('task.model',{id,activityModel:{model:'gpt-scheduled',reasoning:'low',serviceTier:'default'}})
  save({status:'failed'})
  const output=overrides=>({summary:'Synthetic recovery evidence',paths:[],questions:[],proposals:[],findings:[],validationGaps:[],...overrides})
  results.push(
    output({findings:[{title:'Correct the reviewed fixture',rootCauseKey:'fixture-correction',severity:'required',
      remediationSkill:'repo-execute',repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Apply the approved correction'}]}),
    output({paths:['file.txt'],proposals:[{title:'Correct fixture',reason:'Resolve the selected finding',
      changes:[{path:'file.txt',baseSha256:digest(Buffer.from('reviewed')),edits:[{search:'reviewed',replacement:'corrected',startLine:null}]}]}]}),
    output({}),
    output({paths:['guide.md'],documentation:configured.plan.documentation}),
    output({paths:['guide.md'],proposals:[{title:'Document correction',reason:'Reconcile the changed baseline',changes:[{path:'guide.md',content:'Corrected fixture behavior.'}]}]}),
    output({}),output({}),
    output({paths:['file.txt'],understanding:{objective:'Recover the fixture',changes:'Correct file.txt',decisions:'Use the approved scope',
      flow:'Review and reconcile',troubleshooting:'Inspect the checkpoint',validation:'Synthetic evidence',risks:'Fixture only',questions:'No open questions'}})
  )
  let preview,dialogs=0
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
  const response=await call('resume',activity)
  assert.deepEqual(response,{id,started:true,next:'factory_progress'})
  assert.equal(dialogs,1)
  assert.equal(requests.filter(command=>command==='task.start').length,1)
  assert(!requests.includes('task.stop'))
  assert.equal(read().status,'queued')
  assert.deepEqual(read().nativeHookCheckpoint,configured.nativeHookCheckpoint)
  assert.equal(preview.selection.scheduledModel.model,'gpt-scheduled')
  assert.equal(calls.length,0)
  await runQueuedRecovery(app)
  const finished=read()
  assert.equal(finished.status,'ready_for_manual_review',finished.error || finished.automaticHold)
  assert.equal(finished.nativeHookCheckpoint,undefined)
  assert.equal(finished.remediationRounds,1)
  assert.equal(finished.finalDigest,workspaceDigest(finished.cwd))
  assert.notEqual(finished.finalDigest,configured.baseline)
  assert.equal(readFileSync(join(finished.cwd,'file.txt'),'utf8'),'corrected')
  assert.equal(readFileSync(join(finished.cwd,'guide.md'),'utf8'),'Corrected fixture behavior.')
  assert.equal(results.length,0)
  const expected=['review','remediate','simplify','documentation-check','documentation','quality','review','understanding']
  const events=app.store.events(id).filter(event=>event.type==='runtime_selected')
  assert.deepEqual(events.map(event=>event.data.stage),expected)
  assert.equal(calls.length,expected.length)
  assert.equal(new Set(events.map(event=>event.data.attemptId)).size,expected.length)
  for(const [index,stage] of expected.entries()){
    const selected=preview.selection.stages.find(row=>row.stage===stage)
    assert(selected,stage)
    assert.equal(events[index].data.provider,selected.provider,stage)
    assert.equal(events[index].data.model,selected.model,stage)
    assert.equal(calls[index].project.provider,selected.provider,stage)
    assert.equal(calls[index].project.model,selected.model,stage)
  }
  assert.equal(events[0].data.model,'gpt-scheduled')
  assert.equal(events[1].data.provider,'gemini')
  assert.equal(events[4].data.provider,'claude')
  const inspection=await app.command('task.inspect',{id})
  const report=await app.command('task.report',{id})
  assert.equal(inspection.scheduledModel,undefined)
  assert.equal(app.workflows.scheduledModel(id),null)
  assert.equal(inspection.reviewStatus.baseline,finished.finalDigest)
  assert.equal(inspection.mergeValidation.baseline,finished.finalDigest)
  assert.deepEqual(report.reviewStatus,inspection.reviewStatus)
  assert.deepEqual(report.mergeValidation,inspection.mergeValidation)
  assert.equal((await call('diagnose',activity)).next,'review_locally')
  assert.deepEqual(await call('resume',activity).then(()=>false,error=>error.code),'unavailable')
  assert.equal(calls.length,expected.length)
})
