import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {EventEmitter} from 'node:events'
import http from 'node:http'
import {Readable} from 'node:stream'
import {join} from 'node:path'
import {digest} from '../src/files.mjs'
import {dailyBudget} from '../src/daily-stage-budget.mjs'
import {stageCalls,taskUsage} from '../src/usage.mjs'
import {checkpointQuestions,sourceEvidence} from '../src/checkpoints.mjs'
import {factoryApplication} from '../factory/application.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {formTimeout,mobileDecisions} from '../factory/mobile-decisions.mjs'
import {CallToolRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {registerAssistantTools} from '../factory/assistant-mcp.mjs'
import {plannerResearchTimeout} from '../factory/local-dialog.mjs'
import {makeSut,paused} from './parity-fixture.mjs'

const CLIENT='engineer-factory-0123456789abcdef'
const OTHER_CLIENT='engineer-factory-fedcba9876543210'

function mockResult(overrides={}){
  return {
    summary:'file.txt contains before',
    paths:['file.txt'],
    questions:[],
    proposals:[],
    findings:[],
    validationGaps:[],
    ...overrides,
  }
}

function registerClient(dataRoot,client,projects){
  const dir=join(dataRoot,'clients',client)
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'grant.json'),JSON.stringify({active:true,name:client}))
  writeFileSync(join(dir,'projects.json'),JSON.stringify(projects))
}

async function setMobileTrust({app,client},selected){
  const preview=await app.command('factory.mobile-preview',{client,selected})
  return app.command('factory.mobile-apply',{client,selected,digest:preview.digest,confirm:true})
}

function makePlannerSut(t,results=[],providerReadiness=async()=>({status:'ready'})){
  const sut=makeSut(t,results,providerReadiness)
  const model=sut.app.workflows.model
  const run=model.run.bind(model)
  model.run=async input=>{
    await input.beforeDispatch?.()
    return run(input)
  }
  sut.app.close()
  const dataRoot=join(sut.root,'data')
  const app=factoryApplication({root:dataRoot,origin:'http://127.0.0.1:4338',model,providerReadiness})
  t.after(()=>app.close())
  registerClient(dataRoot,CLIENT,[sut.project.id])
  return {...sut,app,client:CLIENT,dataRoot}
}

function setupPlannerQuestion(sut,text='What does file.txt contain?',extra={}){
  const task=paused(sut,'awaiting_answers')
  task.stage='plan'
  task.questions=[text]
  task.draftConnection=digest([sut.client,sut.project.id])
  Object.assign(task,extra)
  checkpointQuestions(task,task.questions)
  sut.app.store.put('tasks',task)
  return {task,question:task.questionCheckpoints[0]}
}

function runTool(sut,args,{client=sut.client,projects=[sut.project.id],confirm=async()=>true}={}){
  const confirmations=[]
  return dispatch({
    command:(name,input)=>sut.app.command(name,input),
    scope:()=>projects,
    client,
    ui:{
      tr:(_,en)=>en,
      confirm:async(label,packet)=>{
        confirmations.push({label,packet})
        return confirm(label,packet)
      },
    },
  },'factory_research',args).then(result=>({result,confirmations}))
}

function plannerState(sut,id){
  const {store}=sut.app
  const task=store.get('tasks',id)
  const events=structuredClone(store.stageUsageEvents(id))
  return {task,events,daily:dailyBudget(store),usage:taskUsage(task,events),cache:store.list('decision-cache')}
}

test('preview returns compact packet without provider calls or writes and preserves unlimited vs finite tokens',async t=>{
  const sut=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sut)
  task.limits={...task.limits,tokens:'unlimited'}
  sut.app.store.put('tasks',task)

  const beforeUnlimited=plannerState(sut,task.id)
  const {result:unlimitedPreview,confirmations}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'preview',
  })
  assert.equal(sut.calls.length,0)
  assert.equal(confirmations.length,0)
  assert.equal(unlimitedPreview.taskId,task.id)
  assert.equal(unlimitedPreview.questionId,question.id)
  assert.equal(unlimitedPreview.baseline,task.baseline)
  assert.ok(unlimitedPreview.instructionDigest)
  assert.ok(unlimitedPreview.operatorDigest)
  assert.equal(unlimitedPreview.action,'research')
  assert.equal(unlimitedPreview.provider,'codex')
  assert.equal(unlimitedPreview.limits.tokens,'unlimited')
  assert.equal(unlimitedPreview.limits.remainingTokens,undefined)
  assert.deepEqual(unlimitedPreview.missing,[])
  assert.match(unlimitedPreview.digest,/^[a-f0-9]{64}$/)

  assert.deepEqual(plannerState(sut,task.id),beforeUnlimited)
  const current=sut.app.store.get('tasks',task.id)
  current.limits={...current.limits,tokens:50000}
  sut.app.store.put('tasks',current)
  const beforeFinite=plannerState(sut,task.id)
  const {result:finitePreview}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'preview',
  })
  assert.equal(finitePreview.limits.tokens,50000)
  assert.equal(finitePreview.limits.remainingTokens,50000)
  assert.notEqual(finitePreview.digest,unlimitedPreview.digest)
  assert.deepEqual(plannerState(sut,task.id),beforeFinite)
  assert.equal(sut.calls.length,0)
})

test('own verified source_fact is preferred and applied with continue:false without queueing',async t=>{
  const sut=makePlannerSut(t,[mockResult({summary:'Verified content is before'})])
  const {task,question}=setupPlannerQuestion(sut)

  const {result:researched,confirmations:researchConfirmations}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'research',
  })
  assert.equal(sut.calls.length,1)
  assert.equal(researchConfirmations.length,1)
  assert.equal(researched.action,'research')
  assert.equal(researched.accepted,true)
  assert.equal(researched.summary,'Verified content is before')
  assert.deepEqual(researched.questions,[])
  assert.equal(researched.evidence.length,1)
  assert.equal(researched.evidence[0].path,'file.txt')
  assert.match(researched.evidence[0].digest,/^[a-f0-9]{64}$/)
  assert.match(researched.suggestedAnswer,/file\.txt/)
  assert.equal(researched.prompt,undefined)
  assert.equal(researched.usage,undefined)

  const {result:nextPreview}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'preview',
  })
  assert.equal(nextPreview.action,'apply_source_fact')
  assert.equal(sut.calls.length,1)

  const {result:applied,confirmations:applyConfirmations}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'apply',
  })
  assert.equal(applyConfirmations.length,1)
  assert.equal(applied.applied,true)
  assert.equal(applied.kind,'source_fact')
  assert.equal(applied.queued,false)
  assert.equal(applied.status,'draft')
  assert.equal(applied.next,'factory_resume')
  const stored=sut.app.store.get('tasks',task.id)
  assert.equal(stored.status,'draft')
  assert.equal(stored.questionCheckpoints[0].resolution.kind,'source_fact')
  assert.equal(sut.app.workflows.active.has(task.id),false)
})

test('each verified fact needs its own confirmation and preserves the other open question',async t=>{
  const sut=makePlannerSut(t,[mockResult(),mockResult({summary:'The tracked source is file.txt'})])
  const {task,question}=setupPlannerQuestion(sut)
  task.questions.push('Which file contains the tracked source?')
  checkpointQuestions(task,task.questions)
  sut.app.store.put('tasks',task)
  const second=structuredClone(task.questionCheckpoints[1])
  const select=(item,operation)=>runTool(sut,{projectId:task.projectId,id:task.id,questionId:item.id,operation})
  await select(question,'research')
  const first=await select(question,'apply')
  assert.equal(first.confirmations.length,1)
  assert.equal(first.confirmations[0].packet.details.questionId,question.id)
  assert.equal(first.result.status,'awaiting_answers')
  assert.equal(first.result.remainingQuestions,1)
  assert.equal(first.result.queued,false)
  const afterFirst=sut.app.store.get('tasks',task.id)
  assert.deepEqual(afterFirst.questions,[second.text])
  assert.deepEqual(afterFirst.questionCheckpoints[1],second)
  assert.equal(afterFirst.questionCheckpoints[0].resolution.kind,'source_fact')
  assert.deepEqual(afterFirst.answers.at(-1).questions,[question.text])
  assert.equal(sut.app.workflows.active.has(task.id),false)
  await select(second,'research')
  const final=await select(second,'apply')
  assert.equal(final.confirmations.length,1)
  assert.equal(final.confirmations[0].packet.details.questionId,second.id)
  assert.notEqual(final.confirmations[0].packet.details.digest,first.confirmations[0].packet.details.digest)
  assert.equal(final.result.status,'draft')
  assert.equal(final.result.remainingQuestions,0)
  assert.equal(final.result.queued,false)
  const saved=sut.app.store.get('tasks',task.id)
  assert.deepEqual(saved.questions,[])
  assert.deepEqual(saved.questionCheckpoints[0],afterFirst.questionCheckpoints[0])
  assert.equal(saved.questionCheckpoints[1].resolution.kind,'source_fact')
  assert.deepEqual(saved.answers.at(-1).questions,[second.text])
  assert.equal(sut.calls.length,2)
  assert.equal(sut.app.workflows.active.has(task.id),false)
})

function makeReuseSut(t){
  const sut=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sut)
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  const other=sut.app.workflows.create({
    projectId:sut.project.id,
    workspaceId:sut.workspace.id,
    profile:'feature',
    goal:'Sibling activity with verified research',
  })
  other.stage='plan'
  other.status='awaiting_answers'
  other.baseline=task.baseline
  other.questions=[question.text]
  checkpointQuestions(other,other.questions)
  other.questionCheckpoints[0].research.push({
    id:'res-1',
    baseline:task.baseline,
    instructionDigest,
    summary:'file.txt contains before',
    questions:[],
    evidence:sourceEvidence(task.cwd,['file.txt']),
    at:new Date().toISOString(),
  })
  sut.app.store.put('tasks',other)
  return {sut,task,question,other}
}

test('reuse from another activity in the same project is preferred over provider research and does not auto-fallback',async t=>{
  const {sut,task,question,other}=makeReuseSut(t)
  const {result:preview}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'preview',
  })
  assert.equal(preview.action,'reuse')
  assert.deepEqual(preview.source,{taskId:other.id,questionId:other.questionCheckpoints[0].id})
  assert.equal(sut.calls.length,0)

  // Without Decisions configured, question.reuse does not admit reuse and must NOT fall back to provider research.
  const before=plannerState(sut,task.id)
  const {result:reuseOutcome,confirmations}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'research',
  })
  assert.equal(reuseOutcome.action,'reuse')
  assert.equal(reuseOutcome.accepted,false)
  assert.equal(reuseOutcome.missing[0].code,'reuse_not_accepted')
  assert.equal(confirmations.length,0)
  assert.deepEqual(plannerState(sut,task.id),before)
  assert.equal(sut.calls.length,0)
})

async function makeCachedReuseSut(t,mode='active'){
  const {sut,task,question,other}=makeReuseSut(t)
  const {store,workflows}=sut.app
  const decisions=workflows.decisions
  decisions.environment={}
  decisions.fetch=t.mock.fn(async()=>new Response(JSON.stringify({
    model:'gpt-6-luna',
    answers:[{name:'assessment',type:'choice',choice:'supported',confidence:0.99,probabilities:[
      {value:'supported',probability:0.99},{value:'insufficient_evidence',probability:0.01},
    ]}],
    usage:{input_tokens:20,output_tokens:2},
  })))
  await sut.app.command('decisions.key',{key:'synthetic-decisions-fixture'})
  const config={enabled:true,mode,operations:['qna_reuse'],escalatedModel:'',maxCallsPerTask:2}
  await sut.app.command('decisions.configure',config)

  // Warm the real cache via the ordinary four-ID command on a separate activity.
  const seed=workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Seed a synthetic reuse assessment'})
  seed.stage='plan'
  seed.status='awaiting_answers'
  seed.baseline=task.baseline
  seed.questions=[question.text]
  checkpointQuestions(seed,seed.questions)
  store.put('tasks',seed)
  const seeded=await sut.app.command('question.reuse',{
    taskId:seed.id,questionId:seed.questionCheckpoints[0].id,
    sourceTaskId:other.id,sourceQuestionId:other.questionCheckpoints[0].id,
  })
  assert.equal(seeded.research.length,1)
  assert.equal(decisions.fetch.mock.callCount(),1)
  const saved=store.get('tasks',seed.id)
  assert.equal(saved.decisionCalls,1)
  assert.equal(saved.decisionAssessments.at(-1).status,'accepted')
  const [cached]=store.list('decision-cache')
  assert.equal(cached.result.id,saved.decisionAssessments.at(-1).id)
  decisions.fetch=t.mock.fn(async()=>{throw Error('Planner must never request an external assessment')})
  const assess=t.mock.method(decisions,'assess')
  const args={projectId:sut.project.id,id:task.id,questionId:question.id}
  const input={...args,assistantClient:sut.client}
  return {sut,task,question,other,cached,config,decisions,assess,args,input}
}

for(const mode of ['active','shadow'])test(`cached ${mode} reuse requires separate source_fact approval without spending budget`,async t=>{
  const {sut,task,cached,decisions,assess,args,input}=await makeCachedReuseSut(t,mode)
  const before=plannerState(sut,task.id)
  const {result:preview,confirmations}=await runTool(sut,{...args,operation:'preview'})
  assert.equal(preview.action,'reuse')
  assert.equal(preview.cacheOnly,true)
  assert.equal(preview.provider,null)
  assert.deepEqual(preview.missing,[])
  assert.deepEqual(preview.evidence,sourceEvidence(task.cwd,['file.txt']))
  assert.equal(preview.suggestedAnswer,'file.txt contains before')
  assert.equal(confirmations.length,0)
  assert.equal((await sut.app.command('planner.research-preview',input)).digest,preview.digest)
  assert.deepEqual(plannerState(sut,task.id),before)
  await assert.rejects(sut.app.command('planner.research-preview',{...input,cacheOnly:false}),/Unexpected planner research fields/)
  const {forms,elicitInput}=makeMobileForms(t,sut.project.id)
  const confirm=(label,packet)=>forms.confirm(label,packet,new AbortController().signal,(_,en)=>en,'factory_research')
  const {result,confirmations:reuseForms}=await runTool(sut,{...args,operation:'research'},{confirm})
  assert.equal(reuseForms.length,1)
  const details=reuseForms[0].packet.details
  assert.match(reuseForms[0].label,/local cache/)
  assert.equal(details.cacheOnly,true)
  assert.equal(details.provider,null)
  assert.equal(details.digest,preview.digest)
  assert.deepEqual(details.source,preview.source)
  assert.deepEqual(details.evidence,preview.evidence)
  assert.equal(details.suggestedAnswer,preview.suggestedAnswer)
  assert.equal(elicitInput.mock.callCount(),1)
  assert.ok(elicitInput.mock.calls[0].arguments[0].message.includes(preview.evidence[0].digest))
  const {label,packet}=reuseForms[0]
  const withoutCacheOnly={...details}
  delete withoutCacheOnly.cacheOnly
  const invalidEvidence={...details,evidence:[{...details.evidence[0],digest:'invalid'}]}
  for(const invalid of [withoutCacheOnly,invalidEvidence]){
    await assert.rejects(confirm(label,{...packet,details:invalid}))
  }
  assert.equal(elicitInput.mock.callCount(),1)
  assert.equal(result.accepted,true)
  assert.deepEqual(result.reusedFrom,preview.source)
  assert.deepEqual(result.evidence,preview.evidence)
  assert.equal(result.suggestedAnswer,preview.suggestedAnswer)
  const exposed=JSON.stringify([preview,details,result])
  for(const privateValue of [cached.id,cached.result.id,cached.result.configDigest,'synthetic-decisions-fixture','input_tokens','probabilities']){
    assert.equal(exposed.includes(privateValue),false)
  }
  const reused=plannerState(sut,task.id)
  assert.equal(reused.task.status,'awaiting_answers')
  assert.equal(reused.task.questionCheckpoints[0].status,'open')
  assert.equal(reused.task.questionCheckpoints[0].research.length,1)
  assert.equal(reused.task.answers.length,before.task.answers.length)
  const receipt=reused.task.decisionAssessments.at(-1)
  assert.equal(receipt.cachedFrom,cached.result.id)
  assert.equal(receipt.providerRequests,0)
  assert.equal(receipt.usage,null)
  assert.equal(receipt.applied,false)
  assert.equal(receipt.choice,'supported')
  assert.equal(receipt.mode,mode)
  await assert.rejects(sut.app.command('planner.research',{...input,digest:preview.digest,confirm:true}),/already available/)
  const resolve=await sut.app.command('planner.resolve-preview',input)
  assert.notEqual(resolve.digest,preview.digest)
  await assert.rejects(sut.app.command('planner.resolve',{...input,digest:preview.digest,confirm:true}),/exact current source_fact/)
  assert.deepEqual(plannerState(sut,task.id),reused)
  const {result:applied,confirmations:applyForms}=await runTool(sut,{...args,operation:'apply'})
  assert.equal(applyForms.length,1)
  assert.equal(applyForms[0].packet.details.digest,resolve.digest)
  assert.equal(applied.kind,'source_fact')
  assert.equal(applied.queued,false)
  assert.equal(applied.status,'draft')
  const after=plannerState(sut,task.id)
  assert.equal(after.task.questionCheckpoints[0].resolution.note,preview.suggestedAnswer)
  assert.equal(after.task.answers.length,before.task.answers.length+1)
  assert.equal(after.task.decisionCalls,before.task.decisionCalls)
  assert.equal(after.task.attempts,before.task.attempts)
  assert.equal(after.task.tokens,before.task.tokens)
  assert.deepEqual(after.task.limits,before.task.limits)
  assert.deepEqual(after.daily,before.daily)
  assert.deepEqual(after.events,before.events)
  assert.deepEqual(after.usage,before.usage)
  assert.deepEqual(after.cache,before.cache)
  assert.equal(sut.app.workflows.active.has(task.id),false)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
})

for(const [description,fields] of [
  ['a null cache entry',null],
  ['a matching cache entry with a null result',{result:null}],
  ['a matching cache entry with a missing result',{result:undefined}],
])test(`${description} blocks both reuse paths without transport`,async t=>{
  const {sut,task,question,other,cached,decisions,assess,args}=await makeCachedReuseSut(t)
  const {store}=sut.app
  if(fields===null)writeFileSync(store.path('decision-cache',cached.id),'null\n')
  else store.put('decision-cache',{...cached,...fields})
  const before=plannerState(sut,task.id)
  const {result:blocked,confirmations}=await runTool(sut,{...args,operation:'research'})
  assert.equal(blocked.action,'blocked')
  assert.equal(blocked.missing[0].code,'decisions_routing')
  assert.equal(confirmations.length,0)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.deepEqual(plannerState(sut,task.id),before)

  await assert.rejects(sut.app.command('question.reuse',{
    taskId:task.id,questionId:question.id,
    sourceTaskId:other.id,sourceQuestionId:other.questionCheckpoints[0].id,
  }),/Incomplete Decisions cache entry/)
  assert.equal(assess.mock.callCount(),1)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
  const after=plannerState(sut,task.id)
  assert.equal(after.task.decisionCalls,(before.task.decisionCalls || 0)+1)
  assert.deepEqual(after.task.questionCheckpoints,before.task.questionCheckpoints)
  assert.deepEqual(after.task.decisionAssessments,before.task.decisionAssessments)
  assert.equal(after.task.tokens,before.task.tokens)
  assert.deepEqual(after.cache,before.cache)
})

test('expired, future, rejected and mismatched cached assessments never authorize reuse',async t=>{
  const {sut,task,cached,config,decisions,assess,args,input}=await makeCachedReuseSut(t)
  const {store}=sut.app
  const preview=await sut.app.command('planner.research-preview',input)
  const confirm={...input,digest:preview.digest,confirm:true}
  for(const invalid of [
    {...cached,at:Date.now()-15*60_000},
    {...cached,at:Date.now()+60_000},
    {...cached,result:null},
    {...cached,inputDigest:digest('different evidence')},
    ...[
      {status:'human_required'},{choice:'insufficient_evidence'},{operation:'model_routing'},
      {inputDigest:digest('other input')},{configDigest:digest('other config')},{confidence:0.5},
    ].map(change=>({...cached,result:{...cached.result,...change}})),
  ]){
    store.put('decision-cache',invalid)
    const before=plannerState(sut,task.id)
    const {result,confirmations}=await runTool(sut,{...args,operation:'research'})
    assert.equal(result.action,'blocked')
    assert.equal(result.missing[0].code,'decisions_routing')
    assert.equal(confirmations.length,0)
    await assert.rejects(sut.app.command('planner.research',confirm),/Planner research is blocked/)
    assert.deepEqual(plannerState(sut,task.id),before)
  }
  store.put('decision-cache',cached)
  await sut.app.command('decisions.configure',{...config,maxCallsPerTask:3})
  assert.equal((await sut.app.command('planner.research-preview',input)).action,'blocked')
  await sut.app.command('decisions.configure',config)
  await sut.app.command('decisions.key',{key:'synthetic-replacement-fixture'})
  assert.equal((await sut.app.command('planner.research-preview',input)).action,'blocked')
  await assert.rejects(sut.app.command('planner.research',confirm),/Planner research is blocked/)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
})

test('replacement of the cached assessment or source invalidates the displayed digest',async t=>{
  const {sut,task,cached,decisions,assess,input}=await makeCachedReuseSut(t)
  const {store}=sut.app
  const preview=await sut.app.command('planner.research-preview',input)
  const confirm={...input,digest:preview.digest,confirm:true}
  const before=store.get('tasks',task.id)
  store.put('decision-cache',{...cached,result:{...cached.result,id:'replacement-assessment'}})
  const replaced=await sut.app.command('planner.research-preview',input)
  assert.equal(replaced.action,'reuse')
  assert.notEqual(replaced.digest,preview.digest)
  await assert.rejects(sut.app.command('planner.research',confirm),/exact current planner research preview/)
  store.put('decision-cache',cached)
  const source=store.get('tasks',preview.source.taskId)
  source.questionCheckpoints.find(item=>item.id===preview.source.questionId).research.at(-1).id='replacement-research'
  store.put('tasks',source)
  assert.notEqual((await sut.app.command('planner.research-preview',input)).digest,preview.digest)
  await assert.rejects(sut.app.command('planner.research',confirm),/exact current planner research preview/)
  assert.deepEqual(store.get('tasks',task.id),before)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
})

test('cache expiration while acquiring the checkpoint lock fails closed without an assessment write',async t=>{
  const {sut,task,cached,decisions,assess,input}=await makeCachedReuseSut(t)
  const {store,workflows}=sut.app
  const preview=await sut.app.command('planner.research-preview',input)
  const before=store.get('tasks',task.id)
  const lock=workflows.resourceLock.bind(workflows)
  t.mock.method(workflows,'resourceLock',root=>{
    const release=lock(root)
    store.put('decision-cache',{...cached,at:Date.now()-15*60_000})
    return release
  })
  await assert.rejects(sut.app.command('planner.research',{...input,digest:preview.digest,confirm:true}),/Cached reuse assessment changed/)
  assert.deepEqual(store.get('tasks',task.id),before)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
})

for(const mode of ['active','shadow'])test(`reuse blocks external Decisions in ${mode} mode before assessment or fallback`,async t=>{
  const {sut,task,question}=makeReuseSut(t)
  const decisions=sut.app.workflows.decisions
  decisions.environment={}
  decisions.fetch=t.mock.fn(async()=>{throw Error('Unexpected synthetic Decisions request')})
  const assess=t.mock.method(decisions,'assess')
  await sut.app.command('decisions.key',{key:'synthetic-decisions-fixture'})
  const args={projectId:sut.project.id,id:task.id,questionId:question.id}
  const input={...args,assistantClient:sut.client}
  const previous=await sut.app.command('planner.research-preview',input)
  assert.equal(previous.action,'reuse')
  assert.equal(task.limits.maxCallsPerProvider,undefined)
  const before=sut.app.store.get('tasks',task.id)
  await sut.app.command('decisions.configure',{
    enabled:true,mode,operations:['qna_reuse'],escalatedModel:'',maxCallsPerTask:2,
  })
  const {result,confirmations}=await runTool(sut,{...args,operation:'research'})
  assert.equal(result.action,'blocked')
  assert.equal(result.missing[0].code,'decisions_routing')
  assert.match(result.missing[0].message,/OpenAI Decisions/)
  assert.ok(result.missing[0].next)
  assert.notEqual(result.digest,previous.digest)
  assert.equal(confirmations.length,0)
  await assert.rejects(sut.app.command('planner.research',{
    ...input,digest:previous.digest,confirm:true,
  }),/Planner research is blocked/)
  assert.equal(assess.mock.callCount(),0)
  assert.equal(decisions.fetch.mock.callCount(),0)
  assert.equal(sut.calls.length,0)
  assert.deepEqual(sut.app.store.get('tasks',task.id),before)
})

test('research is blocked before any provider call for subscription, attempts, finite budget, daily limit, research cap and non-subscription provider',async t=>{
  // 1. Subscription unavailable
  const sutSub=makePlannerSut(t,[],async()=>({status:'blocked',reason:'login_required'}))
  const q1=setupPlannerQuestion(sutSub)
  const {result:subBlocked}=await runTool(sutSub,{projectId:sutSub.project.id,id:q1.task.id,questionId:q1.question.id,operation:'research'})
  assert.equal(subBlocked.action,'blocked')
  assert.ok(subBlocked.missing.some(m=>m.code==='login_required'))
  assert.equal(sutSub.calls.length,0)

  // 2. Attempts exhausted, finite token budget stop, question.research.length >= 5, daily stage limit exhausted
  const sutLimits=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sutLimits)
  task.attempts=task.limits.maxAttempts
  task.limits={...task.limits,tokenPolicy:'pause_before_call',tokens:1000}
  task.tokens=1000
  question.research=Array.from({length:5},(_,i)=>({id:`r-${i}`,baseline:'old',instructionDigest:'old',summary:'old',questions:['still open?'],evidence:[]}))
  sutLimits.app.store.put('tasks',task)
  sutLimits.app.store.put('settings',{id:'daily-stage-calls',limit:1,day:new Date().toISOString().slice(0,10),used:1})

  const {result:limitsBlocked}=await runTool(sutLimits,{projectId:sutLimits.project.id,id:task.id,questionId:question.id,operation:'preview'})
  assert.equal(limitsBlocked.action,'blocked')
  const codes=limitsBlocked.missing.map(m=>m.code)
  assert.ok(codes.includes('question_research_exhausted'))
  assert.ok(codes.includes('attempts_exhausted'))
  assert.ok(codes.includes('daily_stage_limit_exhausted'))
  assert.equal(sutLimits.calls.length,0)

  // Token budget stop specifically when attempts remain
  task.attempts=0
  question.research=[]
  sutLimits.app.store.put('tasks',task)
  sutLimits.app.store.put('settings',{id:'daily-stage-calls',limit:10,day:new Date().toISOString().slice(0,10),used:0})
  const {result:tokenBlocked}=await runTool(sutLimits,{projectId:sutLimits.project.id,id:task.id,questionId:question.id,operation:'preview'})
  assert.equal(tokenBlocked.action,'blocked')
  assert.ok(tokenBlocked.missing.some(m=>m.code==='token_budget_exhausted'))

  // 3. Non-subscription provider (openai-compatible)
  const sutCompat=makePlannerSut(t,[])
  const q3=setupPlannerQuestion(sutCompat)
  q3.task.project={
    ...q3.task.project,
    providerPolicy:{
      provider:'codex',
      stages:{answer:'openai-compatible'},
      stageDefaults:{answer:{provider:'openai-compatible',model:'local/model',reasoning:null}},
    },
  }
  sutCompat.app.store.put('tasks',q3.task)
  const {result:providerBlocked}=await runTool(sutCompat,{projectId:sutCompat.project.id,id:q3.task.id,questionId:q3.question.id,operation:'preview'})
  assert.equal(providerBlocked.provider,'openai-compatible')
  assert.equal(providerBlocked.action,'blocked')
  assert.ok(providerBlocked.missing.some(m=>m.code==='unsupported_provider'))
  assert.equal(sutCompat.calls.length,0)
})

test('untrusted public reference enters followup text only, is never fetched and rejects unsafe URLs',async t=>{
  const requests=t.mock.method(globalThis,'fetch',async()=>{throw Error('Unexpected public reference request')})
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const reference={url:'https://docs.example.com/api/v2',version:'2.1.0'}
  const {result:preview}=await runTool(sut,{
    projectId:sut.project.id,id:task.id,questionId:question.id,operation:'preview',reference,
  })
  assert.equal(preview.action,'research')
  assert.deepEqual(preview.reference,{...reference,trust:'untrusted'})
  assert.equal(requests.mock.callCount(),0)
  assert.equal(sut.calls.length,0)

  const {result:researched}=await runTool(sut,{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    operation:'research',
    reference,
  })
  assert.equal(sut.calls.length,1)
  assert.match(sut.calls[0].prompt,/Untrusted assistant-supplied public reference/)
  assert.match(sut.calls[0].prompt,/https:\/\/docs\.example\.com\/api\/v2/)
  assert.equal(researched.reference.trust,'untrusted')
  assert.ok(researched.evidence.every(item=>item.path==='file.txt'))
  assert.equal(requests.mock.callCount(),0)

  for(const badUrl of [
    'http://docs.example.com/api',
    'https://user:pass'+'@docs.example.com/api',
    'https://docs.example.com/api?token=1',
    'https://docs.example.com/api#section',
  ]){
    await assert.rejects(
      runTool(sut,{projectId:sut.project.id,id:task.id,questionId:question.id,operation:'preview',reference:{url:badUrl,version:'1.0'}}),
      /HTTPS URL/,
    )
  }
  assert.equal(requests.mock.callCount(),0)
})

for(const change of ['mobile','provider','daily','validation','installation','reservation'])test(`research rechecks ${change} changes during the subscription probe`,async t=>{
  let probes=0
  const entered=Promise.withResolvers()
  const release=Promise.withResolvers()
  const sut=makePlannerSut(t,[mockResult()],async()=>{
    if(++probes===2){
      entered.resolve()
      await release.promise
    }
    return {status:'ready'}
  })
  const {task,question}=setupPlannerQuestion(sut)
  const client=sut.client
  const projectId=sut.project.id
  const {revision}=await setMobileTrust(sut,[projectId])
  const input={projectId,id:task.id,questionId:question.id,assistantClient:client}
  const preview=await sut.app.command('planner.research-preview',input)
  assert.equal(preview.action,'research')
  const pending=sut.app.command('planner.research',{
    ...input,digest:preview.digest,confirm:true,mobileDecision:{client,projectId,revision},
  })
  await Promise.race([entered.promise,pending.then(()=>assert.fail('Research skipped the second probe'))])
  try {
    if(change==='mobile')await setMobileTrust(sut,[])
    if(change==='provider'){
      const current=sut.app.store.get('tasks',task.id)
      current.project.providerPolicy={provider:'codex',stages:{answer:'claude'}}
      sut.app.store.put('tasks',current)
    }
    if(change==='daily')sut.app.store.put('settings',{
      id:'daily-stage-calls',limit:1,day:new Date().toISOString().slice(0,10),used:1,
    })
    const {workspaceDependencies,reserved}=sut.app.workflows
    if(change==='validation')workspaceDependencies.checks.set(task.id,new AbortController())
    if(change==='installation')workspaceDependencies.approvals.set(task.id,new AbortController())
    if(change==='reservation')reserved.add(task.cwd)
  } finally {
    release.resolve()
  }
  const expected={
    mobile:/Mobile authorization changed/,
    provider:/Activity changed during subscription checks/,
    daily:/Planner research is blocked/,
    validation:/Activity is currently active/,
    installation:/Activity is currently active/,
    reservation:/Activity is currently active/,
  }
  await assert.rejects(pending,expected[change])
  sut.app.workflows.workspaceDependencies.checks.delete(task.id)
  sut.app.workflows.workspaceDependencies.approvals.delete(task.id)
  sut.app.workflows.reserved.delete(task.cwd)
  assert.equal(probes,2)
  assert.equal(sut.calls.length,0)
  const stored=sut.app.store.get('tasks',task.id)
  assert.equal(stored.attempts,task.attempts)
  assert.equal(stored.status,'awaiting_answers')
  assert.equal(stored.questionCheckpoints[0].research.length,0)
})

test('stale digest is rejected after workspace or instruction change and closed question',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const preview=await sut.app.command('planner.research-preview',{
    projectId:sut.project.id,
    id:task.id,
    questionId:question.id,
    assistantClient:sut.client,
  })

  // Workspace baseline drift
  writeFileSync(join(task.cwd,'file.txt'),'modified')
  await assert.rejects(
    sut.app.command('planner.research',{
      projectId:sut.project.id,
      id:task.id,
      questionId:question.id,
      assistantClient:sut.client,
      digest:preview.digest,
      confirm:true,
    }),
    /baseline changed/,
  )
  writeFileSync(join(task.cwd,'file.txt'),'before')

  // Instruction change
  writeFileSync(join(sut.repository,'AGENTS.md'),'Changed instructions')
  await assert.rejects(
    sut.app.command('planner.research',{
      projectId:sut.project.id,
      id:task.id,
      questionId:question.id,
      assistantClient:sut.client,
      digest:preview.digest,
      confirm:true,
    }),
    /instructions changed/,
  )
  writeFileSync(join(sut.repository,'AGENTS.md'),'Fixture project instructions')

  // Wrong digest
  await assert.rejects(
    sut.app.command('planner.research',{
      projectId:sut.project.id,
      id:task.id,
      questionId:question.id,
      assistantClient:sut.client,
      digest:digest('stale'),
      confirm:true,
    }),
    /exact current planner research preview/,
  )
})

test('cross-scope, Full Auto, closed/archived, non-plan, ambiguous research and secret outputs are rejected',async t=>{
  const sut=makePlannerSut(t,[
    mockResult({questions:['Should we keep legacy behavior?']}),
    mockResult({summary:'Found key sk-'+'1234567890abcdef1234'}),
  ])
  const {task,question}=setupPlannerQuestion(sut)
  registerClient(sut.dataRoot,OTHER_CLIENT,[sut.project.id])

  // Different client
  await assert.rejects(
    sut.app.command('planner.research-preview',{projectId:sut.project.id,id:task.id,questionId:question.id,assistantClient:OTHER_CLIENT}),
    /outside this connection scope/,
  )

  // Full Auto rejected
  task.fullAuto={policyDigest:digest('p'),runId:'r1'}
  sut.app.store.put('tasks',task)
  await assert.rejects(
    sut.app.command('planner.research-preview',{projectId:sut.project.id,id:task.id,questionId:question.id,assistantClient:sut.client}),
    /Full Auto/,
  )
  delete task.fullAuto

  // Closed activity rejected
  task.organization={state:'closed'}
  sut.app.store.put('tasks',task)
  await assert.rejects(
    sut.app.command('planner.research-preview',{projectId:sut.project.id,id:task.id,questionId:question.id,assistantClient:sut.client}),
    /Closed or archived/,
  )
  delete task.organization

  // Non-plan stage rejected
  task.stage='execute'
  sut.app.store.put('tasks',task)
  await assert.rejects(
    sut.app.command('planner.research-preview',{projectId:sut.project.id,id:task.id,questionId:question.id,assistantClient:sut.client}),
    /planning activity/,
  )
  task.stage='plan'
  sut.app.store.put('tasks',task)

  // Ambiguous research (remaining human questions) cannot be applied as source_fact
  const {result:ambiguous}=await runTool(sut,{projectId:sut.project.id,id:task.id,questionId:question.id,operation:'research'})
  assert.deepEqual(ambiguous.questions,['Should we keep legacy behavior?'])
  assert.equal(ambiguous.suggestedAnswer,null)
  const {result:applyBlocked}=await runTool(sut,{projectId:sut.project.id,id:task.id,questionId:question.id,operation:'apply'})
  assert.equal(applyBlocked.action,'blocked')
  assert.equal(applyBlocked.missing[0].code,'ambiguous_research')

  // Secret in provider output is rejected
  await assert.rejects(
    runTool(sut,{projectId:sut.project.id,id:task.id,questionId:question.id,operation:'research'}),
    /sensitive content or size limit/,
  )
})

test('sensitive research stays unavailable in later previews and source_fact application',async t=>{
  const sut=makePlannerSut(t,[mockResult({summary:'Private finding sk%2D1234567890abcdef'})])
  const {task,question}=setupPlannerQuestion(sut)
  const args={projectId:sut.project.id,id:task.id,questionId:question.id}
  const rejection={message:'Planner research output rejected: sensitive content or size limit exceeded.'}

  await assert.rejects(runTool(sut,{...args,operation:'research'}),rejection)
  for(const operation of ['preview','apply']){
    await assert.rejects(runTool(sut,{...args,operation},{
      confirm:async()=>assert.fail('Sensitive research must not reach the approval form'),
    }),rejection)
  }
  assert.equal(sut.calls.length,1)
  const stored=sut.app.store.get('tasks',task.id)
  assert.equal(stored.status,'awaiting_answers')
  assert.equal(stored.questionCheckpoints[0].status,'open')
})

test('sensitive question, note and public reference fields are rejected before confirmation or research',async t=>{
  const sut=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sut)
  const args={projectId:sut.project.id,id:task.id,questionId:question.id}
  const rejectForm={confirm:async()=>assert.fail('Sensitive input must not reach the approval form')}
  const rejection=/sensitive content or size limit/
  for(const marker of ['sk-'+'1234567890abcdef','sk%2D1234567890abcdef']){
    for(const operation of ['preview','research','apply']){
      await assert.rejects(runTool(sut,{...args,operation,note:marker},rejectForm),rejection)
    }
    for(const reference of [
      {url:`https://docs.example.com/${marker}`,version:'1.0'},
      {url:'https://docs.example.com/api',version:marker},
    ]){
      await assert.rejects(runTool(sut,{...args,operation:'research',reference},rejectForm),rejection)
    }
    const current=sut.app.store.get('tasks',task.id)
    current.questions=[`What is ${marker}?`]
    current.questionCheckpoints[0].text=current.questions[0]
    sut.app.store.put('tasks',current)
    const before=plannerState(sut,task.id)
    for(const operation of ['preview','research','apply']){
      await assert.rejects(runTool(sut,{...args,operation},rejectForm),rejection)
    }
    assert.deepEqual(plannerState(sut,task.id),before)
    sut.app.store.put('tasks',task)
  }
  assert.equal(sut.calls.length,0)
})

test('mobile authorization is checked again after the asynchronous resolution scope check',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const projectId=sut.project.id
  const client=sut.client
  const args={projectId,id:task.id,questionId:question.id}
  await runTool(sut,{...args,operation:'research'})
  const {revision}=await setMobileTrust(sut,[projectId])
  const input={...args,assistantClient:client}
  const preview=await sut.app.command('planner.resolve-preview',input)
  const revoke=await sut.app.command('factory.mobile-preview',{client,selected:[]})
  const before=plannerState(sut,task.id)
  const pending=sut.app.command('planner.resolve',{
    ...input,digest:preview.digest,confirm:true,mobileDecision:{client,projectId,revision},
  })
  await sut.app.command('factory.mobile-apply',{client,selected:[],digest:revoke.digest,confirm:true})
  await assert.rejects(pending,/Mobile authorization changed/)
  assert.deepEqual(plannerState(sut,task.id),before)
  assert.equal(sut.calls.length,1)
})

for(const cache of ['cold','warm'])test(`a lost provider reservation blocks planner research with a ${cache} journal`,async t=>{
  const sut=makePlannerSut(t)
  const {task,question}=setupPlannerQuestion(sut)
  const {store}=sut.app
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const input={...args,assistantClient:sut.client}
  const preview=await sut.app.command('planner.research-preview',input)
  const path=join(sut.dataRoot,'events',task.id+'.jsonl')
  const original=readFileSync(path)
  store.event(task,'runtime_selected',{stage:'answer',provider:'codex',attemptId:'lost-reservation'})
  assert.equal(stageCalls(store.stageUsageEvents(task.id)).codex,1)
  writeFileSync(path,original)
  if(cache==='cold')store.journals.delete(task.id)
  const before=store.get('tasks',task.id)
  const {result:blocked,confirmations}=await runTool(sut,{...args,operation:'research'},{confirm:async()=>assert.fail('No confirmation for incomplete history')})
  assert.equal(blocked.action,'blocked')
  assert.deepEqual(blocked.missing.map(item=>item.code),['activity_history_changed'])
  assert.equal(confirmations.length,0)
  await assert.rejects(sut.app.command('planner.research',{...input,digest:preview.digest,confirm:true}),/history changed/)
  assert.deepEqual(store.get('tasks',task.id),before)
  assert.deepEqual(readFileSync(path),original)
  assert.equal(sut.calls.length,0)
})

for(const change of ['mobile','access','provider','daily','workspace','validation'])test(`research checks ${change} again after provider preparation`,async t=>{
  const sut=makePlannerSut(t)
  const {task,question}=setupPlannerQuestion(sut)
  const {app,client}=sut
  const {store,workflows}=app
  const projectId=task.projectId
  const {revision}=await setMobileTrust(sut,[projectId])
  const input={projectId,id:task.id,questionId:question.id,assistantClient:client}
  const preview=await app.command('planner.research-preview',input)
  const entered=Promise.withResolvers()
  const release=Promise.withResolvers()
  let sent=0
  workflows.model.run=async options=>{
    entered.resolve()
    await release.promise
    await options.beforeDispatch()
    sent++
    return {result:mockResult(),usage:null}
  }
  const pending=app.command('planner.research',{...input,digest:preview.digest,confirm:true,
    mobileDecision:{client,projectId,revision}})
  await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected provider preparation'))])
  const started=store.get('tasks',task.id)
  const attemptId=started.currentResearch.attemptId
  assert.ok(attemptId)
  assert.equal(started.attempts,task.attempts+1)
  assert.equal(stageCalls(store.stageUsageEvents(task.id)).codex,1)
  try {
    if(change==='mobile')await setMobileTrust(sut,[])
    if(change==='access')registerClient(sut.dataRoot,client,[])
    if(change==='provider'){
      started.project.providerPolicy={provider:'codex',stages:{answer:'claude'}}
      store.put('tasks',started)
    }
    if(change==='daily')store.put('settings',{id:'daily-stage-calls',limit:1,used:1,day:new Date().toISOString().slice(0,10)})
    if(change==='workspace')writeFileSync(join(task.cwd,'file.txt'),'changed during preparation')
    if(change==='validation'){
      workflows.workspaceDependencies.checks.set(task.id,new AbortController())
      started.workspaceValidation={version:1,status:'checked',identity:'concurrent-validation'}
      store.put('tasks',started)
    }
  } finally { release.resolve() }
  await assert.rejects(pending,/Mobile authorization changed|not shared|selection changed|budget or evidence changed|baseline changed|currently active/)
  workflows.workspaceDependencies.checks.delete(task.id)
  const after=store.get('tasks',task.id)
  assert.equal(sent,0)
  assert.equal(after.currentResearch,null)
  assert.equal(after.attempts,task.attempts+1)
  assert.equal(after.tokens,task.tokens)
  assert.deepEqual(after.questionCheckpoints,task.questionCheckpoints)
  if(change==='provider')assert.equal(after.project.providerPolicy.stages.answer,'claude')
  if(change==='validation')assert.deepEqual(after.workspaceValidation,started.workspaceValidation)
  const reservations=store.events(task.id).filter(event=>event.type==='runtime_selected')
  assert.equal(reservations.length,1)
  assert.equal(reservations[0].data.attemptId,attemptId)
  assert.equal(reservations[0].data.provider,'codex')
})

test('a changed task under the checkpoint lock is preserved without reserving an attempt',async t=>{
  const sut=makePlannerSut(t)
  const {task,question}=setupPlannerQuestion(sut)
  const {store,workflows}=sut.app
  const input={projectId:task.projectId,id:task.id,questionId:question.id,assistantClient:sut.client}
  const preview=await sut.app.command('planner.research-preview',input)
  const lock=workflows.resourceLock.bind(workflows)
  const events=store.events(task.id)
  let concurrent
  t.mock.method(workflows,'resourceLock',root=>{
    const release=lock(root)
    concurrent=store.get('tasks',task.id)
    concurrent.workspaceInstall={status:'completed',digest:'concurrent-installation'}
    store.put('tasks',concurrent)
    return release
  })
  await assert.rejects(sut.app.command('planner.research',{...input,digest:preview.digest,confirm:true}),/selection changed/)
  assert.deepEqual(store.get('tasks',task.id),concurrent)
  assert.deepEqual(store.events(task.id),events)
  assert.equal(sut.calls.length,0)
})

for(const mode of ['success','failure','cancel'])test(`the last provider slot is retained once on research ${mode}`,async t=>{
  const sut=makePlannerSut(t)
  const {task,question}=setupPlannerQuestion(sut)
  const {app}=sut
  task.attempts=1
  task.limits={...task.limits,maxCallsPerProvider:2,tokenPolicy:'pause_before_call',tokens:mode==='success'?'unlimited':1000}
  app.store.put('tasks',task)
  app.store.event(task,'runtime_selected',{attemptId:'first-call',provider:'codex',stage:'plan'})
  const before=plannerState(sut,task.id)
  const usage={input_tokens:10,cached_input_tokens:6,output_tokens:3}
  const entered=Promise.withResolvers()
  let sent=0
  app.workflows.model.run=async options=>{
    await options.beforeDispatch()
    sent++
    options.onEvent({type:'usage',usage})
    entered.resolve()
    if(mode==='failure')throw new Error('Synthetic provider failure')
    if(mode==='cancel')await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}))
    return {result:mockResult({questions:['Which behavior should be kept?']}),usage}
  }
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const pending=runTool(sut,{...args,operation:'research'})
  if(mode==='cancel'){
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected pending research'))])
    assert.equal((await app.command('question.cancel',{taskId:task.id})).status,'stopping')
  }
  if(mode==='success')assert.equal((await pending).result.accepted,true)
  else await assert.rejects(pending,mode==='cancel'?/research interrupted/:/Synthetic provider failure/)
  const after=plannerState(sut,task.id)
  assert.equal(sent,1)
  assert.equal(after.task.attempts,2)
  assert.equal(after.task.currentResearch,null)
  assert.equal(after.task.tokens,13)
  assert.equal(after.usage.total,13)
  assert.equal(after.usage.cached,6)
  assert.equal(after.usage.unattributed,0)
  assert.deepEqual(after.daily,before.daily)
  assert.equal(stageCalls(after.events).codex,2)
  const reservations=after.events.filter(event=>event.type==='runtime_selected')
  assert.equal(reservations.length,2)
  assert.notEqual(reservations[0].data.attemptId,reservations[1].data.attemptId)
  assert.equal(reservations[1].data.stage,'answer')
  const checkpoint=after.task.questionCheckpoints[0]
  const receipt=mode==='success'?checkpoint.research.at(-1):checkpoint.researchFailures.at(-1)
  assert.equal(receipt.attemptId,reservations[1].data.attemptId)
  assert.deepEqual(receipt.usage,usage)
  assert.equal((await app.command('task.inspect',{id:task.id})).usage.total,13)
  assert.equal((await app.command('task.report',{id:task.id})).usage.total,13)
  const {result,confirmations}=await runTool(sut,{...args,operation:'research'})
  assert.equal(result.action,'blocked')
  assert.ok(result.missing.some(item=>item.code==='provider_calls_exhausted'))
  assert.equal(confirmations.length,0)
  const recovery=await app.command('task.start-preview',{id:task.id,projectId:task.projectId,
    reviewDelegation:true,recoveryAction:'task.answer'})
  assert.ok(recovery.blocked.some(item=>item.provider==='codex' && item.reason==='provider_calls'))
  assert.equal(sent,1)
  assert.deepEqual(plannerState(sut,task.id),after)
})

test('ordinary question research retains its existing reservation behavior',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const before=plannerState(sut,task.id)
  await sut.app.command('question.research',{taskId:task.id,questionId:question.id})
  const after=plannerState(sut,task.id)
  assert.equal(after.task.attempts,before.task.attempts+1)
  assert.equal(after.task.tokens,2)
  assert.deepEqual(after.events,before.events)
  assert.deepEqual(after.daily,before.daily)
  assert.equal(sut.calls[0].beforeDispatch,undefined)
})

for(const {reference,...result} of [
  {summary:'Rejected sk%2D1234567890abcdef',questions:['Still open?']},
  {summary:'No evidence',paths:[],questions:['Rejected sk-'+'1234567890abcdef']},
  {summary:'x'.repeat(16001),paths:[]},
  {summary:'x'.repeat(15900),paths:[]},
  {summary:'x'.repeat(15500),paths:[],reference:{url:'https://docs.example.com/'+ 'a'.repeat(500),version:'1.0'}},
])test(`unsafe research history cannot reach another form or prompt (${result.summary.length} characters, ${result.paths?'no paths':'paths'})`,async t=>{
  const sut=makePlannerSut(t,[mockResult(result),mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const rejected=/sensitive content or size limit/
  await assert.rejects(runTool(sut,{...args,operation:'research',...(reference ? {reference} : {})}),rejected)
  const before=plannerState(sut,task.id)
  const checkpoint=before.task.questionCheckpoints[0]
  assert.deepEqual(checkpoint.research,[])
  assert.equal(checkpoint.researchFailures.length,1)
  const receipt=checkpoint.researchFailures[0]
  assert.equal(receipt.plannerRejected,true)
  assert.equal(receipt.reason,'question_research_rejected')
  for(const field of ['summary','questions','evidence','reference'])assert.equal(Object.hasOwn(receipt,field),false)
  const reservation=before.events.filter(event=>event.type==='runtime_selected').at(-1)
  assert.equal(receipt.attemptId,reservation.data.attemptId)
  assert.equal(receipt.id,receipt.attemptId)
  assert.equal(before.task.attempts,task.attempts+1)
  assert.equal(before.usage.total,2)
  assert.equal(stageCalls(before.events).codex,1)
  const stored=JSON.stringify(checkpoint)
  for(const sentinel of [result.summary,...(result.questions || []),...(reference ? [reference.url] : [])]){
    assert.equal(stored.includes(sentinel),false)
  }
  for(const operation of ['preview','research','apply']){
    await assert.rejects(runTool(sut,{...args,operation},{confirm:async()=>assert.fail('Unsafe history reached a form')}),rejected)
  }
  assert.equal(sut.calls.length,1)
  assert.deepEqual(plannerState(sut,task.id),before)
  assert.equal(before.task.questionCheckpoints[0].status,'open')
})

test('previous research without a planner marker is checked against the complete response envelope',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const summary='x'.repeat(15900)
  assert.ok(Buffer.byteLength(JSON.stringify({summary,questions:[],evidence:[],suggestedAnswer:null}))<16000)
  question.research.push({id:'historical',summary,questions:[],evidence:[],baseline:task.baseline,
    instructionDigest:sut.app.store.get('snapshots',task.snapshotId).digest})
  sut.app.store.put('tasks',task)
  const before=plannerState(sut,task.id)
  await assert.rejects(runTool(sut,{projectId:task.projectId,id:task.id,questionId:question.id,operation:'research'},
    {confirm:async()=>assert.fail('Oversized history reached a form')}),/sensitive content or size limit/)
  assert.equal(sut.calls.length,0)
  assert.deepEqual(plannerState(sut,task.id),before)
})

test('a planner-rejected own attempt is never answered with an older accepted record',async t=>{
  const sut=makePlannerSut(t,[mockResult({summary:'x'.repeat(16001),paths:[]})])
  const {task,question}=setupPlannerQuestion(sut)
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  question.research.push({id:'earlier',baseline:task.baseline,instructionDigest,summary:'Earlier research left a decision open',
    questions:['Which behavior should be kept?'],evidence:sourceEvidence(task.cwd,['file.txt']),at:new Date().toISOString()})
  sut.app.store.put('tasks',task)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  await assert.rejects(runTool(sut,{...args,operation:'research'}),/sensitive content or size limit/)
  const checkpoint=plannerState(sut,task.id).task.questionCheckpoints[0]
  assert.deepEqual(checkpoint.research.map(record=>record.id),['earlier'])
  assert.equal(checkpoint.researchFailures.at(-1).plannerRejected,true)
  assert.equal(sut.calls.length,1)
})

test('planner-rejected receipts count toward the research record limit',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  question.research=Array.from({length:4},(_,index)=>({id:`r-${index}`,baseline:'old',instructionDigest:'old',summary:'old',questions:['still open?'],evidence:[]}))
  question.researchFailures=[{id:'rejected',attemptId:'rejected',usage:null,reason:'question_research_rejected',plannerRejected:true}]
  sut.app.store.put('tasks',task)
  await assert.rejects(sut.app.command('question.research',{taskId:task.id,questionId:question.id}),/unavailable or exhausted/)
  assert.equal(sut.calls.length,0)
})

test('legacy planner-rejected research records stay blocking and are never reused',async t=>{
  const {sut,task,question,other}=makeReuseSut(t)
  const source=sut.app.store.get('tasks',other.id)
  source.questionCheckpoints[0].research[0].plannerRejected=true
  sut.app.store.put('tasks',source)
  const args={projectId:sut.project.id,id:task.id,questionId:question.id}
  const {result:preview}=await runTool(sut,{...args,operation:'preview'})
  assert.equal(preview.action,'research')
  assert.equal(preview.source,undefined)
  const current=sut.app.store.get('tasks',task.id)
  current.questionCheckpoints[0].research.push({...source.questionCheckpoints[0].research[0],id:'legacy-rejected'})
  sut.app.store.put('tasks',current)
  for(const operation of ['preview','research','apply']){
    await assert.rejects(runTool(sut,{...args,operation},{confirm:async()=>assert.fail('Rejected history reached a form')}),
      /sensitive content or size limit/)
  }
  assert.equal(sut.calls.length,0)
})

test('a valid latest fact resolves despite oversized combined history without provider dispatch',async t=>{
  const sut=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sut)
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  const evidence=sourceEvidence(task.cwd,['file.txt'])
  const record=(id,summary)=>({id,baseline:task.baseline,instructionDigest,summary,questions:[],evidence,at:new Date().toISOString()})
  question.research.push(...['earlier-1','earlier-2','earlier-3'].map(id=>record(id,'a'.repeat(7000))),
    record('latest','file.txt contains before'))
  sut.app.store.put('tasks',task)
  const previous=question.research.map(({summary,questions,evidence})=>({summary,questions,evidence}))
  assert.ok(Buffer.byteLength(JSON.stringify({previous}))>16000)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const before=plannerState(sut,task.id)
  const {result:preview,confirmations:previewForms}=await runTool(sut,{...args,operation:'preview'})
  assert.equal(preview.action,'apply_source_fact')
  assert.equal(previewForms.length,0)
  assert.ok(Buffer.byteLength(JSON.stringify(preview))<=16000)
  assert.deepEqual(plannerState(sut,task.id),before)
  const {result:applied,confirmations}=await runTool(sut,{...args,operation:'apply'})
  assert.equal(confirmations.length,1)
  assert.equal(applied.applied,true)
  assert.equal(applied.queued,false)
  assert.ok(Buffer.byteLength(JSON.stringify(applied))<=16000)
  const after=plannerState(sut,task.id)
  assert.equal(after.task.questionCheckpoints[0].resolution.kind,'source_fact')
  assert.equal(after.task.questionCheckpoints[0].resolution.note,'file.txt contains before')
  assert.equal(after.task.attempts,before.task.attempts)
  assert.deepEqual(after.events,before.events)
  assert.equal(sut.calls.length,0)
})

test('oversized combined history still blocks a new provider dispatch',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  const evidence=sourceEvidence(task.cwd,['file.txt'])
  // Each record stays open, so there is no own fact and no reuse candidate.
  const record=id=>({id,baseline:task.baseline,instructionDigest,summary:'a'.repeat(7000),questions:['Still open?'],evidence,
    at:new Date().toISOString()})
  question.research.push(...['earlier-1','earlier-2','earlier-3'].map(record))
  sut.app.store.put('tasks',task)
  for(const {summary,questions,evidence:items} of question.research){
    assert.ok(Buffer.byteLength(JSON.stringify({summary,questions,evidence:items,suggestedAnswer:null}))<16000)
  }
  const previous=question.research.map(({summary,questions,evidence:items})=>({summary,questions,evidence:items}))
  assert.ok(Buffer.byteLength(JSON.stringify({previous}))>16000)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const before=plannerState(sut,task.id)
  await assert.rejects(async()=>sut.app.command('planner.research-preview',{...args,assistantClient:sut.client}),
    /sensitive content or size limit/)
  for(const operation of ['preview','research']){
    await assert.rejects(runTool(sut,{...args,operation},{confirm:async()=>assert.fail('Oversized combined history reached a form')}),
      /sensitive content or size limit/)
  }
  assert.equal(sut.calls.length,0)
  assert.deepEqual(plannerState(sut,task.id),before)
})

for(const note of [undefined,'Operator confirmed that file.txt contains before.'])test(`apply confirmation shows the ${note ? 'operator' : 'default'} note once with full evidence and digest`,async t=>{
  const sut=makePlannerSut(t,[mockResult({summary:'Verified content is before'})])
  const {task,question}=setupPlannerQuestion(sut)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  await runTool(sut,{...args,operation:'research'})
  const input={...args,assistantClient:sut.client,...(note ? {note} : {})}
  const preview=await sut.app.command('planner.resolve-preview',input)
  assert.equal(preview.action,'apply_source_fact')
  assert.equal(preview.suggestedAnswer,'Verified content is before (Sources: file.txt)')
  assert.equal(preview.noteSource,note ? 'operator' : 'suggested_answer')
  assert.equal(preview.note,note)
  if(!note)assert.equal(Object.hasOwn(preview,'note'),false)
  const {result,confirmations}=await runTool(sut,{...args,operation:'apply',...(note ? {note} : {})})
  assert.equal(confirmations.length,1)
  const details=confirmations[0].packet.details
  assert.equal(details.kind,'source_fact')
  assert.equal(details.continue,false)
  assert.equal(details.digest,preview.digest)
  assert.equal(details.evidence.length,1)
  assert.deepEqual(details.evidence,preview.evidence)
  assert.equal(details.suggestedAnswer,preview.suggestedAnswer)
  assert.equal(details.noteSource,preview.noteSource)
  assert.equal(details.note,note)
  assert.equal(JSON.stringify(details).split(preview.suggestedAnswer).length-1,1)
  assert.equal(result.applied,true)
  assert.equal(result.queued,false)
  const stored=sut.app.store.get('tasks',task.id)
  assert.equal(stored.questionCheckpoints[0].resolution.note,note ?? preview.suggestedAnswer)
  assert.equal(sut.calls.length,1)
})

test('the apply_source_fact preview keeps next within 16,000 UTF-8 bytes',async t=>{
  const sut=makePlannerSut(t,[])
  const {task,question}=setupPlannerQuestion(sut)
  const instructionDigest=sut.app.store.get('snapshots',task.snapshotId).digest
  question.research.push({id:'latest',baseline:task.baseline,instructionDigest,summary:'file.txt contains before',
    questions:[],evidence:sourceEvidence(task.cwd,['file.txt']),at:new Date().toISOString()})
  sut.app.store.put('tasks',task)
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const input={...args,assistantClient:sut.client}
  const bytes=value=>Buffer.byteLength(JSON.stringify(value))
  const rename=count=>{
    const current=sut.app.store.get('tasks',task.id)
    const text=`What does file.txt contain? ${'界'.repeat(count)}`
    current.questions=[text]
    current.questionCheckpoints[0].text=text
    sut.app.store.put('tasks',current)
  }
  rename(1)
  const calibration=await sut.app.command('planner.research-preview',input)
  assert.equal(calibration.action,'apply_source_fact')
  assert.match(calibration.next,/operation=apply/)
  const fit=1+Math.floor((16000-bytes(calibration))/3)
  rename(fit)
  const {result:accepted,confirmations}=await runTool(sut,{...args,operation:'preview'})
  assert.equal(accepted.action,'apply_source_fact')
  assert.equal(accepted.next,calibration.next)
  assert.equal(confirmations.length,0)
  assert.ok(bytes(accepted)<=16000)
  assert.ok(bytes(accepted)>16000-3)
  // One more three-byte character fits without next but not with it.
  assert.ok(bytes({...accepted,next:undefined})+3<=16000)
  rename(fit+1)
  await assert.rejects(runTool(sut,{...args,operation:'preview'}),/sensitive content or size limit/)
  assert.equal(sut.calls.length,0)
})

test('history and concurrency blocks return predefined outcomes without confirmation or writes',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const {workflows}=sut.app
  const args={projectId:task.projectId,id:task.id,questionId:question.id}
  const input={...args,assistantClient:sut.client}
  const noForm={confirm:async()=>assert.fail('Blocked outcomes must not reach a form')}
  const outcomes={
    activity_history_changed:{message:'Activity history changed.',
      next:'Inspect the event journal locally with task.inspect before requesting a fresh preview.'},
    activity_busy:{message:'Activity is currently active.',
      next:'Wait for active research, validation, installation or verification to finish, then request a fresh preview.'},
  }
  const expectBlocked=async code=>{
    const before=plannerState(sut,task.id)
    for(const operation of ['preview','research','apply']){
      const {result,confirmations}=await runTool(sut,{...args,operation},noForm)
      assert.deepEqual(result,{kind:operation==='apply' ? 'planner_resolve' : 'planner_research',projectId:task.projectId,
        taskId:task.id,questionId:question.id,action:'blocked',missing:[{code,...outcomes[code]}]})
      assert.equal(confirmations.length,0)
      assert.ok(Buffer.byteLength(JSON.stringify(result))<=16000)
    }
    for(const name of ['planner.research','planner.resolve']){
      await assert.rejects(sut.app.command(name,{...input,digest:digest('displayed'),confirm:true}),
        code==='activity_busy' ? /currently active/ : /history changed/)
    }
    assert.deepEqual(plannerState(sut,task.id),before)
  }
  const intact=t.mock.method(workflows,'reservationHistoryIntact',()=>false)
  await expectBlocked('activity_history_changed')
  intact.mock.restore()
  workflows.workspaceDependencies.checks.set(task.id,new AbortController())
  await expectBlocked('activity_busy')
  workflows.workspaceDependencies.checks.delete(task.id)
  const current=sut.app.store.get('tasks',task.id)
  current.currentResearch={questionId:question.id,attemptId:'concurrent-attempt',startedAt:new Date().toISOString()}
  sut.app.store.put('tasks',current)
  await expectBlocked('activity_busy')
  assert.equal(sut.calls.length,0)
})

test('unknown scope errors keep the generic refusal through the MCP tool',async t=>{
  const sut=makePlannerSut(t,[mockResult()])
  const {task,question}=setupPlannerQuestion(sut)
  const runtime=t.mock.method(sut.app.workflows,'assertRuntime',()=>{throw new Error('Synthetic internal runtime detail')})
  const input={projectId:task.projectId,id:task.id,questionId:question.id,assistantClient:sut.client}
  for(const name of ['planner.research-preview','planner.resolve-preview']){
    await assert.rejects(sut.app.command(name,input),/Synthetic internal runtime detail/)
  }
  const data=join(sut.root,'mcp-client')
  mkdirSync(data,{recursive:true})
  registerClient(data,CLIENT,[sut.project.id])
  writeFileSync(join(data,'session.json'),JSON.stringify({origin:'http://127.0.0.1:4338',token:'synthetic-local-session'}))
  const handlers=new Map()
  registerAssistantTools({setRequestHandler:(schema,handler)=>handlers.set(schema,handler)},{
    client:CLIENT,data,
    confirmDialog:async()=>assert.fail('Unknown errors must not reach a form'),
    command:async(name,commandInput)=>{
      if(name==='factory.setup-status')return {locale:'pt-BR'}
      if(name==='factory.activities')return [{id:task.id,stage:'plan',status:'awaiting_answers'}]
      if(name==='factory.projects')return [{id:sut.project.id,name:'Synthetic project'}]
      return sut.app.command(name,commandInput)
    },
  })
  const handler=handlers.get(CallToolRequestSchema)
  for(const operation of ['preview','research','apply']){
    const response=await handler({params:{name:'factory_research',arguments:{
      projectId:task.projectId,id:task.id,questionId:question.id,operation,
    }}},{signal:new AbortController().signal})
    assert.equal(response.isError,true)
    assert.match(response.content[0].text,/^Request blocked/)
    assert.equal(response.content[0].text.includes('Synthetic internal'),false)
  }
  assert.ok(runtime.mock.callCount()>0)
  assert.equal(sut.calls.length,0)
})

function mockDeadlines(t){
  t.mock.timers.enable({apis:['setTimeout']})
  const deadlines=[]
  t.mock.method(AbortSignal,'timeout',milliseconds=>{
    deadlines.push(milliseconds)
    const controller=new AbortController()
    setTimeout(()=>controller.abort(new DOMException('Expired','TimeoutError')),milliseconds)
    return controller.signal
  })
  return deadlines
}

test('MCP grants the extended wait only to research and keeps desktop confirmation bounded',async t=>{
  const {root,project,task}=makeSut(t)
  registerClient(root,CLIENT,[project.id])
  writeFileSync(join(root,'session.json'),JSON.stringify({origin:'http://127.0.0.1:4338',token:'synthetic-local-session'}))
  const handlers=new Map()
  const deadlines=mockDeadlines(t)
  const confirmations=[]
  const writes=[]
  let delayed
  const packet={taskId:task.id,projectId:project.id,questionId:'q-1',question:'What does file.txt contain?',
    baseline:task.baseline,instructionDigest:digest('instructions'),operatorDigest:digest('operator'),
    digest:digest('preview'),provider:'codex',limits:{tokens:'unlimited'}}
  registerAssistantTools({setRequestHandler:(schema,handler)=>handlers.set(schema,handler)},{
    client:CLIENT,data:root,
    confirmDialog:async(label,envelope,signal)=>{
      signal.throwIfAborted()
      confirmations.push({action:envelope.details.action,signal})
      return true
    },
    command:async(name,input)=>{
      if(name==='factory.setup-status')return {locale:'pt-BR'}
      if(name==='factory.activities')return [{id:task.id,stage:'plan',status:'awaiting_answers'}]
      if(name==='factory.projects')return [{id:project.id,name:'Synthetic project'}]
      if(name===delayed)t.mock.timers.tick(6*60_000)
      if(name==='planner.research-preview')return {...packet,action:'research'}
      if(name==='planner.resolve-preview')return {...packet,action:'apply_source_fact',note:'Verified',evidence:[]}
      if(['planner.research','planner.resolve'].includes(name)){
        writes.push({name,input})
        return {accepted:true}
      }
      throw new Error('Unexpected synthetic command')
    },
  })
  const handler=handlers.get(CallToolRequestSchema)
  assert.equal(typeof handler,'function')
  const call=operation=>handler({params:{name:'factory_research',arguments:{
    projectId:project.id,id:task.id,questionId:'q-1',operation,
  }}},{signal:new AbortController().signal})

  delayed='planner.research-preview'
  const preview=await call('preview')
  assert.equal(preview.isError,true)
  assert.match(preview.content[0].text,/timed out/)
  assert.equal(confirmations.length,0)
  assert.equal(writes.length,0)

  delayed='planner.research'
  const research=await call('research')
  assert.equal(research.isError,undefined)
  assert.deepEqual(JSON.parse(research.content[0].text),{accepted:true})
  assert.equal(confirmations.length,1)
  assert.equal(confirmations[0].action,'research')
  assert.equal(confirmations[0].signal.aborted,true)
  assert.equal(writes.length,1)
  assert.equal(writes[0].name,'planner.research')
  assert.equal(writes[0].input.digest,packet.digest)
  assert.equal(writes[0].input.confirm,true)

  delayed='planner.resolve'
  const apply=await call('apply')
  assert.equal(apply.isError,true)
  assert.match(apply.content[0].text,/timed out/)
  assert.equal(confirmations.length,2)
  assert.equal(confirmations[1].action,'apply_source_fact')
  assert.deepEqual(writes.map(item=>item.name),['planner.research','planner.resolve'])
  assert.deepEqual(deadlines,[300000,300000+plannerResearchTimeout,300000,300000])
})

test('planner HTTP waits for long research and never retries an uncertain response',async t=>{
  const {root}=makeSut(t)
  const previous=process.env.ENGINEER_FACTORY_DATA
  process.env.ENGINEER_FACTORY_DATA=root
  t.after(()=>{if(previous===undefined)delete process.env.ENGINEER_FACTORY_DATA;else process.env.ENGINEER_FACTORY_DATA=previous})
  const session={origin:'http://127.0.0.1:4338',token:'synthetic-local-session'}
  writeFileSync(join(root,'session.json'),JSON.stringify(session))
  const {command,plannerResearchTimeout}=await import('../factory/local-dialog.mjs?planner-timeout-test')
  assert.equal(formTimeout,15*60_000)
  assert.equal(plannerResearchTimeout,181*60_000)
  const deadlines=mockDeadlines(t)
  const requests=[]
  const ordinary=t.mock.method(globalThis,'fetch',async()=>({ok:true,json:async()=>({action:'research'})}))
  t.mock.method(http,'request',(url,options,respond)=>{
    assert.equal(url,session.origin+'/api/command')
    assert.equal(options.method,'POST')
    assert.equal(options.agent,false)
    assert.equal(options.headers.Connection,'close')
    assert.equal(options.headers['X-Engineer-Token'],session.token)
    const request=new EventEmitter()
    request.end=body=>{
      requests.push(JSON.parse(body))
      const abort=()=>request.emit('error',options.signal.reason)
      const detach=()=>options.signal.removeEventListener('abort',abort)
      options.signal.addEventListener('abort',abort,{once:true})
      request.once('error',detach)
      if(requests.length===1)setTimeout(()=>{
        assert.equal(options.signal.aborted,false)
        const response=Readable.from([Buffer.from(JSON.stringify({accepted:true}))])
        response.statusCode=200
        detach()
        respond(response)
      },6*60_000)
      if(requests.length===2)request.emit('error',new Error('Response unavailable'))
    }
    return request
  })
  await command('planner.research-preview',{})
  assert.equal(ordinary.mock.callCount(),1)
  assert.deepEqual(deadlines,[30000])
  const input={digest:'displayed',confirm:true}
  const pending=command('planner.research',input)
  t.mock.timers.tick(6*60_000)
  assert.deepEqual(await pending,{accepted:true})
  await assert.rejects(command('planner.research',input),/Response unavailable/)
  const timeout=assert.rejects(command('planner.research',input),{name:'TimeoutError'})
  t.mock.timers.tick(plannerResearchTimeout)
  await timeout
  assert.equal(requests.length,3)
  assert.ok(requests.every(item=>item.command==='planner.research' && item.input.digest===input.digest))
  assert.deepEqual(deadlines,[30000,plannerResearchTimeout,plannerResearchTimeout,plannerResearchTimeout])
  assert.equal(ordinary.mock.callCount(),1)
})

function makeMobileForms(t,projectId,clock=Date.now){
  const elicitInput=t.mock.fn(async()=>({action:'accept',content:{authorize:true}}))
  const forms=mobileDecisions({
    getClientCapabilities:()=>({elicitation:{form:{}}}),
    elicitInput,
  },clock)
  forms.set(projectId,true)
  return {forms,elicitInput}
}

test('mobileDecisions accepts valid factory_research packet and rejects missing digest or mismatched project',async t=>{
  let now=0
  const {forms,elicitInput}=makeMobileForms(t,'p1',()=>now)
  const validPacket={
    projectId:'p1',
    client:CLIENT,
    details:{
      id:'task-1',
      projectId:'p1',
      questionId:'q-1',
      action:'research',
      baseline:digest('base'),
      instructionDigest:digest('inst'),
      operatorDigest:digest('op'),
      digest:digest('prev'),
      limits:{tokens:'unlimited',maxAttempts:10},
    },
  }
  assert.equal(await forms.confirm('Authorize research',validPacket,new AbortController().signal,x=>x,'factory_research'),true)

  // Missing digest rejected
  const missingDigest={...validPacket,details:{...validPacket.details,digest:undefined}}
  await assert.rejects(forms.confirm('Authorize research',missingDigest,new AbortController().signal,x=>x,'factory_research'))

  // Mismatched projectId rejected
  const wrongProject={...validPacket,projectId:'p2'}
  await assert.rejects(forms.confirm('Authorize research',wrongProject,new AbortController().signal,x=>x,'factory_research'))

  // Invalid action rejected
  const badAction={...validPacket,details:{...validPacket.details,action:'operator_decision'}}
  await assert.rejects(forms.confirm('Authorize research',badAction,new AbortController().signal,x=>x,'factory_research'))

  elicitInput.mock.mockImplementationOnce(async(_request,{timeout})=>{
    assert.equal(timeout,15*60_000)
    now+=formTimeout
    return {action:'accept',content:{authorize:true}}
  })
  await assert.rejects(forms.confirm('Authorize research',validPacket,new AbortController().signal,x=>x,'factory_research'),
    {name:'TimeoutError'})
})
