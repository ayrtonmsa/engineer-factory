import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {makeSut,makeFactorySut,paused} from './parity-fixture.mjs'
import {digest,git,workspaceDigest,writeJson} from '../src/files.mjs'
import {profiles} from '../src/profiles.mjs'
import {documentationScopeHold} from '../src/documentation.mjs'
import {dispatch,tools} from '../factory/assistant-actions.mjs'
import {administrativeSender,boundCatalog,remotePrompt,remoteWrites} from '../factory/assistant-remote.mjs'
import {mobileDecisions,mobilePrompt,remoteDecisions} from '../factory/mobile-decisions.mjs'
import {Closed,commandError} from '../factory/local-dialog.mjs'

const client='engineer-factory-0123456789abcdef'
const other='engineer-factory-fedcba9876543210'
const tr=(_,en)=>en
function fixture(t){
  const sut=makeSut(t)
  const {app,task,project}=sut
  const projectId=project.id,id=task.id
  const grant=(name,shared=[projectId])=>{
    const folder=join(app.store.root,'clients',name)
    writeJson(join(folder,'grant.json'),{name,active:true})
    writeJson(join(folder,'projects.json'),shared)
  }
  grant(client)
  const read=()=>app.store.get('tasks',id)
  const save=patch=>app.store.put('tasks',{...read(),...patch})
  save({draftConnection:digest([client,projectId]),workspaceValidation:{version:1,status:'checked'}})
  const requests=[],forms=[]
  const ui={tr,confirm:async(label,packet)=>{forms.push({label,packet});return true}}
  const send=async(name,input)=>{
    requests.push({name,input:structuredClone(input)})
    if(name==='factory.templates')return []
    return app.command(name,input)
  }
  const ctx={client,scope:()=>[projectId],ui,command:send}
  const call=(name,extra={})=>dispatch(ctx,'factory_'+name,{projectId,id,...extra})
  return {...sut,client,projectId,id,read,save,send,call,ctx,ui,grant,requests,forms}
}
function translateHttpErrors(sut){
  sut.ctx.command=async(name,input)=>{
    try {return await sut.send(name,input)}
    catch(error){
      const response={status:400,json:async()=>({error:error.message})}
      const code=await commandError(response,name,input)
      throw Object.assign(new Error(code),{code})
    }
  }
}
function review(sut){
  const {baseline}=paused(sut)
  const results=['quality','review'].map(stage=>({stage,baseline,result:{summary:'Synthetic assessment',questions:['Which contract?'],
    validationGaps:[],findings:[{rootCauseKey:'contract',title:'Contract',severity:'required',evidence:['file.txt'],recommendation:'Confirm intent'}]}}))
  sut.save({stage:'done',results})
}
async function response(sut){
  const report=(await sut.app.command('task.report',{id:sut.id})).reviewReport
  return {digest:report.digest,subject:'Which contract?',text:'The current contract applies.',source:'Synthetic author'}
}
function predecessor(sut){
  const {app,projectId,save}=sut
  const workspace=app.projects.workspace(projectId,'HEAD')
  const task=app.workflows.create({projectId,workspaceId:workspace.id,profile:'feature',goal:'Synthetic predecessor'})
  const prior={...task,status:'ready_for_manual_review',stage:'done',finalDigest:task.baseline,workspaceValidation:{version:1,status:'checked'}}
  app.store.put('tasks',prior)
  save({dependencies:[prior.id]})
  return prior
}
async function isolated(sut,overrides={}){
  const {app,read,save,projectId,id}=sut
  const cwd=read().cwd
  mkdirSync(join(cwd,'tests'),{recursive:true})
  writeFileSync(join(cwd,'tests','example.test.mjs'),'Synthetic fixture only')
  save({baseline:workspaceDigest(cwd)})
  const dependencies=app.workflows.workspaceDependencies
  const resolve=dependencies.context.bind(dependencies)
  dependencies.focusedSandboxProbe=async()=>true
  dependencies.context=(current,...args)=>{
    const context=resolve(current,...args)
    return {...context,tools:{...context.tools,isolated:{status:'ready',reason:'binary_resolved',command:'node'}}}
  }
  const runs=[]
  app.workflows.focusedTestRunner=async(...args)=>{
    runs.push(args)
    return {exitCode:0,durationMs:2,stdout:'PRIVATE_STDOUT',stderr:'PRIVATE_STDERR'}
  }
  await app.command('project.test-recipes',{id:projectId,isolated:{command:'node',args:['--test','{paths}'],
    pathPattern:'example[.]test[.]mjs$',timeoutMs:600000,prerequisites:'Synthetic offline fixture',...overrides}})
  const report=await app.command('task.validation-check',{id})
  assert.equal(report.checks.isolated.status,'ready')
  return runs
}

test('remote discovery covers every inventory operation and creation route without granting access',async t=>{
  const {ctx,projectId,app,project,call}=fixture(t)
  app.store.put('projects',{...project,customActivities:[{id:'custom-read',target:'read',steps:[]},{id:'custom-write',target:'workspace',steps:[]}]})
  const capabilities=await dispatch(ctx,'factory_capabilities',{})
  const catalog=await dispatch(ctx,'factory_catalog',{projectId})
  const commandsByTool={replay:'task.replay',tests_preview:'task.tests.preview',integrate:'task.integrate',
    review_response:'task.review-response',tests_run:'task.tests.run'}
  for(const [name,command] of Object.entries(commandsByTool)){
    const tool=tools.find(item=>item.name==='factory_'+name)
    assert.ok(capabilities.tools.includes(tool.name))
    assert.equal(tool.inputSchema.additionalProperties,false)
    const readOnly=['replay','tests_preview'].includes(name)
    assert.equal(tool.annotations.readOnlyHint,readOnly)
    for(const result of [capabilities,catalog]){
      const entry=result.remoteCoverage.operations[command]
      assert.equal(entry.tool,tool.name)
      assert.equal(entry.mode,readOnly?'direct':'interactive_decision')
    }
    for(const extra of [{confirm:true},{assistantClient:other},{operatorDigest:'f'.repeat(64)},{mobileDecision:{}},{manageHere:true}]){
      const valid=name==='integrate'?{note:'Already integrated'}:name==='review_response'?{digest:'b'.repeat(64),subject:'a',text:'b',source:'c'}:
        name==='tests_run'?{digest:'b'.repeat(64)}:{}
      await assert.rejects(call(name,{...valid,...extra}),{code:'invalid_fields'})
    }
  }
  const inventory=readFileSync(new URL('../docs/OPERATION_INVENTORY.md',import.meta.url),'utf8')
  const commands=[...inventory.matchAll(/^\| `([^`]+)` \|/gm)].map(row=>row[1])
  assert.ok(commands.length>200)
  for(const result of [capabilities,catalog]){
    const coverage=result.remoteCoverage
    assert.equal(coverage.supported,true)
    for(const name of [...commands,'factory.capabilities','task.agent-review','full-auto.start','factory.mobile-apply']){
      const entry=coverage.operations[name]
      assert.ok(entry,name)
      assert.ok(['direct','draft','interactive_decision','local_only'].includes(entry.mode),name)
      assert.ok(entry.reason && entry.prerequisite,name)
      if(entry.tool)assert.ok(capabilities.tools.includes(entry.tool),entry.tool)
    }
    for(const {id} of profiles)assert.ok(coverage.profiles[id],id)
    for(const kind of tools.find(tool=>tool.name==='factory_create').inputSchema.properties.kind.enum)assert.ok(coverage.profiles[kind],kind)
    for(const name of ['auth.start','local.select','full-auto.enrollment-enable','git.publish','pr.publish','task.merge-validation-run'])
      assert.equal(coverage.operations[name].mode,'local_only')
    assert.equal(coverage.profiles.hotfix.mode,'draft')
  }
  assert.equal(catalog.creation.length,profiles.length)
  for(const {id,target} of profiles){
    const creation=catalog.creation.find(item=>item.id===id)
    const profile=catalog.remoteCoverage.profiles[id]
    assert.equal(creation.target,target)
    assert.equal(creation.route,['feature','code-review'].includes(id)?'create_and_start':'confirmed_draft')
    assert.equal(profile.mode,creation.route==='confirmed_draft'?'draft':'interactive_decision')
    assert.deepEqual(profile.requirements,creation.requirements)
  }
  assert.deepEqual(catalog.remoteCoverage.profiles.feature.requirements,['revision','workspaceBranch'])
  assert.deepEqual(catalog.remoteCoverage.profiles['fix-code-review'].requirements,['revision','parentTaskId','findingIds'])
  assert.equal(catalog.remoteCoverage.profiles['custom:custom-read'].mode,'local_only')
  assert.equal(catalog.remoteCoverage.profiles['custom:custom-write'].mode,'draft')
  const send=ctx.command
  ctx.command=async(name,input)=>{
    const value=await send(name,input)
    if(name==='factory.capabilities')delete value.remoteOperations
    return value
  }
  assert.equal((await dispatch(ctx,'factory_capabilities',{})).remoteCoverage.operations['task.tests.run'].mode,'local_only')
  await assert.rejects(call('replay'),{code:'remote_support'})
})

for(const support of ['current','without routing','incompatible'])test('discovery matches recovery dispatch for '+support+' service',async t=>{
  const sut=fixture(t)
  sut.save({draftConnection:null})
  const service=await sut.app.command('factory.capabilities')
  if(support==='without routing')delete service.activityRouting
  if(support==='incompatible')service.administrativeRevision=2
  let previews=0
  sut.ctx.command=async(name,input)=>{
    if(name==='factory.capabilities')return service
    if(name==='task.change-model-preview'){
      previews++
      return {blocked:'synthetic_destination_unavailable'}
    }
    return sut.send(name,input)
  }
  const capabilities=await dispatch(sut.ctx,'factory_capabilities',{})
  const catalog=await dispatch(sut.ctx,'factory_catalog',{projectId:sut.projectId})
  const routing=support==='current'
  const compatible=support!=='incompatible'
  const routes=[
    ['task.change-model-preview','direct','factory_change_model',routing],
    ['task.change-model','interactive_decision','factory_change_model',routing],
    ['task.scope-preview','direct','factory_decision',compatible],
    ['task.scope-amend','interactive_decision','factory_decision',compatible],
    ['task.delivery-check','direct','factory_delivery_check',compatible],
    ['task.delivery-close-preview','direct','factory_delivery_check',compatible],
    ['task.delivery-close','interactive_decision','factory_delivery_close',compatible],
  ]
  assert.equal(capabilities.recovery.includes('factory_change_model'),routing)
  for(const {remoteCoverage:{operations}} of [capabilities,catalog]){
    for(const [name,mode,tool,available] of routes){
      const entry=operations[name]
      assert.equal(entry.mode,available?mode:'local_only',name)
      assert.equal(entry.tool,available?tool:undefined,name)
      if(!available)assert.match(entry.prerequisite,/reconnect/,name)
    }
    if(compatible)assert.match(operations['task.scope-preview'].prerequisite,/Originating connection/)
    if(compatible){
      assert.match(operations['task.delivery-close'].prerequisite,/local desktop dialog only/)
      for(const name of ['task.delivery-check','task.delivery-close-preview'])assert.match(operations[name].prerequisite,/Shared project/)
    }
    assert.equal(operations['task.inspect'].mode,'direct')
    for(const name of ['task.answer','task.resume-output','task.revise-plan','task.evidence','task.intake-plan-preview','task.intake-plan-prepare','task.tests.run'])
      assert.equal(operations[name].mode,support==='incompatible'?'local_only':'interactive_decision')
    const starts=compatible?['factory_decision','factory_create','factory_review_batch','factory_resume']:['factory_create','factory_review_batch']
    for(const [name,expected] of [
      ['task.start',starts],
      ['task.start-preview',compatible?[...starts,'factory_answer']:starts],
      ['task.budget',compatible?['factory_budget','factory_decision']:['factory_decision']],
      ['task.intake-resolve',compatible?['factory_answer','factory_decision']:['factory_decision']],
      ...['task.plan-retry-preview','task.plan-retry-prepare'].map(name=>[name,compatible?['factory_resume','factory_decision']:['factory_decision']]),
    ]){
      const entry=operations[name]
      assert.equal(entry.mode,'interactive_decision',name)
      assert.equal(entry.tool,expected[0],name)
      assert.deepEqual(entry.routes.map(route=>route.tool),expected,name)
      assert.equal(entry.prerequisite,entry.routes[0].prerequisite)
      assert.ok(entry.routes.every(route=>route.prerequisite && capabilities.tools.includes(route.tool)),name)
    }
    if(support==='incompatible')for(const name of ['task.approve-plan','full-auto.start'])
      assert.equal(operations[name].mode,'local_only')
    for(const [name,mode] of [['settings.activity-preview','direct'],['settings.activity-apply','interactive_decision']]){
      const entry=operations[name]
      const expected=compatible?['factory_token_defaults','factory_configure']:['factory_configure']
      assert.equal(entry.mode,compatible?mode:'interactive_decision',name)
      assert.equal(entry.tool,expected[0],name)
      assert.deepEqual(entry.routes.map(route=>route.tool),expected,name)
      assert.equal(entry.prerequisite,entry.routes[0].prerequisite)
      assert.match(entry.routes.at(-1).prerequisite,/Budget defaults for new activities/)
      assert.ok(entry.routes.every(route=>route.prerequisite && capabilities.tools.includes(route.tool)),name)
    }
  }
  assert.equal(remoteDecisions.supported.includes('factory_delivery_close'),false)
  assert.equal(remoteDecisions.remoteOnly.includes('factory_delivery_close'),false)
  assert.ok(capabilities.tools.includes('factory_delivery_check'))
  assert.ok(capabilities.tools.includes('factory_delivery_close'))
  if(!compatible){
    const projectId=sut.projectId,ids=[sut.id]
    for(const input of [{projectId},{projectId,ids}])await assert.rejects(dispatch(sut.ctx,'factory_delivery_check',input),{code:'incompatible'})
    await assert.rejects(dispatch(sut.ctx,'factory_delivery_close',{projectId,ids,selectedIds:ids,digest:'a'.repeat(64),note:'Review closure'}),{code:'incompatible'})
    assert.equal(sut.requests.some(request=>request.name.startsWith('task.delivery-')),false)
  }
  if(routing)assert.equal((await sut.call('change_model',{previewOnly:true})).blocked,'synthetic_destination_unavailable')
  else await assert.rejects(sut.call('change_model',{previewOnly:true}),{code:'incompatible'})
  assert.equal(previews,routing?1:0)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.calls.length,0)
})

async function mismatchedDiscovery(sut){
  sut.ctx.sessionVersion='999.0.0'
  const capabilities=await dispatch(sut.ctx,'factory_capabilities',{})
  const catalog=await dispatch(sut.ctx,'factory_catalog',{projectId:sut.projectId})
  assert.equal(capabilities.status,'version_mismatch')
  assert.deepEqual(capabilities.recovery,[])
  assert.deepEqual(catalog.remoteCoverage.operations,capabilities.remoteCoverage.operations)
  return capabilities.remoteCoverage.operations
}

for(const tool of ['factory_create','factory_review_batch'])test(tool+' retains confirmed creation starts during a version mismatch',async t=>{
  const sut=fixture(t)
  const {ctx,projectId,forms}=sut
  const operations=await mismatchedDiscovery(sut)
  const url='https://github.com/example/fixture/pull/1'
  const id='synthetic-review'
  const selection={id,projectId,assistantGrant:digest([client,projectId])}
  const startDigest=digest(selection),starts=[]
  ctx.command=async(name,input)=>{
    if(name==='source.import')return {id:'source',items:[{url}],errors:[]}
    if(name==='git.prepare-imported-pr')return {id:'snapshot',headSha:'synthetic',digest:'snapshot'}
    if(name==='factory.match-pr')return null
    if(name==='task.create')return {id}
    if(name==='task.progress')return {}
    if(name==='task.start-preview' || name==='task.start'){
      starts.push({name,input,confirmations:forms.length})
      return name==='task.start-preview'?{selection,startDigest,blocked:[]}:{id}
    }
    return sut.send(name,input)
  }
  const args={projectId,goal:'Synthetic PR review',...(tool==='factory_create'?{kind:'pr',url}:{urls:[url]})}
  const result=await dispatch(ctx,tool,args)
  assert.equal(tool==='factory_create'?result.status:result.rows[0].status,'started')
  assert.deepEqual(starts.map(row=>row.name),['task.start-preview','task.start'])
  for(const {name,input} of starts){
    assert.ok(operations[name].routes.some(route=>route.tool===tool))
    assert.equal(operations[name].routes.some(route=>route.tool==='factory_decision'),false)
    assert.equal(input.assistantClient,client)
    assert.equal(input.projectId,projectId)
    assert.equal(input.id,id)
    assert.equal(input.reviewDelegation,true)
  }
  assert.equal(starts[1].input.startDigest,startDigest)
  assert.equal(starts[1].confirmations,starts[0].confirmations+1)
  const displayed=forms[starts[0].confirmations].packet.details
  const approved=tool==='factory_create'?displayed:displayed[0].preview
  assert.deepEqual(approved.selection,selection)
  assert.equal(approved.startDigest,starts[1].input.startDigest)
  assert.equal(sut.calls.length,0)
})

for(const [operation,recovery,extra] of [
  ['task.budget','budget',{limits:{maxAttempts:3},note:'Increase attempts'}],
  ['task.intake-resolve','answer',{questionId:'question',text:'Synthetic answer'}],
  ['task.plan-retry-prepare','resume',{note:'Retry planning'}],
])test('factory_decision retains the conditional '+operation+' route during a version mismatch',async t=>{
  const sut=fixture(t)
  const operations=await mismatchedDiscovery(sut)
  const {ctx,id,projectId,ui}=sut
  const intake=operation==='task.intake-resolve',retry=operation==='task.plan-retry-prepare'
  const task={...sut.read(),status:intake?'awaiting_answers':retry?'failed':'blocked',stage:intake?'intake':'plan',
    plan:null,limits:{tokens:'unlimited',maxAttempts:2},questions:['Which option?'],
    questionCheckpoints:[{id:'question',stage:'intake',status:'open',text:'Which option?'}]}
  const operatorDigest=digest(task),budget={exhausted:operation==='task.budget',stopReason:'attempts',
    attempts:2,limits:task.limits,usage:{budgetTokens:0},digest:digest(task.limits)}
  const retryPreview={taskId:id,projectId,stage:'plan',stateDigest:operatorDigest,limits:task.limits}
  const retryDigest=digest(retryPreview)
  const requests=[]
  ui.entry=label=>label.startsWith('New limit')?'3':'Synthetic operator note'
  ctx.command=async(name,input)=>{
    if(name==='factory.activities')return [{id,status:task.status,stage:task.stage}]
    if(name==='task.inspect')return {task,operatorDigest,budget}
    if(name==='task.plan-retry-preview'){
      requests.push({name,input})
      return {...retryPreview,digest:retryDigest}
    }
    if(name===operation){requests.push({name,input,confirmed:sut.forms.length});return {id}}
    return sut.send(name,input)
  }
  await assert.rejects(sut.call(recovery,extra),{code:'incompatible'})
  assert.equal(requests.length,0)
  assert.equal(sut.forms.length,0)
  assert.deepEqual(await sut.call('decision'),{id,acted:true})
  assert.deepEqual(requests.map(row=>row.name),retry?['task.plan-retry-preview',operation]:[operation])
  for(const {name} of requests){
    assert.equal(operations[name].tool,'factory_decision')
    assert.match(operations[name].prerequisite,/Omit operation/)
  }
  const {input,confirmed}=requests.at(-1)
  assert.equal(confirmed,1)
  assert.equal(input.projectId,projectId)
  assert.equal(input.taskId??input.id,id)
  if(retry){
    const displayed=sut.forms[0].packet.details
    assert.notEqual(retryDigest,operatorDigest)
    assert.equal(displayed.stateDigest,operatorDigest)
    assert.equal(displayed.digest,retryDigest)
    assert.equal(input.digest,displayed.digest)
    assert.equal(input.acceptRuntime,true)
  } else assert.equal(input.operatorDigest,operatorDigest)
  if(intake)assert.equal(input.questionId,'question')
  if(operation==='task.budget')assert.equal(input.digest,budget.digest)
  else assert.equal(input.confirm,true)
  assert.equal(sut.calls.length,0)
})

test('a version mismatch still blocks starting an existing draft through factory_decision',async t=>{
  const sut=fixture(t)
  const operations=await mismatchedDiscovery(sut)
  sut.ctx.command=(name,input)=>name==='task.progress'?{}:sut.send(name,input)
  await assert.rejects(sut.call('decision'),{code:'incompatible'})
  assert.equal(operations['task.start'].routes.some(route=>route.tool==='factory_decision'),false)
  assert.equal(sut.requests.some(row=>['task.start-preview','task.start'].includes(row.name)),false)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.calls.length,0)
})

test('scope preview requires a compatible service and the originating connection',async t=>{
  const sut=fixture(t)
  const task=sut.read(),stage='documentation-check'
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  const unused={status:'not_applicable',paths:[],targets:[],reason:'No initial documentation change',evidence:['file.txt']}
  const body={baseline:task.baseline,instructionDigest,summary:'Synthetic plan',externalArtifacts:[],paths:['file.txt'],
    documentation:{openApi:unused,other:unused}}
  const planDigest=digest(body)
  const plan={...body,digest:planDigest,approval:{digest:planDigest,note:'Synthetic approval'}}
  const otherDocs={status:'required',paths:['README.md'],targets:['Describe the fixture'],reason:'Guide update',evidence:['file.txt']}
  const result={paths:otherDocs.paths,questions:[],findings:[],proposals:[],documentation:{openApi:unused,other:otherDocs}}
  const current={...task,draftConnection:null,plan,stage,stageIndex:task.stages.indexOf(stage),status:'revision_required',
    error:documentationScopeHold,results:[{stage,baseline:task.baseline,result}]}
  sut.app.workflows.bindSubscriptionStart(current,{startDigest:'fixture',grantDigest:digest([client,sut.projectId]),
    modelDigest:digest(current.project.activityModel ?? {}),recipients:[{stage:'documentation',provider:'codex'}],verifyGrant:()=>{}})
  sut.save(current)
  const before=sut.read()
  const preview=()=>sut.call('decision',{operation:'scope-preview'})
  const service=await sut.app.command('factory.capabilities')
  sut.ctx.command=(name,input)=>name==='factory.capabilities'?{...service,administrativeRevision:2}:sut.send(name,input)
  await assert.rejects(preview(),{code:'incompatible'})
  sut.ctx.command=sut.send
  sut.grant(other)
  sut.ctx.client=other
  await assert.rejects(preview(),{code:'scope_required'})
  assert.equal(sut.requests.some(row=>row.name==='task.scope-preview'),false)
  sut.ctx.client=client
  const displayed=await preview()
  assert.deepEqual(displayed.added,['README.md'])
  assert.equal(displayed.priorDigest,planDigest)
  const forwarded=sut.requests.filter(row=>row.name==='task.scope-preview')
  assert.equal(forwarded.length,1)
  assert.equal(forwarded[0].input.assistantClient,client)
  assert.equal(forwarded[0].input.operatorDigest,digest(before))
  assert.deepEqual(sut.read(),before)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.calls.length,0)
})

test('the standard server reserves acknowledgment for Factory Reviews instead of inbox revisions',async t=>{
  const {app,root}=makeFactorySut(t)
  const {id:projectId}=app.projects.save({repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md']})
  const task=app.workflows.create({projectId,profile:'question',goal:'Synthetic inbox activity'})
  app.store.put('tasks',{...task,status:'blocked'})
  const ctx={client,scope:()=>[projectId],ui:{tr,confirm:async()=>true},command:(name,input)=>app.command(name,input)}
  const {activities:[row]}=await dispatch(ctx,'factory_inbox',{projectId})
  assert.equal(row.unread,true)
  const capabilities=await dispatch(ctx,'factory_capabilities',{})
  const catalog=await dispatch(ctx,'factory_catalog',{projectId})
  for(const result of [capabilities,catalog]){
    const entry=result.remoteCoverage.operations['factory.acknowledge']
    assert.equal(entry.mode,'local_only')
    assert.equal(entry.tool,undefined)
    assert.match(entry.reason,/Factory Review/)
    assert.match(entry.prerequisite,/inbox/)
  }
  await assert.rejects(dispatch(ctx,'factory_acknowledge',{projectId,id:row.id,revision:row.revision}),
    error=>error.code==='ENOENT' && error.path===app.store.path('factory-reviews',row.id))
  assert.equal((await app.command('factory.inbox',{projectId}))[0].unread,true)
  assert.equal(app.store.list('activity-receipts').length,0)
})

test('replay exposes bounded recognized fields and no raw journal values',async t=>{
  const {app,call,read,ctx,send,root,forms,projectId}=fixture(t)
  for(let i=0;i<12;i++)app.store.event(read(),'runtime_selected',{attemptId:'private-'+i,provider:'codex',stage:'plan',model:'PRIVATE_MODEL'})
  const summary=await call('replay')
  assert.equal(summary.recent.attempts.length,5)
  assert.equal(summary.counts.attempts,12)
  assert.equal(forms.length,0)
  assert.ok(!JSON.stringify(summary).includes(root))
  assert.doesNotMatch(JSON.stringify(summary),/PRIVATE_MODEL|private-|proposalId|lastEventId/)
  ctx.command=async(name,input)=>{
    const value=await send(name,input)
    if(name==='task.replay'){
      value.issues.push('PRIVATE_ISSUE')
      value.attempts.push({stage:'PRIVATE_STAGE',provider:'PRIVATE_PROVIDER'})
      value.decisions=['approve','reject','defer','approve','reject','PRIVATE_DECISION'].map(decision=>({decision}))
      value.approvals=['plan_approved','budget_increased','plan_approved','plan_approved','budget_increased','PRIVATE_APPROVAL'].map(type=>({type}))
      value.state.status='PRIVATE_STATUS'
      value.next='PRIVATE_NEXT'
    }
    return value
  }
  const unsafe=await call('replay')
  assert.equal(unsafe.consistent,false)
  assert.equal(unsafe.next,'inspect_records')
  assert.deepEqual(unsafe.recent.attempts.at(-1),{stage:'unknown',provider:'unknown'})
  assert.equal(unsafe.counts.decisions,6)
  assert.equal(unsafe.counts.approvals,6)
  assert.deepEqual(unsafe.recent.decisions,['reject','defer','approve','reject','unknown'])
  assert.deepEqual(unsafe.recent.approvals,['budget_increased','plan_approved','plan_approved','budget_increased','unknown'])
  assert.doesNotMatch(JSON.stringify(unsafe),/PRIVATE_/)
  await assert.rejects(call('replay',{projectId:projectId+'-outside'}),{code:'scope_required'})
})

test('integration binds the observed checkout and every reviewed predecessor without merging or starting',async t=>{
  const sut=fixture(t)
  const prior=predecessor(sut)
  const before=sut.read()
  writeFileSync(join(before.cwd,'file.txt'),'Already integrated by the operator')
  const observed=workspaceDigest(before.cwd),head=git(before.cwd,['rev-parse','HEAD'])
  assert.notEqual(observed,before.baseline)
  const result=await sut.call('integrate',{note:'Manually reconciled the predecessor.'})
  assert.deepEqual(result,{id:before.id,recorded:true,baseline:observed,predecessors:1,noMerge:true,started:false})
  const details=sut.forms[0].packet.details
  assert.equal(details.observedBaseline,observed)
  assert.equal(details.head,head)
  assert.equal(details.predecessors[0].finalDigest,prior.finalDigest)
  const saved=sut.read()
  assert.deepEqual(saved.integration.predecessors,{[prior.id]:prior.finalDigest})
  assert.equal(saved.integration.workspaceDigest,details.observedBaseline)
  assert.equal(saved.integration.head,details.head)
  assert.equal(saved.integration.note,details.note)
  assert.equal(sut.app.store.events(sut.id).filter(row=>row.type==='integration_recorded').length,1)
  assert.equal(saved.status,before.status)
  assert.equal(saved.baseline,observed)
  assert.equal(workspaceDigest(before.cwd),observed)
  assert.equal(git(before.cwd,['rev-parse','HEAD']),head)
  assert.equal(sut.calls.length,0)
  const request=sut.requests.find(row=>row.name==='task.integrate').input
  await assert.rejects(sut.app.command('task.integrate',request),/remote_changed/)
})

test('a blocked activity can record a changed checkout before planning',async t=>{
  const sut=fixture(t)
  predecessor(sut)
  sut.save({status:'blocked'})
  writeFileSync(join(sut.read().cwd,'file.txt'),'Integrated before planning')
  const observed=workspaceDigest(sut.read().cwd)
  const result=await sut.call('integrate',{note:'Reconciled before planning.'})
  assert.equal(result.baseline,observed)
  assert.equal(sut.read().baseline,observed)
  assert.equal(sut.read().status,'blocked')
  assert.equal(sut.read().plan,null)
  assert.equal(sut.calls.length,0)
})

for(const status of ['blocked','interrupted','revision_required'])test('integration cannot move an approved baseline after '+status,async t=>{
  const sut=fixture(t)
  predecessor(sut)
  const task=sut.read()
  const body={baseline:task.baseline,paths:['file.txt']}
  const planDigest=digest(body)
  sut.save({status,stage:'execute',stageIndex:task.stages.indexOf('execute'),autoConduct:true,delegateProposals:true,
    plan:{...body,digest:planDigest,approval:{digest:planDigest,note:'Synthetic approval',actor:'local_operator'}}})
  if(status==='revision_required'){
    const revised=await sut.app.command('task.revise-plan',{taskId:sut.id,digest:planDigest,note:'Reconsider the implementation scope.'})
    assert.equal(revised.status,'draft')
    assert.equal(revised.stage,'plan')
    assert.equal(revised.plan,null)
    assert.equal(revised.planRevisions.at(-1).plan.approval.digest,planDigest)
  }
  const before=sut.read()
  writeFileSync(join(before.cwd,'file.txt'),'Changed after approval')
  translateHttpErrors(sut)
  await assert.rejects(sut.call('integrate',{note:'Already integrated'}),{code:'remote_replan'})
  assert.deepEqual(sut.read(),before)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.requests.some(row=>row.name==='task.integrate'),false)
  const diagnosis=await sut.call('diagnose')
  assert.ok(diagnosis.blockers.includes('workspace_changed'))
  assert.ok(!diagnosis.eligible.includes('factory_resume'))
  assert.equal(sut.calls.length,0)
})

test('integration rechecks the authorization while holding the workspace locks',async t=>{
  const sut=fixture(t)
  predecessor(sut)
  writeFileSync(join(sut.read().cwd,'file.txt'),'Integrated before confirmation')
  const before=sut.read()
  const lock=sut.app.workflows.resourceLock.bind(sut.app.workflows)
  sut.app.workflows.resourceLock=cwd=>{
    const release=lock(cwd)
    if(cwd===before.cwd)sut.save({plan:{digest:'changed',approval:{digest:'changed'}}})
    return release
  }
  await assert.rejects(sut.call('integrate',{note:'Already integrated'}),{code:'remote_changed'})
  assert.equal(sut.forms.length,1)
  assert.equal(sut.read().baseline,before.baseline)
  assert.equal(sut.read().integration,null)
  assert.equal(sut.calls.length,0)
})

for(const [status,drift] of [['draft','workspace'],['blocked','workspace'],['draft','head'],['draft','predecessor']]){
  test('integration rejects final '+drift+' drift on a '+status+' activity before persistence',async t=>{
    const sut=fixture(t)
    const prior=predecessor(sut)
    if(status==='blocked'){
      const task=paused(sut,status)
      sut.save({stage:'execute',stageIndex:task.stages.indexOf('execute')})
    }
    const before=sut.read(),{workflows,store}=sut.app
    const path=join(drift==='predecessor'?prior.cwd:before.cwd,'file.txt')
    const original=readFileSync(path)
    const integrate=workflows.integrate.bind(workflows)
    let candidate
    // Enter the real workflow after the application has locked and rechecked the decision.
    workflows.integrate=(key,note,verify)=>{
      if(drift!=='head')writeFileSync(path,'Changed after the last administrative recheck')
      if(drift==='predecessor')store.put('tasks',{...prior,finalDigest:workspaceDigest(prior.cwd)})
      return integrate(key,note,integration=>{
        // Isolate the HEAD comparison from the digest, which also includes HEAD.
        if(drift==='head')integration.head='0'.repeat(40)
        candidate=integration
        verify(integration)
      })
    }
    translateHttpErrors(sut)
    await assert.rejects(sut.call('integrate',{note:'Reviewed the original integration.'}),{code:'remote_changed'})
    assert.equal(sut.forms.length,1)
    const displayed=sut.forms[0].packet.details
    assert.ok(candidate)
    if(drift==='workspace')assert.notEqual(candidate.workspaceDigest,displayed.observedBaseline)
    if(drift==='head'){
      assert.equal(candidate.workspaceDigest,displayed.observedBaseline)
      assert.notEqual(candidate.head,displayed.head)
    }
    if(drift==='predecessor')assert.notEqual(candidate.predecessors[prior.id],displayed.predecessors[0].finalDigest)
    assert.deepEqual(sut.read(),before)
    assert.equal(store.events(sut.id).some(row=>row.type==='integration_recorded'),false)
    for(const cwd of [before.cwd,prior.cwd])workflows.resourceLock(cwd)()
    workflows.integrate=integrate
    if(drift!=='head')writeFileSync(path,original)
    if(drift==='predecessor')store.put('tasks',prior)
    const writes=sut.requests.filter(row=>row.name==='task.integrate')
    assert.equal(writes.length,1)
    await assert.rejects(sut.app.command('task.integrate',writes[0].input),/remote_changed/)
    assert.deepEqual(sut.read(),before)
    assert.equal(sut.calls.length,0)
  })
}

test('local integration retains the existing id and note contract',async t=>{
  const sut=fixture(t)
  const prior=predecessor(sut)
  const before=sut.read()
  writeFileSync(join(before.cwd,'file.txt'),'Locally integrated fixture')
  const note='Reviewed locally.'
  const saved=await sut.app.command('task.integrate',{id:sut.id,note})
  assert.equal(saved.integration.note,note)
  assert.equal(saved.integration.workspaceDigest,workspaceDigest(before.cwd))
  assert.equal(saved.integration.head,git(before.cwd,['rev-parse','HEAD']))
  assert.deepEqual(saved.integration.predecessors,{[prior.id]:prior.finalDigest})
  assert.equal(saved.baseline,saved.integration.workspaceDigest)
  assert.deepEqual(sut.read().integration,saved.integration)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.calls.length,0)
})

for(const drift of ['workspace','predecessor','activity','grant','instructions','origin']){
  test('integration rejects changed '+drift+' during personal confirmation',async t=>{
    const sut=fixture(t)
    const prior=predecessor(sut)
    sut.ui.confirm=()=>{
      if(drift==='workspace')writeFileSync(join(sut.read().cwd,'file.txt'),'Later change')
      if(drift==='predecessor')writeFileSync(join(prior.cwd,'file.txt'),'Later change')
      if(drift==='activity')sut.save({title:'Changed activity'})
      if(drift==='grant')sut.grant(client,[])
      if(drift==='instructions')writeFileSync(join(sut.repository,'AGENTS.md'),'Changed fixture instructions')
      if(drift==='origin')sut.save({draftConnection:digest([other,sut.projectId])})
      return true
    }
    await assert.rejects(sut.call('integrate',{note:'Already integrated'}))
    assert.equal(sut.read().integration,null)
    assert.equal(sut.calls.length,0)
  })
}

test('human response preserves findings, approval, status and verdict inputs',async t=>{
  const sut=fixture(t)
  review(sut)
  const input=await response(sut),before=sut.read()
  assert.ok(before.plan?.approval)
  await assert.rejects(sut.call('review_response',{...input,subject:'Missing question'}),{code:'remote_report'})
  await assert.rejects(sut.call('review_response',{...input,digest:'f'.repeat(64)}),{code:'remote_report'})
  const recorded=await sut.call('review_response',input)
  assert.equal(recorded.recorded,true)
  const after=sut.read()
  assert.deepEqual(after.results,before.results)
  assert.deepEqual(after.plan,before.plan)
  assert.deepEqual(after.findingDecisions,before.findingDecisions)
  assert.equal(after.status,before.status)
  assert.equal(after.reviewResponses[0].source,input.source)
  assert.equal(after.reviewResponses[0].baseline,before.baseline)
  assert.equal(sut.forms[0].packet.details.text,input.text)
  assert.equal(sut.forms[0].packet.details.source,input.source)
  assert.ok(!JSON.stringify(recorded).includes(input.text))
  await assert.rejects(sut.call('review_response',input))
  const next=await response(sut)
  await sut.call('review_response',{...next,subject:'contract'})
  assert.equal(sut.read().reviewResponses.length,2)
})

test('human responses display and record the same canonical HTTPS source',async t=>{
  const sut=fixture(t)
  review(sut)
  const input={...await response(sut),source:'https://example.com'}
  const recorded=await sut.call('review_response',input)
  assert.equal(recorded.recorded,true)
  assert.equal(sut.forms.length,1)
  const displayed=sut.forms[0].packet.details
  assert.equal(displayed.source,'https://example.com/')
  const writes=sut.requests.filter(row=>row.name==='task.review-response')
  assert.equal(writes.length,1)
  assert.equal(writes[0].input.decisionDigest,digest(displayed))
  assert.equal(sut.read().reviewResponses[0].source,displayed.source)
  assert.equal(sut.calls.length,0)
})

test('invalid or substituted response sources cannot be confirmed',async t=>{
  const sut=fixture(t)
  review(sut)
  const input={...await response(sut),source:'https://example.com'}
  for(const source of ['http://example.com','https://example.com/?view=1','https://example.com/#section','https://'+'user@example.com']){
    await assert.rejects(sut.call('review_response',{...input,source}),{code:'remote_display'})
  }
  assert.equal(sut.forms.length,0)
  sut.ctx.command=async(name,fields)=>{
    const value=await sut.send(name,fields)
    if(fields?.remoteAction==='task.review-response'){
      value.details.source='https://other.example/'
      value.decisionDigest=digest(value.details)
    }
    return value
  }
  await assert.rejects(sut.call('review_response',input),{code:'remote_changed'})
  assert.equal(sut.forms.length,0)
  sut.ctx.command=sut.send
  let confirmations=0
  sut.ui.confirm=(_,packet)=>{
    confirmations++
    assert.equal(packet.details.source,'https://example.com/')
    packet.details.source='https://other.example/'
    return true
  }
  await assert.rejects(sut.call('review_response',input),{code:'remote_changed'})
  assert.equal(confirmations,1)
  assert.equal(sut.requests.some(row=>row.name==='task.review-response'),false)
  assert.equal(sut.read().reviewResponses,undefined)
  assert.equal(sut.calls.length,0)
})

test('cancelled, substituted and stale forms cannot record a response',async t=>{
  const sut=fixture(t)
  review(sut)
  const input=await response(sut)
  sut.ui.confirm=()=>false
  await assert.rejects(sut.call('review_response',input),Closed)
  sut.ui.confirm=(_,packet)=>{packet.details.text='Changed';return true}
  await assert.rejects(sut.call('review_response',input),{code:'remote_changed'})
  sut.ui.confirm=async()=>{
    await sut.app.command('task.review-response',{id:sut.id,...input,text:'A different local response'})
    return true
  }
  await assert.rejects(sut.call('review_response',input))
  assert.equal(sut.read().reviewResponses.length,1)
  assert.equal(sut.read().reviewResponses[0].text,'A different local response')
})

test('the originating grant is mandatory and conflicting administrative fields fail closed',async t=>{
  const sut=fixture(t)
  review(sut)
  const input=await response(sut)
  sut.grant(other)
  sut.ctx.client=other
  await assert.rejects(sut.call('review_response',input),{code:'remote_origin'})
  sut.ctx.client=client
  sut.save({subscriptionGrantDigest:digest([other,sut.projectId])})
  await assert.rejects(sut.call('review_response',input),{code:'remote_origin'})
  assert.equal(sut.forms.length,0)
  sut.save({subscriptionGrantDigest:null})
  const request={id:sut.id,projectId:sut.projectId,assistantClient:client,remoteAction:'task.review-response',...input}
  await assert.rejects(sut.app.command('task.inspect',{...request,taskId:'other'}),/remote_changed/)
  const receipt=await sut.app.command('task.inspect',request)
  const {remoteAction,...fields}=request
  const confirmed={...fields,confirmation:receipt.confirmation,decisionDigest:receipt.decisionDigest,
    operatorDigest:receipt.details.operatorDigest,operatorTaskId:sut.id,confirm:true}
  await assert.rejects(sut.app.command(remoteAction,{...confirmed,confirm:false}),/remote_changed/)
  await assert.rejects(sut.app.command(remoteAction,confirmed),/remote_changed/)
  assert.equal(sut.read().reviewResponses,undefined)
})

test('mobile decisions bind the original packet, connection and trust revision',async t=>{
  const sut=fixture(t)
  review(sut)
  const input=await response(sut)
  const {app,projectId,ctx,ui}=sut
  const preview=await app.command('factory.mobile-preview',{client,selected:[projectId]})
  const trust=await app.command('factory.mobile-apply',{client,selected:[projectId],digest:preview.digest,confirm:true})
  let revoke=false,pages=0
  const mobile=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({message,requestedSchema})=>{
    pages++
    assert.match(message,/Synthetic author|Continue|Full details|Client/)
    if(revoke){
      const current=await app.command('factory.mobile-preview',{client,selected:[]})
      await app.command('factory.mobile-apply',{client,selected:[],digest:current.digest,confirm:true})
    }
    return {action:'accept',content:requestedSchema.properties.next?{next:true}:{authorize:true}}
  }})
  mobile.sync(projectId,trust)
  const mobileDecision=mobile.authorization(client,projectId)
  translateHttpErrors(sut)
  // Keep the client grant cached so the service must detect revocation.
  ctx.command=administrativeSender({command:ctx.command,authorization:mobileDecision,remote:true,defaults:false,
    verify:async()=>assert.ok(mobile.status(projectId).enabled),liveScope:ctx.scope})
  ui.confirm=async(label,packet)=>{
    const tool='factory_review_response'
    assert.equal(remotePrompt(tool,packet.details,projectId,client),true)
    assert.equal(mobilePrompt(tool,structuredClone(packet.details)),false)
    assert.equal(remotePrompt(tool,packet.details,projectId,other),false)
    for(const peer of remoteWrites.filter(name=>name!==tool))assert.equal(mobilePrompt(peer,packet.details),false)
    return mobile.confirm(label,packet,new AbortController().signal,tr,tool,async()=>{})
  }
  await sut.call('review_response',input)
  assert.ok(pages>0)
  revoke=true
  await assert.rejects(sut.call('review_response',await response(sut)),{code:'remote_origin'})
  const decisions=sut.requests.filter(row=>row.name==='task.review-response' || row.input?.remoteAction==='task.review-response')
  assert.deepEqual(decisions.map(row=>row.name),['task.inspect','task.review-response','task.inspect','task.review-response'])
  for(const {input} of decisions)assert.deepEqual(input.mobileDecision,mobileDecision)
  assert.equal(sut.read().reviewResponses.length,1)
})

for(const exitCode of [0,1])test('isolated execution records only approved compact evidence for exit '+exitCode,async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  assert.deepEqual(preview.args,['--test','tests/example.test.mjs'])
  assert.deepEqual(preview.paths,['tests/example.test.mjs'])
  assert.equal(preview.command,'node')
  assert.equal(preview.timeoutMs,600000)
  assert.match(preview.validationIdentity,/^[a-f0-9]{64}$/)
  assert.equal(preview.recipeDigest,sut.app.store.get('projects',sut.projectId).testRecipesDigest)
  assert.equal(preview.isolatedRecipeDigest,digest(preview.recipe))
  assert.equal(runs.length,0)
  const runner=sut.app.workflows.focusedTestRunner
  sut.app.workflows.focusedTestRunner=async(...args)=>({...await runner(...args),exitCode})
  const result=await sut.call('tests_run',{digest:preview.digest})
  assert.equal(result.status,exitCode?'failed':'passed')
  assert.equal(result.exitCode,exitCode)
  assert.equal(result.failureKind,exitCode?'unknown':undefined)
  assert.equal(result.reason,exitCode?'cause_not_recorded':undefined)
  assert.deepEqual(runs[0].slice(1,4),['node',preview.args,600000])
  assert.equal(runs.length,1)
  assert.equal(sut.calls.length,0)
  const request=sut.requests.find(row=>row.name==='task.tests.run').input
  assert.equal(request.runTriage,false)
  assert.equal(request.mode,'isolated')
  assert.equal(request.confirm,true)
  assert.deepEqual(sut.forms[0].packet.details.preview,preview)
  assert.equal(sut.read().testEvidence.attemptReportId,result.attemptReportId)
  assert.equal(result.validationIdentity,sut.read().workspaceValidation.identity)
  const report=await sut.app.command('task.test-report',{id:sut.id,attemptReportId:result.attemptReportId})
  assert.equal(report.recipeDigest,result.recipeDigest)
  assert.equal(report.stderr,'PRIVATE_STDERR')
  assert.doesNotMatch(JSON.stringify(result),/PRIVATE_|stdout|stderr|excerpt|triage/)
  assert.ok(!JSON.stringify(preview).includes(sut.root))
})

test('a historical runner requires local recovery or continuation before a remote decision',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  sut.save({runtime:{...sut.read().runtime,digest:digest('historical runner')}})
  translateHttpErrors(sut)
  await assert.rejects(sut.call('tests_preview'),error=>error.code==='remote_runtime' && /continuation/.test(error.message))
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}),{code:'remote_runtime'})
  assert.equal(sut.forms.length,0)
  assert.equal(runs.length,0)
  assert.equal(sut.read().testEvidence,undefined)
  assert.equal(sut.requests.some(row=>row.name==='task.tests.run'),false)
  assert.equal((await sut.call('replay')).id,sut.id)
})

test('workspace ownership errors remain distinct from a changed runner',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  sut.app.projects.assertWorkspace=()=>{throw new Error('PRIVATE_OWNERSHIP_DETAIL')}
  translateHttpErrors(sut)
  await assert.rejects(sut.call('tests_preview'),error=>error.code==='remote_workspace' && !error.message.includes('PRIVATE_'))
  assert.equal(sut.forms.length,0)
  assert.equal(runs.length,0)
})

test('a sandbox lost after preview blocks the confirmed run with a specific prerequisite',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  sut.app.workflows.workspaceDependencies.focusedSandboxProbe=async()=>false
  translateHttpErrors(sut)
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}),{code:'remote_sandbox'})
  assert.equal(sut.forms.length,1)
  assert.equal(sut.requests.filter(row=>row.name==='task.tests.run').length,1)
  assert.equal(sut.read().workspaceValidation.checks.isolated.reason,'sandbox_unavailable')
  assert.equal(sut.read().testEvidence,undefined)
  assert.equal(runs.length,0)
  assert.equal(sut.calls.length,0)
})

test('test tools reject unsafe previews, unsupported modes and absent prerequisites',async t=>{
  const sut=fixture(t)
  await assert.rejects(sut.call('tests_preview'),{code:'remote_recipe'})
  const runs=await isolated(sut,{args:['--test','/private/fixture','{paths}']})
  await assert.rejects(sut.call('tests_preview'),{code:'remote_display'})
  for(const extra of [{mode:'integration'},{runTriage:true},{command:'node'},{confirmDependenciesReady:true}]){
    await assert.rejects(sut.call('tests_run',{digest:'a'.repeat(64),...extra}),{code:'invalid_fields'})
  }
  sut.save({workspaceValidation:{...sut.read().workspaceValidation,checks:{isolated:{status:'config_resolution_failed',reason:'sandbox_unavailable'}}}})
  await assert.rejects(sut.call('tests_preview'),{code:'remote_sandbox'})
  assert.equal(runs.length,0)
  assert.equal(sut.forms.length,0)
})

for(const drift of ['recipe','workspace','grant','cancel','expired packet'])test('isolated confirmation rejects '+drift,async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  await assert.rejects(sut.call('tests_run',{digest:'a'.repeat(64)}))
  sut.ui.confirm=async()=>{
    if(drift==='recipe')await sut.app.command('project.test-recipes',{id:sut.projectId,isolated:{command:'node',args:['--test','other.mjs']}})
    if(drift==='workspace')writeFileSync(join(sut.read().cwd,'file.txt'),'Changed')
    if(drift==='grant')sut.grant(client,[])
    return drift!=='cancel'
  }
  if(drift==='expired packet')sut.ctx.command=async(name,input)=>{
    const value=await sut.send(name,input)
    if(input?.remoteAction)value.expiresAt=Date.now()-1
    return value
  }
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}))
  assert.equal(runs.length,0)
  assert.equal(sut.read().testEvidence,undefined)
})

for(const phase of ['dispatch','readiness'])test('the service consumes and rejects a receipt expiring during '+phase,async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  const issued=Date.now()
  let clock=issued,expiresAt,probes=0
  t.mock.method(Date,'now',()=>clock)
  sut.app.workflows.workspaceDependencies.focusedSandboxProbe=async()=>{
    probes++
    if(phase==='readiness')clock=expiresAt
    return true
  }
  sut.ctx.command=async(name,input)=>{
    if(name==='task.tests.run' && phase==='dispatch')clock=expiresAt
    const result=await sut.send(name,input)
    if(input?.remoteAction==='task.tests.run')expiresAt=result.expiresAt
    return result
  }
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}),{code:'remote_changed'})
  assert.equal(expiresAt,issued+900000)
  assert.equal(clock,expiresAt)
  assert.equal(sut.forms.length,1)
  assert.equal(probes,phase==='readiness'?1:0)
  const writes=sut.requests.filter(row=>row.name==='task.tests.run')
  assert.equal(writes.length,1)
  clock=issued
  await assert.rejects(sut.app.command('task.tests.run',writes[0].input),/remote_changed/)
  assert.equal(runs.length,0)
  assert.equal(sut.read().testEvidence,undefined)
  assert.equal(sut.read().focusedTests,undefined)
  assert.equal(sut.app.store.events(sut.id).some(row=>row.type==='focused_tests'),false)
  assert.equal(sut.calls.length,0)
})

test('outside delivery HTTP commands allow time for the bounded check without changing other deadlines',async t=>{
  const {root}=makeSut(t)
  const previous=process.env.ENGINEER_FACTORY_DATA
  process.env.ENGINEER_FACTORY_DATA=root
  t.after(()=>{if(previous===undefined)delete process.env.ENGINEER_FACTORY_DATA;else process.env.ENGINEER_FACTORY_DATA=previous})
  writeJson(join(root,'session.json'),{origin:'http://127.0.0.1:4338',token:'synthetic-local-session'})
  const {command}=await import('../factory/local-dialog.mjs?outside-delivery-timeout')
  const deadlines=[]
  t.mock.method(AbortSignal,'timeout',ms=>{deadlines.push(ms);return new AbortController().signal})
  t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({})}))
  for(const name of ['task.delivery-check','task.delivery-close-preview','task.delivery-close','task.inspect','workspace.cleanup-preview'])await command(name)
  assert.deepEqual(deadlines,[150000,150000,150000,30000,30000])
})

for(const phase of ['readiness','execution','timeout'])test('isolated HTTP cancellation during '+phase+' never retries or accepts a late result',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  const {app,projectId,root}=sut
  const previous=process.env.ENGINEER_FACTORY_DATA
  process.env.ENGINEER_FACTORY_DATA=root
  t.after(()=>{if(previous===undefined)delete process.env.ENGINEER_FACTORY_DATA;else process.env.ENGINEER_FACTORY_DATA=previous})
  writeJson(join(root,'session.json'),{origin:'http://127.0.0.1:4338',token:'synthetic-local-session'})
  const {command}=await import('../factory/local-dialog.mjs?isolated-cancellation-'+phase)
  const decision=new AbortController(),deadline=new AbortController()
  sut.ui.signal=decision.signal
  const timeout=AbortSignal.timeout.bind(AbortSignal)
  t.mock.method(AbortSignal,'timeout',ms=>ms===900000?deadline.signal:timeout(ms))
  let mobileDecision,probeSignal
  if(phase==='execution'){
    const selected=[projectId]
    const grant=await app.command('factory.mobile-preview',{client,selected})
    const trust=await app.command('factory.mobile-apply',{client,selected,digest:grant.digest,confirm:true})
    mobileDecision={client,projectId,revision:trust.revision}
  }
  const requests=[],checks=[]
  t.mock.method(globalThis,'fetch',async(url,{body,signal})=>{
    const {command:name,input}=JSON.parse(body)
    requests.push({url,name,input,signal})
    const result=await app.command(name,input,undefined,signal)
    return {ok:true,json:async()=>result}
  })
  sut.ctx.command=administrativeSender({command,authorization:mobileDecision,remote:true,defaults:false,
    verify:async()=>{
      const current=await app.command('factory.mobile-preview',{client})
      assert.equal(current.revision,mobileDecision.revision)
      checks.push('verify')
    },
    liveScope:()=>{checks.push('scope');return sut.ctx.scope()},
  })
  app.workflows.workspaceDependencies.focusedSandboxProbe=async(task,modules,signal)=>{
    probeSignal=signal
    if(phase==='readiness')decision.abort()
    return true
  }
  const runner=app.workflows.focusedTestRunner
  app.workflows.focusedTestRunner=async(...args)=>{
    const result=await runner(...args)
    if(phase==='timeout')deadline.abort(new DOMException('Synthetic timeout','TimeoutError'))
    else decision.abort()
    return result
  }
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}),error=>error.code==='remote_uncertain' &&
    /Inspect/.test(error.message) && /Never retry automatically/.test(error.message))
  assert.equal(sut.forms.length,1)
  const inspections=requests.filter(row=>row.name==='task.inspect')
  assert.equal(inspections.length,1)
  assert.equal(inspections[0].input.remoteAction,'task.tests.run')
  assert.deepEqual(inspections[0].input.mobileDecision,mobileDecision)
  assert.deepEqual(checks,mobileDecision?['verify','scope','verify','scope']:[])
  const writes=requests.filter(row=>row.name==='task.tests.run')
  assert.equal(writes.length,1)
  const [write]=writes
  assert.equal(write.url,'http://127.0.0.1:4338/api/command')
  assert.equal(write.name,'task.tests.run')
  assert.equal(write.input.mode,'isolated')
  assert.equal(write.input.runTriage,false)
  assert.equal(write.input.digest,preview.digest)
  assert.deepEqual(write.input.mobileDecision,mobileDecision)
  assert.equal(Object.hasOwn(write.input,'signal'),false)
  assert.equal(write.signal.aborted,true)
  assert.equal(decision.signal.aborted,phase!=='timeout')
  assert.equal(runs.length,phase==='readiness'?0:1)
  if(phase==='readiness')assert.equal(probeSignal.aborted,true)
  else assert.equal(runs[0][4].aborted,true)
  assert.equal(sut.read().testEvidence,undefined)
  assert.equal(sut.read().focusedTests,undefined)
  assert.equal(app.store.events(sut.id).some(row=>row.type==='focused_tests'),false)
  assert.equal(app.workflows.reserved.has(sut.read().cwd),false)
  app.workflows.resourceLock(sut.read().cwd)()
  assert.equal(sut.calls.length,0)
})

for(const phase of ['readiness','execution'])test('revocation during '+phase+' prevents acceptance of test evidence',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  if(phase==='readiness')sut.app.workflows.workspaceDependencies.focusedSandboxProbe=async()=>{sut.grant(client,[]);return true}
  else {
    const runner=sut.app.workflows.focusedTestRunner
    sut.app.workflows.focusedTestRunner=async(...args)=>{const value=await runner(...args);sut.grant(client,[]);return value}
  }
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}))
  assert.equal(runs.length,phase==='readiness'?0:1)
  assert.equal(sut.read().testEvidence,undefined)
  assert.equal(sut.calls.length,0)
})

for(const [tool,command,event] of [
  ['integrate','task.integrate','integration_recorded'],
  ['review_response','task.review-response','review_response_recorded'],
  ['tests_run','task.tests.run','focused_tests'],
])test('a journal failure after '+command+' leaves an uncertain outcome without replay',async t=>{
  const sut=fixture(t)
  let input,runs
  if(tool==='integrate'){
    predecessor(sut)
    input={note:'Recorded synthetic integration.'}
  } else if(tool==='review_response'){
    review(sut)
    input=await response(sut)
  } else {
    runs=await isolated(sut)
    input={digest:(await sut.call('tests_preview')).digest}
  }
  const store=sut.app.store,append=store.event.bind(store)
  let failures=0
  store.event=(task,type,...args)=>{
    if(task.id===sut.id && type===event){
      failures++
      throw new Error('PRIVATE_JOURNAL_DETAIL')
    }
    return append(task,type,...args)
  }
  translateHttpErrors(sut)
  await assert.rejects(sut.call(tool,input),error=>error.code==='remote_uncertain' &&
    /Inspect/.test(error.message) && !error.message.includes('PRIVATE_'))
  assert.equal(failures,1)
  assert.equal(sut.requests.filter(row=>row.name===command).length,1)
  assert.equal(sut.forms.length,1)
  assert.equal(store.events(sut.id).some(row=>row.type===event),false)
  const saved=sut.read()
  if(tool==='integrate')assert.equal(saved.integration.note,input.note)
  else if(tool==='review_response'){
    assert.equal(saved.reviewResponses.length,1)
    assert.equal(saved.reviewResponses[0].text,input.text)
  } else {
    assert.equal(runs.length,1)
    assert.equal(saved.focusedTests.length,1)
    assert.equal(saved.testEvidence.status,'passed')
  }
  assert.equal(sut.calls.length,0)
})

test('lost acknowledgment never replays an isolated run and error translation is bounded',async t=>{
  const sut=fixture(t)
  const runs=await isolated(sut)
  const preview=await sut.call('tests_preview')
  sut.ctx.command=async(name,input)=>{
    const result=await sut.send(name,input)
    if(name==='task.tests.run')throw Object.assign(new Error('PRIVATE_NETWORK_DETAIL'),{code:'ECONNRESET'})
    return result
  }
  await assert.rejects(sut.call('tests_run',{digest:preview.digest}),{code:'remote_uncertain'})
  assert.equal(runs.length,1)
  assert.equal(sut.read().focusedTests.length,1)
  const response=error=>({status:400,json:async()=>({error})})
  assert.equal(await commandError(response('remote_recipe'),'task.tests.preview',{assistantClient:client}),'remote_recipe')
  assert.equal(await commandError(response('PRIVATE_SERVICE_DETAIL'),'task.tests.preview',{assistantClient:client}),'remote_changed')
  for(const command of ['task.integrate','task.review-response','task.tests.run']){
    assert.equal(await commandError(response('PRIVATE_SERVICE_DETAIL'),command,{assistantClient:client}),'remote_uncertain')
    assert.equal(await commandError(response('remote_changed'),command,{assistantClient:client}),'remote_changed')
    assert.equal(await commandError(response('remote_runtime'),command,{assistantClient:client}),'remote_runtime')
    assert.equal(await commandError(response('remote_workspace'),command,{assistantClient:client}),'remote_workspace')
  }
})

test('incompatible versions keep desktop activity-limit defaults and block the dedicated token action',async t=>{
  const sut=fixture(t)
  const {projectId,requests,forms}=sut
  const operations=await mismatchedDiscovery(sut)
  for(const name of ['settings.activity-preview','settings.activity-apply']){
    assert.deepEqual(operations[name].routes.map(route=>route.tool),['factory_configure'])
    assert.equal(JSON.stringify(operations[name]).includes('factory_token_defaults'),false)
  }
  await assert.rejects(dispatch(sut.ctx,'factory_token_defaults',{projectId,operation:'set',tokens:5000}),{code:'incompatible'})
  await assert.rejects(dispatch(sut.ctx,'factory_token_defaults',{projectId,operation:'status'}),{code:'incompatible'})
  assert.equal(requests.some(row=>row.name.startsWith('settings.activity-')),false)
  assert.equal(forms.length,0)
  const choices=['activity-limits','project','set','finite'],asked=[]
  sut.ui.choose=label=>{asked.push(label);return choices.shift()}
  sut.ui.entry=label=>/Counted tokens/.test(label)?'5000':''
  sut.ui.show=()=>{}
  sut.ui.info=()=>{}
  const send=sut.ctx.command
  sut.ctx.command=(name,input)=>name==='factory.setup-status'?{locale:'en',conduct:'manual'}:send(name,input)
  await assert.rejects(dispatch(sut.ctx,'factory_configure',{projectId:projectId+'-outside',section:'settings'}),{code:'scope_required'})
  assert.equal(asked.length,0)
  const result=await dispatch(sut.ctx,'factory_configure',{projectId,section:'settings'})
  assert.equal(result.dialog,'closed')
  assert.equal(choices.length,0)
  assert.equal(forms.length,1)
  const applied=requests.filter(row=>row.name==='settings.activity-apply')
  assert.equal(applied.length,1)
  assert.deepEqual(applied[0].input,{projectId,limits:{tokens:5000},digest:forms[0].packet.details.digest,confirm:true})
  assert.deepEqual((await sut.app.command('settings.activity-preview',{projectId,limits:null})).current,{tokens:5000})
  assert.equal(sut.calls.length,0)
})

const multibyte='ç✓技'
function largeCatalog(sut,{skills=120,flows=80,repeat=200,customs=30}={}){
  const state={
    skills:Array.from({length:skills},(_,index)=>({name:`skill-${index} ${multibyte.repeat(repeat)}`,path:`.codex/skills/fixture-${index}/SKILL.md`,access:'read'})),
    bindings:Object.fromEntries(Array.from({length:8},(_,index)=>['skill:fixture-'+index,`.codex/skills/fixture-${index}/SKILL.md`])),
    customActivities:Array.from({length:customs},(_,index)=>({id:'custom-'+index,target:index%2?'read':'workspace',available:true})),
    templates:Array.from({length:flows},(_,index)=>({id:'flow-'+index,value:{name:`flow-${index} ${multibyte.repeat(repeat)}`,profile:'feature'}})),
  }
  sut.ctx.command=async(name,input)=>{
    const value=await sut.send(name,input)
    if(name==='project.operator-catalog')return {...value,skills:state.skills,bindings:state.bindings,customActivities:state.customActivities}
    if(name==='factory.templates')return state.templates
    return value
  }
  return state
}
async function readCatalog(sut){
  const pages=[]
  let request={projectId:sut.projectId}
  for(;;){
    assert.ok(pages.length<50)
    const page=await dispatch(sut.ctx,'factory_catalog',request)
    assert.ok(Buffer.byteLength(JSON.stringify(page),'utf8')<=96000)
    pages.push(page)
    const {continuation}=page
    assert.ok(continuation)
    if(continuation.nextOffset===null)return pages
    request={projectId:sut.projectId,offset:continuation.nextOffset,digest:continuation.digest}
  }
}
function mergeCatalog(pages){
  const merged=structuredClone(pages[0])
  delete merged.continuation
  for(const page of pages.slice(1)){
    for(const key of ['skills','customActivities','flows'])merged[key].push(...page[key])
    Object.assign(merged.bindings,page.bindings)
    Object.assign(merged.remoteCoverage.profiles,page.remoteCoverage.profiles)
    Object.assign(merged.remoteCoverage.operations,page.remoteCoverage.operations)
  }
  return merged
}

test('small catalogs keep the existing complete response and reject continuation fields',async t=>{
  const sut=fixture(t)
  const {projectId}=sut
  const catalog=await dispatch(sut.ctx,'factory_catalog',{projectId})
  assert.ok(Buffer.byteLength(JSON.stringify(catalog),'utf8')<=96000)
  assert.equal(Object.hasOwn(catalog,'continuation'),false)
  for(const key of ['skills','bindings','missing','profiles','customActivities','digest','flows','remoteCoverage','creation'])
    assert.ok(Object.hasOwn(catalog,key),key)
  assert.deepEqual(await dispatch(sut.ctx,'factory_catalog',{projectId,offset:0}),catalog)
  assert.deepEqual(await dispatch(sut.ctx,'factory_catalog',{projectId,offset:0,digest:digest(catalog)}),catalog)
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId,offset:1}),{code:'invalid_fields'})
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId,offset:1,digest:digest(catalog)}),{code:'invalid_fields'})
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId,digest:'f'.repeat(64)}),{code:'catalog_changed'})
  for(const extra of [{offset:-1},{offset:1.5},{offset:'1'},{digest:'F'.repeat(64)},{digest:'a'},{cursor:1},{continuation:{}}])
    await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId,...extra}),{code:'invalid_fields'})
  const schema=tools.find(tool=>tool.name==='factory_catalog').inputSchema
  assert.equal(schema.additionalProperties,false)
  assert.deepEqual(schema.required,['projectId'])
  assert.deepEqual(Object.keys(schema.properties).sort(),['digest','offset','projectId'])
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId:projectId+'-outside'}),{code:'scope_required'})
  assert.equal(sut.calls.length,0)
})

test('large multibyte catalogs page under the UTF-8 transport limit and reconstruct every entry',async t=>{
  const sut=fixture(t)
  const capabilities=await dispatch(sut.ctx,'factory_capabilities',{})
  assert.ok(Buffer.byteLength(JSON.stringify(capabilities),'utf8')<=96000)
  const state=largeCatalog(sut)
  const pages=await readCatalog(sut)
  assert.ok(pages.length>2)
  const [{continuation:first}]=pages
  let offset=0
  for(const {continuation} of pages){
    assert.equal(continuation.digest,first.digest)
    assert.equal(continuation.total,first.total)
    assert.equal(continuation.offset,offset)
    assert.ok(continuation.returned>0)
    offset+=continuation.returned
    assert.equal(continuation.nextOffset,offset<continuation.total?offset:null)
    assert.equal(continuation.complete,continuation.nextOffset===null)
  }
  assert.equal(offset,first.total)
  const merged=mergeCatalog(pages)
  assert.ok(Buffer.byteLength(JSON.stringify(merged),'utf8')>96000)
  assert.equal(digest(merged),first.digest)
  assert.deepEqual(merged.skills,state.skills)
  assert.deepEqual(merged.bindings,state.bindings)
  assert.deepEqual(merged.customActivities,state.customActivities)
  assert.deepEqual(merged.flows,state.templates.map(({id,value:{name,profile}})=>({id,name,profile})))
  assert.deepEqual(merged.remoteCoverage.operations,capabilities.remoteCoverage.operations)
  for(const {id} of state.customActivities)assert.ok(merged.remoteCoverage.profiles['custom:'+id],id)
  for(const {id} of profiles)assert.ok(merged.remoteCoverage.profiles[id],id)
  assert.equal(first.total,state.skills.length+Object.keys(state.bindings).length+state.customActivities.length+
    state.templates.length+Object.keys(merged.remoteCoverage.profiles).length+Object.keys(merged.remoteCoverage.operations).length)
  assert.equal(sut.forms.length,0)
  assert.equal(sut.calls.length,0)
})

test('the catalog limit counts UTF-8 bytes rather than UTF-16 characters',async t=>{
  const sut=fixture(t)
  const base=await dispatch(sut.ctx,'factory_catalog',{projectId:sut.projectId})
  const size=Buffer.byteLength(JSON.stringify(base),'utf8')
  assert.ok(size<90000)
  const width=Math.ceil((96000-size)/20)+100
  const send=sut.ctx.command
  sut.ctx.command=async(name,input)=>{
    const value=await send(name,input)
    return name==='project.operator-catalog'?{...value,skills:[...value.skills,...Array.from({length:10},(_,index)=>
      ({name:'技'.repeat(width),path:`.codex/skills/wide-${index}/SKILL.md`,access:'read'}))]}:value
  }
  const pages=await readCatalog(sut)
  const merged=mergeCatalog(pages)
  assert.ok(JSON.stringify(merged).length<96000)
  assert.ok(Buffer.byteLength(JSON.stringify(merged),'utf8')>96000)
  assert.equal(digest(merged),pages[0].continuation.digest)
})

for(const change of ['catalog','templates','capabilities'])test('catalog continuation rejects a changed '+change+' snapshot',async t=>{
  const sut=fixture(t)
  const state=largeCatalog(sut)
  const {projectId}=sut
  const first=await dispatch(sut.ctx,'factory_catalog',{projectId})
  const {nextOffset,digest:snapshot,total}=first.continuation
  assert.ok(nextOffset>0)
  const next={projectId,offset:nextOffset,digest:snapshot}
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId,offset:nextOffset}),{code:'invalid_fields'})
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{...next,offset:total}),{code:'invalid_fields'})
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{...next,digest:'f'.repeat(64)}),{code:'catalog_changed'})
  assert.equal((await dispatch(sut.ctx,'factory_catalog',next)).continuation.offset,nextOffset)
  if(change==='catalog')state.skills.push({name:'Late skill ç',path:'.codex/skills/late/SKILL.md',access:'read'})
  if(change==='templates')state.templates[0]={...state.templates[0],value:{...state.templates[0].value,name:'Changed flow ✓'}}
  if(change==='capabilities'){
    const send=sut.ctx.command
    sut.ctx.command=async(name,input)=>{
      const value=await send(name,input)
      if(name==='factory.capabilities')delete value.remoteOperations
      return value
    }
  }
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',next),{code:'catalog_changed'})
  const restarted=await dispatch(sut.ctx,'factory_catalog',{projectId})
  assert.notEqual(restarted.continuation.digest,snapshot)
  assert.equal(restarted.continuation.offset,0)
})

test('a catalog entry above the transport limit fails closed without partial output',async t=>{
  const sut=fixture(t)
  const send=sut.ctx.command
  sut.ctx.command=async(name,input)=>{
    const value=await send(name,input)
    return name==='project.operator-catalog'?{...value,skills:[...value.skills,{name:'ç'.repeat(48001),path:'.codex/skills/wide/SKILL.md',access:'read'}]}:value
  }
  await assert.rejects(dispatch(sut.ctx,'factory_catalog',{projectId:sut.projectId}),{code:'catalog_oversized'})
  assert.equal(sut.forms.length,0)
})

test('boundCatalog reconstructs every collection under a strict byte budget',()=>{
  const full={digest:'a'.repeat(64),missing:[],profiles:[{id:'feature',available:true}],
    skills:Array.from({length:40},(_,index)=>({name:'Skill '+index+' 技✓',path:'s/'+index})),
    bindings:{plan:'s/1',review:'s/2'},customActivities:[{id:'c',target:'workspace',available:true}],
    flows:Array.from({length:12},(_,index)=>({id:'f'+index,name:'Fluxo ç '+index,profile:'feature'})),
    remoteCoverage:{supported:true,authorization:'Synthetic',confirmation:'Synthetic',profiles:{feature:{mode:'interactive_decision'}},
      operations:Object.fromEntries(Array.from({length:30},(_,index)=>['op.'+index,{mode:'local_only',reason:'ç'.repeat(index)}]))},
    creation:[{id:'feature'}]}
  const check=(value,code)=>{if(!value)throw Object.assign(new Error(code),{code})}
  assert.equal(boundCatalog(full,{check}),full)
  const maxBytes=1500,pages=[]
  let request={check,maxBytes}
  for(;;){
    assert.ok(pages.length<100)
    const page=boundCatalog(full,request)
    assert.ok(Buffer.byteLength(JSON.stringify(page),'utf8')<=maxBytes)
    pages.push(page)
    if(page.continuation.nextOffset===null)break
    request={check,maxBytes,offset:page.continuation.nextOffset,digest:page.continuation.digest}
  }
  assert.ok(pages.length>3)
  const merged=mergeCatalog(pages)
  assert.deepEqual(merged,full)
  assert.equal(digest(merged),digest(full))
  const {digest:snapshot,total}=pages[0].continuation
  assert.throws(()=>boundCatalog(full,{check,maxBytes,offset:1}),{code:'invalid_fields'})
  assert.throws(()=>boundCatalog(full,{check,maxBytes,offset:total,digest:snapshot}),{code:'invalid_fields'})
  assert.throws(()=>boundCatalog(full,{check,maxBytes,offset:1,digest:'0'.repeat(64)}),{code:'catalog_changed'})
  assert.throws(()=>boundCatalog({...full,skills:[...full.skills,{name:'技'.repeat(600)}]},{check,maxBytes}),{code:'catalog_oversized'})
  assert.throws(()=>boundCatalog({...full,missing:['ç'.repeat(800)]},{check,maxBytes}),{code:'catalog_oversized'})
})
