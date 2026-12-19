import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {makeSut} from './parity-fixture.mjs'
import {digest,workspaceDigest} from '../src/files.mjs'
import {prepareProposal} from '../src/proposals.mjs'
import {mobileDecisions} from '../factory/mobile-decisions.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'

async function batchSut(t){
  const {app,task,project}=makeSut(t)
  await app.command('task.validation-check',{id:task.id})
  const current=app.store.get('tasks',task.id)
  const paths=['file.txt','second.txt']
  const plan={paths,baseline:current.baseline,instructionDigest:app.store.get('snapshots',current.snapshotId).digest,
    documentation:{openApi:{paths:[]},other:{paths:[]}},details:{}}
  current.plan={...plan,digest:digest(plan),approval:{digest:digest(plan),note:'Fixture'}}
  current.status='awaiting_changes_approval'
  current.stage='execute'
  current.stageIndex=1
  const proposals=paths.map(path=>prepareProposal(app.store,current,project,current.cwd,
    {title:path,reason:'Fixture',changes:[{path,content:'updated'}]},paths))
  current.proposalIds=proposals.map(p=>p.id)
  app.store.put('tasks',current)
  const batch=proposals.map(({id,digest})=>({id,digest}))
  const request={...batch[0],batch,operatorDigest:digest(current),operatorTaskId:task.id,projectId:project.id,decision:'approve',note:'Reviewed'}
  return {app,task:current,proposals,request}
}
test('batch rejects stale final digest, duplicate proposals and changed activity before first write',async t=>{
  const {app,task,request}=await batchSut(t)
  for(const batch of [[request.batch[0],{...request.batch[1],digest:'stale'}],Array(2).fill(request.batch[0])])
    await assert.rejects(app.command('proposal.decide',{...request,batch}),/batch/i)
  await assert.rejects(app.command('proposal.decide',{...request,operatorDigest:'old'}),/changed/i)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})
test('batch records one reason and each digest, rejects replay',async t=>{
  const {app,task,request}=await batchSut(t)
  app.workflows.pump=()=>{}
  await app.command('proposal.decide',request)
  for(const row of request.batch){
    const saved=app.store.get('proposals',row.id)
    assert.equal(saved.status,'applied')
    assert.equal(saved.decision.digest,row.digest)
    assert.equal(saved.decision.note,'Reviewed')
  }
  assert.equal(readFileSync(join(task.cwd,'second.txt'),'utf8'),'updated')
  await assert.rejects(app.command('proposal.decide',request))
})
test('mobile group selection requires reason, final authorization and explicit choices',async t=>{
  const {task,proposals}=await batchSut(t)
  let answer={authorize:true,decision:'approve',note:'Read both',all:false,pick1:true}
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    assert.match(input.message,/second.txt/)
    return {action:'accept',content:answer}
  }})
  forms.set(task.projectId,true)
  const run=()=>forms.confirm('Choose',{projectId:task.projectId,details:{proposals,interactive:'proposals',
    operatorDigest:digest(task),status:task.status}},new AbortController().signal,x=>x,'factory_decision')
  assert.deepEqual((await run()).ids,[proposals[1].id])
  answer.all=true
  assert.deepEqual((await run()).ids,task.proposalIds)
  answer.note=' '
  await assert.rejects(run())
  answer.note='Confirmed'
  answer.authorize=false
  await assert.rejects(run())
})
test('desktop group applies a single local decision to all pending proposals',async t=>{
  const {app,task}=await batchSut(t)
  app.workflows.pump=()=>{}
  let count=0
  const actions=operatorActions(app.command,{tr:x=>x,choose:(_,items)=>items.some(([id])=>id==='all')?'all':'approve',
    confirm:async()=>{count++;return true},entry:()=> 'Reviewed'})
  await actions.manage(task.projectId,task.id)
  assert.equal(count,1)
  assert.equal(app.store.get('tasks',task.id).baseline,workspaceDigest(task.cwd))
  assert(task.proposalIds.every(id=>app.store.get('proposals',id).status==='applied'))
})

test('MCP reconciles a lost acknowledgment without replaying the write',async t=>{
  const {task,proposals}=await batchSut(t)
  const client='engineer-factory-0123456789abcdef'
  const {id,projectId}=task
  Object.assign(task,{subscriptionStartDigest:'start',subscriptionGrantDigest:digest([client,projectId])})
  let writes=0,reads=0
  const command=async name=>{
    if(name==='factory.activities')return [task]
    if(name==='factory.capabilities')return {version:(await import('../package.json',{with:{type:'json'}})).default.version,administrativeRevision:1}
    if(name==='task.inspect'){
      reads++
      return {task,operatorDigest:digest(task),budget:{},proposals:proposals.map(p=>writes?
        {...p,status:'applied',decision:{decision:'approve',digest:p.digest}}:p)}
    }
    assert.equal(name,'proposal.decide')
    writes++
    throw Error('Lost response')
  }
  const ui={tr:x=>x,choose:()=> 'approve',confirm:async()=>true,entry:()=> 'Checked'}
  const result=await dispatch({client,scope:()=>[projectId],command,ui},'factory_decision',{projectId,id,operation:'all'})
  assert.deepEqual(result,{id,acted:true,reconciled:true})
  assert.equal(writes,1)
  assert.equal(reads,2)
})

test('MCP triage asks an operator to decide and rechecks the displayed digest',async t=>{
  const {task}=await batchSut(t)
  const client='engineer-factory-0123456789abcdef'
  const {id,projectId}=task
  const findings=[{id:'first',rootCauseKey:'root',severity:'required',title:'Fixture'}]
  Object.assign(task,{status:'awaiting_findings_decision',stage:'simplify',results:[{stage:'simplify',result:{findings}}],
    subscriptionStartDigest:'start',subscriptionGrantDigest:digest([client,projectId])})
  let stale=false,confirmed=false,writes=0
  const command=async(name,input)=>{
    if(name==='factory.activities')return [task]
    if(name==='factory.capabilities')return {version:(await import('../package.json',{with:{type:'json'}})).default.version,administrativeRevision:1}
    if(name==='task.inspect')return {task,operatorDigest:stale && confirmed?'changed':digest(task),budget:{}}
    assert.equal(name,'findings.select')
    assert.equal(input.decision,'accept')
    assert.equal(input.note,'Evidence reviewed')
    assert.equal(input.operatorDigest,digest(task))
    assert(confirmed)
    writes++
  }
  const ui={tr:x=>x,show:()=>{},confirm:async()=>{confirmed=true;return {note:'Evidence reviewed'}}}
  const run=()=>dispatch({client,scope:()=>[projectId],command,ui},'factory_decision',
    {projectId,id,operation:'triage',ids:['first'],disposition:'accept'})
  assert.equal((await run()).acted,true)
  stale=true
  confirmed=false
  assert.equal((await run()).acted,false)
  assert.equal(writes,1)
})

import {validateTestRecipes} from '../src/focused-tests.mjs'

for(const exitCode of [0,1])test('automatic test-only correction verifies isolated evidence before closing a finding, exit '+exitCode,async t=>{
  const {app,task,project}=makeSut(t)
  await app.command('task.validation-check',{id:task.id})
  const current=app.store.get('tasks',task.id)
  const path='sample.test.mjs'
  const {recipes,digest:recipeDigest}=validateTestRecipes({isolated:{command:'node',args:['{paths}']}})
  const config={testRecipes:recipes,testRecipesDigest:recipeDigest}
  app.store.put('projects',{...project,...config})
  current.project={...current.project,...config}
  app.workflows.workspaceDependencies.focusedSandboxProbe=async()=>true
  let runs=0
  app.workflows.focusedTestRunner=async()=>{runs++;return {exitCode,durationMs:1,stdout:'',stderr:''}}
  app.workflows.pump=()=>{}
  const plan={paths:[path],baseline:current.baseline,instructionDigest:app.store.get('snapshots',current.snapshotId).digest,
    documentation:{openApi:{paths:[]},other:{paths:[]}},details:{}}
  const proposal=prepareProposal(app.store,current,project,current.cwd,
    {title:'Synthetic fix',reason:'Repair test',changes:[{path,content:'assert.ok(result)'}]},plan.paths)
  const finding={id:'finding',rootCauseKey:'fixture',disposition:'must_fix_in_scope',severity:'required',
    repairPaths:[path],remediationSkill:'repo-execute'}
  const record={stage:'simplify',baseline:current.baseline,result:{proposals:[{}],findings:[finding]}}
  Object.assign(current,{plan:{...plan,digest:digest(plan),approval:{digest:digest(plan)}},
    status:'awaiting_changes_approval',stage:'simplify',stages:['simplify','quality','review'],stageIndex:0,
    testBeforeReview:true,delegateProposals:true,autoConduct:true,causalReview:true,risk:'green',
    proposalIds:[proposal.id],results:[record],simplificationProof:{record:digest(record),planDigest:digest(plan),
      baseline:current.baseline,appliedBaseline:current.baseline,unchangedScope:workspaceDigest(current.cwd,[path]),
      proposals:[{id:proposal.id,digest:proposal.digest}]}})
  app.store.put('tasks',current)
  app.workflows.conduct(current)
  for(let i=0;i<150 && !app.store.events(current.id).some(e=>e.type.startsWith('resolution_verification') || e.type==='findings_resolved_by_proposal');i++)
    await new Promise(resolve=>setTimeout(resolve,15))
  const saved=app.store.get('tasks',task.id)
  assert.equal(runs,1)
  assert.equal(saved.status,exitCode?'awaiting_findings_decision':'queued')
  assert.equal(saved.stage,exitCode?'simplify':'quality')
  assert.equal(saved.findingDecisions?.at(-1)?.decision,exitCode?undefined:'resolved_by_proposal')
})

test('SDK transports the mobile batch selection and per-action reason',async t=>{
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js')
  const {Server}=await import('@modelcontextprotocol/sdk/server/index.js')
  const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js')
  const {ElicitRequestSchema}=await import('@modelcontextprotocol/sdk/types.js')
  const [a,b]=InMemoryTransport.createLinkedPair()
  const client=new Client({name:'fixture',version:'1'},{capabilities:{elicitation:{form:{}}}})
  const server=new Server({name:'fixture',version:'1'},{capabilities:{}})
  t.after(async()=>{await client.close();await server.close()})
  client.setRequestHandler(ElicitRequestSchema,({params})=>{
    assert.deepEqual(params.requestedSchema.properties.decision.enum,['approve','reject','defer'])
    assert(params.message.includes('changed text'))
    return {action:'accept',content:{authorize:true,decision:'defer',note:'Inspect later',all:true}}
  })
  await server.connect(b)
  await client.connect(a)
  const forms=mobileDecisions(server)
  forms.set('project',true)
  const prefix='line\n'.repeat(50000)
  const proposals=['one','two'].map(id=>({id,digest:digest(id),title:id,changes:[{
    path:id,before:prefix+'old text',after:prefix+'changed text'}]}))
  const packet={projectId:'project',client:'fixture',details:{status:'awaiting_changes_approval',
    interactive:'proposals',proposals,operatorDigest:'bound'}}
  assert.deepEqual(await forms.confirm('Choose',packet,new AbortController().signal,x=>x,'factory_decision'),
    {decision:'defer',ids:['one','two'],note:'Inspect later'})
})

test('compatible internal feature corrections retain scope only for a signed low-risk plan',async()=>{
  const {compatibleReviewedPlan}=await import('../src/workflows.mjs')
  const path='src/internal/fixture.mjs'
  const body={paths:[path],details:{acceptanceCriteria:['Preserve output'],patternChecks:[{path,classification:'existing_pattern'}]}}
  const previous={...body,digest:digest(body),approval:{digest:digest(body)}}
  const task={profile:'feature',risk:'green',plan:structuredClone(body)}
  assert(compatibleReviewedPlan(task,previous))
  assert(!compatibleReviewedPlan({...task,risk:'red'},previous))
  task.plan.details.acceptanceCriteria=['Expand output']
  assert(!compatibleReviewedPlan(task,previous))
})
