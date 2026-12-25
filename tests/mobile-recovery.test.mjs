import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js'
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {assistantServer} from '../factory/assistant-mcp.mjs'
import {tools} from '../factory/assistant-actions.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {formTimeout} from '../factory/mobile-decisions.mjs'
import {application} from '../src/application.mjs'
import {digest,writeJson} from '../src/files.mjs'
import {prepareProposal} from '../src/proposals.mjs'
import {documentationScopeHold} from '../src/documentation.mjs'
import {makeSut} from './parity-fixture.mjs'

const writes=['task.approve-plan','proposal.decide','findings.select','task.scope-amend','task.answer','task.start','task.stop']
const unused={status:'not_applicable',paths:[],targets:[],reason:'No documentation change',evidence:['file.txt']}
const privateNote='Private operator note for this challenge'

async function fixture(t,kind='plan',{runQueue=false,outputs=[]}={}){
  const sut=makeSut(t,outputs,async()=>({status:'ready'}))
  const {app,project}=sut
  if(kind==='review-fix')await app.command('task.validation-check',{id:sut.task.id})
  const task=kind==='review-fix'
    ? await app.command('task.create',{projectId:project.id,workspaceId:sut.workspace.id,profile:'review-fix',goal:'Review then correct a fixture'})
    : sut.task
  await app.command('task.validation-check',{id:task.id})
  if(!runQueue)app.workflows.pump=()=>{}
  const root=app.store.root,projectId=project.id,id=task.id
  const client=createClient(root,'manual')
  const session={origin:'http://127.0.0.1:4338',token:randomUUID()}
  writeJson(join(root,'session.json'),session)
  writeJson(join(root,'clients',client,'projects.json'),[projectId])
  const state={...sut,root,projectId,id,client,session,now:Date.now(),locale:'en',requests:[],forms:[],desktop:0}
  state.read=()=>state.app.store.get('tasks',id)
  state.save=patch=>state.app.store.put('tasks',{...state.read(),...patch})
  state.trust=async(selected=[projectId],name=client)=>{
    const preview=await state.app.command('factory.mobile-preview',{client:name,selected})
    return state.app.command('factory.mobile-apply',{client:name,selected,digest:preview.digest,confirm:true})
  }
  await state.trust()
  const current=state.read()
  const body={baseline:current.baseline,instructionDigest:app.store.get('snapshots',current.snapshotId).digest,
    summary:'Review the original fixture plan',paths:['file.txt','second.txt'],details:{},externalArtifacts:[],
    documentation:{openApi:unused,other:unused}}
  const plan={...body,digest:digest(body)}
  state.plan=plan.digest
  const patch={status:'awaiting_plan_approval',stage:'plan',stageIndex:current.stages.indexOf('plan'),plan,
    autoConduct:false,delegateProposals:false,delegateLintFixes:false,requestedConduct:'manual'}
  if(kind==='questions')state.pendingPlan=plan
  else if(kind!=='plan')plan.approval={digest:plan.digest,note:'Fixture approval',actor:'local_operator'}
  if(kind==='proposals'){
    const proposals=body.paths.map(path=>prepareProposal(app.store,current,project,current.cwd,
      {title:path,reason:'Fixture change',changes:[{path,content:'updated'}]},body.paths))
    Object.assign(patch,{stage:'execute',stageIndex:current.stages.indexOf('execute'),status:'awaiting_changes_approval',
      proposalIds:proposals.map(item=>item.id)})
    state.proposals=proposals
  }
  if(kind==='findings'){
    const findings=[{id:'finding1',rootCauseKey:'fixture',title:'Fixture finding',severity:'required',
      disposition:'must_fix_in_scope',repairPaths:['file.txt'],remediationSkill:'repo-execute'}]
    Object.assign(patch,{stage:'quality',stageIndex:current.stages.indexOf('quality'),status:'awaiting_findings_decision',
      results:[{stage:'quality',baseline:current.baseline,result:{findings,questions:[],proposals:[]}}]})
  }
  if(kind==='scope'){
    const other={status:'required',paths:['README.md'],targets:['Describe the example'],reason:'Guide update',evidence:['file.txt']}
    const result={paths:other.paths,questions:[],findings:[],proposals:[],documentation:{openApi:unused,other}}
    Object.assign(patch,{stage:'documentation-check',stageIndex:current.stages.indexOf('documentation-check'),
      status:'revision_required',error:documentationScopeHold,results:[{stage:'documentation-check',baseline:current.baseline,result}]})
  }
  if(kind==='questions')Object.assign(patch,{plan:null,status:'awaiting_answers',questions:['Which fixture behavior should be preserved?']})
  if(kind==='review-fix')state.outputs=outputs
  else state.save(patch)
  state.business=()=>state.requests.filter(item=>writes.includes(item.name))
  state.ledger=()=>readFileSync(join(root,'mobile-recovery',digest(projectId)+'.json'),'utf8')
  state.restart=()=>{
    const restarted=application({root,origin:session.origin,providerReadiness:async()=>({status:'ready'}),
      model:{run:()=>assert.fail('Recovery must not call a model')}})
    restarted.workflows.pump=()=>{}
    t.after(()=>restarted.close())
    state.app=restarted
  }
  return state
}

async function connect(t,sut,{elicit,intercept,client=sut.client,forms=true}={}){
  const [local,remote]=InMemoryTransport.createLinkedPair()
  const peer=new Client({name:'mobile-recovery-fixture',version:'1'},{capabilities:forms?{elicitation:{form:{}}}:{}})
  if(forms)peer.setRequestHandler(ElicitRequestSchema,async({params})=>{
    sut.forms.push(params)
    const response=await elicit?.(params)
    if(response)return response
    const fields=params.requestedSchema.properties
    if(fields.next)return {action:'accept',content:{next:true}}
    const content={authorize:fields.authorize.enum?.at(-1) ?? true}
    if(fields.note)content.note=privateNote
    if(fields.answerSource){
      content.answerSource=fields.answerSource.enum[0]
      content.answer=fields.answer.default
    }
    if(fields.decision)content.decision='approve'
    if(fields.all)content.all=true
    return {action:'accept',content}
  })
  const server=assistantServer({client,data:sut.root,clock:()=>sut.now,
    confirmDialog:async()=>{sut.desktop++;return false},
    command:async(name,input)=>{
      sut.requests.push({name,operation:input?.operation})
      if(name==='factory.setup-status')return {locale:sut.locale}
      const send=()=>sut.app.command(name,input)
      return intercept?intercept(name,input,send):send()
    }})
  await server.connect(remote)
  await peer.connect(local)
  let closed=false
  const close=async()=>{if(!closed){closed=true;await peer.close();await server.close()}}
  t.after(close)
  const run=async(name,args={})=>{
    const result=await peer.callTool({name:'factory_'+name,arguments:{projectId:sut.projectId,...args}})
    if(result.isError)throw new Error(result.content[0].text)
    return JSON.parse(result.content[0].text)
  }
  return {peer,run,close,status:()=>run('mobile',{operation:'status'}),
    inspect:()=>run('decision',{id:sut.id,operation:'inspect'}),
    decide:(args={})=>run('decision',{id:sut.id,manageHere:true,...args})}
}

for(const locale of ['en','pt-BR'])test('expired plan survives reconnect and requires a complete fresh form in '+locale,async t=>{
  const sut=await fixture(t)
  sut.locale=locale
  const original=sut.read()
  const first=await connect(t,sut,{elicit:()=>{sut.now+=formTimeout}})
  const names=(await first.peer.listTools()).tools.map(item=>item.name)
  assert.deepEqual(names,tools.map(item=>item.name))
  assert.ok(!names.includes('factory_mobile_recovery'))
  await assert.rejects(first.decide(),/expired|timed out|changed/i)
  assert.deepEqual(sut.read(),original)
  assert.equal(sut.business().length,0)
  await first.close()
  const second=await connect(t,sut)
  const status=await second.status()
  assert.equal(status.persistent,true)
  assert.equal(status.recovery.length,1)
  assert.equal(status.recovery[0].state,'expired')
  assert.equal(status.recovery[0].digest,sut.plan)
  assert.equal((await second.inspect()).recovery.id,sut.id)
  assert.equal(sut.calls.length,0)
  assert.equal(sut.forms.length,1)
  const result=await second.decide()
  assert.equal(result.acted,true)
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(sut.forms.length,2)
  assert.ok(sut.forms[1].message.includes(sut.plan))
  assert.match(sut.forms[1].message,locale==='en'?/Fresh confirmation after expiry/:/Nova confirmação após expiração/)
  assert.equal(sut.read().plan.approval.digest,sut.plan)
  assert.deepEqual(sut.business().map(item=>item.name),['task.approve-plan'])
  assert.equal(sut.calls.length,0)
  assert.equal(sut.desktop,0)
  const stored=sut.ledger()
  for(const value of [privateNote,sut.root,sut.session.token,original.goal,original.plan.summary,original.cwd])assert.ok(!stored.includes(value))
  assert.ok(!JSON.stringify(status.recovery).includes('reference'))
})

test('cancellation remains visible after a service restart and never launches work',async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{elicit:()=>({action:'decline'})})
  const before=sut.read()
  await assert.rejects(first.decide(),/cancelled/i)
  await first.close()
  const old=await sut.app.command('factory.mobile-preview',{client:sut.client})
  sut.restart()
  const next=await connect(t,sut)
  const current=await sut.app.command('factory.mobile-preview',{client:sut.client})
  assert.notEqual(current.revision,old.revision)
  await assert.rejects(sut.app.command('factory.mobile-recovery',{operation:'list',client:sut.client,
    projectId:sut.projectId,revision:old.revision}))
  assert.equal((await next.status()).recovery[0].state,'cancelled')
  assert.equal((await next.inspect()).recovery.digest,sut.plan)
  assert.deepEqual(sut.read(),before)
  assert.equal(sut.business().length,0)
  assert.equal(sut.calls.length,0)
  assert.equal(sut.forms.length,1)
})

for(const mutation of ['budget','scope','baseline','instructions','grant','sharing'])test('recovery rejects changed '+mutation,async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{elicit:()=>({action:'cancel'})})
  await assert.rejects(first.decide())
  await first.close()
  const task=sut.read()
  if(mutation==='budget')sut.save({limits:{...task.limits,maxAttempts:task.limits.maxAttempts+1}})
  if(mutation==='scope'){
    const {digest:old,...body}=task.plan
    body.paths=['file.txt']
    assert.notEqual(digest(body),old)
    sut.save({plan:{...body,digest:digest(body)}})
  }
  if(mutation==='baseline')writeFileSync(join(task.cwd,'file.txt'),'External change')
  if(mutation==='instructions')writeFileSync(join(sut.repository,'AGENTS.md'),'New fixture instructions')
  if(mutation==='grant'){await sut.trust([]);await sut.trust()}
  if(mutation==='sharing')writeJson(join(sut.root,'clients',sut.client,'projects.json'),[])
  const next=await connect(t,sut)
  await assert.rejects(next.decide())
  assert.equal(sut.forms.length,1)
  assert.equal(sut.business().length,0)
  assert.equal(sut.calls.length,0)
  if(!['sharing','grant'].includes(mutation))assert.equal((await next.status()).recovery[0].state,'stale')
})

test('another trusted connection cannot take over a pending reference',async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{elicit:()=>({action:'cancel'})})
  await assert.rejects(first.decide())
  const peer=createClient(sut.root,'manual')
  writeJson(join(sut.root,'clients',peer,'projects.json'),[sut.projectId])
  await sut.trust([sut.projectId],peer)
  const foreign=await connect(t,sut,{client:peer})
  assert.deepEqual((await foreign.status()).recovery,[])
  await assert.rejects(foreign.decide())
  await assert.rejects(foreign.run('decision',{projectId:'unshared',id:sut.id,manageHere:true}))
  assert.equal(sut.forms.length,1)
  assert.equal(sut.business().length,0)
})

test('two connections cannot replace a live challenge or submit a late response',async t=>{
  const sut=await fixture(t)
  const displayed=Promise.withResolvers(),release=Promise.withResolvers()
  const first=await connect(t,sut,{elicit:async()=>{displayed.resolve();await release.promise}})
  const second=await connect(t,sut)
  const pending=first.decide()
  await displayed.promise
  try {
    assert.equal((await second.status()).recovery[0].state,'pending')
    await assert.rejects(second.decide())
    assert.equal(sut.forms.length,1)
    sut.now+=formTimeout
  }finally{release.resolve()}
  await assert.rejects(pending)
  assert.equal(sut.business().length,0)
  assert.equal((await second.status()).recovery[0].state,'expired')
})

test('lost plan acknowledgment returns the official outcome and never redirects to stop',async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{intercept:loseAcknowledgment('task.approve-plan')})
  const result=await first.decide()
  assert.equal(result.reconciled,true)
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(sut.read().status,'queued')
  await first.close()
  const next=await connect(t,sut)
  const replay=await next.decide()
  assert.equal(replay.acted,false)
  assert.equal(replay.reconciled,true)
  assert.equal(replay.recovery.digest,sut.plan)
  assert.equal(sut.forms.length,1)
  assert.deepEqual(sut.business().map(item=>item.name),['task.approve-plan'])
  assert.equal(sut.app.store.events(sut.id).filter(event=>event.type==='plan_approved').length,1)
  assert.equal(sut.calls.length,0)
})

test('a lost request before execution stays uncertain across reconnections',async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{intercept:(name,input,send)=>{
    if(name==='task.approve-plan')throw new DOMException('Transport unavailable','TimeoutError')
    return send()
  }})
  await assert.rejects(first.decide(),/uncertain/)
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.status()).recovery[0].state,'unknown')
  await assert.rejects(next.decide(),/uncertain/)
  assert.equal(sut.read().plan.approval,undefined)
  assert.equal(sut.forms.length,1)
  assert.equal(sut.business().length,1)
  assert.equal(sut.calls.length,0)
})

for(const kind of ['proposals','findings','scope'])test('lost '+kind+' acknowledgment requires matching official receipts',async t=>{
  const sut=await fixture(t,kind)
  const command={proposals:'proposal.decide',findings:'findings.select',scope:'task.scope-amend'}[kind]
  const first=await connect(t,sut,{intercept:loseAcknowledgment(command)})
  const args=kind==='proposals'?{operation:'all'}:kind==='findings'?{operation:'triage',ids:['finding1'],disposition:'accept'}:
    {operation:'scope-amend',digest:(await first.decide({operation:'scope-preview'})).digest}
  const result=await first.decide(args)
  assert.equal(result.reconciled,true)
  assert.equal(result.recovery.state,'confirmed')
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.status()).recovery[0].state,'confirmed')
  assert.equal((await next.decide(args)).acted,false)
  assert.deepEqual(sut.business().map(item=>item.name),[command])
  assert.equal(sut.calls.length,0)
  if(kind==='proposals')for(const item of sut.proposals){
    const saved=sut.app.store.get('proposals',item.id)
    assert.equal(saved.status,'applied')
    assert.equal(saved.decision.digest,item.digest)
  }
  if(kind==='findings')assert.deepEqual(sut.read().findingDecisions.at(-1).ids,['finding1'])
  if(kind==='scope')assert.equal(sut.read().plan.approval.amendmentDigest,args.digest)
})

function loseAcknowledgment(command){
  return async(name,input,send)=>{
    const result=await send()
    if(name===command)throw Object.assign(new Error('Acknowledgment lost'),{code:'ECONNRESET'})
    return result
  }
}

const answerText='Preserve the original fixture behavior for existing records.'
const confirmations=sut=>sut.forms.filter(form=>form.requestedSchema.properties.authorize)

for(const lost of [false,true])test('an accepted answer permits the next plan after reconnect, lost acknowledgment '+lost,async t=>{
  const sut=await fixture(t,'questions')
  const first=await connect(t,sut,{intercept:lost?loseAcknowledgment('task.answer'):undefined})
  const args={id:sut.id,text:answerText}
  const result=await first.run('answer',args)
  assert.equal(result.answered,true)
  assert.equal(result.queued,true)
  assert.equal(Boolean(result.reconciled),lost)
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(result.recovery.decision,'answered')
  assert.equal(sut.read().answers.length,1)
  assert.equal(sut.read().answers[0].text,answerText)
  assert.equal(sut.read().subscriptionGrantDigest,digest([sut.client,sut.projectId]))
  assert.ok(!sut.ledger().includes(answerText))
  assert.ok(!sut.ledger().includes(sut.read().answers[0].questions[0]))
  await first.close()
  const next=await connect(t,sut)
  const replay=await next.run('answer',args)
  assert.equal(replay.acted,false)
  assert.equal(replay.reconciled,true)
  assert.equal(confirmations(sut).length,1)
  sut.app.workflows.save({...sut.read(),status:'awaiting_plan_approval',plan:sut.pendingPlan},'stage_finished')
  assert.equal((await next.inspect()).recovery.state,'confirmed')
  const plan=await next.decide()
  assert.equal(plan.recovery.kind,'plan')
  assert.equal(plan.recovery.state,'confirmed')
  assert.equal(sut.read().plan.approval.digest,sut.plan)
  assert.equal(confirmations(sut).length,2)
  assert.deepEqual(sut.business().map(item=>item.name),['task.answer','task.approve-plan'])
  assert.equal(sut.app.store.events(sut.id).filter(event=>event.type==='questions_answered').length,1)
  assert.equal(sut.calls.length,0)
})

test('a different second question requires a fresh answer after cancellation and reconnect',async t=>{
  const sut=await fixture(t,'questions')
  const first=await connect(t,sut)
  await first.run('answer',{id:sut.id,text:answerText})
  await first.close()
  const questions=['Which additional fixture field should be displayed?']
  const text='Display only the public fixture identifier.'
  sut.app.workflows.save({...sut.read(),status:'awaiting_answers',questions},'questions_requested',{questions})
  const before=sut.read()
  const cancelled=await connect(t,sut,{elicit:({requestedSchema})=>{
    if(requestedSchema.properties.answer)return {action:'cancel'}
  }})
  await assert.rejects(cancelled.run('answer',{id:sut.id,text}),/cancelled/i)
  assert.equal((await cancelled.status()).recovery[0].state,'cancelled')
  assert.deepEqual(sut.read(),before)
  assert.equal(sut.business().length,1)
  await cancelled.close()
  const reopened=await connect(t,sut,{intercept:loseAcknowledgment('task.answer')})
  assert.equal((await reopened.inspect()).recovery.state,'cancelled')
  const result=await reopened.run('answer',{id:sut.id,text})
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(result.reconciled,true)
  assert.deepEqual(sut.read().answers.map(item=>item.text),[answerText,text])
  assert.deepEqual(sut.read().answers[1].questions,questions)
  assert.equal(confirmations(sut).length,3)
  for(const form of confirmations(sut).slice(1))assert.equal(form.requestedSchema.properties.answer.default,text)
  for(const value of [answerText,text,questions[0]])assert.ok(!sut.ledger().includes(value))
  await reopened.close()
  const last=await connect(t,sut)
  assert.equal((await last.run('answer',{id:sut.id,text})).acted,false)
  assert.equal(confirmations(sut).length,3)
  assert.deepEqual(sut.business().map(item=>item.name),['task.answer','task.answer'])
  assert.equal(sut.app.store.events(sut.id).filter(event=>event.type==='questions_answered').length,2)
  assert.equal(sut.calls.length,0)
})

for(const failure of ['unsent','altered'])test('an '+failure+' answer cannot authorize another submission',async t=>{
  const sut=await fixture(t,'questions')
  const first=await connect(t,sut,{intercept:(name,input,send)=>{
    if(failure==='unsent' && name==='task.answer')throw new DOMException('Request lost','TimeoutError')
    return send()
  }})
  const args={id:sut.id,text:answerText}
  if(failure==='unsent')await assert.rejects(first.run('answer',args),/uncertain/)
  else {
    await first.run('answer',args)
    const task=sut.read()
    task.answers[0].text='A different recorded answer.'
    sut.save({answers:task.answers})
  }
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.status()).recovery[0].state,'unknown')
  await assert.rejects(next.run('answer',args),/uncertain/)
  assert.equal(confirmations(sut).length,1)
  assert.equal(sut.business().length,1)
  assert.equal(sut.calls.length,0)
})

test('a synchronous queue budget pause preserves the exact findings receipt',async t=>{
  const sut=await fixture(t,'findings',{runQueue:true})
  const {limits}=sut.read()
  sut.save({attempts:limits.maxAttempts,limits:{...limits,tokenPolicy:'pause_before_call'}})
  const first=await connect(t,sut,{intercept:loseAcknowledgment('findings.select')})
  const args={operation:'triage',ids:['finding1'],disposition:'remediate'}
  const result=await first.decide(args)
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(result.reconciled,true)
  assert.equal(sut.read().status,'blocked')
  const frames=sut.app.store.events(sut.id).filter(event=>event.frame)
  assert.deepEqual(frames.slice(-2).map(event=>event.type),['findings_decided','budget_paused'])
  assert.equal(frames.at(-1).data.reason,'attempts')
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.decide(args)).acted,false)
  assert.deepEqual(sut.business().map(item=>item.name),['findings.select'])
  assert.equal(sut.read().findingDecisions.length,1)
  assert.equal(confirmations(sut).length,1)
  assert.equal(sut.calls.length,0)
})

for(const type of ['plan_approved','questions_answered'])test('an extra '+type+' receipt prevents reconciliation',async t=>{
  const sut=await fixture(t)
  sut.app.workflows.pump=()=>{
    const task=sut.read()
    sut.app.store.event(task,type,type==='plan_approved'?task.plan.approval:{},true)
  }
  const first=await connect(t,sut,{intercept:loseAcknowledgment('task.approve-plan')})
  await assert.rejects(first.decide(),/uncertain/)
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.status()).recovery[0].state,'unknown')
  await assert.rejects(next.decide(),/uncertain/)
  assert.equal(sut.business().length,1)
  assert.equal(confirmations(sut).length,1)
  assert.equal(sut.calls.length,0)
})

for(const kind of ['proposals','findings'])test('a completed partial '+kind+' selection is not repeated after reconnect',async t=>{
  const sut=await fixture(t,kind)
  const proposals=kind==='proposals'
  if(!proposals){
    const {results}=sut.read()
    const findings=results.at(-1).result.findings
    findings.push({...findings[0],id:'finding2',rootCauseKey:'second',title:'Second fixture finding'})
    sut.save({results})
  }
  const command=proposals?'proposal.decide':'findings.select'
  const ids=proposals?sut.proposals.map(item=>item.id):['finding1','finding2']
  const selection=id=>proposals?{operation:'select',ids:[id]}:{operation:'triage',ids:[id],disposition:'accept'}
  const first=await connect(t,sut,{intercept:loseAcknowledgment(command)})
  const result=await first.decide(selection(ids[0]))
  assert.equal(result.reconciled,true)
  assert.equal(result.recovery.state,'confirmed')
  assert.equal(sut.read().status,proposals?'awaiting_changes_approval':'awaiting_findings_decision')
  await first.close()
  const next=await connect(t,sut)
  const replay=await next.decide(selection(ids[0]))
  assert.equal(replay.acted,false)
  assert.equal(replay.reconciled,true)
  assert.equal(replay.recovery.selection,digest([ids[0]]))
  assert.equal(confirmations(sut).length,1)
  assert.equal(sut.business().length,1)
  const pending=await next.inspect()
  assert.deepEqual(pending[kind].map(item=>item.id),[ids[1]])
  const second=await next.decide(selection(ids[1]))
  assert.equal(second.acted,true)
  assert.equal(second.recovery.state,'confirmed')
  assert.equal(second.recovery.selection,digest([ids[1]]))
  assert.equal(confirmations(sut).length,2)
  assert.deepEqual(sut.business().map(item=>item.name),[command,command])
  if(proposals)assert.deepEqual(ids.map(id=>sut.app.store.get('proposals',id).status),['applied','applied'])
  else assert.deepEqual(sut.read().findingDecisions.map(item=>item.ids),ids.map(id=>[id]))
  assert.equal(sut.calls.length,0)
})

test('an incomplete batch cannot be reported as applied or sent again',async t=>{
  const sut=await fixture(t,'proposals')
  let submitted
  const first=await connect(t,sut,{intercept:async(name,input,send)=>{
    if(name!=='proposal.decide')return send()
    submitted=structuredClone(input.batch)
    const decide=sut.app.workflows.decide.bind(sut.app.workflows)
    let count=0
    sut.app.workflows.decide=(...args)=>{
      if(++count===2)throw new Error('Interrupted second proposal')
      return decide(...args)
    }
    return send()
  }})
  await assert.rejects(first.decide({operation:'all'}),/uncertain/)
  // The confirmed order follows the displayed batch, not random fixture ID allocation.
  const receipts=items=>items.map(({id,digest})=>[id,digest]).sort(([a],[b])=>a.localeCompare(b))
  assert.deepEqual(receipts(submitted),receipts(sut.proposals))
  const states=()=>submitted.map(item=>sut.app.store.get('proposals',item.id).status)
  assert.deepEqual(states(),['applied','pending'])
  const next=await connect(t,sut)
  assert.equal((await next.inspect()).recovery.state,'unknown')
  await assert.rejects(next.decide({operation:'all'}),/uncertain/)
  assert.deepEqual(states(),['applied','pending'])
  assert.equal(sut.business().length,1)
  assert.equal(sut.calls.length,0)
})

test('altered receipts invalidate a previously confirmed result',async t=>{
  const sut=await fixture(t)
  const current=await connect(t,sut)
  await current.decide()
  const saved=sut.read()
  saved.plan.approval.digest=digest('different approval')
  sut.save({plan:saved.plan})
  assert.equal((await current.status()).recovery[0].state,'unknown')
  await assert.rejects(current.decide(),/uncertain/)
  assert.equal(sut.business().length,1)
})

test('the service rejects extra fields and damaged private records',async t=>{
  const sut=await fixture(t)
  const {client,projectId,id}=sut
  const preview=await sut.app.command('factory.mobile-preview',{client})
  const input={client,projectId,revision:preview.revision,operation:'inspect',id}
  const recover=fields=>sut.app.command('factory.mobile-recovery',{...input,...fields})
  for(const extra of [{answer:'Private answer'},{approve:true},{session:randomUUID()},{operation:'submit'},
    {projectId:'foreign'},{id:'../other'},{revision:digest('stale')}])await assert.rejects(recover(extra))
  const first=await connect(t,sut,{elicit:()=>({action:'cancel'})})
  await assert.rejects(first.decide())
  writeFileSync(join(sut.root,'mobile-recovery',digest(projectId)+'.json'),'{"version":1,"rows":[]}')
  await assert.rejects(recover({}))
  await assert.rejects(first.decide())
  assert.equal(sut.business().length,0)
})

test('a valid temporary session cannot access durable recovery',async t=>{
  const sut=await fixture(t)
  const {client,projectId}=sut
  const {revision,trusted}=await sut.trust([])
  assert.ok(!trusted.includes(projectId))
  const access={client,projectId,revision}
  const {session,until}=await sut.app.command('factory.mobile-session',{...access,confirm:true})
  assert.ok(session && until>Date.now())
  const list={...access,operation:'list'}
  await assert.rejects(sut.app.command('factory.mobile-recovery',list))
  await assert.rejects(sut.app.command('factory.mobile-recovery',{...list,session}))
  assert.equal(sut.business().length,0)
  assert.equal(sut.calls.length,0)
})

test('a client without interactive forms cannot recover a managed decision',async t=>{
  const sut=await fixture(t)
  const first=await connect(t,sut,{elicit:()=>({action:'cancel'})})
  await assert.rejects(first.decide())
  const plain=await connect(t,sut,{forms:false})
  assert.equal((await plain.status()).supported,false)
  await assert.rejects(plain.decide())
  assert.equal(sut.business().length,0)
  assert.equal(sut.calls.length,0)
})

test('review-fix triage followed by a distinct plan',async t=>{
  const s=await fixture(t,'review-fix',{runQueue:true})
  const finding={title:'Mismatch',severity:'required',rootCauseKey:'fixture',evidence:['file.txt'],recommendation:'Correct fixture',repairPaths:['file.txt'],disposition:'must_fix_in_scope',remediationSkill:'repo-execute'}
  const result=(value)=>({summary:'Inspect the synthetic fixture',paths:[],findings:[],questions:[],proposals:[],validationGaps:[],documentation:{openApi:unused,other:unused},...value})
  s.outputs.push(result({findings:[finding]}),result({paths:['file.txt']}))
  const idle=async()=>{for(let i=0;i<400 && !s.app.isIdle();i++)await new Promise(r=>setTimeout(r,15));assert.ok(s.app.isIdle());return s.read()}
  await s.app.command('task.start',{id:s.id})
  const paused=await idle()
  assert.equal(paused.status,'awaiting_findings_decision',paused.error)
  const first=await connect(t,s)
  const view=await first.inspect()
  const triage=await first.decide({operation:'triage',ids:[view.findings[0].id],disposition:'remediate'})
  assert.equal(triage.recovery.state,'confirmed')
  const plan=await idle()
  assert.equal(plan.status,'awaiting_plan_approval')
  await first.close()
  const next=await connect(t,s,{elicit:()=>({action:'cancel'})})
  await next.inspect()
  const prior=s.forms.length
  await assert.rejects(next.decide(),/cancel/i)
  assert.equal(s.calls.length,2)
  assert.equal(s.forms.length-prior,1)
  assert.ok(s.forms.at(-1).message.includes(plan.plan.digest))
  assert.equal(s.read().plan.approval,undefined)
  assert.deepEqual(s.business().map(item=>item.name),['findings.select'])
})

test('a synchronous start after plan approval does not hide the receipt',async t=>{
  const sut=await fixture(t)
  let launches=0
  sut.app.workflows.pump=()=>{
    const task=sut.read()
    if(task.status!=='queued')return
    launches++
    task.status='running'
    task.attempts++
    sut.app.workflows.save(task,'stage_started',{stage:task.stage,baseline:task.baseline})
  }
  const first=await connect(t,sut,{intercept:async(name,input,send)=>{
    const value=await send()
    if(name==='task.approve-plan')throw Object.assign(new Error('Lost reply'),{code:'ECONNRESET'})
    return value
  }})
  const result=await first.decide()
  assert.equal(result.recovery.state,'confirmed')
  await first.close()
  const next=await connect(t,sut)
  assert.equal((await next.decide()).acted,false)
  assert.equal(launches,1)
  assert.equal(sut.business().length,1)
})

test('lost answer reply with real pump queues exactly one synthetic plan and exposes its decision',async t=>{
  const outputs=[{summary:'Inventory stays unchanged',paths:['file.txt'],questions:[],findings:[],proposals:[],
    validationGaps:[],documentation:{openApi:unused,other:unused}}]
  const sut=await fixture(t,'questions',{runQueue:true,outputs})
  const first=await connect(t,sut,{intercept:async(name,input,send)=>{
    const result=await send()
    if(name==='task.answer')throw Object.assign(new Error('Lost answer acknowledgment'),{code:'ECONNRESET'})
    return result
  }})
  const text='Preserve inventory when the quantity is negative and update file.txt only.'
  const done=await first.run('answer',{id:sut.id,text})
  assert.equal(done.recovery.state,'confirmed')
  for(let i=0;i<500 && sut.app.workflows.active.has(sut.id);i++)await new Promise(resolve=>setTimeout(resolve,20))
  const plan=sut.read()
  assert.equal(plan.status,'awaiting_plan_approval',plan.error)
  assert.equal(plan.attempts,1)
  assert.equal(sut.calls.length,1)
  await first.close()
  const next=await connect(t,sut,{elicit:()=>({action:'cancel'})})
  const count=sut.forms.length
  assert.equal((await next.run('answer',{id:sut.id,text})).acted,false)
  assert.equal(sut.forms.length,count)
  await assert.rejects(next.decide(),/cancel/i)
  assert.equal(sut.forms.length,count+1)
  assert.ok(sut.forms.at(-1).message.includes(plan.plan.digest))
  assert.equal(sut.read().plan.approval,undefined)
  assert.equal(sut.calls.length,1)
  assert.equal(sut.business().length,1)
  assert.ok(!sut.ledger().includes(text))
})
