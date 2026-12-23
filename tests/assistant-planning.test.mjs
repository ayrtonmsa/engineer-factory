import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {digest,writeJson} from '../src/files.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import manifest from '../package.json' with {type:'json'}
import {Closed} from '../factory/local-dialog.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {fixture,reviewRequiringDecision,runQueuedRecovery,recoveryFixture,operations,guidePlanningFixture,hookRecoveryFixture} from './assistant-fixture.mjs'

test('planner timeout recovery requires fresh confirmation and submits the edited answer once',async t=>{
  const {mobileDecisions}=await import('../factory/mobile-decisions.mjs')
  const {save,read,activity,ui,call,requests}=await recoveryFixture(t)
  save({...operations.answer.patch,stage:'plan',stageIndex:read().stages.indexOf('plan')})
  ui.mobile=mobileDecisions({})
  ui.confirm=()=>{throw new DOMException('expired','TimeoutError')}
  await assert.rejects(call('answer',{...activity,text:'initial'}))
  assert.equal(requests.includes('task.answer'),false)
  ui.confirm=(_,packet)=>{
    assert.equal(packet.details.text,'initial')
    return {answer:'edited'}
  }
  await call('answer',{...activity,recoverExpired:true})
  assert.equal(read().status,'queued')
  assert.match(JSON.stringify(read().answers),/edited/)
  assert.equal(requests.filter(name=>name==='task.answer').length,1)
})

test('planner runner change requires consent and preserves pending questions and limits without execution',async t=>{
  const impact={status:'not_applicable',reason:'Fixture scope',paths:[],targets:[],evidence:['file.txt']}
  const output={summary:'Scope decision',documentation:{openApi:impact,other:impact},paths:[],proposals:[],findings:[],questions:['Which scope?'],validationGaps:[]}
  const {app,call,task,projects,project,ui,calls}=fixture(t,async()=>({status:'ready'}),[output])
  projects.push(project.id)
  const activity={projectId:project.id,id:task.id}
  const read=()=>app.store.get('tasks',task.id)
  await app.command('task.validation-check',{id:task.id})
  await app.command('task.start',{id:task.id})
  for(let i=0;i<250 && !app.isIdle();i++)await delay(20)
  const before=read()
  assert.equal(before.status,'awaiting_answers',before.error)
  app.workflows.runtime={...before.runtime,digest:digest('new executor')}
  const state=await call('diagnose',activity)
  assert.equal(state.next,'confirm_planning_runner_locally',JSON.stringify(state))
  assert.deepEqual(state.eligible,['factory_resume'])
  const resume=()=>call('resume',{...activity,note:'Keep questions'})
  await assert.rejects(call('resume',{...activity,note:'Change limits',tokens:5000000}))
  ui.confirm=()=>false
  await assert.rejects(resume())
  assert.deepEqual(read(),before)
  ui.confirm=()=>{app.workflows.runtime={...before.runtime,digest:digest('another executor')};return true}
  await assert.rejects(resume())
  assert.deepEqual(read(),before)
  ui.confirm=(_,packet)=>{
    assert.deepEqual(packet.details.preview.previousRuntime,before.runtime)
    assert.deepEqual(packet.details.preview.currentRuntime,app.workflows.runtime)
    assert.deepEqual(packet.details.preview.limits,before.limits)
    return true
  }
  assert.equal((await resume()).started,false)
  const after=read()
  for(const key of ['status','workspaceId','baseline','attempts','limits','questions','questionCheckpoints','snapshotId'])assert.deepEqual(after[key],before[key])
  assert.deepEqual(after.runtime,app.workflows.runtime)
  assert.equal((await call('diagnose',activity)).next,'factory_answer')
  assert.equal(calls.length,1)
})

test('planning questions can switch an exhausted planner route and answer through a fresh preview',async t=>{
  const impact={status:'not_applicable',reason:'Fixture scope',paths:[],targets:[],evidence:['file.txt']}
  const question=text=>({summary:'Scope decision',documentation:{openApi:impact,other:impact},paths:[],proposals:[],findings:[],questions:[text],validationGaps:[]})
  let exhausted=false
  const {app,call,activity,read,ui,calls}=await recoveryFixture(t,async provider=>
    exhausted && provider==='codex'?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'},
    [question('Which scope?'),question('Which follow-up scope?')])
  await app.command('task.start',{id:activity.id})
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const before=read()
  assert.equal(before.status,'awaiting_answers',before.error)
  assert.equal(before.stage,'plan')
  assert.equal(calls.length,1)
  exhausted=true
  const diagnosis=await call('diagnose',activity)
  assert(diagnosis.eligible.includes('factory_change_model'),JSON.stringify(diagnosis))
  assert.equal(diagnosis.next,'factory_answer')
  const preview=await call('change_model',{...activity,previewOnly:true})
  assert.equal(preview.changes.find(item=>item.stage==='plan').to.provider,'claude')
  assert.deepEqual(read(),before)
  ui.confirm=()=>false
  await assert.rejects(call('change_model',activity),Closed)
  assert.deepEqual(read(),before)
  ui.confirm=()=>true
  const changed=await call('change_model',activity)
  assert.equal(changed.started,false)
  const after=read()
  for(const key of ['status','stage','questions','questionCheckpoints','answers','results','invalidOutputs','attempts','limits','baseline','snapshotId'])
    assert.deepEqual(after[key],before[key],key)
  assert.equal(after.project.activityRoutes.plan.provider,'claude')
  assert.ok(after.pendingRouteChange?.digest)
  assert.ok(after.pendingRouteChange?.grant)
  await assert.rejects(app.command('task.answer',{id:activity.id,text:'Direct answer'}),/fresh execution preview/)
  assert.deepEqual(read(),after)
  const peer=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
  const peerPreview=await app.command('task.start-preview',{...activity,reviewDelegation:true,recoveryAction:'task.answer',assistantClient:peer})
  assert.equal(peerPreview.blocked.length,0)
  await assert.rejects(app.command('task.answer',{...activity,text:'Peer answer',operatorTaskId:activity.id,
    operatorDigest:peerPreview.selection.stateDigest,recoveryDigest:peerPreview.startDigest,assistantClient:peer}),/originating connection/)
  assert.deepEqual(read(),after)
  let displayed
  ui.confirm=(_,packet)=>{displayed=packet.details.preview;return true}
  const answered=await call('answer',{...activity,text:'Keep the fixture scope'})
  assert.equal(answered.queued,true)
  assert.equal(displayed.selection.stages.find(row=>row.stage==='plan').provider,'claude')
  assert.equal(read().status,'queued')
  assert.equal(read().pendingRouteChange,undefined)
  assert(read().subscriptionRecipients.some(item=>item.stage==='plan' && item.provider==='claude'))
  assert.equal(calls.length,1)
  await runQueuedRecovery(app)
  assert.equal(calls.length,2)
  assert.equal(calls[1].project.provider,'claude')
})

test('a plan rejected for invalid documentation impact prepares one retry and keeps its history',async t=>{
  const impact={status:'not_applicable',reason:'Fixture scope',paths:[],targets:[],evidence:['file.txt']}
  const plan={summary:'Rejected fixture plan',documentation:{openApi:{...impact,status:'unsupported'},other:impact},
    paths:['file.txt'],proposals:[],findings:[],questions:[],validationGaps:[]}
  const {app,call,activity,read,ui,calls,requests}=await recoveryFixture(t,undefined,[plan])
  await app.command('task.start',{id:activity.id})
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const failed=structuredClone(read())
  assert.equal(failed.status,'failed')
  assert.equal(failed.error,'Invalid documentation impact: openApi')
  assert.equal(failed.results.at(-1).stage,'plan')
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  const withPlanResult=extra=>failed.results.map(row=>row.stage==='plan'?{...row,result:{...row.result,...extra}}:row)
  for(const patch of [
    {error:'Invalid documentation impact: other'},
    {results:withPlanResult({documentation:{openApi:impact,other:impact}})},
    {questions:['Which scope?']},
    {results:withPlanResult({proposals:[{title:'Write',changes:[]}]})},
    {results:withPlanResult({questions:['Which scope?']})},
    {results:withPlanResult({uncertainties:[{kind:'scope',question:'Which scope?',evidence:['file.txt']}]})},
  ]){
    app.workflows.save({...structuredClone(failed),...patch},'failed',{error:patch.error ?? failed.error})
    const blocked=await call('diagnose',activity)
    assert(blocked.blockers.includes('planning_recovery_required'),JSON.stringify(blocked))
    assert(!blocked.eligible.includes('factory_resume'))
    await assert.rejects(call('resume',{...activity,note:'Retry'}),error=>error.code==='unavailable')
    await assert.rejects(app.command('task.plan-retry-preview',{taskId:activity.id,projectId:activity.projectId}),/without unresolved decisions/)
  }
  assert.equal(dialogs,0)
  app.workflows.save(structuredClone(failed),'failed',{error:failed.error})
  const restored=await call('diagnose',activity)
  assert.equal(restored.next,'confirm_plan_retry_locally',JSON.stringify(restored))
  assert(restored.eligible.includes('factory_resume'))
  const before=read()
  ui.confirm=(_,packet)=>{
    dialogs++
    assert.equal(packet.details.preview.limits.maxAttempts,before.attempts+1)
    return true
  }
  const prepared=await call('resume',{...activity,note:'Retry the rejected plan'})
  assert.equal(prepared.started,false)
  assert.equal(dialogs,1)
  const after=read()
  assert.equal(after.status,'draft')
  assert.equal(after.error,null)
  assert.deepEqual(after.results,before.results)
  assert.deepEqual(after.invalidOutputs,before.invalidOutputs)
  assert.equal(after.limits.maxAttempts,before.attempts+1)
  assert.equal(calls.length,1)
  assert(!requests.includes('task.start'))
})

test('isolated_tests requires local consent and a fresh project revision before saving',async t=>{
  const {app,call,ui,projects,project}=fixture(t)
  projects.push(project.id)
  const input={projectId:project.id,command:'node',args:['--test','{paths}'],pathPattern:'[.]test[.]mjs$'}
  ui.confirm=()=>false
  await assert.rejects(call('isolated_tests',input))
  assert.equal((await app.command('project.checks',{id:project.id})).recipes.isolated,undefined)
  ui.confirm=()=>true
  await assert.rejects(call('isolated_tests',{...input,args:['--test']}))
  assert.equal((await call('isolated_tests',input)).started,false)
  const {recipes}=await app.command('project.checks',{id:project.id})
  assert.deepEqual(recipes.isolated.args,input.args)
})

test('activity routing switches every exhausted stage after mobile approval and resumes separately',async t=>{
  const {mobileDecisions,mobilePrompt}=await import('../factory/mobile-decisions.mjs')
  const {call,activity,read,save,ui,calls,app}=await recoveryFixture(t,async provider=>
    provider==='claude'?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'})
  const task=read()
  task.project.providerPolicy.stages={quality:'claude',review:'claude'}
  save({...task,status:'failed',error:'claude: included_usage_exhausted',stage:'quality',stageIndex:task.stages.indexOf('quality'),attempts:2})
  const before=read()
  const forms=[]
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    forms.push(input.message)
    return {action:'accept',content:{authorize:true}}
  }})
  mobile.set(activity.projectId,true)
  ui.confirm=(label,packet)=>{
    const tool=packet.details.modelChange?'factory_change_model':'factory_resume'
    assert(mobilePrompt(tool,packet.details))
    return mobile.confirm(label,packet,new AbortController().signal,ui.tr,tool)
  }
  const diagnosis=await call('diagnose',activity)
  assert(diagnosis.eligible.includes('factory_change_model'))
  assert.equal(diagnosis.suggestion,'factory_change_model')
  await assert.rejects(call('resume',activity),error=>error.code==='quota')
  const preview=await call('change_model',{...activity,previewOnly:true})
  assert.deepEqual(preview.changes.map(item=>item.stage),['quality','review'])
  assert.equal(forms.length,0)
  assert.deepEqual(read(),before)
  const result=await call('change_model',activity)
  assert.equal(result.started,false)
  assert.equal(forms.length,1)
  assert.match(forms[0],/gpt-6.3-astra/)
  assert.match(forms[0],/claude/)
  for(const key of ['status','limits','attempts','baseline','plan','cwd','results','stageIndex'])assert.deepEqual(read()[key],before[key])
  assert.equal(read().project.activityRoutes.review.model,'gpt-6.3-astra')
  await assert.rejects(app.command('task.start',{id:activity.id}),/fresh execution preview/)
  assert.equal((await call('diagnose',activity)).suggestion,undefined)
  assert.equal((await app.command('factory.selection')).routed,false)
  assert.equal((await call('resume',activity)).started,true)
  assert.equal(forms.length,2)
  assert.equal(read().pendingRouteChange,undefined)
  assert.equal(read().status,'queued')
  assert(read().subscriptionRecipients.some(item=>item.stage==='review' && item.provider==='codex'))
  assert.equal(calls.length,0)
})

test('activity routing rejects stale decisions, active work, quota uncertainty and unavailable targets',async t=>{
  let reason='personal_login_or_quota_unverified'
  const {call,activity,ui,read,save}=await recoveryFixture(t,async provider=>
    provider==='gemini'?{status:'ready'}:{status:'blocked',reason})
  const explicit={...activity,stage:'plan',provider:'gemini',model:'gemini-4-neon-medium',reasoning:'medium'}
  assert.equal((await call('change_model',activity)).blocked,'no_confirmed_exhaustion')
  assert.equal((await call('change_model',{...explicit,provider:'claude',model:'claude-opus-5-5'})).blocked,'subscription_unavailable')
  reason='included_usage_exhausted'
  assert.equal((await call('change_model',{...activity,fallbackOrder:['claude']})).blocked,'no_available_fallback')
  assert.equal((await call('change_model',{...activity,fallbackOrder:['gemini'],previewOnly:true})).changes[0].to.provider,'gemini')
  ui.confirm=()=>false
  await assert.rejects(call('change_model',explicit),Closed)
  ui.confirm=()=>{save({attempts:2});return true}
  await assert.rejects(call('change_model',explicit),/changed/i)
  save({status:'running'})
  await assert.rejects(call('change_model',explicit))
  assert.equal(read().project.activityRoutes,undefined)
})

test('activity routing pins preview to the task, quota and originating connection',async t=>{
  let ready=true
  const {app,activity,ctx,read,save,call}=await recoveryFixture(t,async provider=>
    provider==='gemini' && !ready?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'})
  const request={...activity,assistantClient:ctx.client}
  const preview=()=>app.command('task.change-model-preview',{...request,stage:'plan',provider:'gemini',model:'gemini-4-neon-medium',reasoning:'medium'})
  const apply=(packet,extra={})=>app.command('task.change-model',{...request,digest:packet.digest,...extra})
  const initial=await preview()
  await assert.rejects(apply(initial,{assistantClient:undefined}))
  await assert.rejects(apply(initial,{digest:'0'.repeat(64)}))
  ready=false
  await assert.rejects(apply(initial),/availability/)
  ready=true
  save({attempts:1})
  await assert.rejects(apply(initial),/changed/)
  assert.equal(read().project.activityRoutes,undefined)
  const fresh=await preview()
  await apply(fresh)
  await assert.rejects(apply(fresh))
  const {selection}=await app.command('task.start-preview',{...request,reviewDelegation:true})
  assert.equal(selection.stages[0].model,'gemini-4-neon-medium')
  assert.equal(selection.stages[0].reasoning,'medium')
  assert.equal(selection.stages[1].provider,'codex')
  const same=await call('change_model',{...activity,stage:'plan',provider:'gemini',model:'gemini-4-neon-high'})
  assert.equal(same.changed,true)
  assert.equal(read().project.activityRoutes.plan.model,'gemini-4-neon-high')
})

test('activity routing rejects a changed mobile form and revoked access',async t=>{
  const {mobileDecisions}=await import('../factory/mobile-decisions.mjs')
  const {call,activity,ui,read,projects}=await recoveryFixture(t)
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>{
    projects.pop()
    return {action:'accept',content:{authorize:true}}
  }})
  forms.set(activity.projectId,true)
  const input={...activity,stage:'plan',provider:'claude'}
  let tamper=true
  ui.confirm=(label,packet)=>{
    if(tamper)packet.details.modelChange.selection.changes[0].to.model='claude-different'
    return forms.confirm(label,packet,new AbortController().signal,ui.tr,'factory_change_model')
  }
  await assert.rejects(call('change_model',input),Closed)
  tamper=false
  await assert.rejects(call('change_model',input),/Unauthorized/)
  assert.equal(read().project.activityRoutes,undefined)
})

test('activity routing preserves approved work and dispatches only the confirmed replacement',async t=>{
  const results=[reviewRequiringDecision('Review fixture','replacement-review')]
  const {app,call,activity,read,save,calls,configured}=await hookRecoveryFixture(t,async provider=>
    provider==='codex'?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'},results)
  save({autoConduct:false,delegateProposals:false})
  const changed=await call('change_model',{...activity,fallbackOrder:['gemini','claude']})
  assert.equal(changed.changes.find(item=>item.stage==='review').to.provider,'gemini')
  assert.deepEqual(read().fallbackOrder,['gemini','claude'])
  assert.deepEqual(read().plan,configured.plan)
  assert.deepEqual(read().nativeHookCheckpoint,configured.nativeHookCheckpoint)
  assert.equal(calls.length,0)
  await call('resume',activity)
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.deepEqual(read().proposalIds,configured.proposalIds)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.provider,'gemini')
  assert.equal(calls[0].project.model,'gemini-4-neon-high')
  assert.equal(calls[0].project.reasoning,'high')
})

test('activity routing prepares a failed plan with its original history before fallback',async t=>{
  const {app,call,activity,read}=await recoveryFixture(t,async provider=>
    provider==='codex'?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'})
  const original=read()
  app.store.event(original,'runtime_selected',{attemptId:'fixture-plan',stage:'plan',provider:'codex'})
  app.workflows.save({...original,status:'failed',attempts:1},'failed')
  await assert.rejects(call('change_model',activity),error=>error.code==='unavailable')
  const prepared=await call('resume',{...activity,note:'Prepare another planning attempt'})
  assert.equal(prepared.started,false)
  const limits=read().limits
  const change=await call('change_model',activity)
  assert.equal(change.changes.find(row=>row.stage==='plan').to.provider,'claude')
  assert.deepEqual(read().limits,limits)
  assert.equal(read().attempts,1)
  assert.equal(read().status,'draft')
})

test('activity routing distinguishes older same-version services and skips budget-limited candidates',async t=>{
  const {app,ctx,call,activity,read,save}=await recoveryFixture(t,async provider=>
    provider==='codex'?{status:'blocked',reason:'included_usage_exhausted'}:{status:'ready'})
  const send=ctx.command
  ctx.command=(name,input)=>name==='factory.capabilities'?{version:manifest.version,administrativeRevision:1}:send(name,input)
  assert(!(await call('capabilities')).recovery.includes('factory_change_model'))
  assert(!(await call('diagnose',activity)).eligible.includes('factory_change_model'))
  await assert.rejects(call('change_model',activity),error=>error.code==='incompatible')
  ctx.command=send
  const task=read()
  app.store.event(task,'runtime_selected',{attemptId:'earlier',stage:'intake',provider:'claude'})
  save({attempts:1,limits:{...task.limits,maxCallsPerProvider:1}})
  const preview=await call('change_model',{...activity,previewOnly:true})
  assert.equal(preview.changes[0].to.provider,'gemini')
  assert.equal(read().project.activityRoutes,undefined)
})

test('mobile progress and inbox separate execution, evidence, origin and provider blocks without running work',async t=>{
  const {activity,call,read,save,ctx,calls}=await recoveryFixture(t)
  const {projectId,id}=activity
  const {baseline}=read()
  const grant=digest([ctx.client,projectId])
  save({status:'failed',stage:'simplify',parentTaskId:'prior',objectiveId:'original',
    subscriptionGrantDigest:grant,testEvidence:{baseline,status:'passed'},results:[]})
  for(const [error,reason,next] of [
    ['Claude subscription usage limit reached. Retry after it resets.','subscription_quota','wait_for_subscription_reset'],
    ['gemini: login_required','provider_login_required','reauthenticate_provider_locally'],
    ['codex: personal_login_or_quota_unverified','subscription_unverified','check_subscription_locally']
  ]){
    save({error})
    const before=read()
    for(const row of [await call('progress',activity),(await call('inbox',{projectId})).activities.find(item=>item.id===id)]){
      assert.equal(row.id,id)
      assert.equal(row.stage,'simplify')
      assert.equal(row.reason,reason)
      assert.equal(row.next,next)
      assert.equal(row.execution.originalId,'original')
      assert.equal(row.execution.parentId,'prior')
      assert.equal(row.execution.stageResult,'unconfirmed')
      assert.equal(row.execution.localTests,'passed')
      assert.equal(row.execution.effectiveModel,null)
      assert.equal(row.execution.humanDecision,'none')
      assert.ok(!JSON.stringify(row).includes(grant))
    }
    assert.deepEqual(read(),before)
  }
  save({status:'awaiting_plan_approval',stage:'plan',error:null,testEvidence:{baseline:'old',status:'passed'},
    results:[{stage:'plan',baseline,requestedRuntime:{provider:'claude',model:'claude-sonnet-4'},
      reportedModel:'claude-sonnet-4-5',result:{summary:'private text'}}]})
  const row=await call('progress',activity)
  assert.equal(row.reason,'approval_pending')
  assert.equal(row.execution.localTests,'unverified')
  assert.equal(row.execution.stageResult,'recorded')
  assert.equal(row.execution.humanDecision,'pending')
  assert.equal(row.execution.provider,'claude')
  assert.equal(row.execution.effectiveModel,'claude-sonnet-4-5')
  assert.equal(row.execution.requestedModel,'claude-sonnet-4')
  assert.ok(!JSON.stringify(row).includes('private text'))
  save({subscriptionGrantDigest:digest(['other',projectId]),status:'failed',error:'sensitive failure text',results:[]})
  const other=await call('progress',activity)
  assert.equal(other.reason,'originating_connection_required')
  assert.equal(other.next,'use_originating_connection_or_review_locally')
  assert.ok(!JSON.stringify(other).includes('sensitive failure text'))
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.eligible,[])
  assert.ok(diagnosis.blockers.includes('originating_connection_required'))
  assert.equal(diagnosis.next,other.next)
  assert.equal(calls.length,0)
})

test('mobile inbox binds expiry to the displayed activity revision and never accepts an expired answer',async t=>{
  const {activity,read,save,ui,call,calls}=await recoveryFixture(t)
  const {projectId,id}=activity
  const {mobileDecisions}=await import('../factory/mobile-decisions.mjs')
  let clock=100
  const plan={digest:digest('plan'),summary:'Review fixture',paths:['file.txt']}
  save({status:'awaiting_plan_approval',stage:'plan',plan})
  const row=await call('progress',activity)
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),
    elicitInput:async()=>{clock+=15*60*1000;return {action:'accept',content:{authorize:true}}}},()=>clock)
  ui.mobile=mobile
  mobile.set(projectId,true)
  const expire=async(name,args)=>{
    ui.confirm=(label,packet,context)=>mobile.confirm(label,packet,new AbortController().signal,
      ui.tr,'factory_'+name,undefined,context)
    await assert.rejects(call(name,args),error=>error.name==='TimeoutError' || error.code==='uncertain')
    assert.equal(mobile.status(projectId).reopen.tool,'factory_'+name)
  }
  const inbox=async()=>(await call('inbox',{projectId})).activities.find(item=>item.id===id)
  await expire('acknowledge',{...activity,revision:row.revision})
  assert.equal((await inbox()).execution.humanDecision,'pending','read receipt must not expire the plan')
  assert.equal((await call('progress',activity)).reason,'approval_pending')
  await expire('decision',activity)
  assert.equal((await inbox()).revision,row.revision)
  assert.equal((await inbox()).execution.humanDecision,'expired')
  assert.equal((await call('progress',activity)).next,'request_fresh_form')
  assert.equal(read().status,'awaiting_plan_approval')
  assert.equal(read().plan.approval,undefined)
  save({plan:{...plan,digest:digest('replacement')}})
  assert.equal((await inbox()).revision,row.revision)
  assert.equal((await inbox()).execution.humanDecision,'pending','a different plan at the same revision is independent')
  save({plan,attempts:read().attempts+1})
  assert.equal((await inbox()).execution.humanDecision,'pending')
  assert.equal(calls.length,0)
})

for(const revoked of [false,true,'custom','default','cancel'])test('mobile release shares a plan decision while preserving origin consent, revoked '+revoked,async t=>{
  const {app,activity,read,call,ctx,save}=await guidePlanningFixture(t)
  if(typeof revoked==='string')save({requestedConduct:'manual'})
  await call('decision',activity)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const task=read()
  assert.equal(task.status,'awaiting_plan_approval')
  const {projectId}=activity
  const client=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
  const preview=await app.command('factory.mobile-preview',{client,selected:[projectId]})
  const grant=await app.command('factory.mobile-apply',{client,selected:preview.selected,digest:preview.digest,confirm:true})
  const {mobileDecisions}=await import('../factory/mobile-decisions.mjs')
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({requestedSchema})=>{
    if(requestedSchema.properties.next)return {action:'accept',content:{next:true}}
    assert.deepEqual(requestedSchema.properties.authorize.enum,['Cancel','Confirm'])
    if(revoked===true)writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
    if(revoked==='cancel')return {action:'cancel'}
    return {action:'accept',content:{authorize:'Confirm',...(revoked==='custom' && {note:'Custom approval'})}}
  }})
  mobile.sync(projectId,grant)
  const ui={tr:(_,en)=>en,mobile,confirm:(label,packet)=>mobile.confirm(label,packet,new AbortController().signal,(_,en)=>en,'factory_decision')}
  const command=(name,input)=>app.command(name,name==='task.approve-plan'?{...input,mobileDecision:mobile.authorization(client,projectId)}:input)
  const approve=()=>dispatch({...ctx,client,command,ui},'factory_decision',{...activity,manageHere:true})
  const stopped=revoked===true || revoked==='cancel'
  if(stopped)await assert.rejects(approve())
  else assert.equal((await approve()).acted,true)
  if(revoked==='custom')assert.equal(read().plan.approval.note,'Custom approval')
  if(revoked==='default')assert.equal(read().plan.approval.note,'I reviewed the displayed action and scope.')
  assert.equal(read().subscriptionGrantDigest,task.subscriptionGrantDigest)
  assert.equal(read().status,stopped?'awaiting_plan_approval':'queued')
})

test('factory_activities and factory_inbox page oversized results by exact UTF-8 bytes with bound cursors',async t=>{
  const {app,ctx,project,projects,call}=fixture(t)
  const other='second-shared-project',budget=90000
  projects.push(project.id,other)
  const size=value=>Buffer.byteLength(JSON.stringify(value),'utf8')
  const make=(i,note='ação 漢字 🚀 '.repeat(250))=>({id:'activity-'+String(i).padStart(3,'0'),
    status:i%3?'awaiting_plan_approval':'completed',stage:i%3?'plan':'done',title:'Synthetic '+i,
    next:i%3?'plan_approval':'read_report',reason:null,revision:'revision-'+i,updatedAt:'2026-12-22T00:00:00.000Z',timing:{note}})
  let rows=Array.from({length:60},(_,i)=>make(i))
  const sent=[],searches=[]
  let readFirst=false
  const real=ctx.command
  ctx.command=async(name,input)=>{
    if(name==='task.search-goals'){searches.push(input);return {ids:rows.filter((_,i)=>i%2).map(row=>row.id)}}
    if(!['factory.activities','factory.inbox'].includes(name))return real(name,input)
    sent.push([name,input])
    return rows.map((row,i)=>name==='factory.inbox'?{...row,unread:!(readFirst && i===0)}:row)
  }
  const walk=async(tool,args={})=>{
    const pages=[]
    let cursor
    do {
      const page=await call(tool,{projectId:project.id,...args,...(cursor && {cursor})})
      assert(size(page)<=budget,tool)
      pages.push(page)
      cursor=page.nextCursor
    } while(cursor)
    return pages
  }
  for(const tool of ['activities','inbox']){
    const expected=rows.map(row=>tool==='inbox'?{...row,unread:true}:row)
    const pages=await walk(tool)
    assert(pages.length>=3,tool)
    assert(pages.every(page=>Object.hasOwn(page,'nextCursor') && !Object.hasOwn(page,'total')))
    assert.deepEqual(pages.flatMap(page=>page.activities),expected)
    const counted=await walk(tool,{count:true})
    assert(counted.every(page=>page.total===60))
    assert.deepEqual(counted.flatMap(page=>page.activities),expected)
    for(const {nextCursor} of pages.slice(0,-1)){
      const decoded=Buffer.from(nextCursor,'hex').toString('utf8')
      assert(!decoded.includes(project.id) && !decoded.includes('Synthetic'))
    }
  }
  assert(sent.every(([name,input])=>Object.keys(input).join()===(name==='factory.inbox'?'projectId':'projectId,detail')))
  const filtered=await walk('inbox',{compact:true,status:['completed'],goal:'needle',count:true})
  const chosen=rows.filter((row,i)=>i%2 && row.status==='completed')
  assert.deepEqual(searches.at(-1),{projectId:project.id,query:'needle'})
  assert.equal(filtered.length,1)
  assert.equal(filtered[0].total,chosen.length)
  assert.deepEqual(filtered[0].activities,chosen.map(({id,status,stage,title,next,reason,revision,updatedAt})=>
    ({id,status,stage,title,next,reason,revision,updatedAt,unread:true})))
  assert(!JSON.stringify(filtered).includes('needle'))
  const goalPages=await walk('activities',{goal:'needle'})
  assert(goalPages.length>=2)
  const goalCursor=goalPages[0].nextCursor
  assert.equal(typeof goalCursor,'string')
  const decodedGoal=Buffer.from(goalCursor,'hex').toString('utf8')
  assert(!goalCursor.includes('needle') && !decodedGoal.includes('needle') && !decodedGoal.includes(project.id))
  assert.deepEqual(goalPages.flatMap(page=>page.activities),rows.filter((_,i)=>i%2))
  assert.deepEqual((await call('activities',{projectId:project.id,cursor:goalCursor,goal:' needle '})).activities,goalPages[1].activities)
  const {nextCursor:cursor}=await call('activities',{projectId:project.id})
  const invalid=/Invalid cursor/
  await assert.rejects(call('activities',{projectId:project.id,cursor:cursor.slice(0,-1)+(cursor.at(-1)==='0'?'1':'0')}),invalid)
  await assert.rejects(call('activities',{projectId:other,cursor}),invalid)
  await assert.rejects(call('inbox',{projectId:project.id,cursor}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor,compact:true}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor,status:['completed']}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor,goal:'needle'}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor:goalCursor,goal:'other'}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor:goalCursor}),invalid)
  await assert.rejects(call('activities',{projectId:project.id,cursor:'zz'}),/Invalid input/)
  const {nextCursor:statusCursor}=await call('activities',{projectId:project.id,status:['completed','awaiting_plan_approval']})
  assert.equal(typeof statusCursor,'string')
  assert((await call('activities',{projectId:project.id,cursor:statusCursor,status:['awaiting_plan_approval','completed']})).activities.length>0)
  const {nextCursor:inboxCursor}=await call('inbox',{projectId:project.id})
  assert.equal(typeof inboxCursor,'string')
  readFirst=true
  await assert.rejects(call('inbox',{projectId:project.id,cursor:inboxCursor}),/Results changed/)
  assert.equal((await call('inbox',{projectId:project.id})).activities[0].unread,false)
  readFirst=false
  rows=rows.map((row,i)=>i===0?{...row,revision:'revision-changed'}:row)
  await assert.rejects(call('activities',{projectId:project.id,cursor}),/Results changed/)
  assert.equal((await call('activities',{projectId:project.id})).activities[0].revision,'revision-changed')
  const before=sent.length
  await assert.rejects(call('activities',{projectId:'unshared-project'}),/Unauthorized/)
  await assert.rejects(call('inbox',{projectId:'unshared-project',cursor}),/Unauthorized/)
  assert.equal(sent.length,before)
  rows=[make(0,'🚀'.repeat(30000))]
  for(const tool of ['activities','inbox']){
    await assert.rejects(call(tool,{projectId:project.id}),/compact=true/)
    const page=await call(tool,{projectId:project.id,compact:true})
    assert.deepEqual(page.activities.map(row=>row.id),[rows[0].id])
    assert.equal(page.nextCursor,null)
  }
  rows=[make(1,'ação'),make(2,'漢字')]
  assert.deepEqual(await call('activities',{projectId:project.id}),{activities:rows})
  assert.deepEqual(await call('inbox',{projectId:project.id}),{activities:rows.map(row=>({...row,unread:true}))})
  assert.deepEqual(await call('activities',{projectId:project.id,count:true}),{activities:rows,nextCursor:null,total:2})
  ctx.command=real
  assert(Array.isArray(await app.command('factory.activities',{projectId:project.id,detail:true})))
  assert(Array.isArray(await app.command('factory.inbox',{projectId:project.id})))
})
