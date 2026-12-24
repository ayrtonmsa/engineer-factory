import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {digest,workspaceDigest,writeJson} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {prepareProposal,decideProposal,proposalDigest} from '../src/proposals.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import {reviewRequiringDecision,runQueuedRecovery,recoveryFixture,displayedExecution,operations,approvedRecoveryPlan,guidePlanningFixture,omitFixtureGuide,hookRecoveryFixture} from './assistant-fixture.mjs'

test('administrative documentation scope requires the originating grant and the observed digest',async t=>{
  const {app,activity,read,save,call,ui,ctx,requests}=await recoveryFixture(t)
  const task=read()
  const instructionDigest=app.store.get('snapshots',task.snapshotId).digest
  const plan=approvedRecoveryPlan(task,{instructionDigest})
  const stage='documentation-check'
  const other={status:'required',paths:['README.md'],targets:['Describe the fixture'],reason:'Guide update',evidence:['file.txt']}
  const result={paths:other.paths,questions:[],findings:[],proposals:[],documentation:{openApi:plan.documentation.openApi,other}}
  const {documentationScopeHold}=await import('../src/documentation.mjs')
  const current={...task,plan,stage,stageIndex:task.stages.indexOf(stage),status:'revision_required',error:documentationScopeHold,
    results:[{stage,baseline:task.baseline,result}]}
  const grantDigest=digest([ctx.client,task.projectId])
  app.workflows.bindSubscriptionStart(current,{startDigest:'fixture',grantDigest,modelDigest:digest(current.project.activityModel ?? {}),
    recipients:[{stage:'documentation',provider:'codex'}],verifyGrant:()=>{}})
  save(current)
  const before=read()
  const input={...activity,operation:'scope-preview'}
  const preview=await call('decision',input)
  assert.deepEqual(preview.added,['README.md'])
  assert.equal(preview.priorDigest,plan.digest)
  assert.equal(JSON.stringify(preview).includes(task.cwd),false)
  assert.deepEqual(read(),before)
  assert.equal((await call('diagnose',activity)).operation,'scope-preview')
  for(const extra of [{confirm:true},{assistantClient:ctx.client},{paths:['other.md']},{note:'Model supplied'}]){
    await assert.rejects(call('decision',{...input,...extra}))
  }
  const amend={...activity,operation:'scope-amend',digest:preview.digest}
  await assert.rejects(call('decision',{...amend,digest:'0'.repeat(64)}))
  await assert.rejects(dispatch({...ctx,client:'engineer-factory-1111111111111111'},'factory_decision',amend))
  ui.confirm=()=>false
  await assert.rejects(call('decision',amend),Closed)
  assert.deepEqual(read(),before)
  ui.confirm=()=>{save({title:'Changed during review'});return {note:'Reviewed'}}
  await assert.rejects(call('decision',amend))
  assert.equal(requests.includes('task.scope-amend'),false)
  save(before)
  ui.confirm=(_,packet)=>{
    assert.equal(packet.details.preview.digest,preview.digest)
    assert.equal(packet.details.preview.currentPlan.digest,plan.digest)
    return {note:'Reviewed the fixture extension'}
  }
  const send=ctx.command
  ctx.command=async(name,...args)=>{
    const value=await send(name,...args)
    if(name==='task.scope-amend')throw Object.assign(new Error('Lost response'),{code:'service_unavailable'})
    return value
  }
  await assert.rejects(call('decision',amend),error=>error.code==='uncertain')
  assert.equal(requests.filter(name=>name==='task.scope-amend').length,1)
  assert.equal(read().plan.approval.actor,'mcp_operator')
  assert.equal(read().stage,'documentation')
  await assert.rejects(call('decision',amend))
  assert.equal(requests.filter(name=>name==='task.scope-amend').length,1)
})

test('automatic planning previews the conditional guide provider and preserves a revoked grant',async t=>{
  const {app,activity,read,save,call,ctx,ui,probes,input}=await guidePlanningFixture(t)
  const preview=await app.command('task.start-preview',input)
  assert(preview.selection.stages.some(item=>item.stage==='documentation' && item.provider==='gemini' && item.conditional))
  assert(probes.includes('gemini'))
  save({requestedConduct:'manual'})
  const manual=await app.command('task.start-preview',input)
  assert.equal(manual.selection.stages.some(item=>item.stage==='documentation'),false)
  await assert.rejects(app.command('task.start',{...input,startDigest:preview.startDigest}))
  ui.confirm=()=>{writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[]);return true}
  await assert.rejects(call('resume',activity))
  assert.equal(read().status,'draft')
})

test('protected planning omits only an unavailable optional guide recipient and binds availability changes',async t=>{
  const {app,activity,read,save,calls,input,unavailable,probes}=await guidePlanningFixture(t)
  const preview=()=>app.command('task.start-preview',input)
  const start=displayed=>app.command('task.start',{...input,startDigest:displayed.startDigest})
  const available=await preview()
  assert.equal(available.startDigest,digest(available.selection))
  assert(available.selection.stages.some(row=>row.stage==='documentation' && row.provider==='gemini' && row.conditional))
  unavailable.add('gemini')
  await assert.rejects(start(available),/selection changed/)
  const omitted=await preview()
  assert.deepEqual(omitted.blocked,[])
  assert.equal(omitted.startDigest,digest(omitted.selection))
  assert.notEqual(omitted.startDigest,available.startDigest)
  assert.deepEqual(omitted.selection.stages,available.selection.stages.filter(row=>row.stage!=='documentation'))
  assert(!omitted.selection.stages.some(row=>row.provider==='gemini'))
  unavailable.clear()
  await assert.rejects(start(omitted),/selection changed/)
  assert.equal(read().status,'draft')
  assert.equal(read().subscriptionRecipients,undefined)
  assert.equal(calls.length,0)
  assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))

  unavailable.add('gemini')
  const {project}=read()
  save({project:{...project,providerPolicy:{provider:'codex',stages:{documentation:'gemini',review:'gemini'}}}})
  const shared=await preview()
  assert(shared.blocked.some(row=>row.stage==='review' && row.provider==='gemini'))
  await assert.rejects(start(shared),/provider unavailable/)
  assert.equal(read().status,'draft')
  save({project})
  const current=await preview()
  assert.deepEqual(current.blocked,[])
  await start(current)
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.subscriptionStartDigest,current.startDigest)
  assert.deepEqual(queued.subscriptionRecipients,current.selection.stages.map(({stage,provider})=>({stage,provider})))
  assert(!queued.subscriptionRecipients.some(row=>row.stage==='documentation' || row.provider==='gemini'))
  assert(probes.includes('gemini'))
  unavailable.clear()
  await runQueuedRecovery(app)
  const planned=read()
  assert.equal(planned.status,'awaiting_plan_approval',planned.error)
  assert.equal(planned.plan.guideOffer,undefined)
  assert.deepEqual(calls.map(call=>call.project.provider),['codex'])
  assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
    .map(event=>[event.data.stage,event.data.provider]),[['plan','codex']])
  await assert.rejects(app.command('task.approve-plan',{id:activity.id,digest:planned.plan.digest,conduct:'automatic',
    note:'Try an unconfirmed recipient',guideSelection:{digest:planned.plan.digest,paths:['docs/OTHER.md']}}))
  assert.equal(read().plan.approval,undefined)
})

for(const choice of ['second','none','cancel','stale','revoked','access'])test('administrative mobile guide selection '+choice,async t=>{
  const {mobileDecisions}=await import('../factory/mobile-decisions.mjs')
  const {app,activity,read,save,call,ctx,ui,requests,calls}=await guidePlanningFixture(t)
  await call('decision',activity)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const planned=read()
  assert.equal(planned.status,'awaiting_plan_approval',planned.error)
  const {plan}=planned
  const {files,provider}=plan.guideOffer
  assert.equal(provider,'gemini')
  assert.deepEqual(files.map(file=>file.path),['docs/HOW_TO_USE.md','docs/OTHER.md'])
  assert(planned.subscriptionRecipients.some(row=>row.stage==='documentation' && row.provider===provider))
  let finalForms=0
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({requestedSchema})=>{
    const fields=requestedSchema.properties
    if(fields.next)return {action:'accept',content:{next:true}}
    finalForms++
    assert(requestedSchema.required.includes('authorize'))
    assert.deepEqual(Object.keys(fields).filter(key=>key.startsWith('pickGuide')),['pickGuide0','pickGuide1'])
    for(const [index,file] of files.entries()){
      const field=fields['pickGuide'+index]
      assert.equal(field.default,false)
      assert(field.title.endsWith(file.path))
    }
    if(choice==='stale'){
      const {digest:recorded,...body}=plan
      assert.equal(recorded,digest(body))
      body.summary='Revised fixture plan'
      save({plan:{...body,digest:digest(body)}})
    }
    if(choice==='revoked')mobile.set(activity.projectId,false)
    if(choice==='access')writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
    if(choice==='cancel')return {action:'cancel'}
    return {action:'accept',content:{authorize:fields.authorize.enum.at(-1),note:'Reviewed the displayed guides',pickGuide0:false,pickGuide1:choice!=='none'}}
  }})
  mobile.set(activity.projectId,true)
  ui.mobile=mobile
  ui.confirm=(label,packet)=>{
    assert.equal(packet.details.interactive,'guides')
    assert.equal(packet.details.plan.digest,plan.digest)
    return mobile.confirm(label,packet,new AbortController().signal,ui.tr,'factory_decision')
  }
  const formClosed=choice==='cancel' || choice==='revoked'
  if(formClosed || choice==='stale' || choice==='access'){
    await assert.rejects(call('decision',activity),error=>formClosed?error instanceof Closed:error.code==='changed')
    assert.equal(read().status,'awaiting_plan_approval')
    assert.equal(read().plan.approval,undefined)
    if(choice==='stale')assert.notEqual(read().plan.digest,plan.digest)
    if(formClosed)assert(!requests.includes('task.approve-plan'))
  }else{
    assert.equal((await call('decision',activity)).acted,true)
    const {approval}=read().plan
    assert.equal(approval.digest,plan.digest)
    assert.equal(approval.conduct,'automatic')
    assert.equal(requests.filter(name=>name==='task.approve-plan').length,1)
    if(choice==='none')assert.equal(approval.guideConsent,undefined)
    else{
      const consent=approval.guideConsent
      assert.deepEqual(consent.files,[files[1]])
      assert.equal(consent.taskId,activity.id)
      assert.equal(consent.planDigest,plan.digest)
      assert.equal(consent.baseline,planned.baseline)
      assert.equal(consent.instructionDigest,plan.instructionDigest)
      assert.equal(consent.provider,provider)
      assert.equal(consent.grant,digest([ctx.client,activity.projectId]))
      assert.equal(consent.source,'mcp_operator')
    }
  }
  assert.equal(finalForms,1)
  assert.equal(calls.length,1)
})

for(const name of ['resume','answer'])test(name+' binds conditional documentation recipients before reconciliation',async t=>{
  let unavailable=true
  const probes=[]
  const {app,call,activity,read,save,ui,requests,calls}=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const task=read()
  const stage='documentation-check'
  const plan=approvedRecoveryPlan(task,{other:true})
  const project={...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini',openapi:'claude'}}}
  save({...operations[name].patch,stage,stageIndex:task.stages.indexOf(stage),plan,project})
  assert(read().stageIndex>=0)
  assert(!read().stages.includes('documentation'))
  const input={...activity,...operations[name].fields}
  let dialogs=0,preview
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
  const before=read()
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert(probes.includes('gemini') && !probes.includes('claude'))
  assert.equal(dialogs,0)
  assert.deepEqual(read(),before)
  unavailable=false
  await assert.rejects(call(name,input),Closed)
  const recipient=preview.selection.stages.find(row=>row.stage==='documentation')
  assert.equal(recipient.provider,'gemini')
  assert.equal(recipient.conditional,true)
  assert.equal(recipient.trigger,'documentation-check')
  const next={...read(),documentation:plan.documentation}
  app.workflows.next(next)
  assert.equal(next.stage,recipient.stage)
  assert.equal(next.status,'queued')
  const previous=preview.startDigest
  save({plan:approvedRecoveryPlan(task,{openApi:true,other:true})})
  await assert.rejects(call(name,input),Closed)
  assert.notEqual(preview.startDigest,previous)
  assert(preview.selection.stages.some(row=>row.stage==='openapi' && row.conditional && row.provider==='claude'))
  assert(probes.includes('claude'))
  const omitted=await omitFixtureGuide(app,task)
  app.store.put('tasks',{...before,plan:omitted.plan,proposalIds:omitted.proposalIds,documentationDecisions:omitted.documentationDecisions})
  probes.length=0
  await assert.rejects(call(name,input),Closed)
  assert(!preview.selection.stages.some(row=>row.stage==='documentation'))
  assert(!probes.includes('gemini'))
  app.store.put('tasks',{...before,project:{...project,providerPolicy:{provider:'codex',stages:{documentation:'openai-compatible'}}}})
  const blocked=await call('diagnose',activity)
  assert.deepEqual(blocked.blockers,['execution_provider'])
  assert.equal(blocked.next,'review_subscription_providers_locally')
  assert(!blocked.eligible.includes('factory_'+name))
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert.equal(dialogs,3)
  assert(!probes.includes('openai-compatible'))
  assert(!requests.includes(operations[name].command))
  assert.equal(calls.length,0)
  save({project})
  ui.confirm=()=>{save({project:{...project,providerPolicy:{provider:'codex',stages:{documentation:'claude'}}}});return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert(!requests.includes(operations[name].command))
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(item=>item===operations[name].command).length,1)
})

for(const name of ['resume','answer'])test(name+' distinguishes stationary documentation from a later assessment after edits',async t=>{
  const probes=[]
  const {app,call,activity,read,save,ui,requests,calls}=await recoveryFixture(t,async provider=>{
    probes.push(provider);return {status:'ready'}
  })
  const task=read()
  const plan=approvedRecoveryPlan(task,{other:true})
  const project={...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini',remediate:'claude'}}}
  const omitted=await omitFixtureGuide(app,task)
  const [decision]=omitted.documentationDecisions
  const stage='documentation-check'
  const index=task.stages.indexOf(stage)
  assert(index>=0)
  const configured={...task,...operations[name].patch,stage,stageIndex:index,plan:omitted.plan,project,proposalIds:omitted.proposalIds,
    documentationDecisions:[decision],lintBeforeReview:true,delegateLintFixes:true,
    autoConduct:false,delegateProposals:false}
  const input={...activity,...operations[name].fields}
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
  const check=async(patch,expected)=>{
    app.store.put('tasks',{...configured,...patch})
    const before=read()
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    const rows=preview.selection.stages.filter(row=>row.stage==='documentation')
    assert.equal(rows.length,Number(expected))
    assert.equal(probes.includes('gemini'),expected)
    if(expected){assert.equal(rows[0].provider,'gemini');assert.equal(rows[0].conditional,true)}
    assert.deepEqual(read(),before)
    return preview.startDigest
  }
  const stationary=await check({},false)
  await check({stages:task.stages.toSpliced(index+1,0,'documentation')},false)
  await check({documentationDecisions:[{...decision,baseline:'older-baseline'}]},true)
  await check({documentationDecisions:[{...decision,paths:['another-guide.md']}]},true)
  await check({stage:'simplify',stageIndex:task.stages.indexOf('simplify')},false)
  await check({stage:'execute',stageIndex:task.stages.indexOf('execute')},true)
  const delegated={autoConduct:true,delegateProposals:true}
  const rejected=await check(delegated,false)
  assert.notEqual(rejected,stationary)
  assert(!preview.selection.stages.some(row=>row.trigger==='delegated_findings'))
  assert(!probes.includes('claude'))
  // An independently approved plan without a rejection can still delegate corrections.
  assert.notEqual(await check({...delegated,plan,proposalIds:[],documentationDecisions:[]},true),stationary)
  assert(preview.selection.stages.some(row=>row.stage==='remediate' && row.provider==='claude'))
  assert(probes.includes('claude'))
  await check({...delegated,remediationRounds:task.limits.maxRemediationRounds},false)
  await check({...delegated,delegateProposals:false},false)
  const {digest:unused,approval:ignored,...body}=plan
  const docsOnly={...body,paths:['guide.md']}
  const key=digest(docsOnly)
  await check({...delegated,plan:{...docsOnly,digest:key,approval:{digest:key}}},false)
  assert(!probes.includes('claude'))
  assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
  assert.equal(calls.length,0)
  assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
})

for(const [stage,kind] of [['plan','feature-decompose'],['review','feature-split-prs']]){
  test('resume includes '+kind+' only when the frozen analysis can be scheduled',async t=>{
    const probes=[]
    let unavailable=false
    const {app,call,activity,read,save,ui,repository,requests,calls,ctx}=await recoveryFixture(t,async provider=>{
      probes.push(provider)
      return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
    })
    const task=read()
    const project={...task.project,providerPolicy:{provider:'codex',stages:{[kind]:'gemini'}}}
    save({status:'interrupted',stage,stageIndex:task.stages.indexOf(stage),project,splitPolicy:true,
      plan:stage==='review'?approvedRecoveryPlan(task):null})
    assert(read().stageIndex>=0)
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
    const check=async(expected,provider='gemini')=>{
      probes.length=0
      const before=read(),previous=dialogs
      assert((await call('diagnose',activity)).eligible.includes('factory_resume'))
      await assert.rejects(call('resume',activity),Closed)
      assert.equal(dialogs,previous+1)
      const matches=preview.selection.stages.filter(row=>row.stage===kind)
      assert.equal(matches.length,Number(expected))
      assert.equal(probes.includes('gemini'),expected && provider==='gemini')
      if(expected){
        assert.equal(matches[0].conditional,true)
        assert.equal(matches[0].trigger,'split_assessment')
        assert.equal(matches[0].provider,provider)
      }
      assert.deepEqual(read(),before)
    }
    await check(false)
    const directory=join(repository,'skills','repo-'+kind)
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Synthetic feature analysis')
    const selected={...project,instructionPaths:['AGENTS.md','skills']}
    const frozen=snapshot(selected)
    app.store.put('snapshots',frozen)
    save({project:selected,snapshotId:frozen.id})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    await check(true)
    const previousTask=read()
    for(const profile of ['fix-code-review','hotfix']){
      save({profile,draftConnection:digest([ctx.client,activity.projectId])})
      await check(profile!=='hotfix')
    }
    save({profile:previousTask.profile,draftConnection:previousTask.draftConnection})
    const budget=(remaining,provider='gemini',cap)=>{
      const limits={...task.limits,maxAttempts:task.attempts+remaining,
        ...(cap && {maxCallsPerProvider:cap,tokenPolicy:'pause_before_call'})}
      save({limits,project:{...selected,providerPolicy:{provider:'codex',stages:{[kind]:provider}}}})
    }
    unavailable=true
    budget(1)
    await check(false)
    budget(2)
    probes.length=0
    const blocked=read(),previous=dialogs
    await assert.rejects(call('resume',activity),error=>error.code==='subscription')
    assert(probes.includes('gemini'))
    assert.equal(dialogs,previous)
    assert.deepEqual(read(),blocked)
    unavailable=false
    await check(true)
    budget(1,'openai-compatible')
    await check(false)
    assert(!probes.includes('openai-compatible'))
    budget(2,'codex',1)
    await check(false,'codex')
    budget(2,'codex',2)
    await check(true,'codex')
    budget(2,'gemini',1)
    await check(true)
    if(stage==='review'){
      save({stage:'quality',stageIndex:task.stages.indexOf('quality')})
      budget(2)
      await check(false)
      budget(3)
      await check(true)
      save({stage,stageIndex:task.stages.indexOf(stage)})
    }
    app.store.event(read(),'runtime_selected',{attemptId:'prior-split-provider-call',stage:'plan',provider:'gemini'})
    budget(2,'gemini',1)
    await check(false)
    budget(2,'gemini',2)
    await check(true)
    assert.equal(calls.length,0)
    assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.attemptId),
      ['prior-split-provider-call'])
    save({project:selected,limits:task.limits})
    const candidate=read()
    assert.equal(app.workflows.scheduleSplit(candidate,{splitAssessment:{recommended:true,reason:'Fixture',evidence:['file.txt']}},stage),true)
    assert.equal(candidate.stage,kind)
    save({splitPolicy:false})
    await check(false)
    save({splitPolicy:true,splitParentId:'fixture-parent'})
    await check(false)
    save({splitParentId:null,splitChecks:[{kind,baseline:task.baseline}],lintBeforeReview:false})
    await check(false)
    save({splitChecks:[],project:{...selected,providerPolicy:{provider:'codex',stages:{[kind]:'openai-compatible'}}}})
    assert.equal((await call('diagnose',activity)).next,'review_subscription_providers_locally')
    await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
    assert(!requests.includes('task.start') && !requests.includes('task.stop'))
  })
}

for(const name of ['resume','answer']){
  for(const required of [false,true])test(name+' finishes understanding without authorizing a delegated repair, required='+required,async t=>{
    const probes=[]
    const explanation={objective:'Explain the fixture',changes:'Review file.txt',decisions:'Keep the approved scope',
      flow:'Explain the delivery',troubleshooting:'Inspect the fixture',validation:'Synthetic evidence',risks:'Fixture only',questions:'No open questions'}
    const finding={title:'Check the explanation',rootCauseKey:'explanation-check',severity:'required',remediationSkill:'repo-execute',
      priority:'medium',disposition:'must_fix_in_scope',category:'Fixture',location:'file.txt',reason:'Fixture decision',
      reproduction:'Inspect file.txt',prComment:'Please review the fixture.',evidence:['file.txt'],recommendation:'Review locally'}
    const results=[{summary:'Synthetic explanation',paths:['file.txt'],questions:[],proposals:[],findings:required?[finding]:[],
      validationGaps:[],understanding:explanation}]
    const {app,activity,read,save,call,ui,calls,requests}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },results)
    const task=read()
    const stage='understanding'
    const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible',documentation:'gemini'}}}
    save({...operations[name].patch,stage,stageIndex:task.stages.indexOf(stage),project,nativeHookCheckpoint:null})
    assert.equal(read().stageIndex,task.stages.length-1)
    assert(read().autoConduct && read().delegateProposals)
    const diagnosis=await call('diagnose',activity)
    assert(diagnosis.eligible.includes('factory_'+name))
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
    await call(name,{...activity,...operations[name].fields})
    assert.deepEqual(preview.selection.stages.map(row=>[row.stage,row.provider]),[[stage,'codex']])
    assert.deepEqual([...new Set(probes)],['codex'])
    assert.equal(requests.filter(item=>item===operations[name].command).length,1)
    await runQueuedRecovery(app)
    assert.equal(read().status,required?'awaiting_findings_decision':'ready_for_manual_review',read().error)
    assert.equal(read().remediationRounds,0)
    assert.equal(calls.length,1)
    assert.equal(calls[0].project.provider,'codex')
    assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),[stage])
    assert(!requests.includes('task.stop'))
  })

  for(const remaining of [1,2])test(name+' checks the attempt needed before delegated repair with '+remaining+' attempts left',async t=>{
    const probes=[]
    const results=[reviewRequiringDecision('Correct the fixture','attempt-boundary')]
    if(remaining===2)results.push({summary:'Synthetic repair question',paths:[],questions:['Confirm the fixture repair'],proposals:[],findings:[],validationGaps:[]})
    const {app,activity,read,save,call,ui,calls,requests}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },results)
    const task=read()
    const projectFor=provider=>({...task.project,providerPolicy:{provider:'codex',stages:{remediate:provider,simplify:'openai-compatible'}}})
    save({...operations[name].patch,attempts:task.limits.maxAttempts-remaining,project:projectFor('openai-compatible'),splitPolicy:false})
    const before=read()
    assert.equal(before.stage,'review')
    assert(before.autoConduct && before.delegateProposals && before.remediationRounds<before.limits.maxRemediationRounds)
    const input={...activity,...operations[name].fields}
    const diagnosis=await call('diagnose',activity)
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    if(remaining===2){
      assert.deepEqual(diagnosis.blockers,['execution_provider'])
      await assert.rejects(call(name,input),error=>error.code==='unavailable')
      assert.equal(dialogs,0)
      assert.deepEqual(read(),before)
      save({project:projectFor('gemini')})
    }else assert(diagnosis.eligible.includes('factory_'+name))
    await call(name,input)
    assert.equal(dialogs,1)
    assert.equal(requests.filter(item=>item===operations[name].command).length,1)
    assert.equal(preview.selection.stages.some(row=>row.stage==='remediate' && row.trigger==='delegated_findings'),remaining===2)
    assert(!preview.selection.stages.some(row=>['simplify','documentation-check','quality'].includes(row.stage)))
    assert.equal(probes.includes('gemini'),remaining===2)
    assert(!probes.includes('openai-compatible'))
    await runQueuedRecovery(app)
    const finished=read()
    assert.equal(finished.status,remaining===1?'awaiting_findings_decision':'awaiting_answers',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.remediationRounds,remaining-1)
    assert.deepEqual(calls.map(input=>input.project.provider),remaining===1?['codex']:['codex','gemini'])
    assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      remaining===1?['review']:['review','remediate'])
    assert(!requests.includes('task.stop'))
  })
}

for(const name of ['resume','answer'])test(name+' includes delegated findings and their reconciliation without changing the route',async t=>{
  const probes=[]
  const {app,call,activity,read,save,ui,requests}=await recoveryFixture(t,async provider=>{
    probes.push(provider);return {status:'ready'}
  })
  const task=read()
  const plan=approvedRecoveryPlan(task,{other:true})
  const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',documentation:'claude'}}}
  save({...operations[name].patch,stage:'review',stageIndex:task.stages.indexOf('review'),plan,project,
    autoConduct:true,delegateProposals:true,lintBeforeReview:false})
  const input={...activity,...operations[name].fields}
  const configured=read()
  assert(configured.stageIndex>=0 && configured.limits.maxRemediationRounds>0)
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
  await assert.rejects(call(name,input),Closed)
  assert.deepEqual(read(),configured)
  const conditional=preview.selection.stages.filter(row=>row.conditional)
  const expectedProviders={remediate:'gemini',simplify:'codex','documentation-check':'codex',documentation:'claude',quality:'codex'}
  for(const [stage,provider] of Object.entries(expectedProviders)){
    assert.equal(conditional.find(row=>row.stage===stage)?.provider,provider,stage)
  }
  assert(probes.includes('gemini') && probes.includes('claude'))
  for(const patch of [{autoConduct:false},{delegateProposals:false},{remediationRounds:configured.limits.maxRemediationRounds}]){
    app.store.put('tasks',{...configured,...patch})
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.trigger==='delegated_findings'))
    assert(!probes.includes('gemini') && !probes.includes('claude'))
  }
  app.store.put('tasks',{...configured,project:{...project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}})
  assert.equal((await call('diagnose',activity)).next,'review_subscription_providers_locally')
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  app.store.put('tasks',{...configured,limits:{...configured.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
  app.store.event(read(),'runtime_selected',{attemptId:'prior-delegated-call',stage:'remediate',provider:'gemini'})
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await assert.rejects(call(name,input),error=>error.code==='budget')
  assert(!requests.includes(operations[name].command))
})

test('an omitted guide stays rejected until a separately authorized edit changes the assessment baseline',async t=>{
  const results=[]
  const {app,activity,read,save,call,ui,calls,requests}=await recoveryFixture(t,undefined,results)
  const task=read()
  const implementation=prepareProposal(app.store,task,task.project,task.cwd,{
    title:'Change fixture',reason:'Create a reviewed change',changes:[{path:'file.txt',content:'reviewed'}]
  },['file.txt'])
  const applied=decideProposal(app.store,implementation,'approve',implementation.digest,'Approve fixture implementation')
  const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',documentation:'claude'}}}
  const omitted=await omitFixtureGuide(app,{...task,project,baseline:workspaceDigest(task.cwd),proposalIds:[applied.id],lintBeforeReview:false})
  const decision=omitted.documentationDecisions[0]
  save({status:'interrupted',autoConduct:true,delegateProposals:true})
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
  results.push({summary:'Fixture review',paths:[],questions:[],proposals:[],validationGaps:[],findings:[{
    title:'Correct the fixture',rootCauseKey:'manual-fixture-correction',severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Correct the approved implementation'}]})
  await call('resume',activity)
  assert(!preview.selection.stages.some(row=>['remediate','documentation'].includes(row.stage)))
  await app.workflows.perform(read(),new AbortController())
  app.workflows.conduct(read())
  assert.equal(read().status,'awaiting_findings_decision')
  assert.equal(read().remediationRounds,0)
  assert.equal(calls.length,1)
  await app.command('task.findings',{id:task.id,decision:'remediate',note:'Authorize this implementation correction'})
  assert.equal(read().stage,'remediate')
  save({status:'interrupted'})
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
  await assert.rejects(call('resume',activity),Closed)
  assert(preview.selection.stages.some(row=>row.stage==='remediate' && row.provider==='gemini'))
  assert(preview.selection.stages.some(row=>row.stage==='documentation' && row.provider==='claude' && row.conditional))
  const correction=prepareProposal(app.store,read(),project,task.cwd,{
    title:'Correct fixture',reason:'Resolve the selected finding',changes:[{path:'file.txt',content:'corrected'}]
  },['file.txt'])
  save({status:'awaiting_changes_approval',proposalIds:[...read().proposalIds,correction.id]})
  app.workflows.conduct(read())
  assert.equal(app.store.get('proposals',correction.id).status,'pending')
  await app.command('proposal.decide',{id:correction.id,digest:correction.digest,decision:'approve',note:'Approve the selected change'})
  const corrected=read()
  assert.notEqual(corrected.baseline,decision.baseline)
  assert.equal(corrected.baseline,workspaceDigest(task.cwd))
  assert.equal(app.store.get('proposals',decision.proposalId).status,'rejected')
  assert.deepEqual(corrected.documentationDecisions,[decision])
  const assessment={...corrected,stage:'documentation-check',stageIndex:corrected.stages.indexOf('documentation-check'),documentation:omitted.plan.documentation}
  app.workflows.next(assessment)
  assert.equal(assessment.stage,'documentation')
  assert.equal(requests.filter(item=>item==='task.start').length,1)
  assert.equal(calls.length,1)
})

for(const name of ['resume','answer']){
  for(const [path,classification,recipient,short] of [
    ['internal/fixture.js','boundary_change','quality',false],
    ['internal/fixture.js','existing_pattern','quality',true],
    ['types.d.ts','existing_pattern','documentation-check',false],
    ['module.ts','existing_pattern','documentation-check',true],
    ['literal.ts','existing_pattern','documentation-check',false],
  ])test(name+' checks the minimum route to '+recipient+' for '+path+' as '+classification,async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,calls,requests}=await recoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    const internal=recipient==='quality'
    const before=internal?'export function value() {\n  return 1\n}\n':'const prior = 1\nexport const value = prior\n'
    const after=internal?before.replace('return 1','return 2'):path==='literal.ts'?before.replace('1','2'):before.replaceAll('prior','candidate')
    if(internal)mkdirSync(join(task.cwd,'internal'),{recursive:true})
    writeFileSync(join(task.cwd,path),before)
    const baseline=workspaceDigest(task.cwd)
    const frozen=app.store.get('snapshots',task.snapshotId)
    const plan=approvedRecoveryPlan({...task,baseline},{implementation:[path],instructionDigest:frozen.digest,
      patternChecks:[{path,classification,precedentPath:path,reason:'Synthetic pattern assessment',evidence:[path]}]})
    const {approval,digest:recorded,...body}=plan
    assert.equal(approval.digest,recorded)
    assert.equal(digest(body),recorded)
    const proposal=prepareProposal(app.store,task,task.project,task.cwd,{
      title:'Prepare the reviewed module',reason:'Exercise the recovery route',changes:[{path,content:after}]
    },plan.paths)
    const applied=decideProposal(app.store,proposal,'approve',proposal.digest,'Approve the synthetic module change')
    assert.equal(applied.status,'applied')
    assert.equal(applied.decision.digest,proposalDigest(applied))
    assert.equal(applied.changes[0].before,before)
    if(!internal){
      const {privateRenameEvidence}=await import('../src/private-renames.mjs')
      assert.equal(Boolean(privateRenameEvidence(path,before,after)),short)
    }
    const current=workspaceDigest(task.cwd)
    const clean={summary:'Synthetic assessment',paths:[path],questions:[],findings:[],proposals:[],validationGaps:[],uncertainties:[]}
    const results=[{stage:'simplify',baseline:current,result:clean},
      {stage:'documentation-check',baseline:current,result:{...clean,documentation:plan.documentation}}]
    const stage='review'
    const input={...activity,...operations[name].fields}
    const projectFor=provider=>({...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',[recipient]:provider}}})
    save({...operations[name].patch,stage,stageIndex:task.stages.indexOf(stage),baseline:current,plan,
      documentation:plan.documentation,results,risk:'green',autoConduct:true,delegateProposals:true,
      lintBeforeReview:!internal,testBeforeReview:false,splitPolicy:false,proposalIds:[applied.id],
      nativeHookCheckpoint:{stage,baseline:current,applied:[{id:applied.id,digest:applied.digest}]}})
    assert.doesNotThrow(()=>app.workflows.verifyHookRecovery(read()))
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
    const check=async(remaining,expected,provider='claude')=>{
      save({project:projectFor(provider),limits:{...task.limits,maxAttempts:task.attempts+remaining}})
      probes.length=0
      const original=read(),previous=dialogs
      const diagnosis=await call('diagnose',activity)
      if(expected && provider==='openai-compatible'){
        assert.deepEqual(diagnosis.blockers,['execution_provider'])
        await assert.rejects(call(name,input),error=>error.code==='unavailable')
        assert.equal(dialogs,previous)
        assert.equal(probes.length,0)
      }else{
        assert(diagnosis.eligible.includes('factory_'+name))
        await assert.rejects(call(name,input),Closed)
        assert.equal(dialogs,previous+1)
        const rows=preview.selection.stages.filter(row=>row.conditional)
        assert(rows.some(row=>row.stage==='remediate' && row.provider==='gemini'))
        assert(rows.some(row=>row.stage==='simplify' && row.provider==='codex'))
        assert.equal(rows.filter(row=>row.stage===recipient).length,Number(expected))
        if(expected)assert.equal(rows.find(row=>row.stage===recipient).provider,provider)
        assert.equal(probes.includes(provider),expected)
        assert(probes.includes('codex') && probes.includes('gemini'))
      }
      assert.deepEqual(read(),original)
    }
    await check(3,short)
    await check(3,short,'openai-compatible')
    await check(internal?5:4,true)
    if(internal && short){
      save({results:[{...results[0],baseline:'stale'},results[1]]})
      await check(3,false)
      save({results:[results[0],{...results[1],result:{...results[1].result,validationGaps:['Pending evidence']}}]})
      await check(3,false)
    }
    assert.equal(calls.length,0)
    assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
    assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
  })

  test(name+' budgets each delegated reconciliation recipient independently',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,calls,requests}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },[],{other:false})
    const task=read()
    const input={...activity,...operations[name].fields}
    const stages={remediate:'gemini',simplify:'claude','documentation-check':'codex',quality:'gemini'}
    const projectFor=overrides=>({...task.project,providerPolicy:{provider:'codex',stages:{...stages,...overrides}}})
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
    const check=async(remaining,expected,overrides={},cap)=>{
      const limits={...task.limits,maxAttempts:task.attempts+remaining,...(cap && {maxCallsPerProvider:cap,tokenPolicy:'pause_before_call'})}
      save({...operations[name].patch,project:projectFor(overrides),limits,splitPolicy:false})
      probes.length=0
      const before=read()
      const previous=dialogs
      const diagnosis=await call('diagnose',activity)
      assert(diagnosis.eligible.includes('factory_'+name))
      await assert.rejects(call(name,input),Closed)
      assert.equal(dialogs,previous+1)
      const rows=preview.selection.stages.filter(row=>row.conditional)
      assert.deepEqual(rows.map(row=>row.stage).sort(),[...expected].sort())
      for(const row of rows)assert.equal(row.provider,overrides[row.stage] || stages[row.stage])
      assert.deepEqual([...new Set(probes)].sort(),[...new Set(['codex',...rows.map(row=>row.provider)])].sort())
      assert.deepEqual(read(),before)
      return preview.startDigest
    }
    const two=await check(2,['remediate'])
    assert(!probes.includes('claude'))
    assert.notEqual(await check(3,['remediate','simplify']),two)
    await check(4,['remediate','simplify','documentation-check'])
    await check(5,['remediate','simplify','documentation-check','quality'])
    // The review consumes the only Codex reservation before simplify can run.
    await check(5,['remediate'],{simplify:'codex','documentation-check':'claude'},1)
    assert(!probes.includes('claude'))
    await check(5,['remediate','simplify','documentation-check','quality'],{simplify:'codex','documentation-check':'claude'},2)
    await check(5,[],{remediate:'codex'},1)
    assert(!probes.includes('claude') && !probes.includes('gemini'))
    save({project:projectFor({simplify:'openai-compatible'}),limits:{...task.limits,maxAttempts:task.attempts+3}})
    probes.length=0
    const before=read(),previous=dialogs
    assert.deepEqual((await call('diagnose',activity)).blockers,['execution_provider'])
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,previous)
    assert.equal(probes.length,0)
    assert.deepEqual(read(),before)
    assert.equal(calls.length,0)
    assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
    assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
  })

  test(name+' keeps the shorter documentation repair and direct assessment routes',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,calls,requests}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',documentation:'claude',quality:'claude'}}}
    const input={...activity,...operations[name].fields}
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
    const check=async(remaining,patch={})=>{
      save({...operations[name].patch,project,splitPolicy:false,limits:{...task.limits,maxAttempts:task.attempts+remaining},...patch})
      const before=read()
      probes.length=0
      await assert.rejects(call(name,input),Closed)
      assert.deepEqual(read(),before)
      return preview.selection.stages.filter(row=>row.conditional).map(row=>row.stage)
    }
    const two=await check(2)
    assert(two.includes('documentation') && two.includes('remediate'))
    assert(!two.includes('quality') && !two.includes('simplify'))
    const three=await check(3)
    assert(three.includes('quality') && three.includes('simplify'))
    assert(!three.includes('documentation-check'))
    const direct={stage:'documentation-check',stageIndex:task.stages.indexOf('documentation-check'),nativeHookCheckpoint:null,
      autoConduct:false,project:{...task.project,providerPolicy:{provider:'codex',stages:{documentation:'claude'}}}}
    assert(!(await check(1,direct)).includes('documentation'))
    assert(!probes.includes('claude'))
    assert((await check(2,direct)).includes('documentation'))
    assert(probes.includes('claude'))
    assert.equal(calls.length,0)
    assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
    assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
  })

  for(const stage of ['quality','review','simplify'])test(name+' respects implementation Markdown ownership in '+stage,async t=>{
    const probes=[]
    const path='implementation.md'
    const result=reviewRequiringDecision('Correct the Markdown fixture','markdown-owner')
    Object.assign(result.findings[0],{repairPaths:[path],evidence:[path],priority:'medium',category:'Fixture',disposition:'must_fix_in_scope'})
    const results=[result]
    if(stage==='simplify')results.push({summary:'Confirm the Markdown correction',paths:[],questions:['Confirm the repair'],proposals:[],findings:[],validationGaps:[]})
    const {app,call,activity,read,save,ui,calls,requests}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },results,{implementation:[path],other:false})
    const task=read()
    const input={...activity,...operations[name].fields}
    const projectFor=provider=>({...task.project,providerPolicy:{provider:'codex',stages:{remediate:provider}}})
    const patch={...operations[name].patch,stage,stageIndex:task.stages.indexOf(stage),splitPolicy:false,
      nativeHookCheckpoint:{...task.nativeHookCheckpoint,stage},project:projectFor('openai-compatible')}
    save(patch)
    assert(read().stageIndex>=0)
    assert.doesNotThrow(()=>app.workflows.verifyHookRecovery(read()))
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    if(stage!=='simplify'){
      // A second, non-Markdown implementation path makes grouped remediation possible.
      const mixed=approvedRecoveryPlan(task,{implementation:[path,'file.txt']})
      save({plan:mixed,documentation:mixed.documentation})
    }
    assert.deepEqual((await call('diagnose',activity)).blockers,['execution_provider'])
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,0)
    save(stage==='simplify' ? {project:projectFor('gemini')} : {plan:task.plan,documentation:task.documentation})
    assert.equal(probes.length,0)
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    await call(name,input)
    assert.equal(dialogs,1)
    assert.equal(requests.filter(command=>command===operations[name].command).length,1)
    assert(!requests.includes('task.stop'))
    assert(!probes.includes('openai-compatible'))
    assert.equal(probes.includes('gemini'),stage==='simplify')
    assert.equal(preview.selection.stages.some(row=>row.stage==='remediate' && row.trigger==='delegated_findings'),stage==='simplify')
    await runQueuedRecovery(app)
    const finished=read()
    const events=app.store.events(activity.id)
    if(stage==='simplify'){
      assert.equal(finished.status,'awaiting_answers',finished.error || finished.automaticHold)
      assert.equal(finished.remediationRounds,1)
      assert.deepEqual(calls.map(call=>call.project.provider),['codex','gemini'])
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),['simplify','remediate'])
    }else{
      assert.equal(finished.status,'awaiting_findings_decision',finished.error)
      assert.equal(finished.automaticHoldContext?.kind,'finding_scope')
      assert.equal(finished.remediationRounds,0)
      assert.deepEqual(calls.map(call=>call.project.provider),['codex'])
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),[stage])
      assert.equal(events.filter(event=>event.type==='automatic_action_held' && event.data.kind==='finding_scope').length,1)
    }
    assert.equal(results.length,0)
  })
}
