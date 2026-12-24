import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {digest,workspaceDigest,writeJson} from '../src/files.mjs'
import {previewFocusedTests} from '../src/focused-tests.mjs'
import {AssistantError} from '../factory/assistant-actions.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {createClient,revokeClient} from '../factory/client-setup.mjs'
import {assertBlockedBeforeDispatch,reviewRequiringDecision,runQueuedRecovery,recoveryFixture,recoveryWithPausedFinalProbe,displayedExecution,operations,postExecuteTriageFixture,postExecuteTriageProject,approvedRecoveryPlan,hookRecoveryFixture,pendingTransmission} from './assistant-fixture.mjs'

for(const mode of ['resume','answer','output']){
  for(const change of ['revoke','remove project','unchanged'])test(mode+' rechecks the originating grant during the final service probe: '+change,async t=>{
    const {app,activity,ctx,read,save,call,ui,requests,calls,root,entered,release,probes}=await recoveryWithPausedFinalProbe(t)
    const name=mode==='answer'?'answer':'resume'
    const command=mode==='output'?'task.resume-output':operations[name].command
    save(mode==='output'?pendingTransmission(read()):operations[name].patch)
    const before=read(),events=app.store.events(activity.id)
    const daily=(await app.command('settings.daily-preview')).current.used
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    const input={...activity,...operations[name].fields}
    const pending=call(name,input)
    try{
      await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final provider probe'))])
      assert.equal(preview.selection.assistantGrant,digest([ctx.client,activity.projectId]))
      assert.equal(dialogs,1)
      assert.deepEqual(read(),before)
      // Leave the in-process scope unchanged so only the service can stop this request.
      if(change==='revoke')revokeClient(app.store.root,ctx.client,{})
      if(change==='remove project')writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
    }finally{release.resolve()}
    if(change==='unchanged'){
      const receipt=await pending
      assert.equal(read().status,'queued')
      assert.equal(read().subscriptionStartDigest,preview.startDigest)
      assert.equal(receipt.id,activity.id)
      for(const value of [ctx.client,peer,root,before.goal])assert(!JSON.stringify(receipt).includes(value))
      assert.equal(app.store.events(activity.id).filter(event=>event.type===(mode==='answer'?'questions_answered':'queued')).length,1)
    }else{
      await assert.rejects(pending,error=>error instanceof AssistantError && error.code==='changed' && !error.message.includes(ctx.client))
      assert.deepEqual(read(),before)
      assert.deepEqual(app.store.events(activity.id),events)
    }
    assert.deepEqual(probes,['codex','codex'])
    assert.equal(requests.filter(item=>item===command).length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal((await app.command('settings.daily-preview')).current.used,daily)
    assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
  })
}

for(const status of ['draft','interrupted','blocked','failed']){
  test('administrative decision binds the originating client through '+status+' startup',async t=>{
    const {app,activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
    const original=read()
    save({status,stage:'quality',stageIndex:original.stages.indexOf('quality'),plan:approvedRecoveryPlan(original),
      workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:false,splitPolicy:false})
    const before=read()
    assert.equal(before.plan.approval.digest,before.plan.digest)
    assert.equal(before.baseline,workspaceDigest(before.cwd))
    const owner=ctx.client
    let displayed
    ui.confirm=(_,packet)=>{displayed=displayedExecution(packet);return false}
    await assert.rejects(call('decision',activity),Closed)
    assert.equal(displayed.selection.assistantGrant,digest([owner,activity.projectId]))
    assert.deepEqual(read(),before)
    assert(!requests.includes('task.start'))
    ui.confirm=(_,packet)=>{displayed=displayedExecution(packet);return true}
    assert.deepEqual(await call('decision',activity),{id:activity.id,acted:true})
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.subscriptionStartDigest,displayed.startDigest)
    assert.equal(queued.subscriptionGrantDigest,digest([owner,activity.projectId]))
    assert.equal(calls.length,0)
    const confirmExecution=ui.confirm
    let stopConfirmations=0
    ui.confirm=(_, {details})=>{
      stopConfirmations++
      assert.equal(details.id,activity.id)
      assert.equal(details.status,'queued')
      assert.equal(details.operatorDigest,digest(queued))
      return true
    }
    await call('decision',activity)
    ui.confirm=confirmExecution
    assert.equal(stopConfirmations,1)
    assert.equal(read().status,'interrupted')
    const interrupted=read()
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    ctx.client=peer
    await assert.rejects(call('decision',activity),error=>error instanceof AssistantError)
    assert.deepEqual(read(),interrupted)
    ctx.client=owner
    displayed=undefined
    await call('decision',activity)
    assert.equal(read().status,'queued')
    assert.equal(displayed.selection.status,'interrupted')
    assert.equal(displayed.selection.assistantGrant,digest([owner,activity.projectId]))
    assert.equal(read().subscriptionStartDigest,displayed.startDigest)
    writeJson(join(app.store.root,'clients',owner,'projects.json'),[])
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked')
    assert.equal(read().attempts,before.attempts)
    assert.equal(calls.length,0)
    assertBlockedBeforeDispatch(app,queued,'administrative_access_changed')
  })
}

for(const revokeAt of [null,'task.approve-plan','proposal.decide','findings.select']){
  test('administrative approvals '+(revokeAt?'reject revocation at '+revokeAt:'retain the originating client across decisions'),async t=>{
    const {app,activity,ctx,read,save,call,ui,calls,repository,results}=await postExecuteTriageFixture(t)
    const task=read(),owner=ctx.client
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
    save({project,snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,
      lintBeforeReview:false,testBeforeReview:false,autoConduct:false,delegateProposals:false,delegateLintFixes:false})
    assert.equal(read().stage,'plan')
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    const {documentation}=approvedRecoveryPlan(task)
    const clean={summary:'Synthetic administrative approval',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const change={path:'file.txt',baseSha256:digest('before'),edits:[{search:'before',replacement:'after',startLine:null}]}
    results.push({...clean,paths:['file.txt'],documentation},
      {...clean,paths:['file.txt'],proposals:[{title:'Update fixture',reason:'Exercise approval',changes:[change]}]},
      {...clean},{...clean,documentation},reviewRequiringDecision('Correct the fixture','administrative-approval'))
    const decisions=[['awaiting_plan_approval','task.approve-plan','execute'],
      ['awaiting_changes_approval','proposal.decide','simplify'],
      ['awaiting_findings_decision','findings.select','remediate']]
    const send=ctx.command,submitted=[]
    ctx.command=async(name,input)=>{
      if(decisions.some(([,operation])=>operation===name))submitted.push({name,input})
      return send(name,input)
    }
    ui.entry=()=>'Approve the displayed fixture decision'
    ui.choose=(_,items)=>items.some(([key])=>key==='approve')?'approve':items[0][0]
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
    await call('decision',activity)
    const started=read()
    assert.equal(started.status,'queued')
    assert.equal(started.subscriptionStartDigest,preview.startDigest)
    assert.equal(started.subscriptionGrantDigest,digest([owner,activity.projectId]))
    assert(!preview.selection.stages.some(row=>row.stage==='remediate'))
    const observe=()=>{
      const current=read()
      return {task:current,proposals:current.proposalIds.map(id=>app.store.get('proposals',id)),
        content:readFileSync(join(current.cwd,'file.txt'),'utf8'),events:app.store.events(activity.id),calls:calls.length}
    }
    for(const [status,operation,next] of decisions){
      await runQueuedRecovery(app)
      app.workflows.concurrency=0
      const before=observe()
      assert.equal(before.task.status,status,before.task.error || before.task.status)
      assert.equal(before.task.baseline,workspaceDigest(before.task.cwd))
      assert.equal(before.task.subscriptionGrantDigest,started.subscriptionGrantDigest)
      if(!revokeAt && operation==='task.approve-plan'){
        const selected=[activity.projectId]
        const packet=await app.command('factory.mobile-preview',{client:owner,selected})
        const trust=await app.command('factory.mobile-apply',{client:owner,selected,digest:packet.digest,confirm:true})
        app.workflows.subscriptionGrants.delete(activity.id)
        assert.throws(()=>app.workflows.verifyProtectedExecution(read()),/Refresh administrative access/)
        const original=ctx.command
        ctx.command=(name,input)=>original(name,name===operation?{...input,mobileDecision:{client:owner,projectId:activity.projectId,revision:trust.revision}}:input)
      }
      assert.equal(before.content,operation==='findings.select'?'after':'before')
      if(operation==='task.approve-plan')assert.equal(before.task.plan.approval,undefined)
      if(operation==='proposal.decide')assert.equal(before.proposals[0].status,'pending')
      if(operation==='findings.select')assert.equal(before.task.results.at(-1).result.findings[0].rootCauseKey,'administrative-approval')
      let displayed
      ui.confirm=(_,packet)=>{displayed=packet;return true}
      const count=submitted.length
      if(!revokeAt){
        ctx.client=peer
        await assert.rejects(call('decision',activity),error=>error instanceof AssistantError && error.code==='scope_required')
        assert.equal(displayed.client,peer)
        assert.equal(submitted.length,count)
        assert.deepEqual(observe(),before)
        ctx.client=owner
      }
      displayed=undefined
      ui.confirm=(_,packet)=>{
        displayed=packet
        if(revokeAt===operation)revokeClient(app.store.root,owner,{})
        return true
      }
      if(revokeAt===operation){
        await assert.rejects(call('decision',activity),error=>error instanceof AssistantError && error.code==='changed')
        assert.deepEqual(observe(),before)
      }else assert.deepEqual(await call('decision',activity),{id:activity.id,acted:true})
      assert.equal(displayed.client,owner)
      assert.equal(displayed.details.id,activity.id)
      assert.equal(displayed.details.status,status)
      assert.equal(submitted.length,count+1)
      const {name,input}=submitted.at(-1)
      assert.equal(name,operation)
      assert.equal(input.assistantClient,owner)
      assert.equal(input.projectId,activity.projectId)
      assert.equal(input.operatorTaskId,activity.id)
      assert.equal(input.operatorDigest,displayed.details.operatorDigest)
      if(revokeAt===operation)return
      const queued=read()
      assert.equal(queued.status,'queued')
      assert.equal(queued.stage,next)
      assert.equal(queued.subscriptionGrantDigest,started.subscriptionGrantDigest)
      assert.equal(queued.subscriptionStartDigest,started.subscriptionStartDigest)
      assert.deepEqual(queued.subscriptionRecipients,started.subscriptionRecipients)
      assert.equal(queued.attempts,before.task.attempts)
      assert.equal(calls.length,before.calls)
      assert.equal(queued.plan.approval.digest,queued.plan.digest)
      if(operation==='proposal.decide'){
        const applied=app.store.get('proposals',before.proposals[0].id)
        assert.equal(applied.status,'applied')
        assert.equal(applied.decision.digest,before.proposals[0].digest)
        assert.equal(readFileSync(join(queued.cwd,'file.txt'),'utf8'),'after')
      }
      if(operation==='findings.select'){
        const finding=before.task.results.at(-1).result.findings[0]
        assert.deepEqual(queued.selectedFindings,[finding])
        assert.deepEqual(queued.findingDecisions.at(-1).ids,[finding.id])
        assert.equal(queued.findingDecisions.at(-1).decision,'remediate')
        assert.equal(queued.remediationRounds,before.task.remediationRounds+1)
      }
    }
    const queued=read()
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked')
    assert.equal(read().pendingRecipient.stage,'remediate')
    assert.equal(read().attempts,queued.attempts)
    const events=app.store.events(activity.id)
    assert.equal(events.at(-1).data.reason,'execution_recipient_changed')
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['plan','execute','simplify','documentation-check','quality'])
    assert.equal(calls.length,5)
  })
}

test('administrative decisions refuse unconfirmed answers and incompatible execution without mutation',async t=>{
  const {activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  save({...operations.answer.patch,workspaceValidation:undefined})
  ui.entry=()=>operations.answer.fields.text
  const waiting=read()
  await assert.rejects(call('decision',activity),error=>error.code==='unavailable')
  assert.deepEqual(read(),waiting)
  assert(!requests.includes('task.answer'))
  save({...operations.resume.patch,questions:[]})
  const before=read()
  ctx.sessionVersion='0.0.0'
  await assert.rejects(call('decision',activity),error=>error.code==='incompatible')
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  delete ctx.sessionVersion
  const send=ctx.command
  ctx.command=async(name,input)=>{
    const value=await send(name,input)
    if(name==='task.start-preview')return {...value,startDigest:undefined}
    return value
  }
  await assert.rejects(call('decision',activity),error=>error.code==='incompatible')
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  assert.equal(calls.length,0)
})

test('administrative execution rejects a substituted client, an unbound service and unsafe client identifiers',async t=>{
  const {app,activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  save(operations.resume.patch)
  const before=read()
  const peer=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
  const input={...activity,reviewDelegation:true,assistantClient:ctx.client}
  const preview=await app.command('task.start-preview',input)
  for(const assistantClient of [peer,'../clients/invalid',null]){
    await assert.rejects(app.command('task.start',{...input,assistantClient,startDigest:preview.startDigest}))
  }
  await assert.rejects(app.command('task.start',{...activity,reviewDelegation:true,startDigest:preview.startDigest}),/changed/)
  await assert.rejects(call('resume',{...activity,assistantClient:peer}),error=>error.code==='invalid_fields')
  const send=ctx.command
  ctx.command=(name,input)=>{
    if(name!=='task.start-preview')return send(name,input)
    const {assistantClient,...legacy}=input
    assert.equal(assistantClient,ctx.client)
    return send(name,legacy)
  }
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  await assert.rejects(call('resume',activity),error=>error.code==='incompatible')
  assert.equal(dialogs,0)
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  assert.equal(calls.length,0)
})

for(const cache of ['cold','warm'])test('answer refuses a lost reservation with a '+cache+' journal cache',async t=>{
  const {app,activity,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  const {id}=activity
  const task=read()
  const question={id:'fixture-question',stage:task.stage,status:'open',baseline:task.baseline,text:operations.answer.patch.questions[0]}
  save({...operations.answer.patch,questionCheckpoints:[question],attempts:1,
    limits:{...task.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
  const before=read()
  const path=join(app.store.root,'events',id+'.jsonl')
  const lost=readFileSync(path)
  app.store.event(before,'runtime_selected',{attemptId:'lost-answer-reservation',provider:'codex',stage:before.stage})
  const complete=readFileSync(path)
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  assert.equal(app.store.journal(id).integrity.intact,true)
  writeFileSync(path,lost)
  if(cache==='cold')app.store.journals.delete(id)
  const replay=await app.command('task.replay',{id})
  assert(replay.issues.includes('journal_integrity_mismatch'))
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.blockers,['history_changed'])
  assert(!diagnosis.eligible.includes('factory_answer'))
  assert(!JSON.stringify(diagnosis).includes(question.text))
  await assert.rejects(call('answer',{...activity,...operations.answer.fields}),error=>error.code==='unavailable')
  await assert.rejects(app.command('task.start-preview',{...activity,reviewDelegation:true,recoveryAction:'task.answer'}),/history changed/)
  await assert.rejects(app.command('task.answer',{id,text:'Direct fixture answer'}),/history changed/)
  assert.equal(dialogs,0)
  assert.deepEqual(read(),before)
  assert.deepEqual(readFileSync(path),lost)
  assert.equal(calls.length,0)
  assert(!requests.includes('task.answer'))
  writeFileSync(path,complete)
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await call('budget',{...activity,limits:{maxCallsPerProvider:2},note:'Authorize one more fixture call'})
  await call('answer',{...activity,...operations.answer.fields})
  assert.equal(read().status,'queued')
  assert.equal(read().questionCheckpoints[0].status,'resolved')
  assert.equal(read().answers.length,before.answers.length+1)
  assert.equal(requests.filter(item=>item==='task.answer').length,1)
  assert.equal(calls.length,0)
})

test('answer rechecks the independent journal head after confirmation and before saving questions',async t=>{
  let probes=0
  const {app,activity,read,save,call,requests,calls}=await recoveryFixture(t,async()=>{
    if(++probes===2)writeJson(app.store.path('journal-heads',activity.id),{})
    return {status:'ready'}
  })
  save(operations.answer.patch)
  const before=read(),events=app.store.events(activity.id)
  await assert.rejects(call('answer',{...activity,...operations.answer.fields}),error=>error.code==='changed')
  assert.equal(probes,2)
  assert.deepEqual(read(),before)
  assert.deepEqual(app.store.events(activity.id),events)
  assert.equal(requests.filter(item=>item==='task.answer').length,1)
  assert.equal(calls.length,0)
})

for(const mode of ['resume','answer','output'])test(mode+' binds pending model settings and rejects changes during confirmation',async t=>{
  const {app,call,activity,save,read,ui,requests,ctx}=await recoveryFixture(t)
  const {id}=activity
  await app.command('task.model',{id,activityModel:{model:'gpt-previous',reasoning:'high',serviceTier:'fast'}})
  save({status:'running'})
  const settings=mode==='output'?{}:{model:'gpt-scheduled',reasoning:'low',serviceTier:'default'}
  await app.command('task.model',{id,activityModel:settings})
  const task=read()
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  save(mode==='output'?pendingTransmission(task):operations[name].patch)
  const input={...activity,...operations[name].fields}
  const before=read()
  const pending=app.store.get('scheduled-models',id)
  let preview
  ui.confirm=(_,packet)=>{
    preview=displayedExecution(packet)
    app.store.put('scheduled-models',{id,pending:true,settings:{model:'gpt-changed'}})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(preview.selection.stages[0].model,settings.model ?? null)
  assert.equal(preview.selection.stages[0].serviceTier,'default')
  if(settings.reasoning)assert.equal(preview.selection.stages[0].reasoning,settings.reasoning)
  else assert.deepEqual(preview.selection.scheduledModel,{})
  assert.deepEqual(read(),before)
  assert(!requests.includes(command))
  const bound={...activity,assistantClient:ctx.client}
  const fresh=await app.command('task.start-preview',{...bound,reviewDelegation:true,...(mode!=='resume' && {recoveryAction:command})})
  assert.notEqual(fresh.startDigest,preview.startDigest)
  const stale=mode==='resume'?{...bound,reviewDelegation:true,startDigest:preview.startDigest}:{...bound,operatorTaskId:id,operatorDigest:preview.selection.stateDigest,
    recoveryDigest:preview.startDigest,...(mode==='answer'?{text:input.text}:{digest:'approved'})}
  await assert.rejects(app.command(command,stale),/changed/)
  assert.deepEqual(read(),before)
  app.store.put('scheduled-models',pending)
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(item=>item===command).length,1)
})

for(const [mode,when,change] of [
  ['resume','queue','model'],
  ['answer','queue','reasoning'],
  ['output','queue','clear'],
  ['resume','validation','tier'],
  ['answer','validation','clear'],
  ['output','validation','model'],
  ['resume','routing','reasoning'],
  ['answer','tests','tier'],
])test(mode+' holds a changed '+change+' during '+when+' without consuming the pending selection',async t=>{
  const sut=mode==='output'?await recoveryFixture(t):await hookRecoveryFixture(t)
  const {app,call,activity,read,save,ui,requests,calls}=sut
  const {id}=activity
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  const original={model:'gpt-confirmed',reasoning:'low',serviceTier:'default'}
  const replacement=change==='clear'?{}:{...original,...{
    model:{model:'gpt-replacement'},reasoning:{reasoning:'high'},tier:{serviceTier:'fast'}
  }[change]}
  await app.command('task.model',{id,activityModel:original})
  if(mode!=='resume'){
    save({status:'running'})
    await app.command('task.model',{id,activityModel:original})
  }
  const task=read()
  save(mode==='output'?pendingTransmission(task):{...operations[name].patch,autoConduct:false,delegateProposals:false})
  if(when==='tests'){
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    save({workspaceValidation:undefined,testBeforeReview:true,project:{...read().project,testRecipes:{isolated:recipe}}})
    assert(previewFocusedTests(read()).paths.includes('file.txt'))
  }
  let preview,dialogs=0,changes=0
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.subscriptionStartDigest,preview.startDigest)
  const selected=preview.selection.stages.find(row=>row.stage===queued.stage)
  assert.equal(selected.model,original.model)
  assert.equal(selected.reasoning,original.reasoning)
  assert.equal(selected.serviceTier,original.serviceTier)
  const daily=(await app.command('settings.daily-preview')).current.used
  const replace=async()=>{
    changes++
    await app.command('task.model',{id,activityModel:replacement})
  }
  if(when==='queue')await replace()
  if(when==='validation'){
    const dependencies=app.workflows.workspaceDependencies
    const check=dependencies.check.bind(dependencies)
    dependencies.check=async(...args)=>{
      const prepared=await check(...args)
      await replace()
      return prepared
    }
  }
  if(when==='routing'){
    const decisions=app.workflows.decisions
    const route=decisions.route.bind(decisions)
    decisions.route=async(...args)=>{
      const result=await route(...args)
      await replace()
      return result
    }
  }
  if(when==='tests'){
    assert(preview.selection.stages.some(row=>row.stage==='test-triage'))
    app.workflows.focusedTestRunner=async()=>{
      await replace()
      return {exitCode:1,durationMs:1,stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}
    }
  }
  await runQueuedRecovery(app)
  const blocked=read()
  assert.equal(changes,1)
  assert.equal(blocked.status,'blocked',blocked.error)
  assert.match(blocked.error,/Activity model settings changed/)
  assert.equal(blocked.subscriptionStartDigest,preview.startDigest)
  assert.equal(blocked.attempts,queued.attempts)
  assert.equal(blocked.tokens,queued.tokens)
  assert.equal(blocked.baseline,queued.baseline)
  assert.deepEqual(blocked.plan,queued.plan)
  assert.deepEqual(blocked.project.activityModel,queued.project.activityModel)
  assert.deepEqual(blocked.pendingOutput,queued.pendingOutput)
  assert.deepEqual(blocked.answers,queued.answers)
  if(when==='queue')assert.deepEqual(blocked.nativeHookCheckpoint,queued.nativeHookCheckpoint)
  assert.equal(app.workflows.scheduledModel(id).pending,true)
  assert.deepEqual((await app.command('task.inspect',{id})).scheduledModel,replacement)
  assert.equal((await app.command('settings.daily-preview')).current.used,daily)
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'activity_model_changed')
  assert.equal(dialogs,1)
  assert.equal(requests.filter(item=>item===command).length,1)
  assert(!requests.includes('task.stop'))
  const diagnosis=await call('diagnose',activity)
  assert(!JSON.stringify(diagnosis).includes('gpt-replacement'))
  assert(!JSON.stringify(diagnosis).includes(task.goal))
  if(mode==='resume' && when==='queue'){
    app.workflows.concurrency=0
    const previous=preview.startDigest
    await call('resume',activity)
    assert.notEqual(preview.startDigest,previous)
    assert.equal(preview.selection.scheduledModel.model,replacement.model)
    assert.equal(read().subscriptionStartDigest,preview.startDigest)
    assert.equal(dialogs,2)
    assert.equal(calls.length,0)
    assert.equal(requests.filter(item=>item==='task.start').length,2)
  }
})

for(const clear of [false,true])test('an unchanged '+(clear?'cleared':'explicit')+' scheduled selection dispatches once',async t=>{
  const results=[]
  const {app,call,activity,read,save,ui,requests,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  await app.command('task.model',{id,activityModel:{model:'gpt-previous',reasoning:'high',serviceTier:'fast'}})
  save({status:'running'})
  const settings=clear?{}:{model:'gpt-confirmed',reasoning:'low',serviceTier:'default'}
  await app.command('task.model',{id,activityModel:settings})
  save({status:'failed',autoConduct:false,delegateProposals:false})
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
  await call('resume',activity)
  const selected=preview.selection.stages.find(row=>row.stage==='review')
  assert.equal(selected.model,settings.model??null)
  assert.equal(selected.serviceTier,'default')
  await app.command('task.model',{id,activityModel:settings})
  results.push(reviewRequiringDecision('Review fixture','confirmed-model-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(app.workflows.scheduledModel(id),null)
  assert.equal((await app.command('task.inspect',{id})).scheduledModel,undefined)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.model,selected.model)
  assert.equal(calls[0].project.reasoning,selected.reasoning)
  assert.equal(calls[0].project.serviceTier,selected.serviceTier)
  const events=app.store.events(id).filter(event=>event.type==='runtime_selected')
  assert.equal(events.length,1)
  assert.equal(events[0].data.model,selected.model)
  assert.equal(events[0].data.serviceTier,selected.serviceTier)
  assert.equal(requests.filter(item=>item==='task.start').length,1)
  assert(!requests.includes('task.stop'))
})

test('legacy starts still consume settings scheduled while queued',async t=>{
  const results=[]
  const {app,activity,read,save,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  save({autoConduct:false,delegateProposals:false})
  await app.command('task.start',{id})
  assert.equal(read().subscriptionStartDigest,undefined)
  assert.equal(read().subscriptionModelDigest,undefined)
  await app.command('task.model',{id,activityModel:{model:'gpt-legacy',reasoning:'low',serviceTier:'fast'}})
  results.push(reviewRequiringDecision('Review fixture','legacy-model-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.model,'gpt-legacy')
  assert.equal(calls[0].project.reasoning,'low')
  assert.equal(calls[0].project.serviceTier,'fast')
  assert.equal(app.workflows.scheduledModel(id),null)
})

for(const change of ['daily limit','daily reservation','scheduled model'])test('ordinary resume rejects a changed '+change+' during its final provider probe',async t=>{
  const {app,call,activity,save,read,calls,requests,entered,release}=await recoveryWithPausedFinalProbe(t)
  const setLimit=async limit=>{
    const {digest}=await app.command('settings.daily-preview',{limit})
    await app.command('settings.daily-apply',{limit,digest,confirm:true})
  }
  await setLimit(10)
  save({status:'interrupted'})
  const before=read()
  const pending=call('resume',activity)
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final provider probe'))])
    if(change==='daily limit')await setLimit(12)
    else if(change==='daily reservation'){
      const {reserveStage}=await import('../src/daily-stage-budget.mjs')
      assert.equal(reserveStage(app.store),true)
    }else app.store.put('scheduled-models',{id:activity.id,pending:true,settings:{model:'gpt-changed'}})
  }finally{release.resolve()}
  await assert.rejects(pending,error=>error.code==='changed')
  assert.deepEqual(read(),before)
  assert.equal(requests.filter(name=>name==='task.start').length,1)
  assert(!requests.includes('task.stop'))
  assert.equal(calls.length,0)
})

for(const mode of ['draft','answer','output','read'])test(mode+' diagnoses an incompatible ordinary provider before presenting execution',async t=>{
  const probes=[]
  const {app,call,activity,read,save,ui,requests,calls}=await recoveryFixture(t,async provider=>{
    probes.push(provider);return {status:'ready'}
  })
  let selected=activity
  if(mode==='read'){
    const created=await call('create',{projectId:activity.projectId,kind:'code-review',goal:'Synthetic private review',provider:'codex',draftOnly:true})
    selected={projectId:activity.projectId,id:created.id}
    const review=app.store.get('tasks',created.id)
    assert.equal(review.target,'read')
    assert.equal(review.status,'draft')
    app.store.put('tasks',{...review,project:{...review.project,providerPolicy:{provider:'codex',stages:{review:'openai-compatible'}}}})
  }else{
    const task=read()
    save({...(mode==='output'?pendingTransmission(task):mode==='answer'?operations.answer.patch:{}),
      project:{...task.project,providerPolicy:{provider:'codex',stages:{review:'openai-compatible'}}}})
  }
  const before=app.store.get('tasks',selected.id)
  assert(before.stages.includes('review'))
  const name=mode==='answer'?'answer':'resume'
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  probes.length=0
  requests.length=0
  const result=await call('diagnose',selected)
  assert.deepEqual(result.blockers,['execution_provider'])
  assert.equal(result.next,'review_subscription_providers_locally')
  assert(!result.eligible.includes('factory_'+name))
  assert(result.eligible.includes('factory_evidence') && result.eligible.includes('factory_budget'))
  assert(!JSON.stringify(result).includes(before.goal))
  await assert.rejects(call(name,{...selected,...operations[name].fields}),error=>error.code==='unavailable')
  assert.equal(dialogs,0)
  assert.deepEqual(probes,[])
  assert.deepEqual(app.store.get('tasks',selected.id),before)
  for(const command of ['task.start-preview','task.start','task.answer','task.resume-output','task.stop'])assert(!requests.includes(command))
  assert.equal(calls.length,0)
})

for(const mode of ['resume','answer','output'])test(mode+' refuses auxiliary Decisions routing and binds shadow eligibility to consent',async t=>{
  let probes=0,enableDuringProbe=false,external=0
  const configure=(enabled,mode='shadow')=>app.command('decisions.configure',{
    enabled,mode,operations:['model_routing'],escalatedModel:'gpt-fixture-escalation',maxCallsPerTask:2})
  const {app,call,activity,read,save,ui,requests,calls,ctx}=await recoveryFixture(t,async()=>{
    if(enableDuringProbe && ++probes===2)await configure(true)
    return {status:'ready'}
  })
  app.workflows.decisions.environment={}
  app.workflows.decisions.fetch=async()=>{external++;throw Error('Unexpected synthetic Decisions request')}
  await app.command('decisions.key',{key:'synthetic-decisions-fixture'})
  await configure(false)
  const task=read()
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  const input={...activity,...operations[name].fields}
  save(mode==='output'?pendingTransmission(task):{...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality')})
  const before=read()
  assert(before.stageIndex>=0)
  assert.equal(before.limits.maxCallsPerProvider,undefined)
  const previewInput={...activity,assistantClient:ctx.client,reviewDelegation:true,...(mode!=='resume' && {recoveryAction:command})}
  const original=await app.command('task.start-preview',previewInput)
  assert(!original.selection.decisionsRouting)
  assert(original.selection.stages.some(row=>row.provider==='codex' && !row.model && row.stage!=='plan'))
  let dialogs=0
  ui.confirm=async(_,packet)=>{
    dialogs++
    assert.equal(displayedExecution(packet).startDigest,original.startDigest)
    await configure(true)
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert(!requests.includes(command))
  assert.deepEqual(read(),before)
  const shadow=await app.command('task.start-preview',previewInput)
  assert.equal(shadow.selection.decisionsRouting,true)
  assert.notEqual(shadow.startDigest,original.startDigest)
  assert.deepEqual(shadow.selection.stages,original.selection.stages)
  for(const routing of ['shadow','active']){
    await configure(true,routing)
    const result=await call('diagnose',activity)
    assert.deepEqual(result.blockers,['decisions_routing'])
    assert.equal(result.next,'review_decisions_routing_locally')
    assert(!result.eligible.includes('factory_'+name))
    assert(result.eligible.includes('factory_evidence'))
    assert(!JSON.stringify(result).includes('synthetic-decisions-fixture'))
    assert(!JSON.stringify(result).includes('gpt-fixture-escalation'))
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,1)
  }
  await configure(true)
  for(const patch of [{project:{...before.project,activityModel:{model:'gpt-explicit'}}},
    {limits:{...before.limits,maxCallsPerProvider:3,tokenPolicy:'pause_before_call'}},{decisionCalls:2}]){
    app.store.put('tasks',{...before,...patch})
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    ui.confirm=(_,packet)=>{assert(!displayedExecution(packet).selection.decisionsRouting);return false}
    await assert.rejects(call(name,input),Closed)
  }
  app.store.put('tasks',before)
  await configure(false)
  ui.confirm=()=>true
  probes=0
  enableDuringProbe=true
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(probes,2)
  assert.deepEqual(read(),before)
  assert.equal(external,0)
  assert.equal(calls.length,0)
  assert(!requests.includes('task.stop'))
  enableDuringProbe=false
  await configure(false)
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(external,0)
  const queued=read()
  assert.equal(queued.subscriptionStartDigest,original.startDigest)
  if(mode==='answer'){
    const dependencies=app.workflows.workspaceDependencies
    const check=dependencies.check.bind(dependencies)
    dependencies.check=async(...args)=>{
      const prepared=await check(...args)
      await configure(true,'active')
      return prepared
    }
  }else await configure(true,'shadow')
  await runQueuedRecovery(app)
  const blocked=read()
  assert.equal(blocked.status,'blocked',blocked.error)
  assert.match(blocked.error,/Decisions routing changed/)
  assert.equal(blocked.attempts,queued.attempts)
  assert.equal(blocked.decisionCalls,queued.decisionCalls)
  assert.equal(external,0)
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'decisions_routing')
  assert(!requests.includes('task.stop'))
})

for(const name of ['resume','answer'])test(name+' rechecks administrative access immediately before dispatch',async t=>{
  const {app,activity,read,save,call,ctx,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
  save(operations[name].patch)
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
  await runQueuedRecovery(app)
  assert.equal(read().status,'blocked')
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'administrative_access_changed')
})

for(const name of ['resume','answer'])test(name+' preserves revocation and rejects queued delegation expansion',async t=>{
  const results=[]
  const {app,activity,read,save,call,ui,requests,calls,configured}=await hookRecoveryFixture(t,undefined,results)
  const project={...configured.project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}
  save({...operations[name].patch,project,autoConduct:false,delegateProposals:true,delegateLintFixes:true})
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.subscriptionStartDigest,preview.startDigest)
  assert(!preview.selection.stages.some(row=>row.stage==='remediate'))
  const change=patch=>app.command('task.delegation',{id:activity.id,planDigest:configured.plan.digest,...patch})
  await assert.rejects(change({enabled:true,autoConduct:true}),/queued delegation/)
  await assert.rejects(change({enabled:true,assistedConduct:true,lintFixes:false}),/queued delegation/)
  assert.deepEqual(read(),queued)
  await change({enabled:false,lintFixes:false})
  const revoked=read()
  assert.equal(revoked.delegateProposals,false)
  assert.equal(revoked.delegateLintFixes,false)
  assert.equal(revoked.autoConduct,false)
  assert.equal(revoked.subscriptionStartDigest,queued.subscriptionStartDigest)
  await assert.rejects(change({enabled:true,autoConduct:true}),/queued delegation/)
  await assert.rejects(change({enabled:false,lintFixes:true}),/queued delegation/)
  assert.deepEqual(read(),revoked)
  results.push(reviewRequiringDecision('Correct fixture','queued-consent-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(read().remediationRounds,0)
  assert.deepEqual(calls.map(item=>item.project.provider),['codex'])
  assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),['review'])
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
  assert(!requests.includes('task.stop'))
})

test('ordinary resume leaves a manual validation that starts during the final probe intact',async t=>{
  const checking=Promise.withResolvers(),finish=Promise.withResolvers()
  const {app,call,activity,read,save,requests,calls,entered,release}=await recoveryWithPausedFinalProbe(t)
  const task=read()
  save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),plan:approvedRecoveryPlan(task)})
  assert(read().stageIndex>=0)
  await app.command('project.test-recipes',{id:activity.projectId,recipes:{isolated:{command:'node',args:['--test','{paths}']}}})
  const dependencies=app.workflows.workspaceDependencies
  dependencies.focusedSandboxProbe=async(_task,_modules,signal)=>{
    checking.resolve(signal)
    await finish.promise
    return true
  }
  const before=read()
  const pending=call('resume',activity)
  let validation
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final availability probe'))])
    validation=app.command('task.validation-check',{id:activity.id})
    const signal=await Promise.race([checking.promise,validation.then(()=>assert.fail('Expected a pending validation'))])
    const controller=dependencies.checks.get(activity.id)
    assert(controller)
    assert.deepEqual(read(),before)
    release.resolve()
    await assert.rejects(pending,error=>error.code==='changed')
    assert.equal(dependencies.checks.get(activity.id),controller)
    assert.equal(signal.aborted,false)
    assert.deepEqual(read(),before)
    assert.equal(requests.filter(name=>name==='task.start').length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
  }finally{
    release.resolve()
    finish.resolve()
  }
  assert.equal((await validation).status,'checked')
  assert.equal(dependencies.checks.has(activity.id),false)
  assert.equal(read().status,'interrupted')
  assert.equal((await call('resume',activity)).started,true)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(name=>name==='task.start').length,2)
  assert.equal(calls.length,0)
})

test('legacy start permits cancellation but never dispatches an unbound preview',async()=>{
  let accepted=false,dialogs=0
  const requests=[]
  const preview={blocked:[],selection:{},startDigest:'fixture'}
  const actions=operatorActions(async name=>{
    requests.push(name)
    if(name==='task.progress')return {}
    if(name==='task.start-preview')return preview
    assert.fail('Unexpected command')
  },{tr:(_,en)=>en,confirm:()=>{dialogs++;return accepted}})
  assert.equal(await actions.start('project','activity'),undefined)
  assert.equal(dialogs,1)
  accepted=true
  await assert.rejects(actions.start('project','activity'),/current start preview/)
  assert.equal(dialogs,2)
  for(const selection of [{},{id:'other',projectId:'project'},{id:'activity',projectId:'other'}]){
    await assert.rejects(actions.resume('project','activity',{...preview,selection},()=>{dialogs++;return true}),/current start preview/)
  }
  assert.equal(dialogs,2)
  assert(!requests.includes('task.start'))
})
