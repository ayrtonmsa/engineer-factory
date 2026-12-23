import assert from 'node:assert/strict'
import {join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {makeSut} from './parity-fixture.mjs'
import {digest,git,workspaceDigest,writeJson} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {prepareProposal,decideProposal,proposalDigest} from '../src/proposals.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {createClient} from '../factory/client-setup.mjs'

export function fixture(t,providerReadiness=async()=>({status:'ready'}),results=[]){
  const sut=makeSut(t,results,providerReadiness)
  const projects=[]
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={command:(...args)=>sut.app.command(...args),scope:()=>projects,grant:id=>projects.push(id),ui}
  return {...sut,ctx,projects,ui,call:(name,args={})=>dispatch(ctx,'factory_'+name,args)}
}

export const recovery=['capabilities','diagnose','revise_plan','answer','evidence','budget','change_model','resume']

export function taskFromPrompt({prompt}){
  return JSON.parse(prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
}

export function assertBlockedBeforeDispatch(app,queued,reason){
  const events=app.store.events(queued.id)
  assert(!events.some(event=>event.type==='runtime_selected'))
  const blocks=events.filter(event=>event.type==='blocked')
  assert.deepEqual(blocks.map(({data})=>[data.reason,data.stage]),[[reason,queued.stage]])
}

export function reviewRequiringDecision(title,rootCauseKey){
  return {summary:'Synthetic review',paths:[],questions:[],proposals:[],validationGaps:[],findings:[{
    title,rootCauseKey,severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Require an explicit decision'}]}
}

export async function failingFocusedTestRunner(){
  return {exitCode:1,durationMs:1,stdout:'AssertionError: synthetic failure',stderr:''}
}

export function recordTriageProviders(app,summary){
  const run=app.workflows.model.run.bind(app.workflows.model)
  const providers=[]
  app.workflows.model.run=async input=>{
    if(!input.evidence?.testTriage)return run(input)
    providers.push(input.project.provider)
    return {result:{summary,failures:[]}}
  }
  app.workflows.focusedTestRunner=failingFocusedTestRunner
  return providers
}

export async function runQueuedRecovery(app){
  app.workflows.concurrency=1
  app.workflows.pump()
  for(let i=0;i<500 && !app.isIdle();i++)await delay(20)
  assert(app.isIdle())
}

export async function recoveryFixture(t,providerReadiness,results=[]){
  const sut=fixture(t,providerReadiness,results)
  const {app,task,project,projects,ctx}=sut
  projects.push(project.id)
  ctx.client=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),projects)
  const activity={projectId:project.id,id:task.id}
  const requests=[]
  const send=ctx.command
  ctx.command=async(name,input)=>{requests.push(name);return send(name,input)}
  // Keep queued work observable without dispatching any provider attempt.
  app.workflows.concurrency=0
  const read=()=>app.store.get('tasks',task.id)
  const save=patch=>app.store.put('tasks',{...read(),...patch})
  // Take ownership of the initial check before the creation microtask can start another one.
  const report=await app.command('task.validation-check',{id:task.id})
  assert.equal(report.status,'checked')
  assert.equal(report.baseline,read().baseline)
  assert.deepEqual(read().workspaceValidation,report)
  assert.equal(app.workflows.workspaceDependencies.checks.has(task.id),false)
  return {...sut,activity,requests,read,save}
}

export async function recoveryWithPausedFinalProbe(t){
  const entered=Promise.withResolvers(),release=Promise.withResolvers()
  const probes=[]
  const sut=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    // These single-provider scenarios probe once for preview and once for execution.
    if(probes.length===2){entered.resolve();await release.promise}
    return {status:'ready'}
  })
  return {...sut,entered,release,probes}
}

export function displayedExecution({details}){
  const preview=details.preview??details
  assert.equal(preview.startDigest,digest(preview.selection))
  return preview
}

export const operations={
  revise_plan:{command:'task.revise-plan',fields:{note:'Reconsider fixture scope'},patch:{status:'awaiting_plan_approval',plan:{digest:'fixture-plan',paths:['file.txt']}}},
  answer:{command:'task.answer',fields:{text:'Private fixture answer'},patch:{status:'awaiting_answers',questions:['Private fixture question']}},
  evidence:{command:'task.evidence',fields:{category:'unit',status:'passed',reference:'fixture-run-1',suite:'fixture-suite',environment:'fixture-environment',revision:'a'.repeat(40)},patch:{}},
  budget:{command:'task.budget',fields:{limits:{tokens:10000000},note:'Fixture budget decision'},patch:{}},
  resume:{command:'task.start',fields:{},patch:{status:'interrupted'}}
}

export async function lintRecoveryFixture(t,name,providerReadiness){
  const sut=await recoveryFixture(t,providerReadiness)
  const {app,activity,read,save,repository}=sut
  const task=read()
  const stage=name==='resume'?'quality':'review'
  const stageIndex=task.stages.indexOf(stage)
  assert(stageIndex>=0)
  writeFileSync(join(task.cwd,'fixture.js'),'const fixture = 1\n')
  const baseline=workspaceDigest(task.cwd)
  save({baseline})
  const validation=await app.command('task.validation-check',{id:task.id})
  assert.equal(validation.status,'checked')
  assert.equal(validation.baseline,baseline)
  assert.equal(app.workflows.workspaceDependencies.checks.has(task.id),false)
  const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini'},
    stageDefaults:{remediate:{provider:'gemini',model:'gemini-fixture',reasoning:'auto'}}}}
  save({...operations[name].patch,stage,stageIndex,project,lintBeforeReview:true,risk:'yellow',
    plan:{digest:'fixture-plan',approval:{digest:'fixture-plan'},paths:['fixture.js']}})
  const enableRepair=()=>{
    writeJson(join(repository,'.codex/review-policy.json'),{version:1,lintRepairRules:['no-shadow']})
    const frozen=snapshot(project)
    assert(frozen.files.some(file=>file.path==='.codex/review-policy.json'))
    app.store.put('snapshots',frozen)
    save({snapshotId:frozen.id})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
  }
  return {...sut,enableRepair,project,input:{...activity,...operations[name].fields},
    previewInput:{...activity,reviewDelegation:true,...(name==='answer' && {recoveryAction:'task.answer'})}}
}

export async function postExecuteTriageFixture(t,unavailable=new Set()){
  const probes=[],results=[]
  const sut=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable.has(provider)?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  },results)
  return {...sut,probes,results}
}

export function postExecuteTriageProject(app,repository,task,pathPattern,lint=false){
  const directory=join(repository,'skills','repo-simplify')
  mkdirSync(directory,{recursive:true})
  writeFileSync(join(directory,'SKILL.md'),'Synthetic simplification')
  const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern}
  if(lint)writeJson(join(repository,'.codex/review-policy.json'),{version:1,lintRepairRules:['no-shadow']})
  const project={...task.project,instructionPaths:['AGENTS.md','skills'],testRecipes:{isolated:recipe},
    providerPolicy:{provider:'codex',stages:{'test-triage':'gemini',...(lint && {remediate:'claude'})}}}
  const frozen=snapshot(project)
  if(lint)assert(frozen.files.some(file=>file.path==='.codex/review-policy.json'))
  app.store.put('snapshots',frozen)
  return {project,frozen}
}

export function approvedRecoveryPlan(task,{openApi=false,other=false,implementation=['file.txt'],instructionDigest,patternChecks,deletionPaths}={}){
  const topic=(required,path)=>({status:required?'required':'not_applicable',reason:'Fixture scope',
    paths:required?[path]:[],targets:required?['Fixture contract']:[],evidence:['file.txt']})
  const documentation={openApi:topic(openApi,'api.yaml'),other:topic(other,'guide.md')}
  const body={baseline:task.baseline,summary:'Fixture plan',externalArtifacts:[],documentation,
    ...(instructionDigest && {instructionDigest}),paths:[...implementation,...documentation.openApi.paths,...documentation.other.paths],
    ...((patternChecks || deletionPaths) && {details:{...(patternChecks && {patternChecks}),...(deletionPaths && {deletionPaths})}})}
  const key=digest(body)
  return {...body,digest:key,approval:{digest:key,note:'Fixture approval'}}
}

export async function guidePlanningFixture(t){
  const probes=[],unavailable=new Set(),results=[]
  const sut=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable.has(provider)?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  },results)
  const {activity,read,save,ctx}=sut
  const task=read()
  mkdirSync(join(task.cwd,'docs'))
  writeFileSync(join(task.cwd,'docs','HOW_TO_USE.md'),'Fixture guide')
  writeFileSync(join(task.cwd,'docs','OTHER.md'),'Second fixture guide')
  git(task.cwd,['add','docs/HOW_TO_USE.md','docs/OTHER.md'])
  git(task.cwd,['commit','-m','Fixture guide'])
  save({requestedConduct:'automatic',baseline:workspaceDigest(task.cwd),baseSha:git(task.cwd,['rev-parse','HEAD']),
    project:{...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini'}}}})
  const {documentation}=approvedRecoveryPlan(read())
  results.push({summary:'Plan the fixture change',paths:['file.txt'],documentation,questions:[],findings:[],proposals:[],validationGaps:[]})
  const input={...activity,reviewDelegation:true,assistantClient:ctx.client}
  return {...sut,probes,unavailable,input}
}

export async function omitFixtureGuide(app,task){
  const frozen=app.store.get('snapshots',task.snapshotId)
  const plan=approvedRecoveryPlan(task,{other:true,instructionDigest:frozen.digest})
  const stageIndex=task.stages.indexOf('documentation-check')+1
  assert(stageIndex>0)
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{
    title:'Document the fixture',reason:'Reconcile the approved guide',changes:[{path:'guide.md',content:'Fixture guide'}]
  },plan.documentation.other.paths)
  app.store.put('tasks',{...task,plan,documentation:plan.documentation,stage:'documentation',stageIndex,
    stages:task.stages.toSpliced(stageIndex,0,'documentation'),status:'awaiting_changes_approval',
    proposalIds:[...task.proposalIds,proposal.id]})
  await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'reject',note:'Omit this guide'})
  assert.equal(app.store.get('tasks',task.id).status,'revision_required')
  const input={taskId:task.id,acceptRuntime:true,note:'Continue without the rejected guide'}
  const preview=await app.command('task.documentation-omit-preview',{taskId:task.id})
  await assert.rejects(app.command('task.omit-documentation',{...input,digest:'stale'}),/Confirm/)
  const next=await app.command('task.omit-documentation',{...input,digest:preview.digest})
  assert.equal(next.status,'queued')
  assert.equal(next.stage,'quality')
  assert(next.proposalIds.includes(proposal.id))
  assert.equal(app.store.get('proposals',proposal.id).status,'rejected')
  assert.equal(next.documentationDecisions[0].proposalId,proposal.id)
  assert.equal(next.documentationDecisions[0].proposalDigest,proposal.digest)
  assert.equal(next.documentationDecisions[0].baseline,task.baseline)
  return next
}

export async function hookRecoveryFixture(t,providerReadiness,results=[],{implementation=['file.txt'],other=true}={}){
  const sut=await recoveryFixture(t,providerReadiness,results)
  const {app,read,save,repository}=sut
  for(const name of ['repo-simplify','repo-delivery-understanding']){
    const directory=join(repository,'skills',name)
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Fixture '+name)
  }
  const selected={...read().project,instructionPaths:['AGENTS.md','skills']}
  const frozen=snapshot(selected)
  app.store.put('snapshots',frozen)
  save({project:selected,snapshotId:frozen.id})
  const task=read()
  assert.equal(app.workflows.instructionStatus(task).changed,false)
  const plan=approvedRecoveryPlan(task,{implementation,other})
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{
    title:'Approved fixture change',reason:'Prepare the reviewed fixture',changes:[{path:implementation[0],content:'reviewed'}]
  },plan.paths)
  const applied=decideProposal(app.store,proposal,'approve',proposal.digest,'Approve the synthetic change')
  assert.equal(applied.status,'applied')
  assert.equal(applied.digest,proposalDigest(applied))
  const baseline=workspaceDigest(task.cwd)
  const stage='review'
  const project={...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',documentation:'claude'},
    stageDefaults:{remediate:{provider:'gemini',model:'gemini-fixture'},documentation:{provider:'claude',model:'claude-fixture'}}}}
  const nativeHookCheckpoint={stage,baseline,applied:[{id:applied.id,digest:applied.digest}]}
  save({status:'failed',stage,stageIndex:task.stages.indexOf(stage),baseline,project,plan,
    documentation:plan.documentation,
    autoConduct:true,delegateProposals:true,lintBeforeReview:false,testBeforeReview:false,
    proposalIds:[applied.id],nativeHookCheckpoint})
  assert(read().stageIndex>=0)
  assert.doesNotThrow(()=>app.workflows.verifyHookRecovery(read()))
  return {...sut,applied,configured:read()}
}

export function pendingTransmission(task){
  return {stage:'execute',stageIndex:task.stages.indexOf('execute'),status:'revision_required',error:'Restam arquivos da proposta para transmitir.',
    plan:{digest:'approved',approval:{digest:'approved'},paths:['file.txt']},
    pendingOutput:{baseline:task.baseline,planDigest:'approved',missing:['file.txt'],records:[]}}
}
