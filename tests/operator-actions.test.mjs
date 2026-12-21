import {PullRequests} from '../src/pull-requests.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {Closed} from '../factory/local-dialog.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,symlinkSync,unlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {git,digest,workspaceDigest} from '../src/files.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {Store} from '../src/store.mjs'
import {resolveActivityLimits} from '../src/activity-summary.mjs'
import {makeSut} from './parity-fixture.mjs'

import {LocalIntegrations} from '../src/local-integrations.mjs'

function makeOperator(t,providerDialog,onProbe,path='file.txt') {
  const impact = {status:'not_applicable',reason:'No affected contract',paths:[],targets:[],evidence:['file.txt']}
  const output = extra=>({summary:'Fixture',paths:[path],questions:[],proposals:[],findings:[],validationGaps:[],
    documentation:{openApi:impact,other:impact},...extra})
  const change = {title:'Update fixture',reason:'Approved content',changes:[{path,content:'after'}]}
  const understanding = {objective:'Replace content',changes:'Updated file.txt',decisions:'Only file.txt',flow:'Read file.txt',
    troubleshooting:'Compare file.txt',validation:'Fixture only',risks:'Production unverified',questions:'What changed in file.txt?'}
  const probes=[]
  const sut=makeSut(t,[output(),output({proposals:[change]}),output(),output(),output(),output(),output({understanding})],
    async provider=>{
      probes.push(provider)
      const observed=onProbe && await onProbe(provider)
      return observed ?? {status:'ready',...(providerDialog && {version:'codex 1.0.0'})}
    },providerDialog)
  sut.app.workflows.finalCodexIdentity=()=>digest('synthetic-client-1.0.0')
  const instructionsRoot=join(sut.root,'external')
  mkdirSync(instructionsRoot)
  writeFileSync(join(instructionsRoot,'AGENTS.md'),'External fixture instructions')
  for (const name of ['repo-simplify','repo-delivery-understanding']) {
    const dir=join(instructionsRoot,'skills',name)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Fixture '+name)
  }
  sut.app.projects.save({...sut.project,instructionsRoot,instructionPaths:['AGENTS.md','skills']})
  const entries=['Update the fixture','develop','feature/DEMO-1']
  const choices=['mixed','gemini','claude','codex','gemini','gemini']
  const received=[]
  const ui={
    entry:()=>entries.shift() || 'Verified locally',
    tr:(_,en)=>en,
    choose:(_,items)=>choices.shift() || (items.some(([key])=>key==='approve')?'approve':items[0][0]),
    confirm:(label,packet)=>{received.push({label,packet});return true},
    info:message=>assert.fail(message),
  }
  const operator=()=>operatorActions((name,input)=>sut.app.command(name,input),ui)
  const projectId=sut.project.id
  const task=id=>sut.app.store.get('tasks',id)
  async function settled(id,status) {
    for (let n=0;n<250;n++) {
      const row=task(id)
      if(!['queued','running'].includes(row.status) && !sut.app.workflows.active.has(id)) {
        assert.equal(row.status,status,row.error || row.status+' at '+row.stage)
        return row
      }
      await delay(20)
    }
    assert.fail('Activity did not settle.')
  }
  return {...sut,instructionsRoot,entries,choices,probes,ui,received,projectId,task,settled,operator}
}

test('external validation after handoff offers a digest-bound correction budget without reopening the review',async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui}=sut
  const {id}=await operator().create(projectId,'feature',{selection:{provider:'gemini'},goal:'Update fixture',
    revision:'develop',workspaceBranch:'feature/DEMO-3',conduct:'assisted',maxRemediationRounds:1,maxCallsPerProvider:12,tokens:'unlimited'})
  await settled(id,'awaiting_plan_approval')
  await operator().manage(projectId,id)
  const done=await settled(id,'ready_for_manual_review')
  assert.equal(done.stage,'done')
  done.remediationRounds=1
  done.tokens=12000000
  app.store.put('tasks',done)
  const inspect=()=>app.command('task.inspect',{id})
  const reviewed=await inspect()
  assert.ok(reviewed.reviewStatus)
  await app.command('validation.failure',{taskId:id,digest:done.baseline,reference:'ci/fixture-1',
    failures:[{title:'Contract failed',recommendation:'Correct fixture',paths:['file.txt']}]})
  const before=await inspect()
  assert.equal(before.task.status,'awaiting_findings_decision')
  assert.equal(before.task.stage,'done')
  assert.deepEqual(before.reviewStatus,reviewed.reviewStatus)
  const expected=['remediate','simplify','documentation-check','quality','review','understanding']
  assert.deepEqual(before.budget.remediationEstimate.stages,expected)
  assert.deepEqual(before.budget.projection.rows.map(row=>row.stage),expected)
  assert.equal(before.budget.projection.minimumAttempts,done.attempts+expected.length)
  assert.equal(before.budget.projection.risks.rounds,true)
  assert.equal(before.budget.projection.risks.tokens,false)
  assert.equal(before.budget.projection.warning,true)
  assert.equal(before.usage.warningMilestone,0)
  assert.equal(before.task.limits.tokens,'unlimited')
  const calls=sut.calls.length
  const stored=sut.task(id)
  let packet
  ui.confirm=(_,value)=>{packet=value;return false}
  await operator().manage(projectId,id)
  assert.equal(packet.budgetDigest,before.budget.digest)
  assert.equal(packet.limits.maxRemediationRounds,2)
  assert.equal(packet.limits.maxAttempts,Math.max(done.limits.maxAttempts,done.attempts+expected.length))
  assert.deepEqual(sut.task(id),stored)
  await assert.rejects(app.command('task.budget',{taskId:id,digest:reviewed.budget.digest,limits:packet.limits,note:'Expired selection'}),/Budget changed/)
  assert.deepEqual(sut.task(id),stored)
  ui.confirm=(_,value)=>{assert.equal(value.budgetDigest,packet.budgetDigest);return true}
  await operator().manage(projectId,id)
  const after=await inspect()
  assert.deepEqual(after.task.limits,{...stored.limits,...packet.limits})
  assert.equal(after.task.budgetDecisions.at(-1).digest,packet.budgetDigest)
  assert.equal(after.task.remediationRounds,1)
  assert.equal(after.task.status,'awaiting_findings_decision')
  assert.equal(after.task.stage,'done')
  assert.deepEqual(after.reviewStatus,reviewed.reviewStatus)
  assert.deepEqual(after.task.results,stored.results)
  assert.equal(sut.calls.length,calls)
})

test('delegated Markdown at the round cap reserves the manual route and selects it only on a later decision',async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui}=sut
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const {digest:previous,approval,...plan}=task.plan
  plan.paths=['README.md','file.txt']
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{digest:key,note:'Approve Markdown as implementation'}}
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',documentation:'claude',openapi:'openai-compatible'}}
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),status:'awaiting_findings_decision',
    autoConduct:true,delegateProposals:true,documentation:structuredClone(plan.documentation),remediationRounds:1})
  Object.assign(task.limits,{maxRemediationRounds:1,maxAttempts:task.attempts+1,maxCallsPerProvider:1})
  const finding={id:'manual',rootCauseKey:'manual',title:'Correct the approved Markdown',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:['README.md'],evidence:['README.md']}
  task.results.push({stage:'quality',baseline:task.baseline,result:{summary:'Required correction',questions:[],validationGaps:[],findings:[finding]}})
  app.store.put('tasks',task)
  const before=sut.task(id)
  let packet
  ui.confirm=(_,value)=>{packet=value;return false}
  await operator().manage(projectId,id)
  assert.equal(packet.projection.rows[0].stage,'remediate')
  assert.equal(packet.projection.rows[0].provider,'gemini')
  assert.equal(packet.projection.calls.claude,undefined)
  assert.equal(packet.limits.maxCallsPerProvider,Math.max(1,...Object.entries(packet.projection.calls).map(([provider,count])=>(packet.projection.used[provider]||0)+count)))
  assert.deepEqual(sut.task(id),before)
  await assert.rejects(app.command('task.budget',{taskId:id,digest:packet.budgetDigest,limits:{...packet.limits,maxAttempts:51},note:'Invalid increase'}),/supported bounds/)
  assert.deepEqual(sut.task(id),before)
  ui.confirm=()=>true
  await operator().manage(projectId,id)
  const increased=await app.command('task.inspect',{id})
  assert.equal(increased.task.status,'awaiting_findings_decision')
  assert.equal(increased.task.remediationRounds,1)
  assert.deepEqual(increased.budget.projection.rows,packet.projection.rows)
  await assert.rejects(app.command('task.budget',{taskId:id,digest:packet.budgetDigest,limits:packet.limits,note:'Replay increase'}),/Budget changed/)
  const commands=[]
  const manage=()=>operatorActions((name,input)=>{commands.push({name,input});return app.command(name,input)},ui).manage(projectId,id)
  const stored=sut.task(id)
  ui.confirm=(_,value)=>{
    assert.deepEqual(value.projection,increased.budget.projection)
    assert.deepEqual(value.required.map(item=>item.id),['manual'])
    return false
  }
  assert.equal(await manage(),undefined)
  assert.deepEqual(commands.map(item=>item.name),['task.inspect'])
  assert.deepEqual(sut.task(id),stored)
  commands.length=0
  ui.confirm=(_,value)=>{assert.deepEqual(value.projection,increased.budget.projection);return true}
  assert.equal(await manage(),id)
  assert.deepEqual(commands.map(item=>item.name),['task.inspect','task.inspect','findings.select'])
  assert.deepEqual(commands.at(-1).input,{taskId:id,operatorTaskId:id,projectId,operatorDigest:increased.operatorDigest,ids:['manual'],decision:'remediate',note:'Operator selected required in-plan findings.'})
  const selected=await app.command('task.inspect',{id})
  assert.equal(selected.task.status,'queued')
  assert.equal(selected.task.stage,'remediate')
  assert.equal(selected.task.remediationRounds,2)
  assert.equal(selected.task.findingBatches,undefined)
  assert.deepEqual(selected.task.selectedFindings.map(item=>item.id),['manual'])
  assert.deepEqual(selected.budget.projection.rows,packet.projection.rows)
  assert.equal(sut.calls.length,1)
})

test('partial triage invalidates an open capacity confirmation and reserves the remaining manual route',async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui}=sut
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const {digest:prior,approval,...plan}=task.plan
  plan.paths=['README.md','api.yaml']
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{digest:key,note:'Approve implementation paths'}}
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',openapi:'claude',documentation:'openai-compatible'}}
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),status:'awaiting_findings_decision',
    attempts:5,remediationRounds:0,autoConduct:false,delegateProposals:false,documentation:structuredClone(plan.documentation)})
  Object.assign(task.limits,{maxRemediationRounds:0,maxAttempts:10,maxCallsPerProvider:1})
  const findings=plan.paths.map((path,index)=>({id:index?'api':'guide',rootCauseKey:path,title:'Correct '+path,
    severity:'required',disposition:'must_fix_in_scope',remediationSkill:index?'repo-openapi-docs':'repo-execute',repairPaths:[path],evidence:[path]}))
  task.results.push({stage:'quality',baseline:task.baseline,result:{summary:'Required corrections',questions:[],validationGaps:[],findings}})
  app.store.put('tasks',task)
  const commands=[],shown=[]
  const manage=()=>operatorActions((name,input)=>{commands.push({name,input});return app.command(name,input)},ui).manage(projectId,id)
  ui.show=packet=>shown.push(packet)
  ui.confirm=async(_,packet)=>{
    assert.equal(packet.projection.rows[0].stage,'openapi')
    await app.command('findings.select',{taskId:id,ids:['api'],decision:'false_positive',note:'Schema already matches'})
    return true
  }
  assert.equal(await manage(),undefined)
  assert.match(shown[0].action,/activity changed/i)
  assert.deepEqual(commands.map(item=>item.name),['task.inspect','task.inspect'])
  const triaged=sut.task(id)
  assert.deepEqual(triaged.limits,task.limits)
  assert.equal(triaged.findingDecisions.at(-1).decision,'false_positive')
  let packet
  ui.confirm=(_,value)=>{packet=value;return false}
  await manage()
  assert.deepEqual(sut.task(id),triaged)
  assert.equal(packet.projection.rows[0].stage,'remediate')
  assert.equal(packet.projection.rows[0].provider,'gemini')
  assert.equal(packet.projection.calls.claude,undefined)
  assert.equal(packet.limits.maxAttempts,11)
  assert.equal(packet.limits.maxRemediationRounds,1)
  ui.confirm=(_,value)=>{assert.equal(value.budgetDigest,packet.budgetDigest);return true}
  assert.equal(await manage(),id)
  const increased=sut.task(id)
  assert.equal(increased.limits.maxAttempts,11)
  assert.equal(increased.remediationRounds,0)
  assert.equal(increased.status,'awaiting_findings_decision')
  assert.deepEqual(increased.findingDecisions,triaged.findingDecisions)
  assert.deepEqual(increased.plan,triaged.plan)
  assert.equal(commands.filter(item=>item.name==='task.budget').length,1)
  assert.equal(commands.some(item=>item.name==='findings.select'),false)
  ui.confirm=(_,value)=>{assert.deepEqual(value.required.map(item=>item.id),['guide']);return false}
  await manage()
  assert.deepEqual(sut.task(id),increased)
  ui.confirm=(_,value)=>{assert.deepEqual(value.projection.rows,packet.projection.rows);return true}
  assert.equal(await manage(),id)
  assert.deepEqual(commands.at(-1).input.ids,['guide'])
  assert.equal(commands.at(-1).name,'findings.select')
  assert.equal(commands.some(item=>item.name.startsWith('findings.scope-')),false)
  const selected=sut.task(id)
  assert.equal(selected.stage,'remediate')
  assert.equal(selected.remediationRounds,1)
  assert.deepEqual(selected.selectedFindings.map(item=>item.id),['guide'])
  assert.deepEqual(selected.findingDecisions.slice(0,-1),triaged.findingDecisions)
  assert.deepEqual(selected.results,triaged.results)
  assert.equal(sut.calls.length,1)
})

for(const stage of ['quality','review','done'])test('external validation retains manual dashboard decisions at '+stage,async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui}=sut
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  const {digest:previous,approval,...plan}=task.plan
  plan.paths=['file.txt','guide.md']
  plan.documentation.other={status:'required',reason:'Fixture guide',paths:['guide.md'],targets:['Fixture'],evidence:['file.txt']}
  const key=digest(plan)
  Object.assign(task,{stage,stageIndex:stage==='done'?task.stages.length:task.stages.indexOf(stage),
    plan:{...plan,digest:key,approval:{digest:key,note:'Approve fixture ownership'}},
    status:'failed',autoConduct:true,delegateProposals:true,remediationRounds:0})
  task.limits.maxRemediationRounds=2
  app.store.put('tasks',task)
  const failed=await app.command('validation.failure',{taskId:id,digest:task.baseline,reference:'ci/external',
    failures:[{title:'External failure',recommendation:'Correct approved files',paths:plan.paths}]})
  const commands=[],shown=[]
  ui.show=value=>shown.push(value)
  ui.confirm=()=>assert.fail('External evidence requires manual triage')
  const actions=operatorActions((name,input)=>{commands.push(name);return app.command(name,input)},ui)
  assert.equal(await actions.manage(projectId,id),undefined)
  assert.deepEqual(commands,['task.inspect'])
  assert.equal(shown.length,1)
  assert.match(shown[0].action,/pending action.*dashboard/i)
  assert.doesNotMatch(shown[0].action,/correction scope/i)
  assert.deepEqual(shown[0].projection.rows.slice(0,2).map(row=>row.stage),['remediate','documentation'])
  assert.deepEqual(sut.task(id),failed)
})

test('an unheld OpenAPI promotion reserves capacity separately and opens the scope dashboard',async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui,instructionsRoot}=sut
  const skill=join(instructionsRoot,'skills','repo-openapi-docs')
  mkdirSync(skill,{recursive:true})
  writeFileSync(join(skill,'SKILL.md'),'Fixture OpenAPI procedure')
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const {digest:prior,approval,...plan}=task.plan
  plan.paths=['file.txt','api.yaml']
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{digest:key,note:'Approve implementation paths'}}
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',openapi:'claude'}}
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),status:'awaiting_findings_decision',
    autoConduct:true,delegateProposals:true,documentation:structuredClone(plan.documentation),remediationRounds:1})
  Object.assign(task.limits,{maxRemediationRounds:1,maxAttempts:task.attempts+1,maxCallsPerProvider:1})
  const finding={id:'api',rootCauseKey:'api',title:'Correct API schema',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-openapi-docs',repairPaths:['api.yaml'],evidence:['api.yaml']}
  task.results.push({stage:'quality',baseline:task.baseline,result:{summary:'Required correction',questions:[],validationGaps:[],findings:[finding]}})
  app.store.put('tasks',task)
  const before=sut.task(id)
  assert.equal(before.automaticHoldContext,undefined)
  const commands=[],shown=[]
  const manage=()=>operatorActions((name,input)=>{commands.push(name);return app.command(name,input)},ui).manage(projectId,id)
  ui.show=value=>shown.push(value)
  let packet
  ui.confirm=(_,value)=>{packet=value;return false}
  await manage()
  assert.equal(packet.projection.rows[0].stage,'openapi')
  assert.equal(packet.projection.rows[0].provider,'claude')
  assert.equal(packet.projection.calls.gemini,undefined)
  assert.equal(packet.limits.maxRemediationRounds,2)
  assert.deepEqual(sut.task(id),before)
  assert.deepEqual(commands,['task.inspect'])
  commands.length=0
  ui.confirm=(_,value)=>{assert.equal(value.budgetDigest,packet.budgetDigest);return true}
  assert.equal(await manage(),id)
  assert.deepEqual(commands,['task.inspect','task.inspect','task.budget'])
  const increased=sut.task(id)
  assert.equal(increased.limits.maxRemediationRounds,2)
  assert.equal(increased.remediationRounds,1)
  assert.equal(increased.status,'awaiting_findings_decision')
  assert.deepEqual(increased.plan,before.plan)
  assert.equal(increased.automaticHoldContext,undefined)
  commands.length=0
  ui.confirm=()=>assert.fail('An ownership change requires a scope preview')
  assert.equal(await manage(),undefined)
  assert.deepEqual(commands,['task.inspect'])
  assert.equal(shown.length,1)
  assert.match(shown[0].action,/correction scope.*dashboard/i)
  assert.deepEqual(shown[0].projection.rows,packet.projection.rows)
  assert.deepEqual(sut.task(id),increased)
  assert.equal(sut.calls.length,1)
})

for(const mode of ['held','reserved','additional','changed'])test('operator preserves the scope decision for '+mode+' Markdown',async t=>{
  const sut=makeOperator(t)
  const {app,projectId,operator,settled,ui}=sut
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const {digest:prior,approval,...plan}=task.plan
  plan.paths=mode==='additional'?['file.txt']:['file.txt','README.md']
  if(mode==='reserved')plan.documentation.other={status:'required',reason:'Document the fixture',paths:['README.md'],targets:['Fixture'],evidence:['file.txt']}
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{digest:key,note:'Approve fixture ownership'}}
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',documentation:'claude'}}
  const stage=mode==='reserved'?'review':'quality'
  const delegated=mode==='held'||mode==='changed'
  Object.assign(task,{stage,stageIndex:task.stages.indexOf(stage),status:'awaiting_findings_decision',
    autoConduct:delegated,delegateProposals:delegated,documentation:structuredClone(plan.documentation),remediationRounds:0})
  task.limits.maxRemediationRounds=2
  const finding={id:'guide',rootCauseKey:'guide',title:'Correct the guide',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:['README.md'],evidence:['README.md']}
  task.results.push({stage,baseline:task.baseline,result:{summary:'Required correction',questions:[],validationGaps:[],findings:[finding]}})
  app.store.put('tasks',task)
  if(mode==='held')app.workflows.conduct(task)
  const before=sut.task(id)
  const commands=[],shown=[],confirmed=[]
  ui.show=value=>shown.push(value)
  ui.confirm=async(_,packet)=>{
    confirmed.push(packet)
    assert.equal(mode,'changed')
    assert.equal(packet.projection.rows[0].stage,'remediate')
    assert.equal(packet.projection.rows[0].provider,'gemini')
    await Promise.resolve()
    app.workflows.conduct(sut.task(id))
    assert.equal(sut.task(id).automaticHoldContext.kind,'finding_scope')
    return true
  }
  const manage=()=>operatorActions((name,input)=>{commands.push(name);return app.command(name,input)},ui).manage(projectId,id)
  assert.equal(await manage(),undefined)
  if(mode==='changed'){
    assert.equal(confirmed.length,1)
    assert.deepEqual(commands,['task.inspect','task.inspect'])
    assert.match(shown[0].action,/activity changed/i)
    commands.length=0
    assert.equal(await manage(),undefined)
    assert.equal(confirmed.length,1)
  }else{
    assert.deepEqual(confirmed,[])
    assert.deepEqual(sut.task(id),before)
  }
  assert.deepEqual(commands,['task.inspect'])
  const scope=shown.at(-1)
  assert.match(scope.action,/correction scope.*dashboard/i)
  assert.equal(scope.projection.rows[0].stage,'documentation')
  assert.equal(scope.projection.rows[0].provider,'claude')
  const current=sut.task(id)
  if(delegated){
    assert.equal(current.automaticHoldContext.kind,'finding_scope')
    assert.equal(scope.hold,current.automaticHold)
    const preview=await app.command('findings.scope-preview',{taskId:id,ids:['guide']})
    assert.equal(preview.digest,current.automaticHoldContext.digest)
  }
  assert.equal(current.status,'awaiting_findings_decision')
  assert.equal(current.remediationRounds,0)
  assert.equal(current.plan.digest,key)
  assert.deepEqual(current.plan.approval,before.plan.approval)
  assert.equal(current.findingBatches,undefined)
  assert.equal(sut.calls.length,1)
})

for(const stage of ['quality','simplify','understanding'])test(stage+' correction budget requires explicit confirmation and preserves the paused decision',async t=>{
  const sut=makeOperator(t)
  const {projectId,operator,settled,ui,app}=sut
  const id=await operator().create(projectId,'feature')
  const task=await settled(id,'awaiting_plan_approval')
  task.plan.approval={digest:task.plan.digest,note:'Approved fixture plan'}
  task.status='awaiting_findings_decision'
  task.stage=stage
  task.stageIndex=task.stages.indexOf(stage)
  task.attempts=task.limits.maxAttempts-1
  task.remediationRounds=task.limits.maxRemediationRounds
  task.results.push({stage,baseline:task.baseline,result:{summary:'Required correction',questions:[],validationGaps:[],findings:[{id:'fixture',title:'Correct fixture',severity:'required',disposition:'must_fix_in_scope',repairPaths:['file.txt'],evidence:['file.txt']}]}})
  app.store.put('tasks',task)
  const before=structuredClone(app.store.get('tasks',id))
  let decision
  ui.confirm=(_,packet)=>{decision=packet;return false}
  await operator().manage(projectId,id)
  assert.ok(decision.projection.risks.rounds)
  assert.equal(decision.limits.maxAttempts,Math.max(task.limits.maxAttempts,decision.projection.projectedAttempts))
  assert.deepEqual(app.store.get('tasks',id),before)
  assert.equal(decision.limits.maxRemediationRounds,task.remediationRounds+1)
  assert.equal(decision.projection.rows[0].stage,'remediate')
  assert.ok(decision.projection.rows.some(row=>row.stage==='understanding'))
  const {budget}=await app.command('task.inspect',{id})
  await assert.rejects(app.command('task.budget',{taskId:id,digest:'stale',limits:decision.limits,note:'Stale approval'}),/Budget changed/)
  assert.deepEqual(app.store.get('tasks',id),before)
  ui.confirm=(_,packet)=>{assert.deepEqual(packet.limits,decision.limits);return true}
  await operator().manage(projectId,id)
  const updated=sut.task(id)
  assert.deepEqual(updated.limits,{...before.limits,...decision.limits})
  assert.equal(updated.budgetDecisions.at(-1).digest,budget.digest)
  assert.equal(updated.status,'awaiting_findings_decision')
  assert.equal(updated.stage,stage)
  assert.equal(updated.remediationRounds,before.remediationRounds)
  assert.equal(updated.plan.digest,before.plan.digest)
  assert.equal(sut.calls.length,1)
})

for(const tracker of ['jira','linear'])test(tracker+' waits for separate plan and file decisions and stops at human review',async t=>{
  const sut=makeOperator(t)
  const {projectId,settled,received,operator}=sut
  const url=tracker==='jira'?'https://example.atlassian.net/browse/DEMO-1':'https://linear.app/team/issue/DEMO-1/fixture'
  sut.entries.splice(1,2,url,'develop')
  if(tracker==='jira'){
    sut.app.store.put('connectors',{id:'fixture',kind:'jira',jiraSite:{url:'https://example.atlassian.net'}})
    sut.app.connectors.resolve=async()=>({url,provider:'jira',title:'Synthetic request',body:'Update the fixture'})
  }else{
    const connector=sut.app.connectors.save({kind:'linear'})
    sut.app.connectors.connect=async()=>({status:'connected',tools:[{name:'get_issue',inputSchema:{properties:{id:{type:'string'}},required:['id']}}]})
    sut.app.connectors.read=async(key,input)=>{
      assert.equal(key,connector.id)
      assert.deepEqual(input,{url,tool:'get_issue',arguments:{id:url}})
      return {url,provider:'linear',result:{structuredContent:{data:{identifier:'DEMO-1',title:'Synthetic request'}}}}
    }
  }
  const id=await operator().create(projectId,'issue')
  const planned=await settled(id,'awaiting_plan_approval')
  assert.equal(planned.lintBeforeReview,true)
  assert.equal(planned.branch,'feature/DEMO-1')
  assert.deepEqual(new Set(sut.probes),new Set(['claude','codex','gemini']))
  assert.equal(received[1].packet.base.headSha,planned.baseSha)
  assert.deepEqual(received[2].packet.selection.stages.map(s=>s.stage),planned.stages)
  await assert.rejects(operator().manage('wrong',id),/scope/)
  await operator().manage(projectId,id)
  const pending=await settled(id,'awaiting_changes_approval')
  assert.equal(received.at(-1).packet.plan.digest,planned.plan.digest)
  const forecast=received.at(-1).packet.projection
  assert.deepEqual(forecast.rows.map(row=>row.stage),planned.stages.slice(planned.stageIndex+1))
  assert.equal(forecast.projectedAttempts,planned.attempts+forecast.rows.length)
  assert.ok(forecast.tokens.unknownStages>0)
  assert.deepEqual(pending.limits,planned.limits)
  assert.equal(readFileSync(join(pending.cwd,'file.txt'),'utf8'),'before')
  await operator().manage(projectId,id)
  const done=await settled(id,'ready_for_manual_review')
  assert.equal(received.at(-1).packet.proposal.changes[0].after,'after')
  assert.equal(readFileSync(join(pending.cwd,'file.txt'),'utf8'),'after')
  assert.equal(readFileSync(join(sut.repository,'file.txt'),'utf8'),'before')
  assert.deepEqual(done.results.map(row=>row.stage),planned.stages)
  assert.equal(sut.app.store.list('publications').length,0)
  const count=sut.calls.length
  const replay=await sut.app.command('task.replay',{id})
  assert.deepEqual(replay.issues,[])
  assert.deepEqual(replay.applied,done.proposalIds)
  assert.equal(replay.state.approvedPlan,planned.plan.digest)
  assert.equal(replay.next,'read_report')
  assert.equal(sut.calls.length,count)
  const receipt=sut.app.store.get('proposals',done.proposalIds[0])
  receipt.changes[0].after='different'
  sut.app.store.put('proposals',receipt)
  const mismatch=await sut.app.command('task.replay',{id})
  assert.deepEqual(mismatch.applied,[])
  assert.equal(mismatch.next,'inspect_records')
})

for(const route of ['direct','keep_together','split'])for(const mode of ['automatic','assisted','manual'])test('revised plans confirm the effective '+mode+' permissions exactly once after '+route,async t=>{
  const sut=makeOperator(t)
  const {app,operator,projectId,settled,received,ui}=sut
  if(route!=='direct'){
    const dir=join(sut.instructionsRoot,'skills','repo-feature-decompose')
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'SKILL.md'),'Read-only fixture decomposition')
  }
  const id=await operator().create(projectId,'feature')
  const initial=await settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const approved=await app.command('task.approve-plan',{id,digest:initial.plan.digest,note:'Approve initial scope'})
  const existing={...approved,status:'revision_required',requestedConduct:'automatic',autoConduct:mode==='automatic',
    assistedConduct:mode==='assisted',delegateProposals:mode!=='manual',delegateLintFixes:false}
  app.store.put('tasks',existing)
  await app.command('task.revise-plan',{taskId:id,digest:existing.plan.digest,note:'Review the corrected scope'})
  const revised=structuredClone(initial.results.at(-1).result)
  revised.summary='Revised fixture scope'
  const outputs=[revised]
  if(route!=='direct'){
    revised.splitAssessment={recommended:true,reason:'Assess independent fixture changes',evidence:['file.txt']}
    const slices=route==='split'?['first','second'].map(key=>({id:key,parentFeature:id,title:key,paths:['file.txt'],
      dependsOn:[],branch:'feature/'+key,startRef:'proposed',worktree:'proposed',prTarget:'develop',
      acceptanceCriteria:['Observable '+key],validation:['Fixture inspection'],edits:[]})):[]
    outputs.push({summary:'Fixture analysis',paths:['file.txt'],questions:[],findings:[],proposals:[],validationGaps:[],
      featureAnalysis:{decision:route,reason:'Fixture assessment',baseRole:'Shared fixture',evidence:['file.txt'],slices,
        waves:slices.map(item=>[item.id]),integrationOrder:slices.map(item=>item.id),risks:[],openQuestions:[]}})
  }
  t.mock.method(app.workflows.model,'run',async()=>({result:outputs.shift(),usage:{input_tokens:1,output_tokens:1}}))
  await app.workflows.perform(app.workflows.enqueue(id),new AbortController())
  if(route!=='direct'){
    const analysis=sut.task(id)
    assert.equal(analysis.stage,'feature-decompose')
    assert.equal(analysis.splitReturn,'plan')
    await app.workflows.perform(analysis,new AbortController())
    if(route==='split'){
      const split=sut.task(id)
      assert.equal(split.status,'awaiting_split_decision')
      const input={taskId:id,digest:digest(split.featureAnalysis),note:'Keep this fixture together'}
      await assert.rejects(app.command('split.keep',{...input,digest:'stale'}),/displayed split decision/)
      assert.equal(sut.task(id).plan.approval,undefined)
      await app.command('split.keep',input)
    }
  }
  const pending=sut.task(id)
  assert.equal(pending.status,'awaiting_plan_approval')
  assert.equal(pending.stage,route==='direct'?'plan':'feature-decompose')
  assert.equal(outputs.length,0)
  if(route!=='direct'){
    const confirm=ui.confirm
    ui.confirm=()=>false
    assert.equal(await operator().manage(projectId,id),undefined)
    assert.equal(sut.task(id).plan.approval,undefined)
    ui.confirm=()=>{
      app.store.put('tasks',{...pending,delegateLintFixes:true})
      return true
    }
    await assert.rejects(operator().manage(projectId,id),/Activity changed/)
    assert.equal(sut.task(id).plan.approval,undefined)
    ui.confirm=confirm
    const invalid=structuredClone(pending)
    if(route==='split')invalid.splitDecisions.at(-1).digest='stale'
    else invalid.featureAnalysis.openQuestions=['Unresolved fixture question']
    app.store.put('tasks',invalid)
    await assert.rejects(operator().manage(projectId,id),/current revised plan/)
    const inspected=await app.command('task.inspect',{id})
    await assert.rejects(app.command('task.approve-plan',{id,projectId,operatorTaskId:id,operatorDigest:inspected.operatorDigest,
      digest:invalid.plan.digest,note:'Reject an unverified return'}),/Delegated activity|current revised plan/)
    assert.equal(sut.task(id).plan.approval,undefined)
    app.store.put('tasks',pending)
  }
  assert.notEqual(pending.plan.digest,initial.plan.digest)
  const before=received.length
  assert.equal(await operator().manage(projectId,id),id)
  assert.equal(received.length,before+1)
  const {packet,label}=received.at(-1)
  assert.match(label,/revised plan/)
  assert.deepEqual(packet.plan,pending.plan)
  assert.deepEqual(packet.limits,pending.limits)
  assert.equal(packet.stages.length,pending.stages.length)
  assert.equal(packet.conduct,mode)
  assert.equal(packet.delegation.delegateLintFixes,false)
  const saved=sut.task(id)
  assert.equal(saved.plan.approval.digest,pending.plan.digest)
  assert.equal(saved.plan.approval.conduct,mode)
  assert.equal(saved.autoConduct,mode==='automatic')
  assert.equal(saved.delegateProposals,mode!=='manual')
  assert.equal(saved.delegateLintFixes,false)
  assert.equal(saved.stage,'execute')
  assert.equal(saved.status,'queued')
})

test('a delegated revised plan confirms each repeated custom step with its own model and provider',async t=>{
  const sut=makeOperator(t)
  const {app,operator,projectId,ui}=sut
  const id=await operator().create(projectId,'feature')
  const pending=await sut.settled(id,'awaiting_plan_approval')
  t.mock.method(app.workflows,'pump',()=>{})
  const previous={...pending.plan,approval:{digest:pending.plan.digest,note:'Original approval'}}
  const customSteps=pending.stages.map(stage=>({stage,label:stage}))
  customSteps.splice(2,0,
    {stage:'skill:verify',label:'Verify behavior',provider:'gemini',model:'gemini-2.5-pro'},
    {stage:'skill:verify',label:'Verify boundaries',provider:'claude',model:'claude-sonnet-4-5'})
  Object.assign(pending,{profile:'custom',customSteps,stages:customSteps.map(step=>step.stage),
    planRevisions:[{plan:previous,note:'Revise scope'}],autoConduct:true,delegateProposals:true})
  app.store.put('tasks',pending)
  const {modelPreview}=await app.command('task.inspect',{id})
  const expected=modelPreview.filter(item=>item.stage==='skill:verify')
  assert.deepEqual(expected.map(({stageIndex,label,provider,model})=>({stageIndex,label,provider,model})),[
    {stageIndex:2,label:'Verify behavior',provider:'gemini',model:'gemini-2.5-pro'},
    {stageIndex:3,label:'Verify boundaries',provider:'claude',model:'claude-sonnet-4-5'},
  ])
  const packets=[]
  let confirm=false
  ui.confirm=(label,packet)=>{
    assert.match(label,/revised plan/)
    packets.push(packet)
    assert.deepEqual(packet.stages.map(item=>item.stage),pending.stages)
    assert.deepEqual(packet.stages.slice(2,4),expected)
    assert.equal(packet.plan.digest,pending.plan.digest)
    return confirm
  }
  assert.equal(await operator().manage(projectId,id),undefined)
  assert.equal(packets.length,1)
  assert.equal(sut.task(id).plan.approval,undefined)
  assert.equal(sut.task(id).status,'awaiting_plan_approval')
  confirm=true
  assert.equal(await operator().manage(projectId,id),id)
  assert.equal(packets.length,2)
  const saved=sut.task(id)
  assert.equal(saved.plan.approval.digest,pending.plan.digest)
  assert.equal(saved.plan.approval.conduct,'automatic')
  assert.equal(saved.stage,'execute')
  assert.equal(saved.status,'queued')
})

test('a delegated revised plan rejects cancellation, changed scope and stale operator state',async t=>{
  const sut=makeOperator(t)
  const {app,operator,projectId,ui}=sut
  const id=await operator().create(projectId,'feature')
  const pending=await sut.settled(id,'awaiting_plan_approval')
  const previous={...pending.plan,approval:{digest:pending.plan.digest,note:'Original approval'}}
  Object.assign(pending,{planRevisions:[{plan:previous,note:'Revise scope'}],autoConduct:true,delegateProposals:true})
  app.store.put('tasks',pending)
  ui.confirm=()=>false
  assert.equal(await operator().manage(projectId,id),undefined)
  assert.equal(sut.task(id).plan.approval,undefined)
  ui.confirm=()=>{
    app.store.put('tasks',{...pending,autoConduct:false,delegateProposals:false})
    return true
  }
  await assert.rejects(operator().manage(projectId,id),/Activity changed/)
  const changed=structuredClone(pending)
  changed.plan.paths.push('unapproved.js')
  app.store.put('tasks',changed)
  await assert.rejects(operator().manage(projectId,id),/current revised plan/)
  const inspected=await app.command('task.inspect',{id})
  await assert.rejects(app.command('task.approve-plan',{id,projectId,operatorTaskId:id,operatorDigest:inspected.operatorDigest,
    digest:changed.plan.digest,note:'Confirm stale scope'}),/Plan contents changed/)
  app.store.put('tasks',pending)
  ui.confirm=()=>{writeFileSync(join(sut.instructionsRoot,'AGENTS.md'),'Changed requirements');return true}
  await assert.rejects(operator().manage(projectId,id),/Instructions changed/)
  assert.equal(sut.task(id).plan.approval,undefined)
})

test('local cancellation, stale state and changed instructions never confirm a new plan',async t=>{
  const sut=makeOperator(t)
  const {projectId,operator,ui}=sut
  const id=await operator().create(projectId,'feature')
  const plan=await sut.settled(id,'awaiting_plan_approval')
  ui.confirm=()=>false
  assert.equal(await operator().manage(projectId,id),undefined)
  assert.equal(sut.task(id).status,'awaiting_plan_approval')
  ui.confirm=()=>{
    sut.app.store.put('tasks',{...plan,goal:'Different selection'})
    return true
  }
  await assert.rejects(operator().manage(projectId,id),/Activity changed/)
  ui.confirm=()=>{
    writeFileSync(join(sut.instructionsRoot,'AGENTS.md'),'New requirements')
    return true
  }
  await assert.rejects(operator().manage(projectId,id),/Instructions changed/)
  assert.equal(sut.calls.length,1)
})

test('declining the confirmed base creates neither workspace nor model call',async t=>{
  const sut=makeOperator(t)
  sut.ui.confirm=()=>false
  await sut.operator().create(sut.projectId,'feature')
  assert.equal(sut.app.store.list('workspaces').length,1)
  assert.equal(sut.calls.length,0)
})

for(const chat of [false,true])test((chat?'MCP ':'Desktop ')+'GitHub fixture uses an isolated clone for both review stages and leaves the project untouched',async t=>{
  const output={summary:'Fixture review',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,root,project,repository}=makeSut(t,[output,output],async()=>({status:'ready'}))
  const url='https://github.com/example/fixture/pull/1'
  const directory=join(root,'pull')
  git(root,['clone','--no-hardlinks',repository,directory])
  const baseSha=git(directory,['rev-parse','HEAD'])
  writeFileSync(join(directory,'file.txt'),'pull head')
  git(directory,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','core.hooksPath=/dev/null','commit','-am','Head'])
  const headSha=git(directory,['rev-parse','HEAD'])
  app.connectors.resolve=async()=>({provider:'github',kind:'pull',url,title:'Synthetic PR',body:'Check file.txt https://fixture.atlassian.net/browse/DEMO-1'})
  const command=async(name,input)=>{
    if(name!=='git.prepare-imported-pr')return app.command(name,input)
    assert.equal(input.url,url)
    const snapshot={id:'snapshot',projectId:project.id,directory,sourceImportId:input.sourceImportId,pullUrl:url,
      baseSha,headSha,mergeBase:baseSha,baseBranch:'develop',headBranch:'feature'}
    return app.store.put('git-snapshots',{...snapshot,digest:digest(snapshot)})
  }
  const answers=['Review the fixture',url]
  const packets=[]
  const ui={tr:(_,en)=>en,entry:()=>answers.shift(),choose:()=>'gemini',confirm:(_,value)=>{packets.push(value);return true}}
  const before=git(repository,['worktree','list','--porcelain'])
  const id=chat?(await dispatch({command,scope:()=>[project.id],ui:{...ui,entry:()=>assert.fail('Unexpected prompt'),
    confirm:(_,packet)=>{packets.push(packet.details);return true}}},'factory_create',
    {projectId:project.id,kind:'pr',goal:answers[0],url,provider:'gemini',maxCallsPerProvider:2})).id:
    await operatorActions(command,ui).create(project.id,'pr')
  for(let n=0;n<200 && !app.isIdle();n++)await delay(25)
  const {task,reviewReport}=await app.command('task.inspect',{id})
  assert.equal(task.status,'completed',task.error)
  assert.equal(task.reviewProvenance.headSha,headSha)
  assert.equal(packets.at(-1).selection.comparisonBase,baseSha)
  assert.deepEqual(task.results.map(row=>row.stage),['quality','review'])
  assert.equal(reviewReport.complete,true)
  assert.notEqual(task.cwd,repository)
  assert.equal(git(task.cwd,['remote']),'')
  assert.equal(git(repository,['worktree','list','--porcelain']),before)
  assert.equal(git(repository,['status','--porcelain']),'')
  assert.equal(app.store.list('proposals').length,0)
  assert.equal(app.store.list('publications').length,0)
})

test('skill binding is specific to the displayed external catalog',async t=>{
  const sut=makeOperator(t)
  const input={id:sut.projectId}
  const catalog=await sut.app.command('project.operator-catalog',input)
  const skill=catalog.skills[0].path
  writeFileSync(join(sut.instructionsRoot,skill),'Revised procedure')
  await assert.rejects(sut.app.command('project.bind-skill',{...input,stage:'review',skill,catalogDigest:catalog.digest}),/changed skill catalog/)
  sut.choices.splice(0,sut.choices.length,'review',skill)
  await sut.operator().bindSkill(sut.projectId)
  assert.equal((await sut.app.command('project.operator-catalog',input)).bindings.review,skill)
  assert.equal(git(sut.repository,['status','--porcelain']),'')
})

test('a reported token limit stops the next model stage and an increase never resumes automatically',async t=>{
  const output={summary:'Fixture review',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,calls,project}=makeSut(t,[output,output],async()=>({status:'ready'}))
  const {id}=await app.command('task.create',{profile:'code-review',projectId:project.id,provider:'gemini',goal:'Budget check',
    limits:{tokens:1000,tokenPolicy:'pause_before_call'}})
  app.store.put('tasks',{...app.store.get('tasks',id),tokens:998})
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++)await delay(25)
  const {task,budget}=await app.command('task.inspect',{id})
  assert.equal(task.status,'blocked',task.error)
  assert.equal(budget.stopReason,'tokens')
  const report=await app.command('task.report',{id})
  assert.equal(report.limits.tokens,1000)
  assert.equal(report.usage.budgetTokens,budget.usage.budgetTokens)
  assert.equal(calls.length,1)
  await assert.rejects(app.command('task.start',{id}),/budget exhausted/)
  const increase={taskId:id,digest:budget.digest,note:'Approve additional fixture usage',limits:{tokens:2000}}
  await app.command('task.budget',increase)
  await assert.rejects(app.command('task.budget',increase),/Budget changed/)
  assert.equal(calls.length,1)
  assert.equal(app.store.get('tasks',id).status,'blocked')
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++)await delay(25)
  assert.equal(calls.length,2)
  assert.equal(app.store.get('tasks',id).status,'completed')
})

test('the example is opt-in and uses only a fresh private Git folder with a visible boundary regression',async t=>{
  const {makeFactorySut}=await import('./parity-fixture.mjs')
  const {app,root}=makeFactorySut(t)
  const preview=await app.command('project.example-preview')
  await assert.rejects(app.command('project.example-create',{confirm:true,digest:'stale'}),/Confirm/)
  await assert.rejects(app.command('project.example-create',{digest:preview.digest}),/Confirm/)
  assert.equal(app.store.list('projects').length,0)
  const project=await app.command('project.example-create',{digest:preview.digest,confirm:true,repository:root})
  assert.ok(project.repository.startsWith(join(app.store.root,'sample-')))
  assert.equal(git(project.repository,['remote']),'')
  assert.equal(git(project.repository,['diff','--name-only','HEAD']),'limit.js')
  const {canAdd,withinCapacity}=await import(join(project.repository,'limit.js'))
  assert.equal(canAdd(3,3),true)
  assert.equal(withinCapacity(3,3),true)
  assert.equal(withinCapacity(4,3),false)
  assert.deepEqual((await app.command('project.operator-catalog',{id:project.id})).missing,[])
  assert.equal(app.store.list('tasks').length,0)
})

test('changing one stage preserves unrelated defaults and rejects stale configuration',async t=>{
  const sut=makeOperator(t)
  const {app,projectId}=sut
  const initial=await app.command('factory.routing.preview',{mode:'mixed',defaultProvider:'gemini',defaultModel:'gemini-test',
    stages:{plan:{provider:'claude',model:'claude-test',reasoning:'low'}}})
  await app.command('factory.routing.apply',{digest:initial.digest})
  const before=await app.command('factory.routing.current')
  sut.choices.splice(0,sut.choices.length,'providers','review','gemini')
  sut.entries.splice(0,sut.entries.length,'gemini-review')
  await sut.operator().settings(projectId)
  const after=await app.command('factory.routing.current')
  assert.deepEqual(after.routing.stages.plan,before.routing.stages.plan)
  assert.equal(after.routing.defaultModel,'gemini-test')
  assert.equal(after.routing.stages.review.model,'gemini-review')
  await assert.rejects(app.command('factory.routing.preview',{expectedState:before.state}),/Routing changed/)
  assert.equal(sut.calls.length,0)
})

test('a locally confirmed template can be reused without changing saved routing or starting an unconfirmed draft',async t=>{
  const {makeFactorySut}=await import('./parity-fixture.mjs')
  const {app,root}=makeFactorySut(t)
  const project=await app.command('project.save',{repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md']})
  const choices=['template','code-review','gemini']
  const entries=['Fixture flow','Second review']
  const ui={tr:(_,en)=>en,entry:()=>entries.shift(),choose:()=>choices.shift(),confirm:()=>true}
  const actions=operatorActions((name,input)=>app.command(name,input),ui)
  await actions.settings(project.id)
  const [revision]=await app.command('factory.templates')
  assert.equal(revision.value.provider,'gemini')
  const calls=[]
  const next=operatorActions((name,input)=>{
    calls.push(name)
    if(name==='task.start-preview')return {blocked:[],selection:{},startDigest:'fixture'}
    return app.command(name,input)
  },{...ui,confirm:(label,packet)=>{
    if(label==='Use this revision')return packet.id===revision.id
    if(label==='Create this activity draft'){
      assert.equal(packet.factoryTemplateId,revision.id)
      assert.equal(packet.limits.maxCallsPerProvider,3)
      assert.equal(packet.limits.maxRemediationRounds,0)
      assert.equal(packet.limits.tokens,1000000)
      assert.equal(packet.origins.tokens,'legacy')
      assert.ok(packet.limitSelection.digest)
      return true
    }
    assert.equal(label,'Start and send context to the displayed providers')
    return false
  }})
  choices.push('template',revision.id)
  await next.create(project.id,'code-review')
  const [draft]=app.store.list('tasks')
  assert.equal(draft.status,'draft')
  assert.equal(draft.project.providerPolicy.provider,'gemini')
  assert.equal(draft.limits.maxCallsPerProvider,3)
  assert.equal(calls.filter(name=>name==='task.limits-preview').length,1)
  assert.equal(calls.filter(name=>name==='task.start-preview').length,1)
  assert.ok(!calls.includes('task.start'))
  assert.equal((await app.command('factory.selection')).routed,false)
})

test('an interrupted activity is reconstructed from recorded transitions without starting the model',async t=>{
  const {application}=await import('../src/application.mjs')
  const {replayEvents}=await import('../src/activity-replay.mjs')
  const {app,task,calls}=makeSut(t)
  const root=app.store.root
  app.workflows.save({...app.store.get('tasks',task.id),status:'running',attempts:1},'stage_started',{stage:'plan'})
  app.close()
  const restarted=application({root,origin:'http://localhost',model:{run(){calls.push('unexpected')}}})
  t.after(()=>restarted.close())
  const journal=restarted.store.events(task.id)
  const record=await restarted.command('task.replay',{id:task.id})
  assert.deepEqual(record.state,replayEvents(task.id,journal).state)
  assert.equal(record.state.status,'interrupted')
  assert.equal(record.next,'preview_resume')
  assert.equal(restarted.store.events(task.id).length,journal.length)
  assert.throws(()=>replayEvents(task.id,[...journal,journal[0]]),/sequence/)
  assert.deepEqual(calls,[])
})

test('desktop connects only a confirmed Codex preview and checks the service without model calls',async ()=>{
  const calls=[],messages=[]
  let consent=false
  const command=async (name,input)=>{
    calls.push([name,input])
    if(name==='local.inspect-codex') return {ready:true,digest:'displayed'}
    if(name==='factory.subscription-status') return {status:'blocked',reason:'included_usage_exhausted'}
    assert.equal(name,'local.select')
  }
  const ui={tr:(_,en)=>en,choose:(_,items)=>items.at(-1)[0]==='local'?'local':'codex',
    info:text=>messages.push(text),confirm:()=>consent}
  const actions=operatorActions(command,ui)
  await actions.connect()
  assert.deepEqual(calls.map(([name])=>name),['local.inspect-codex'])
  consent=true
  await actions.connect()
  assert.deepEqual(calls.slice(-2),[['local.select',{digest:'displayed',service:'codex',mode:'local'}],
    ['factory.subscription-status',{provider:'codex'}]])
  assert.match(messages[0],/quota to reset/)
})

test('maintenance requires a separate local decision for a single eligible worktree',async ()=>{
  const item={id:'eligible',path:'workspace',branch:'branch',status:'eligible'}
  const preview={projectId:'test',digest:'current',candidates:[item,{id:'blocked',status:'blocked'}]}
  const calls=[]
  const command=async (name,input)=>{
    if(name==='workspace.cleanup-preview')return preview
    calls.push([name,input])
  }
  let consent=false,pick='blocked'
  const actions=operatorActions(command,{tr:(_,en)=>en,show(){},choose:(_,options)=>{
    if(options.some(([id])=>id==='maintenance'))return 'maintenance'
    assert.deepEqual(options.map(([id])=>id),['done','eligible'])
    return pick
  },confirm:(_,packet)=>{
    assert.deepEqual(packet,{projectId:'test',digest:'current',item})
    return consent
  }})
  await assert.rejects(actions.settings('test'),/Invalid cleanup/)
  pick='eligible'
  await actions.settings('test')
  assert.deepEqual(calls,[])
  consent=true
  await actions.settings('test')
  assert.deepEqual(calls,[['workspace.cleanup-apply',{projectId:'test',candidateIds:['eligible'],digest:'current',confirm:true}]])
})

test('desktop binds split approval to the selected concurrency and waits for predecessors',async ()=>{
  const task={id:'parent',projectId:'project',status:'awaiting_split_decision'}
  const calls=[],views=[]
  let consent=false,ready=false
  const command=async (name,input)=>{
    calls.push([name,input])
    if(name==='task.inspect')return {task,operatorDigest:'state',budget:{},modelPreview:[{stage:'review',provider:'claude'}]}
    if(name==='split.preview')return {...input,digest:'parts'}
    if(name==='factory.subscription-status')return {status:ready?'ready':'blocked'}
    if(name==='split.advance-preview')return {...input,ready:[],aggregates:[],retries:[],waiting:['first'],digest:'waiting'}
    assert.equal(name,'split.approve')
    return {state:'active',nodes:[]}
  }
  const actions=operatorActions(command,{tr:(_,en)=>en,entry:text=>text.startsWith('Maximum')?'3':'Reviewed',
    show:value=>views.push(value),info:()=>{},confirm:(_,packet)=>{assert.equal(packet.preview.maxParallel,3);return consent}})
  const manage=()=>actions.manage('project','parent')
  await manage()
  ready=true
  await manage()
  assert.equal(calls.filter(([name])=>name==='split.approve').length,0)
  consent=true
  await manage()
  assert.deepEqual(calls.at(-1),['split.approve',{taskId:'parent',maxParallel:3,digest:'parts',note:'Reviewed',operatorTaskId:'parent',projectId:'project',operatorDigest:'state'}])
  task.status='awaiting_parts'
  await manage()
  assert.deepEqual(views.at(-1),['first'])
  assert.equal(calls.at(-1)[0],'split.advance-preview')
})

test('a provider cap reserves stage calls durably and requires an explicit increase and restart',async t=>{
  const output={summary:'Fixture review',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,calls,project}=makeSut(t,[output,output],async()=>({status:'ready'}))
  const setup={profile:'code-review',projectId:project.id,provider:'gemini',goal:'Limited review'}
  for (const cap of [0,51,1.5,null]) {
    await assert.rejects(app.command('task.create',{...setup,limits:{maxCallsPerProvider:cap}}),/Provider call limit/)
  }
  const {id}=await app.command('task.create',{...setup,limits:{maxCallsPerProvider:1}})
  const start=async()=>{
    await app.command('task.start',{id})
    for(let n=0;n<200 && !app.isIdle();n++) await delay(25)
    return app.command('task.inspect',{id})
  }
  const {task,budget}=await start()
  assert.equal(task.status,'blocked',task.error)
  assert.equal(budget.stopReason,'provider_calls')
  assert.equal(budget.blockedProvider,'gemini')
  assert.deepEqual(budget.callsByProvider,{gemini:1})
  await assert.rejects(app.command('task.start',{id}),/budget exhausted/)
  const increase={taskId:id,digest:budget.digest,note:'Approve one more stage call',limits:{maxCallsPerProvider:2}}
  await app.command('task.budget',increase)
  await assert.rejects(app.command('task.budget',increase),/Budget changed/)
  assert.equal(calls.length,1)
  assert.equal(app.store.get('tasks',id).status,'blocked')
  const result=await start()
  assert.equal(result.task.status,'completed')
  assert.deepEqual(result.budget.callsByProvider,{gemini:2})
})

test('malformed review output cannot consume a hidden second reservation',async t=>{
  const {InvalidReviewJson}=await import('../src/review-output.mjs')
  const {app,project}=makeSut(t)
  let count=0
  app.workflows.model.run=async()=>{count++;throw new InvalidReviewJson('{')}
  const {id}=await app.command('task.create',{profile:'code-review',projectId:project.id,provider:'gemini',goal:'Single attempt',limits:{maxCallsPerProvider:1}})
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++) await delay(25)
  const {task,budget}=await app.command('task.inspect',{id})
  assert.equal(task.status,'blocked',task.error)
  assert.equal(count,1)
  assert.equal(budget.stopReason,'provider_calls')
  assert.equal(task.attempts,1)
})

test('mixed stages reserve against their own provider',async t=>{
  const output={summary:'Fixture review',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,project}=makeSut(t,[output,output],async()=>({status:'ready'}))
  const {id}=await app.command('task.create',{profile:'code-review',projectId:project.id,provider:'claude',stageProviders:{review:'gemini'},
    goal:'Independent reservations',limits:{maxCallsPerProvider:1}})
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++) await delay(25)
  const {task,budget}=await app.command('task.inspect',{id})
  assert.equal(task.status,'completed',task.error)
  assert.deepEqual(budget.callsByProvider,{claude:1,gemini:1})
})

test('a finished partial read-only review opens its report on replay without resuming',async t=>{
  const {app,project,calls}=makeSut(t)
  const {id}=await app.command('task.create',{projectId:project.id,profile:'code-review',goal:'Inspect incomplete report'})
  const task=app.store.get('tasks',id)
  app.workflows.save({...task,status:'incomplete',stage:'done'},'stage_finished')
  const replay=await app.command('task.replay',{id})
  assert.equal(replay.consistent,true)
  assert.equal(replay.next,'read_report')
  assert.equal(calls.length,0)
})

test('an invalid response cannot spend the next stage allowance when automatic repair is off',async t=>{
  const {InvalidReviewJson}=await import('../src/review-output.mjs')
  const {app,project}=makeSut(t)
  let calls=0
  app.workflows.model.run=async()=>{calls++;throw new InvalidReviewJson('{')}
  const {id}=await app.command('task.create',{profile:'code-review',projectId:project.id,provider:'gemini',goal:'Strict review',
    limits:{maxCallsPerProvider:2,maxAttempts:2,autoRepair:false}})
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++) await delay(25)
  assert.equal(calls,1)
  const {task,budget}=await app.command('task.inspect',{id})
  assert.deepEqual(budget.callsByProvider,{gemini:1})
  assert.equal(task.status,'failed')
})

test('replay detects missing, reordered and altered reservations across restart without leaking notes',async t=>{
  const {application}=await import('../src/application.mjs')
  const {replayEvents}=await import('../src/activity-replay.mjs')
  const {app,task,calls}=makeSut(t)
  const root=app.store.root
  app.store.event(task,'runtime_selected',{provider:'claude',stage:'plan',attemptId:'first'})
  app.store.event(task,'budget_increased',{digest:'approved',note:'private note'})
  app.workflows.save({...task,status:'interrupted'},'interrupted')
  const events=app.store.events(task.id)
  const report=replayEvents(task.id,events)
  assert.equal(report.integrity.intact,true)
  assert.equal(report.approvals.at(-1).digest,'approved')
  assert.doesNotMatch(JSON.stringify(report),/private note/)
  const altered=structuredClone(events)
  altered.at(-3).data.provider='gemini'
  assert.equal(replayEvents(task.id,altered).integrity.intact,false)
  const reordered=[...events]
  reordered.splice(-3,2,events.at(-2),events.at(-3))
  assert.equal(replayEvents(task.id,reordered).integrity.intact,false)
  const shortened=events.filter(entry=>entry.type!=='runtime_selected')
  app.close()
  writeFileSync(join(root,'events',task.id+'.jsonl'),shortened.map(event=>JSON.stringify(event)).join('\n')+'\n')
  const restarted=application({root,origin:'http://localhost',model:{run(){calls.push('unexpected')}}})
  t.after(()=>restarted.close())
  const replay=await restarted.command('task.replay',{id:task.id})
  assert.equal(replay.next,'inspect_records')
  assert.ok(replay.issues.includes('journal_integrity_mismatch'))
  await assert.rejects(restarted.command('task.start',{id:task.id}),/history changed/)
  assert.deepEqual(calls,[])
})

test('desktop login requires explicit consent and checks the service only after success',async()=>{
  const calls=[]
  let consent=false, success=false
  const actions=operatorActions(async name=>{calls.push(name);return {status:'ready'}},{
    choose:(_,items)=>items.some(([id])=>id==='login')?'login':'claude',
    tr:(_,en)=>en,info:()=>{},confirm:()=>consent,
    login:async provider=>{calls.push(provider);return {status:success?'completed':'blocked'}},
  })
  await actions.connect()
  assert.deepEqual(calls,[])
  consent=true
  await actions.connect()
  assert.deepEqual(calls,['claude'])
  success=true
  await actions.connect()
  assert.deepEqual(calls,['claude','claude','factory.subscription-status'])
})

test('desktop login uses fixed native commands and suppresses login output',async()=>{
  const {desktopLogin}=await import('../factory/pilot.mjs')
  for(const kind of ['claude','gemini','codex']){
    const calls=[]
    const result=await desktopLogin(kind,async(provider,args,{env,cwd})=>{
      calls.push({provider,args,env,cwd})
      return {stdout:'private'}
    })
    assert.deepEqual(result,{status:'completed'})
    const [{provider,args,env,cwd}]=calls
    assert.equal(provider,kind)
    assert.deepEqual(kind==='claude'?args.slice(-3):args,kind==='claude'?['auth','login','--claudeai']:['login'])
    assert.equal(env.GIT_ALLOW_PROTOCOL,'')
    assert.equal(env.OPENAI_API_KEY,undefined)
    assert.throws(()=>readFileSync(cwd),{code:'ENOENT'})
  }
  await assert.rejects(desktopLogin('other'),/Unknown/)
  assert.deepEqual(await desktopLogin('claude',async()=>{throw Error('private')}),{status:'blocked',reason:'login_incomplete'})
})

test('offline check editor binds the exact preview, keeps other recipes and rejects stale edits',async t=>{
  const {app,project,calls}=makeSut(t)
  const id=project.id
  await app.command('project.test-recipes',{id,recipes:{typecheck:{command:'tsc',args:['--noEmit']}}})
  const current=()=>app.command('project.checks',{id})
  const before=await current()
  const input={id,revision:before.revision,mode:'isolated',recipe:{command:'node',args:['--test','test with spaces.mjs']}}
  const packet=await app.command('project.check-preview',input)
  const approved={...input,digest:packet.digest,confirm:true}
  await assert.rejects(app.command('project.check-apply',{...approved,recipe:null}),/exact/)
  await assert.rejects(app.command('project.check-preview',{...input,mode:'integration'}),/offline/)
  await assert.rejects(app.command('project.check-preview',{...input,recipe:{command:'sh',args:['-c','exit']}}),/dispatchers/)
  let consent=false
  const actions=operatorActions((...args)=>app.command(...args),{
    tr:(_,en)=>en,choose:(_,items)=>items.some(([id])=>id==='checks')?'checks':'isolated',
    entry:(label,initial)=>label.startsWith('Executable')?'node':initial,
    info:()=>{},edit:()=>input.recipe.args.join('\n')+'\n',
    confirm:(_,preview)=>{assert.deepEqual(preview,packet);return consent},
    show:result=>assert.deepEqual(result,packet),
  })
  await actions.settings(id)
  assert.deepEqual(await current(),before)
  consent=true
  await actions.settings(id)
  const after=await current()
  assert.deepEqual(after.recipes.typecheck,before.recipes.typecheck)
  assert.deepEqual(after.recipes.isolated,packet.after)
  await assert.rejects(app.command('project.check-apply',approved),/changed/)
  const removal={...input,revision:after.revision,recipe:null}
  const preview=await app.command('project.check-preview',removal)
  await app.command('project.check-apply',{...removal,confirm:true,digest:preview.digest})
  assert.deepEqual(await current(),before)
  assert.deepEqual(calls,[])
})

test('journal head detects a lost final reservation even with a warm cache before dispatch',async t=>{
  const {app,task,calls}=makeSut(t)
  const id=task.id
  await app.command("task.validation-check",{id})
  const path=join(app.store.root,'events',id+'.jsonl')
  const previous=readFileSync(path)
  app.store.event(task,'runtime_selected',{provider:'codex',stage:'plan',attemptId:'last'})
  const complete=readFileSync(path)
  assert.equal((await app.command('task.replay',{id})).consistent,true)
  for(const lost of [previous,'']){
    writeFileSync(path,lost)
    const report=await app.command('task.replay',{id})
    assert.ok(report.issues.includes('journal_integrity_mismatch'))
    await assert.rejects(app.command('task.start',{id}),/history changed/)
  }
  writeFileSync(path,complete)
  assert.equal((await app.command('task.replay',{id})).consistent,true)
  writeFileSync(app.store.path('journal-heads',id),'{}')
  await assert.rejects(app.command('task.start',{id}),/history changed/)
  assert.deepEqual(calls,[])
})

test('missing interrupted task is restored after restart without dispatch, overwrite or quota use',async t=>{
  const {application}=await import('../src/application.mjs')
  const {unlinkSync}=await import('node:fs')
  const {app,project,task,calls}=makeSut(t)
  const root=app.store.root
  const input={projectId:project.id,id:task.id}
  await app.command('task.validation-check',{id:task.id})
  app.workflows.save({...app.store.get('tasks',task.id),attempts:1,status:'interrupted'},'interrupted')
  const saved=app.store.get('tasks',task.id)
  const original=app.store.events(task.id)
  app.close()
  unlinkSync(app.store.path('tasks',task.id))
  const next=application({root,origin:'http://localhost',model:{run(){calls.push('unexpected')}}})
  t.after(()=>next.close())
  assert.deepEqual(await next.command('project.missing-activities',input),[task.id])
  const preview=await next.command('task.restore-preview',input)
  const apply=fields=>next.command('task.restore-apply',{...input,digest:preview.digest,confirm:true,...fields})
  await assert.rejects(apply({projectId:'wrong'}),/checkpoint/)
  await assert.rejects(apply({confirm:false}),/exact/)
  await assert.rejects(apply({digest:'wrong'}),/exact/)
  writeFileSync(join(task.cwd,'file.txt'),'changed')
  await assert.rejects(apply(),/Workspace changed/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  assert.equal((await apply()).restored,true)
  assert.deepEqual(next.store.get('tasks',task.id),saved)
  assert.deepEqual(next.store.events(task.id),original)
  assert.ok(next.store.taskRows().some(row=>row.id===task.id && row.status==='interrupted'))
  assert.equal((await next.command('task.replay',input)).next,'preview_resume')
  await assert.rejects(apply(),/exists/)
  assert.deepEqual(await next.command('project.missing-activities',input),[])
  next.store.put('tasks',{...saved,status:'draft'})
  assert.deepEqual(next.store.keys('task-checkpoints'),[])
  assert.deepEqual(calls,[])
})

test('desktop recovery and cache deletion use separate confirmations and exact displayed digests',async()=>{
  for(const action of ['restore','cache']){
    const calls=[]
    const candidate={path:'__pycache__/sample.cpython-312.pyc',digest:'selected'}
    const command=async(name,input)=>{
      calls.push({name,input})
      if(name==='project.missing-activities')return ['activity']
      if(name==='task.restore-preview')return {id:'activity',digest:'checkpoint'}
      if(name==='workspace.cache-list')return [{id:'recovery',at:'today'}]
      if(name==='workspace.cache-preview')return {candidates:[candidate]}
      return {status:'done'}
    }
    let consent=false
    const ui={tr:(_,en)=>en,choose:(_,items)=>items.find(([id])=>id===action)?.[0]??items[0][0],
      confirm:(_,packet)=>{
        assert.equal(packet.digest,action==='restore'?'checkpoint':'selected')
        return consent
      },show:value=>assert.equal(value.status,'done')}
    const actions=operatorActions(command,ui)
    await actions.settings('project')
    assert.equal(calls.length,2)
    assert.ok(calls.at(-1).name.endsWith('-preview'))
    consent=true
    await actions.settings('project')
    assert.deepEqual(calls.at(-1),action==='restore'?
      {name:'task.restore-apply',input:{id:'activity',projectId:'project',digest:'checkpoint',confirm:true}}:
      {name:'workspace.cache-remove',input:{projectId:'project',recoveryId:'recovery',...candidate,confirm:true}})
  }
})

test('isolated card transfer preserves minimal provenance without importing a connector or linked issues',async t=>{
  const {makeFactorySut}=await import('./parity-fixture.mjs')
  const {app,root}=makeFactorySut(t)
  const project=await app.command('project.save',{repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md']})
  const input={projectId:project.id,sourceId:'fixture',url:'https://fixture.atlassian.net/browse/DEMO-1',
    key:'DEMO-1',title:'Example',body:'See https://fixture.atlassian.net/browse/DEMO-2',fetchedAt:new Date().toISOString()}
  const transfer=fields=>app.command('source.card-snapshot',{...input,...fields})
  await assert.rejects(transfer({key:'DEMO-2'}),/must match/)
  await assert.rejects(transfer({url:'https://fixture.atlassian.net.example/browse/DEMO-1'}),/must match/)
  await assert.rejects(transfer({result:{}}),/Unexpected/)
  await assert.rejects(transfer({body:'-----BEGIN PRIVATE ' + 'KEY-----'}),/Invalid/)
  const source=await transfer()
  assert.equal(source.items.length,1)
  assert.equal(source.items[0].receipt.verifiedByConnector,false)
  assert.equal(source.items[0].provider,'operator-snapshot')
  assert.deepEqual(app.store.list('connectors'),[])
  const packet=await app.command('task.base-preview',{projectId:project.id,profile:'feature',
    sourceImportId:source.id,cardUrl:input.url,revision:'develop',baseOrigin:'local',workspaceBranch:'feature/DEMO-1'})
  assert.equal(packet.card.key,input.key)
})

test('resolved discovery can prepare a plan without another discovery call or implicit dispatch',async t=>{
  const {factoryApplication}=await import('../factory/application.mjs')
  const {app:original,root,repository,project,workspace,calls}=makeSut(t)
  original.close()
  const impact={status:'not_applicable',reason:'No affected contract',paths:[],targets:[],evidence:['file.txt']}
  const output={summary:'Scope decision',documentation:{openApi:impact,other:impact},paths:[],proposals:[],findings:[],questions:['Which scope?'],validationGaps:[]}
  const {withContract}=await import('./contract-fixture.mjs')
  const app=factoryApplication({root:join(root,'data'),origin:'http://localhost',model:{async run(input){
    calls.push(input.stage)
    return {result:withContract(input,calls.length===1?output:{...output,questions:[],paths:['file.txt']}),usage:{input_tokens:1,output_tokens:1}}
  }}})
  t.after(()=>app.close())
  const dir=join(repository,'skills/repo-feature-brainstorm')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'SKILL.md'),'Discovery')
  app.projects.save({...project,instructionPaths:['AGENTS.md','skills']})
  const {id}=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Fixture',limits:{maxAttempts:2,maxCallsPerProvider:2,autoRepair:false}})
  const input={id,projectId:project.id}
  const wait=async()=>{
    for(let i=0;i<250 && !app.isIdle();i++)await delay(20)
    return app.store.get('tasks',id)
  }
  await app.command('task.start',{id})
  const held=await wait()
  assert.equal(held.status,'awaiting_answers',held.error)
  await assert.rejects(app.command('task.intake-plan-preview',input),/paused feature/)
  const decision={...input,questionId:held.questionCheckpoints[0].id,note:'Only this scope',confirm:true}
  await assert.rejects(app.command('task.intake-resolve',{...decision,operatorDigest:'stale'}),/current/)
  const actions=operatorActions((...args)=>app.command(...args),{tr:(_,en)=>en,entry:()=>decision.note,confirm:()=>true})
  await actions.manage(project.id,id)
  const preview=await app.command('task.intake-plan-preview',input)
  await assert.rejects(app.command('task.intake-plan-prepare',{...input,confirm:true,digest:'wrong'}),/exact/)
  await actions.manage(project.id,id)
  const ready=app.store.get('tasks',id)
  assert.equal(preview.answers.at(-1).text,decision.note)
  assert.equal(ready.status,'draft')
  assert.equal(ready.stage,'plan')
  assert.equal(calls.length,1)
  await app.command('task.start',{id})
  const planned=await wait()
  assert.equal(planned.status,'awaiting_plan_approval',planned.error)
  assert.equal(planned.plan.approval,undefined)
  assert.equal(calls.length,2)
})

test('independent checkpoint survives loss of both names and refuses corruption or stale recovery',async t=>{
  const {unlinkSync,statSync}=await import('node:fs')
  const {app,project,task,calls}=makeSut(t)
  const input={projectId:project.id,id:task.id}
  await app.command('task.validation-check',{id:task.id})
  app.workflows.save({...app.store.get('tasks',task.id),attempts:1,status:'interrupted'},'interrupted')
  const saved=app.store.get('tasks',task.id)
  const primary=app.store.path('tasks',task.id)
  const archive=app.store.path('task-archives',task.id)
  assert.notEqual(statSync(primary).ino,statSync(archive).ino)
  assert.equal(statSync(archive).mode & 0o077,0)
  writeFileSync(primary,'truncated')
  unlinkSync(primary)
  unlinkSync(app.store.path('task-checkpoints',task.id))
  assert.deepEqual(await app.command('project.missing-activities',input),[task.id])
  const {digest}=await app.command('task.restore-preview',input)
  const apply=()=>app.command('task.restore-apply',{...input,digest,confirm:true})
  writeFileSync(archive,JSON.stringify({...saved,attempts:0}))
  await assert.rejects(apply(),/does not match/)
  writeFileSync(archive,JSON.stringify(saved))
  await apply()
  assert.notEqual(statSync(primary).ino,statSync(archive).ino)
  assert.deepEqual(app.store.get('tasks',task.id),saved)
  app.store.put('tasks',{...saved,status:'draft'})
  unlinkSync(primary)
  assert.deepEqual(await app.command('project.missing-activities',input),[])
  await assert.rejects(apply(),/Invalid checkpoint/)
  assert.deepEqual(calls,[])
})

test('daily stage reservations survive restart, reject stale changes and never auto-resume',async t=>{
  const output={summary:'Fixture review',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,calls,project}=makeSut(t,[output,output],async()=>({status:'ready'}))
  const command=(limit)=>app.command('settings.daily-preview',{limit})
  const set=({digest,limit})=>app.command('settings.daily-apply',{limit,digest,confirm:true})
  for(const limit of [0,1.5,10001,'1'])await assert.rejects(command(limit),/daily stage/)
  await set(await command(1))
  const stale=await command(null)
  const {id}=await app.command('task.create',{profile:'code-review',projectId:project.id,provider:'gemini',goal:'Limited review'})
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++)await delay(25)
  assert.equal(calls.length,1)
  assert.equal(app.store.get('tasks',id).status,'blocked')
  assert.equal(app.store.events(id).at(-1).data.reason,'daily_stage_calls')
  await assert.rejects(set(stale),/Confirm/)
  await assert.rejects(app.command('task.start',{id}),/Daily stage/)
  const preview=await app.command('task.start-preview',{id,projectId:project.id})
  assert.ok(preview.blocked.some(item=>item.reason==='daily_stage_calls'))
  const {Store}=await import('../src/store.mjs')
  const {dailyBudget,reserveStage}=await import('../src/daily-stage-budget.mjs')
  const reopened=new Store(app.store.root)
  assert.equal(reserveStage(reopened),false)
  assert.equal(dailyBudget(reopened,'2099-01-01').used,0)
  assert.throws(()=>dailyBudget(reopened,'2001-01-01'),/clock/)
  await set(await command(2))
  assert.equal(app.store.get('tasks',id).status,'blocked')
  assert.equal(calls.length,1)
  await app.command('task.start',{id})
  for(let n=0;n<200 && !app.isIdle();n++)await delay(25)
  assert.equal(app.store.get('tasks',id).status,'completed')
  assert.equal(dailyBudget(reopened).used,2)
})

test('desktop daily cap changes require a local confirmation and preserve a cancelled selection',async t=>{
  const {app,task}=makeSut(t)
  await app.command('task.validation-check',{id:task.id})
  const command=(name,input)=>app.command(name,input)
  const choices=['daily','cap','daily','cap','daily','clear']
  let accepted=false
  const actions=operatorActions(command,{
    tr:(_,en)=>en,choose:()=>choices.shift(),entry:()=> '4',
    confirm:(_,packet)=>{assert.equal(packet.scope,'service_stage_calls');return accepted},
    show:()=>{}
  })
  const current=async()=> (await command('settings.daily-preview',{})).current.limit
  await actions.settings(task.projectId)
  assert.equal(await current(),null)
  accepted=true
  await actions.settings(task.projectId)
  assert.equal(await current(),4)
  await actions.settings(task.projectId)
  assert.equal(await current(),null)
})

test('a legacy link-only checkpoint restores an independent task without replaying any calls',async t=>{
  const {unlinkSync,statSync}=await import('node:fs')
  const {app,project,task,calls}=makeSut(t)
  const input={projectId:project.id,id:task.id}
  await app.command('task.validation-check',{id:task.id})
  app.workflows.save({...app.store.get('tasks',task.id),status:'interrupted'},'interrupted')
  unlinkSync(app.store.path('task-archives',task.id))
  unlinkSync(app.store.path('tasks',task.id))
  const {digest}=await app.command('task.restore-preview',input)
  await app.command('task.restore-apply',{...input,digest,confirm:true})
  assert.notEqual(statSync(app.store.path('tasks',task.id)).ino,statSync(app.store.path('task-checkpoints',task.id)).ino)
  assert.deepEqual(calls,[])
})

async function makeAutomation(t,draft=false){
  const {jiraAutomation}=await import('../factory/jira-automation.mjs')
  const sut=makeOperator(t)
  const {app,projectId}=sut
  const site='https://example.atlassian.net',url=site+'/browse/DEMO-1'
  app.store.put('connectors',{id:'fixture',kind:'jira',jiraSite:{id:'fixture-cloud',url:site},
    taskTool:'getJiraIssue',readTools:['getJiraIssue','searchJiraIssuesUsingJql']})
  const issue={key:'DEMO-1',fields:{summary:'Update fixture',updated:'1',status:{statusCategory:{key:'new'}},assignee:{accountId:'demo-user'}}}
  app.connectors.resolve=async()=>({url,provider:'jira',title:'Update fixture',body:'Update file.txt',result:{structuredContent:{...issue}}})
  app.connectors.read=async(_,input)=>{
    assert.equal(input.tool,'searchJiraIssuesUsingJql')
    assert.match(input.arguments.jql,/assignee = "demo-user"/)
    return {result:{structuredContent:{issues:[{key:'DEMO-2',fields:{...issue.fields,assignee:null}},issue]}}}
  }
  const args={projectId,connectorId:'fixture',key:'DEMO',assignee:'demo-user',paths:['file.txt'],mode:'human_review',provider:'codex',url}
  const operations=[]
  if(draft){
    git(sut.repository,['remote','add','origin','https://github.com/fixture/demo.git'])
    await app.command('project.test-recipes',{id:projectId,recipes:{isolated:{command:'node',args:['--version']}}})
    app.publisher=async()=>({account:'fixture',userId:1,repositoryId:2,mode:'local'})
    Object.assign(args,{mode:'draft_pr',repository:'fixture/demo',url:null})
    const command=app.command
    app.command=async(name,input,...rest)=>{
      operations.push(name)
      if(name==='git.publish'){
        const pending=app.store.get('publications',input.id)
        assert.equal(pending.digest,input.digest)
        assert.equal(pending.remote,'https://github.com/fixture/demo.git')
        return app.store.put('publications',{...pending,status:'published'})
      }
      if(name==='pr.publish'){
        const pr=app.store.get('pull-requests',input.id)
        assert.equal(pr.digest,input.digest)
        assert.equal(pr.repository,'fixture/demo')
        assert.equal(pr.base,'develop')
        const url='https://github.com/fixture/demo/pull/1'
        const runGh=argv=>{
          operations.push('gh.'+argv[1])
          const arg=flag=>argv[argv.indexOf(flag)+1]
          assert.equal(arg('--repo'),pr.repository)
          if(argv[1]==='list')return '[]'
          if(argv[1]==='create'){
            assert.ok(argv.includes('--draft'))
            assert.equal(arg('--base'),pr.base)
            assert.equal(arg('--head'),pr.headBranch)
            assert.equal(arg('--title'),pr.title)
            assert.equal(readFileSync(arg('--body-file'),'utf8'),pr.body)
            return url
          }
          assert.deepEqual(argv.slice(0,3),['pr','view','1'])
          const fields={url,title:pr.title,body:pr.body,headRefOid:pr.headSha,headRefName:pr.headBranch,
            baseRefName:pr.base,state:'OPEN',isCrossRepository:false,isDraft:true,...draft.override}
          return JSON.stringify(Object.fromEntries(arg('--json').split(',').map(key=>[key,fields[key]])))
        }
        return new PullRequests(app.store,app.workflows,runGh,(_,args)=>args.includes("--refs")?app.store.get("publications",pr.publicationId).verified.baseSha:pr.headSha).publish(input)
      }
      return command(name,input,...rest)
    }
  }
  const automation=jiraAutomation(app)
  const preview=()=>automation.command('automation.preview',args)
  const enable=async()=>automation.command('automation.enable',{...args,digest:(await preview()).digest,confirm:true})
  const tick=policy=>automation.command('automation.tick',{id:policy.id})
  return {...sut,args,automation,issue,preview,enable,tick,operations}
}

for(const draft of [false,true,{override:{headRefOid:'changed'}}])test('Jira policy stops at '+(draft.override?'a mismatched remote commit':draft?'a simulated draft PR':'human review')+' with a single scoped reservation',async t=>{
  const {app,enable,tick,settled,operations,repository,automation,projectId}=await makeAutomation(t,draft)
  const status=async()=> (await dispatch({scope:()=>[projectId],command:automation.command,ui:{}},
    'factory_policies',{projectId})).policies[0]
  const policy=await enable()
  const run=await tick(policy)
  const id=run.taskId
  await settled(id,'awaiting_plan_approval')
  await tick(policy)
  const pending=await settled(id,'awaiting_changes_approval')
  assert.equal(pending.plan.approval.actor,'jira_policy')
  if(draft){
    git(pending.cwd,['config','user.name','Fixture'])
    git(pending.cwd,['config','user.email','fixture@example.invalid'])
  }
  await tick(policy)
  await settled(id,'ready_for_manual_review')
  if(draft.override){
    await assert.rejects(tick(policy),/Reconcile manually/)
    assert.equal((await tick(policy)).reason,'manual_review_required')
    assert.equal((await status()).reason,'manual_review_required')
    assert.deepEqual((await status()).runs,[{taskId:id,state:'delivering'}])
    assert.equal(operations.filter(name=>name==='git.publish').length,1)
    assert.deepEqual(operations.filter(name=>name.startsWith('gh.')),['gh.list','gh.create','gh.view'])
    return
  }
  const result=await tick(policy)
  if(draft){
    assert.ok(result.verifiedAt)
    assert.deepEqual((await status()).runs,[{taskId:id,state:'draft_pr',pullRequest:result.pullRequest,verifiedAt:result.verifiedAt}])
    assert.equal(result.pullRequest,'https://github.com/fixture/demo/pull/1')
  }
  assert.equal(result.state,draft?'draft_pr':'human_review')
  assert.equal(readFileSync(join(repository,'file.txt'),'utf8'),'before')
  assert.equal(operations.filter(name=>name==='git.publish').length,draft?1:0)
  assert.equal(operations.filter(name=>name==='pr.publish').length,draft?1:0)
  await tick(policy)
  await tick(await enable())
  assert.equal(app.store.list('jira-executions').length,1)
})

test('Jira policy rejects stale consent, changed assignee and unsafe path scopes',async t=>{
  const {app,enable,tick,settled,issue,args,automation,preview}=await makeAutomation(t)
  const packet=await preview()
  await assert.rejects(automation.command('automation.enable',{...args,paths:['wrong.txt'],confirm:true,digest:packet.digest}),/Confirm/)
  for(const path of ['../escape','.github/workflows/','src/../','/','**']){
    await assert.rejects(automation.command('automation.preview',{...args,paths:[path]}),/specific files/)
  }
  const policy=await enable()
  const {taskId}=await tick(policy)
  await settled(taskId,'awaiting_plan_approval')
  issue.fields.assignee.accountId='other'
  await assert.rejects(tick(policy),/assignee/)
  assert.equal(app.store.get('jira-policies',policy.id).enabled,false)
  assert.equal(app.store.get('tasks',taskId).plan.approval,undefined)
})

test('Jira policy holds unexpected paths without signing the plan or touching the checkout',async t=>{
  const {args,enable,tick,settled,app,calls}=await makeAutomation(t)
  args.paths=['elsewhere/']
  const policy=await enable()
  const {taskId}=await tick(policy)
  const task=await settled(taskId,'awaiting_plan_approval')
  await assert.rejects(tick(policy),/outside/)
  assert.equal(calls.length,1)
  assert.equal(app.store.get('tasks',taskId).plan.approval,undefined)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('Jira policy can be revoked before an automatic application even after a service restart',async t=>{
  const {app,enable,tick,automation,settled}=await makeAutomation(t)
  const policy=await enable()
  const {taskId}=await tick(policy)
  await settled(taskId,'awaiting_plan_approval')
  await tick(policy)
  const task=await settled(taskId,'awaiting_changes_approval')
  await automation.command('automation.disable',{projectId:task.projectId,id:policy.id,digest:policy.digest})
  const {jiraAutomation}=await import('../factory/jira-automation.mjs')
  await jiraAutomation(app).poll()
  assert.equal(app.store.get('tasks',taskId).status,'awaiting_changes_approval')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('new default token budgets separate cache while explicit total limits remain unchanged',async t=>{
  const {app,task,project}=makeSut(t)
  await app.command('task.validation-check',{id:task.id})
  assert.equal(task.limits.tokenBasis,'uncached_output')
  const capped=await app.command('task.create',{projectId:project.id,profile:'code-review',goal:'Review',limits:{tokens:1000,tokenPolicy:'pause_before_call'}})
  assert.equal(capped.limits.tokenBasis,'total')
  assert.deepEqual(await app.command('factory.usage',{projectId:project.id}),[])
})

test('self-registration reuses the same checkout and discovers the Factory skill catalog without dispatch',async t=>{
  const {app,calls,task}=makeSut(t)
  await app.command('task.validation-check',{id:task.id})
  const {selfProject}=await import('../factory/self-project.mjs')
  assert.equal((await selfProject(app)).registered,false)
  const first=await selfProject(app,true)
  assert.equal(first.ready,true)
  assert.ok(first.skills.includes('repo-execute'))
  assert.deepEqual(await selfProject(app,true),first)
  assert.equal(app.store.list('projects').length,2)
  assert.deepEqual(calls,[])
})

test('Jira automation desktop cancellation leaves the project without a policy or activity',async t=>{
  const {automation,projectId,app,calls}=await makeAutomation(t)
  const choices=['automation','single','fixture','codex','human_review']
  const entries=['DEMO','demo-user','https://example.atlassian.net/browse/DEMO-1','file.txt']
  const count=app.store.keys('tasks').length
  let confirmed=0
  const ui={tr:(_,en)=>en,choose:()=>choices.shift(),entry:()=>entries.shift(),
    confirm:(_,packet)=>{confirmed++;assert.equal(packet.rule.mode,'human_review');return false}}
  await operatorActions((name,input)=>automation.command(name,input),ui).settings(projectId)
  assert.equal(confirmed,1)
  assert.deepEqual(app.store.keys('jira-policies'),[])
  assert.equal(app.store.keys('tasks').length,count)
  assert.deepEqual(calls,[])
})

test('Jira policy refuses changed issue content before applying an already generated proposal',async t=>{
  const {issue,enable,tick,settled,app}=await makeAutomation(t)
  const policy=await enable()
  const {taskId}=await tick(policy)
  await settled(taskId,'awaiting_plan_approval')
  await tick(policy)
  const task=await settled(taskId,'awaiting_changes_approval')
  issue.fields.updated='2'
  await assert.rejects(tick(policy),/issue changed/)
  assert.equal(app.store.get('proposals',task.proposalIds[0]).status,'pending')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('MCP issue uses supplied fields, local plan and proposal decisions and stops at human review',async t=>{
  const {app,projectId,ui,settled,choices,entries}=makeOperator(t)
  const url='https://example.atlassian.net/browse/DEMO-1'
  app.store.put('connectors',{id:'fixture',kind:'jira',jiraSite:{url:'https://example.atlassian.net'}})
  app.connectors.resolve=async()=>({url,provider:'jira',title:'Synthetic request',body:'Update the fixture'})
  entries.length=choices.length=0
  const ctx={command:(...params)=>app.command(...params),scope:()=>[projectId],ui}
  const {id}=await dispatch({...ctx,ui:{...ui,entry:()=>assert.fail('Unexpected entry'),choose:()=>assert.fail('Unexpected choice')}},
    'factory_create',{projectId,url,goal:'Update the fixture',kind:'issue',revision:'develop',provider:'gemini',maxCallsPerProvider:12})
  await settled(id,'awaiting_plan_approval')
  await dispatch(ctx,'factory_decision',{projectId,id})
  await settled(id,'awaiting_changes_approval')
  await dispatch(ctx,'factory_decision',{projectId,id})
  await settled(id,'ready_for_manual_review')
  assert.equal(app.store.list('publications').length,0)
})

test('unlimited defaults persist and token-only previews freeze only the displayed token selection',async t=>{
  const {app,projectId,operator,task}=makeOperator(t)
  const configure=async limits=>{
    const request={projectId,limits}
    const preview=await app.command('settings.activity-preview',request)
    await app.command('settings.activity-apply',{...request,digest:preview.digest,confirm:true})
  }
  const scope={projectId,profile:'code-review'}
  for(const limits of [{tokens:null},{tokens:'Unlimited'},{tokens:0},{tokens:10000001},{maxAttempts:'unlimited'},{maxCallsPerProvider:'unlimited'}])
    await assert.rejects(app.command('settings.activity-preview',{projectId,limits}),/bounds/)
  await configure({tokens:'unlimited',maxAttempts:25})
  const reopened=new Store(app.store.root)
  assert.equal(resolveActivityLimits(reopened,scope).limits.tokens,'unlimited')
  const inherited=await operator().create(projectId,'code-review',{goal:'Inherited fixture',draftOnly:true,selection:{provider:'codex'}})
  assert.equal(task(inherited.id).limits.tokens,'unlimited')
  assert.equal(task(inherited.id).limits.maxAttempts,25)
  const finite=await operator().create(projectId,'code-review',{goal:'Finite fixture',draftOnly:true,tokens:2000,selection:{provider:'codex'}})
  assert.equal(task(finite.id).limits.tokens,2000)
  const preview=await app.command('task.limits-preview',{...scope,tokenOnly:true})
  assert.deepEqual(preview.limits,{tokens:'unlimited'})
  assert.equal(preview.origins.tokens,'project')
  const input={...scope,goal:'Browser fixture',limits:{tokens:'unlimited',minutes:17,maxAttempts:4},
    limitSelection:{tokenOnly:true,overrides:{},digest:preview.digest}}
  await assert.rejects(app.command('task.create',{...input,limits:{...input.limits,tokens:2000}}),/limits changed/)
  await assert.rejects(app.command('task.create',{...input,limitSelection:{digest:preview.digest}}),/limits changed/)
  await assert.rejects(app.command('task.limits-preview',{...scope,tokenOnly:true,overrides:{maxAttempts:2}}),/only the token/)
  const created=await app.command('task.create',input)
  assert.equal(created.limits.minutes,17)
  assert.equal(created.limits.maxAttempts,4)
  assert.equal(created.limits.tokenBasis,'uncached_output')
  await configure({tokens:3000})
  await assert.rejects(app.command('task.create',input),/limits changed/)
  const explicit=await operator().create(projectId,'code-review',{goal:'Unlimited fixture',draftOnly:true,tokens:'unlimited',selection:{provider:'codex'}})
  assert.equal(task(explicit.id).limits.tokens,'unlimited')
  await configure(null)
  assert.equal((await app.command('task.limits-preview',scope)).limits.tokens,1000000)
  assert.equal(task(inherited.id).limits.tokens,'unlimited')
  assert.equal(task(finite.id).limits.tokens,2000)
})

test('activity defaults require fresh approval and resolve individual fields before draft creation',async t=>{
  const {app,projectId,operator,task,calls}=makeOperator(t)
  const configure=async input=>{
    const preview=await app.command('settings.activity-preview',input)
    await app.command('settings.activity-apply',{...input,digest:preview.digest,confirm:true})
    return preview
  }
  const global={profile:'feature',limits:{tokens:2000000,maxAttempts:16,maxRemediationRounds:2}}
  const old=await configure(global)
  await configure({projectId,limits:{tokens:3000000,maxCallsPerProvider:18}})
  await configure({projectId,profile:'feature',limits:{maxAttempts:24}})
  await assert.rejects(app.command('settings.activity-apply',{...global,digest:old.digest,confirm:true}),/Confirm/)
  await assert.rejects(app.command('settings.activity-preview',{projectId,limits:{maxAttempts:'30'}}),/bounds/)
  await assert.rejects(app.command('settings.activity-preview',{projectId,limits:{unknown:1}}),/Unknown/)
  await assert.rejects(app.command('settings.activity-preview',{profile:'code-review',limits:{maxRemediationRounds:1}}),/Read-only/)
  const request={projectId,profile:'feature',overrides:{tokens:5000000}}
  const preview=await app.command('task.limits-preview',request)
  assert.equal(preview.limits.tokens,5000000)
  assert.equal(preview.limits.maxAttempts,24)
  assert.equal(preview.limits.maxRemediationRounds,2)
  assert.equal(preview.limits.maxCallsPerProvider,18)
  assert.deepEqual(preview.origins,{tokens:'activity',maxAttempts:'project_profile',maxRemediationRounds:'profile',maxCallsPerProvider:'project'})
  const {id}=await operator().create(projectId,'feature',{goal:'Synthetic defaults',revision:'develop',workspaceBranch:'feature/DEMO-90',
    draftOnly:true,tokens:5000000,selection:{provider:'codex'}})
  const frozen=task(id).limits
  assert.equal(frozen.maxAttempts,24)
  assert.equal(frozen.tokens,5000000)
  await configure({projectId,profile:'feature',limits:null})
  assert.equal((await app.command('task.limits-preview',request)).limits.maxAttempts,16)
  assert.deepEqual(task(id).limits,frozen)
  const base={projectId,profile:'feature',baseOrigin:'local',revision:'develop',workspaceBranch:'feature/DEMO-92'}
  const choice=await app.command('task.base-preview',base)
  assert.equal(choice.origin,'local')
  assert.deepEqual(choice.conflicts,[])
  const workspaces=app.store.list('workspaces').map(item=>item.id).sort()
  const activities=app.store.list('tasks').map(item=>item.id).sort()
  await assert.rejects(app.command('task.create',{...base,baseChoiceDigest:choice.digest,goal:'Stale',limits:preview.limits,
    limitSelection:{overrides:request.overrides,digest:preview.digest}}),/limits changed/)
  assert.deepEqual(app.store.list('workspaces').map(item=>item.id).sort(),workspaces)
  assert.deepEqual(app.store.list('tasks').map(item=>item.id).sort(),activities)
  assert.equal(calls.length,0)
})

for(const scenario of ['resume','revoke','expiry','version','account','cancel','late-revoke','late-version','late-expiry']){
  test('technical consent requires verified absence of sending: '+scenario,async t=>{
    let time=Date.now(),account='synthetic-account',identity=digest('synthetic-client-1.0.0')
    t.mock.method(Date,'now',()=>time)
    t.mock.method(LocalIntegrations.prototype,'consentIdentity',()=>account)
    t.mock.method(LocalIntegrations.prototype,'prepareCodex',()=>({env:{},cleanup(){}}))
    const dialogs=[]
    const sut=makeOperator(t,async ({mode,technicalAvailable})=>{
      dialogs.push(mode)
      if(mode==='offer'){assert.equal(technicalAvailable,true);return 'technical'}
      if(mode==='technical-resume')return scenario==='cancel'?'cancel':'resume'
      return 'cancel'
    })
    const {app,projectId,settled,ui}=sut
    app.workflows.finalCodexIdentity=()=>identity
    const operator=operatorActions((name,input)=>app.command(name,input),ui,{foreground:true})
    const run=app.workflows.model.run.bind(app.workflows.model)
    let quality=0,sent=0
    t.mock.method(app.workflows.model,'run',async input=>{
      const stage=JSON.parse(input.prompt.split('\n\nTASK\n')[1].split('\n')[0]).stage
      if(stage==='quality'){
        quality++
        if(quality===1)identity=null
        await Promise.resolve()
        if(quality===2){
          if(scenario==='late-revoke')await app.command('task.local-revoke',{id,projectId})
          if(scenario==='late-version')identity=digest('changed-client')
          if(scenario==='late-expiry')time+=31*60000
        }
        input.localAttempt.beforeSend({prompt:input.prompt,schema:input.schema,project:input.project,evidence:input.evidence})
        sent++
      }
      return run(input)
    })
    const {id}=await operator.create(projectId,'feature',{tokens:5000000,maxAttempts:30,maxCallsPerProvider:30,maxRemediationRounds:5,
      selection:{provider:'codex',activityModel:{model:'gpt-5'}},goal:'Synthetic technical recovery',revision:'develop',
      workspaceBranch:'feature/DEMO-91',conduct:'automatic'})
    const planned=await settled(id,'awaiting_plan_approval')
    assert.equal(planned.limits.maxAttempts,30)
    assert.equal(planned.limits.maxRemediationRounds,5)
    assert.equal(planned.limits.tokens,5000000)
    const initial=planned.initialProjection
    assert(initial)
    await operator.manage(projectId,id)
    const failed=await settled(id,'failed')
    assert.equal(failed.stage,'quality')
    assert.equal(sent,0)
    assert.equal(quality,1)
    const events=()=>app.store.events(id)
    const reservations=()=>events().filter(event=>event.type==='runtime_selected' && event.data.stage==='quality')
    assert.equal(reservations().length,1)
    assert(events().some(event=>event.type==='local_provider_consent' && event.data.action==='verified_unsent'))
    identity=digest('synthetic-client-1.0.0')
    if(scenario==='revoke')await app.command('task.local-revoke',{id,projectId})
    if(scenario==='expiry')time+=31*60000
    if(scenario==='version')identity=digest('changed-client')
    if(scenario==='account')account='another-account'
    const preview=await app.command('task.start-preview',{id,projectId,reviewDelegation:true})
    const result=await app.command('task.local-start',{id,projectId,startDigest:preview.startDigest})
    const retry=scenario==='resume' || scenario.startsWith('late-')
    assert.equal(result.started,retry)
    if(retry)await settled(id,scenario==='resume'?'ready_for_manual_review':'failed')
    assert.equal(sent,Number(scenario==='resume'))
    assert.equal(reservations().length,retry?2:1)
    assert.equal(new Set(reservations().map(event=>event.data.attemptId)).size,reservations().length)
    assert.deepEqual(sut.task(id).initialProjection,initial)
    assert.equal(dialogs[0],'offer')
    assert.equal(dialogs.at(-1),retry || scenario==='cancel'?'technical-resume':'ordinary')
    if(scenario.startsWith('late-')){
      const next=await app.command('task.start-preview',{id,projectId,reviewDelegation:true})
      assert.deepEqual(await app.command('task.local-start',{id,projectId,startDigest:next.startDigest}),{started:false})
      assert.equal(dialogs.at(-1),'ordinary')
    }
  })
}

for (const scenario of ['resume','revoke','account changed','cancel','race','ordinary',
  'evidence before send','evidence during send','locale during send','context during send',
  'workspace unavailable during send',
  'locale after failure','context after failure','feedback after failure',
  'locale during decision','context during decision','locale during final probe',
  'disconnect during preview','disconnect during decision','disconnect during final probe',
  'revoke during preview','revoke during final probe',
  'parallel preview','parallel during decision','parallel during final probe',
  'ordinary start','queued model','queued tier','queued account','queued stop',
  'original version stable','original version restored','original version missing','original version empty',
  'original version blocked','original version error','original version stop','original version revoke',
  'original version expiry','original version account','original version evidence',
  'queued version stable','queued version changed','queued version missing','queued version blocked',
  'queued version stop','queued version revoke',
  'queued lint autofix','queued lint repair','parallel validation','parallel manage',
  'parallel late preview','blocked preview',
  'unchanged limit','higher limit after failure','removed limit after failure','added limit after failure',
  'queued limit','limit during final probe','limited reservation during final probe',
  'parallel reservation during final probe','reservation during blocked preview',
  'parallel limited reservation during blocked preview',
  'before expiry','expiry after failure','expiry during decision','queued expiry',
  'preparation evidence','routing evidence','provider exhausted','one call left',
  'budget changed']) test('local Quality decision: '+scenario,async t=>{
  const timed=scenario.includes('expiry')
  let time=Date.now()
  const decisionTime=time+30_000
  const expiry=decisionTime+30*60_000
  if(timed)t.mock.method(Date,'now',()=>time)
  let account='synthetic-account'
  t.mock.method(LocalIntegrations.prototype,'consentIdentity',()=>account)
  t.mock.method(LocalIntegrations.prototype,'prepareCodex',()=>({env:{},cleanup(){}}))
  const windows=[]
  const opened=Promise.withResolvers(),release=Promise.withResolvers()
  const lintRace=scenario.startsWith('queued lint ')
  const holdDialog=scenario==='race' || scenario==='parallel manage' || scenario.endsWith('during decision')
  let queuedProbe
  const originalScenario=scenario.startsWith('original version ')
  const holdOriginalProbe=['original version stop','original version revoke','original version expiry',
    'original version account','original version evidence'].includes(scenario)
  let executorVersion='codex 1.0.0'
  let observeOriginal=false
  const originalProbes=[],sentVersions=[]
  let blockedProbe=false
  let probeCountdown=0
  const pause=()=>{opened.resolve();return release.promise}
  const sut=makeOperator(t,async ({mode})=>{
    windows.push(mode)
    if(mode==='offer'){
      if(timed)time=decisionTime
      return scenario==='ordinary'?'send':'allow'
    }
    if(mode==='resume' && holdDialog)return pause()
    if(mode==='resume')return scenario==='cancel'?'cancel':'resume'
    return 'cancel'
  },async()=>{
    // The final probe takes another 30 seconds after the operator's decision.
    if(timed && windows.length===1 && time===decisionTime)time+=30_000
    if(probeCountdown>0 && --probeCountdown===0 && await pause()==='blocked')throw new Error('Late fixture failure')
    if(blockedProbe)throw new Error('Unavailable fixture provider')
    if(observeOriginal && sut.task(id).stage==='quality' && sut.task(id).status==='running'){
      originalProbes.push(executorVersion)
      if(holdOriginalProbe)await pause()
      if(scenario==='original version error')throw new Error('Synthetic version failure')
      if(scenario==='original version missing')return {status:'ready'}
      if(scenario==='original version empty')return {status:'ready',version:'   '}
      return {status:scenario==='original version blocked'?'blocked':'ready',version:executorVersion}
    }
    return queuedProbe?.()
  },lintRace?'retry.js':undefined)
  const {app,projectId,settled,ui}=sut
  async function setDailyLimit(limit) {
    const {digest}=await app.command('settings.daily-preview',{limit})
    await app.command('settings.daily-apply',{limit,digest,confirm:true})
  }
  const capped=['unchanged limit','higher limit after failure','removed limit after failure','queued limit'].includes(scenario) ||
    scenario.includes('limited reservation')
  if(capped)await setDailyLimit(20)
  if(lintRace){
    mkdirSync(join(sut.instructionsRoot,'.codex'),{recursive:true})
    writeFileSync(join(sut.instructionsRoot,'.codex','review-policy.json'),JSON.stringify({version:1,lintRepairRules:['no-shadow']}))
  }
  const operator=operatorActions((name,input)=>app.command(name,input),ui,{foreground:true})
  const original=app.workflows.model.run.bind(app.workflows.model)
  const stages=[]
  let failed=false
  t.mock.method(app.workflows.model,'run',async input=>{
    if(input.cwd===sut.workspace.path)throw new Error('Independent fixture call')
    const stage=JSON.parse(input.prompt.split('\n\nTASK\n')[1].split('\n')[0]).stage
    stages.push(stage)
    if(stage==='quality')sentVersions.push(executorVersion)
    if(stage==='quality' && !failed && scenario==='evidence before send')await recordEvidence('during-preparation')
    input.localAttempt?.beforeSend({prompt:input.prompt,schema:input.schema,project:input.project,evidence:input.evidence})
    if(stage==='quality' && !failed){
      failed=true
      if(scenario==='evidence during send')await recordEvidence('during-quality')
      if(scenario==='locale during send')await app.command('factory.locale',{locale:'en'})
      if(scenario==='context during send'){
        // Promotion requires an idle activity. Simulate a concurrent context record in this fixture.
        const task=sut.task(id)
        app.store.put('context',{id:'concurrent-context',projectId,workspaceId:task.workspaceId,taskId:id,
          kind:'knowledge',statement:'Concurrent fixture context',evidence:[{path:'file.txt',digest:digest('after')}],
          instructionDigest:app.store.get('snapshots',task.snapshotId).digest})
      }
      if(scenario==='workspace unavailable during send')symlinkSync('file.txt',join(input.cwd,'quality-link'))
      const error=new Error('Selected model is at capacity')
      input.localAttempt?.capacity(error)
      throw error
    }
    return original(input)
  })
  const feedback=scenario==='feedback after failure'
    ?await app.command('feedback.save',{projectId,origin:'manual',status:'accepted',text:'Original fixture feedback'}):null
  const maxCallsPerProvider=scenario==='provider exhausted'?5:scenario==='one call left'?6:undefined
  const {id}=await operator.create(projectId,'feature',{maxCallsPerProvider,selection:{provider:'codex',activityModel:{model:'gpt-5'},
    ...(feedback && {feedbackIds:[feedback.id]})},
    goal:'Review the synthetic fixture',revision:'develop',workspaceBranch:'feature/DEMO-42',conduct:'automatic'})
  await settled(id,'awaiting_plan_approval')
  assert.deepEqual(windows,['offer'])
  if(timed)assert.equal(time,decisionTime+30_000)
  function recordEvidence(reference) {
    return app.command('task.evidence',{id,digest:sut.task(id).baseline,category:'unit',status:'pending',reference})
  }
  if(scenario.startsWith('evidence '))await recordEvidence('initial-history')
  if(scenario==='original version restored')executorVersion='codex 1.1.0'
  observeOriginal=originalScenario
  await operator.manage(projectId,id)
  if(holdOriginalProbe){
    await Promise.race([opened.promise,settled(id,'failed').then(()=>assert.fail('Missing original version probe'))])
    const before=app.store.events(id).filter(event=>event.type==='runtime_selected').length
    const used=(await app.command('settings.daily-preview',{})).current.used
    try {
      if(scenario==='original version stop')await app.command('task.stop',{id})
      if(scenario==='original version revoke')await app.command('task.local-revoke',{id,projectId})
      if(scenario==='original version expiry')time=expiry
      if(scenario==='original version account')account='another-account'
      if(scenario==='original version evidence')await recordEvidence('during-original-probe')
    } finally { release.resolve() }
    if(scenario==='original version stop'){
      const interrupted=await settled(id,'interrupted')
      assert.equal(interrupted.stage,'quality')
      assert.deepEqual(originalProbes,['codex 1.0.0'])
      assert.deepEqual(sentVersions,[])
      assert.equal(app.store.events(id).filter(event=>event.type==='runtime_selected').length,before)
      assert.equal((await app.command('settings.daily-preview',{})).current.used,used)
      assert.ok(!app.store.events(id).some(event=>event.type==='local_provider_consent' &&
        ['capacity','resumed','dispatched'].includes(event.data.action)))
      return
    }
  }
  const failure=await settled(id,'failed')
  observeOriginal=false
  if(originalScenario){
    assert.deepEqual(originalProbes,[executorVersion])
    assert.deepEqual(sentVersions,[executorVersion])
    executorVersion='codex 1.0.0'
    account='synthetic-account'
  }
  assert.equal(failure.stage,'quality')
  assert.equal(failure.error,'Selected model is at capacity')
  if(scenario==='resume')assert.equal(failure.validationEvidence,undefined)
  const consentEvents=()=>app.store.events(id).filter(item=>item.type==='local_provider_consent')
  const actions=()=>consentEvents().map(item=>item.data.action)
  const qualityAttemptIds=()=>app.store.events(id).filter(item=>item.type==='runtime_selected' && item.data.stage==='quality')
    .map(item=>item.data.attemptId)
  const initialAttempts=qualityAttemptIds()
  assert.equal(initialAttempts.length,1)
  assert.ok(initialAttempts[0])
  if(originalScenario){
    if(scenario==='original version stable'){
      assert.deepEqual(actions(),['allowed','capacity'])
      assert.equal(consentEvents().at(-1).data.attemptId,initialAttempts[0])
    }else{
      assert.equal(actions().includes('capacity'),false)
      assert.equal(actions().includes('resumed'),false)
    }
  }
  if(scenario.startsWith('evidence ')){
    assert.deepEqual(failure.validationEvidence.map(item=>item.reference),[
      'initial-history',scenario==='evidence before send'?'during-preparation':'during-quality'])
    assert.deepEqual(actions(),['allowed','invalidated'])
  }
  if(['locale during send','context during send'].includes(scenario))assert.deepEqual(actions(),['allowed','invalidated'])
  const dailyUsed=async()=> (await app.command('settings.daily-preview',{})).current.used
  const dailyBefore=await dailyUsed()
  let independentCalls=0
  async function reserveElsewhere() {
    const other=await app.command('task.create',{projectId,profile:'feature',workspaceId:sut.workspace.id,
      goal:'Reserve a call in an independent workspace'})
    assert.notEqual(other.cwd,failure.cwd)
    await app.command('task.start',{id:other.id})
    const stopped=await settled(other.id,'failed')
    assert.equal(stopped.error,'Independent fixture call')
    assert.equal(stopped.attempts,1)
    independentCalls++
    assert.equal(await dailyUsed(),dailyBefore+independentCalls)
  }
  if(scenario==='workspace unavailable during send'){
    try {
      assert.throws(()=>workspaceDigest(failure.cwd),/Symbolic links are not supported/)
      assert.deepEqual(actions(),['allowed','invalidated'])
      assert.equal(consentEvents().at(-1).data.attemptId,initialAttempts[0])
      await reserveElsewhere()
    } finally { unlinkSync(join(failure.cwd,'quality-link')) }
    assert.equal(workspaceDigest(failure.cwd),failure.baseline)
    assert.equal(sut.task(id).error,'Selected model is at capacity')
  }
  const confirmationsBeforeRetry=sut.received.length
  const reservationsNow=()=>app.store.events(id).filter(item=>item.type==='runtime_selected').length
  const reservations=reservationsNow()
  assert.equal(stages.filter(stage=>stage==='quality').length,1)
  const preview=await app.command('task.start-preview',{id,projectId,reviewDelegation:true})
  const input={id,projectId,startDigest:preview.startDigest}
  await assert.rejects(app.command('task.local-start',{...input,allow:true}),/Invalid local/)
  await assert.rejects(app.command('task.local-start',{...input,startDigest:'stale'}),/changed/)
  assert.equal(preview.selection.dailyStageCalls?.limit ?? null,capped?20:null)
  if(capped)assert.equal(preview.selection.dailyStageCalls.used,dailyBefore)
  else assert.equal(Object.hasOwn(preview.selection,'dailyStageCalls'),false)
  if(scenario==='higher limit after failure')await setDailyLimit(21)
  if(scenario==='removed limit after failure')await setDailyLimit(null)
  if(scenario==='added limit after failure')await setDailyLimit(20)
  if(timed)time=scenario==='expiry after failure'?expiry:expiry-1
  if(scenario==='revoke')await app.command('task.local-revoke',{id,projectId})
  if(scenario==='account changed')account='another-account'
  const changeLocale=()=>app.command('factory.locale',{locale:'en'})
  const promote=()=>app.command('context.promote',{taskId:id,kind:'decision',note:'Use the fixture source',paths:['file.txt']})
  if(scenario==='locale after failure')await changeLocale()
  if(scenario==='context after failure')await promote()
  if(feedback)await app.command('feedback.save',{...feedback,text:'Changed fixture feedback'})
  async function assertUncharged() {
    assert.equal(sut.task(id).attempts,failure.attempts)
    assert.equal(await dailyUsed(),dailyBefore+independentCalls)
    assert.equal(reservationsNow(),reservations)
    assert.equal(stages.filter(stage=>stage==='quality').length,1)
    assert.equal(actions().includes('dispatched'),false)
  }
  if(scenario==='ordinary start'){
    await app.command('task.start',{...input,reviewDelegation:true})
    await settled(id,'ready_for_manual_review')
    assert.deepEqual(actions(),['allowed','capacity','ordinary_start'])
    assert.deepEqual(stages.slice(-4),['quality','quality','review','understanding'])
    return
  }
  if(scenario==='provider exhausted' || scenario==='budget changed'){
    const {budget}=await app.command('task.inspect',{id})
    if(scenario==='provider exhausted'){
      assert.equal(budget.callsByProvider.codex,failure.limits.maxCallsPerProvider)
      assert.ok(failure.attempts<failure.limits.maxAttempts)
      await assert.rejects(app.command('task.start',{...input,reviewDelegation:true}),/budget exhausted/)
      assert.deepEqual(actions(),['allowed','capacity'])
      assert.deepEqual(await app.command('task.local-start',input),{started:false})
      assert.deepEqual(windows,['offer','ordinary'])
      await assertUncharged()
    }
    const increase={taskId:id,digest:budget.digest,limits:{maxCallsPerProvider:failure.limits.maxCallsPerProvider+1},note:'Approve one more fixture call'}
    await app.command('task.budget',increase)
    await assert.rejects(app.command('task.budget',increase),/Budget changed/)
    await assert.rejects(app.command('task.local-start',input),/changed/)
    await operator.manage(projectId,id)
    assert.equal(windows.at(-1),'ordinary')
    assert.equal(actions().includes('resumed'),false)
    await assertUncharged()
    return
  }
  if(scenario==='one call left'){
    assert.equal(reservations+1,failure.limits.maxCallsPerProvider)
    assert.deepEqual(await app.command('task.local-start',input),{started:true,id})
    const blocked=await settled(id,'blocked')
    assert.equal(blocked.stage,'review')
    assert.equal(blocked.budgetProvider,'codex')
    assert.equal(blocked.attempts,failure.attempts+1)
    assert.equal(await dailyUsed(),dailyBefore+1)
    assert.equal(reservationsNow(),reservations+1)
    assert.deepEqual(windows,['offer','resume'])
    assert.deepEqual(actions(),['allowed','capacity','resumed','dispatched'])
    assert.deepEqual(stages.slice(-2),['quality','quality'])
    return
  }
  if(scenario.startsWith('queued ') || scenario==='preparation evidence' || scenario==='routing evidence'){
    const workflows=app.workflows
    const queued=scenario.startsWith('queued ')
    let probeStart
    let lintAssessment
    if(queued)workflows.reserved.add(failure.cwd)
    else {
      const preparing=scenario==='preparation evidence'
      const target=preparing?workflows.workspaceDependencies:workflows.decisions
      const method=preparing?'check':'route'
      const original=target[method].bind(target)
      t.mock.method(target,method,async(...args)=>{
        const result=await original(...args)
        await recordEvidence('during-retry')
        return result
      },{times:1})
    }
    try {
      assert.deepEqual(await app.command('task.local-start',input),{started:true,id})
      if(queued){
        assert.equal(sut.task(id).status,'queued')
        if(scenario==='queued model' || scenario==='queued tier'){
          const activityModel=scenario==='queued model'?{model:'gpt-5.1'}:{model:'gpt-5',serviceTier:'fast'}
          await app.command('task.model',{id,activityModel})
          assert.ok(workflows.scheduledModel(id))
        }
        if(lintRace){
          assert.equal(failure.delegateLintFixes,true)
          assert.equal(failure.lintEvidence.validationIdentity,failure.workspaceValidation.identity)
          assert.deepEqual(failure.lintEvidence.paths,['retry.js'])
          const dependencies=workflows.workspaceDependencies
          const context=dependencies.context.bind(dependencies)
          t.mock.method(dependencies,'context',(...args)=>{
            const current=context(...args)
            return {...current,identity:digest([current.identity,'changed installation'])}
          })
          lintAssessment=t.mock.method(workflows,'assessActivityLint',async task=>({
            evidence:{baseline:task.baseline,status:'errors',paths:['retry.js'],errors:1,warnings:0,onChangedLines:1,
              diagnostics:[{path:'retry.js',line:1,column:1,severity:2,changed:true,rule:'no-shadow',message:'Shadowed name'}]},
            changes:scenario==='queued lint autofix'?[{path:'retry.js',content:'fixed'}]:[],
          }))
        }
        if(scenario==='queued limit')await setDailyLimit(21)
        if(scenario==='queued expiry')time=expiry
        if(scenario==='queued account')account='another-account'
        if(scenario.startsWith('queued version ')){
          probeStart=sut.probes.length
          queuedProbe=async()=>{
            if(scenario==='queued version stop')await app.command('task.stop',{id})
            if(scenario==='queued version revoke')await app.command('task.local-revoke',{id,projectId})
            if(scenario==='queued version missing')return {status:'ready'}
            return {status:scenario==='queued version blocked'?'blocked':'ready',
              version:scenario==='queued version changed'?'codex 1.1.0':'codex 1.0.0'}
          }
        }
        if(scenario==='queued stop'){
          const {operatorDigest}=await app.command('task.inspect',{id})
          await app.command('task.stop',{id,projectId,operatorTaskId:id,operatorDigest})
        }
      }
    } finally {
      if(queued){workflows.reserved.delete(failure.cwd);workflows.pump()}
    }
    if(scenario==='queued version stable'){
      await assertResumed()
      assert.deepEqual(sut.probes.slice(probeStart),['codex'])
      return
    }
    const interrupted=scenario==='queued stop' || scenario==='queued version stop'
    const stopped=await settled(id,interrupted?'interrupted':'failed')
    if(queuedProbe){
      assert.deepEqual(sut.probes.slice(probeStart),['codex'])
      queuedProbe=undefined
    }
    if(!interrupted)assert.match(stopped.error,/Local authorization changed/)
    if(!queued)assert.equal(stopped.validationEvidence.at(-1).reference,'during-retry')
    if(lintRace){
      assert.notEqual(stopped.workspaceValidation.identity,failure.workspaceValidation.identity)
      assert.equal(lintAssessment.mock.callCount(),0)
      assert.equal(stopped.stage,'quality')
      assert.deepEqual(stopped.proposalIds,failure.proposalIds)
      assert.deepEqual(stopped.lintEvidence,failure.lintEvidence)
      assert.equal(stopped.localLintRepair,undefined)
      assert.equal(readFileSync(join(failure.cwd,'retry.js'),'utf8'),'after')
      assert.equal(app.store.events(id).some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type)),false)
      assert.equal(stages.includes('remediate'),false)
    }
    assert.deepEqual(actions(),['allowed','capacity','resumed'])
    assert.deepEqual(windows,['offer','resume'])
    await assertUncharged()
    await operator.manage(projectId,id)
    assert.deepEqual(windows,['offer','resume','ordinary'])
    await assertUncharged()
    return
  }
  const parallel=scenario.startsWith('parallel ')
  const previewInput={id,projectId,reviewDelegation:true}
  async function assertBlockedPreview() {
    blockedProbe=true
    try {
      const {blocked}=await app.command('task.start-preview',previewInput)
      assert.ok(blocked.some(item=>item.stage==='quality' && item.provider==='codex' && item.reason==='probe_failed'))
    } finally { blockedProbe=false }
  }
  if(scenario==='parallel validation'){
    // The check owns its controller through the final report write.
    const checking=app.command('task.validation-check',{id})
    assert.ok(app.workflows.workspaceDependencies.checks.has(id))
    const competing=app.command('task.local-start',input)
    const repeated=app.command('task.validation-check',{id})
    await Promise.all([checking,assert.rejects(competing,/validation is active/),assert.rejects(repeated,/validation is active/)])
    assert.deepEqual(actions(),['allowed','capacity'])
    await assertUncharged()
  }
  if(scenario==='parallel late preview'){
    probeCountdown=1
    const earlier=app.command('task.start-preview',previewInput)
    await Promise.race([opened.promise,earlier.then(()=>assert.fail('Probe finished before the barrier'))])
    const newer=await app.command('task.start-preview',previewInput)
    assert.deepEqual(newer.blocked,[])
    assert.equal(newer.startDigest,input.startDigest)
    release.resolve('blocked')
    assert.ok((await earlier).blocked.length)
    assert.deepEqual(actions(),['allowed','capacity'])
    await assertUncharged()
  }
  if(scenario.endsWith('reservation during blocked preview')){
    probeCountdown=1
    const checking=app.command('task.start-preview',previewInput)
    await Promise.race([opened.promise,checking.then(()=>assert.fail('Expected a pending provider probe'))])
    await reserveElsewhere()
    release.resolve('blocked')
    const result=await checking
    assert.ok(result.blocked.some(item=>item.stage==='quality' && item.reason==='probe_failed'))
    assert.deepEqual(actions(),capped?['allowed','capacity']:['allowed','capacity','unavailable'])
    await assertUncharged()
  }
  if(scenario==='blocked preview'){
    await assertBlockedPreview()
    assert.deepEqual(actions(),['allowed','capacity','unavailable'])
    await assertUncharged()
  }
  const previewBarrier=['disconnect during preview','revoke during preview','parallel preview'].includes(scenario)
  const finalBarrier=scenario.endsWith('during final probe')
  if(scenario==='parallel manage'){
    const prompted=Promise.withResolvers(),cancel=Promise.withResolvers()
    const commands=[]
    const assistant=dispatch({scope:()=>[projectId],command:(name,data)=>{
      commands.push(name)
      return app.command(name,data)
    },ui:{...ui,confirm:()=>{prompted.resolve();return cancel.promise}}},'factory_decision',{projectId,id})
    await Promise.race([prompted.promise,assistant.then(()=>assert.fail('Expected ordinary confirmation'))])
    assert.equal(commands.includes('task.local-revoke'),false)
    assert.deepEqual(actions(),['allowed','capacity'])
    const owner=operator.manage(projectId,id)
    await Promise.race([opened.promise,owner.then(()=>assert.fail('Expected the resume decision'))])
    const selected=digest(sut.task(id))
    await assert.rejects(operator.manage(projectId,id),/already active/)
    await assert.rejects(app.command('task.validation-check',{id}),/already active/)
    assert.equal(digest(sut.task(id)),selected)
    cancel.resolve(false)
    await assert.rejects(assistant,Closed)
    assert.equal(commands.includes('task.start'),false)
    assert.equal(commands.includes('task.local-revoke'),false)
    await assertBlockedPreview()
    assert.deepEqual(actions(),['allowed','capacity'])
    await assertUncharged()
    release.resolve('resume')
    assert.equal(await owner,id)
  }else if(holdDialog || previewBarrier || finalBarrier){
    const request=new AbortController()
    probeCountdown=previewBarrier?1:finalBarrier?2:0
    const first=app.command('task.local-start',input,undefined,request.signal)
    await Promise.race([opened.promise,first.then(()=>assert.fail('Decision finished before the barrier'))])
    assert.deepEqual(windows,previewBarrier?['offer']:['offer','resume'])
    await assert.rejects(app.command('task.local-start',input),/already active/)
    await assert.rejects(app.command('task.local-start',{...input,startDigest:'stale'}),/already active/)
    if(parallel){
      const ordinary={...input,reviewDelegation:true}
      await assert.rejects(app.command('task.start',{...ordinary,startDigest:'stale'}),/selection changed/)
      await assert.rejects(app.command('task.stop',{id,projectId,operatorTaskId:id,operatorDigest:'stale'}),/Activity changed/)
      await assert.rejects(app.command('task.start',ordinary),/already active/)
      await assert.rejects(app.command('task.start',{id}),/already active/)
      assert.deepEqual(actions(),['allowed','capacity'])
      await assertUncharged()
    }
    if(scenario==='race' || scenario.startsWith('revoke during '))await app.command('task.local-revoke',{id,projectId})
    if(scenario.startsWith('disconnect '))request.abort()
    if(scenario.startsWith('locale '))await changeLocale()
    if(scenario==='context during decision')await promote()
    if(scenario==='expiry during decision')time=expiry
    if(scenario==='limit during final probe')await setDailyLimit(20)
    if(scenario.endsWith('reservation during final probe'))await reserveElsewhere()
    release.resolve('resume')
    if(parallel)assert.deepEqual(await first,{started:true,id})
    else {
      if(['limit during final probe','limited reservation during final probe'].includes(scenario)){
        await assert.rejects(first,/Daily budget changed/)
      }else await assert.rejects(first)
      assert.deepEqual(windows,previewBarrier?['offer']:['offer','resume'])
    }
  }else await operator.manage(projectId,id)
  async function assertResumed() {
    const done=await settled(id,'ready_for_manual_review')
    assert.deepEqual(windows,['offer','resume'])
    assert.equal(sut.received.length,confirmationsBeforeRetry)
    assert.deepEqual(stages.slice(-4),['quality','quality','review','understanding'])
    assert.equal(done.attempts,failure.attempts+3)
    assert.equal(await dailyUsed(),dailyBefore+independentCalls+3)
    assert.equal(done.results.filter(record=>record.stage==='review').length,1)
    const events=consentEvents()
    assert.deepEqual(events.map(item=>item.data.action),['allowed','capacity','resumed','dispatched'])
    const attempts=qualityAttemptIds()
    assert.equal(attempts.length,2)
    assert.equal(attempts[0],initialAttempts[0])
    assert.ok(attempts.every(Boolean))
    assert.notEqual(attempts[0],attempts[1])
    assert.deepEqual(events.slice(1).map(item=>item.data.attemptId),[attempts[0],attempts[0],attempts[1]])
    assert.doesNotMatch(JSON.stringify(events),/synthetic-account|auth.json|fixture-secret/)
    await assert.rejects(app.command('task.local-start',input))
    assert.equal(app.store.list('publications').length,0)
  }
  if(scenario==='resume' || scenario==='original version stable' || scenario==='unchanged limit' || scenario==='before expiry' || parallel)await assertResumed()
  else{
    async function assertNoRetry() {
      assert.equal(sut.task(id).status,'failed')
      assert.equal(actions().includes('resumed'),false)
      await assertUncharged()
    }
    await assertNoRetry()
    if(originalScenario || scenario.endsWith('after failure') || scenario.startsWith('evidence ') ||
        ['locale during send','context during send','workspace unavailable during send'].includes(scenario)){
      assert.deepEqual(windows,['offer','ordinary'])
    }
    if(['revoke','account changed','ordinary','blocked preview','reservation during blocked preview'].includes(scenario))assert.equal(windows.at(-1),'ordinary')
    if(scenario==='cancel' || holdDialog || previewBarrier || finalBarrier){
      await operator.manage(projectId,id)
      assert.equal(windows.at(-1),'ordinary')
      await assertNoRetry()
    }
  }
})

for(const conduct of ['automatic','assisted'])test(conduct+' implementation waits for the plan, applies its proposal and stops for human review',async t=>{
  const {operator,projectId,settled,app,received}=makeOperator(t)
  const {id}=await operator().create(projectId,'feature',{selection:{provider:'gemini'},goal:'Update fixture',
    revision:'develop',workspaceBranch:'feature/DEMO-2',conduct})
  const plan=await settled(id,'awaiting_plan_approval')
  assert.equal(!!plan.autoConduct,false)
  assert.equal(plan.limits.maxCallsPerProvider,18)
  assert.equal(plan.limits.maxRemediationRounds,3)
  const inbox=()=>app.command('factory.inbox',{projectId})
  const [row]=await inbox()
  assert.ok(row.unread)
  const receipt={id,projectId,revision:row.revision}
  await app.command('factory.acknowledge',receipt)
  assert.equal((await inbox())[0].unread,false)
  await operator().manage(projectId,id)
  assert.equal(received.at(-1).packet.conduct,conduct)
  const done=await settled(id,'ready_for_manual_review')
  assert.equal(done.plan.approval.conduct,conduct)
  assert.equal(done.autoConduct,conduct==='automatic')
  assert.equal(readFileSync(join(done.cwd,'file.txt'),'utf8'),'after')
  assert.equal((await inbox())[0].unread,true)
  await assert.rejects(app.command('factory.acknowledge',receipt),/Refresh/)
  assert.equal(app.store.list('publications').length,0)
})

for(const locale of ['pt-BR','en'])test('local feedback shows preferences and requires individual confirmation in '+locale,async t=>{
  const {app,projectId,ui}=makeOperator(t)
  const current=app.store.list('tasks')[0]
  await app.command('task.validation-check',{id:current.id})
  const task=app.store.get('tasks',current.id)
  task.feedbackProtocol=1
  const instructions=app.workflows.instructionStatus(task)
  const feedback={assessments:[{id:'1',kind:'comment',intent:'coverage',observed:'zero',intended:'zero',impact:'preserve'}]}
  const plan={paths:['result.txt'],feedback,baseline:task.baseline,instructionDigest:instructions.digest}
  const sent=[],dialogs=[]
  const en=locale==='en'
  let accept=true
  const proposal={id:'proposal',taskId:task.id,target:'workspace',status:'pending',digest:'proposal-digest',title:'Fixture',changes:[{path:'result.txt',after:'zero'}]}
  const command=async(name,input)=>{
    if(name==='task.inspect')return {task,proposals:[proposal],operatorDigest:'operator-digest',modelPreview:[],budget:{},instructions:{...instructions,changed:false}}
    sent.push({name,input})
    return task
  }
  const operator=operatorActions(command,{...ui,tr:(pt,english)=>en?english:pt,entry:()=> 'Fixture approval',
    choose:(_,items)=>items.some(([key])=>key==='approve')?'approve':items[0][0],
    confirm:(label,packet)=>{dialogs.push({label,packet});return accept}})
  const modes={manual:'Manual',assisted:en?'Assisted':'Assistida',automatic:en?'Automatic':'Automática'}
  for(const [conduct,mode] of Object.entries(modes))for(const revised of [false,true]){
    Object.assign(task,{status:'awaiting_plan_approval',stage:'plan',plan:{...plan,digest:digest(plan)},
      requestedConduct:revised?'manual':conduct,autoConduct:revised && conduct==='automatic',
      assistedConduct:revised && conduct==='assisted',delegateProposals:revised && conduct!=='manual',
      delegateLintFixes:revised,planRevisions:revised?[{plan:{approval:{digest:'prior'}}}]:[]})
    const before=sent.length
    accept=false
    await operator.manage(projectId,task.id)
    assert.equal(sent.length,before)
    accept=true
    await operator.manage(projectId,task.id)
    assert.equal(sent.length,before+1)
    const {label,packet}=dialogs.at(-1)
    assert.match(label,en?/confirm each proposal separately/:/confirmar cada proposta separadamente/)
    assert.equal(packet.conductPreference,conduct)
    assert.equal(packet.delegation,undefined)
    assert.ok(packet.feedbackNotice.includes((en?'Conduct preference':'Preferência de condução')+' · '+mode))
    assert.match(packet.feedbackNotice,en?/confirm each proposal before application, including ESLint fixes/:/confirmar cada proposta antes da aplicação, inclusive as correções do ESLint/)
    assert.doesNotMatch(label,/displayed permissions|Approve plan, proposals|permissões exibidas|Aprovar plano, propostas/)
    const {name,input}=sent.at(-1)
    assert.equal(name,'task.approve-plan')
    assert.equal(input.digest,task.plan.digest)
    assert.equal(input.conduct,revised?undefined:conduct)
    assert.equal(input.contractDecision,undefined)
    assert.doesNotMatch(input.note,/existing permissions|plan and delegation/)
    if(revised || conduct!=='manual')assert.match(input.note,en?/separate human confirmation/:/confirmação humana separada/)
  }
  task.status='awaiting_changes_approval'
  task.stage='execute'
  task.plan.approval={digest:task.plan.digest}
  const before=sent.length
  accept=false
  await operator.manage(projectId,task.id)
  assert.equal(sent.length,before)
  accept=true
  await operator.manage(projectId,task.id)
  assert.equal(sent.length,before+1)
  assert.equal(sent.at(-1).name,'proposal.decide')
  assert.deepEqual(sent.at(-1).input.feedbackMatch,{confirmed:true,planDigest:task.plan.digest,proposalDigest:proposal.digest})
  assert.equal(sent.at(-1).input.delegated,undefined)
  assert.equal(dialogs.at(-2).packet.proposalDigest,proposal.digest)
})

test('local feedback approval separates the contract decision and honors cancellation',async t=>{
  const {app,projectId,ui,task}=makeOperator(t)
  const current=app.store.list('tasks')[0]
  const assessment={id:'1',kind:'comment',intent:'mixed',observed:'before',intended:'after',impact:'change',support:['file.txt:1'],contrary:[]}
  const plan={paths:['result.txt'],feedback:{assessments:[assessment],selection:'fixture'},baseline:current.baseline}
  Object.assign(current,{feedbackProtocol:1,status:'awaiting_plan_approval',stage:'plan',plan:{...plan,digest:digest(plan)}})
  app.store.put('tasks',current)
  const sent=[]
  const command=async(name,input)=>{
    if(name==='task.approve-plan'){sent.push(input);return task(current.id)}
    return app.command(name,input)
  }
  for(const accept of [false,true]){
    const labels=[]
    const operator=operatorActions(command,{...ui,entry:()=> 'Reviewed behavior',confirm:label=>{
      labels.push(label);return !label.includes('public contract') || accept
    }})
    await operator.manage(projectId,current.id)
    assert.match(labels[0],/public contract/)
    assert.equal(sent.length,Number(accept))
  }
  assert.deepEqual(sent[0].contractDecision,{confirmed:true,digest:current.plan.digest,reason:'Reviewed behavior'})
})

test('PR fix pins a selected comment, rejects duplicate work and stops when feedback changes',async t=>{
  const {root,app,projectId,repository,ui,settled}=makeOperator(t,undefined,undefined,'result.txt')
  const run=app.workflows.model.run.bind(app.workflows.model)
  t.mock.method(app.workflows.model,'run',async input=>{
    const output=await run(input)
    if(input.schema?.properties.feedbackAssessment)output.result.feedbackAssessment=[{id:'1',kind:'comment',intent:'coverage',
      applicability:'applicable',observed:'before',intended:'before',coverage:'Check the existing value',impact:'preserve',
      explanation:'The unchanged fixture supplies the observable value.',support:['file.txt:1'],contrary:[],matchesPlan:true}]
    return output
  })
  const url='https://github.com/example/fixture/pull/7'
  const remote='https://github.com/example/fixture.git'
  git(repository,['remote','add','origin',remote])
  const directory=join(root,'pull')
  git(root,['clone','--no-hardlinks',repository,directory])
  const baseSha=git(directory,['rev-parse','HEAD'])
  writeFileSync(join(directory,'pending.txt'),'pending')
  git(directory,['add','pending.txt'])
  git(directory,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-am','Synthetic'])
  const headSha=git(directory,['rev-parse','HEAD'])
  let body='Cover the before value'
  app.connectors.resolve=async()=>({provider:'github',kind:'pull',url,pull:{state:'open',head:{sha:headSha}},
    reviews:[{id:1,kind:'comment',body},{id:2,kind:'comment',body:'Other comment'}]})
  const command=async(name,input)=>{
    if(name!=='git.prepare-imported-pr')return app.command(name,input)
    const snapshot={id:input.sourceImportId,projectId,remote,directory,sourceImportId:input.sourceImportId,pullUrl:url,
      baseSha,headSha,mergeBase:baseSha,baseBranch:'develop',headBranch:'feature'}
    return app.store.put('git-snapshots',{...snapshot,digest:digest(snapshot)})
  }
  const operator=operatorActions(command,ui)
  const create=()=>operator.create(projectId,'pr-fix',{selection:{provider:'gemini'},goal:'Check feedback',url,commentIds:['1']})
  const {id}=await create()
  const plan=await settled(id,'awaiting_plan_approval')
  assert.equal(plan.source.items[0].reviews.length,1)
  assert.equal(plan.source.feedback.headSha,headSha)
  assert.equal((await create()).status,'existing_activity')
  assert.equal(plan.plan.feedback.assessments[0].intent,'coverage')
  body='Edited feedback'
  await assert.rejects(operator.manage(projectId,id),/feedback or HEAD changed/)
  const blocked=await settled(id,'awaiting_plan_approval')
  assert.equal(blocked.plan.approval,undefined)
  assert.equal(blocked.attempts,1)
})

test('authorized Codex repair repeats a single incomplete round with all claimed paths',async t=>{
  const {app,projectId,operator,settled,calls,received}=makeOperator(t)
  const run=app.workflows.model.run.bind(app.workflows.model)
  app.workflows.model.run=async input=>{
    const output=await run(input)
    if(calls.length===1){
      output.result.paths.push('other.txt')
      output.result.planDetails.patternChecks.push({...output.result.planDetails.patternChecks[0],path:'other.txt'})
    }
    if(calls.length===2)output.result.paths=['file.txt','other.txt']
    if(calls.length===3){
      output.result.paths=['file.txt','other.txt']
      output.result.proposals=[{title:'Together',reason:'Repair omission',changes:[
        {path:'file.txt',content:'after'},{path:'other.txt',content:'fixture'}]}]
    }
    return output
  }
  const {id}=await operator().create(projectId,'feature',{selection:{provider:'codex'},goal:'Update fixture',
    revision:'develop',workspaceBranch:'feature/DEMO-3',conduct:'manual',maxCallsPerProvider:8,retryIncomplete:true,serviceTier:'fast'})
  const plan=await settled(id,'awaiting_plan_approval')
  assert.equal(plan.project.activityModel.serviceTier,'fast')
  assert.ok(received.some(item=>item.packet.selection?.retryIncomplete))
  await operator().manage(projectId,id)
  const pending=await settled(id,'awaiting_changes_approval')
  assert.equal(calls.length,3)
  assert.equal(pending.proposalRepairs.length,1)
  assert.equal(app.store.get('proposals',pending.proposalIds[0]).changes.length,2)
  assert.equal(readFileSync(join(pending.cwd,'file.txt'),'utf8'),'before')
})

test('merge conflict activity proposes a resolution and leaves the original checkout intact',async t=>{
  const {operator,repository,projectId,settled,calls,app}=makeOperator(t)
  git(repository,['checkout','-b','incoming'])
  writeFileSync(join(repository,'file.txt'),'incoming change\n')
  git(repository,['commit','-am','Incoming'])
  git(repository,['checkout','develop'])
  writeFileSync(join(repository,'file.txt'),'local change\n')
  git(repository,['commit','-am','Local'])
  const {id}=await operator().create(projectId,'merge-conflict',{selection:{provider:'gemini'},goal:'Resolve',
    revision:'develop',mergeRevision:'incoming',workspaceBranch:'feature/DEMO-4',conduct:'manual'})
  const plan=await settled(id,'awaiting_plan_approval')
  assert.equal(plan.kind,'merge-conflict')
  assert.ok(plan.plan.merge.digest)
  await operator().manage(projectId,id)
  const pending=await settled(id,'awaiting_changes_approval')
  assert.ok(calls.every(call=>call.prompt.includes('incoming change')))
  assert.equal(app.store.get('proposals',pending.proposalIds[0]).changes[0].after,'after')
  assert.equal(git(repository,['status','--porcelain']),'')
})
