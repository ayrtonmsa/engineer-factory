import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {makeSut} from './parity-fixture.mjs'
import {digest,git,workspaceDigest} from '../src/files.mjs'
import {guideInventory,proposalPaths,documentationScopeHold} from '../src/documentation.mjs'
import {prepareProposal} from '../src/proposals.mjs'
import {mobileDecisions} from '../factory/mobile-decisions.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'

async function waitForGuideIdle(app,attempts=100,interval=10){
  for(let i=0;i<attempts && !app.isIdle();i++)await new Promise(resolve=>setTimeout(resolve,interval))
}

async function guideSut(t,providerReadiness=async()=>({status:'ready'})){
  const {app,task,project,calls}=makeSut(t,[],providerReadiness)
  await app.command('task.validation-check',{id:task.id})
  app.workflows.concurrency=0
  const current=app.store.get('tasks',task.id)
  const root=current.cwd
  mkdirSync(join(root,'docs'))
  for(const name of ['HOW_TO_USE.md','OTHER.md','API_CONTRACT.md','AGENTS.md'])writeFileSync(join(root,'docs',name),'Original guide')
  writeFileSync(join(root,'docs','BINARY.md'),Buffer.from([0,1,2]))
  symlinkSync('HOW_TO_USE.md',join(root,'docs','LINK.md'))
  git(root,['add','docs'])
  git(root,['commit','-m','Synthetic documentation baseline'])
  writeFileSync(join(root,'docs','NEW.md'),'Untracked')
  current.baseline=workspaceDigest(root)
  current.baseSha=git(root,['rev-parse','HEAD'])
  current.requestedConduct='automatic'
  current.status='awaiting_plan_approval'
  current.stage='plan'
  current.stageIndex=current.stages.indexOf('plan')
  const frozen=app.store.get('snapshots',current.snapshotId)
  const none={status:'not_applicable',reason:'No planned guide',paths:[],targets:[],evidence:['file.txt']}
  const plan={summary:'Fixture plan',paths:['file.txt'],baseline:current.baseline,instructionDigest:frozen.digest,
    externalArtifacts:[],documentation:{openApi:none,other:none},details:{deletionPaths:[]}}
  const files=guideInventory(current,frozen,plan)
  plan.guideOffer={stage:'documentation',provider:'codex',files}
  current.plan={...plan,digest:digest(plan)}
  app.workflows.save(current,'stage_finished',{stage:'plan',status:current.status})
  const read=()=>app.store.get('tasks',task.id)
  const path='docs/HOW_TO_USE.md'
  const input={id:task.id,digest:current.plan.digest,conduct:'automatic',note:'Review fixture guides',
    guideSelection:{digest:current.plan.digest,paths:[path]}}
  const hold=(paths=[path])=>{
    const row=read()
    const other={status:'required',reason:'Update the guide',paths,targets:['Explain the new behavior'],evidence:['file.txt']}
    Object.assign(row,{status:'revision_required',stage:'documentation-check',stageIndex:row.stages.indexOf('documentation-check'),error:documentationScopeHold})
    row.results.push({stage:row.stage,baseline:row.baseline,result:{paths,questions:[],findings:[],proposals:[],documentation:{openApi:none,other}}})
    app.workflows.save(row,'stage_finished',{stage:row.stage,status:row.status})
    return row
  }
  return {app,task:current,project,files,path,input,hold,read,calls}
}

test('a guide authorization excludes new, linked, binary, instruction and contract files',async t=>{
  const {app,files,input,read,path}=await guideSut(t)
  assert.deepEqual(files.map(file=>file.path),[path,'docs/OTHER.md'])
  for(const paths of [[path,path],['docs/NEW.md'],['docs/LINK.md'],['docs/API_CONTRACT.md'],['docs/AGENTS.md'],['docs/BINARY.md'],['file.txt'],['docs/../file.txt']]){
    await assert.rejects(app.command('task.approve-plan',{...input,guideSelection:{digest:input.digest,paths}}))
    assert.equal(read().plan.approval,undefined)
  }
  await assert.rejects(app.command('task.approve-plan',{...input,guideSelection:{digest:'old',paths:[path]}}))
  writeFileSync(join(read().cwd,path),'Changed before approval')
  await assert.rejects(app.command('task.approve-plan',input),/changed/i)
})

async function enableGuideDecisions(t,app){
  const decisions=app.workflows.decisions
  decisions.environment={}
  decisions.fetch=t.mock.fn(async()=>{throw Error('Unexpected synthetic Decisions request')})
  await app.command('decisions.key',{key:'synthetic-decisions-fixture'})
  await app.command('decisions.configure',{enabled:true,mode:'shadow',operations:['model_routing'],
    escalatedModel:'gpt-fixture-escalation',maxCallsPerTask:2})
  return decisions.fetch
}

async function automaticGuideSut(t,{pauseProposal=false,activityModel,shadowDecisions=false}={}){
  const path='docs/HOW_TO_USE.md'
  const none={status:'not_applicable',reason:'No planned documentation',paths:[],targets:[],evidence:['file.txt']}
  const other={status:'required',reason:'Explain the implementation',paths:[path],targets:['Describe the new value'],evidence:['file.txt']}
  const output=overrides=>({summary:'Synthetic guide workflow',paths:[],questions:[],proposals:[],findings:[],validationGaps:[],...overrides})
  const change=(path,content)=>({title:'Update '+path,reason:'Apply the fixture change',changes:[{path,content}]})
  const results=[
    output({paths:['file.txt'],documentation:{openApi:none,other:none}}),
    output({paths:['file.txt'],proposals:[change('file.txt','after')]}),
    output({summary:'No further simplification is needed.'}),
    output({paths:[path],documentation:{openApi:none,other}}),
    output({paths:[path],proposals:[change(path,'The new value is after.')]}),
    output({}),output({}),
    output({paths:['file.txt',path],understanding:{objective:'Explain the fixture',changes:'Update the value and guide',
      decisions:'Keep implementation and documentation separate',flow:'Apply the approved changes and review them',
      troubleshooting:'Inspect the guide decision',validation:'Synthetic review evidence',risks:'Fixture only',questions:'No open questions'}})
  ]
  const {app,repository,project,calls}=makeSut(t,results,async()=>({status:'ready'}))
  for (const skill of ['repo-simplify','repo-docs','repo-delivery-understanding','repo-openapi-docs']) {
    const dir=join(repository,'.codex','skills',skill)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const decisionsFetch=shadowDecisions?await enableGuideDecisions(t,app):null
  mkdirSync(join(repository,'docs'))
  writeFileSync(join(repository,path),'Original guide')
  git(repository,['add','--',path])
  git(repository,['commit','-m','Add synthetic guide'])
  const workspace=app.projects.workspace(project.id,'HEAD')
  const {id}=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',
    goal:'Update the fixture value and reconcile its guide',requestedConduct:'automatic',activityModel})
  const read=()=>app.store.get('tasks',id)
  const settle=async()=>{
    await waitForGuideIdle(app,500,20)
    assert.ok(app.isIdle(),'The synthetic workflow did not settle')
    return read()
  }
  await app.command('task.validation-check',{id})
  await app.command('task.start',{id})
  const planned=await settle()
  assert.equal(planned.status,'awaiting_plan_approval',planned.error)
  assert.deepEqual(planned.plan.paths,['file.txt'])
  assert.deepEqual(planned.plan.guideOffer.files.map(file=>file.path),[path])
  if(pauseProposal){
    // Let the real workflow prepare the guide, then pause before automatic approval.
    const conduct=app.workflows.conduct.bind(app.workflows)
    app.workflows.conduct=task=>{
      if(task.id===id && task.stage==='documentation' && task.status==='awaiting_changes_approval')return
      return conduct(task)
    }
  }
  const planDigest=planned.plan.digest
  await app.command('task.approve-plan',{id,digest:planDigest,conduct:'automatic',note:'Approve the synthetic plan and guide',
    guideSelection:{digest:planDigest,paths:[path]}})
  const row=await settle()
  return {app,id,path,planDigest,row,read,calls,results,decisionsFetch}
}

test('automatic guide approval applies the exact proposal and reaches human review once',async t=>{
  const {app,id,path,planDigest,row,calls,results}=await automaticGuideSut(t)
  assert.equal(row.status,'ready_for_manual_review',row.error || row.automaticHold)
  assert.equal(row.finalDigest,workspaceDigest(row.cwd))
  assert.equal(readFileSync(join(row.cwd,'file.txt'),'utf8'),'after')
  assert.equal(readFileSync(join(row.cwd,path),'utf8'),'The new value is after.')
  assert.deepEqual(proposalPaths({...row,stage:'execute'}),['file.txt'])
  assert.deepEqual(proposalPaths({...row,stage:'documentation'}),[path])
  assert.equal(row.planRevisions.length,1)
  assert.equal(row.planRevisions[0].plan.digest,planDigest)
  assert.notEqual(row.plan.digest,planDigest)
  assert.equal(row.plan.approval.actor,'delegated_documentation')
  assert.equal(row.plan.approval.digest,row.plan.digest)
  const events=app.store.events(id)
  const amendments=events.filter(event=>event.type==='documentation_scope_amended')
  assert.equal(amendments.length,1)
  assert.equal(amendments[0].data.digest,row.guideAmendment.digest)
  assert.equal(amendments[0].data.planDigest,row.plan.digest)
  assert.equal(amendments[0].data.authorization,digest(row.planRevisions[0].plan.approval.guideConsent))
  const assessments=row.results.filter(record=>record.stage==='documentation-check')
  assert.equal(assessments.length,1)
  assert.equal(row.guideAmendment.assessment,digest(assessments[0]))
  assert.equal(row.guideAmendment.proposals.length,1)
  const receipt=row.guideAmendment.proposals[0]
  const proposal=app.store.get('proposals',receipt.id)
  assert.ok(row.proposalIds.includes(receipt.id))
  assert.deepEqual(proposal.changes,[{path,before:'Original guide',after:'The new value is after.'}])
  assert.equal(proposal.status,'applied')
  assert.equal(proposal.digest,receipt.digest)
  assert.equal(proposal.decision.digest,receipt.digest)
  assert.equal(proposal.decision.decision,'approve')
  assert.equal(proposal.decision.actor,'delegated_agent')
  const stages=['plan','execute','simplify','documentation-check','documentation','quality','review','understanding']
  assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),stages)
  assert.equal(calls.length,stages.length)
  assert.equal(results.length,0)
})

test('a pinned Codex model keeps automatic guide approval eligible with shadow Decisions enabled',async t=>{
  const model='gpt-explicit'
  const {app,id,path,planDigest,row,decisionsFetch}=await automaticGuideSut(t,{activityModel:{model},shadowDecisions:true})
  assert.equal(row.status,'ready_for_manual_review',row.error || row.automaticHold)
  assert.equal(row.limits.maxCallsPerProvider,undefined)
  assert.equal(row.decisionCalls || 0,0)
  assert.equal(decisionsFetch.mock.callCount(),0)
  assert.equal(row.project.activityModel.model,model)
  assert.equal(row.planRevisions.length,1)
  assert.equal(row.planRevisions[0].plan.digest,planDigest)
  assert.equal(row.planRevisions[0].plan.approval.guideConsent.model,digest(row.project.activityModel))
  assert.equal(row.plan.approval.digest,row.plan.digest)
  assert.equal(row.plan.approval.actor,'delegated_documentation')
  assert.deepEqual(proposalPaths({...row,stage:'execute'}),['file.txt'])
  assert.deepEqual(proposalPaths({...row,stage:'documentation'}),[path])
  const events=app.store.events(id)
  assert.equal(events.filter(event=>event.type==='documentation_scope_amended').length,1)
  const runtimes=events.filter(event=>event.type==='runtime_selected' && event.data.stage==='documentation')
  assert.equal(runtimes.length,1)
  assert.equal(runtimes[0].data.provider,'codex')
  assert.equal(runtimes[0].data.model,model)
  assert.equal(row.guideAmendment.proposals.length,1)
  const receipt=row.guideAmendment.proposals[0]
  const proposal=app.store.get('proposals',receipt.id)
  assert.equal(proposal.status,'applied')
  assert.equal(proposal.decision.digest,receipt.digest)
  assert.equal(proposal.decision.actor,'delegated_agent')
  assert.equal(readFileSync(join(row.cwd,path),'utf8'),'The new value is after.')
  assert.equal(row.finalDigest,workspaceDigest(row.cwd))
})

test('eligible shadow Decisions routing keeps an unpinned guide extension on hold',async t=>{
  const {app,input,hold,read,path,calls}=await guideSut(t)
  const decisionsFetch=await enableGuideDecisions(t,app)
  await app.command('task.approve-plan',input)
  const before=hold()
  assert.equal(before.limits.maxCallsPerProvider,undefined)
  assert.equal(before.decisionCalls || 0,0)
  assert.ok(!before.project.activityModel?.model)
  app.workflows.conduct(before)
  await waitForGuideIdle(app)
  assert.equal(app.isIdle(),true)
  const row=read()
  assert.equal(row.status,'revision_required')
  assert.equal(row.stage,'documentation-check')
  assert.equal(row.error,documentationScopeHold)
  assert.deepEqual(row.plan,before.plan)
  assert.equal(row.plan.digest,input.digest)
  assert.equal(row.guideAmendment,undefined)
  assert.deepEqual(row.proposalIds,[])
  assert.equal(app.store.events(row.id).filter(event=>event.type==='documentation_scope_amended').length,0)
  assert.equal(readFileSync(join(row.cwd,path),'utf8'),'Original guide')
  assert.equal(workspaceDigest(row.cwd),before.baseline)
  assert.equal(decisionsFetch.mock.callCount(),0)
  assert.equal(calls.length,0)
})

test('a replacement guide proposal cannot reuse the automatic amendment receipt',async t=>{
  const {app,path,row,read,calls}=await automaticGuideSut(t,{pauseProposal:true})
  assert.equal(row.status,'awaiting_changes_approval',row.error || row.automaticHold)
  assert.equal(row.stage,'documentation')
  assert.equal(row.guideAmendment.proposals.length,1)
  const original=row.guideAmendment.proposals[0]
  const replacement=await app.command('proposal.revise',{id:original.id,digest:original.digest,
    changes:[{path,content:'A different guide.'}],note:'Replace the synthetic guide proposal'})
  assert.notEqual(replacement.digest,original.digest)
  assert.equal(app.store.get('proposals',original.id).status,'superseded')
  await assert.rejects(app.command('proposal.decide',{id:replacement.id,digest:replacement.digest,
    planDigest:row.plan.digest,decision:'approve',delegated:true,note:'Attempt to reuse the original authorization'}),
    /Review the proposal history before changing scope|Review this documentation proposal separately/)
  const current=read()
  assert.equal(current.status,'awaiting_changes_approval')
  assert.deepEqual(current.guideAmendment.proposals,[original])
  assert.equal(current.plan.digest,row.plan.digest)
  assert.equal(app.store.get('proposals',replacement.id).status,'pending')
  assert.equal(readFileSync(join(current.cwd,path),'utf8'),'Original guide')
  assert.equal(calls.length,5)
})

test('stopping a pending documentation probe preserves the hold even after a late ready response',async t=>{
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const {app,input,hold,read,path,calls}=await guideSut(t,async provider=>{
    entered.resolve(provider)
    return release.promise
  })
  await app.command('task.approve-plan',input)
  const row=hold()
  const before=read()
  const events=app.store.events(row.id)
  app.workflows.conduct(row)
  try{
    assert.equal(await entered.promise,'codex')
    assert.equal(app.isIdle(),false)
    const stopped=await app.command('task.stop',{id:row.id})
    assert.equal(stopped.status,'revision_required')
    assert.deepEqual(stopped,before)
    assert.equal(app.isIdle(),false)
  }finally{
    release.resolve({status:'ready'})
    await waitForGuideIdle(app)
  }
  assert.equal(app.isIdle(),true)
  assert.deepEqual(read(),before)
  assert.deepEqual(app.store.events(row.id),events)
  assert.equal(read().guideAmendment,undefined)
  assert.equal(readFileSync(join(row.cwd,path),'utf8'),'Original guide')
  assert.equal(workspaceDigest(row.cwd),before.baseline)
  assert.equal(calls.length,0)
})

test('one authorized extension preserves implementation ownership and journals both digests',async t=>{
  const {app,input,hold,read,path}=await guideSut(t)
  await app.command('task.approve-plan',input)
  assert.deepEqual(proposalPaths({...read(),stage:'execute'}),['file.txt'])
  app.workflows.conduct(hold())
  await waitForGuideIdle(app)
  const row=read()
  assert.equal(row.stage,'documentation',row.error)
  assert.equal(row.status,'queued')
  assert.deepEqual(proposalPaths(row),[path])
  assert.deepEqual(proposalPaths({...row,stage:'execute'}),['file.txt'])
  assert.equal(row.planRevisions.length,1)
  assert.equal(row.planRevisions[0].plan.digest,input.digest)
  assert.equal(row.plan.approval.actor,'delegated_documentation')
  const events=app.store.events(row.id).filter(event=>event.type==='documentation_scope_amended')
  assert.equal(events.length,1)
  assert.equal(events[0].data.planDigest,row.plan.digest)
  assert.equal(events[0].data.authorization,digest(row.planRevisions[0].plan.approval.guideConsent))
  await assert.rejects(app.command('task.scope-amend',{taskId:row.id,digest:events[0].data.digest,note:'Replay'}))
  assert.equal(readFileSync(join(row.cwd,path),'utf8'),'Original guide')
})

for(const reason of ['omitted','revoked','mixed','question','model','file','snapshot','rejected'])test('guide extension remains paused after '+reason,async t=>{
  const {app,input,hold,read,path}=await guideSut(t)
  await app.command('task.approve-plan',reason==='omitted'?{...input,guideSelection:undefined}:input)
  const row=hold(reason==='mixed'?[path,'docs/OTHER.md']:[path])
  if(reason==='revoked'){
    await app.command('task.delegation',{id:row.id,planDigest:row.plan.digest,enabled:false})
    await app.command('task.delegation',{id:row.id,planDigest:row.plan.digest,enabled:true,autoConduct:true})
  }
  if(reason==='question')app.store.put('tasks',{...row,questions:['Review the target']})
  if(reason==='model')await app.command('task.model',{id:row.id,activityModel:{reasoning:'high'}})
  if(reason==='file')writeFileSync(join(row.cwd,path),'Changed after approval')
  if(reason==='snapshot'){
    const frozen=app.store.get('snapshots',row.snapshotId)
    frozen.files[0].content='Changed instructions'
    app.store.put('snapshots',frozen)
  }
  if(reason==='rejected'){
    const p=prepareProposal(app.store,row,row.project,row.cwd,{title:'Rejected',reason:'Fixture',changes:[{path:'file.txt',content:'Rejected'}]},['file.txt'])
    app.store.put('proposals',{...p,status:'rejected'})
    app.store.put('tasks',{...row,proposalIds:[p.id]})
  }
  app.workflows.conduct(read())
  await waitForGuideIdle(app)
  assert.equal(read().status,'revision_required')
  assert.equal(read().plan.digest,input.digest)
  assert.equal(read().guideAmendment,undefined)
})

for(const choice of ['second','none','cancel','stale'])test('desktop guide selection '+choice,async t=>{
  const {app,task,files,read,input,calls}=await guideSut(t)
  const selected=choice==='none'?[]:[files[1].path]
  let selections=0,confirmations=0
  const actions=operatorActions(app.command,{tr:(_,en)=>en,multi:(_,items)=>{
    selections++
    assert.deepEqual(items,files.map(file=>[file.path,file.path,file.sha256]))
    assert.deepEqual(items.map(item=>item[0]),['docs/HOW_TO_USE.md','docs/OTHER.md'])
    return selected
  },confirm:async(_,packet)=>{
    confirmations++
    assert.equal(packet.plan.digest,input.digest)
    assert.equal(packet.plan.guideOffer.provider,'codex')
    assert.deepEqual(packet.selectedGuides,selected)
    if(choice==='stale'){
      const current=read()
      const {digest:recorded,...body}=current.plan
      assert.equal(recorded,input.digest)
      body.summary='Revised fixture plan'
      app.store.put('tasks',{...current,plan:{...body,digest:digest(body)}})
    }
    return choice!=='cancel'
  }})
  const decide=()=>actions.manage(task.projectId,task.id)
  if(choice==='stale')await assert.rejects(decide(),/Activity changed/)
  else await decide()
  assert.equal(selections,1)
  assert.equal(confirmations,1)
  const current=read()
  if(choice==='cancel' || choice==='stale'){
    assert.equal(current.status,'awaiting_plan_approval')
    assert.equal(current.plan.approval,undefined)
    if(choice==='stale')assert.notEqual(current.plan.digest,input.digest)
    else assert.equal(current.plan.digest,input.digest)
  }else{
    const {approval}=current.plan
    assert.equal(approval.digest,input.digest)
    assert.equal(approval.conduct,'automatic')
    if(choice==='none')assert.equal(approval.guideConsent,undefined)
    else{
      const consent=approval.guideConsent
      assert.deepEqual(consent.files,[files[1]])
      assert.equal(consent.taskId,task.id)
      assert.equal(consent.planDigest,input.digest)
      assert.equal(consent.baseline,task.baseline)
      assert.equal(consent.instructionDigest,task.plan.instructionDigest)
      assert.equal(consent.provider,'codex')
      assert.equal(consent.source,'local_operator')
      assert.equal(consent.grant,null)
    }
  }
  assert.equal(calls.length,0)
})

test('desktop confirms the current plan and extension and requires a reason',async t=>{
  const {app,input,hold,read}=await guideSut(t)
  await app.command('task.approve-plan',{...input,guideSelection:undefined})
  const row=hold()
  let note=' '
  const actions=operatorActions(app.command,{tr:(_,en)=>en,entry:()=>note,confirm:async(label,packet)=>{
    assert.equal(packet.preview.currentPlan.digest,input.digest)
    assert.equal(packet.preview.scope.added.length,1)
    return true
  }})
  await assert.rejects(actions.manage(row.projectId,row.id),/reason/)
  assert.equal(read().status,'revision_required')
  note='Reviewed the added guide'
  await actions.manage(row.projectId,row.id)
  assert.equal(read().plan.approval.actor,'local_operator')
})

test('trusted mobile forms bind the complete amendment and require final approval',async t=>{
  const {app,input,hold}=await guideSut(t)
  await app.command('task.approve-plan',{...input,guideSelection:undefined})
  const row=hold()
  const preview=await app.command('task.scope-preview',{taskId:row.id})
  const packet={projectId:row.projectId,details:{id:row.id,stage:row.stage,status:row.status,interactive:'scope',operatorDigest:digest(row),preview}}
  let authorize=false
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({message})=>{
    assert.match(message,/HOW_TO_USE/)
    return {action:'accept',content:{authorize,note:'Reviewed'}}
  }})
  forms.set(row.projectId,true)
  const run=()=>forms.confirm('Review',packet,new AbortController().signal,(_,en)=>en,'factory_decision')
  await assert.rejects(run())
  assert.equal(forms.status(row.projectId).cancelled,undefined)
  authorize='Cancel'
  await assert.rejects(run())
  assert.equal(forms.status(row.projectId).cancelled.tool,'factory_decision')
  assert.equal(forms.status(row.projectId).reopen,undefined)
  assert.equal(await forms.expiredFor(row.projectId,row,()=>assert.fail()),false)
  authorize=true
  packet.legacyForm=true
  assert.deepEqual(await run(),{note:'Reviewed'})
  delete packet.legacyForm
  assert(!forms.status(row.projectId).cancelled)
  authorize='true'
  await assert.rejects(run())
  authorize='Confirm'
  assert.deepEqual(await run(),{note:'Reviewed'})
  preview.scope.added.push('extra.md')
  await assert.rejects(run())
  preview.scope.added.pop()
  forms.set(row.projectId,false)
  await assert.rejects(run())
})

async function batchSut(t,origin=false){
  const {app,task,project}=makeSut(t,[],async()=>({status:'ready'}))
  await app.command('task.validation-check',{id:task.id})
  if(origin){
    const {createClient}=await import('../factory/client-setup.mjs')
    const client=createClient(app.store.root,'manual')
    writeFileSync(join(app.store.root,'clients',client,'projects.json'),JSON.stringify([project.id]))
    app.workflows.concurrency=0
    await dispatch({client,scope:()=>[project.id],command:(...args)=>app.command(...args),ui:{tr:(_,en)=>en,confirm:()=>true}},
      'factory_decision',{id:task.id,projectId:project.id})
  }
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
  let answer={authorize:'Confirmar',decision:'approve',note:'Read both',all:false,pick1:true}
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

for(const implicit of [true,false])test('mobile release MCP triage rechecks the displayed digest, implicit '+implicit,async t=>{
  const {task}=await batchSut(t)
  const client='engineer-factory-0123456789abcdef'
  const {id,projectId}=task
  const findings=[{id:'first',rootCauseKey:'root',severity:'required',title:'Fixture',disposition:'must_fix_in_scope',repairPaths:['file.txt']}]
  Object.assign(task,{status:'awaiting_findings_decision',stage:'simplify',results:[{stage:'simplify',result:{findings}}],
    subscriptionStartDigest:'start',subscriptionGrantDigest:digest([client,projectId])})
  let stale=false,confirmed=false,writes=0
  const command=async(name,input)=>{
    if(name==='factory.activities')return [task]
    if(name==='factory.capabilities')return {version:(await import('../package.json',{with:{type:'json'}})).default.version,administrativeRevision:1}
    if(name==='task.inspect')return {task,operatorDigest:stale && confirmed?'changed':digest(task),budget:{}}
    assert.equal(name,'findings.select')
    assert.equal(input.decision,implicit?'remediate':'accept')
    assert.equal(input.note,'Evidence reviewed')
    assert.equal(input.operatorDigest,digest(task))
    assert(confirmed)
    writes++
  }
  const ui={tr:x=>x,show:()=>{},confirm:async(_,packet)=>{assert.equal(packet.details.interactive,'triage');confirmed=true;return {note:'Evidence reviewed'}}}
  const run=()=>dispatch({client,scope:()=>[projectId],command,ui},'factory_decision',
    {projectId,id,...(!implicit && {operation:'triage',ids:['first'],disposition:'accept'})})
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
    return {action:'accept',content:{authorize:'Confirmar',decision:'defer',note:'Inspect later',all:true}}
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

for(const shared of [true,false])for(const action of (shared?['approve','reject','defer']:['reject','defer']))test('mobile release proposal '+action+' shared '+shared,async t=>{
  const {app,task,proposals}=await batchSut(t,shared)
  const {createClient}=await import('../factory/client-setup.mjs')
  const client=createClient(app.store.root,'manual')
  const {projectId,id}=task
  writeFileSync(join(app.store.root,'clients',client,'projects.json'),JSON.stringify([projectId]))
  const preview=await app.command('factory.mobile-preview',{client,selected:[projectId]})
  await app.command('factory.mobile-apply',{client,selected:[projectId],digest:preview.digest,confirm:true})
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({requestedSchema})=>{
    if(requestedSchema.properties.next)return {action:'accept',content:{next:true}}
    assert.deepEqual(requestedSchema.properties.authorize.enum,['Cancel','Confirm'])
    assert(requestedSchema.properties.note.default)
    assert(!requestedSchema.required.includes('note'))
    return {action:'accept',content:{authorize:'Confirm',decision:action,all:true}}
  }})
  forms.sync(projectId,await app.command('factory.mobile-preview',{client}))
  const authorization=forms.authorization(client,projectId)
  app.workflows.pump=()=>{}
  const ui={mobile:forms,tr:(_,en)=>en,confirm:(label,packet)=>forms.confirm(label,packet,new AbortController().signal,(_,en)=>en,'factory_decision')}
  const command=(name,input)=>app.command(name,name==='proposal.decide'?{...input,mobileDecision:authorization}:input)
  const run=manageHere=>dispatch({client,scope:()=>[projectId],command,ui},'factory_decision',{projectId,id,manageHere,operation:'all'})
  if(!shared){
    assert.equal((await run(false)).acted,true)
    assert(proposals.every(p=>app.store.get('proposals',p.id).status==={reject:'rejected',defer:'deferred'}[action]))
    return
  }
  await assert.rejects(run(false))
  const original=forms.status
  forms.status=key=>({...original(key),persistent:false})
  await assert.rejects(run(true))
  forms.status=original
  assert.equal((await run(true)).acted,true)
  assert.equal(app.store.events(id).filter(e=>e.type==='shared_decision_requested').length,1)
  assert.ok(task.subscriptionGrantDigest)
  assert.notEqual(task.subscriptionGrantDigest,digest([client,projectId]))
  assert.equal(app.store.get('tasks',id).subscriptionGrantDigest,task.subscriptionGrantDigest)
  assert(proposals.every(p=>app.store.get('proposals',p.id).status==={approve:'applied',reject:'rejected',defer:'deferred'}[action]))
  if(action!=='defer')await assert.rejects(run(true))
})

for(const english of [true,false])test('mobile release plain plan accepts an editable reason '+english,async()=>{
  const tr=(pt,en)=>english?en:pt
  const projectId='fixture',plan={digest:digest('plan')}
  const packet={projectId,details:{id:'fixture',status:'awaiting_plan_approval',stage:'plan',plan,operatorDigest:digest(plan)}}
  let content,suggested
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async({requestedSchema})=>{
    suggested=requestedSchema.properties.note.default
    return {action:'accept',content}
  }})
  forms.set(projectId,true)
  const run=()=>forms.confirm('Review',packet,new AbortController().signal,tr,'factory_decision')
  content={authorize:tr('Confirmar','Confirm')}
  const result=await run()
  assert.ok(suggested)
  assert.equal(result.note,suggested)
  content.note='Custom reason'
  assert.equal((await run()).note,content.note)
  content.note=' '
  await assert.rejects(run())
  content={authorize:tr('Cancelar','Cancel')}
  await assert.rejects(run())
})
