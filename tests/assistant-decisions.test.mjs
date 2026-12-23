import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {factoryApplication} from '../factory/application.mjs'
import {withContract} from './contract-fixture.mjs'
import {makeSut} from './parity-fixture.mjs'
import {dispatch,AssistantError} from '../factory/assistant-actions.mjs'
import manifest from '../package.json' with {type:'json'}
import {Closed} from '../factory/local-dialog.mjs'
import {recovery,recoveryFixture,operations,pendingTransmission} from './assistant-fixture.mjs'

for(const name of recovery.slice(1))test(name+' rejects invalid input, unshared projects and foreign activities',async t=>{
  const {call,activity,projects,ui}=await recoveryFixture(t)
  const fields={revise_plan:{note:'Review scope'},answer:{text:'Fixture'},evidence:{category:'manual',status:'passed',reference:'run-1'},budget:{limits:{tokens:9000000},note:'Fixture'}}[name] || {}
  const input={...activity,...fields}
  ui.confirm=()=>assert.fail('Unexpected dialog')
  await assert.rejects(call(name,{...input,confirm:true}),/Invalid/)
  await assert.rejects(call(name,{...input,id:'foreign'}),/Unauthorized/)
  projects.pop()
  await assert.rejects(call(name,input),/Unauthorized/)
})

test('diagnosis projects only safe activity facts and never starts or stops active work',async t=>{
  const {call,activity,save,read,ui,requests,root}=await recoveryFixture(t)
  ui.confirm=()=>assert.fail('Unexpected dialog')
  for(const status of ['queued','running']){
    save({status,error:'private error '+root,goal:'private objective'})
    const before=read()
    const result=await call('diagnose',activity)
    assert.deepEqual(result.eligible,[])
    assert.equal(result.next,'factory_progress')
    assert(!JSON.stringify(result).includes('private'))
    assert(!JSON.stringify(result).includes(root))
    assert.equal((await call('resume',activity)).started,false)
    assert.deepEqual(read(),before)
  }
  assert(!requests.includes('task.stop') && !requests.includes('task.start'))
})

for(const name of ['budget','evidence'])test('persistent form confirms one scoped '+name+' mutation and rejects a revoked response',async t=>{
  const {mobileDecisions,mobilePrompt}=await import('../factory/mobile-decisions.mjs')
  const {call,activity,ui,app,ctx,requests,read,calls}=await recoveryFixture(t)
  const {projectId}=activity,client=ctx.client
  const preview=selected=>app.command('factory.mobile-preview',{client,...(selected && {selected})})
  const select=async selected=>{
    const packet=await preview(selected)
    return app.command('factory.mobile-apply',{client,selected,digest:packet.digest,confirm:true})
  }
  let current=await select([projectId]),revoke=true
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    assert.match(input.message,new RegExp(name==='budget'?'Fixture budget decision':'fixture-run-1'))
    if(revoke){await select([]);await select([projectId])}
    return {action:'accept',content:{authorize:true}}
  }})
  forms.sync(projectId,current)
  const send=ctx.command
  ctx.command=(command,input)=>send(command,command===operations[name].command?
    {...input,mobileDecision:forms.authorization(client,projectId)}:input)
  ui.confirm=(label,packet)=>{
    assert(mobilePrompt('factory_'+name,packet.details))
    return forms.confirm(label,packet,new AbortController().signal,ui.tr,'factory_'+name,async()=>{
      if((await preview()).revision!==current.revision)throw new Closed()
    })
  }
  const input={...activity,...operations[name].fields},before=read()
  await assert.rejects(call(name,input))
  assert.deepEqual(read(),before)
  assert.equal(requests.filter(item=>item===operations[name].command).length,0)
  revoke=false
  current=await preview()
  forms.sync(projectId,current)
  assert.equal((await call(name,input)).id,activity.id)
  assert.equal(requests.filter(item=>item===operations[name].command).length,1)
  assert.equal(calls.length,0)
})

for(const [name,operation] of Object.entries(operations)){
  test(name+' binds consent to activity, project and compatible service',async t=>{
    const {call,activity,save,read,ui,projects,ctx,requests}=await recoveryFixture(t)
    save(structuredClone(operation.patch))
    const input={...activity,...operation.fields}
    const before=read()
    ui.confirm=()=>false
    await assert.rejects(call(name,input),Closed)
    assert.deepEqual(read(),before)
    ui.confirm=()=>{projects.pop();return true}
    await assert.rejects(call(name,input),/Unauthorized/)
    projects.push(activity.projectId)
    ui.confirm=()=>{save({status:'running'});return true}
    await assert.rejects(call(name,input),error=>error instanceof AssistantError && error.code==='changed')
    assert.equal(read().status,'running')
    save(before)
    const send=ctx.command
    let compatible=true
    ctx.command=(command,input)=>command==='factory.capabilities' && !compatible?{version:manifest.version,administrativeRevision:0}:send(command,input)
    ui.confirm=()=>{compatible=false;return true}
    await assert.rejects(call(name,input),error=>error.code==='incompatible')
    assert(!requests.includes(operation.command))
    assert(!requests.includes('task.stop'))
    assert.deepEqual(read(),before)
  })
  test(name+' records only the confirmed decision and returns a bounded receipt',async t=>{
    const {call,activity,save,read,ui,requests,calls,root}=await recoveryFixture(t)
    save(structuredClone(operation.patch))
    const before=read()
    let packet
    ui.confirm=(_,value)=>{packet=value.details;return true}
    const result=await call(name,{...activity,...operation.fields})
    assert.equal(packet.baseline,before.baseline)
    assert(packet.operatorDigest)
    assert.equal(result.id,activity.id)
    for(const value of [root,before.goal,'Private fixture','fixture-run-1','Fixture budget decision','Reconsider fixture scope'])assert(!JSON.stringify(result).includes(value))
    assert.equal(requests.filter(command=>command===operation.command).length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    const after=read()
    if(name==='revise_plan'){
      assert.equal(after.plan,null);assert.equal(after.status,'draft');assert.equal(after.planRevisions.at(-1).note,operation.fields.note)
    }else if(name==='answer'){
      assert.equal(after.status,'queued');assert.equal(after.answers.at(-1).text,operation.fields.text)
      assert(!requests.includes('task.start'));assert.deepEqual(packet.questions,before.questions)
    }else if(name==='budget'){
      assert.equal(after.limits.tokens,10000000);assert.equal(after.attempts,before.attempts)
      assert.equal(after.status,before.status);assert.equal(after.budgetDecisions.at(-1).note,operation.fields.note)
    }else if(name==='evidence'){
      const evidence=after.validationEvidence.at(-1)
      for(const [key,value] of Object.entries(operation.fields))assert.equal(evidence[key],value)
      assert.equal(evidence.digest,before.baseline);assert.equal(after.status,before.status)
    }else{
      assert.equal(result.started,true)
      assert.equal(after.status,'queued')
    }
  })
}

test('legacy recovery inspection and cancelled previews never create workspace validation',async t=>{
  const {app,call,activity,read,ui,requests}=await recoveryFixture(t)
  const legacy=read()
  delete legacy.workspaceValidation
  app.store.put('tasks',legacy)
  ui.confirm=()=>false
  for(const [name,{patch,fields,command}] of Object.entries(operations)){
    app.store.put('tasks',{...legacy,...structuredClone(patch)})
    const before=read()
    assert(!Object.hasOwn(before,'workspaceValidation'))
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),before)
    await assert.rejects(call(name,{...activity,...fields}),Closed)
    assert.deepEqual(read(),before)
    assert(!requests.includes(command))
  }
  assert(!requests.includes('task.validation-check'))
})

test('artifact diagnosis follows import and local approval without premature resume',async t=>{
  const {app,call,activity,save,read,ui,requests}=await recoveryFixture(t)
  const path='file.txt'
  save({stage:'documentation-check',stageIndex:read().stages.indexOf('documentation-check'),status:'awaiting_artifacts',
    plan:{paths:[path],externalArtifacts:[{path}],digest:'fixture',approval:{digest:'fixture'}}})
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  async function waiting(status,next){
    const before=read()
    const result=await call('diagnose',activity)
    assert.equal(result.status,status)
    assert.equal(result.next,next)
    assert(!result.eligible.includes('factory_resume'))
    assert(!JSON.stringify(result).includes(path))
    await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
    assert.deepEqual(read(),before)
  }
  await waiting('awaiting_artifacts','generate_or_import_artifact_locally')
  const {artifact,proposal}=await app.command('artifact.import',{taskId:activity.id,path,source:join(read().cwd,path),provenance:'Fixture generator',reference:'fixture-run'})
  assert.equal(proposal,null)
  await waiting('awaiting_artifact_approval','review_artifact_locally')
  await app.command('artifact.approve',{id:artifact.id,digest:artifact.digest,proposalDigest:null,note:'Reviewed fixture'})
  const ready=await call('diagnose',activity)
  assert.equal(ready.status,'draft')
  assert(ready.eligible.includes('factory_resume'))
  assert.equal(dialogs,0)
  assert(!requests.includes('task.start'))
})

test('revising a plan resolves only the selected current question',async t=>{
  const {call,activity,read,save}=await recoveryFixture(t)
  const questions=['First fixture question','Second fixture question']
  save({status:'awaiting_answers',questions,plan:{digest:'plan',paths:['file.txt']},questionCheckpoints:questions.map((text,index)=>({id:'q'+index,text,status:'open',baseline:read().baseline}))})
  await assert.rejects(call('revise_plan',{...activity,note:'Fixture',questionId:'missing'}))
  await call('revise_plan',{...activity,note:'Fixture',questionId:'q0'})
  assert.deepEqual(read().questions,[questions[1]])
  assert.equal(read().status,'awaiting_answers')
  assert.equal(read().questionCheckpoints[1].status,'open')
})

for(const discovery of [true,false])test(discovery?'discovery records one local answer without invoking ordinary answer or starting':'failed planning requires a separate confirmed draft preparation',async t=>{
  const {app:original,root,repository,project,workspace,calls}=makeSut(t)
  original.close()
  const app=factoryApplication({root:join(root,'data'),origin:'http://localhost',providerReadiness:async()=>({status:'ready'}),model:{async run(input){
    calls.push(input)
    if(!discovery)throw Error('Synthetic planning interruption')
    const impact={status:'not_applicable',reason:'Fixture scope',paths:[],targets:[],evidence:['file.txt']}
    const output={summary:'Scope decision',documentation:{openApi:impact,other:impact},paths:[],proposals:[],findings:[],questions:['Private discovery'],validationGaps:[]}
    return {result:withContract(input,output),usage:{input_tokens:1,output_tokens:1}}
  }}})
  t.after(()=>app.close())
  if(discovery){
    const dir=join(repository,'skills/repo-feature-brainstorm')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Discovery')
    app.projects.save({...project,instructionPaths:['AGENTS.md','skills']})
  }
  const {id}=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Fixture',limits:{maxAttempts:2,maxCallsPerProvider:1,autoRepair:false}})
  const activity={id,projectId:project.id}
  const read=()=>app.store.get('tasks',id)
  assert.equal((await app.command('task.validation-check',{id})).status,'checked')
  await app.command('task.start',{id})
  for(let i=0;i<250 && !app.isIdle();i++)await delay(20)
  assert(app.isIdle())
  assert.equal(read().status,discovery?'awaiting_answers':'failed',read().error)
  assert.equal(read().stage,discovery?'intake':'plan')
  assert.equal(calls.length,1)
  assert.equal((await app.command('task.replay',{id})).consistent,true)
  const requests=[],projects=[project.id],dialogs=[]
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={scope:()=>projects,ui,command:(name,input)=>{requests.push({name,input});return app.command(name,input)}}
  const call=(name,fields={})=>dispatch(ctx,'factory_'+name,{...activity,...fields})
  const sent=name=>requests.filter(item=>item.name===name)
  let approve=()=>true
  ui.confirm=(_,packet)=>{dialogs.push(packet.details);return approve()}
  async function refused(name,fields,command){
    const before=read()
    approve=()=>false
    await assert.rejects(call(name,fields),Closed)
    assert.deepEqual(read(),before)
    approve=()=>{projects.pop();return true}
    await assert.rejects(call(name,fields),error=>error.code==='scope_required')
    projects.push(project.id)
    assert.deepEqual(read(),before)
    approve=async()=>{await app.command('task.model',{id,activityModel:{reasoning:read().project.activityModel?.reasoning==='low'?'high':'low'}});return true}
    await assert.rejects(call(name,fields),error=>error.code==='changed')
    assert.equal(read().status,before.status)
    assert.equal(read().stage,before.stage)
    assert.equal(sent(command).length,0)
    approve=()=>true
  }
  if(discovery){
    const questionId=read().questionCheckpoints[0].id
    const answer={questionId,text:'Fixture'}
    await assert.rejects(call('answer',{text:'Fixture'}),error=>error.code==='invalid_fields')
    assert.equal(dialogs.length,0)
    await refused('answer',answer,'task.intake-resolve')
    const result=await call('answer',answer)
    assert.equal(result.queued,false)
    const [{input}]=sent('task.intake-resolve')
    assert.equal(input.note,'Fixture');assert.equal(input.confirm,true)
    assert(input.operatorDigest);assert.equal(input.operatorDigest,dialogs.at(-1).operatorDigest)
    assert.equal(read().questionCheckpoints[0].status,'resolved')
    assert.equal(read().answers.at(-1).text,'Fixture')
    assert.equal(read().status,'draft')
    assert.equal(read().stage,'intake')
  }else{
    await assert.rejects(call('resume'),error=>error.code==='invalid_fields')
    assert.equal(dialogs.length,0)
  }
  const prefix=discovery?'task.intake-plan':'task.plan-retry'
  const fields=discovery?{}:{note:'Review one more attempt',tokens:3000000}
  assert.equal((await call('diagnose')).next,discovery?'prepare_plan':'confirm_plan_retry_locally')
  await refused('resume',fields,prefix+'-prepare')
  const before=read()
  const result=await call('resume',fields)
  assert.equal(result.prepared,true)
  assert.equal(result.started,false)
  assert.equal(sent(prefix+'-prepare').length,1)
  assert(sent(prefix+'-preview').length>0)
  const {input}=sent(prefix+'-prepare')[0]
  assert.equal(input.digest,dialogs.at(-1).preview.digest)
  assert.equal(input.confirm,true)
  assert.equal(read().status,'draft')
  assert.equal(read().stage,'plan')
  assert.equal(read().attempts,before.attempts)
  assert.equal(read().plan,null)
  if(!discovery){
    assert.equal(input.acceptRuntime,true)
    assert.equal(read().limits.maxAttempts,before.attempts+1)
    assert.equal(read().limits.maxCallsPerProvider,2)
    assert.equal(read().limits.autoRepair,false)
    assert.equal(read().budgetDecisions.at(-1).digest,input.digest)
  }
  assert.equal(calls.length,1)
  for(const name of ['task.answer','task.start','task.stop'])assert.equal(sent(name).length,0)
})

test('unlimited planning recovery preserves usage and requires local approval without a numeric threshold',async t=>{
  const {app,call,activity,read,ui,requests}=await recoveryFixture(t)
  const original=read()
  ui.confirm=()=>false
  await assert.rejects(call('budget',{...activity,limits:{tokens:'unlimited'},note:'Remove threshold'}))
  assert.deepEqual(read(),original)
  ui.confirm=()=>true
  await call('budget',{...activity,limits:{tokens:'unlimited'},note:'Remove threshold'})
  assert.equal(read().limits.tokens,'unlimited')
  assert.equal(read().status,original.status)
  await assert.rejects(call('budget',{...activity,limits:{tokens:10000000},note:'Lower threshold'}))
  const task=read()
  app.store.event(task,'runtime_selected',{attemptId:'unlimited-plan',stage:'plan',provider:'codex'})
  app.workflows.save({...task,status:'failed',attempts:1,tokens:12000000},'failed',{error:'Synthetic interruption'})
  const diagnosis=await call('diagnose',activity)
  assert.equal(diagnosis.next,'confirm_plan_retry_locally')
  assert.equal(diagnosis.minimumTokens,undefined)
  await assert.rejects(call('resume',{...activity,note:'Retry',tokens:10000000}))
  const prepared=await call('resume',{...activity,note:'Retry'})
  assert.equal(prepared.started,false)
  assert.equal(read().limits.tokens,'unlimited')
  assert.equal(read().tokens,12000000)
  assert.equal(read().limits.maxAttempts,2)
  assert.equal(read().limits.maxCallsPerProvider,2)
  assert.equal(read().status,'draft')
  assert(!requests.includes('task.start'))
})

test('planning recovery follows the official history and budget checks after a revision',async t=>{
  const {app,call,activity,read,save,ui,requests}=await recoveryFixture(t)
  const original=read()
  assert.equal(original.stage,'plan')
  app.store.event(original,'runtime_selected',{attemptId:'fixture-plan',stage:'plan',provider:'codex'})
  const failed={...original,status:'failed',attempts:1}
  app.workflows.save(failed,'failed',{error:'Synthetic interruption'})
  const preview={taskId:activity.id,projectId:activity.projectId}
  assert.equal((await app.command('task.plan-retry-preview',preview)).limits.maxAttempts,2)
  assert.equal((await call('diagnose',activity)).next,'confirm_plan_retry_locally')
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  async function unavailable(){
    const before=read()
    await assert.rejects(app.command('task.plan-retry-preview',{...preview,tokens:10000000}))
    const result=await call('diagnose',activity)
    assert.equal(result.next,'review_locally')
    assert(result.blockers.includes('planning_recovery_required'))
    assert(!result.eligible.includes('factory_resume'))
    await assert.rejects(call('resume',{...activity,note:'Retry'}),error=>error.code==='unavailable')
    assert.deepEqual(read(),before)
    assert.equal(dialogs,0)
  }
  save({attempts:2})
  assert.equal((await app.command('task.replay',{id:activity.id})).consistent,false)
  await unavailable()
  app.workflows.save({...failed,attempts:50},'failed')
  assert.equal((await app.command('task.replay',{id:activity.id})).consistent,true)
  await unavailable()
  app.workflows.save({...failed,tokens:10000000},'failed')
  await unavailable()
  app.workflows.save({...failed,tokens:failed.limits.tokens},'failed')
  const increased=await call('diagnose',activity)
  assert.equal(increased.minimumTokens,failed.limits.tokens+1)
  await assert.rejects(call('resume',{...activity,note:'Retry'}),error=>error.code==='invalid_fields')
  assert.equal(dialogs,0)
  const result={summary:'Previous plan',paths:['file.txt'],questions:[],findings:[],validationGaps:[],proposals:[]}
  app.workflows.save({...failed,status:'awaiting_plan_approval',plan:{digest:'fixture-plan',paths:result.paths},
    results:[{stage:'plan',baseline:failed.baseline,result}]},'stage_finished',{stage:'plan',status:'awaiting_plan_approval'})
  ui.confirm=()=>true
  await call('revise_plan',{...activity,note:'Revise the fixture plan'})
  assert.equal(read().plan,null)
  assert.equal(read().results.at(-1).stage,'plan')
  app.store.event(read(),'runtime_selected',{attemptId:'fixture-revision',stage:'plan',provider:'codex'})
  app.workflows.save({...read(),status:'failed',attempts:2},'failed')
  assert.equal((await app.command('task.replay',{id:activity.id})).consistent,true)
  ui.confirm=()=>{dialogs++;return false}
  await unavailable()
  assert(!requests.includes('task.plan-retry-prepare') && !requests.includes('task.start'))
})

test('invalid evidence and unsupported budget adjustments never reach a decision',async t=>{
  const {call,activity,ui,read}=await recoveryFixture(t)
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  const evidence={...activity,category:'unit',status:'passed',reference:'fixture'}
  for(const patch of [{reference:'https://fixture.invalid/run?key=private'},{failureKind:'code'},{coversItem:true},{recipeDigest:'a'.repeat(64)},{validationItemId:'isolated'}]){
    await assert.rejects(call('evidence',{...evidence,...patch}),error=>error.code==='invalid_fields')
  }
  for(const limits of [{},{tokens:0},{maxAttempts:51},{maxCallsPerProvider:51},{tokens:read().limits.tokens},{autoRepair:true}]){
    await assert.rejects(call('budget',{...activity,limits,note:'Fixture'}),error=>error.code==='invalid_fields')
  }
  assert.equal(dialogs,0)
})

test('linked evidence is bound to the selected recipe and reviewed baseline',async t=>{
  const {app,call,activity,save,read,ui}=await recoveryFixture(t)
  const recipe={command:'node',args:['--test','{paths}']}
  await app.command('project.test-recipes',{id:activity.projectId,recipes:{isolated:recipe}})
  const baseline=read().baseline
  save({status:'ready_for_manual_review',stage:'done',finalDigest:baseline,plan:{paths:['file.txt'],digest:'plan'},
    results:[{stage:'review',baseline,result:{summary:'Fixture review',questions:[],findings:[],validationGaps:[],reviewAssessment:{
      reviewedBaseline:baseline,verdict:'approved',objectiveGate:'pass',remainingChecks:[],priorFindings:[],
      gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pass',reason:'Fixture evidence',evidence:['file.txt']})),
      coverage:[{path:'file.txt',behavior:'Fixture change',evidence:['file.txt'],gaps:[]}]}}}]})
  const diagnosis=await call('diagnose',activity)
  const isolated=diagnosis.validationItems?.find(item=>item.id==='isolated')
  assert.ok(isolated)
  const {recipeDigest}=isolated
  assert.match(recipeDigest,/^[a-f0-9]{64}$/)
  const before=read()
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  const input={...activity,category:'unit',status:'passed',reference:'fixture-run',validationItemId:'isolated',coversItem:true,recipeDigest}
  await assert.rejects(call('evidence',{...input,recipeDigest:'0'.repeat(64)}),error=>error.code==='invalid_fields')
  assert.equal(dialogs,0)
  ui.confirm=async()=>{await app.command('project.test-recipes',{id:activity.projectId,recipes:{isolated:{...recipe,args:['--test']}}});return true}
  await assert.rejects(call('evidence',input),error=>error.code==='changed')
  assert.deepEqual(read(),before)
  assert(!read().validationEvidence?.length)
  ui.confirm=()=>true
  const current=(await call('diagnose',activity)).validationItems.find(item=>item.id==='isolated')
  assert.ok(current)
  assert.match(current.recipeDigest,/^[a-f0-9]{64}$/)
  assert.notEqual(current.recipeDigest,recipeDigest)
  await assert.rejects(call('evidence',input),error=>error.code==='invalid_fields')
  assert.deepEqual(read(),before)
  await call('evidence',{...input,recipeDigest:current.recipeDigest})
  assert.equal(read().validationEvidence.length,1)
  assert.equal(read().validationEvidence.at(-1).recipeDigest,current.recipeDigest)
  assert.equal((await app.command('task.inspect',{id:activity.id})).mergeValidation.checks.find(item=>item.id==='isolated').status,'passed')
})

test('resume refuses decisions, exhausted budgets and unavailable subscription previews',async t=>{
  const {call,activity,save,read,ctx,ui,requests}=await recoveryFixture(t)
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  for(const status of ['awaiting_plan_approval','awaiting_changes_approval','ready_for_manual_review','completed','revision_required']){
    save({status})
    await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
    assert.equal(dialogs,0)
  }
  save({status:'draft',attempts:read().limits.maxAttempts})
  await assert.rejects(call('resume',activity),error=>error.code==='budget')
  save({attempts:0})
  const send=ctx.command
  for(const reason of ['credit_usage_possible','included_usage_unverified','daily_stage_calls']){
    ctx.command=async(name,args)=>{
      const value=await send(name,args)
      return name==='task.start-preview'?{...value,blocked:[{reason}]}:value
    }
    await assert.rejects(call('resume',activity),error=>error.code===(reason==='daily_stage_calls'?'daily':'subscription'))
  }
  assert(!requests.includes('task.start') && !requests.includes('task.stop'))
})

test('ordinary consent previews keep activity exhaustion separate from provider availability',async t=>{
  const {app,activity,save,read,call,ui,requests}=await recoveryFixture(t)
  const limits={...read().limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}
  save({status:'interrupted',attempts:1,limits})
  app.store.event(read(),'runtime_selected',{attemptId:'used-slot',stage:read().stage,provider:'codex'})
  const before=read()
  const preview=await app.command('task.start-preview',{...activity,reviewDelegation:true})
  assert.deepEqual(preview.blocked,[])
  await assert.rejects(app.command('task.start',{...activity,reviewDelegation:true,startDigest:preview.startDigest}),/budget exhausted/)
  assert.deepEqual(read(),before)
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await assert.rejects(call('resume',activity),error=>error.code==='budget')
  assert.equal(dialogs,0)
  assert(!requests.includes('task.start'))
  const {budget}=await app.command('task.inspect',{id:activity.id})
  await app.command('task.budget',{taskId:activity.id,digest:budget.digest,limits:{maxCallsPerProvider:2},note:'One remaining call'})
  await assert.rejects(app.command('task.start',{...activity,reviewDelegation:true,startDigest:preview.startDigest}),/changed/)
  await assert.rejects(call('resume',activity),Closed)
  assert.equal(dialogs,1)
  assert.equal(read().attempts,1)
  assert.equal(read().status,'interrupted')
  assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,1)
})

test('a consumed provider slot blocks execution before a pause marker exists',async t=>{
  const {app,activity,save,read,call,ui,requests}=await recoveryFixture(t)
  const task=read()
  save({status:'awaiting_answers',stage:'remediate',stageIndex:task.stages.indexOf('quality'),attempts:1,
    questions:['Fixture question'],limits:{...task.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'},
    project:{...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini'}}}})
  app.store.event(read(),'runtime_selected',{attemptId:'fixture-attempt',stage:'remediate',provider:'gemini'})
  assert.equal(read().budgetProvider,undefined)
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  const input={...activity,text:'Fixture answer'}
  const held=await call('diagnose',activity)
  assert.equal(held.next,'factory_budget')
  assert(held.eligible.includes('factory_budget'))
  assert(!held.eligible.includes('factory_answer'))
  await assert.rejects(call('answer',input),error=>error.code==='budget')
  assert.equal(dialogs,0)
  assert(!requests.includes('task.answer'))
  await call('budget',{...activity,limits:{maxCallsPerProvider:2},note:'Allow another fixture call'})
  assert.equal(read().attempts,1)
  assert.equal(read().status,'awaiting_answers')
  assert.equal((await call('diagnose',activity)).next,'factory_answer')
  await call('answer',input)
  assert.equal(read().status,'queued')
  assert.equal(dialogs,2)
})

test('resume retransmits only missing output under the current approved plan',async t=>{
  const {call,activity,save,read,requests,ui}=await recoveryFixture(t)
  save(pendingTransmission(read()))
  assert.equal((await call('diagnose',activity)).recovery,'resume_output')
  let packet
  ui.confirm=(_,value)=>{packet=value.details;return true}
  const result=await call('resume',activity)
  assert.equal(result.started,true)
  assert.equal(packet.planDigest,'approved')
  assert.deepEqual(packet.missing,['file.txt'])
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(name=>name==='task.resume-output').length,1)
  assert(!requests.includes('task.start'))
})

test('operator guards reject conflicting identifiers and stale digests while legacy evidence remains available',async t=>{
  const {app,activity,read}=await recoveryFixture(t)
  const {operatorDigest}=await app.command('task.inspect',{id:activity.id})
  const guard={...activity,operatorTaskId:activity.id,operatorDigest}
  for(const name of ['task.answer','task.revise-plan','task.budget','task.evidence','task.resume-output']){
    await assert.rejects(app.command(name,{...guard,taskId:'foreign'}),/Conflicting/)
  }
  const evidence={id:activity.id,digest:read().baseline,category:'manual',status:'passed',reference:'fixture-legacy'}
  await app.command('task.evidence',evidence)
  await assert.rejects(app.command('task.evidence',{...guard,...evidence}),/Activity changed/)
  assert.equal(read().validationEvidence.length,1)
})

test('a timed-out recovery is never repeated and private errors are not returned',async t=>{
  const {call,activity,ctx,requests}=await recoveryFixture(t)
  const send=ctx.command
  let attempts=0
  ctx.command=(name,args)=>{
    if(name==='task.evidence'){attempts++;throw new DOMException('private fixture path','TimeoutError')}
    return send(name,args)
  }
  await assert.rejects(call('evidence',{...activity,...operations.evidence.fields}),error=>error.code==='uncertain' && !error.message.includes('private fixture'))
  assert.equal(attempts,1)
  assert(!requests.includes('task.start'))
})
