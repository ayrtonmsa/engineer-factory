import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {makeSut} from './parity-fixture.mjs'
import {Model,intentSchema} from '../src/model.mjs'
import {installFixtureCli} from './native-cli-fixture.mjs'
import {resetClaudeAllowanceCache} from '../factory/pilot.mjs'
import {digest,git,workspaceDigest,writeJson} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {previewFocusedTests,runFocusedTests} from '../src/focused-tests.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {taskFromPrompt,assertBlockedBeforeDispatch,reviewRequiringDecision,failingFocusedTestRunner,runQueuedRecovery,recoveryFixture,displayedExecution,operations,lintRecoveryFixture,postExecuteTriageFixture,approvedRecoveryPlan} from './assistant-fixture.mjs'

for(const phase of ['stable','suite','adapter','passed','triaged','untriaged','incompatible'])
for(const queued of ['passed','untriaged'].includes(phase)?[false,true]:[false])
for(const completed of queued?[false,true]:[false])
for(const interruption of completed?['','stop','model']:['']){
  test('protected test evidence follows the current report and installation: '+phase+(queued?' while queued':'')+
    (completed?' after confirming a completed replacement':'')+(interruption?' then '+interruption:''),async t=>{
    const unavailable=new Set()
    const {app,activity,read,save,call,ui,probes,results,calls}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),id=activity.id
    const replacement=['passed','triaged','untriaged','incompatible'].includes(phase)
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    const registered=app.store.get('projects',activity.projectId)
    app.store.put('projects',{...registered,testRecipes:project.testRecipes,testRecipesDigest:project.testRecipesDigest})
    const dependencies=app.workflows.workspaceDependencies
    const resolve=dependencies.context.bind(dependencies)
    let version=1,runs=0,preparations=0,sends=0,manual=false
    dependencies.focusedSandboxProbe=async()=>true
    dependencies.context=(current,...args)=>{
      const context=resolve(current,...args)
      return {...context,identity:digest([context.identity,version]),tools:{...context.tools,
        isolated:{status:'ready',reason:'binary_resolved',command:'node'}}}
    }
    save({...operations.resume.patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),lintBeforeReview:false,testBeforeReview:!replacement,splitPolicy:false,
      limits:{...task.limits,maxAttempts:task.attempts+1,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const initial=await app.command('task.validation-check',{id})
    assert.equal(initial.checks.isolated.status,'ready')
    assert.equal(initial.baseline,task.baseline)
    assert.deepEqual(previewFocusedTests(read(),'isolated',dependencies.context(read())).paths,['file.txt'])
    assert.equal(read().plan.approval.digest,read().plan.digest)
    const model=app.workflows.model.run.bind(app.workflows.model)
    app.workflows.model.run=async input=>{
      if(!input.evidence?.testTriage)return model(input)
      assert.equal(input.project.provider,'gemini')
      if(!manual){
        if(queued)assert.match(input.prompt,/queued replacement failure/)
        preparations++
        await Promise.resolve()
        if(phase==='adapter' && preparations===1)version++
        input.localAttempt.beforeSend()
      }
      sends++
      return {result:{summary:'Synthetic current failure',failures:[]}}
    }
    app.workflows.focusedTestRunner=async()=>{
      runs++
      if(phase==='suite' && runs===1)version++
      if(manual && ((completed && runs===2) || ['passed','incompatible'].includes(phase)))return {exitCode:0,durationMs:1,stdout:'',stderr:''}
      if(manual && queued)return {...await failingFocusedTestRunner(),stdout:'AssertionError: queued replacement failure'}
      return failingFocusedTestRunner()
    }
    results.push({summary:'Synthetic review',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call('resume',activity)
    assert.equal(selection.stages.some(row=>row.stage==='test-triage'),!replacement)
    if(replacement)save({testBeforeReview:true})
    await runQueuedRecovery(app)
    const reservations=()=>app.store.events(id).filter(event=>event.type==='runtime_selected')
    assert.equal(runs,1)
    if(phase!=='stable'){
      const blocked=read()
      assert.equal(blocked.status,'blocked',blocked.error)
      assert.equal(blocked.stage,'quality')
      assert.equal(blocked.attempts,task.attempts)
      assert.equal(blocked.pendingTriage.attemptReportId,blocked.testEvidence.attemptReportId)
      assert.equal(reservations().length,0)
      assert.equal(sends,0)
      assert.equal(preparations,Number(phase==='adapter'))
      const old=await app.command('task.test-report',{id,attemptReportId:blocked.pendingTriage.attemptReportId})
      assert.equal(digest(old),blocked.pendingTriage.reportDigest)
      assert.equal(old.triageMeta,null)
      assert.equal(old.triage,null)
      assert(!JSON.stringify(blocked.testEvidence).includes('synthetic failure'))
      const input={...activity,reviewDelegation:true}
      app.workflows.concurrency=0
      probes.length=0
      if(!replacement){
        assert.equal(version,2)
        assert.equal(workspaceDigest(task.cwd),blocked.baseline)
        assert(app.store.events(id).some(event=>event.type==='blocked' && event.data.reason==='test_validation_changed'))
        await assert.rejects(app.command('task.start-preview',input),/Workspace validation changed/)
        assert.deepEqual(probes,[])
        assert.deepEqual(read(),blocked)
        version=1
      }else{
        const stale=await app.command('task.start-preview',input)
        assert.equal(stale.selection.reconfirmation.attemptReportId,old.attemptReportId)
        let confirmed=old
        if(completed){
          manual=true
          const preview=await app.command('task.tests.preview',{id,mode:'isolated'})
          const passed=await app.command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:false})
          manual=false
          assert.equal(passed.status,'passed')
          assert.notEqual(passed.attemptReportId,old.attemptReportId)
          confirmed=await app.command('task.test-report',{id,attemptReportId:passed.attemptReportId})
          assert.equal(read().pendingTriage,undefined)
          assert.equal(read().pendingRecipient.attemptReportId,confirmed.attemptReportId)
          assert.equal(read().pendingRecipient.reportDigest,digest(confirmed))
          assert.equal(runs,2)
          assert.equal(sends,0)
          assert.equal(reservations().length,0)
          probes.length=0
        }
        if(queued){
          await call('resume',activity)
          assert.equal(read().status,'queued')
          assert.equal(selection.reconfirmation.attemptReportId,confirmed.attemptReportId)
          if(completed){
            assert.equal(selection.reconfirmation.stage,'quality')
            assert.equal(selection.reconfirmation.reason,'test_result_replaced')
            assert.equal(read().pendingRecipient,undefined)
            const recipient=read().subscriptionRecipients.find(item=>item.stage==='quality')
            assert.equal(recipient.attemptReportId,confirmed.attemptReportId)
            assert.equal(recipient.reportDigest,digest(confirmed))
            assert.equal(recipient.baseline,task.baseline)
            assert(!probes.includes('gemini'))
          }else{
            assert.equal(read().pendingTriage.reportDigest,digest(old))
            assert.equal(read().subscriptionRecipients.find(item=>item.stage==='test-triage').reportDigest,digest(old))
          }
          assert.equal(app.workflows.active.has(id),false)
          assert.equal(reservations().length,0)
          if(interruption){
            const previous=read().subscriptionStartDigest
            if(interruption==='stop'){
              await app.command('task.stop',{id})
              assert.equal(read().status,'interrupted')
            }else{
              await app.command('task.model',{id,activityModel:{model:'gpt-reconfirmed'}})
              await runQueuedRecovery(app)
              app.workflows.concurrency=0
              assert.equal(read().status,'blocked')
              assert(app.store.events(id).some(event=>event.data?.reason==='activity_model_changed'))
            }
            const interrupted=read()
            assert.equal(interrupted.pendingRecipient,undefined)
            assert.equal(interrupted.pendingTriage,undefined)
            assert.equal(interrupted.testEvidence.attemptReportId,confirmed.attemptReportId)
            assert.equal(interrupted.attempts,task.attempts)
            assert.equal(reservations().length,0)
            assert.equal(runs,2)
            probes.length=0
            await assert.rejects(app.command('task.start',{id}),/pending work/)
            const fresh=await app.command('task.start-preview',input)
            assert.deepEqual(fresh.selection.reconfirmation,{stage:'quality',provider:'codex',
              reason:'test_result_replaced',attemptReportId:confirmed.attemptReportId})
            assert(!probes.includes('gemini'))
            assert.deepEqual(read(),interrupted)
            const approve=ui.confirm
            ui.confirm=()=>false
            await assert.rejects(call('resume',activity),Closed)
            assert.deepEqual(read(),interrupted)
            ui.confirm=approve
            await call('resume',activity)
            const retry=read()
            assert.equal(retry.status,'queued')
            assert.notEqual(retry.subscriptionStartDigest,previous)
            assert.equal(selection.reconfirmation.attemptReportId,confirmed.attemptReportId)
            assert.equal(retry.subscriptionRecipients.find(item=>item.stage==='quality').reportDigest,digest(confirmed))
            assert.equal(runs,2)
            assert.equal(sends,0)
            assert.equal(calls.length,0)
            assert.equal(reservations().length,0)
          }
        }
        manual=true
        const preview=await app.command('task.tests.preview',{id,mode:'isolated'})
        const latest=await app.command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:phase==='triaged'})
        manual=false
        assert.notEqual(latest.attemptReportId,old.attemptReportId)
        assert.equal(read().testEvidence.attemptReportId,latest.attemptReportId)
        assert.equal(read().testEvidence.validationIdentity,latest.validationIdentity)
        assert.equal(latest.status,['passed','incompatible'].includes(phase)?'passed':'failed')
        assert.equal(Boolean(latest.triage),phase==='triaged')
        assert.equal(sends,Number(phase==='triaged'))
        assert.equal(runs,completed?3:2)
        assert.notEqual(latest.attemptReportId,confirmed.attemptReportId)
        assert.equal(reservations().length,0)
        assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
        assert.equal((await app.command('task.test-report',{id})).attemptReportId,latest.attemptReportId)
        assert.equal(read().pendingTriage?.attemptReportId,phase==='untriaged'?latest.attemptReportId:undefined)
        assert(!JSON.stringify(read().testEvidence).includes('synthetic failure'))
        if(queued){
          const replacementReport=await app.command('task.test-report',{id,attemptReportId:latest.attemptReportId})
          assert.equal(read().status,'queued')
          if(phase==='untriaged')assert.match(replacementReport.stdout,/queued replacement failure/)
          assert(!JSON.stringify(read().testEvidence).includes('queued replacement failure'))
          probes.length=0
          await runQueuedRecovery(app)
          app.workflows.concurrency=0
          const held=read()
          assert.equal(held.status,'blocked',held.error)
          assert.equal(held.stage,'quality')
          assert.equal(held.attempts,task.attempts)
          assert.equal((held.pendingTriage || held.pendingRecipient).attemptReportId,latest.attemptReportId)
          assert.equal((held.pendingTriage || held.pendingRecipient).reportDigest,digest(replacementReport))
          assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
          if(completed){
            assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:confirmed.attemptReportId}),confirmed)
            assert.equal(held.testEvidence.attemptReportId,latest.attemptReportId)
            assert.equal(held.testEvidence.excerpt,undefined)
            assert.equal(held.subscriptionRecipients.find(item=>item.stage==='quality').reportDigest,digest(confirmed))
          }
          assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:latest.attemptReportId}),replacementReport)
          assert.equal(app.store.events(id).filter(event=>event.type==='blocked' && event.data.reason==='test_result_replaced').length,1)
          assert(!app.store.events(id).some(event=>event.type==='focused_test_triage_started'))
          assert.deepEqual(probes,[])
          assert.equal(preparations,0)
          assert.equal(sends,0)
          assert.equal(runs,completed?3:2)
          assert.equal(reservations().length,0)
          assert.equal(calls.length,0)
        }
        probes.length=0
        await assert.rejects(app.command('task.start',{...input,startDigest:stale.startDigest}),/selection changed/)
        await assert.rejects(app.command('task.start',{id}),/pending work/)
        assert.deepEqual(probes,[])
        if(phase==='incompatible'){
          version++
          await assert.rejects(app.command('task.start-preview',input),/Workspace validation changed/)
          assert.deepEqual(probes,[])
          assert.equal(reservations().length,0)
          version=1
        }
        if(phase!=='untriaged')unavailable.add('gemini')
      }
      await call('resume',activity)
      const needsTriage=!replacement || phase==='untriaged'
      assert.equal(selection.reconfirmation.stage,needsTriage?'test-triage':'quality')
      assert.equal(selection.reconfirmation.attemptReportId,read().testEvidence.attemptReportId)
      assert.equal(probes.includes('gemini'),needsTriage)
      await runQueuedRecovery(app)
      if(replacement)assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
    }
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error)
    assert.equal(finished.attempts,task.attempts+1)
    assert.equal(finished.pendingTriage,undefined)
    assert.equal(finished.pendingRecipient,undefined)
    assert.equal(runs,completed?3:replacement?2:1)
    assert.equal(sends,Number(!['passed','incompatible'].includes(phase)))
    assert.deepEqual(reservations().map(event=>event.data.stage),['quality'])
    assert.equal(calls.length,1)
    if(queued){
      const {testEvidence}=taskFromPrompt(calls[0])
      assert.equal(testEvidence.attemptReportId,selection.reconfirmation.attemptReportId)
      assert.equal(testEvidence.excerpt,undefined)
      assert(!finished.subscriptionRecipients.some(item=>item.stage==='quality' && item.attemptReportId))
    }
    assert.equal(app.store.events(id).filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,1)
  })
}

for(const local of [false,true])for(const phase of ['stable','routing','adapter']){
  test(`protected ${local?'dialog':'direct'} start verifies the checkout at ${phase}`,async t=>{
    const dialogs=[]
    const results=[reviewRequiringDecision('Synthetic Quality','local-checkout')]
    const {app,task,calls}=makeSut(t,results,async()=>({status:'ready',version:'fixture'}),
      local?async({mode})=>{dialogs.push(mode);return 'send'}:undefined)
    const {id,projectId,cwd}=task
    const read=()=>app.store.get('tasks',id)
    app.workflows.concurrency=0
    assert.equal((await app.command('task.validation-check',{id})).status,'checked')
    writeFileSync(join(cwd,'file.txt'),'approved content')
    const baseline=workspaceDigest(cwd)
    const current={...read(),baseline,status:'interrupted',stage:'quality',stageIndex:task.stages.indexOf('quality'),
      testBeforeReview:false,lintBeforeReview:false,splitPolicy:false,autoConduct:false}
    current.plan=approvedRecoveryPlan(current)
    app.store.put('tasks',current)
    assert.equal(read().plan.approval.digest,read().plan.digest)
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(git(cwd,['diff','--name-only',task.baseSha,'--']),'file.txt')
    const input={id,projectId,reviewDelegation:true}
    const preview=await app.command('task.start-preview',input)
    assert.equal(preview.selection.baseline,baseline)
    assert.deepEqual(preview.blocked,[])
    const {startDigest}=preview
    if(local)assert.deepEqual(await app.command('task.local-start',{id,projectId,startDigest}),{started:true,id})
    else await app.command('task.start',{...input,startDigest})
    assert.deepEqual(dialogs,local?['ordinary']:[])
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.subscriptionStartDigest,startDigest)
    assert.equal(queued.subscriptionGrantDigest,undefined)
    const daily=(await app.command('settings.daily-preview')).current.used
    let edits=0,prepared=0,sent=0
    const change=()=>{
      edits++
      writeFileSync(join(cwd,'file.txt'),'replacement content')
      assert.equal(git(cwd,['diff','--name-only',task.baseSha,'--']),'file.txt')
      assert.notEqual(workspaceDigest(cwd),baseline)
    }
    const decisions=app.workflows.decisions
    const route=decisions.route.bind(decisions)
    decisions.route=async(...args)=>{
      const result=await route(...args)
      if(phase==='routing')change()
      return result
    }
    const run=app.workflows.model.run.bind(app.workflows.model)
    app.workflows.model.run=async input=>{
      prepared++
      assert.equal(typeof input.localAttempt?.beforeSend,'function')
      await Promise.resolve()
      if(phase==='adapter')change()
      input.localAttempt.beforeSend()
      sent++
      return run(input)
    }
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(id)
    const reserved=Number(phase!=='routing')
    assert.equal(edits,Number(phase!=='stable'))
    assert.equal(prepared,reserved)
    assert.equal(sent,Number(phase==='stable'))
    assert.equal(calls.length,sent)
    assert.equal(events.filter(event=>event.type==='runtime_selected').length,reserved)
    assert.equal(finished.attempts,queued.attempts+reserved)
    assert.equal((await app.command('settings.daily-preview')).current.used,daily+reserved)
    assert.equal(finished.baseline,baseline)
    assert.equal(finished.status,phase==='stable'?'awaiting_findings_decision':'blocked',finished.error)
    if(phase!=='stable')assert(events.some(event=>event.type==='blocked' && event.data.reason==='administrative_access_changed'))
  })
}

for(const provider of ['gemini','claude'])for(const stage of ['quality','test-triage']){
  test(provider+' rechecks administrative access after native readiness for '+stage,async t=>{
    const {app,root,activity,read,save,call,ctx,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{[stage]:provider}}}
    save({...operations.resume.patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:stage==='test-triage'})
    app.workflows.focusedTestRunner=failingFocusedTestRunner
    await call('resume',activity)
    assert.equal(read().status,'queued')
    const record=installFixtureCli(t,provider,root)
    resetClaudeAllowanceCache()
    t.after(resetClaudeAllowanceCache)
    t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(provider,'claude')
      assert.equal(url,'https://api.anthropic.com/api/oauth/usage')
      return Response.json({extra_usage:{is_enabled:false}})
    })
    const native=new Model(app.store.root,{prepareCodex(){assert.fail('Unexpected Codex dispatch')}})
    let prepared=0
    app.workflows.model.run=async input=>{
      assert.equal(input.project.provider,provider)
      assert.equal(Boolean(input.evidence?.testTriage),stage==='test-triage')
      assert.equal(typeof input.localAttempt?.beforeSend,'function')
      prepared++
      // Model.run enters the asynchronous native readiness probe before returning.
      const pending=native.run({...input,prompt:'Synthetic prompt',schema:intentSchema,agentHooks:undefined})
      writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
      return pending
    }
    await runQueuedRecovery(app)
    assert.equal(prepared,1)
    assert.equal(read().status,'blocked',read().error)
    if(stage==='test-triage'){
      const blocked=read()
      assert.equal(blocked.pendingTriage.attemptReportId,blocked.testEvidence.attemptReportId)
      const report=app.store.get('test-reports',blocked.pendingTriage.attemptReportId)
      assert.equal(report.triage,null)
      assert.equal(report.triageMeta,null)
      assert.equal(digest(report),blocked.pendingTriage.reportDigest)
    }
    const events=app.store.events(activity.id)
    assert.equal(events.filter(event=>event.type==='runtime_selected').length,Number(stage==='quality'))
    assert.equal(events.filter(event=>event.type==='blocked' && event.data.reason==='administrative_access_changed').length,1)
    assert.equal(calls.length,0)
    const nativeCalls=()=>readFileSync(record,'utf8').trim().split('\n').map(line=>JSON.parse(line))
    assert(nativeCalls().some(args=>args.includes('--version')))
    assert(nativeCalls().every(args=>args.includes('--version') || args.includes('status') || args.includes('usage')))
    const request={project:{provider},prompt:'Synthetic prompt',schema:intentSchema}
    let checked=0
    const accepted=await native.run({...request,localAttempt:{beforeSend:()=>{checked++}}})
    assert.equal(checked,1)
    assert.equal(accepted.result.message,'Synthetic answer')
    assert.equal((await native.run(request)).result.message,'Synthetic answer')
    const controller=new AbortController()
    const aborted=native.run({...request,signal:controller.signal,localAttempt:{beforeSend:()=>{checked++}}})
    controller.abort()
    await assert.rejects(aborted)
    assert.equal(checked,1)
    assert.equal(nativeCalls().filter(args=>!args.includes('--version') && !args.includes('status') && !args.includes('usage')).length,2)
  })
}

for(const revoke of [false,true])test('administrative review batch preserves each protected start, revoke='+revoke,async t=>{
  const {app,ctx,call,activity,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
  const {projectId}=activity
  const urls=[1,2].map(number=>'https://github.com/example/fixture/pull/'+number)
  const send=ctx.command,previews=new Map(),starts=[]
  ctx.command=async(name,input)=>{
    if(name==='source.import')return {id:input.links[0],items:[{}],errors:[]}
    if(name==='git.prepare-imported-pr')return {id:input.url,headSha:'synthetic',digest:'snapshot'}
    if(name==='factory.match-pr')return null
    if(name==='task.create'){
      // Keep the application creation and start boundaries, replacing only remote PR preparation.
      const {profile,goal,provider,limits,limitSelection}=input
      return send(name,{projectId,profile,goal,provider,limits,limitSelection})
    }
    if(name==='task.start-preview' || name==='task.start'){
      assert.equal(input.assistantClient,ctx.client)
      assert.equal(input.projectId,projectId)
      assert.equal(input.reviewDelegation,true)
      if(name==='task.start-preview'){
        const preview=await send(name,input)
        previews.set(input.id,preview.startDigest)
        return preview
      }
      assert.equal(input.startDigest,previews.get(input.id))
      const result=await send(name,input)
      starts.push(input.id)
      if(revoke)writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
      return result
    }
    return send(name,input)
  }
  const defaults={projectId,profile:'code-review',limits:{tokens:'unlimited'}}
  const packet=await app.command('settings.activity-preview',defaults)
  await app.command('settings.activity-apply',{...defaults,digest:packet.digest,confirm:true})
  const result=await call('review_batch',{projectId,urls,provider:'codex',goal:'Synthetic batch',...(revoke?{tokens:4000}:{})})
  assert.equal(previews.size,2)
  assert.deepEqual(starts,result.rows.slice(0,revoke?1:2).map(row=>row.id))
  assert.deepEqual(result.rows.map(row=>row.status),revoke?['started','check_activities']:['started','started'])
  for(const id of starts){
    const task=app.store.get('tasks',id)
    assert.equal(task.status,'queued')
    assert.equal(task.limits.tokens,revoke?4000:'unlimited')
    assert.equal(task.subscriptionStartDigest,previews.get(id))
    assert.equal(task.subscriptionGrantDigest,digest([ctx.client,projectId]))
  }
  if(revoke){
    await runQueuedRecovery(app)
    assert.equal(app.store.get('tasks',starts[0]).status,'blocked')
    assert.equal(app.store.get('tasks',result.rows[1].id).status,'draft')
  }
  assert.equal(calls.length,0)
})

for(const name of ['resume','answer'])test(name+' includes conditional test triage in the displayed execution and availability checks',async t=>{
  let unavailable=true
  const probes=[]
  const {app,call,activity,save,read,ui,requests}=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const task=read()
  const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
  const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
  const patch={...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),testBeforeReview:true,
    plan:{digest:'fixture',paths:['file.txt']},project}
  assert(patch.stageIndex>=0)
  assert.equal(task.limits.maxCallsPerProvider,undefined)
  save(patch)
  const input={...activity,...operations[name].fields}
  let dialogs=0,selection
  ui.confirm=(_,packet)=>{dialogs++;selection=displayedExecution(packet).selection;return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert(probes.includes('gemini') && probes.includes('codex'))
  assert.equal(dialogs,0)
  unavailable=false
  await assert.rejects(call(name,input),Closed)
  const triage=selection.stages.find(row=>row.stage==='test-triage')
  assert.equal(triage.provider,'gemini')
  assert.equal(triage.conditional,true)
  assert.equal(selection.stages.filter(row=>row.stage==='test-triage').length,1)
  const focused=previewFocusedTests(read())
  assert(focused.paths.includes('file.txt'))
  const recipients=[]
  const triageResult={summary:'Synthetic assertion',failures:[]}
  const outcome=await runFocusedTests(read(),{mode:'isolated',digest:focused.digest,runTriage:true},{
    runner:async()=>({exitCode:1,durationMs:1,stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}),
    model:{async run({project}){recipients.push(project.provider);return {result:triageResult}}}
  })
  assert.equal(outcome.status,'failed')
  assert.deepEqual(recipients,[triage.provider])
  assert.deepEqual(outcome.triage,triageResult)
  assert.equal(outcome.triageMeta.requestedRuntime.provider,triage.provider)
  assert.equal(outcome.triageMeta.requestedRuntime.model,triage.model)
  const previewInput={...activity,reviewDelegation:true,...(name==='answer' && {recoveryAction:'task.answer'})}
  const previous=await app.command('task.start-preview',previewInput)
  const changed={...project,providerPolicy:{provider:'codex',stages:{'test-triage':'claude'}}}
  ui.confirm=()=>{save({project:changed});return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  const fresh=await app.command('task.start-preview',previewInput)
  assert.notEqual(fresh.startDigest,previous.startDigest)
  assert.equal(fresh.selection.stages.find(row=>row.stage==='test-triage').provider,'claude')
  save({project:{...project,providerPolicy:{provider:'codex',stages:{'test-triage':'openai-compatible'}}}})
  const diagnosis=await call('diagnose',activity)
  assert.equal(diagnosis.next,'review_test_triage_provider_locally')
  assert(!diagnosis.eligible.includes('factory_'+name))
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert(!probes.includes('openai-compatible'))
  assert(!requests.includes(operations[name].command))
  const withoutTriage=async()=>{
    probes.length=0
    const preview=await app.command('task.start-preview',previewInput)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    assert(!probes.includes('gemini'))
  }
  save({project:{...project,testRecipes:{}}})
  await withoutTriage()
  save({project,limits:{...task.limits,maxCallsPerProvider:3}})
  await withoutTriage()
  save({limits:task.limits,testEvidence:{baseline:task.baseline,validationIdentity:task.workspaceValidation.identity}})
  const prepared=await app.command('task.start-preview',previewInput)
  assert(prepared.selection.stages.some(row=>row.stage==='test-triage' && row.conditional))
  const legacy=read()
  delete legacy.workspaceValidation
  app.store.put('tasks',legacy)
  await withoutTriage()
  save({testEvidence:{baseline:'stale'}})
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
})

for(const name of ['resume','answer']){
  test(name+' includes only eligible automatic lint repairs in the local decision',async t=>{
    const probes=[]
    const {app,activity,call,read,save,ui,requests,calls,enableRepair,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider)
      return {status:'ready'}
    })
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return false}
    const check=async expected=>{
      probes.length=0
      selection=undefined
      const before=read()
      await assert.rejects(call(name,input),Closed)
      assert.deepEqual(read(),before)
      const repairs=selection.stages.filter(row=>row.stage==='remediate')
      assert.equal(repairs.length,Number(expected))
      assert.equal(probes.includes('gemini'),expected)
      assert(probes.includes('codex'))
      assert.deepEqual(selection.stages.filter(row=>!row.conditional).map(row=>row.stage),before.stages.slice(before.stageIndex))
      if(expected){
        assert.equal(selection.stages[0].trigger,'eslint')
        assert.equal(repairs[0].conditional,true)
        assert.equal(repairs[0].provider,'gemini')
        assert.equal(repairs[0].model,'gemini-fixture')
        assert.equal(repairs[0].reasoning,'low')
        assert.equal(repairs[0].reason,'local-lint-repair')
        assert(!Object.hasOwn(repairs[0],'project'))
      }
    }
    await check(false)
    enableRepair()
    const configured=read()
    await check(true)
    for(const patch of [{risk:'red'},{attemptedLocalLint:true},{lintBeforeReview:false},
      {plan:{...configured.plan,approval:null}}]){
      app.store.put('tasks',{...configured,...patch})
      await check(false)
    }
    const lintEvidence={baseline:configured.baseline,validationIdentity:configured.workspaceValidation.identity}
    app.store.put('tasks',{...configured,lintEvidence})
    await check(true)
    const legacy=read()
    delete legacy.workspaceValidation
    app.store.put('tasks',legacy)
    await check(false)
    save({lintEvidence:{...lintEvidence,baseline:'stale'}})
    await check(true)
    assert(!requests.includes(operations[name].command))
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
  })

  test(name+' checks lint repair consent, provider availability and reservations before dispatch',async t=>{
    let unavailable=true
    const probes=[]
    const {app,activity,call,read,save,ui,requests,calls,enableRepair,input,previewInput,project}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider)
      return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
    })
    enableRepair()
    const configured=read()
    let dialogs=0
    ui.confirm=()=>{dialogs++;return true}
    await assert.rejects(call(name,input),error=>error.code==='subscription')
    assert(probes.includes('gemini') && probes.includes('codex'))
    assert.equal(dialogs,0)
    assert.deepEqual(read(),configured)
    unavailable=false
    save({project:{...project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}})
    const diagnosis=await call('diagnose',activity)
    assert.deepEqual(diagnosis.blockers,['lint_repair_provider'])
    assert.equal(diagnosis.next,'review_lint_repair_provider_locally')
    assert(!diagnosis.eligible.includes('factory_'+name))
    assert(!JSON.stringify(diagnosis).includes('fixture.js'))
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    await assert.rejects(app.command('task.start-preview',previewInput),/subscription/)
    assert(!probes.includes('openai-compatible'))
    assert.equal(dialogs,0)
    save({project})
    const previous=await app.command('task.start-preview',previewInput)
    ui.confirm=()=>{
      dialogs++
      save({project:{...project,providerPolicy:{provider:'codex',stages:{remediate:'claude'}}}})
      return true
    }
    await assert.rejects(call(name,input),error=>error.code==='changed')
    const fresh=await app.command('task.start-preview',previewInput)
    assert.notEqual(fresh.startDigest,previous.startDigest)
    assert.equal(fresh.selection.stages.find(row=>row.trigger==='eslint').provider,'claude')
    const stale=name==='resume'?{...activity,reviewDelegation:true,startDigest:previous.startDigest}:
      {...input,operatorTaskId:activity.id,operatorDigest:previous.selection.stateDigest,recoveryDigest:previous.startDigest}
    await assert.rejects(app.command(operations[name].command,stale),/changed/)
    save({project,attempts:1,limits:{...configured.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
    app.store.event(read(),'runtime_selected',{attemptId:'prior-lint-provider-call',stage:'execute',provider:'gemini'})
    const held=read()
    assert.equal((await call('diagnose',activity)).next,'factory_budget')
    await assert.rejects(call(name,input),error=>error.code==='budget')
    const blocked=await app.command('task.start-preview',previewInput)
    assert(blocked.blocked.some(row=>row.stage==='remediate' && row.provider==='gemini' && row.reason==='provider_calls'))
    assert.equal(dialogs,1)
    assert.deepEqual(read(),held)
    assert(!requests.includes(operations[name].command))
    assert.equal(calls.length,0)
    ui.confirm=()=>true
    await call('budget',{...activity,limits:{maxCallsPerProvider:2},note:'Allow the displayed repair provider'})
    assert.equal(read().status,held.status)
    let repair
    ui.confirm=(_,packet)=>{
      const preview=displayedExecution(packet)
      repair=preview.selection.stages.find(row=>row.trigger==='eslint')
      return true
    }
    await call(name,input)
    assert.equal(repair.provider,'gemini')
    assert.equal(read().status,'queued')
    assert.equal(requests.filter(command=>command===operations[name].command).length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    app.workflows.assessActivityLint=async task=>({changes:[],evidence:{baseline:task.baseline,status:'errors',
      paths:['fixture.js'],errors:1,warnings:0,onChangedLines:1,diagnostics:[{path:'fixture.js',line:1,column:1,
        severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}})
    await app.workflows.perform(read(),new AbortController())
    const scheduled=read()
    assert.equal(scheduled.stage,'remediate')
    assert.equal(scheduled.localLintRepair.returnStage,configured.stage)
    assert.equal(scheduled.attemptedLocalLint,true)
    assert.equal(calls.length,0)
    const reached=new Error('Synthetic repair dispatch reached')
    app.workflows.model.run=async input=>{calls.push(input);throw reached}
    await assert.rejects(app.workflows.perform(scheduled,new AbortController()),error=>error===reached)
    assert.equal(calls.length,1)
    for(const key of ['provider','model','reasoning'])assert.equal(calls[0].project[key],repair[key])
    const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
    assert.equal(reservations.length,2)
    assert.equal(reservations.at(-1).data.provider,repair.provider)
    assert.equal(reservations.at(-1).data.stage,'remediate')
  })
}

for(const name of ['resume','answer']){
  for(const stage of ['quality','test-triage'])test(name+' stops an unconfirmed '+stage+' recipient before dispatch',async t=>{
    const {app,activity,call,read,save,ui,calls}=await recoveryFixture(t)
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{}}}
    save({...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:false})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    const queued=read()
    assert.equal(queued.status,'queued')
    assert(selection.stages.some(row=>row.stage==='quality' && row.provider==='codex'))
    assert(!selection.stages.some(row=>row.stage==='test-triage' || row.provider==='gemini'))
    // Simulate an unexpected transition after confirmation, including an unlisted stage on the same provider.
    if(stage==='quality')save({project:{...project,providerPolicy:{provider:'codex',stages:{quality:'gemini'}}}})
    else save({testBeforeReview:true})
    app.workflows.focusedTestRunner=failingFocusedTestRunner
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked',read().error)
    assert.equal(read().attempts,queued.attempts)
    assert.equal(calls.length,0)
    assertBlockedBeforeDispatch(app,queued,'execution_recipient_changed')
  })

  test(name+' excludes impossible review recipients and includes newly eligible planned files',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,requests,calls,repository}=await recoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    writeFileSync(join(task.cwd,'guide.md'),'Only documentation changed.\n')
    writeJson(join(repository,'.codex/review-policy.json'),{version:1,lintRepairRules:['no-shadow']})
    const frozen=snapshot(task.project)
    app.store.put('snapshots',frozen)
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'\\.test\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{
      remediate:'openai-compatible','test-triage':'openai-compatible'}}}
    const baseline=workspaceDigest(task.cwd)
    const plan=approvedRecoveryPlan({...task,baseline},{other:true,implementation:['later.test.js']})
    save({...operations[name].patch,stage:'review',stageIndex:task.stages.indexOf('review'),baseline,
      project,plan,snapshotId:frozen.id,lintBeforeReview:true,testBeforeReview:true,
      autoConduct:false,delegateProposals:false,delegateLintFixes:true})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.deepEqual(previewFocusedTests(read()).paths,[])
    const input={...activity,...operations[name].fields}
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
    const before=read()
    assert.equal((await call('diagnose',activity)).next,'factory_'+name)
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='remediate' || row.stage==='test-triage'))
    assert(!probes.includes('openai-compatible'))
    assert.deepEqual(read(),before)
    const routed={...project,providerPolicy:{provider:'codex',stages:{remediate:'gemini','test-triage':'claude'}}}
    save({project:routed,limits:{...task.limits,maxCallsPerProvider:1}})
    app.store.event(read(),'runtime_selected',{attemptId:'unrelated-lint-slot',stage:'execute',provider:'gemini'})
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    assert(!probes.includes('gemini'))
    assert(!preview.selection.stages.some(row=>row.trigger==='eslint'))
    save({stage:'execute',stageIndex:task.stages.indexOf('execute'),limits:task.limits})
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    assert(preview.selection.stages.some(row=>row.trigger==='eslint' && row.provider==='gemini'))
    assert(preview.selection.stages.some(row=>row.stage==='test-triage' && row.provider==='claude'))
    assert(probes.includes('gemini') && probes.includes('claude'))
    assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,1)
  })

  test(name+' binds test triage after a delegated deterministic lint fix invalidates legacy evidence',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,requests,calls,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    delete task.workspaceValidation
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'fixture\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    const plan=approvedRecoveryPlan(task,{implementation:['fixture.js']})
    app.store.put('tasks',{...task,project,plan,testBeforeReview:true,testEvidence:{baseline:task.baseline,status:'passed'},
      delegateLintFixes:false,autoConduct:false,delegateProposals:false})
    assert.deepEqual(previewFocusedTests(read()).paths,['fixture.js'])
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    assert(!probes.includes('gemini'))
    save({delegateLintFixes:true,lintVerification:true})
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    save({lintVerification:false,project:{...project,providerPolicy:{provider:'codex',stages:{'test-triage':'openai-compatible'}}}})
    const before=read()
    assert.equal((await call('diagnose',activity)).next,'review_test_triage_provider_locally')
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,2)
    assert.deepEqual(read(),before)
    assert(!probes.includes('openai-compatible'))
    assert(!requests.includes(operations[name].command))
    save({project})
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    await call(name,input)
    const selected=preview.selection.stages.filter(row=>row.stage==='test-triage')
    assert.equal(selected.length,1)
    assert.equal(selected[0].provider,'gemini')
    assert.equal(selected[0].conditional,true)
    assert(!preview.selection.stages.some(row=>row.trigger==='eslint'))
    assert(probes.includes('gemini'))
    assert.equal(requests.filter(command=>command===operations[name].command).length,1)
    assert(!requests.includes('task.stop'))
    app.workflows.assessActivityLint=async current=>({
      evidence:{baseline:current.baseline,status:'passed',paths:['fixture.js'],errors:0,warnings:0,onChangedLines:0,diagnostics:[]},
      changes:current.lintVerification?[]:[{path:'fixture.js',content:'const fixture = 2\n'}]
    })
    await app.workflows.perform(read(),new AbortController())
    assert.equal(read().status,'awaiting_changes_approval')
    const proposalId=read().lintProposalId
    app.workflows.conduct(read())
    const fixed=read()
    assert.equal(fixed.status,'queued')
    assert.equal(fixed.lintVerification,true)
    assert.notEqual(fixed.baseline,task.baseline)
    assert.equal(fixed.testEvidence.baseline,task.baseline)
    assert.equal(app.store.get('proposals',proposalId).decision.actor,'delegated_lint')
    assert.equal(calls.length,0)
    let runs=0
    app.workflows.focusedTestRunner=async()=>{runs++;return {exitCode:1,durationMs:1,
      stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}}
    const reached=new Error('Synthetic review reached')
    app.workflows.model.run=async request=>{
      calls.push(request)
      if(request.evidence?.testTriage)return {result:{summary:'Synthetic failure',failures:[]}}
      throw reached
    }
    await assert.rejects(app.workflows.perform(fixed,new AbortController()),error=>error===reached)
    assert.equal(runs,1)
    assert.deepEqual(calls.map(request=>request.project.provider),[selected[0].provider,'codex'])
    assert.equal(read().testEvidence.baseline,fixed.baseline)
    assert.equal(read().testEvidence.triageMeta.requestedRuntime.provider,selected[0].provider)
    assert.equal(dialogs,3)
  })
}

for(const name of ['resume','answer'])test(name+' previews the effective correction and remaining provider groups',async t=>{
  let unavailable=true
  const probes=[]
  const {call,activity,save,read,ui,requests}=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const task=read()
  const patch={stage:'remediate',stageIndex:task.stages.indexOf('quality'),status:name==='answer'?'awaiting_answers':'interrupted',
    questions:name==='answer'?['Fixture correction question']:[],findingBatches:[{stage:'remediate'},{stage:'openapi'},{stage:'documentation'}],
    project:{...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',openapi:'claude'}}}}
  save(patch)
  const input={...activity,...operations[name].fields}
  let dialogs=0,selection
  ui.confirm=()=>{dialogs++;return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert.equal(dialogs,0)
  for(const provider of ['gemini','claude','codex'])assert(probes.includes(provider))
  unavailable=false
  ui.confirm=(_,packet)=>{
    dialogs++
    selection=displayedExecution(packet).selection
    save({stage:'openapi',findingBatches:patch.findingBatches.slice(1)})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(selection.stages.slice(0,3).map(({stage,provider})=>[stage,provider]),[['remediate','gemini'],['openapi','claude'],['documentation','codex']])
  assert(!requests.includes(operations[name].command))
  save(patch)
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(read().stage,'remediate')
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
  assert(!requests.includes('task.stop'))
})

for(const name of ['resume','answer'])test(name+' requires fresh predecessor integration before consent and dispatch',async t=>{
  let changeDuringProbe=false,predecessorPath
  const {app,call,activity,save,read,ui,requests,root}=await recoveryFixture(t,async()=>{
    if(changeDuringProbe)writeFileSync(predecessorPath,'Changed during availability check')
    return {status:'ready'}
  })
  const workspace=app.projects.workspace(activity.projectId,'HEAD')
  const predecessor=app.workflows.create({projectId:activity.projectId,workspaceId:workspace.id,profile:'feature',goal:'Private predecessor'})
  predecessorPath=join(workspace.path,'file.txt')
  assert.equal((await app.command('task.validation-check',{id:predecessor.id})).status,'checked')
  const pending=app.store.get('tasks',predecessor.id)
  assert.equal(pending.status,'draft')
  save({dependencies:[predecessor.id]})
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  async function blocked(){
    const before=read()
    const result=await call('diagnose',activity)
    assert.equal(result.next,'review_dependency_integration_locally')
    assert(result.blockers.includes('dependencies_pending'))
    for(const value of [predecessor.id,root,'Private predecessor'])assert(!JSON.stringify(result).includes(value))
    assert(!result.eligible.includes('factory_resume'))
    await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
    assert.equal(dialogs,0)
    assert.deepEqual(read(),before)
  }
  await blocked()
  app.store.put('tasks',{...pending,status:'ready_for_manual_review',finalDigest:pending.baseline})
  await blocked()
  await app.command('task.integrate',{id:activity.id,note:'Reviewed fixture integration'})
  assert.equal(read().integration.predecessors[predecessor.id],pending.baseline)
  save(structuredClone(operations[name].patch))
  const input={...activity,...operations[name].fields}
  assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
  const before=read()
  ui.confirm=()=>{dialogs++;writeFileSync(predecessorPath,'Changed during consent');return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(dialogs,1)
  assert.deepEqual(read(),before)
  assert(!requests.includes(operations[name].command))
  assert.equal((await call('diagnose',activity)).next,'review_dependency_integration_locally')
  writeFileSync(predecessorPath,'before')
  ui.confirm=()=>{changeDuringProbe=true;return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(read(),before)
  assert.equal(read().answers.length,before.answers.length)
  changeDuringProbe=false
  writeFileSync(predecessorPath,'before')
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert(!requests.includes('dependencies.approve') && !requests.includes('task.integrate'))
})

for(const reason of ['changed','unavailable'])test('PR feedback diagnosis distinguishes '+reason+' without exposing the snapshot',async t=>{
  const {app,call,activity,read,save,ui,requests,root}=await recoveryFixture(t)
  const task=read()
  save({stage:'execute',stageIndex:task.stages.indexOf('execute'),source:{items:[],feedback:{url:'https://example.invalid/private',digest:'private-selection'}}})
  let checks=0,dialogs=0
  app.workflows.checkPullFeedback=async()=>{checks++;if(reason==='changed')return false;throw Error('Private failure '+root)}
  assert.equal(await app.workflows.verifyFeedback(read(),new AbortController().signal),false)
  assert.equal(read().status,'blocked')
  assert.equal(app.store.events(activity.id).at(-1).data.reason,reason)
  app.store.event(read(),'desktop_notification_failed')
  const before=read()
  ui.confirm=()=>{dialogs++;return false}
  const result=await call('diagnose',activity)
  assert.deepEqual(result.blockers,['feedback_'+reason])
  assert.equal(result.next,reason==='changed'?'review_fresh_pr_snapshot_locally':'check_github_access_and_resume_locally')
  assert(!result.eligible.includes('factory_resume'))
  for(const value of [root,'private-selection','example.invalid',before.error])assert(!JSON.stringify(result).includes(value))
  await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
  assert.equal(dialogs,0)
  assert.equal(checks,1)
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start') && !requests.includes('task.stop'))
  app.workflows.save({...read(),status:'queued',error:null},'queued')
  app.workflows.save({...read(),status:'blocked',error:'Workspace validation needs attention.'},'workspace_validation_blocked')
  const latest=await call('diagnose',activity)
  assert.deepEqual(latest.blockers,['workspace_validation'])
  assert(latest.eligible.includes('factory_resume'))
})
