import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {join} from 'node:path'
import {chmodSync,statSync,readFileSync,readdirSync,mkdirSync,symlinkSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import {factoryApplication} from '../factory/application.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'
import {withContract} from './contract-fixture.mjs'
import {captureContinuation} from '../src/continuation-review.mjs'
import {validateStageContract} from '../src/stage-contract.mjs'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {makeSut,makeFactorySut} from './parity-fixture.mjs'
import {Model,intentSchema} from '../src/model.mjs'
import {installFixtureCli} from './native-cli-fixture.mjs'
import {resetClaudeAllowanceCache} from '../factory/pilot.mjs'
import {digest,git,workspaceDigest,writeJson} from '../src/files.mjs'
import {snapshot} from '../src/projects.mjs'
import {prepareProposal,decideProposal,proposalDigest} from '../src/proposals.mjs'
import {previewFocusedTests,runFocusedTests} from '../src/focused-tests.mjs'
import {activityLintPaths} from '../src/activity-lint.mjs'
import {dispatch,tools,AssistantError} from '../factory/assistant-actions.mjs'
import manifest from '../package.json' with {type:'json'}
import {Closed} from '../factory/local-dialog.mjs'
import {createClient,connectClient,revokeClient,clientMenu} from '../factory/client-setup.mjs'

function fixture(t,providerReadiness=async()=>({status:'ready'}),results=[]){
  const sut=makeSut(t,results,providerReadiness)
  const projects=[]
  const ui={tr:(_,en)=>en,confirm:()=>true}
  const ctx={command:(...args)=>sut.app.command(...args),scope:()=>projects,grant:id=>projects.push(id),ui}
  return {...sut,ctx,projects,ui,call:(name,args={})=>dispatch(ctx,'factory_'+name,args)}
}

test('client inventory lists only active identities without changing access or mobile trust',async t=>{
  const {app,project,calls}=fixture(t)
  const inventory=()=>app.command('factory.clients',{})
  assert.deepEqual(await inventory(),{clients:[],incomplete:false})
  for(const input of [null,[],false,'client',{client:'other'},{mobileDecision:{}}])
    await assert.rejects(app.command('factory.clients',input),/empty input/)
  const first=createClient(app.store.root,'manual'),second=createClient(app.store.root,'manual')
  const file=name=>join(app.store.root,'clients',first,name)
  writeJson(file('projects.json'),[project.id])
  const preview=await app.command('factory.mobile-preview',{client:first,selected:[project.id]})
  await app.command('factory.mobile-apply',{client:first,selected:preview.selected,digest:preview.digest,confirm:true})
  const records=()=>['grant.json','projects.json','mobile.json'].map(name=>readFileSync(file(name),'utf8'))
  const before=records()
  assert.deepEqual(await inventory(),{clients:[first,second].sort(),incomplete:false})
  assert.deepEqual((await app.command('factory.mobile-preview',{client:first})).trusted,[project.id])
  assert.deepEqual((await app.command('factory.mobile-preview',{client:second})).trusted,[])
  revokeClient(app.store.root,second,{})
  assert.deepEqual(await inventory(),{clients:[first],incomplete:false})
  assert.deepEqual(records(),before)
  assert.deepEqual(calls,[])
})

test('client inventory isolates invalid records and symbolic links without returning private details',async t=>{
  const {app}=fixture(t)
  const root=join(app.store.root,'clients')
  const good=createClient(app.store.root,'manual')
  const mismatch=createClient(app.store.root,'manual')
  const broken=createClient(app.store.root,'manual')
  writeJson(join(root,mismatch,'grant.json'),{name:good,active:true,host:'private-host'})
  writeFileSync(join(root,broken,'grant.json'),'private-invalid-json')
  mkdirSync(join(root,'invalid-name'))
  writeJson(join(root,'invalid-name','grant.json'),{active:true,name:'invalid-name'})
  const linked='engineer-factory-1111111111111111',record='engineer-factory-2222222222222222'
  const target=join(app.store.root,'private-target')
  mkdirSync(target)
  writeJson(join(target,'grant.json'),{name:linked,active:true})
  symlinkSync(target,join(root,linked))
  mkdirSync(join(root,record))
  writeJson(join(target,'other.json'),{name:record,active:true})
  symlinkSync(join(target,'other.json'),join(root,record,'grant.json'))
  assert.deepEqual(await app.command('factory.clients',{}),{clients:[good],incomplete:true})
})

test('client inventory refuses a linked inventory root',async t=>{
  const {app,root}=fixture(t)
  const client=createClient(root,'manual')
  symlinkSync(join(root,'clients'),join(app.store.root,'clients'))
  const result=await app.command('factory.clients',{})
  assert.deepEqual(result,{clients:[],incomplete:true})
  assert.ok(!JSON.stringify(result).includes(client))
})

test('persistent mobile trust is explicit, revocable and scoped to a single existing connection',async t=>{
  const {app,project}=fixture(t)
  const client=createClient(app.store.root,'manual')
  const peer=createClient(app.store.root,'manual')
  const file=name=>join(app.store.root,'clients',name,'projects.json')
  const preview=(name=client,selected)=>app.command('factory.mobile-preview',{client:name,...(selected && {selected})})
  const apply=packet=>app.command('factory.mobile-apply',{client:packet.client,selected:packet.selected,digest:packet.digest,confirm:true})
  assert.deepEqual((await preview()).trusted,[])
  await assert.rejects(preview(client,[project.id]))
  for(const name of [client,peer])writeJson(file(name),[project.id])
  const before=readFileSync(file(client),'utf8')
  const packet=await preview(client,[project.id])
  await assert.rejects(app.command('factory.mobile-apply',{client,selected:[],digest:packet.digest,confirm:true}))
  await assert.rejects(app.command('factory.mobile-apply',{client,selected:packet.selected,digest:packet.digest,confirm:false}))
  const enabled=await apply(packet)
  assert.deepEqual(enabled.trusted,[project.id])
  assert.deepEqual((await preview(peer)).trusted,[])
  assert.equal(readFileSync(file(client),'utf8'),before)
  await assert.rejects(apply(packet))
  const guard={client,projectId:project.id,revision:enabled.revision}
  app.verifyMobile('task.create',{projectId:project.id},guard)
  const revoked=await apply(await preview(client,[]))
  assert.deepEqual(revoked.trusted,[])
  await apply(await preview(client,[project.id]))
  assert.throws(()=>app.verifyMobile('task.create',{projectId:project.id},guard))
  writeJson(file(client),[])
  assert.deepEqual((await preview()).trusted,[])
  await assert.rejects(preview(client,[project.id]))
  writeJson(join(app.store.root,'clients',client,'mobile.json'),{version:2,client,projects:[project.id]})
  await assert.rejects(preview())
  revokeClient(app.store.root,peer,{})
  await assert.rejects(preview(peer))
})

test('mobile preferences survive a fresh service while old session revisions expire',async t=>{
  const {application}=await import('../src/application.mjs')
  const {app,project}=fixture(t)
  const root=app.store.root
  const client=createClient(root,'manual')
  writeJson(join(root,'clients',client,'projects.json'),[project.id])
  const selected=[project.id]
  const preview=await app.command('factory.mobile-preview',{client,selected})
  const saved=await app.command('factory.mobile-apply',{client,selected,digest:preview.digest,confirm:true})
  const restarted=application({root,origin:'http://127.0.0.1:4338',model:{run:()=>assert.fail('Unexpected execution')}})
  t.after(()=>restarted.close())
  const current=await restarted.command('factory.mobile-preview',{client})
  assert.deepEqual(current.trusted,selected)
  assert.notEqual(current.revision,saved.revision)
  assert.throws(()=>restarted.verifyMobile('task.create',{projectId:project.id},{client,projectId:project.id,revision:saved.revision}))
  restarted.verifyMobile('task.create',{projectId:project.id},{client,projectId:project.id,revision:current.revision})
})

for(const english of [false,true])test('local mobile picker selects an exact connection and respects cancellation '+english,async t=>{
  const {app,project}=fixture(t)
  const client=createClient(app.store.root,'manual')
  const peer=createClient(app.store.root,'manual')
  for(const name of [client,peer])writeJson(join(app.store.root,'clients',name,'projects.json'),[project.id])
  const command=(name,input)=>app.command(name,input)
  let approve=false
  const ui={tr:(pt,en)=>english?en:pt,info:()=>{},multi:(_,rows)=>{assert.equal(rows[0][0],project.id);return [project.id]},
    choose:(_,rows)=>rows.some(([id])=>id===client)?client:rows.some(([id])=>id==='mobile')?'mobile':'select',
    confirm:(label,packet)=>{assert.equal(packet.client,client);assert.match(label,english?/Trust this client/:/Confiar neste cliente/);return approve}}
  await clientMenu(app.store.root,ui,false,command)
  assert.deepEqual((await command('factory.mobile-preview',{client})).trusted,[])
  approve=true
  await clientMenu(app.store.root,ui,false,command)
  assert.deepEqual((await command('factory.mobile-preview',{client})).trusted,[project.id])
  assert.deepEqual((await command('factory.mobile-preview',{client:peer})).trusted,[])
})

test('onboarding grants only approved repositories and rejects injected controls',async t=>{
  const {call,repository,project,ui,projects}=fixture(t)
  assert.deepEqual((await call('onboard')).projects,[])
  await assert.rejects(call('catalog',{projectId:project.id}),/Unauthorized/)
  await assert.rejects(call('register',{repository,confirm:true}),/Invalid/)
  await assert.rejects(call('register',{repository,token:'ghp_'+'x'.repeat(30)}))
  ui.confirm=()=>false
  await assert.rejects(call('register',{repository}),Closed)
  assert.equal(projects.length,0)
  ui.confirm=()=>true
  const {projectId}=await call('register',{repository})
  assert.equal(projectId,project.id)
  assert.equal((await call('onboard')).projects[0].id,projectId)
  await assert.rejects(call('decision',{projectId,id:'foreign'}),/Unauthorized/)
  await assert.rejects(call('create',{kind:'pr',projectId,goal:'Check',url:'https://github.com/example/test/pull/2',autoConduct:true}))
  await assert.rejects(call('create',{kind:'issue',projectId,goal:'Check'}))
  await assert.rejects(call('publish',{projectId}))
  assert.equal((await call('activities',{projectId})).activities.length,1)
})

test('a draft needs separate local start consent and a revoked approval cannot create it',async t=>{
  const {call,project,ui,projects,calls}=fixture(t)
  const projectId=project.id
  projects.push(projectId)
  const input={projectId,goal:'Review local changes',kind:'code-review',provider:'codex',draftOnly:true}
  ui.confirm=()=>{projects.pop();return true}
  await assert.rejects(call('create',input),/Unauthorized/)
  projects.push(projectId)
  ui.confirm=()=>true
  const {id,started}=await call('create',input)
  assert.equal(started,false)
  assert.equal((await call('progress',{projectId,id})).status,'draft')
  assert.equal(calls.length,0)
})

test('creation validates limit overrides before confirmation and freezes the displayed budget',async t=>{
  const {call,project,projects,ui,app,calls}=fixture(t)
  projects.push(project.id)
  const input={projectId:project.id,kind:'code-review',provider:'codex',goal:'Synthetic budget',draftOnly:true}
  let decisions=0
  ui.confirm=()=>{decisions++;return true}
  for(const invalid of [{tokens:null},{tokens:'Unlimited'},{maxAttempts:'unlimited'},{tokens:999},{tokens:10000001},{tokens:'5000'},{maxAttempts:1.5},{maxAttempts:51},
    {maxCallsPerProvider:0},{maxRemediationRounds:1},{defaults:{tokens:5000}}])await assert.rejects(call('create',{...input,...invalid}))
  assert.equal(decisions,0)
  const unlimited=await call('create',{...input,tokens:'unlimited'})
  assert.equal(app.store.get('tasks',unlimited.id).limits.tokens,'unlimited')
  const defaults={projectId:project.id,limits:{tokens:'unlimited'}}
  const preview=await app.command('settings.activity-preview',defaults)
  await app.command('settings.activity-apply',{...defaults,digest:preview.digest,confirm:true})
  const inherited=await call('create',input)
  assert.equal(app.store.get('tasks',inherited.id).limits.tokens,'unlimited')
  const {id}=await call('create',{...input,tokens:5000000,maxAttempts:30,maxCallsPerProvider:30})
  const {limits}=app.store.get('tasks',id)
  assert.equal(limits.tokens,5000000)
  assert.equal(limits.maxAttempts,30)
  assert.equal(limits.maxCallsPerProvider,30)
  assert.equal(limits.maxRemediationRounds,0)
  assert.equal(limits.tokenBasis,'uncached_output')
  assert.equal(calls.length,0)
})

const recovery=['capabilities','diagnose','revise_plan','answer','evidence','budget','change_model','resume']
function taskFromPrompt({prompt}){
  return JSON.parse(prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
}

function assertBlockedBeforeDispatch(app,queued,reason){
  const events=app.store.events(queued.id)
  assert(!events.some(event=>event.type==='runtime_selected'))
  const blocks=events.filter(event=>event.type==='blocked')
  assert.deepEqual(blocks.map(({data})=>[data.reason,data.stage]),[[reason,queued.stage]])
}

function reviewRequiringDecision(title,rootCauseKey){
  return {summary:'Synthetic review',paths:[],questions:[],proposals:[],validationGaps:[],findings:[{
    title,rootCauseKey,severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Require an explicit decision'}]}
}

async function failingFocusedTestRunner(){
  return {exitCode:1,durationMs:1,stdout:'AssertionError: synthetic failure',stderr:''}
}

function recordTriageProviders(app,summary){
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

async function runQueuedRecovery(app){
  app.workflows.concurrency=1
  app.workflows.pump()
  for(let i=0;i<500 && !app.isIdle();i++)await delay(20)
  assert(app.isIdle())
}

async function recoveryFixture(t,providerReadiness,results=[]){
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

for(const phase of ['stable','suite','adapter','passed','triaged','untriaged','incompatible'])
for(const queued of ['passed','untriaged'].includes(phase)?[false,true]:[false])
for(const completed of queued?[false,true]:[false])
for(const interruption of completed?['','stop','model']:['']){
  test('protected test evidence follows the current report and installation: '+phase+(queued?' while queued':'')+
    (completed?' after confirming a completed replacement':'')+(interruption?' then '+interruption:''),async t=>{
    const unavailable=new Set()
    const {app,activity,read,save,call,ui,probes,results,calls}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),id=activity.id
    const replacement=['passed','triaged','untriaged','incompatible'].includes(phase)
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    const registered=app.store.get('projects',activity.projectId)
    app.store.put('projects',{...registered,testRecipes:project.testRecipes,testRecipesDigest:project.testRecipesDigest})
    const dependencies=app.workflows.workspaceDependencies
    const resolve=dependencies.context.bind(dependencies)
    let version=1,runs=0,preparations=0,sends=0,manual=false
    dependencies.focusedSandboxProbe=async()=>true
    dependencies.context=(current,...args)=>{
      const context=resolve(current,...args)
      return {...context,identity:digest([context.identity,version]),tools:{...context.tools,
        isolated:{status:'ready',reason:'binary_resolved',command:'node'}}}
    }
    save({...operations.resume.patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),lintBeforeReview:false,testBeforeReview:!replacement,splitPolicy:false,
      limits:{...task.limits,maxAttempts:task.attempts+1,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const initial=await app.command('task.validation-check',{id})
    assert.equal(initial.checks.isolated.status,'ready')
    assert.equal(initial.baseline,task.baseline)
    assert.deepEqual(previewFocusedTests(read(),'isolated',dependencies.context(read())).paths,['file.txt'])
    assert.equal(read().plan.approval.digest,read().plan.digest)
    const model=app.workflows.model.run.bind(app.workflows.model)
    app.workflows.model.run=async input=>{
      if(!input.evidence?.testTriage)return model(input)
      assert.equal(input.project.provider,'gemini')
      if(!manual){
        if(queued)assert.match(input.prompt,/queued replacement failure/)
        preparations++
        await Promise.resolve()
        if(phase==='adapter' && preparations===1)version++
        input.localAttempt.beforeSend()
      }
      sends++
      return {result:{summary:'Synthetic current failure',failures:[]}}
    }
    app.workflows.focusedTestRunner=async()=>{
      runs++
      if(phase==='suite' && runs===1)version++
      if(manual && ((completed && runs===2) || ['passed','incompatible'].includes(phase)))return {exitCode:0,durationMs:1,stdout:'',stderr:''}
      if(manual && queued)return {...await failingFocusedTestRunner(),stdout:'AssertionError: queued replacement failure'}
      return failingFocusedTestRunner()
    }
    results.push({summary:'Synthetic review',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call('resume',activity)
    assert.equal(selection.stages.some(row=>row.stage==='test-triage'),!replacement)
    if(replacement)save({testBeforeReview:true})
    await runQueuedRecovery(app)
    const reservations=()=>app.store.events(id).filter(event=>event.type==='runtime_selected')
    assert.equal(runs,1)
    if(phase!=='stable'){
      const blocked=read()
      assert.equal(blocked.status,'blocked',blocked.error)
      assert.equal(blocked.stage,'quality')
      assert.equal(blocked.attempts,task.attempts)
      assert.equal(blocked.pendingTriage.attemptReportId,blocked.testEvidence.attemptReportId)
      assert.equal(reservations().length,0)
      assert.equal(sends,0)
      assert.equal(preparations,Number(phase==='adapter'))
      const old=await app.command('task.test-report',{id,attemptReportId:blocked.pendingTriage.attemptReportId})
      assert.equal(digest(old),blocked.pendingTriage.reportDigest)
      assert.equal(old.triageMeta,null)
      assert.equal(old.triage,null)
      assert(!JSON.stringify(blocked.testEvidence).includes('synthetic failure'))
      const input={...activity,reviewDelegation:true}
      app.workflows.concurrency=0
      probes.length=0
      if(!replacement){
        assert.equal(version,2)
        assert.equal(workspaceDigest(task.cwd),blocked.baseline)
        assert(app.store.events(id).some(event=>event.type==='blocked' && event.data.reason==='test_validation_changed'))
        await assert.rejects(app.command('task.start-preview',input),/Workspace validation changed/)
        assert.deepEqual(probes,[])
        assert.deepEqual(read(),blocked)
        version=1
      }else{
        const stale=await app.command('task.start-preview',input)
        assert.equal(stale.selection.reconfirmation.attemptReportId,old.attemptReportId)
        let confirmed=old
        if(completed){
          manual=true
          const preview=await app.command('task.tests.preview',{id,mode:'isolated'})
          const passed=await app.command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:false})
          manual=false
          assert.equal(passed.status,'passed')
          assert.notEqual(passed.attemptReportId,old.attemptReportId)
          confirmed=await app.command('task.test-report',{id,attemptReportId:passed.attemptReportId})
          assert.equal(read().pendingTriage,undefined)
          assert.equal(read().pendingRecipient.attemptReportId,confirmed.attemptReportId)
          assert.equal(read().pendingRecipient.reportDigest,digest(confirmed))
          assert.equal(runs,2)
          assert.equal(sends,0)
          assert.equal(reservations().length,0)
          probes.length=0
        }
        if(queued){
          await call('resume',activity)
          assert.equal(read().status,'queued')
          assert.equal(selection.reconfirmation.attemptReportId,confirmed.attemptReportId)
          if(completed){
            assert.equal(selection.reconfirmation.stage,'quality')
            assert.equal(selection.reconfirmation.reason,'test_result_replaced')
            assert.equal(read().pendingRecipient,undefined)
            const recipient=read().subscriptionRecipients.find(item=>item.stage==='quality')
            assert.equal(recipient.attemptReportId,confirmed.attemptReportId)
            assert.equal(recipient.reportDigest,digest(confirmed))
            assert.equal(recipient.baseline,task.baseline)
            assert(!probes.includes('gemini'))
          }else{
            assert.equal(read().pendingTriage.reportDigest,digest(old))
            assert.equal(read().subscriptionRecipients.find(item=>item.stage==='test-triage').reportDigest,digest(old))
          }
          assert.equal(app.workflows.active.has(id),false)
          assert.equal(reservations().length,0)
          if(interruption){
            const previous=read().subscriptionStartDigest
            if(interruption==='stop'){
              await app.command('task.stop',{id})
              assert.equal(read().status,'interrupted')
            }else{
              await app.command('task.model',{id,activityModel:{model:'gpt-reconfirmed'}})
              await runQueuedRecovery(app)
              app.workflows.concurrency=0
              assert.equal(read().status,'blocked')
              assert(app.store.events(id).some(event=>event.data?.reason==='activity_model_changed'))
            }
            const interrupted=read()
            assert.equal(interrupted.pendingRecipient,undefined)
            assert.equal(interrupted.pendingTriage,undefined)
            assert.equal(interrupted.testEvidence.attemptReportId,confirmed.attemptReportId)
            assert.equal(interrupted.attempts,task.attempts)
            assert.equal(reservations().length,0)
            assert.equal(runs,2)
            probes.length=0
            await assert.rejects(app.command('task.start',{id}),/pending work/)
            const fresh=await app.command('task.start-preview',input)
            assert.deepEqual(fresh.selection.reconfirmation,{stage:'quality',provider:'codex',
              reason:'test_result_replaced',attemptReportId:confirmed.attemptReportId})
            assert(!probes.includes('gemini'))
            assert.deepEqual(read(),interrupted)
            const approve=ui.confirm
            ui.confirm=()=>false
            await assert.rejects(call('resume',activity),Closed)
            assert.deepEqual(read(),interrupted)
            ui.confirm=approve
            await call('resume',activity)
            const retry=read()
            assert.equal(retry.status,'queued')
            assert.notEqual(retry.subscriptionStartDigest,previous)
            assert.equal(selection.reconfirmation.attemptReportId,confirmed.attemptReportId)
            assert.equal(retry.subscriptionRecipients.find(item=>item.stage==='quality').reportDigest,digest(confirmed))
            assert.equal(runs,2)
            assert.equal(sends,0)
            assert.equal(calls.length,0)
            assert.equal(reservations().length,0)
          }
        }
        manual=true
        const preview=await app.command('task.tests.preview',{id,mode:'isolated'})
        const latest=await app.command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:phase==='triaged'})
        manual=false
        assert.notEqual(latest.attemptReportId,old.attemptReportId)
        assert.equal(read().testEvidence.attemptReportId,latest.attemptReportId)
        assert.equal(read().testEvidence.validationIdentity,latest.validationIdentity)
        assert.equal(latest.status,['passed','incompatible'].includes(phase)?'passed':'failed')
        assert.equal(Boolean(latest.triage),phase==='triaged')
        assert.equal(sends,Number(phase==='triaged'))
        assert.equal(runs,completed?3:2)
        assert.notEqual(latest.attemptReportId,confirmed.attemptReportId)
        assert.equal(reservations().length,0)
        assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
        assert.equal((await app.command('task.test-report',{id})).attemptReportId,latest.attemptReportId)
        assert.equal(read().pendingTriage?.attemptReportId,phase==='untriaged'?latest.attemptReportId:undefined)
        assert(!JSON.stringify(read().testEvidence).includes('synthetic failure'))
        if(queued){
          const replacementReport=await app.command('task.test-report',{id,attemptReportId:latest.attemptReportId})
          assert.equal(read().status,'queued')
          if(phase==='untriaged')assert.match(replacementReport.stdout,/queued replacement failure/)
          assert(!JSON.stringify(read().testEvidence).includes('queued replacement failure'))
          probes.length=0
          await runQueuedRecovery(app)
          app.workflows.concurrency=0
          const held=read()
          assert.equal(held.status,'blocked',held.error)
          assert.equal(held.stage,'quality')
          assert.equal(held.attempts,task.attempts)
          assert.equal((held.pendingTriage || held.pendingRecipient).attemptReportId,latest.attemptReportId)
          assert.equal((held.pendingTriage || held.pendingRecipient).reportDigest,digest(replacementReport))
          assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
          if(completed){
            assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:confirmed.attemptReportId}),confirmed)
            assert.equal(held.testEvidence.attemptReportId,latest.attemptReportId)
            assert.equal(held.testEvidence.excerpt,undefined)
            assert.equal(held.subscriptionRecipients.find(item=>item.stage==='quality').reportDigest,digest(confirmed))
          }
          assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:latest.attemptReportId}),replacementReport)
          assert.equal(app.store.events(id).filter(event=>event.type==='blocked' && event.data.reason==='test_result_replaced').length,1)
          assert(!app.store.events(id).some(event=>event.type==='focused_test_triage_started'))
          assert.deepEqual(probes,[])
          assert.equal(preparations,0)
          assert.equal(sends,0)
          assert.equal(runs,completed?3:2)
          assert.equal(reservations().length,0)
          assert.equal(calls.length,0)
        }
        probes.length=0
        await assert.rejects(app.command('task.start',{...input,startDigest:stale.startDigest}),/selection changed/)
        await assert.rejects(app.command('task.start',{id}),/pending work/)
        assert.deepEqual(probes,[])
        if(phase==='incompatible'){
          version++
          await assert.rejects(app.command('task.start-preview',input),/Workspace validation changed/)
          assert.deepEqual(probes,[])
          assert.equal(reservations().length,0)
          version=1
        }
        if(phase!=='untriaged')unavailable.add('gemini')
      }
      await call('resume',activity)
      const needsTriage=!replacement || phase==='untriaged'
      assert.equal(selection.reconfirmation.stage,needsTriage?'test-triage':'quality')
      assert.equal(selection.reconfirmation.attemptReportId,read().testEvidence.attemptReportId)
      assert.equal(probes.includes('gemini'),needsTriage)
      await runQueuedRecovery(app)
      if(replacement)assert.deepEqual(await app.command('task.test-report',{id,attemptReportId:old.attemptReportId}),old)
    }
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error)
    assert.equal(finished.attempts,task.attempts+1)
    assert.equal(finished.pendingTriage,undefined)
    assert.equal(finished.pendingRecipient,undefined)
    assert.equal(runs,completed?3:replacement?2:1)
    assert.equal(sends,Number(!['passed','incompatible'].includes(phase)))
    assert.deepEqual(reservations().map(event=>event.data.stage),['quality'])
    assert.equal(calls.length,1)
    if(queued){
      const {testEvidence}=taskFromPrompt(calls[0])
      assert.equal(testEvidence.attemptReportId,selection.reconfirmation.attemptReportId)
      assert.equal(testEvidence.excerpt,undefined)
      assert(!finished.subscriptionRecipients.some(item=>item.stage==='quality' && item.attemptReportId))
    }
    assert.equal(app.store.events(id).filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,1)
  })
}

for(const local of [false,true])for(const phase of ['stable','routing','adapter']){
  test(`protected ${local?'dialog':'direct'} start verifies the checkout at ${phase}`,async t=>{
    const dialogs=[]
    const results=[reviewRequiringDecision('Synthetic Quality','local-checkout')]
    const {app,task,calls}=makeSut(t,results,async()=>({status:'ready',version:'fixture'}),
      local?async({mode})=>{dialogs.push(mode);return 'send'}:undefined)
    const {id,projectId,cwd}=task
    const read=()=>app.store.get('tasks',id)
    app.workflows.concurrency=0
    assert.equal((await app.command('task.validation-check',{id})).status,'checked')
    writeFileSync(join(cwd,'file.txt'),'approved content')
    const baseline=workspaceDigest(cwd)
    const current={...read(),baseline,status:'interrupted',stage:'quality',stageIndex:task.stages.indexOf('quality'),
      testBeforeReview:false,lintBeforeReview:false,splitPolicy:false,autoConduct:false}
    current.plan=approvedRecoveryPlan(current)
    app.store.put('tasks',current)
    assert.equal(read().plan.approval.digest,read().plan.digest)
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(git(cwd,['diff','--name-only',task.baseSha,'--']),'file.txt')
    const input={id,projectId,reviewDelegation:true}
    const preview=await app.command('task.start-preview',input)
    assert.equal(preview.selection.baseline,baseline)
    assert.deepEqual(preview.blocked,[])
    const {startDigest}=preview
    if(local)assert.deepEqual(await app.command('task.local-start',{id,projectId,startDigest}),{started:true,id})
    else await app.command('task.start',{...input,startDigest})
    assert.deepEqual(dialogs,local?['ordinary']:[])
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.subscriptionStartDigest,startDigest)
    assert.equal(queued.subscriptionGrantDigest,undefined)
    const daily=(await app.command('settings.daily-preview')).current.used
    let edits=0,prepared=0,sent=0
    const change=()=>{
      edits++
      writeFileSync(join(cwd,'file.txt'),'replacement content')
      assert.equal(git(cwd,['diff','--name-only',task.baseSha,'--']),'file.txt')
      assert.notEqual(workspaceDigest(cwd),baseline)
    }
    const decisions=app.workflows.decisions
    const route=decisions.route.bind(decisions)
    decisions.route=async(...args)=>{
      const result=await route(...args)
      if(phase==='routing')change()
      return result
    }
    const run=app.workflows.model.run.bind(app.workflows.model)
    app.workflows.model.run=async input=>{
      prepared++
      assert.equal(typeof input.localAttempt?.beforeSend,'function')
      await Promise.resolve()
      if(phase==='adapter')change()
      input.localAttempt.beforeSend()
      sent++
      return run(input)
    }
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(id)
    const reserved=Number(phase!=='routing')
    assert.equal(edits,Number(phase!=='stable'))
    assert.equal(prepared,reserved)
    assert.equal(sent,Number(phase==='stable'))
    assert.equal(calls.length,sent)
    assert.equal(events.filter(event=>event.type==='runtime_selected').length,reserved)
    assert.equal(finished.attempts,queued.attempts+reserved)
    assert.equal((await app.command('settings.daily-preview')).current.used,daily+reserved)
    assert.equal(finished.baseline,baseline)
    assert.equal(finished.status,phase==='stable'?'awaiting_findings_decision':'blocked',finished.error)
    if(phase!=='stable')assert(events.some(event=>event.type==='blocked' && event.data.reason==='administrative_access_changed'))
  })
}

for(const provider of ['gemini','claude'])for(const stage of ['quality','test-triage']){
  test(provider+' rechecks administrative access after native readiness for '+stage,async t=>{
    const {app,root,activity,read,save,call,ctx,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{[stage]:provider}}}
    save({...operations.resume.patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:stage==='test-triage'})
    app.workflows.focusedTestRunner=failingFocusedTestRunner
    await call('resume',activity)
    assert.equal(read().status,'queued')
    const record=installFixtureCli(t,provider,root)
    resetClaudeAllowanceCache()
    t.after(resetClaudeAllowanceCache)
    t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(provider,'claude')
      assert.equal(url,'https://api.anthropic.com/api/oauth/usage')
      return Response.json({extra_usage:{is_enabled:false}})
    })
    const native=new Model(app.store.root,{prepareCodex(){assert.fail('Unexpected Codex dispatch')}})
    let prepared=0
    app.workflows.model.run=async input=>{
      assert.equal(input.project.provider,provider)
      assert.equal(Boolean(input.evidence?.testTriage),stage==='test-triage')
      assert.equal(typeof input.localAttempt?.beforeSend,'function')
      prepared++
      // Model.run enters the asynchronous native readiness probe before returning.
      const pending=native.run({...input,prompt:'Synthetic prompt',schema:intentSchema,agentHooks:undefined})
      writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
      return pending
    }
    await runQueuedRecovery(app)
    assert.equal(prepared,1)
    assert.equal(read().status,'blocked',read().error)
    if(stage==='test-triage'){
      const blocked=read()
      assert.equal(blocked.pendingTriage.attemptReportId,blocked.testEvidence.attemptReportId)
      const report=app.store.get('test-reports',blocked.pendingTriage.attemptReportId)
      assert.equal(report.triage,null)
      assert.equal(report.triageMeta,null)
      assert.equal(digest(report),blocked.pendingTriage.reportDigest)
    }
    const events=app.store.events(activity.id)
    assert.equal(events.filter(event=>event.type==='runtime_selected').length,Number(stage==='quality'))
    assert.equal(events.filter(event=>event.type==='blocked' && event.data.reason==='administrative_access_changed').length,1)
    assert.equal(calls.length,0)
    const nativeCalls=()=>readFileSync(record,'utf8').trim().split('\n').map(line=>JSON.parse(line))
    assert(nativeCalls().some(args=>args.includes('--version')))
    assert(nativeCalls().every(args=>args.includes('--version') || args.includes('status') || args.includes('usage')))
    const request={project:{provider},prompt:'Synthetic prompt',schema:intentSchema}
    let checked=0
    const accepted=await native.run({...request,localAttempt:{beforeSend:()=>{checked++}}})
    assert.equal(checked,1)
    assert.equal(accepted.result.message,'Synthetic answer')
    assert.equal((await native.run(request)).result.message,'Synthetic answer')
    const controller=new AbortController()
    const aborted=native.run({...request,signal:controller.signal,localAttempt:{beforeSend:()=>{checked++}}})
    controller.abort()
    await assert.rejects(aborted)
    assert.equal(checked,1)
    assert.equal(nativeCalls().filter(args=>!args.includes('--version') && !args.includes('status') && !args.includes('usage')).length,2)
  })
}

for(const revoke of [false,true])test('administrative review batch preserves each protected start, revoke='+revoke,async t=>{
  const {app,ctx,call,activity,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
  const {projectId}=activity
  const urls=[1,2].map(number=>'https://github.com/example/fixture/pull/'+number)
  const send=ctx.command,previews=new Map(),starts=[]
  ctx.command=async(name,input)=>{
    if(name==='source.import')return {id:input.links[0],items:[{}],errors:[]}
    if(name==='git.prepare-imported-pr')return {id:input.url,headSha:'synthetic',digest:'snapshot'}
    if(name==='factory.match-pr')return null
    if(name==='task.create'){
      // Keep the application creation and start boundaries, replacing only remote PR preparation.
      const {profile,goal,provider,limits,limitSelection}=input
      return send(name,{projectId,profile,goal,provider,limits,limitSelection})
    }
    if(name==='task.start-preview' || name==='task.start'){
      assert.equal(input.assistantClient,ctx.client)
      assert.equal(input.projectId,projectId)
      assert.equal(input.reviewDelegation,true)
      if(name==='task.start-preview'){
        const preview=await send(name,input)
        previews.set(input.id,preview.startDigest)
        return preview
      }
      assert.equal(input.startDigest,previews.get(input.id))
      const result=await send(name,input)
      starts.push(input.id)
      if(revoke)writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
      return result
    }
    return send(name,input)
  }
  const defaults={projectId,profile:'code-review',limits:{tokens:'unlimited'}}
  const packet=await app.command('settings.activity-preview',defaults)
  await app.command('settings.activity-apply',{...defaults,digest:packet.digest,confirm:true})
  const result=await call('review_batch',{projectId,urls,provider:'codex',goal:'Synthetic batch',...(revoke?{tokens:4000}:{})})
  assert.equal(previews.size,2)
  assert.deepEqual(starts,result.rows.slice(0,revoke?1:2).map(row=>row.id))
  assert.deepEqual(result.rows.map(row=>row.status),revoke?['started','check_activities']:['started','started'])
  for(const id of starts){
    const task=app.store.get('tasks',id)
    assert.equal(task.status,'queued')
    assert.equal(task.limits.tokens,revoke?4000:'unlimited')
    assert.equal(task.subscriptionStartDigest,previews.get(id))
    assert.equal(task.subscriptionGrantDigest,digest([ctx.client,projectId]))
  }
  if(revoke){
    await runQueuedRecovery(app)
    assert.equal(app.store.get('tasks',starts[0]).status,'blocked')
    assert.equal(app.store.get('tasks',result.rows[1].id).status,'draft')
  }
  assert.equal(calls.length,0)
})

async function recoveryWithPausedFinalProbe(t){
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

test('capability discovery is scoped to the running processes and works without a grant',async t=>{
  const {call,ctx,app,root}=fixture(t)
  const report=await call('capabilities')
  assert.equal(report.compatible,true)
  assert.equal(report.administrativeRevision,1)
  assert.deepEqual(report.recovery,recovery.map(name=>'factory_'+name))
  assert.equal(new Set(report.tools).size,report.tools.length)
  assert(!JSON.stringify(report).includes(root))
  await assert.rejects(call('capabilities',{id:'foreign'}),/Invalid/)
  await assert.rejects(app.command('factory.capabilities',{projectId:'foreign'}))
  ctx.sessionVersion='0.0.1'
  assert.equal((await call('capabilities')).status,'version_mismatch')
  delete ctx.sessionVersion
  ctx.command=async()=>({version:manifest.version,administrativeRevision:0})
  assert.equal((await call('capabilities')).status,'unsupported_revision')
  ctx.command=async()=>{throw Error('private fixture /secret/path')}
  const legacy=await call('capabilities')
  assert.equal(legacy.compatible,false)
  assert.equal(legacy.status,'service_support_unavailable')
  assert(!JSON.stringify(legacy).includes('secret/path'))
})

test('creation rejects incompatible fields and malformed branches before any local interaction',async t=>{
  const {call,ui,project,projects,ctx}=fixture(t)
  projects.push(project.id)
  const input={kind:'feature',projectId:project.id,goal:'Fixture',revision:'develop'}
  let interactions=0
  ui.confirm=()=>{interactions++;return false}
  ctx.command=async()=>{interactions++;throw Error('Unexpected service call')}
  for(const workspaceBranch of ['feature/demo-1','fix/DEMO-1','feature/DEMO-1-','feature/DEMO-1/other','feature/DEMO-1-'+ 'a'.repeat(150)]){
    await assert.rejects(call('create',{...input,workspaceBranch}),error=>error.code==='invalid_branch')
    await assert.rejects(call('create',{kind:'pr-fix',projectId:project.id,goal:'Fixture',url:'https://github.com/example/demo/pull/1',workspaceBranch}),error=>error.code==='invalid_branch')
  }
  await assert.rejects(call('create',{...input,workspaceBranch:'feature/DEMO-1',url:'https://example.invalid'}))
  await assert.rejects(call('create',{...input,kind:'code-review',workspaceBranch:'feature/DEMO-1'}))
  assert.equal(interactions,0)
  ctx.command=async name=>{assert.equal(name,'project.operator-catalog');return {missing:['fixture']}}
  ui.info=()=>{interactions++}
  for(const workspaceBranch of ['feature/DEMO-1','feature/DEMO-1-short-description']){
    await call('create',{...input,workspaceBranch})
  }
  for(const workspaceBranch of [undefined,'feature/PR-1-change']){
    await call('create',{kind:'pr-fix',projectId:project.id,goal:'Fixture',url:'https://github.com/example/demo/pull/1',...(workspaceBranch && {workspaceBranch})})
  }
  assert.equal(interactions,4)
})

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

function displayedExecution({details}){
  const preview=details.preview??details
  assert.equal(preview.startDigest,digest(preview.selection))
  return preview
}

const operations={
  revise_plan:{command:'task.revise-plan',fields:{note:'Reconsider fixture scope'},patch:{status:'awaiting_plan_approval',plan:{digest:'fixture-plan',paths:['file.txt']}}},
  answer:{command:'task.answer',fields:{text:'Private fixture answer'},patch:{status:'awaiting_answers',questions:['Private fixture question']}},
  evidence:{command:'task.evidence',fields:{category:'unit',status:'passed',reference:'fixture-run-1',suite:'fixture-suite',environment:'fixture-environment',revision:'a'.repeat(40)},patch:{}},
  budget:{command:'task.budget',fields:{limits:{tokens:10000000},note:'Fixture budget decision'},patch:{}},
  resume:{command:'task.start',fields:{},patch:{status:'interrupted'}}
}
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

for(const name of ['resume','answer'])test(name+' includes conditional test triage in the displayed execution and availability checks',async t=>{
  let unavailable=true
  const probes=[]
  const {app,call,activity,save,read,ui,requests}=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const task=read()
  const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
  const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
  const patch={...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),testBeforeReview:true,
    plan:{digest:'fixture',paths:['file.txt']},project}
  assert(patch.stageIndex>=0)
  assert.equal(task.limits.maxCallsPerProvider,undefined)
  save(patch)
  const input={...activity,...operations[name].fields}
  let dialogs=0,selection
  ui.confirm=(_,packet)=>{dialogs++;selection=displayedExecution(packet).selection;return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert(probes.includes('gemini') && probes.includes('codex'))
  assert.equal(dialogs,0)
  unavailable=false
  await assert.rejects(call(name,input),Closed)
  const triage=selection.stages.find(row=>row.stage==='test-triage')
  assert.equal(triage.provider,'gemini')
  assert.equal(triage.conditional,true)
  assert.equal(selection.stages.filter(row=>row.stage==='test-triage').length,1)
  const focused=previewFocusedTests(read())
  assert(focused.paths.includes('file.txt'))
  const recipients=[]
  const triageResult={summary:'Synthetic assertion',failures:[]}
  const outcome=await runFocusedTests(read(),{mode:'isolated',digest:focused.digest,runTriage:true},{
    runner:async()=>({exitCode:1,durationMs:1,stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}),
    model:{async run({project}){recipients.push(project.provider);return {result:triageResult}}}
  })
  assert.equal(outcome.status,'failed')
  assert.deepEqual(recipients,[triage.provider])
  assert.deepEqual(outcome.triage,triageResult)
  assert.equal(outcome.triageMeta.requestedRuntime.provider,triage.provider)
  assert.equal(outcome.triageMeta.requestedRuntime.model,triage.model)
  const previewInput={...activity,reviewDelegation:true,...(name==='answer' && {recoveryAction:'task.answer'})}
  const previous=await app.command('task.start-preview',previewInput)
  const changed={...project,providerPolicy:{provider:'codex',stages:{'test-triage':'claude'}}}
  ui.confirm=()=>{save({project:changed});return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  const fresh=await app.command('task.start-preview',previewInput)
  assert.notEqual(fresh.startDigest,previous.startDigest)
  assert.equal(fresh.selection.stages.find(row=>row.stage==='test-triage').provider,'claude')
  save({project:{...project,providerPolicy:{provider:'codex',stages:{'test-triage':'openai-compatible'}}}})
  const diagnosis=await call('diagnose',activity)
  assert.equal(diagnosis.next,'review_test_triage_provider_locally')
  assert(!diagnosis.eligible.includes('factory_'+name))
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert(!probes.includes('openai-compatible'))
  assert(!requests.includes(operations[name].command))
  const withoutTriage=async()=>{
    probes.length=0
    const preview=await app.command('task.start-preview',previewInput)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    assert(!probes.includes('gemini'))
  }
  save({project:{...project,testRecipes:{}}})
  await withoutTriage()
  save({project,limits:{...task.limits,maxCallsPerProvider:3}})
  await withoutTriage()
  save({limits:task.limits,testEvidence:{baseline:task.baseline,validationIdentity:task.workspaceValidation.identity}})
  const prepared=await app.command('task.start-preview',previewInput)
  assert(prepared.selection.stages.some(row=>row.stage==='test-triage' && row.conditional))
  const legacy=read()
  delete legacy.workspaceValidation
  app.store.put('tasks',legacy)
  await withoutTriage()
  save({testEvidence:{baseline:'stale'}})
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
})

async function lintRecoveryFixture(t,name,providerReadiness){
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

for(const name of ['resume','answer']){
  test(name+' includes only eligible automatic lint repairs in the local decision',async t=>{
    const probes=[]
    const {app,activity,call,read,save,ui,requests,calls,enableRepair,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider)
      return {status:'ready'}
    })
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return false}
    const check=async expected=>{
      probes.length=0
      selection=undefined
      const before=read()
      await assert.rejects(call(name,input),Closed)
      assert.deepEqual(read(),before)
      const repairs=selection.stages.filter(row=>row.stage==='remediate')
      assert.equal(repairs.length,Number(expected))
      assert.equal(probes.includes('gemini'),expected)
      assert(probes.includes('codex'))
      assert.deepEqual(selection.stages.filter(row=>!row.conditional).map(row=>row.stage),before.stages.slice(before.stageIndex))
      if(expected){
        assert.equal(selection.stages[0].trigger,'eslint')
        assert.equal(repairs[0].conditional,true)
        assert.equal(repairs[0].provider,'gemini')
        assert.equal(repairs[0].model,'gemini-fixture')
        assert.equal(repairs[0].reasoning,'low')
        assert.equal(repairs[0].reason,'local-lint-repair')
        assert(!Object.hasOwn(repairs[0],'project'))
      }
    }
    await check(false)
    enableRepair()
    const configured=read()
    await check(true)
    for(const patch of [{risk:'red'},{attemptedLocalLint:true},{lintBeforeReview:false},
      {plan:{...configured.plan,approval:null}}]){
      app.store.put('tasks',{...configured,...patch})
      await check(false)
    }
    const lintEvidence={baseline:configured.baseline,validationIdentity:configured.workspaceValidation.identity}
    app.store.put('tasks',{...configured,lintEvidence})
    await check(true)
    const legacy=read()
    delete legacy.workspaceValidation
    app.store.put('tasks',legacy)
    await check(false)
    save({lintEvidence:{...lintEvidence,baseline:'stale'}})
    await check(true)
    assert(!requests.includes(operations[name].command))
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
  })

  test(name+' checks lint repair consent, provider availability and reservations before dispatch',async t=>{
    let unavailable=true
    const probes=[]
    const {app,activity,call,read,save,ui,requests,calls,enableRepair,input,previewInput,project}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider)
      return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
    })
    enableRepair()
    const configured=read()
    let dialogs=0
    ui.confirm=()=>{dialogs++;return true}
    await assert.rejects(call(name,input),error=>error.code==='subscription')
    assert(probes.includes('gemini') && probes.includes('codex'))
    assert.equal(dialogs,0)
    assert.deepEqual(read(),configured)
    unavailable=false
    save({project:{...project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}})
    const diagnosis=await call('diagnose',activity)
    assert.deepEqual(diagnosis.blockers,['lint_repair_provider'])
    assert.equal(diagnosis.next,'review_lint_repair_provider_locally')
    assert(!diagnosis.eligible.includes('factory_'+name))
    assert(!JSON.stringify(diagnosis).includes('fixture.js'))
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    await assert.rejects(app.command('task.start-preview',previewInput),/subscription/)
    assert(!probes.includes('openai-compatible'))
    assert.equal(dialogs,0)
    save({project})
    const previous=await app.command('task.start-preview',previewInput)
    ui.confirm=()=>{
      dialogs++
      save({project:{...project,providerPolicy:{provider:'codex',stages:{remediate:'claude'}}}})
      return true
    }
    await assert.rejects(call(name,input),error=>error.code==='changed')
    const fresh=await app.command('task.start-preview',previewInput)
    assert.notEqual(fresh.startDigest,previous.startDigest)
    assert.equal(fresh.selection.stages.find(row=>row.trigger==='eslint').provider,'claude')
    const stale=name==='resume'?{...activity,reviewDelegation:true,startDigest:previous.startDigest}:
      {...input,operatorTaskId:activity.id,operatorDigest:previous.selection.stateDigest,recoveryDigest:previous.startDigest}
    await assert.rejects(app.command(operations[name].command,stale),/changed/)
    save({project,attempts:1,limits:{...configured.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
    app.store.event(read(),'runtime_selected',{attemptId:'prior-lint-provider-call',stage:'execute',provider:'gemini'})
    const held=read()
    assert.equal((await call('diagnose',activity)).next,'factory_budget')
    await assert.rejects(call(name,input),error=>error.code==='budget')
    const blocked=await app.command('task.start-preview',previewInput)
    assert(blocked.blocked.some(row=>row.stage==='remediate' && row.provider==='gemini' && row.reason==='provider_calls'))
    assert.equal(dialogs,1)
    assert.deepEqual(read(),held)
    assert(!requests.includes(operations[name].command))
    assert.equal(calls.length,0)
    ui.confirm=()=>true
    await call('budget',{...activity,limits:{maxCallsPerProvider:2},note:'Allow the displayed repair provider'})
    assert.equal(read().status,held.status)
    let repair
    ui.confirm=(_,packet)=>{
      const preview=displayedExecution(packet)
      repair=preview.selection.stages.find(row=>row.trigger==='eslint')
      return true
    }
    await call(name,input)
    assert.equal(repair.provider,'gemini')
    assert.equal(read().status,'queued')
    assert.equal(requests.filter(command=>command===operations[name].command).length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    app.workflows.assessActivityLint=async task=>({changes:[],evidence:{baseline:task.baseline,status:'errors',
      paths:['fixture.js'],errors:1,warnings:0,onChangedLines:1,diagnostics:[{path:'fixture.js',line:1,column:1,
        severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}})
    await app.workflows.perform(read(),new AbortController())
    const scheduled=read()
    assert.equal(scheduled.stage,'remediate')
    assert.equal(scheduled.localLintRepair.returnStage,configured.stage)
    assert.equal(scheduled.attemptedLocalLint,true)
    assert.equal(calls.length,0)
    const reached=new Error('Synthetic repair dispatch reached')
    app.workflows.model.run=async input=>{calls.push(input);throw reached}
    await assert.rejects(app.workflows.perform(scheduled,new AbortController()),error=>error===reached)
    assert.equal(calls.length,1)
    for(const key of ['provider','model','reasoning'])assert.equal(calls[0].project[key],repair[key])
    const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
    assert.equal(reservations.length,2)
    assert.equal(reservations.at(-1).data.provider,repair.provider)
    assert.equal(reservations.at(-1).data.stage,'remediate')
  })
}

async function postExecuteTriageFixture(t,unavailable=new Set()){
  const probes=[],results=[]
  const sut=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable.has(provider)?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  },results)
  return {...sut,probes,results}
}

function postExecuteTriageProject(app,repository,task,pathPattern,lint=false){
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

for(const name of ['resume','answer']){
  const modules=new Map([
    ['empty',''],
    ['script','const prior = 1\n'],
    ['invalid','const prior =\nexport const value = prior\n'],
    ['exported','export const prior = 1\n'],
    ['rename','const prior = 1\nexport const value = prior\n'],
  ])
  const scenarios=['restore','create','quoted-new','quoted-tracked','ignore-root','ignore-nested','ignore-unrelated',...modules.keys()]
    .flatMap(mode=>[[mode,3],[mode,4]])
  scenarios.push(['partial',3])
  for(const [mode,remaining] of scenarios){
    test(`${name} forecasts triage after ${mode} with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const restore=mode==='restore' || mode==='partial'
      const typed=modules.has(mode),quoted=mode.startsWith('quoted-')
      const tracked=mode==='quoted-tracked'
      const rename=mode==='rename'
      const ignore=mode.startsWith('ignore-')
      const task=read(),path=ignore?(mode==='ignore-root'?'.gitignore':'nested/.gitignore'):
        restore?'file.txt':typed?'module.ts':quoted?'café.test.js':'later.test.js'
      const hidden=mode==='ignore-nested'?'nested/local.test.js':'local.test.js'
      if(ignore){
        mkdirSync(join(task.cwd,'nested'),{recursive:true})
        writeFileSync(join(task.cwd,path),'local.test.js\n')
        if(mode==='ignore-unrelated')writeFileSync(join(task.cwd,'.gitignore'),'local.test.js\n')
        writeFileSync(join(task.cwd,hidden),'export const hidden = true\n')
        assert.equal(git(task.cwd,['check-ignore','--',hidden]),hidden)
      }
      if(restore)writeFileSync(join(task.cwd,path),'Local edit')
      if(quoted)git(task.cwd,['config','core.quotePath','true'])
      if(tracked){
        writeFileSync(join(task.cwd,path),'export const regression = false\n')
        git(task.cwd,['add','--',path])
        assert.equal(git(task.cwd,['ls-files','-z','--',path]),path+'\0')
      }
      if(typed)writeFileSync(join(task.cwd,path),modules.get(mode))
      if(mode!=='restore' && !typed)writeFileSync(join(task.cwd,'guide.md'),'Unrelated documentation')
      const baseline=workspaceDigest(task.cwd)
      const pathPattern=restore?'^file\\.txt$':typed?'\\.ts$':'\\.test\\.js$'
      const {project,frozen}=postExecuteTriageProject(app,repository,task,pathPattern)
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:[path],instructionDigest:frozen.digest})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:typed,testBeforeReview:true,testEvidence:restore?{baseline,status:'passed'}:undefined,
        limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.deepEqual(before.stages.slice(before.stageIndex,before.stageIndex+4),['execute','simplify','documentation-check','quality'])
      assert.deepEqual(previewFocusedTests(before).paths,restore || typed || tracked?[path]:[])
      if(typed){
        assert.equal(app.workflows.privateRenameSource(before,path),rename)
        app.workflows.assessActivityLint=async current=>({changes:[],evidence:{baseline:current.baseline,
          paths:[path],status:'passed',errors:0,warnings:0,onChangedLines:0,diagnostics:[]}})
      }
      const clean={summary:'Synthetic route',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const content=ignore?'# Reveal local tests\n':rename?modules.get(mode).replaceAll('prior','candidate'):'export const regression = true\n'
      const original=ignore?'local.test.js\n':restore?'Local edit':tracked?'export const regression = false\n':modules.get(mode)
      const change=original?{path,baseSha256:digest(Buffer.from(original)),
        edits:[{search:original,replacement:restore?'before':content,startLine:null}]}:{path,content}
      results.push({...clean,paths:[path],proposals:[{title:'Apply fixture edit',reason:'Exercise the resulting diff',changes:[change]}]})
      if(!restore && !rename)results.push({...clean})
      results.push({...clean,documentation:plan.documentation})
      const expected=['execute',...(restore || rename?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining)
      while(results.length<expected.length)results.push({...clean})
      const reachesTests=mode!=='partial' && mode!=='ignore-unrelated' && expected.includes('quality')
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesTests?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachesTests)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      assert.notEqual(finished.baseline,baseline)
      assert.deepEqual(previewFocusedTests(finished).paths,mode==='partial' || mode==='ignore-unrelated'?[]:[ignore?hidden:path])
      assert.equal(readFileSync(join(task.cwd,path),'utf8'),restore?'before':content)
      assert.equal(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'),restore)
      assert.equal(events.some(event=>event.type==='private_renames_verified'),rename)
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      if(quoted){
        const simplify=taskFromPrompt(calls[1])
        assert.deepEqual(simplify.writablePaths,[path])
      }
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
        expected.map(stage=>[stage,'codex']))
      assert.equal(calls.length,expected.length)
      assert.deepEqual(triage,reachesTests?['gemini']:[])
    })
  }

  for(const mode of ['negation','no-parent','no-deletion','global','global-miss','global-local-override','global-no-deletion','global-default','info-override','still-ignored','revealed','revealed-ordinary','hidden-test','revealed-planned','revealed-deletable','executable','mode-disabled'])for(const remaining of [3,4]){
    test(`${name} checks ${mode} visibility with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const external=mode.startsWith('global') || mode==='info-override'
      const task=read(),localRule=external || ['negation','no-parent','no-deletion'].includes(mode)
      const prohibited=mode==='no-deletion' || mode==='global-no-deletion'
      const hidden=['negation','global','global-default'].includes(mode)
      const executable=['executable','mode-disabled'].includes(mode)
      const path=executable?'file.txt':localRule?'nested/.gitignore':'.gitignore'
      const ordinary=mode==='revealed-ordinary'
      const plannedReveal=mode==='revealed-planned' || mode==='revealed-deletable'
      const hiddenTest=mode==='hidden-test'
      const local=localRule?'nested/local.txt':ordinary?'local.txt':'local.test.js'
      const planned='later.test.js'
      let baseSha=task.baseSha,original='before',edited='Local change'
      if(executable){
        git(task.cwd,['config','core.fileMode',String(mode==='executable')])
        chmodSync(join(task.cwd,path),0o755)
        if(mode==='mode-disabled')writeFileSync(join(task.cwd,path),edited)
        else edited=original
      }else{
        mkdirSync(join(task.cwd,'nested'),{recursive:true})
        if(external){
          const config=join(app.store.root,'synthetic-config')
          mkdirSync(join(config,'git'),{recursive:true})
          const file=join(config,'git','ignore')
          writeFileSync(file,mode==='global-miss'?'nested/other.txt\n':'nested/local.txt\n')
          if(mode==='global-default'){
            for(const [key,value] of Object.entries({XDG_CONFIG_HOME:config,GIT_CONFIG_GLOBAL:join(config,'empty-config')})){
              const old=process.env[key]
              process.env[key]=value
              t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old})
            }
          }else git(task.cwd,['config','core.excludesFile',file])
          if(mode==='info-override'){
            const info=git(task.cwd,['rev-parse','--path-format=absolute','--git-path','info/exclude'])
            writeFileSync(info,'!nested/local.txt\n')
          }
        }
        original=localRule?(external?(mode==='global-local-override'?'!nested/local.txt\n':'# No local exclusion\n'):
          mode==='no-parent'?'# No exclusion\n':'nested/local.txt\n'):
          mode==='revealed' || ordinary || plannedReveal?'# Visible in base\n':'local.test.js\n'
        writeFileSync(join(task.cwd,'.gitignore'),original)
        git(task.cwd,['add','--','.gitignore'])
        git(task.cwd,['commit','-m','Synthetic visibility rules'])
        baseSha=git(task.cwd,['rev-parse','HEAD'])
        edited=localRule?'!local.txt\n':hiddenTest?'# Local exclusion removed\n':local+'\n# Changed comment\n'
        writeFileSync(join(task.cwd,path),edited)
        writeFileSync(join(task.cwd,local),'Preserved content')
      }
      const baseline=workspaceDigest(task.cwd)
      const {project,frozen}=postExecuteTriageProject(app,repository,task,executable?'^file\\.txt$':'\\.test\\.js$')
      const deletable=localRule && !prohibited
      if(external)assert(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local))
      if(ordinary || plannedReveal)assert(git(task.cwd,['ls-files','--others','--ignored','--exclude-standard','-z']).split('\0').includes(local))
      if(hiddenTest)assert(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local))
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:plannedReveal?[path,local]:localRule || ordinary?[path,planned]:[path],
        instructionDigest:frozen.digest,deletionPaths:deletable?[path]:mode==='revealed-deletable'?[local]:undefined})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseSha,baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:false,testBeforeReview:true,limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      const clean={summary:'Synthetic visibility',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const change={path,baseSha256:digest(edited),...(deletable?{deleteFile:true}:{edits:[{search:edited,
        replacement:prohibited?'!local.txt\n# Keep the rule\n':mode==='executable'?'After':original,startLine:null}]})}
      const changes=[change]
      if(mode==='revealed-deletable')changes.push({path:local,baseSha256:digest(Buffer.from('Preserved content')),deleteFile:true})
      results.push({...clean,paths:changes.map(item=>item.path),proposals:[{title:'Synthetic change',reason:'Check visibility',changes}]})
      const simplify=prohibited || mode==='executable' || mode==='revealed-planned'
      if(simplify)results.push({...clean})
      results.push({...clean,documentation:plan.documentation})
      while(results.length<remaining)results.push({...clean})
      const reachable=remaining===4 || hidden || ['revealed','revealed-deletable','mode-disabled'].includes(mode)
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachable?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachable)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic assertion failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      const expected=['execute',...(simplify?['simplify']:[]),'documentation-check','quality','review'].slice(0,remaining)
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),expected)
      assert.equal(calls.length,expected.length)
      const actual=expected.includes('quality') && (hidden || plannedReveal || ['revealed','executable','mode-disabled'].includes(mode))
      assert.deepEqual(triage,actual?['gemini']:[])
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      if(mode==='revealed-deletable')assert.equal(statSync(join(task.cwd,local),{throwIfNoEntry:false}),undefined)
      else if(!executable)assert.equal(readFileSync(join(task.cwd,local),'utf8'),'Preserved content')
      if(hiddenTest || plannedReveal){
        const inventory=git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
        assert.deepEqual(inventory,mode==='revealed-planned'?[local]:[])
        assert.equal(git(task.cwd,['diff','--name-only',baseSha,'--']),'')
        assert.deepEqual(previewFocusedTests(finished).paths,hiddenTest?[]:[local])
        assert.equal(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'),!simplify)
        assert.equal(finished.attempts,finished.limits.maxAttempts)
      }
      if(hidden)assert.deepEqual(previewFocusedTests(finished).paths,[planned])
      if(external){
        const visible=git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').includes(local)
        assert.equal(visible,!hidden)
        if(!hidden)assert.deepEqual(previewFocusedTests(finished).paths,[])
      }
      if(ordinary){
        assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),[local])
        assert.equal(git(task.cwd,['diff','--name-only',baseSha,'--']),'')
        assert.deepEqual(previewFocusedTests(finished).paths,[])
        assert(!expected.includes('simplify'))
      }
      if(mode==='still-ignored')assert.deepEqual(previewFocusedTests(finished).paths,[])
      if(mode==='executable')assert.equal(statSync(join(task.cwd,path)).mode & 0o111,0o111)
    })
  }

  for(const mode of ['root','nested','unmatched','outside','tracked'])for(const remaining of [3,4]){
    test(`${name} restores ${mode} ignore rules with ${remaining} attempts`,async t=>{
      const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
      const task=read(),nested=mode==='nested' || mode==='outside'
      const rule=nested?'nested/.gitignore':'.gitignore'
      const local=mode==='nested'?'nested/local.txt':'local.txt'
      const planned='later.test.js'
      const original=mode==='unmatched'?'other.txt\n':'local.txt\n'
      const edited='# Local rule removed\n'
      const disappears=mode==='root' || mode==='nested'
      mkdirSync(join(task.cwd,'nested'),{recursive:true})
      writeFileSync(join(task.cwd,rule),original)
      git(task.cwd,['add','--',rule])
      if(mode==='tracked'){
        writeFileSync(join(task.cwd,local),'Tracked baseline')
        git(task.cwd,['add','-f','--',local])
      }
      git(task.cwd,['commit','-m','Synthetic ignore baseline'])
      const baseSha=git(task.cwd,['rev-parse','HEAD'])
      writeFileSync(join(task.cwd,rule),edited)
      writeFileSync(join(task.cwd,local),'Preserved local content')
      const inventory=()=>git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean)
      assert.deepEqual(inventory(),mode==='tracked'?[]:[local])
      const baseline=workspaceDigest(task.cwd)
      const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:[rule,planned],instructionDigest:frozen.digest})
      save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),baseSha,baseline,project,plan,
        snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
        lintBeforeReview:false,testBeforeReview:true,limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(before.plan.approval.digest,before.plan.digest)
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert(!before.plan.paths.includes(local))
      assert.deepEqual(previewFocusedTests(before).paths,[])
      const clean={summary:'Synthetic ignore restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      results.push({...clean,paths:[rule],proposals:[{title:'Restore ignore rule',reason:'Restore the approved file',
        changes:[{path:rule,baseSha256:digest(Buffer.from(edited)),edits:[{search:edited,replacement:original,startLine:null}]}]}]},
        {...clean,documentation:plan.documentation},{...clean},{...clean})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      // Four attempts also permit creating the planned test and running simplify.
      const reachable=disappears || remaining===4
      assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachable?['gemini']:[])
      assert.equal(probes.includes('gemini'),reachable)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic failure after restoration')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.equal(finished.baseline,workspaceDigest(task.cwd))
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),original)
      assert.equal(readFileSync(join(task.cwd,local),'utf8'),'Preserved local content')
      assert.deepEqual(inventory(),disappears || mode==='tracked'?[]:[local])
      assert.deepEqual(previewFocusedTests(finished).paths,disappears?[planned]:[])
      assert(events.some(event=>event.type==='stage_skipped' && event.data.stage==='simplify'))
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
      const expected=['execute','documentation-check','quality','review'].slice(0,remaining)
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
        expected.map(stage=>[stage,'codex']))
      assert.equal(calls.length,expected.length)
      assert.deepEqual(triage,disappears?['gemini']:[])
    })
  }

  for(const stage of ['quality','test-triage'])test(name+' stops an unconfirmed '+stage+' recipient before dispatch',async t=>{
    const {app,activity,call,read,save,ui,calls}=await recoveryFixture(t)
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{}}}
    save({...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality'),project,
      plan:approvedRecoveryPlan(task),workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:false})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    const queued=read()
    assert.equal(queued.status,'queued')
    assert(selection.stages.some(row=>row.stage==='quality' && row.provider==='codex'))
    assert(!selection.stages.some(row=>row.stage==='test-triage' || row.provider==='gemini'))
    // Simulate an unexpected transition after confirmation, including an unlisted stage on the same provider.
    if(stage==='quality')save({project:{...project,providerPolicy:{provider:'codex',stages:{quality:'gemini'}}}})
    else save({testBeforeReview:true})
    app.workflows.focusedTestRunner=failingFocusedTestRunner
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked',read().error)
    assert.equal(read().attempts,queued.attempts)
    assert.equal(calls.length,0)
    assertBlockedBeforeDispatch(app,queued,'execution_recipient_changed')
  })

  test(name+' excludes impossible review recipients and includes newly eligible planned files',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,requests,calls,repository}=await recoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    writeFileSync(join(task.cwd,'guide.md'),'Only documentation changed.\n')
    writeJson(join(repository,'.codex/review-policy.json'),{version:1,lintRepairRules:['no-shadow']})
    const frozen=snapshot(task.project)
    app.store.put('snapshots',frozen)
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'\\.test\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{
      remediate:'openai-compatible','test-triage':'openai-compatible'}}}
    const baseline=workspaceDigest(task.cwd)
    const plan=approvedRecoveryPlan({...task,baseline},{other:true,implementation:['later.test.js']})
    save({...operations[name].patch,stage:'review',stageIndex:task.stages.indexOf('review'),baseline,
      project,plan,snapshotId:frozen.id,lintBeforeReview:true,testBeforeReview:true,
      autoConduct:false,delegateProposals:false,delegateLintFixes:true})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.deepEqual(previewFocusedTests(read()).paths,[])
    const input={...activity,...operations[name].fields}
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
    const before=read()
    assert.equal((await call('diagnose',activity)).next,'factory_'+name)
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='remediate' || row.stage==='test-triage'))
    assert(!probes.includes('openai-compatible'))
    assert.deepEqual(read(),before)
    const routed={...project,providerPolicy:{provider:'codex',stages:{remediate:'gemini','test-triage':'claude'}}}
    save({project:routed,limits:{...task.limits,maxCallsPerProvider:1}})
    app.store.event(read(),'runtime_selected',{attemptId:'unrelated-lint-slot',stage:'execute',provider:'gemini'})
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    assert(!probes.includes('gemini'))
    assert(!preview.selection.stages.some(row=>row.trigger==='eslint'))
    save({stage:'execute',stageIndex:task.stages.indexOf('execute'),limits:task.limits})
    probes.length=0
    await assert.rejects(call(name,input),Closed)
    assert(preview.selection.stages.some(row=>row.trigger==='eslint' && row.provider==='gemini'))
    assert(preview.selection.stages.some(row=>row.stage==='test-triage' && row.provider==='claude'))
    assert(probes.includes('gemini') && probes.includes('claude'))
    assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,1)
  })

  test(name+' binds test triage after a delegated deterministic lint fix invalidates legacy evidence',async t=>{
    const probes=[]
    const {app,call,activity,read,save,ui,requests,calls,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    const task=read()
    delete task.workspaceValidation
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'fixture\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    const plan=approvedRecoveryPlan(task,{implementation:['fixture.js']})
    app.store.put('tasks',{...task,project,plan,testBeforeReview:true,testEvidence:{baseline:task.baseline,status:'passed'},
      delegateLintFixes:false,autoConduct:false,delegateProposals:false})
    assert.deepEqual(previewFocusedTests(read()).paths,['fixture.js'])
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    assert(!probes.includes('gemini'))
    save({delegateLintFixes:true,lintVerification:true})
    await assert.rejects(call(name,input),Closed)
    assert(!preview.selection.stages.some(row=>row.stage==='test-triage'))
    save({lintVerification:false,project:{...project,providerPolicy:{provider:'codex',stages:{'test-triage':'openai-compatible'}}}})
    const before=read()
    assert.equal((await call('diagnose',activity)).next,'review_test_triage_provider_locally')
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,2)
    assert.deepEqual(read(),before)
    assert(!probes.includes('openai-compatible'))
    assert(!requests.includes(operations[name].command))
    save({project})
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    await call(name,input)
    const selected=preview.selection.stages.filter(row=>row.stage==='test-triage')
    assert.equal(selected.length,1)
    assert.equal(selected[0].provider,'gemini')
    assert.equal(selected[0].conditional,true)
    assert(!preview.selection.stages.some(row=>row.trigger==='eslint'))
    assert(probes.includes('gemini'))
    assert.equal(requests.filter(command=>command===operations[name].command).length,1)
    assert(!requests.includes('task.stop'))
    app.workflows.assessActivityLint=async current=>({
      evidence:{baseline:current.baseline,status:'passed',paths:['fixture.js'],errors:0,warnings:0,onChangedLines:0,diagnostics:[]},
      changes:current.lintVerification?[]:[{path:'fixture.js',content:'const fixture = 2\n'}]
    })
    await app.workflows.perform(read(),new AbortController())
    assert.equal(read().status,'awaiting_changes_approval')
    const proposalId=read().lintProposalId
    app.workflows.conduct(read())
    const fixed=read()
    assert.equal(fixed.status,'queued')
    assert.equal(fixed.lintVerification,true)
    assert.notEqual(fixed.baseline,task.baseline)
    assert.equal(fixed.testEvidence.baseline,task.baseline)
    assert.equal(app.store.get('proposals',proposalId).decision.actor,'delegated_lint')
    assert.equal(calls.length,0)
    let runs=0
    app.workflows.focusedTestRunner=async()=>{runs++;return {exitCode:1,durationMs:1,
      stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}}
    const reached=new Error('Synthetic review reached')
    app.workflows.model.run=async request=>{
      calls.push(request)
      if(request.evidence?.testTriage)return {result:{summary:'Synthetic failure',failures:[]}}
      throw reached
    }
    await assert.rejects(app.workflows.perform(fixed,new AbortController()),error=>error===reached)
    assert.equal(runs,1)
    assert.deepEqual(calls.map(request=>request.project.provider),[selected[0].provider,'codex'])
    assert.equal(read().testEvidence.baseline,fixed.baseline)
    assert.equal(read().testEvidence.triageMeta.requestedRuntime.provider,selected[0].provider)
    assert.equal(dialogs,3)
  })
}

for(const name of ['resume','answer'])test(name+' previews the effective correction and remaining provider groups',async t=>{
  let unavailable=true
  const probes=[]
  const {call,activity,save,read,ui,requests}=await recoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const task=read()
  const patch={stage:'remediate',stageIndex:task.stages.indexOf('quality'),status:name==='answer'?'awaiting_answers':'interrupted',
    questions:name==='answer'?['Fixture correction question']:[],findingBatches:[{stage:'remediate'},{stage:'openapi'},{stage:'documentation'}],
    project:{...task.project,providerPolicy:{provider:'codex',stages:{remediate:'gemini',openapi:'claude'}}}}
  save(patch)
  const input={...activity,...operations[name].fields}
  let dialogs=0,selection
  ui.confirm=()=>{dialogs++;return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert.equal(dialogs,0)
  for(const provider of ['gemini','claude','codex'])assert(probes.includes(provider))
  unavailable=false
  ui.confirm=(_,packet)=>{
    dialogs++
    selection=displayedExecution(packet).selection
    save({stage:'openapi',findingBatches:patch.findingBatches.slice(1)})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(selection.stages.slice(0,3).map(({stage,provider})=>[stage,provider]),[['remediate','gemini'],['openapi','claude'],['documentation','codex']])
  assert(!requests.includes(operations[name].command))
  save(patch)
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(read().stage,'remediate')
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
  assert(!requests.includes('task.stop'))
})

for(const name of ['resume','answer'])test(name+' requires fresh predecessor integration before consent and dispatch',async t=>{
  let changeDuringProbe=false,predecessorPath
  const {app,call,activity,save,read,ui,requests,root}=await recoveryFixture(t,async()=>{
    if(changeDuringProbe)writeFileSync(predecessorPath,'Changed during availability check')
    return {status:'ready'}
  })
  const workspace=app.projects.workspace(activity.projectId,'HEAD')
  const predecessor=app.workflows.create({projectId:activity.projectId,workspaceId:workspace.id,profile:'feature',goal:'Private predecessor'})
  predecessorPath=join(workspace.path,'file.txt')
  assert.equal((await app.command('task.validation-check',{id:predecessor.id})).status,'checked')
  const pending=app.store.get('tasks',predecessor.id)
  assert.equal(pending.status,'draft')
  save({dependencies:[predecessor.id]})
  let dialogs=0
  ui.confirm=()=>{dialogs++;return false}
  async function blocked(){
    const before=read()
    const result=await call('diagnose',activity)
    assert.equal(result.next,'review_dependency_integration_locally')
    assert(result.blockers.includes('dependencies_pending'))
    for(const value of [predecessor.id,root,'Private predecessor'])assert(!JSON.stringify(result).includes(value))
    assert(!result.eligible.includes('factory_resume'))
    await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
    assert.equal(dialogs,0)
    assert.deepEqual(read(),before)
  }
  await blocked()
  app.store.put('tasks',{...pending,status:'ready_for_manual_review',finalDigest:pending.baseline})
  await blocked()
  await app.command('task.integrate',{id:activity.id,note:'Reviewed fixture integration'})
  assert.equal(read().integration.predecessors[predecessor.id],pending.baseline)
  save(structuredClone(operations[name].patch))
  const input={...activity,...operations[name].fields}
  assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
  const before=read()
  ui.confirm=()=>{dialogs++;writeFileSync(predecessorPath,'Changed during consent');return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(dialogs,1)
  assert.deepEqual(read(),before)
  assert(!requests.includes(operations[name].command))
  assert.equal((await call('diagnose',activity)).next,'review_dependency_integration_locally')
  writeFileSync(predecessorPath,'before')
  ui.confirm=()=>{changeDuringProbe=true;return true}
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(read(),before)
  assert.equal(read().answers.length,before.answers.length)
  changeDuringProbe=false
  writeFileSync(predecessorPath,'before')
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert(!requests.includes('dependencies.approve') && !requests.includes('task.integrate'))
})

for(const reason of ['changed','unavailable'])test('PR feedback diagnosis distinguishes '+reason+' without exposing the snapshot',async t=>{
  const {app,call,activity,read,save,ui,requests,root}=await recoveryFixture(t)
  const task=read()
  save({stage:'execute',stageIndex:task.stages.indexOf('execute'),source:{items:[],feedback:{url:'https://example.invalid/private',digest:'private-selection'}}})
  let checks=0,dialogs=0
  app.workflows.checkPullFeedback=async()=>{checks++;if(reason==='changed')return false;throw Error('Private failure '+root)}
  assert.equal(await app.workflows.verifyFeedback(read(),new AbortController().signal),false)
  assert.equal(read().status,'blocked')
  assert.equal(app.store.events(activity.id).at(-1).data.reason,reason)
  app.store.event(read(),'desktop_notification_failed')
  const before=read()
  ui.confirm=()=>{dialogs++;return false}
  const result=await call('diagnose',activity)
  assert.deepEqual(result.blockers,['feedback_'+reason])
  assert.equal(result.next,reason==='changed'?'review_fresh_pr_snapshot_locally':'check_github_access_and_resume_locally')
  assert(!result.eligible.includes('factory_resume'))
  for(const value of [root,'private-selection','example.invalid',before.error])assert(!JSON.stringify(result).includes(value))
  await assert.rejects(call('resume',activity),error=>error.code==='unavailable')
  assert.equal(dialogs,0)
  assert.equal(checks,1)
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start') && !requests.includes('task.stop'))
  app.workflows.save({...read(),status:'queued',error:null},'queued')
  app.workflows.save({...read(),status:'blocked',error:'Workspace validation needs attention.'},'workspace_validation_blocked')
  const latest=await call('diagnose',activity)
  assert.deepEqual(latest.blockers,['workspace_validation'])
  assert(latest.eligible.includes('factory_resume'))
})

function approvedRecoveryPlan(task,{openApi=false,other=false,implementation=['file.txt'],instructionDigest,patternChecks,deletionPaths}={}){
  const topic=(required,path)=>({status:required?'required':'not_applicable',reason:'Fixture scope',
    paths:required?[path]:[],targets:required?['Fixture contract']:[],evidence:['file.txt']})
  const documentation={openApi:topic(openApi,'api.yaml'),other:topic(other,'guide.md')}
  const body={baseline:task.baseline,summary:'Fixture plan',externalArtifacts:[],documentation,
    ...(instructionDigest && {instructionDigest}),paths:[...implementation,...documentation.openApi.paths,...documentation.other.paths],
    ...((patternChecks || deletionPaths) && {details:{...(patternChecks && {patternChecks}),...(deletionPaths && {deletionPaths})}})}
  const key=digest(body)
  return {...body,digest:key,approval:{digest:key,note:'Fixture approval'}}
}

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

async function guidePlanningFixture(t){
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

async function omitFixtureGuide(app,task){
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

async function hookRecoveryFixture(t,providerReadiness,results=[],{implementation=['file.txt'],other=true}={}){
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

for(const name of ['resume','answer'])test(name+' verifies hook receipts and all reachable providers before dispatch',async t=>{
  let unavailable=true
  const probes=[]
  const {app,read,save,call,activity,applied,configured,ui,requests,calls}=await hookRecoveryFixture(t,async provider=>{
    probes.push(provider)
    return unavailable && provider==='gemini'?{status:'blocked',reason:'probe_failed'}:{status:'ready'}
  })
  const original={...configured,...(name==='answer'?operations.answer.patch:{})}
  const input={...activity,...operations[name].fields}
  const reset=()=>{
    app.store.put('tasks',original)
    app.store.put('proposals',applied)
    probes.length=0
  }
  reset()
  let dialogs=0,preview
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return false}
  await assert.rejects(call(name,input),error=>error.code==='subscription')
  assert(probes.includes('gemini') && probes.includes('claude'))
  assert.equal(dialogs,0)
  assert.deepEqual(read(),original)
  unavailable=false
  await assert.rejects(call(name,input),Closed)
  assert.equal(dialogs,1)
  assert.deepEqual(read(),original)
  assert.equal(preview.selection.stateDigest,digest(original))
  for(const [stage,provider] of [['remediate','gemini'],['documentation','claude'],['documentation-check','codex'],['quality','codex']]){
    const rows=preview.selection.stages.filter(row=>row.stage===stage)
    assert.equal(rows.length,1,stage)
    assert.equal(rows[0].provider,provider)
    assert.equal(rows[0].conditional,true)
  }
  for(const patch of [{autoConduct:false},{delegateProposals:false},{remediationRounds:original.limits.maxRemediationRounds}]){
    reset();save(patch)
    await assert.rejects(call(name,input),Closed)
    assert(!probes.includes('gemini') && !probes.includes('claude'))
    assert(!preview.selection.stages.some(row=>row.trigger==='delegated_findings'))
    assert.deepEqual(read().nativeHookCheckpoint,original.nativeHookCheckpoint)
  }
  reset();save({automaticHold:'Synthetic hold'})
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert.equal(probes.length,0)
  reset();save({project:{...original.project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}})
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.blockers,['execution_provider'])
  assert(!diagnosis.eligible.includes('factory_'+name))
  assert(!JSON.stringify(diagnosis).includes(original.cwd))
  assert(!JSON.stringify(diagnosis).includes(applied.digest))
  await assert.rejects(call(name,input),error=>error.code==='unavailable')
  assert.equal(probes.length,0)
  const checkpoint=original.nativeHookCheckpoint
  const beforeDialogs=dialogs
  for(const patch of [
    {nativeHookCheckpoint:{...checkpoint,stage:'quality'}},
    {nativeHookCheckpoint:{...checkpoint,baseline:'changed'}},
    {nativeHookCheckpoint:{...checkpoint,applied:[{id:applied.id,digest:'changed'}]}},
    {plan:{...original.plan,approval:{digest:'changed'}}},
    {plan:{...original.plan,summary:'Unapproved plan change'}}
  ]){
    reset();save(patch)
    const before=read()
    await assert.rejects(call(name,input),error=>error.code==='changed')
    assert.deepEqual(read(),before)
    assert.equal(probes.length,0)
  }
  for(const patch of [{title:'Changed after failure'},{decision:{...applied.decision,digest:'changed'}},{status:'rejected'}]){
    reset();app.store.put('proposals',{...applied,...patch})
    await assert.rejects(call(name,input),error=>error.code==='changed')
    assert.deepEqual(read(),original)
    assert.equal(probes.length,0)
  }
  assert.equal(dialogs,beforeDialogs)
  reset()
  ui.confirm=(_,packet)=>{
    displayedExecution(packet)
    app.store.put('proposals',{...applied,title:'Changed during consent'})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.deepEqual(read(),original)
  reset();save({limits:{...original.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
  app.store.event(read(),'runtime_selected',{attemptId:'previous-hook-repair',stage:'remediate',provider:'gemini'})
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await assert.rejects(call(name,input),error=>error.code==='budget')
  assert.equal(probes.length,0)
  assert(!requests.includes(operations[name].command) && !requests.includes('task.stop'))
  assert.equal(calls.length,0)
  assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,1)
})

test('delivery hook reconciliation can reach another delegated correction after the hook restriction clears',async t=>{
  const {app,read,save,call,activity,ui,calls}=await recoveryFixture(t)
  const task=read()
  const plan=approvedRecoveryPlan(task,{other:true})
  const project={...task.project,providerPolicy:{provider:'codex',stages:{documentation:'gemini'}}}
  save({status:'interrupted',stage:'remediate',stageIndex:task.stages.length,plan,project,
    hookRecovery:{paths:['file.txt']},remediationRounds:1,autoConduct:true,delegateProposals:true,lintBeforeReview:false})
  const before=read()
  assert(before.limits.maxRemediationRounds>before.remediationRounds)
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return false}
  await assert.rejects(call('resume',activity),Closed)
  assert.deepEqual(read(),before)
  assert(preview.selection.stages.some(row=>row.stage==='documentation' && row.provider==='gemini'))
  const next=read()
  app.workflows.next(next)
  assert.equal(next.hookRecovery,null)
  assert.equal(next.stage,'simplify')
  assert.equal(calls.length,0)
})

for(const name of ['resume','answer']){
  for(const remaining of [2,3])test(`${name} checks triage only after a reachable test correction with ${remaining} attempts`,async t=>{
    const probes=[]
    const path='later.test.js'
    const review=reviewRequiringDecision('Add the missing regression','future-test')
    review.findings[0].repairPaths=[path]
    const clean={summary:'Synthetic result',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const results=[review,{...clean,paths:[path],proposals:[{title:'Add regression',reason:'Cover the selected finding',
      changes:[{path,content:'export const regression = true\n'}]}]}]
    if(remaining===3)results.push({...clean})
    const {app,activity,read,save,call,ui,calls}=await hookRecoveryFixture(t,async provider=>{
      probes.push(provider);return {status:'ready'}
    },results,{implementation:['file.txt',path],other:false})
    const task=read()
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'\\.test\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{'test-triage':'gemini'}}}
    save({...operations[name].patch,project,splitPolicy:false,workspaceValidation:undefined,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
    const before=read()
    assert.equal(before.limits.maxCallsPerProvider,undefined)
    assert.equal(before.plan.approval.digest,before.plan.digest)
    assert.doesNotThrow(()=>app.workflows.verifyHookRecovery(before))
    assert.deepEqual(previewFocusedTests(before).paths,[])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    assert.equal(selection.stages.some(item=>item.stage==='test-triage'),remaining===3)
    assert.equal(probes.includes('gemini'),remaining===3)
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic assertion')
    await runQueuedRecovery(app)
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.deepEqual(triage,remaining===3?['gemini']:[])
    assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['review','remediate','quality'].slice(0,remaining))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),'export const regression = true\n')
  })

  for(const [start,blocked] of [['documentation-check','quality'],['quality','review'],['documentation-check',null]]){
    test(`${name} rechecks focused transitions from ${start} with ${blocked || 'available'} capacity`,async t=>{
      const probes=[]
      const {app,activity,read,save,call,ui,repository,calls}=await recoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      })
      const task=read(),kind='feature-split-prs',path='file.txt'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      const project={...task.project,instructionPaths:['AGENTS.md','skills'],providerPolicy:{provider:'codex',
        stages:{quality:'gemini',review:'claude',[kind]:'codex'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const original=approvedRecoveryPlan(task,{instructionDigest:frozen.digest})
      const {approval,digest:previous,...body}=original
      body.details={reuseParentDocumentation:true,patternChecks:[{path,classification:'existing_pattern',precedentPath:path,
        reason:'Existing fixture',evidence:[path]}]}
      const key=digest(body),plan={...body,digest:key,approval:{...approval,digest:key}}
      assert.notEqual(previous,key)
      const assessment={reviewedBaseline:task.baseline,verdict:'approved',objectiveGate:'pass',remainingChecks:[],priorFindings:[],
        gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({
          name,status:'pass',reason:'Fixture evidence',evidence:[path]})),coverage:[{path,behavior:'Original fixture',evidence:[path],gaps:[]}]}
      const record={stage:'review',baseline:task.baseline,result:{summary:'Reviewed fixture',reviewAssessment:assessment,
        paths:[path],questions:[],findings:[],proposals:[],validationGaps:[]}}
      const parent={...task,id:'fixture-parent',project,snapshotId:frozen.id,status:'ready_for_manual_review',
        finalDigest:task.baseline,documentation:plan.documentation,results:[record]}
      app.store.put('tasks',parent)
      const priorReview={complete:true,structured:true,baseline:task.baseline,stages:[record],findings:[],validationGaps:[]}
      const current={...task,project,plan,parentTaskId:parent.id,priorReview,snapshotId:frozen.id}
      const anchor=captureContinuation(app.store,current)
      assert(anchor?.parentDocumentation)
      const proposal=prepareProposal(app.store,current,project,task.cwd,{title:'Update fixture',reason:'Exercise focused entry',
        changes:[{path,content:'reviewed'}]},plan.paths)
      const applied=decideProposal(app.store,proposal,'approve',proposal.digest,'Approve the fixture edit')
      assert.equal(applied.digest,proposalDigest(applied))
      const baseline=workspaceDigest(task.cwd)
      save({...operations[name].patch,project,plan,snapshotId:frozen.id,baseline,priorReview,parentTaskId:parent.id,
        continuationAnchor:anchor,proposalIds:[applied.id],stage:start,stageIndex:task.stages.indexOf(start),splitPolicy:true,
        risk:'yellow',lintBeforeReview:false,testBeforeReview:false,workspaceValidation:undefined,
        limits:{...task.limits,maxAttempts:task.attempts+2,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
      assert(app.workflows.reviewFocus(read()))
      assert.equal(app.workflows.instructionStatus(read()).changed,false)
      if(blocked)app.store.event(read(),'runtime_selected',{attemptId:'prior-focused',stage:blocked,provider:project.providerPolicy.stages[blocked]})
      const before=read()
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(item=>item.stage===kind),!blocked)
      assert.equal(calls.length,0)
      assert.equal(read().attempts,before.attempts)
      const reached=new Error('Focused review dispatched')
      app.workflows.model.run=async input=>{calls.push(input);throw reached}
      const perform=()=>app.workflows.perform(read(),new AbortController())
      if(blocked){
        await perform()
        assert.equal(read().status,'blocked')
        assert.equal(read().stage,blocked)
        assert.equal(read().budgetProvider,project.providerPolicy.stages[blocked])
        assert.equal(read().attempts,before.attempts)
        assert.equal(calls.length,0)
      }else{
        await assert.rejects(perform(),error=>error===reached)
        assert.deepEqual(calls.map(input=>input.project.provider),['claude'])
        assert.equal(read().attempts,before.attempts+1)
      }
      const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
      assert.equal(reservations.length,1)
      assert.equal(reservations[0].data.attemptId==='prior-focused',Boolean(blocked))
    })
  }

  for(const auxiliary of ['remediate','test-triage'])for(const [start,remaining,expected] of [
    ['documentation-check',1,false],['documentation-check',2,true],['quality',1,true],
  ])test(`${name} reaches ${auxiliary} from ${start} with ${remaining} attempts`,async t=>{
    const probes=[]
    const {app,activity,read,save,call,ui,calls,enableRepair,input}=await lintRecoveryFixture(t,name,async provider=>{
      probes.push(provider);return {status:'ready'}
    })
    if(auxiliary==='remediate')enableRepair()
    const task=read()
    const plan=approvedRecoveryPlan(task,{implementation:['fixture.js']})
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}'],pathPattern:'fixture\\.js$'}
    const project={...task.project,testRecipes:{isolated:recipe},providerPolicy:{provider:'codex',stages:{[auxiliary]:'gemini'}}}
    save({stage:start,stageIndex:task.stages.indexOf(start),project,plan,documentation:plan.documentation,
      workspaceValidation:undefined,autoConduct:false,delegateProposals:false,splitPolicy:false,
      lintBeforeReview:auxiliary==='remediate',testBeforeReview:auxiliary==='test-triage',
      limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
    const before=read()
    assert(before.stageIndex>=0)
    assert.equal(workspaceDigest(before.cwd),before.baseline)
    assert.equal(app.workflows.instructionStatus(before).changed,false)
    if(auxiliary==='test-triage')assert.deepEqual(previewFocusedTests(before).paths,['fixture.js'])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),before)
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,input)
    assert.equal(selection.stages.some(row=>row.stage===auxiliary && row.conditional),expected)
    assert.equal(probes.includes('gemini'),expected)
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
    app.workflows.assessActivityLint=async current=>({changes:[],evidence:{baseline:current.baseline,status:'errors',
      paths:['fixture.js'],errors:1,warnings:0,onChangedLines:1,diagnostics:[{path:'fixture.js',line:1,column:1,
        severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}})
    app.workflows.focusedTestRunner=async()=>({exitCode:1,durationMs:1,
      stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''})
    const reached=new Error('Synthetic dispatch observed')
    app.workflows.model.run=async request=>{
      calls.push(request)
      if(request.evidence?.testTriage)return {result:{summary:'Synthetic failure',failures:[]}}
      const stage=read().stage
      if(stage==='documentation-check')return {result:withContract(request,{summary:'Fixture assessment',paths:[],
        documentation:plan.documentation,questions:[],findings:[],proposals:[],validationGaps:[]})}
      throw reached
    }
    const perform=()=>app.workflows.perform(read(),new AbortController())
    if(start==='documentation-check')await perform()
    assert.equal(read().stage,'quality')
    if(!expected){
      await perform()
      assert.equal(read().status,'blocked')
      assert.deepEqual(calls.map(request=>request.project.provider),['codex'])
    }else{
      if(auxiliary==='remediate'){
        await perform()
        assert.equal(read().stage,'remediate')
      }
      await assert.rejects(perform(),error=>error===reached)
      assert.equal(calls.filter(request=>request.project.provider==='gemini').length,1)
      if(auxiliary==='test-triage')assert.equal(read().testEvidence.triageMeta.requestedRuntime.provider,'gemini')
    }
    const reservations=app.store.events(activity.id).filter(event=>event.type==='runtime_selected')
    assert.equal(reservations.length,remaining)
    assert.equal(reservations.some(event=>event.data.provider==='gemini'),expected && auxiliary==='remediate')
  })

  for(const mode of ['crossed','covered','policy','block-comment','template','oversized']){
    test(`${name} checks the same internal path and frozen policy before a four-call split route (${mode})`,async t=>{
      const probes=[],results=[]
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{other:false})
      const task=read(),path='internal/value.js',paths=[path,'file.txt']
      const prefix=mode==='block-comment'?'/* fixture */\n':mode==='template'?'const label = `fixture`\n':
        mode==='oversized'?'// '+ 'x'.repeat(8100)+'\n':''
      const source=prefix+'function value() {\n  return 1\n}\n'
      mkdirSync(join(task.cwd,'internal'),{recursive:true})
      writeFileSync(join(task.cwd,path),source)
      const baseline=workspaceDigest(task.cwd)
      const kind='feature-split-prs'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      if(mode==='policy'){
        mkdirSync(join(repository,'.codex'),{recursive:true})
        writeFileSync(join(repository,'.codex/review-policy.json'),JSON.stringify({version:1,lintRepairRules:['no-shadow']}))
      }
      const project={...task.project,providerPolicy:{provider:'codex',stages:{[kind]:'gemini'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const plan=approvedRecoveryPlan({...task,baseline},{implementation:paths,instructionDigest:frozen.digest,
        patternChecks:paths.map(path=>({path,classification:'existing_pattern',precedentPath:path,reason:'Fixture pattern',evidence:[path]}))})
      const finding={...reviewRequiringDecision('Align the return','internal-route').findings[0],id:'internal-route',repairPaths:paths,
        priority:'medium',category:'Fixture',disposition:'must_fix_in_scope',
        attribution:{kind:'introduced',baseEvidence:'Original return',headEvidence:'Changed return',explanation:'Synthetic indentation finding'}}
      const clean={summary:'Synthetic assessment',questions:[],findings:[],proposals:[],uncertainties:[],validationGaps:[],paths:[]}
      const assessment={reviewedBaseline:baseline,verdict:'blocked',objectiveGate:'fail',remainingChecks:[],priorFindings:[],
        coverage:paths.map(item=>({path:item,behavior:'Inspect the approved fixture change',evidence:[item],
          gaps:item===path && mode==='crossed'?['Missing coverage']:[]})),
        gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({
          name,status:'pass',reason:'Checked the synthetic '+name+' boundary',evidence:[path]}))}
      validateStageContract({...task,stage:'quality',baseline,plan},{...clean,findings:[finding],reviewAssessment:assessment})
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('quality'),project,plan,baseline,
        snapshotId:frozen.id,nativeHookCheckpoint:null,splitPolicy:true,risk:'green',remediationRounds:1,
        selectedFindings:[finding],findingBatches:[{stage:'remediate',paths,findings:[finding]}],
        reviewDelta:{fromBaseline:baseline,paths:[],proposalIds:[]},documentation:plan.documentation,
        results:[{stage:'simplify',baseline,result:clean},
          {stage:'documentation-check',baseline,result:{...clean,documentation:plan.documentation}},
          {stage:'quality',baseline,result:{...clean,findings:[finding],reviewAssessment:assessment}}],
        limits:{...task.limits,maxAttempts:task.attempts+4,tokenPolicy:'pause_before_call'}})
      const before=read(),short=mode==='covered'
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.equal(workspaceDigest(before.cwd),baseline)
      assert.deepEqual(before.findingBatches[0].paths,paths)
      assert.equal(frozen.files.some(file=>file.path==='.codex/review-policy.json'),mode==='policy')
      const inspected=await app.command('task.inspect',{id:activity.id})
      const projection=inspected.budget.projection
      assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),short?['simplify','documentation-check']:[])
      for(const [command,input] of [['factory.activities',{projectId:activity.projectId,detail:true}],
        ['factory.inbox',{projectId:activity.projectId}]]){
        const row=(await app.command(command,input)).find(item=>item.id===activity.id)
        assert(row,command)
        assert.deepEqual(row.budget.projection,projection,command)
      }
      const compact=(await app.command('factory.activities',{projectId:activity.projectId})).find(item=>item.id===activity.id)
      assert.deepEqual(compact,{id:activity.id,status:before.status,stage:before.stage})
      assert.equal((await app.command('task.inspect',{id:activity.id})).budget.digest,inspected.budget.digest)
      results.push({...clean,paths:[path],proposals:[{title:'Align return',reason:'Resolve indentation',changes:[{path,
        baseSha256:digest(Buffer.from(source)),edits:[{search:'  return 1',replacement:'    return 1',startLine:null}]}]}]})
      if(!short)results.push({...clean},{...clean,documentation:plan.documentation})
      results.push({...clean},{...clean,splitAssessment:{recommended:true,reason:'Synthetic split',evidence:[path]}},
        {...clean,featureAnalysis:{decision:'keep_together',reason:'Fixture remains cohesive',baseRole:'Fixture',evidence:[path],
          slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage===kind),short)
      assert.equal(probes.includes('gemini'),short)
      assert.equal(calls.length,0)
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      const route=events.find(event=>event.type==='remediation_route').data
      assert.equal(route.reason,short?'verified_internal_indentation':'full_reconciliation')
      const expected=short?['remediate','quality','review',kind]:['remediate','simplify','documentation-check','quality']
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),expected)
      assert.equal(calls.some(request=>request.project.provider==='gemini'),short)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
    })
  }

  for(const deletion of [false,true]){
    test(`${name} uses planned tests only when the untracked correction can disappear (deletion ${deletion})`,async t=>{
      const probes=[],results=[],path='new.txt',later='later.test.js'
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{implementation:[path,later],other:false})
      const task=read()
      const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
      const plan=approvedRecoveryPlan(task,{implementation:[path,later],instructionDigest:frozen.digest,
        deletionPaths:deletion?[path]:[]})
      const finding={...reviewRequiringDecision('Correct the new file','new-file').findings[0],repairPaths:[path]}
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('quality'),project,plan,
        snapshotId:frozen.id,nativeHookCheckpoint:null,workspaceValidation:undefined,splitPolicy:false,
        testBeforeReview:true,lintBeforeReview:false,remediationRounds:1,selectedFindings:[finding],
        findingBatches:[{stage:'remediate',paths:[path],findings:[finding]}],documentation:plan.documentation,
        reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]},
        limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:1,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(workspaceDigest(before.cwd),before.baseline)
      assert.equal(git(before.cwd,['ls-files','--others','--exclude-standard','-z']),path+'\0')
      assert.deepEqual(previewFocusedTests(before).paths,[])
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      const clean={summary:'Synthetic correction',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
      const change={path,baseSha256:digest('reviewed'),...(deletion?{deleteFile:true}:
        {edits:[{search:'reviewed',replacement:'corrected',startLine:null}]})}
      results.push({...clean,paths:[path],proposals:[{title:'Correct the new file',reason:'Resolve the finding',changes:[change]}]},
        {...clean},{...clean,documentation:plan.documentation},{...clean})
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage==='test-triage'),deletion)
      assert.equal(probes.includes('gemini'),deletion)
      assert.equal(calls.length,0)
      const triage=recordTriageProviders(app,'Synthetic fallback failure')
      await runQueuedRecovery(app)
      const finished=read(),events=app.store.events(activity.id)
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
      assert.deepEqual(previewFocusedTests(finished).paths,deletion?[later]:[])
      assert.deepEqual(triage,deletion?['gemini']:[])
      assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
        ['remediate','simplify','documentation-check','quality'])
      assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
    })
  }

  for(const [path,remaining,expected] of [['file.txt',4,false],['file.txt',6,true],['fixture.test.js',4,true]]){
    test(`${name} binds the active ${path} correction to the reachable split analysis with ${remaining} attempts`,async t=>{
      const probes=[],results=[]
      const {app,read,save,call,activity,ui,repository,calls}=await hookRecoveryFixture(t,async provider=>{
        probes.push(provider);return {status:'ready'}
      },results,{implementation:[path],other:false})
      const task=read()
      const kind='feature-split-prs'
      const directory=join(repository,'skills','repo-'+kind)
      mkdirSync(directory,{recursive:true})
      writeFileSync(join(directory,'SKILL.md'),'Synthetic split assessment')
      const project={...task.project,providerPolicy:{provider:'codex',stages:{[kind]:'gemini'}}}
      const frozen=snapshot(project)
      app.store.put('snapshots',frozen)
      const plan=approvedRecoveryPlan(task,{implementation:[path],instructionDigest:frozen.digest})
      const finding={...reviewRequiringDecision('Correct the fixture','active-route').findings[0],repairPaths:[path]}
      save({...operations[name].patch,stage:'remediate',stageIndex:task.stages.indexOf('review'),project,plan,
        snapshotId:frozen.id,nativeHookCheckpoint:null,splitPolicy:true,remediationRounds:1,
        selectedFindings:[finding],findingBatches:[{stage:'remediate',paths:[path],findings:[finding]}],
        reviewDelta:{fromBaseline:task.baseline,paths:[],proposalIds:[]},documentation:plan.documentation,
        limits:{...task.limits,maxAttempts:task.attempts+remaining,tokenPolicy:'pause_before_call'}})
      const before=read()
      assert.equal(app.workflows.instructionStatus(before).changed,false)
      assert.equal(workspaceDigest(before.cwd),before.baseline)
      assert.deepEqual(before.findingBatches[0].paths,[path])
      const output=patch=>({summary:'Synthetic evidence',paths:[],questions:[],findings:[],proposals:[],validationGaps:[],...patch})
      results.push(output({paths:[path],proposals:[{title:'Correct fixture',reason:'Resolve finding',changes:[{path,
        baseSha256:digest(Buffer.from('reviewed')),edits:[{search:'reviewed',replacement:'corrected',startLine:null}]}]}]}))
      if(path==='file.txt')results.push(output({}),output({documentation:plan.documentation}))
      results.push(output({}),output({splitAssessment:{recommended:true,reason:'Synthetic split',evidence:[path]}}),
        output({featureAnalysis:{decision:'keep_together',reason:'Fixture remains cohesive',baseRole:'Fixture',evidence:[path],
          slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}}))
      assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
      assert.deepEqual(read(),before)
      let selection
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call(name,{...activity,...operations[name].fields})
      assert.equal(selection.stages.some(row=>row.stage===kind),expected)
      assert.equal(probes.includes('gemini'),expected)
      assert.equal(calls.length,0)
      await runQueuedRecovery(app)
      const finished=read()
      assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
      const events=app.store.events(activity.id)
      const dispatched=events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage)
      const route=['remediate',...(path==='file.txt'?['simplify','documentation-check']:[]),'quality','review',kind]
      assert.deepEqual(dispatched,route.slice(0,remaining))
      assert.equal(calls.some(request=>request.project.provider==='gemini'),expected)
      assert.equal(events.filter(event=>event.type==='remediation_route').length,1)
      assert.equal(finished.attempts,finished.limits.maxAttempts)
    })
  }
}

test('verified hook resume dispatches the confirmed scheduled and conditional models through human handoff',async t=>{
  const results=[]
  const {app,read,save,call,activity,configured,ui,requests,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  save({status:'running'})
  await app.command('task.model',{id,activityModel:{model:'gpt-scheduled',reasoning:'low',serviceTier:'default'}})
  save({status:'failed'})
  const output=overrides=>({summary:'Synthetic recovery evidence',paths:[],questions:[],proposals:[],findings:[],validationGaps:[],...overrides})
  results.push(
    output({findings:[{title:'Correct the reviewed fixture',rootCauseKey:'fixture-correction',severity:'required',
      remediationSkill:'repo-execute',repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Apply the approved correction'}]}),
    output({paths:['file.txt'],proposals:[{title:'Correct fixture',reason:'Resolve the selected finding',
      changes:[{path:'file.txt',baseSha256:digest(Buffer.from('reviewed')),edits:[{search:'reviewed',replacement:'corrected',startLine:null}]}]}]}),
    output({}),
    output({paths:['guide.md'],documentation:configured.plan.documentation}),
    output({paths:['guide.md'],proposals:[{title:'Document correction',reason:'Reconcile the changed baseline',changes:[{path:'guide.md',content:'Corrected fixture behavior.'}]}]}),
    output({}),output({}),
    output({paths:['file.txt'],understanding:{objective:'Recover the fixture',changes:'Correct file.txt',decisions:'Use the approved scope',
      flow:'Review and reconcile',troubleshooting:'Inspect the checkpoint',validation:'Synthetic evidence',risks:'Fixture only',questions:'No open questions'}})
  )
  let preview,dialogs=0
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
  const response=await call('resume',activity)
  assert.deepEqual(response,{id,started:true,next:'factory_progress'})
  assert.equal(dialogs,1)
  assert.equal(requests.filter(command=>command==='task.start').length,1)
  assert(!requests.includes('task.stop'))
  assert.equal(read().status,'queued')
  assert.deepEqual(read().nativeHookCheckpoint,configured.nativeHookCheckpoint)
  assert.equal(preview.selection.scheduledModel.model,'gpt-scheduled')
  assert.equal(calls.length,0)
  await runQueuedRecovery(app)
  const finished=read()
  assert.equal(finished.status,'ready_for_manual_review',finished.error || finished.automaticHold)
  assert.equal(finished.nativeHookCheckpoint,undefined)
  assert.equal(finished.remediationRounds,1)
  assert.equal(finished.finalDigest,workspaceDigest(finished.cwd))
  assert.notEqual(finished.finalDigest,configured.baseline)
  assert.equal(readFileSync(join(finished.cwd,'file.txt'),'utf8'),'corrected')
  assert.equal(readFileSync(join(finished.cwd,'guide.md'),'utf8'),'Corrected fixture behavior.')
  assert.equal(results.length,0)
  const expected=['review','remediate','simplify','documentation-check','documentation','quality','review','understanding']
  const events=app.store.events(id).filter(event=>event.type==='runtime_selected')
  assert.deepEqual(events.map(event=>event.data.stage),expected)
  assert.equal(calls.length,expected.length)
  assert.equal(new Set(events.map(event=>event.data.attemptId)).size,expected.length)
  for(const [index,stage] of expected.entries()){
    const selected=preview.selection.stages.find(row=>row.stage===stage)
    assert(selected,stage)
    assert.equal(events[index].data.provider,selected.provider,stage)
    assert.equal(events[index].data.model,selected.model,stage)
    assert.equal(calls[index].project.provider,selected.provider,stage)
    assert.equal(calls[index].project.model,selected.model,stage)
  }
  assert.equal(events[0].data.model,'gpt-scheduled')
  assert.equal(events[1].data.provider,'gemini')
  assert.equal(events[4].data.provider,'claude')
  const inspection=await app.command('task.inspect',{id})
  const report=await app.command('task.report',{id})
  assert.equal(inspection.scheduledModel,undefined)
  assert.equal(app.workflows.scheduledModel(id),null)
  assert.equal(inspection.reviewStatus.baseline,finished.finalDigest)
  assert.equal(inspection.mergeValidation.baseline,finished.finalDigest)
  assert.deepEqual(report.reviewStatus,inspection.reviewStatus)
  assert.deepEqual(report.mergeValidation,inspection.mergeValidation)
  assert.equal((await call('diagnose',activity)).next,'review_locally')
  assert.deepEqual(await call('resume',activity).then(()=>false,error=>error.code),'unavailable')
  assert.equal(calls.length,expected.length)
})

for(const mode of ['resume','answer','output']){
  for(const change of ['revoke','remove project','unchanged'])test(mode+' rechecks the originating grant during the final service probe: '+change,async t=>{
    const {app,activity,ctx,read,save,call,ui,requests,calls,root,entered,release,probes}=await recoveryWithPausedFinalProbe(t)
    const name=mode==='answer'?'answer':'resume'
    const command=mode==='output'?'task.resume-output':operations[name].command
    save(mode==='output'?pendingTransmission(read()):operations[name].patch)
    const before=read(),events=app.store.events(activity.id)
    const daily=(await app.command('settings.daily-preview')).current.used
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    let preview,dialogs=0
    ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
    const input={...activity,...operations[name].fields}
    const pending=call(name,input)
    try{
      await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final provider probe'))])
      assert.equal(preview.selection.assistantGrant,digest([ctx.client,activity.projectId]))
      assert.equal(dialogs,1)
      assert.deepEqual(read(),before)
      // Leave the in-process scope unchanged so only the service can stop this request.
      if(change==='revoke')revokeClient(app.store.root,ctx.client,{})
      if(change==='remove project')writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
    }finally{release.resolve()}
    if(change==='unchanged'){
      const receipt=await pending
      assert.equal(read().status,'queued')
      assert.equal(read().subscriptionStartDigest,preview.startDigest)
      assert.equal(receipt.id,activity.id)
      for(const value of [ctx.client,peer,root,before.goal])assert(!JSON.stringify(receipt).includes(value))
      assert.equal(app.store.events(activity.id).filter(event=>event.type===(mode==='answer'?'questions_answered':'queued')).length,1)
    }else{
      await assert.rejects(pending,error=>error instanceof AssistantError && error.code==='changed' && !error.message.includes(ctx.client))
      assert.deepEqual(read(),before)
      assert.deepEqual(app.store.events(activity.id),events)
    }
    assert.deepEqual(probes,['codex','codex'])
    assert.equal(requests.filter(item=>item===command).length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal((await app.command('settings.daily-preview')).current.used,daily)
    assert(!app.store.events(activity.id).some(event=>event.type==='runtime_selected'))
  })
}

for(const status of ['draft','interrupted','blocked','failed']){
  test('administrative decision binds the originating client through '+status+' startup',async t=>{
    const {app,activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
    const original=read()
    save({status,stage:'quality',stageIndex:original.stages.indexOf('quality'),plan:approvedRecoveryPlan(original),
      workspaceValidation:undefined,lintBeforeReview:false,testBeforeReview:false,splitPolicy:false})
    const before=read()
    assert.equal(before.plan.approval.digest,before.plan.digest)
    assert.equal(before.baseline,workspaceDigest(before.cwd))
    const owner=ctx.client
    let displayed
    ui.confirm=(_,packet)=>{displayed=displayedExecution(packet);return false}
    await assert.rejects(call('decision',activity),Closed)
    assert.equal(displayed.selection.assistantGrant,digest([owner,activity.projectId]))
    assert.deepEqual(read(),before)
    assert(!requests.includes('task.start'))
    ui.confirm=(_,packet)=>{displayed=displayedExecution(packet);return true}
    assert.deepEqual(await call('decision',activity),{id:activity.id,acted:true})
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.subscriptionStartDigest,displayed.startDigest)
    assert.equal(queued.subscriptionGrantDigest,digest([owner,activity.projectId]))
    assert.equal(calls.length,0)
    const confirmExecution=ui.confirm
    let stopConfirmations=0
    ui.confirm=(_, {details})=>{
      stopConfirmations++
      assert.equal(details.id,activity.id)
      assert.equal(details.status,'queued')
      assert.equal(details.operatorDigest,digest(queued))
      return true
    }
    await call('decision',activity)
    ui.confirm=confirmExecution
    assert.equal(stopConfirmations,1)
    assert.equal(read().status,'interrupted')
    const interrupted=read()
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    ctx.client=peer
    await assert.rejects(call('decision',activity),error=>error instanceof AssistantError)
    assert.deepEqual(read(),interrupted)
    ctx.client=owner
    displayed=undefined
    await call('decision',activity)
    assert.equal(read().status,'queued')
    assert.equal(displayed.selection.status,'interrupted')
    assert.equal(displayed.selection.assistantGrant,digest([owner,activity.projectId]))
    assert.equal(read().subscriptionStartDigest,displayed.startDigest)
    writeJson(join(app.store.root,'clients',owner,'projects.json'),[])
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked')
    assert.equal(read().attempts,before.attempts)
    assert.equal(calls.length,0)
    assertBlockedBeforeDispatch(app,queued,'administrative_access_changed')
  })
}

for(const revokeAt of [null,'task.approve-plan','proposal.decide','findings.select']){
  test('administrative approvals '+(revokeAt?'reject revocation at '+revokeAt:'retain the originating client across decisions'),async t=>{
    const {app,activity,ctx,read,save,call,ui,calls,repository,results}=await postExecuteTriageFixture(t)
    const task=read(),owner=ctx.client
    const peer=createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$')
    save({project,snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,
      lintBeforeReview:false,testBeforeReview:false,autoConduct:false,delegateProposals:false,delegateLintFixes:false})
    assert.equal(read().stage,'plan')
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    const {documentation}=approvedRecoveryPlan(task)
    const clean={summary:'Synthetic administrative approval',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const change={path:'file.txt',baseSha256:digest('before'),edits:[{search:'before',replacement:'after',startLine:null}]}
    results.push({...clean,paths:['file.txt'],documentation},
      {...clean,paths:['file.txt'],proposals:[{title:'Update fixture',reason:'Exercise approval',changes:[change]}]},
      {...clean},{...clean,documentation},reviewRequiringDecision('Correct the fixture','administrative-approval'))
    const decisions=[['awaiting_plan_approval','task.approve-plan','execute'],
      ['awaiting_changes_approval','proposal.decide','simplify'],
      ['awaiting_findings_decision','findings.select','remediate']]
    const send=ctx.command,submitted=[]
    ctx.command=async(name,input)=>{
      if(decisions.some(([,operation])=>operation===name))submitted.push({name,input})
      return send(name,input)
    }
    ui.entry=()=>'Approve the displayed fixture decision'
    ui.choose=(_,items)=>items.some(([key])=>key==='approve')?'approve':items[0][0]
    let preview
    ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
    await call('decision',activity)
    const started=read()
    assert.equal(started.status,'queued')
    assert.equal(started.subscriptionStartDigest,preview.startDigest)
    assert.equal(started.subscriptionGrantDigest,digest([owner,activity.projectId]))
    assert(!preview.selection.stages.some(row=>row.stage==='remediate'))
    const observe=()=>{
      const current=read()
      return {task:current,proposals:current.proposalIds.map(id=>app.store.get('proposals',id)),
        content:readFileSync(join(current.cwd,'file.txt'),'utf8'),events:app.store.events(activity.id),calls:calls.length}
    }
    for(const [status,operation,next] of decisions){
      await runQueuedRecovery(app)
      app.workflows.concurrency=0
      const before=observe()
      assert.equal(before.task.status,status,before.task.error || before.task.status)
      assert.equal(before.task.baseline,workspaceDigest(before.task.cwd))
      assert.equal(before.task.subscriptionGrantDigest,started.subscriptionGrantDigest)
      if(!revokeAt && operation==='task.approve-plan'){
        const selected=[activity.projectId]
        const packet=await app.command('factory.mobile-preview',{client:owner,selected})
        const trust=await app.command('factory.mobile-apply',{client:owner,selected,digest:packet.digest,confirm:true})
        app.workflows.subscriptionGrants.delete(activity.id)
        assert.throws(()=>app.workflows.verifyProtectedExecution(read()),/Refresh administrative access/)
        const original=ctx.command
        ctx.command=(name,input)=>original(name,name===operation?{...input,mobileDecision:{client:owner,projectId:activity.projectId,revision:trust.revision}}:input)
      }
      assert.equal(before.content,operation==='findings.select'?'after':'before')
      if(operation==='task.approve-plan')assert.equal(before.task.plan.approval,undefined)
      if(operation==='proposal.decide')assert.equal(before.proposals[0].status,'pending')
      if(operation==='findings.select')assert.equal(before.task.results.at(-1).result.findings[0].rootCauseKey,'administrative-approval')
      let displayed
      ui.confirm=(_,packet)=>{displayed=packet;return true}
      const count=submitted.length
      if(!revokeAt){
        ctx.client=peer
        await assert.rejects(call('decision',activity),error=>error instanceof AssistantError && error.code==='scope_required')
        assert.equal(displayed.client,peer)
        assert.equal(submitted.length,count)
        assert.deepEqual(observe(),before)
        ctx.client=owner
      }
      displayed=undefined
      ui.confirm=(_,packet)=>{
        displayed=packet
        if(revokeAt===operation)revokeClient(app.store.root,owner,{})
        return true
      }
      if(revokeAt===operation){
        await assert.rejects(call('decision',activity),error=>error instanceof AssistantError && error.code==='changed')
        assert.deepEqual(observe(),before)
      }else assert.deepEqual(await call('decision',activity),{id:activity.id,acted:true})
      assert.equal(displayed.client,owner)
      assert.equal(displayed.details.id,activity.id)
      assert.equal(displayed.details.status,status)
      assert.equal(submitted.length,count+1)
      const {name,input}=submitted.at(-1)
      assert.equal(name,operation)
      assert.equal(input.assistantClient,owner)
      assert.equal(input.projectId,activity.projectId)
      assert.equal(input.operatorTaskId,activity.id)
      assert.equal(input.operatorDigest,displayed.details.operatorDigest)
      if(revokeAt===operation)return
      const queued=read()
      assert.equal(queued.status,'queued')
      assert.equal(queued.stage,next)
      assert.equal(queued.subscriptionGrantDigest,started.subscriptionGrantDigest)
      assert.equal(queued.subscriptionStartDigest,started.subscriptionStartDigest)
      assert.deepEqual(queued.subscriptionRecipients,started.subscriptionRecipients)
      assert.equal(queued.attempts,before.task.attempts)
      assert.equal(calls.length,before.calls)
      assert.equal(queued.plan.approval.digest,queued.plan.digest)
      if(operation==='proposal.decide'){
        const applied=app.store.get('proposals',before.proposals[0].id)
        assert.equal(applied.status,'applied')
        assert.equal(applied.decision.digest,before.proposals[0].digest)
        assert.equal(readFileSync(join(queued.cwd,'file.txt'),'utf8'),'after')
      }
      if(operation==='findings.select'){
        const finding=before.task.results.at(-1).result.findings[0]
        assert.deepEqual(queued.selectedFindings,[finding])
        assert.deepEqual(queued.findingDecisions.at(-1).ids,[finding.id])
        assert.equal(queued.findingDecisions.at(-1).decision,'remediate')
        assert.equal(queued.remediationRounds,before.task.remediationRounds+1)
      }
    }
    const queued=read()
    await runQueuedRecovery(app)
    assert.equal(read().status,'blocked')
    assert.equal(read().pendingRecipient.stage,'remediate')
    assert.equal(read().attempts,queued.attempts)
    const events=app.store.events(activity.id)
    assert.equal(events.at(-1).data.reason,'execution_recipient_changed')
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['plan','execute','simplify','documentation-check','quality'])
    assert.equal(calls.length,5)
  })
}

test('administrative decisions refuse unconfirmed answers and incompatible execution without mutation',async t=>{
  const {activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  save({...operations.answer.patch,workspaceValidation:undefined})
  ui.entry=()=>operations.answer.fields.text
  const waiting=read()
  await assert.rejects(call('decision',activity),error=>error.code==='unavailable')
  assert.deepEqual(read(),waiting)
  assert(!requests.includes('task.answer'))
  save({...operations.resume.patch,questions:[]})
  const before=read()
  ctx.sessionVersion='0.0.0'
  await assert.rejects(call('decision',activity),error=>error.code==='incompatible')
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  delete ctx.sessionVersion
  const send=ctx.command
  ctx.command=async(name,input)=>{
    const value=await send(name,input)
    if(name==='task.start-preview')return {...value,startDigest:undefined}
    return value
  }
  await assert.rejects(call('decision',activity),error=>error.code==='incompatible')
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  assert.equal(calls.length,0)
})

test('administrative execution rejects a substituted client, an unbound service and unsafe client identifiers',async t=>{
  const {app,activity,ctx,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  save(operations.resume.patch)
  const before=read()
  const peer=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',peer,'projects.json'),[activity.projectId])
  const input={...activity,reviewDelegation:true,assistantClient:ctx.client}
  const preview=await app.command('task.start-preview',input)
  for(const assistantClient of [peer,'../clients/invalid',null]){
    await assert.rejects(app.command('task.start',{...input,assistantClient,startDigest:preview.startDigest}))
  }
  await assert.rejects(app.command('task.start',{...activity,reviewDelegation:true,startDigest:preview.startDigest}),/changed/)
  await assert.rejects(call('resume',{...activity,assistantClient:peer}),error=>error.code==='invalid_fields')
  const send=ctx.command
  ctx.command=(name,input)=>{
    if(name!=='task.start-preview')return send(name,input)
    const {assistantClient,...legacy}=input
    assert.equal(assistantClient,ctx.client)
    return send(name,legacy)
  }
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  await assert.rejects(call('resume',activity),error=>error.code==='incompatible')
  assert.equal(dialogs,0)
  assert.deepEqual(read(),before)
  assert(!requests.includes('task.start'))
  assert.equal(calls.length,0)
})

for(const cache of ['cold','warm'])test('answer refuses a lost reservation with a '+cache+' journal cache',async t=>{
  const {app,activity,read,save,call,ui,requests,calls}=await recoveryFixture(t)
  const {id}=activity
  const task=read()
  const question={id:'fixture-question',stage:task.stage,status:'open',baseline:task.baseline,text:operations.answer.patch.questions[0]}
  save({...operations.answer.patch,questionCheckpoints:[question],attempts:1,
    limits:{...task.limits,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}})
  const before=read()
  const path=join(app.store.root,'events',id+'.jsonl')
  const lost=readFileSync(path)
  app.store.event(before,'runtime_selected',{attemptId:'lost-answer-reservation',provider:'codex',stage:before.stage})
  const complete=readFileSync(path)
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  assert.equal(app.store.journal(id).integrity.intact,true)
  writeFileSync(path,lost)
  if(cache==='cold')app.store.journals.delete(id)
  const replay=await app.command('task.replay',{id})
  assert(replay.issues.includes('journal_integrity_mismatch'))
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  const diagnosis=await call('diagnose',activity)
  assert.deepEqual(diagnosis.blockers,['history_changed'])
  assert(!diagnosis.eligible.includes('factory_answer'))
  assert(!JSON.stringify(diagnosis).includes(question.text))
  await assert.rejects(call('answer',{...activity,...operations.answer.fields}),error=>error.code==='unavailable')
  await assert.rejects(app.command('task.start-preview',{...activity,reviewDelegation:true,recoveryAction:'task.answer'}),/history changed/)
  await assert.rejects(app.command('task.answer',{id,text:'Direct fixture answer'}),/history changed/)
  assert.equal(dialogs,0)
  assert.deepEqual(read(),before)
  assert.deepEqual(readFileSync(path),lost)
  assert.equal(calls.length,0)
  assert(!requests.includes('task.answer'))
  writeFileSync(path,complete)
  assert.equal((await call('diagnose',activity)).next,'factory_budget')
  await call('budget',{...activity,limits:{maxCallsPerProvider:2},note:'Authorize one more fixture call'})
  await call('answer',{...activity,...operations.answer.fields})
  assert.equal(read().status,'queued')
  assert.equal(read().questionCheckpoints[0].status,'resolved')
  assert.equal(read().answers.length,before.answers.length+1)
  assert.equal(requests.filter(item=>item==='task.answer').length,1)
  assert.equal(calls.length,0)
})

test('answer rechecks the independent journal head after confirmation and before saving questions',async t=>{
  let probes=0
  const {app,activity,read,save,call,requests,calls}=await recoveryFixture(t,async()=>{
    if(++probes===2)writeJson(app.store.path('journal-heads',activity.id),{})
    return {status:'ready'}
  })
  save(operations.answer.patch)
  const before=read(),events=app.store.events(activity.id)
  await assert.rejects(call('answer',{...activity,...operations.answer.fields}),error=>error.code==='changed')
  assert.equal(probes,2)
  assert.deepEqual(read(),before)
  assert.deepEqual(app.store.events(activity.id),events)
  assert.equal(requests.filter(item=>item==='task.answer').length,1)
  assert.equal(calls.length,0)
})

function pendingTransmission(task){
  return {stage:'execute',stageIndex:task.stages.indexOf('execute'),status:'revision_required',error:'Restam arquivos da proposta para transmitir.',
    plan:{digest:'approved',approval:{digest:'approved'},paths:['file.txt']},
    pendingOutput:{baseline:task.baseline,planDigest:'approved',missing:['file.txt'],records:[]}}
}

for(const mode of ['resume','answer','output'])test(mode+' binds pending model settings and rejects changes during confirmation',async t=>{
  const {app,call,activity,save,read,ui,requests,ctx}=await recoveryFixture(t)
  const {id}=activity
  await app.command('task.model',{id,activityModel:{model:'gpt-previous',reasoning:'high',serviceTier:'fast'}})
  save({status:'running'})
  const settings=mode==='output'?{}:{model:'gpt-scheduled',reasoning:'low',serviceTier:'default'}
  await app.command('task.model',{id,activityModel:settings})
  const task=read()
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  save(mode==='output'?pendingTransmission(task):operations[name].patch)
  const input={...activity,...operations[name].fields}
  const before=read()
  const pending=app.store.get('scheduled-models',id)
  let preview
  ui.confirm=(_,packet)=>{
    preview=displayedExecution(packet)
    app.store.put('scheduled-models',{id,pending:true,settings:{model:'gpt-changed'}})
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(preview.selection.stages[0].model,settings.model ?? null)
  assert.equal(preview.selection.stages[0].serviceTier,'default')
  if(settings.reasoning)assert.equal(preview.selection.stages[0].reasoning,settings.reasoning)
  else assert.deepEqual(preview.selection.scheduledModel,{})
  assert.deepEqual(read(),before)
  assert(!requests.includes(command))
  const bound={...activity,assistantClient:ctx.client}
  const fresh=await app.command('task.start-preview',{...bound,reviewDelegation:true,...(mode!=='resume' && {recoveryAction:command})})
  assert.notEqual(fresh.startDigest,preview.startDigest)
  const stale=mode==='resume'?{...bound,reviewDelegation:true,startDigest:preview.startDigest}:{...bound,operatorTaskId:id,operatorDigest:preview.selection.stateDigest,
    recoveryDigest:preview.startDigest,...(mode==='answer'?{text:input.text}:{digest:'approved'})}
  await assert.rejects(app.command(command,stale),/changed/)
  assert.deepEqual(read(),before)
  app.store.put('scheduled-models',pending)
  ui.confirm=()=>true
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(item=>item===command).length,1)
})

for(const [mode,when,change] of [
  ['resume','queue','model'],
  ['answer','queue','reasoning'],
  ['output','queue','clear'],
  ['resume','validation','tier'],
  ['answer','validation','clear'],
  ['output','validation','model'],
  ['resume','routing','reasoning'],
  ['answer','tests','tier'],
])test(mode+' holds a changed '+change+' during '+when+' without consuming the pending selection',async t=>{
  const sut=mode==='output'?await recoveryFixture(t):await hookRecoveryFixture(t)
  const {app,call,activity,read,save,ui,requests,calls}=sut
  const {id}=activity
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  const original={model:'gpt-confirmed',reasoning:'low',serviceTier:'default'}
  const replacement=change==='clear'?{}:{...original,...{
    model:{model:'gpt-replacement'},reasoning:{reasoning:'high'},tier:{serviceTier:'fast'}
  }[change]}
  await app.command('task.model',{id,activityModel:original})
  if(mode!=='resume'){
    save({status:'running'})
    await app.command('task.model',{id,activityModel:original})
  }
  const task=read()
  save(mode==='output'?pendingTransmission(task):{...operations[name].patch,autoConduct:false,delegateProposals:false})
  if(when==='tests'){
    const recipe={mode:'isolated',command:'node',args:['--test','{paths}']}
    save({workspaceValidation:undefined,testBeforeReview:true,project:{...read().project,testRecipes:{isolated:recipe}}})
    assert(previewFocusedTests(read()).paths.includes('file.txt'))
  }
  let preview,dialogs=0,changes=0
  ui.confirm=(_,packet)=>{dialogs++;preview=displayedExecution(packet);return true}
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.subscriptionStartDigest,preview.startDigest)
  const selected=preview.selection.stages.find(row=>row.stage===queued.stage)
  assert.equal(selected.model,original.model)
  assert.equal(selected.reasoning,original.reasoning)
  assert.equal(selected.serviceTier,original.serviceTier)
  const daily=(await app.command('settings.daily-preview')).current.used
  const replace=async()=>{
    changes++
    await app.command('task.model',{id,activityModel:replacement})
  }
  if(when==='queue')await replace()
  if(when==='validation'){
    const dependencies=app.workflows.workspaceDependencies
    const check=dependencies.check.bind(dependencies)
    dependencies.check=async(...args)=>{
      const prepared=await check(...args)
      await replace()
      return prepared
    }
  }
  if(when==='routing'){
    const decisions=app.workflows.decisions
    const route=decisions.route.bind(decisions)
    decisions.route=async(...args)=>{
      const result=await route(...args)
      await replace()
      return result
    }
  }
  if(when==='tests'){
    assert(preview.selection.stages.some(row=>row.stage==='test-triage'))
    app.workflows.focusedTestRunner=async()=>{
      await replace()
      return {exitCode:1,durationMs:1,stdout:'FAIL fixture.test.js\n  ● fixture\n    expect(received).toBeDefined()\n    Received: undefined',stderr:''}
    }
  }
  await runQueuedRecovery(app)
  const blocked=read()
  assert.equal(changes,1)
  assert.equal(blocked.status,'blocked',blocked.error)
  assert.match(blocked.error,/Activity model settings changed/)
  assert.equal(blocked.subscriptionStartDigest,preview.startDigest)
  assert.equal(blocked.attempts,queued.attempts)
  assert.equal(blocked.tokens,queued.tokens)
  assert.equal(blocked.baseline,queued.baseline)
  assert.deepEqual(blocked.plan,queued.plan)
  assert.deepEqual(blocked.project.activityModel,queued.project.activityModel)
  assert.deepEqual(blocked.pendingOutput,queued.pendingOutput)
  assert.deepEqual(blocked.answers,queued.answers)
  if(when==='queue')assert.deepEqual(blocked.nativeHookCheckpoint,queued.nativeHookCheckpoint)
  assert.equal(app.workflows.scheduledModel(id).pending,true)
  assert.deepEqual((await app.command('task.inspect',{id})).scheduledModel,replacement)
  assert.equal((await app.command('settings.daily-preview')).current.used,daily)
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'activity_model_changed')
  assert.equal(dialogs,1)
  assert.equal(requests.filter(item=>item===command).length,1)
  assert(!requests.includes('task.stop'))
  const diagnosis=await call('diagnose',activity)
  assert(!JSON.stringify(diagnosis).includes('gpt-replacement'))
  assert(!JSON.stringify(diagnosis).includes(task.goal))
  if(mode==='resume' && when==='queue'){
    app.workflows.concurrency=0
    const previous=preview.startDigest
    await call('resume',activity)
    assert.notEqual(preview.startDigest,previous)
    assert.equal(preview.selection.scheduledModel.model,replacement.model)
    assert.equal(read().subscriptionStartDigest,preview.startDigest)
    assert.equal(dialogs,2)
    assert.equal(calls.length,0)
    assert.equal(requests.filter(item=>item==='task.start').length,2)
  }
})

for(const clear of [false,true])test('an unchanged '+(clear?'cleared':'explicit')+' scheduled selection dispatches once',async t=>{
  const results=[]
  const {app,call,activity,read,save,ui,requests,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  await app.command('task.model',{id,activityModel:{model:'gpt-previous',reasoning:'high',serviceTier:'fast'}})
  save({status:'running'})
  const settings=clear?{}:{model:'gpt-confirmed',reasoning:'low',serviceTier:'default'}
  await app.command('task.model',{id,activityModel:settings})
  save({status:'failed',autoConduct:false,delegateProposals:false})
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
  await call('resume',activity)
  const selected=preview.selection.stages.find(row=>row.stage==='review')
  assert.equal(selected.model,settings.model??null)
  assert.equal(selected.serviceTier,'default')
  await app.command('task.model',{id,activityModel:settings})
  results.push(reviewRequiringDecision('Review fixture','confirmed-model-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(app.workflows.scheduledModel(id),null)
  assert.equal((await app.command('task.inspect',{id})).scheduledModel,undefined)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.model,selected.model)
  assert.equal(calls[0].project.reasoning,selected.reasoning)
  assert.equal(calls[0].project.serviceTier,selected.serviceTier)
  const events=app.store.events(id).filter(event=>event.type==='runtime_selected')
  assert.equal(events.length,1)
  assert.equal(events[0].data.model,selected.model)
  assert.equal(events[0].data.serviceTier,selected.serviceTier)
  assert.equal(requests.filter(item=>item==='task.start').length,1)
  assert(!requests.includes('task.stop'))
})

test('legacy starts still consume settings scheduled while queued',async t=>{
  const results=[]
  const {app,activity,read,save,calls}=await hookRecoveryFixture(t,undefined,results)
  const {id}=activity
  save({autoConduct:false,delegateProposals:false})
  await app.command('task.start',{id})
  assert.equal(read().subscriptionStartDigest,undefined)
  assert.equal(read().subscriptionModelDigest,undefined)
  await app.command('task.model',{id,activityModel:{model:'gpt-legacy',reasoning:'low',serviceTier:'fast'}})
  results.push(reviewRequiringDecision('Review fixture','legacy-model-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.model,'gpt-legacy')
  assert.equal(calls[0].project.reasoning,'low')
  assert.equal(calls[0].project.serviceTier,'fast')
  assert.equal(app.workflows.scheduledModel(id),null)
})

for(const change of ['daily limit','daily reservation','scheduled model'])test('ordinary resume rejects a changed '+change+' during its final provider probe',async t=>{
  const {app,call,activity,save,read,calls,requests,entered,release}=await recoveryWithPausedFinalProbe(t)
  const setLimit=async limit=>{
    const {digest}=await app.command('settings.daily-preview',{limit})
    await app.command('settings.daily-apply',{limit,digest,confirm:true})
  }
  await setLimit(10)
  save({status:'interrupted'})
  const before=read()
  const pending=call('resume',activity)
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final provider probe'))])
    if(change==='daily limit')await setLimit(12)
    else if(change==='daily reservation'){
      const {reserveStage}=await import('../src/daily-stage-budget.mjs')
      assert.equal(reserveStage(app.store),true)
    }else app.store.put('scheduled-models',{id:activity.id,pending:true,settings:{model:'gpt-changed'}})
  }finally{release.resolve()}
  await assert.rejects(pending,error=>error.code==='changed')
  assert.deepEqual(read(),before)
  assert.equal(requests.filter(name=>name==='task.start').length,1)
  assert(!requests.includes('task.stop'))
  assert.equal(calls.length,0)
})

for(const mode of ['draft','answer','output','read'])test(mode+' diagnoses an incompatible ordinary provider before presenting execution',async t=>{
  const probes=[]
  const {app,call,activity,read,save,ui,requests,calls}=await recoveryFixture(t,async provider=>{
    probes.push(provider);return {status:'ready'}
  })
  let selected=activity
  if(mode==='read'){
    const created=await call('create',{projectId:activity.projectId,kind:'code-review',goal:'Synthetic private review',provider:'codex',draftOnly:true})
    selected={projectId:activity.projectId,id:created.id}
    const review=app.store.get('tasks',created.id)
    assert.equal(review.target,'read')
    assert.equal(review.status,'draft')
    app.store.put('tasks',{...review,project:{...review.project,providerPolicy:{provider:'codex',stages:{review:'openai-compatible'}}}})
  }else{
    const task=read()
    save({...(mode==='output'?pendingTransmission(task):mode==='answer'?operations.answer.patch:{}),
      project:{...task.project,providerPolicy:{provider:'codex',stages:{review:'openai-compatible'}}}})
  }
  const before=app.store.get('tasks',selected.id)
  assert(before.stages.includes('review'))
  const name=mode==='answer'?'answer':'resume'
  let dialogs=0
  ui.confirm=()=>{dialogs++;return true}
  probes.length=0
  requests.length=0
  const result=await call('diagnose',selected)
  assert.deepEqual(result.blockers,['execution_provider'])
  assert.equal(result.next,'review_subscription_providers_locally')
  assert(!result.eligible.includes('factory_'+name))
  assert(result.eligible.includes('factory_evidence') && result.eligible.includes('factory_budget'))
  assert(!JSON.stringify(result).includes(before.goal))
  await assert.rejects(call(name,{...selected,...operations[name].fields}),error=>error.code==='unavailable')
  assert.equal(dialogs,0)
  assert.deepEqual(probes,[])
  assert.deepEqual(app.store.get('tasks',selected.id),before)
  for(const command of ['task.start-preview','task.start','task.answer','task.resume-output','task.stop'])assert(!requests.includes(command))
  assert.equal(calls.length,0)
})

for(const mode of ['resume','answer','output'])test(mode+' refuses auxiliary Decisions routing and binds shadow eligibility to consent',async t=>{
  let probes=0,enableDuringProbe=false,external=0
  const configure=(enabled,mode='shadow')=>app.command('decisions.configure',{
    enabled,mode,operations:['model_routing'],escalatedModel:'gpt-fixture-escalation',maxCallsPerTask:2})
  const {app,call,activity,read,save,ui,requests,calls,ctx}=await recoveryFixture(t,async()=>{
    if(enableDuringProbe && ++probes===2)await configure(true)
    return {status:'ready'}
  })
  app.workflows.decisions.environment={}
  app.workflows.decisions.fetch=async()=>{external++;throw Error('Unexpected synthetic Decisions request')}
  await app.command('decisions.key',{key:'synthetic-decisions-fixture'})
  await configure(false)
  const task=read()
  const name=mode==='answer'?'answer':'resume'
  const command=mode==='output'?'task.resume-output':operations[name].command
  const input={...activity,...operations[name].fields}
  save(mode==='output'?pendingTransmission(task):{...operations[name].patch,stage:'quality',stageIndex:task.stages.indexOf('quality')})
  const before=read()
  assert(before.stageIndex>=0)
  assert.equal(before.limits.maxCallsPerProvider,undefined)
  const previewInput={...activity,assistantClient:ctx.client,reviewDelegation:true,...(mode!=='resume' && {recoveryAction:command})}
  const original=await app.command('task.start-preview',previewInput)
  assert(!original.selection.decisionsRouting)
  assert(original.selection.stages.some(row=>row.provider==='codex' && !row.model && row.stage!=='plan'))
  let dialogs=0
  ui.confirm=async(_,packet)=>{
    dialogs++
    assert.equal(displayedExecution(packet).startDigest,original.startDigest)
    await configure(true)
    return true
  }
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert(!requests.includes(command))
  assert.deepEqual(read(),before)
  const shadow=await app.command('task.start-preview',previewInput)
  assert.equal(shadow.selection.decisionsRouting,true)
  assert.notEqual(shadow.startDigest,original.startDigest)
  assert.deepEqual(shadow.selection.stages,original.selection.stages)
  for(const routing of ['shadow','active']){
    await configure(true,routing)
    const result=await call('diagnose',activity)
    assert.deepEqual(result.blockers,['decisions_routing'])
    assert.equal(result.next,'review_decisions_routing_locally')
    assert(!result.eligible.includes('factory_'+name))
    assert(result.eligible.includes('factory_evidence'))
    assert(!JSON.stringify(result).includes('synthetic-decisions-fixture'))
    assert(!JSON.stringify(result).includes('gpt-fixture-escalation'))
    await assert.rejects(call(name,input),error=>error.code==='unavailable')
    assert.equal(dialogs,1)
  }
  await configure(true)
  for(const patch of [{project:{...before.project,activityModel:{model:'gpt-explicit'}}},
    {limits:{...before.limits,maxCallsPerProvider:3,tokenPolicy:'pause_before_call'}},{decisionCalls:2}]){
    app.store.put('tasks',{...before,...patch})
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    ui.confirm=(_,packet)=>{assert(!displayedExecution(packet).selection.decisionsRouting);return false}
    await assert.rejects(call(name,input),Closed)
  }
  app.store.put('tasks',before)
  await configure(false)
  ui.confirm=()=>true
  probes=0
  enableDuringProbe=true
  await assert.rejects(call(name,input),error=>error.code==='changed')
  assert.equal(probes,2)
  assert.deepEqual(read(),before)
  assert.equal(external,0)
  assert.equal(calls.length,0)
  assert(!requests.includes('task.stop'))
  enableDuringProbe=false
  await configure(false)
  await call(name,input)
  assert.equal(read().status,'queued')
  assert.equal(external,0)
  const queued=read()
  assert.equal(queued.subscriptionStartDigest,original.startDigest)
  if(mode==='answer'){
    const dependencies=app.workflows.workspaceDependencies
    const check=dependencies.check.bind(dependencies)
    dependencies.check=async(...args)=>{
      const prepared=await check(...args)
      await configure(true,'active')
      return prepared
    }
  }else await configure(true,'shadow')
  await runQueuedRecovery(app)
  const blocked=read()
  assert.equal(blocked.status,'blocked',blocked.error)
  assert.match(blocked.error,/Decisions routing changed/)
  assert.equal(blocked.attempts,queued.attempts)
  assert.equal(blocked.decisionCalls,queued.decisionCalls)
  assert.equal(external,0)
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'decisions_routing')
  assert(!requests.includes('task.stop'))
})

for(const name of ['resume','answer'])test(name+' rechecks administrative access immediately before dispatch',async t=>{
  const {app,activity,read,save,call,ctx,calls}=await recoveryFixture(t,async()=>({status:'ready'}))
  save(operations[name].patch)
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  writeJson(join(app.store.root,'clients',ctx.client,'projects.json'),[])
  await runQueuedRecovery(app)
  assert.equal(read().status,'blocked')
  assert.equal(calls.length,0)
  assertBlockedBeforeDispatch(app,queued,'administrative_access_changed')
})

for(const name of ['resume','answer'])test(name+' preserves revocation and rejects queued delegation expansion',async t=>{
  const results=[]
  const {app,activity,read,save,call,ui,requests,calls,configured}=await hookRecoveryFixture(t,undefined,results)
  const project={...configured.project,providerPolicy:{provider:'codex',stages:{remediate:'openai-compatible'}}}
  save({...operations[name].patch,project,autoConduct:false,delegateProposals:true,delegateLintFixes:true})
  let preview
  ui.confirm=(_,packet)=>{preview=displayedExecution(packet);return true}
  await call(name,{...activity,...operations[name].fields})
  const queued=read()
  assert.equal(queued.status,'queued')
  assert.equal(queued.subscriptionStartDigest,preview.startDigest)
  assert(!preview.selection.stages.some(row=>row.stage==='remediate'))
  const change=patch=>app.command('task.delegation',{id:activity.id,planDigest:configured.plan.digest,...patch})
  await assert.rejects(change({enabled:true,autoConduct:true}),/queued delegation/)
  await assert.rejects(change({enabled:true,assistedConduct:true,lintFixes:false}),/queued delegation/)
  assert.deepEqual(read(),queued)
  await change({enabled:false,lintFixes:false})
  const revoked=read()
  assert.equal(revoked.delegateProposals,false)
  assert.equal(revoked.delegateLintFixes,false)
  assert.equal(revoked.autoConduct,false)
  assert.equal(revoked.subscriptionStartDigest,queued.subscriptionStartDigest)
  await assert.rejects(change({enabled:true,autoConduct:true}),/queued delegation/)
  await assert.rejects(change({enabled:false,lintFixes:true}),/queued delegation/)
  assert.deepEqual(read(),revoked)
  results.push(reviewRequiringDecision('Correct fixture','queued-consent-fixture'))
  await runQueuedRecovery(app)
  assert.equal(read().status,'awaiting_findings_decision',read().error)
  assert.equal(read().remediationRounds,0)
  assert.deepEqual(calls.map(item=>item.project.provider),['codex'])
  assert.deepEqual(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),['review'])
  assert.equal(requests.filter(command=>command===operations[name].command).length,1)
  assert(!requests.includes('task.stop'))
})

test('ordinary resume leaves a manual validation that starts during the final probe intact',async t=>{
  const checking=Promise.withResolvers(),finish=Promise.withResolvers()
  const {app,call,activity,read,save,requests,calls,entered,release}=await recoveryWithPausedFinalProbe(t)
  const task=read()
  save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),plan:approvedRecoveryPlan(task)})
  assert(read().stageIndex>=0)
  await app.command('project.test-recipes',{id:activity.projectId,recipes:{isolated:{command:'node',args:['--test','{paths}']}}})
  const dependencies=app.workflows.workspaceDependencies
  dependencies.focusedSandboxProbe=async(_task,_modules,signal)=>{
    checking.resolve(signal)
    await finish.promise
    return true
  }
  const before=read()
  const pending=call('resume',activity)
  let validation
  try{
    await Promise.race([entered.promise,pending.then(()=>assert.fail('Expected the final availability probe'))])
    validation=app.command('task.validation-check',{id:activity.id})
    const signal=await Promise.race([checking.promise,validation.then(()=>assert.fail('Expected a pending validation'))])
    const controller=dependencies.checks.get(activity.id)
    assert(controller)
    assert.deepEqual(read(),before)
    release.resolve()
    await assert.rejects(pending,error=>error.code==='changed')
    assert.equal(dependencies.checks.get(activity.id),controller)
    assert.equal(signal.aborted,false)
    assert.deepEqual(read(),before)
    assert.equal(requests.filter(name=>name==='task.start').length,1)
    assert(!requests.includes('task.stop'))
    assert.equal(calls.length,0)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='runtime_selected').length,0)
  }finally{
    release.resolve()
    finish.resolve()
  }
  assert.equal((await validation).status,'checked')
  assert.equal(dependencies.checks.has(activity.id),false)
  assert.equal(read().status,'interrupted')
  assert.equal((await call('resume',activity)).started,true)
  assert.equal(read().status,'queued')
  assert.equal(requests.filter(name=>name==='task.start').length,2)
  assert.equal(calls.length,0)
})

test('legacy start permits cancellation but never dispatches an unbound preview',async()=>{
  let accepted=false,dialogs=0
  const requests=[]
  const preview={blocked:[],selection:{},startDigest:'fixture'}
  const actions=operatorActions(async name=>{
    requests.push(name)
    if(name==='task.progress')return {}
    if(name==='task.start-preview')return preview
    assert.fail('Unexpected command')
  },{tr:(_,en)=>en,confirm:()=>{dialogs++;return accepted}})
  assert.equal(await actions.start('project','activity'),undefined)
  assert.equal(dialogs,1)
  accepted=true
  await assert.rejects(actions.start('project','activity'),/current start preview/)
  assert.equal(dialogs,2)
  for(const selection of [{},{id:'other',projectId:'project'},{id:'activity',projectId:'other'}]){
    await assert.rejects(actions.resume('project','activity',{...preview,selection},()=>{dialogs++;return true}),/current start preview/)
  }
  assert.equal(dialogs,2)
  assert(!requests.includes('task.start'))
})

for(const retained of ['creation','edit','deletion','missing','missing-tracked','rule-unavailable','rule-missing','rule-retained'])for(const remaining of [3,4])test('retained '+retained+' requires simplification before triage with '+remaining+' attempts',async t=>{
  const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t)
  const missingTracked=retained==='missing-tracked'
  const ruleScenario=retained.startsWith('rule-')
  const task=read(),path=missingTracked?'file.txt':'later.test.js'
  const rule='.gitignore',originalRule='# Synthetic initial rule\n',updatedRule='# Synthetic reviewed rule\n'
  if(ruleScenario){
    writeFileSync(join(task.cwd,rule),originalRule)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic transmission rule'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),'')
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    assert.throws(()=>git(task.cwd,['check-ignore','-q','--',path]),error=>error.status===1)
  }
  if(missingTracked){
    git(task.cwd,['config','core.autocrlf','false'])
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--',path]),'')
    assert.equal(git(task.cwd,['show',task.baseSha+':'+path]),'before')
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),'before')
  }
  const {project,frozen}=postExecuteTriageProject(app,repository,task,missingTracked?'^file\\.txt$':'\\.test\\.js$')
  const missingOnly=retained==='missing' || missingTracked || retained==='rule-unavailable'
  const implementation=ruleScenario?[path,rule]:missingOnly?[path]:[path,'file.txt']
  const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest,
    deletionPaths:retained==='deletion'?['file.txt']:undefined})
  save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
    baseSha:task.baseSha,baseline:task.baseline,
    snapshotId:frozen.id,workspaceValidation:undefined,splitPolicy:false,autoConduct:true,delegateProposals:true,
    lintBeforeReview:false,testBeforeReview:true,
    limits:{...task.limits,maxAttempts:task.attempts+remaining+2,tokenPolicy:'pause_before_call'}})
  const clean={summary:'Synthetic transmission',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
  const creation={title:'Retain the test',reason:'Exercise partial transmission',changes:[{path,content:'export const regression = true\n'}]}
  const tracked={title:'Update the tracked file',reason:'Exercise partial transmission',changes:[{
    path:'file.txt',baseSha256:digest('before'),...(retained==='deletion'?{deleteFile:true}:
      {edits:[{search:'before',replacement:'after',startLine:null}]})}]}
  const ruleEdit={title:'Update the ignore rule',reason:'Exercise exact transmission scope',changes:[{
    path:rule,baseSha256:digest(originalRule),edits:[{search:originalRule,replacement:updatedRule,startLine:null}]}]}
  const [first,second]=ruleScenario?(retained==='rule-missing'?[creation,ruleEdit]:[ruleEdit,creation]):
    retained==='creation' || missingTracked?[creation,tracked]:[tracked,creation]
  const missing=second.changes[0].path
  const incomplete={completedItems:missingOnly?[]:['Prepared '+first.changes[0].path],deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
  results.push({...clean,paths:missingOnly?[missing]:plan.paths,proposals:missingOnly?[]:[first],deliveryDetails:incomplete},
    {...clean,deliveryDetails:incomplete})
  app.workflows.enqueue(activity.id)
  await runQueuedRecovery(app)
  app.workflows.concurrency=0
  const paused=read()
  assert.equal(paused.status,'revision_required',paused.error)
  assert.equal(paused.baseline,task.baseline)
  assert.equal(paused.plan.approval.digest,plan.digest)
  assert.equal(paused.pendingOutput.planDigest,plan.digest)
  assert.deepEqual(paused.pendingOutput.missing,[missing])
  assert.equal(paused.pendingOutput.records.length,missingOnly?0:1)
  if(ruleScenario){
    assert(paused.plan.paths.includes(rule))
    assert.equal(paused.pendingOutput.missing.includes(rule),retained==='rule-missing')
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),originalRule)
    if(retained==='rule-unavailable')assert.deepEqual(paused.pendingOutput.records,[])
  }
  if(!missingOnly)assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[first])
  assert.equal(paused.proposalIds.length,0)
  assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
  assert.equal(calls.length,2)
  assert.deepEqual(previewFocusedTests(paused).paths,[path])
  assert.throws(()=>app.workflows.resumeOutput(activity.id,'stale'),/current incomplete/)
  assert.equal((await call('diagnose',activity)).recovery,'resume_output')
  assert.deepEqual(read(),paused)
  const reachesTests=remaining===4
  probes.length=0
  let selection
  ui.confirm=(_,packet)=>{
    selection=displayedExecution(packet).selection
    assert.deepEqual(packet.details.missing,[missing])
    assert.equal(packet.details.planDigest,plan.digest)
    return true
  }
  results.push({...clean,paths:[missing],proposals:[second]},{...clean},{...clean,documentation:plan.documentation})
  if(reachesTests)results.push({...clean})
  await call('resume',activity)
  assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesTests?['gemini']:[])
  assert.equal(probes.includes('gemini'),reachesTests)
  assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
  assert(!requests.includes('task.start') && !requests.includes('task.stop'))
  assert.equal(calls.length,2)
  const triage=recordTriageProviders(app,'Synthetic transmission failure')
  await runQueuedRecovery(app)
  const finished=read(),events=app.store.events(activity.id)
  assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
  assert.equal(finished.attempts,finished.limits.maxAttempts)
  assert.equal(finished.pendingOutput,undefined)
  assert.equal(finished.baseline,workspaceDigest(task.cwd))
  assert.equal(finished.plan.approval.digest,plan.digest)
  const resumed=taskFromPrompt(calls[2])
  assert.deepEqual(resumed.writablePaths,[missing])
  assert.deepEqual(resumed.proposalBaseHashes,missing===rule?{[rule]:digest(originalRule)}:
    missing==='file.txt'?{'file.txt':digest('before')}:{})
  const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
  assert.equal(applied.length,missingOnly?1:2)
  assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
  if(!missingTracked)assert.equal(readFileSync(join(task.cwd,path),'utf8'),creation.changes[0].content)
  if(retained==='deletion')assert.equal(statSync(join(task.cwd,'file.txt'),{throwIfNoEntry:false}),undefined)
  else assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),retained==='missing' || ruleScenario?'before':'after')
  if(ruleScenario){
    const changedRule=retained!=='rule-unavailable'
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),changedRule?updatedRule:originalRule)
    assert.deepEqual(applied.flatMap(item=>item.changes.map(change=>change.path)).sort(),
      (changedRule?[path,rule]:[path]).sort())
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
  }
  if(missingTracked){
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),path)
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
  }
  const expected=['execute','execute','execute','simplify','documentation-check',...(reachesTests?['quality']:[])]
  assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
    expected.map(stage=>[stage,'codex']))
  assert.equal(calls.length,expected.length)
  assert.deepEqual(triage,reachesTests?['gemini']:[])
  assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
})

for(const name of ['resume','answer'])for(const mode of ['new','existing','mutable']){
  test(`${name} shares ${mode} Git visibility across lint and triage without retransmission`,async t=>{
    const unavailable=new Set(['claude','gemini'])
    const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),ordinary='new.txt',path='later.test.js',rule='.gitignore'
    const mutable=mode==='mutable',existing=mode!=='new'
    const original='Original test\n',content='Updated test\n',rules=path+'\n'
    writeFileSync(join(task.cwd,rule),rules)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic fixed exclusion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,ordinary),'Original ordinary file\n')
    if(existing)writeFileSync(join(task.cwd,path),original)
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),ordinary+'\0')
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const implementation=[ordinary,path,...(mutable?[rule]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest})
    save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const before=read(),input={...activity,...operations[name].fields}
    assert.equal(before.pendingOutput,undefined)
    assert.equal(before.plan.approval.digest,plan.digest)
    assert.equal(app.workflows.instructionStatus(before).changed,false)
    assert.deepEqual(previewFocusedTests(before).paths,[])
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),before)
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    if(mutable){
      await assert.rejects(call(name,input),error=>error.code==='subscription')
      assert.equal(selection,undefined)
      assert.deepEqual(read(),before)
      assert(probes.includes('claude') || probes.includes('gemini'))
      unavailable.clear()
    }
    probes.length=0
    const edit=(path,search,replacement)=>({path,baseSha256:digest(search),edits:[{search,replacement,startLine:null}]})
    const changes=[edit(ordinary,'Original ordinary file\n','Updated ordinary file\n'),
      existing?edit(path,original,content):{path,content}]
    if(mutable)changes.push(edit(rule,rules,'# Reveal the test\n'))
    const clean={summary:'Synthetic visibility',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    results.push({...clean,paths:implementation,proposals:[{title:'Update inventory',reason:'Check Git visibility',changes}]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    await call(name,input)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),mutable?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),mutable?['gemini']:[])
    assert.equal(probes.includes('claude'),mutable)
    assert.equal(probes.includes('gemini'),mutable)
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic visibility failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      [ordinary,...(mutable?[path]:[])].sort())
    assert.deepEqual(finished.lintEvidence.paths,mutable?[path]:[])
    if(!mutable)assert.equal(finished.lintEvidence.status,'no_matching_files')
    assert.deepEqual(finished.lintEvidence.diagnostics,[])
    assert.deepEqual(previewFocusedTests(finished).paths,mutable?[path]:[])
    assert.deepEqual(triage,mutable?['gemini']:[])
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      ['execute','simplify','documentation-check','quality'].map(stage=>[stage,'codex']))
    assert.equal(calls.length,4)
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type) ||
      event.data?.reason==='execution_recipient_changed'))
  })
}

for(const source of ['missing','retained'])for(const scenario of [
  'visible','ignored','deletable','ignored-test','visible-test','tracked-test','fallback-test',
  'lint-ignored-test','lint-existing-test','lint-visible-test','lint-tracked-test','lint-fallback-test',
  'lint-restored-new-test','lint-restored-existing-test','lint-mutable-new-test','lint-mutable-existing-test',
  'lint-restored-excluded-test','lint-restored-revealed-test','lint-review-base-test',
])for(const remaining of [3,4]){
  test(`${source} ordinary creation is ${scenario} before planned test fallback with ${remaining} attempts`,async t=>{
    const lint=scenario.startsWith('lint-'),visibility=scenario.replace(/^lint-/,'')
    const existing=visibility.endsWith('existing-test')
    const restoredRule=visibility.startsWith('restored-'),mutableRule=visibility.startsWith('mutable-')
    const revealed=visibility==='restored-revealed-test'
    const deferred=revealed || visibility==='restored-excluded-test'
    const retainedRule=restoredRule || mutableRule
    const differentBase=visibility==='review-base-test'
    const unavailable=restoredRule || differentBase?new Set(['claude','gemini']):new Set()
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='new.txt',planned='later.test.js',mergeBase=task.baseSha
    const paired=visibility.endsWith('-test'),companion=paired?planned:'ignored-companion.txt'
    const retained=source==='retained',ignored=visibility==='ignored' || visibility==='fallback-test'
    const deletable=visibility==='deletable',tracked=visibility==='tracked-test'
    const visibleTest=visibility==='visible-test' || tracked
    const rules=(visibility==='visible-test' || revealed?'# Visible test\n':companion+'\n')+(ignored?path+'\n':'')
    const rule='.gitignore',localRules=deferred?companion+'\nunrelated.tmp\n':rules+'# Local comment\n'
    const retainedRules=mutableRule?rules+'# Retained comment\n':rules
    if(retainedRule)git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,'.gitignore'),rules)
    git(task.cwd,['add','--','.gitignore'])
    if(tracked){
      writeFileSync(join(task.cwd,companion),'Original test\n')
      git(task.cwd,['add','-f','--',companion])
    }
    git(task.cwd,['commit','-m','Synthetic mandatory creation visibility'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    if(differentBase){
      assert.notEqual(mergeBase,task.baseSha)
      for(const base of [mergeBase,task.baseSha]){
        assert.equal(git(task.cwd,['ls-tree','-z',base,'--',':(literal)'+companion]),'')
      }
      assert.equal(git(task.cwd,['ls-files','--cached','--',companion]),'')
      assert.equal(statSync(join(task.cwd,companion),{throwIfNoEntry:false}),undefined)
      assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
      assert.equal(git(task.cwd,['diff','--name-only',mergeBase,'--']),rule)
    }
    if(retainedRule)writeFileSync(join(task.cwd,rule),localRules)
    if(existing){
      writeFileSync(join(task.cwd,companion),'Original test\n')
      assert.equal(git(task.cwd,['ls-files','--',companion]),'')
      assert.equal(readFileSync(join(task.cwd,companion),'utf8'),'Original test\n')
    }
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),retainedRule?rule:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),'')
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    if(deferred){
      assert.equal(statSync(join(task.cwd,companion),{throwIfNoEntry:false}),undefined)
      assert.equal(git(task.cwd,['ls-files','--cached','--',companion]),'')
      assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
      assert.equal(retainedRules,rules)
      assert.notEqual(localRules,retainedRules)
    }
    if(ignored)assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
    else assert.throws(()=>git(task.cwd,['check-ignore','-q','--',path]),error=>error.status===1)
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',lint)
    if(paired){
      if(tracked)assert.equal(git(task.cwd,['ls-files','--',companion]),companion)
      else if(visibleTest)assert.throws(()=>git(task.cwd,['check-ignore','-q','--',companion]),error=>error.status===1)
      else assert.equal(git(task.cwd,['check-ignore','-q','--',companion]),'')
    }
    const implementation=[path,planned,...(retained && !paired?[companion]:[]),...(retainedRule?[rule]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest,deletionPaths:deletable?[path]:[]})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      ...(differentBase && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),
      splitPolicy:false,autoConduct:true,delegateProposals:true,lintBeforeReview:lint,testBeforeReview:true,
      ...(lint && {risk:'yellow',delegateLintFixes:true}),
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic mandatory creation',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const content='Synthetic ordinary file\n'
    const create=file=>({title:'Prepare inventory file',reason:'Check the resulting inventory',changes:[{
      path:file,...((tracked || existing) && file===companion?{baseSha256:digest('Original test\n'),
        edits:[{search:'Original test\n',replacement:content,startLine:null}]}:{content}),
    }]})
    const missing=retained?companion:path
    const first=retained?path:paired?companion:null
    const ruleEdit=(before,after)=>({path:rule,baseSha256:digest(before),edits:[{search:before,replacement:after,startLine:null}]})
    const prepared=first?[create(first)]:[]
    if(retainedRule)prepared[0].changes.push(ruleEdit(localRules,retainedRules))
    const preparedPaths=prepared.flatMap(item=>item.changes.map(change=>change.path))
    const incomplete={completedItems:preparedPaths.map(file=>'Prepared '+file),deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
    results.push({...clean,paths:[...preparedPaths,missing],proposals:prepared,deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[missing])
    assert.equal(paused.pendingOutput.records.length,Number(Boolean(first)))
    if(first)assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,prepared)
    if(retainedRule){
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),localRules)
      assert.equal(paused.pendingOutput.missing.includes(rule),false)
      assert.equal(prepared[0].changes[1].baseSha256,digest(localRules))
    }
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.deepEqual(previewFocusedTests(paused).paths,retainedRule || differentBase?[]:[planned])
    if(differentBase){
      assert.equal(paused.reviewProvenance.mergeBase,mergeBase)
      assert.deepEqual(activityLintPaths(paused),[])
      assert(unavailable.has('claude') && unavailable.has('gemini'))
    }
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    const reachesReview=ignored || remaining===4
    const selectedTest=visibleTest || mutableRule || revealed
    const reachesTests=reachesReview && (ignored || deletable || selectedTest)
    const previewTests=reachesTests && !deferred
    const reachesRepair=lint && reachesReview && selectedTest && !deferred
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{
      selection=displayedExecution(packet).selection
      assert.deepEqual(packet.details.missing,[missing])
      assert.equal(packet.details.planDigest,plan.digest)
      return true
    }
    results.push({...clean,paths:[missing],proposals:[create(missing)]})
    if(mutableRule)results.push({...clean,paths:[rule],proposals:[{title:'Reveal the test during simplification',
      reason:'The retained rule remains changed',changes:[ruleEdit(retainedRules,'# Visible after simplification\n')]}]})
    else if(!ignored)results.push(deletable?{...clean,paths:[path],proposals:[{title:'Remove ordinary file',
      reason:'Exercise approved reversal',changes:[{path,baseSha256:digest(content),deleteFile:true}]}]}:{...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    if(deferred){
      assert.equal(selection.verifyAfterApplication,true)
      assert(unavailable.has('claude') && unavailable.has('gemini'))
    }
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),previewTests?['gemini']:[])
    assert.equal(probes.includes('gemini'),previewTests)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),reachesRepair?['claude']:[])
    assert.equal(probes.includes('claude'),reachesRepair)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic planned test failure')
    await runQueuedRecovery(app)
    const reconfirm=revealed && reachesReview
    if(reconfirm){
      const held=read()
      assert.equal(held.status,'blocked',held.error)
      assert.equal(held.stage,'quality')
      assert.equal(held.attempts,held.limits.maxAttempts-1)
      assert.equal(held.pendingOutput,undefined)
      assert.equal(held.pendingRecipient.stage,'test-triage')
      assert.equal(held.pendingRecipient.provider,'gemini')
      assert.equal(held.pendingTriage.attemptReportId,held.testEvidence.attemptReportId)
      assert.deepEqual(held.lintEvidence.paths,[companion])
      assert.deepEqual(previewFocusedTests(held).paths,[companion])
      assert.deepEqual(triage,[])
      assert.equal(probes.includes('gemini'),false)
      assert.equal(probes.includes('claude'),false)
      assert.equal(calls.length,5)
      app.workflows.concurrency=0
      await assert.rejects(call('resume',activity),error=>error.code==='subscription')
      assert.deepEqual(read(),held)
      unavailable.delete('gemini')
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
      await call('resume',activity)
      assert.deepEqual(selection.reconfirmation,{stage:'test-triage',provider:'gemini',reason:'pending_test_failure',
        attemptReportId:held.pendingTriage.attemptReportId})
      assert.equal(probes.includes('claude'),false)
      assert.equal(calls.length,5)
      await runQueuedRecovery(app)
      assert.deepEqual(read().proposalIds,held.proposalIds)
      assert.equal(read().testEvidence.attemptReportId,held.testEvidence.attemptReportId)
      assert.equal(read().pendingTriage,undefined)
      assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    }
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(finished.plan.approval.digest,plan.digest)
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[missing])
    if(existing && missing===companion)assert.equal(resumed.proposalBaseHashes[companion],digest('Original test\n'))
    if(lint && reachesReview){
      assert.deepEqual(finished.lintEvidence.paths,selectedTest?[companion]:[])
      if(!selectedTest)assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
      assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type)))
    }
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,1+Number(Boolean(first))+Number(deletable || mutableRule))
    if(retainedRule){
      const simplify=taskFromPrompt(calls[3])
      assert.equal(simplify.writablePaths.includes(rule),mutableRule)
      assert(simplify.writablePaths.includes(path))
      if(deferred)assert.equal(simplify.writablePaths.includes(companion),revealed)
      assert.equal(readFileSync(join(task.cwd,rule),'utf8'),mutableRule?'# Visible after simplification\n':rules)
    }
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    if(deletable)assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    else assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    if(retained || paired)assert.equal(readFileSync(join(task.cwd,companion),'utf8'),content)
    if(!paired)assert.equal(statSync(join(task.cwd,planned),{throwIfNoEntry:false}),undefined)
    const untracked=ignored || deletable?[]:[path]
    if(visibility==='visible-test' || mutableRule || revealed)untracked.push(companion)
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      untracked.sort())
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),tracked?companion:mutableRule?rule:'')
    if(differentBase){
      assert.equal(git(task.cwd,['diff','--name-only',mergeBase,'--']),rule)
      assert.deepEqual(activityLintPaths(finished),[])
      assert.deepEqual(taskFromPrompt(calls[3]).writablePaths,[path])
      assert(!probes.includes('gemini') && !probes.includes('claude'))
    }
    assert.deepEqual(previewFocusedTests(finished).paths,ignored || deletable || selectedTest?[planned]:[])
    const expected=['execute','execute','execute',...(ignored?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert.deepEqual(triage,reachesTests?['gemini']:[])
    if(deferred){
      assert.deepEqual(activityLintPaths(finished),revealed?[companion]:[])
      assert.equal(events.filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,Number(reconfirm))
      assert.equal(events.filter(event=>event.type==='focused_test_triage_started').length,Number(reconfirm))
      assert.equal(events.filter(event=>event.data?.reason==='execution_recipient_changed').length,Number(reconfirm))
    }else assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}

for(const mode of ['exact','changed','executable','mode-disabled','fallback','review-base','conversion','staged',
  'crlf-fallback','crlf-visible']){
  for(const remaining of [3,4])test(`retained tracked ${mode} selects review recipients with ${remaining} attempts`,async t=>{
    const crlf=mode==='crlf-fallback' || mode==='crlf-visible'
    const fallback=mode==='fallback' || mode==='crlf-fallback',differentBase=mode==='review-base'
    const changed=mode==='changed' || mode==='executable'
    const uncertain=mode==='conversion' || mode==='staged' || crlf
    const review=remaining===4 || fallback
    // The short route can select the planned test without a changed lint target.
    const repair=remaining===4 && (changed || differentBase || uncertain)
    const tests=repair || fallback
    const unavailable=new Set([...(repair?[]:['claude']),...(tests?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',ordinary='new.txt',mergeBase=task.baseSha
    const original='const original = true\n',local='const local = true\n'
    const after=mode==='changed'?'const changed = true\n':crlf?original.replace('\n','\r\n'):original
    git(task.cwd,['config','core.autocrlf','false'])
    git(task.cwd,['config','core.fileMode',String(mode!=='mode-disabled')])
    writeFileSync(join(task.cwd,'.gitignore'),path+'\n'+(fallback?ordinary+'\n':''))
    writeFileSync(join(task.cwd,path),original)
    if(mode==='conversion' || crlf){
      writeFileSync(join(task.cwd,'.gitattributes'),path+' text\n')
      git(task.cwd,['add','--','.gitattributes'])
    }
    git(task.cwd,['add','-f','--','.gitignore',path])
    git(task.cwd,['commit','-m','Synthetic tracked restoration'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,path),local)
    if(mode==='executable' || mode==='mode-disabled')chmodSync(join(task.cwd,path),0o755)
    if(mode==='staged')git(task.cwd,['add','--',path])
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),path)
    if(crlf){
      assert.notEqual(after,original)
      assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: set')
      assert.equal(after.replace('\r\n','\n'),original)
    }
    assert.deepEqual(activityLintPaths(task),[path])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[path,ordinary],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      ...(differentBase && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic tracked restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const retained={title:'Restore tracked file',reason:'Compare with the implementation base',changes:[{
      path,baseSha256:digest(local),edits:[{search:local,replacement:after,startLine:null}],
    }]}
    const incomplete={completedItems:['Prepared '+path],deviations:[],remainingWork:['Transmit '+ordinary],missingOutputPaths:[ordinary]}
    results.push({...clean,paths:[path,ordinary],proposals:[retained],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[ordinary])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[retained])
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),local)
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{
      selection=displayedExecution(packet).selection
      assert.deepEqual(packet.details.missing,[ordinary])
      assert.equal(packet.details.planDigest,plan.digest)
      return true
    }
    results.push({...clean,paths:[ordinary],proposals:[{title:'Create ordinary file',reason:'Check review fallback',
      changes:[{path:ordinary,content:'Ordinary change\n'}]}]})
    if(!fallback)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),tests?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),tests)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic tracked test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(finished.plan.approval.digest,plan.digest)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),after)
    assert.equal(readFileSync(join(task.cwd,ordinary),'utf8'),'Ordinary change\n')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),changed?path:'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),fallback?[]:[ordinary])
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[ordinary])
    if(!fallback){
      const simplify=taskFromPrompt(calls[3])
      assert.equal(simplify.writablePaths.includes(path),changed)
      assert(simplify.writablePaths.includes(ordinary))
    }
    const actual=changed || differentBase
    assert.deepEqual(activityLintPaths(finished),actual?[path]:[])
    assert.deepEqual(previewFocusedTests(finished).paths,actual || fallback?[path]:[])
    if(review){
      assert.deepEqual(finished.lintEvidence.paths,actual?[path]:[])
      if(!actual)assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
    }
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type)))
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,2)
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    const expected=['execute','execute','execute',...(fallback?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert.deepEqual(triage,review && (actual || fallback)?['gemini']:[])
    assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}

for(const visible of [false,true])for(const remaining of [3,4]){
  test(`restored attributes verify the actual ${visible?'visible':'empty'} diff with ${remaining} attempts`,async t=>{
    const unavailable=new Set(remaining===3?['gemini','claude']:[])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',rule='.gitattributes',ordinary='new.txt'
    const original='const value = true\n',converted='const value = true\r\n'
    const attributes=path+' text\n',local='# Conversion disabled\n'
    git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,rule),attributes)
    writeFileSync(join(task.cwd,path),original)
    git(task.cwd,['add','--',rule,path])
    git(task.cwd,['commit','-m','Synthetic text conversion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,rule),local)
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: unspecified')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),rule)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),original)
    assert.notEqual(converted,original)
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const implementation=[rule,path,...(visible?[ordinary]:[])]
    const plan=approvedRecoveryPlan(task,{implementation,instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic conversion',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const retained={title:'Restore text conversion',reason:'Restore the tracked attributes',changes:[{
      path:rule,baseSha256:digest(local),edits:[{search:local,replacement:attributes,startLine:null}]},
      ...(visible?[{path:ordinary,content:'Visible change\n'}]:[])]}
    const incomplete={completedItems:['Prepared attributes'],deviations:[],remainingWork:['Transmit '+path],missingOutputPaths:[path]}
    results.push({...clean,paths:implementation,proposals:[retained],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[path])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[retained])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[path],proposals:[{title:'Restore line endings',reason:'Exercise Git normalization',changes:[{
      path,baseSha256:digest(original),edits:[{search:original,replacement:converted,startLine:null}]}]}]})
    if(visible)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.equal(selection.verifyAfterApplication,true)
    assert.equal(selection.stages.some(item=>item.stage==='test-triage'),remaining===4)
    assert.equal(probes.includes('gemini'),remaining===4)
    assert.equal(probes.includes('claude'),remaining===4)
    assert.equal(calls.length,2)
    assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    const triage=recordTriageProviders(app,'Synthetic normalized failure')
    let runs=0
    app.workflows.focusedTestRunner=async()=>{runs++;return failingFocusedTestRunner()}
    await runQueuedRecovery(app)
    const applied=read()
    assert.equal(applied.pendingOutput,undefined)
    assert.equal(applied.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),converted)
    assert.equal(git(task.cwd,['check-attr','text','--',path]),path+': text: set')
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean),visible?[ordinary]:[])
    assert.deepEqual(activityLintPaths(applied),[])
    assert.deepEqual(previewFocusedTests(applied).paths,visible?[]:[path])
    assert.equal(runs,visible?0:1)
    const stages=()=>app.store.events(activity.id).filter(event=>event.type==='runtime_selected').map(event=>event.data.stage)
    if(!visible && remaining===3){
      assert.equal(applied.status,'blocked',applied.error)
      assert.equal(applied.stage,'quality')
      assert.equal(applied.pendingRecipient.stage,'test-triage')
      assert.equal(applied.pendingRecipient.provider,'gemini')
      assert.equal(applied.pendingTriage.attemptReportId,applied.testEvidence.attemptReportId)
      assert.deepEqual(stages(),['execute','execute','execute','documentation-check'])
      assert.deepEqual(triage,[])
      assert.equal(probes.includes('gemini'),false)
      const report=app.store.get('test-reports',applied.pendingTriage.attemptReportId)
      assert.equal(report.baseline,applied.baseline)
      assert.equal(report.triage,null)
      assert.match(report.stdout,/synthetic failure/)
      assert(!JSON.stringify(applied.testEvidence).includes('synthetic failure'))
      app.workflows.concurrency=0
      await assert.rejects(app.command('task.start',{id:activity.id}),/pending work/)
      await assert.rejects(call('resume',activity),error=>error.code==='subscription')
      assert.deepEqual(read(),applied)
      unavailable.clear()
      ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return false}
      await assert.rejects(call('resume',activity),Closed)
      assert.deepEqual(selection.reconfirmation,{stage:'test-triage',provider:'gemini',reason:'pending_test_failure',attemptReportId:report.attemptReportId})
      assert.deepEqual(read(),applied)
      assert.equal(runs,1)
      ui.confirm=()=>true
      await call('resume',activity)
      await runQueuedRecovery(app)
      assert.equal(read().pendingTriage,undefined)
      assert.equal(read().pendingRecipient,undefined)
      assert.equal(read().testEvidence.attemptReportId,report.attemptReportId)
      assert.equal(app.store.get('test-reports',report.attemptReportId).triage.summary,'Synthetic normalized failure')
      assert.deepEqual(read().proposalIds,applied.proposalIds)
      assert.equal(requests.filter(item=>item==='task.resume-output').length,1)
    }
    const finished=read()
    assert.equal(finished.status,'blocked',finished.error)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(runs,visible?0:1)
    assert.deepEqual(triage,visible?[]:['gemini'])
    const expected=['execute','execute','execute',...(visible?['simplify']:[]),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(stages(),expected)
    assert.equal(calls.length,expected.length)
    assert.equal(app.store.events(activity.id).filter(event=>event.type==='delivery_check_measured' && event.data.operation==='tests').length,visible?0:1)
  })
}

for(const mode of ['planned','outside','excluded','nested','diagnostic','missing-rule','retained-rule',
  'missing-outside','retained-outside','clean-planned','limit-visible','limit-excluded','over-limit-excluded'])for(const remaining of [3,4]){
  test(`retained restoration ${mode} selects lint and triage with ${remaining} attempts`,async t=>{
    const mutable=mode.startsWith('missing-') || mode.startsWith('retained-')
    const missingRule=mode.startsWith('missing-')
    const cleanPlanned=mode==='clean-planned'
    const bounded=mode.includes('limit-')
    const owned=!mode.endsWith('outside'),revealed=!mode.endsWith('excluded') && !cleanPlanned,nested=mode==='nested'
    const reachesReview=remaining===4,repair=reachesReview && owned && revealed
    const unavailable=new Set([...(repair?[]:['claude']),...(reachesReview && revealed?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),ordinary='new.txt',prefix=nested?'nested/':'',rule=prefix+'.gitignore',path=prefix+'later.test.js'
    const exclusions=bounded?'a*.tmp\n':''
    const original=exclusions+(mutable?'later.test.js\n':revealed || cleanPlanned?'# Base visibility\n':'later.test.js\n')
    const local=cleanPlanned?'unrelated.tmp\n':mutable?original:exclusions+'later.test.js\n# Local exclusion\n'
    const finalRule=mutable?'# Reveal the existing test\n':original
    const source='const value = 1; function read(value) { return value }\n'
    if(nested)mkdirSync(join(task.cwd,'nested'),{recursive:true})
    git(task.cwd,['config','core.autocrlf','false'])
    writeFileSync(join(task.cwd,rule),original)
    if(cleanPlanned)writeFileSync(join(task.cwd,path),source)
    git(task.cwd,['add','--',rule,...(cleanPlanned?[path]:[])])
    git(task.cwd,['commit','-m','Synthetic restored lint visibility'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,rule),local)
    if(!cleanPlanned)writeFileSync(join(task.cwd,path),source)
    if(bounded){
      const count=mode==='over-limit-excluded'?64:63
      const ignored=Array.from({length:count},(_,index)=>'a'+String(index).padStart(3,'0')+'.tmp')
      for(const file of ignored)writeFileSync(join(task.cwd,file),'Ignored fixture\n')
      assert.deepEqual(git(task.cwd,['ls-files','--others','--ignored','--exclude-standard','-z']).split('\0').filter(Boolean),
        [...ignored,path])
    }
    task.baseline=workspaceDigest(task.cwd)
    if(cleanPlanned){
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
      assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--',path]),'')
      assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','-z']),'')
    }else{
      assert.equal(git(task.cwd,['check-ignore','-q','--',path]),'')
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),'')
    }
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),mutable?'':rule)
    assert.deepEqual(activityLintPaths(task),[])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[rule,ordinary,...(owned?[path]:[])],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic restoration',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const ruleProposal={title:'Update the exclusion rule',reason:'Check revealed files',changes:[{
      path:rule,baseSha256:digest(local),edits:[{search:local,replacement:finalRule,startLine:null}]}]}
    const ordinaryProposal={title:'Create ordinary file',reason:'Keep a visible diff',changes:[{path:ordinary,content:'Visible change\n'}]}
    const proposal=missingRule?ordinaryProposal:ruleProposal
    const missing=missingRule?rule:ordinary
    const incomplete={completedItems:['Prepared '+proposal.changes[0].path],deviations:[],remainingWork:['Transmit '+missing],missingOutputPaths:[missing]}
    results.push({...clean,paths:[rule,ordinary],proposals:[proposal],deliveryDetails:incomplete},
      {...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.equal(paused.pendingOutput.planDigest,plan.digest)
    assert.deepEqual(paused.pendingOutput.missing,[missing])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[proposal])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[missing],proposals:[missingRule?ruleProposal:ordinaryProposal]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    await call('resume',activity)
    if(cleanPlanned || mode==='over-limit-excluded'){
      assert.equal(selection.verifyAfterApplication,true)
      assert(plan.paths.includes(path))
      assert(unavailable.has('gemini') && unavailable.has('claude'))
    }
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),reachesReview && revealed?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),reachesReview && revealed)
    assert.equal(requests.filter(command=>command==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic revealed test failure')
    const diagnostic=(mode==='diagnostic' || (mutable && owned)) && reachesReview
    if(diagnostic)app.workflows.assessActivityLint=async current=>{
      const paths=activityLintPaths(current)
      assert.deepEqual(paths,[path])
      return {changes:[],evidence:{baseline:current.baseline,status:'errors',paths,errors:1,warnings:0,onChangedLines:1,
        diagnostics:[{path,line:1,column:32,severity:2,changed:true,rule:'no-shadow',message:'Synthetic shadowing'}]}}
    }
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,rule),'utf8'),finalRule)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),source)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),mutable?rule:'')
    assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard','-z']).split('\0').filter(Boolean).sort(),
      [ordinary,...(revealed?[path]:[])].sort())
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[missing])
    if(missingRule)assert.equal(resumed.proposalBaseHashes[rule],digest(local))
    const simplified=taskFromPrompt(calls[3])
    assert.equal(simplified.writablePaths.includes(rule),mutable)
    assert.equal(simplified.writablePaths.includes(path),owned && revealed)
    if(cleanPlanned){
      assert.deepEqual(simplified.writablePaths,[ordinary])
      assert.equal(git(task.cwd,['ls-files','--cached','--',path]),path)
    }
    assert.deepEqual(activityLintPaths(finished),revealed?[path]:[])
    assert.deepEqual(previewFocusedTests(finished).paths,revealed?[path]:[])
    assert.deepEqual(triage,reachesReview && revealed && !diagnostic?['gemini']:[])
    assert.equal(events.filter(event=>event.type==='local_lint_repair_scheduled').length,Number(diagnostic))
    assert(!events.some(event=>event.type==='lint_fixes_proposed' || event.data?.reason==='execution_recipient_changed'))
    const expected=['execute','execute','execute','simplify','documentation-check',diagnostic?'remediate':'quality'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,stage==='remediate'?'claude':'codex']))
    assert.equal(calls.length,expected.length)
    if(diagnostic)assert.equal(calls.at(-1).project.provider,'claude')
  })
}

for(const mode of ['untracked','tracked','fallback','review-only'])for(const remaining of [3,4]){
  test(`retained ${mode} test deletion without rule restoration has ${remaining} attempts`,async t=>{
    const tracked=mode==='tracked',fallback=mode==='fallback',reviewOnly=mode==='review-only'
    const reachesReview=fallback || remaining===4
    const repair=tracked && reachesReview,tests=(tracked || fallback || reviewOnly) && reachesReview
    const unavailable=new Set([...(repair?[]:['claude']),...(tests?[]:['gemini'])])
    const {app,activity,call,read,save,repository,ui,calls,requests,probes,results}=await postExecuteTriageFixture(t,unavailable)
    const task=read(),path='later.test.js',ordinary='new.txt',source='export const value = 1\n'
    writeFileSync(join(task.cwd,path),source)
    let mergeBase
    if(reviewOnly){
      git(task.cwd,['add','--',path])
      git(task.cwd,['commit','-m','Synthetic review base'])
      mergeBase=git(task.cwd,['rev-parse','HEAD'])
      git(task.cwd,['rm','--',path])
      git(task.cwd,['commit','-m','Synthetic implementation base'])
      task.baseSha=git(task.cwd,['rev-parse','HEAD'])
      writeFileSync(join(task.cwd,path),source)
    }
    if(tracked || fallback){
      const file=tracked?path:'.gitignore'
      if(fallback)writeFileSync(join(task.cwd,file),ordinary+'\n')
      git(task.cwd,['add','--',file])
      git(task.cwd,['commit','-m','Synthetic deletion inventory'])
      task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    }
    task.baseline=workspaceDigest(task.cwd)
    assert.equal(git(task.cwd,['ls-files','--cached','--',path]),tracked?path:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard','--',path]),tracked?'':path)
    assert.deepEqual(activityLintPaths(task),tracked?[]:[path])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[path,ordinary],deletionPaths:[path],instructionDigest:frozen.digest})
    save({status:'interrupted',stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,...(reviewOnly && {reviewProvenance:{mergeBase,headSha:task.baseSha,baseSha:mergeBase}}),baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+remaining+2,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    assert.equal(app.workflows.instructionStatus(read()).changed,false)
    assert.equal(read().plan.approval.digest,plan.digest)
    const clean={summary:'Synthetic deletion',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    const deletion={title:'Remove test',reason:'Exercise retained deletion',changes:[{path,baseSha256:digest(source),deleteFile:true}]}
    const incomplete={completedItems:['Prepared deletion'],deviations:[],remainingWork:['Transmit ordinary file'],missingOutputPaths:[ordinary]}
    results.push({...clean,paths:[path,ordinary],proposals:[deletion],deliveryDetails:incomplete},{...clean,deliveryDetails:incomplete})
    app.workflows.enqueue(activity.id)
    await runQueuedRecovery(app)
    app.workflows.concurrency=0
    const paused=read()
    assert.equal(paused.status,'revision_required',paused.error)
    assert.deepEqual(paused.pendingOutput.missing,[ordinary])
    assert.equal(paused.pendingOutput.records.length,1)
    assert.deepEqual(paused.results[paused.pendingOutput.records[0]].result.proposals,[deletion])
    assert.equal(paused.limits.maxAttempts-paused.attempts,remaining)
    assert.equal((await call('diagnose',activity)).recovery,'resume_output')
    assert.deepEqual(read(),paused)
    assert.equal(calls.length,2)
    probes.length=0
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    results.push({...clean,paths:[ordinary],proposals:[{title:'Create ordinary file',reason:'Check fallback',
      changes:[{path:ordinary,content:'Synthetic ordinary change\n'}]}]})
    if(!fallback)results.push({...clean})
    results.push({...clean,documentation:plan.documentation})
    while(results.length<remaining)results.push({...clean})
    await call('resume',activity)
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),repair?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),tests?['gemini']:[])
    assert.equal(probes.includes('claude'),repair)
    assert.equal(probes.includes('gemini'),tests)
    assert.equal(requests.filter(command=>command==='task.resume-output').length,1)
    assert.equal(calls.length,2)
    const triage=recordTriageProviders(app,'Synthetic deletion test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.equal(finished.attempts,finished.limits.maxAttempts)
    assert.equal(finished.pendingOutput,undefined)
    assert.equal(finished.baseline,workspaceDigest(task.cwd))
    assert.equal(statSync(join(task.cwd,path),{throwIfNoEntry:false}),undefined)
    assert.equal(git(task.cwd,['diff','--name-only',task.baseSha,'--']),tracked?path:'')
    assert.equal(git(task.cwd,['ls-files','--others','--exclude-standard']),fallback?'':ordinary)
    assert.deepEqual(activityLintPaths(finished),[])
    assert.deepEqual(previewFocusedTests(finished).paths,tracked || fallback || reviewOnly?[path]:[])
    assert.deepEqual(triage,tests?['gemini']:[])
    if(reachesReview){
      assert.equal(finished.lintEvidence.status,'no_matching_files')
      assert.deepEqual(finished.lintEvidence.diagnostics,[])
    }
    const resumed=taskFromPrompt(calls[2])
    assert.deepEqual(resumed.writablePaths,[ordinary])
    if(!fallback){
      const simplified=taskFromPrompt(calls[3])
      assert.equal(simplified.writablePaths.includes(path),tracked)
    }
    const applied=finished.proposalIds.map(id=>app.store.get('proposals',id))
    assert.equal(applied.length,2)
    assert(applied.every(item=>item.status==='applied' && item.decision.digest===proposalDigest(item)))
    const expected=['execute','execute','execute',...(fallback?[]:['simplify']),'documentation-check','quality','review'].slice(0,remaining+2)
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>[event.data.stage,event.data.provider]),
      expected.map(stage=>[stage,'codex']))
    assert.equal(calls.length,expected.length)
    assert(!events.some(event=>['lint_fixes_proposed','local_lint_repair_scheduled'].includes(event.type) ||
      event.data?.reason==='execution_recipient_changed'))
  })
}

for(const name of ['resume','answer'])for(const owned of [false,true]){
  test(`${name} includes only approved lint repairs when an exclusion changes without editing the test (${owned})`,async t=>{
    const {app,activity,call,read,save,repository,ui,calls,probes,results}=await postExecuteTriageFixture(t)
    const task=read(),rule='.gitignore',path='later.test.js',ordinary='new.txt'
    const before='later.test.js\n',after='# Reveal the existing test\n'
    writeFileSync(join(task.cwd,rule),before)
    git(task.cwd,['add','--',rule])
    git(task.cwd,['commit','-m','Synthetic mutable exclusion'])
    task.baseSha=git(task.cwd,['rev-parse','HEAD'])
    writeFileSync(join(task.cwd,path),'export const value = 1\n')
    task.baseline=workspaceDigest(task.cwd)
    assert.deepEqual(activityLintPaths(task),[])
    const {project,frozen}=postExecuteTriageProject(app,repository,task,'\\.test\\.js$',true)
    const plan=approvedRecoveryPlan(task,{implementation:[rule,ordinary,...(owned?[path]:[])],instructionDigest:frozen.digest})
    save({...operations[name].patch,stage:'execute',stageIndex:task.stages.indexOf('execute'),project,plan,
      baseSha:task.baseSha,baseline:task.baseline,snapshotId:frozen.id,workspaceValidation:undefined,
      splitPolicy:false,autoConduct:true,delegateProposals:true,delegateLintFixes:true,risk:'yellow',
      lintBeforeReview:true,testBeforeReview:true,
      limits:{...task.limits,maxAttempts:task.attempts+4,maxRemediationRounds:0,tokenPolicy:'pause_before_call'}})
    const initial=read()
    assert.equal(initial.plan.approval.digest,plan.digest)
    assert.equal(app.workflows.instructionStatus(initial).changed,false)
    assert((await call('diagnose',activity)).eligible.includes('factory_'+name))
    assert.deepEqual(read(),initial)
    const clean={summary:'Synthetic visibility change',paths:[],questions:[],findings:[],proposals:[],validationGaps:[]}
    results.push({...clean,paths:[rule,ordinary],proposals:[{title:'Reveal existing test',reason:'Exercise lint ownership',changes:[
      {path:rule,baseSha256:digest(before),edits:[{search:before,replacement:after,startLine:null}]},
      {path:ordinary,content:'Visible ordinary file\n'}]}]},
      {...clean},{...clean,documentation:plan.documentation},{...clean})
    let selection
    ui.confirm=(_,packet)=>{selection=displayedExecution(packet).selection;return true}
    await call(name,{...activity,...operations[name].fields})
    assert.deepEqual(selection.stages.filter(row=>row.trigger==='eslint').map(row=>row.provider),owned?['claude']:[])
    assert.deepEqual(selection.stages.filter(row=>row.stage==='test-triage').map(row=>row.provider),['gemini'])
    assert.equal(probes.includes('claude'),owned)
    assert(probes.includes('gemini'))
    assert.equal(calls.length,0)
    const triage=recordTriageProviders(app,'Synthetic revealed test failure')
    await runQueuedRecovery(app)
    const finished=read(),events=app.store.events(activity.id)
    assert.equal(finished.status,'blocked',finished.error || finished.automaticHold)
    assert.deepEqual(activityLintPaths(finished),[path])
    assert.deepEqual(previewFocusedTests(finished).paths,[path])
    assert.deepEqual(triage,['gemini'])
    assert.deepEqual(events.filter(event=>event.type==='runtime_selected').map(event=>event.data.stage),
      ['execute','simplify','documentation-check','quality'])
    assert.equal(calls.length,4)
    assert(!events.some(event=>event.data?.reason==='execution_recipient_changed'))
  })
}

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

test('templates are saved only with local consent and exact revision',async t=>{
  const {app}=makeFactorySut(t)
  const ctx={scope:()=>[],command:(...args)=>app.command(...args),ui:{tr:(_,en)=>en,confirm:()=>false}}
  const input={name:'Mixed',profile:'code-review',provider:'codex',stageProviders:{review:'claude'}}
  await assert.rejects(dispatch(ctx,'factory_flow',input),Closed)
  ctx.ui.confirm=(_,packet)=>packet.details.value.stageProviders.review==='claude'
  const result=await dispatch(ctx,'factory_flow',input)
  assert.equal((await app.command('factory.templates'))[0].id,result.factoryTemplateId)
})

for(const kind of ['manual','openbot','wsl','mac'])test('real guest stdio handshake, scope and live revocation for '+kind,{
  skip:['wsl','mac'].includes(kind) && process.getuid()===0
},async t=>{
  const {app,project}=fixture(t)
  const root=app.store.root
  const token='private-fixture-token'
  const server=createServer(async(req,res)=>{
    assert.equal(req.headers['x-engineer-token'],token)
    let body=''
    for await(const part of req)body+=part
    const {command,input}=JSON.parse(body)
    res.end(JSON.stringify(await app.command(command,input)))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  writeJson(join(root,'session.json'),{token,version:manifest.version,origin:'http://127.0.0.1:'+server.address().port})
  const name=createClient(root,kind,kind==='wsl'?'Ubuntu-24.04':'2222')
  const {launcher,host}=await connectClient(root,name,{})
  // Simulate host transport only. The guest launcher and protocol run for real.
  const command=host?host.mcpServers[name].args.at(-1):launcher
  if(kind==='manual'||kind==='openbot')for(const en of [false,true]){
    const choices=[name,'repair'];let message
    await clientMenu(root,{tr:(pt,english)=>en?english:pt,choose:()=>choices.shift(),confirm:()=>true,
      text:value=>{message=value},info:()=>assert.fail('Expected a local handshake')})
    assert.match(message,/factory_onboard/);assert.ok(message.includes(name)&&message.includes(launcher))
    assert.match(message,en?/Authentication in OpenBot.*needs testing/:/autenticação no OpenBot.*precisa ser testada/)
    assert.match(message,en?/no arguments/:/sem argumentos/)
    assert.ok(!message.includes(token))
    assert.deepEqual(JSON.parse(readFileSync(join(root,'clients',name,'projects.json'))),[])
  }
  assert.equal(command,launcher)
  if(host){
    assert.deepEqual((await connectClient(root,name,{})).host,host)
    assert(!JSON.stringify(host).includes(token))
    const exported=join(root,name+'.json')
    const exportConnection=async()=>{
      const selections=[name,'repair','export']
      const messages=[]
      await clientMenu(root,{tr:(_,en)=>en,choose:()=>selections.shift(),confirm:()=>true,
        folder:()=>root,info:message=>messages.push(message)})
      return messages.at(-1)
    }
    assert.match(await exportConnection(),/factory_onboard/)
    assert.deepEqual(JSON.parse(readFileSync(exported)),host)
    assert.equal(statSync(exported).mode & 0o777,0o600)
    writeJson(exported,{preserve:true})
    assert.match(await exportConnection(),/existing file/)
    assert.deepEqual(JSON.parse(readFileSync(exported)),{preserve:true})
  }
  assert.equal(statSync(launcher).mode & 0o777,0o700)
  assert(!readFileSync(launcher,'utf8').includes(token))
  const client=new Client({name:'test',version:'1'})
  await client.connect(new StdioClientTransport({command}))
  t.after(()=>client.close())
  const call=(name,args={})=>client.callTool({name:'factory_'+name,arguments:args})
  const catalog=(await client.listTools()).tools
  assert(catalog.every(t=>t.inputSchema.additionalProperties===false))
  assert.deepEqual(catalog.map(tool=>tool.name),tools.map(tool=>tool.name))
  const capabilities=JSON.parse((await call('capabilities')).content[0].text)
  assert.equal(capabilities.compatible,true)
  assert.equal(capabilities.serviceVersion,manifest.version)
  assert.equal(capabilities.mcpVersion,client.getServerVersion().version)
  assert.deepEqual(capabilities.tools,catalog.map(tool=>tool.name))
  assert.deepEqual(capabilities.recovery,recovery.map(name=>'factory_'+name))
  assert(!JSON.stringify(capabilities).includes(token))
  assert((await call('capabilities',{projectId:project.id})).isError)
  assert.deepEqual(JSON.parse((await call('onboard')).content[0].text).projects,[])
  assert((await call('activities',{projectId:project.id})).isError)
  writeJson(join(root,'clients',name,'projects.json'),[project.id])
  if(kind==='openbot'){
    const clients=join(root,'clients'),dir=join(clients,name)
    const identities=()=>readdirSync(clients).filter(entry=>entry.startsWith('engineer-factory-'))
    const grant=readFileSync(join(dir,'grant.json'),'utf8')
    const projects=readFileSync(join(dir,'projects.json'),'utf8')
    const choices=['openbot','repair'],confirmations=[]
    let message
    await clientMenu(root,{tr:(_,en)=>en,choose:()=>choices.shift(),
      confirm:(_,details)=>{confirmations.push(details);return true},
      text:value=>{message=value},info:()=>assert.fail('Expected the existing OpenBot handshake')})
    assert.deepEqual(choices,[])
    assert.deepEqual(confirmations.map(({action,kind,name})=>({action,kind,name})),[{action:'repair',kind,name}])
    assert.match(message,/factory_onboard/)
    assert.ok(message.includes(name)&&message.includes(launcher))
    assert.deepEqual(identities(),[name])
    assert.equal(readFileSync(join(dir,'grant.json'),'utf8'),grant)
    assert.equal(readFileSync(join(dir,'projects.json'),'utf8'),projects)
    assert.deepEqual(JSON.parse(projects),[project.id])
  }
  const rows=JSON.parse((await call('activities',{projectId:project.id})).content[0].text)
  assert.equal(rows.activities.length,1)
  const activity={projectId:project.id,id:rows.activities[0].id}
  const diagnosis=JSON.parse((await call('diagnose',activity)).content[0].text)
  assert.equal(diagnosis.status,'draft')
  assert(diagnosis.eligible.includes('factory_resume'))
  assert(diagnosis.eligible.includes('factory_change_model'))
  const selection=await call('change_model',{...activity,stage:'plan',provider:'gemini',previewOnly:true})
  assert(!selection.isError)
  assert.deepEqual(JSON.parse(selection.content[0].text).changes[0].to,
    {provider:'gemini',model:'gemini-4-neon-high',reasoning:'high'})
  assert(!JSON.stringify(selection).includes(root))
  assert(!JSON.stringify(diagnosis).includes(root))
  assert((await call('decision',{projectId:project.id,id:rows.activities[0].id,approve:true})).isError)
  let verifyPeer
  if(kind==='manual'){
    const {repository}=makeSut(t)
    const other=app.projects.save({name:'Independent fixture',repository,instructionsRoot:repository,instructionPaths:['AGENTS.md']})
    const task=app.workflows.create({projectId:other.id,profile:'code-review',goal:'Private peer objective'})
    const foreign={projectId:other.id,id:task.id}
    const peerName=createClient(root,'manual')
    const peerConnection=await connectClient(root,peerName,{})
    writeJson(join(root,'clients',peerName,'projects.json'),[other.id])
    const peer=new Client({name:'independent-test',version:'1'})
    await peer.connect(new StdioClientTransport({command:peerConnection.launcher}))
    t.after(()=>peer.close())
    const peerCall=(name,args={})=>peer.callTool({name:'factory_'+name,arguments:args})
    verifyPeer=async()=>{
      const onboard=JSON.parse((await peerCall('onboard')).content[0].text)
      assert.deepEqual(onboard.projects.map(item=>item.id),[other.id])
      const result=await peerCall('diagnose',foreign)
      assert(!result.isError)
      assert.equal(JSON.parse(result.content[0].text).id,task.id)
      for(const value of [project.id,activity.id,root,token,task.goal])assert(!result.content[0].text.includes(value))
    }
    await verifyPeer()
    assert.deepEqual(JSON.parse((await call('onboard')).content[0].text).projects.map(item=>item.id),[project.id])
    const before=[activity,foreign].map(({id})=>app.store.get('tasks',id))
    for(const [invoke,own,otherActivity] of [[call,activity,foreign],[peerCall,foreign,activity]]){
      for(const target of [otherActivity,{...own,id:otherActivity.id}]){
        for(const operation of ['diagnose','evidence']){
          const result=await invoke(operation,{...target,...(operation==='evidence'?operations.evidence.fields:{})})
          assert.equal(result.isError,true)
          assert.match(result.content[0].text,/scope_required/)
          for(const value of [otherActivity.id,otherActivity.projectId,root,token,task.goal])assert(!result.content[0].text.includes(value))
        }
      }
    }
    assert.deepEqual([activity,foreign].map(({id})=>app.store.get('tasks',id)),before)
    await verifyPeer()
  }
  revokeClient(root,name)
  assert((await call('onboard')).isError)
  await assert.rejects(connectClient(root,name),/Revoked/)
  if(verifyPeer)await verifyPeer()
})

test('OpenBot handshake failure offers repair without exposing the underlying error',async t=>{
  const {root}=fixture(t),name=createClient(root,'openbot')
  const choices=[name,'repair'];let message
  await clientMenu(root,{tr:(_,en)=>en,choose:()=>choices.shift(),confirm:()=>true,
    info:value=>{message=value},text:()=>assert.fail('No running service')})
  assert.match(message,/local MCP handshake/);assert.match(message,/Test and repair/)
  assert.ok(message.includes(name));assert.ok(!message.includes(root))
  assert.deepEqual(JSON.parse(readFileSync(join(root,'clients',name,'projects.json'))),[])
})

test('first run can be skipped without creating a client',async t=>{
  const {root}=fixture(t)
  const ui={choose:()=> 'skip',tr:(_,en)=>en}
  assert.equal(await clientMenu(root,ui,true),false)
  assert.equal(JSON.parse(readFileSync(join(root,'clients/seen.json'))),true)
})

test('local picker shares one project and authorized skill changes use the configured source',async t=>{
  const {app,root}=makeFactorySut(t)
  const {id:projectId}=app.projects.save({repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md','skills']})
  const projects=[]
  const ctx={scope:()=>projects,grant:id=>projects.push(id),command:(...args)=>app.command(...args),
    ui:{choose:()=>projectId,confirm:()=>true,tr:(_,en)=>en}}
  const call=(name,args={})=>dispatch(ctx,'factory_'+name,args)
  assert.equal((await call('select')).projectId,projectId)
  const path='skills/example/SKILL.md'
  assert((await call('skill',{projectId,path,content:'# Example\n\nReview fixture only.\n'})).saved)
  assert((await call('bind',{projectId,skill:path,stage:'quality'})).saved)
  assert.equal((await call('catalog',{projectId})).bindings.quality,path)
  assert.deepEqual(await call('policies',{projectId}),{policies:[]})
})

test('hook package authorization binds to the approved digest and provider changes remain independent',async t=>{
  const {project,projects,repository,ui,call,app,calls}=fixture(t)
  const projectId=project.id
  projects.push(projectId)
  const {mkdirSync,writeFileSync}=await import('node:fs')
  mkdirSync(join(repository,'.codex/hooks'),{recursive:true})
  const script=join(repository,'.codex/hooks/dispatcher.mjs')
  writeFileSync(script,'// fixture')
  const group={hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}]}
  writeFileSync(join(repository,'.codex/hooks.json'),JSON.stringify({hooks:{SessionStart:[{...group,matcher:'startup|resume|clear'}],UserPromptSubmit:[group],PreCompact:[group],PostCompact:[group],Stop:[group]}}))
  const hooks=operation=>call('hooks',{projectId,operation})
  ui.confirm=()=>{writeFileSync(script,'// changed');return true}
  await assert.rejects(hooks('enable'),/Approve/)
  ui.confirm=()=>true
  assert.equal((await hooks('enable')).enabled,true)
  assert.equal((await hooks('inspect')).enabled,true)
  assert.equal((await hooks('disable')).enabled,false)
  assert((await call('provider',{stage:'review',provider:'gemini',model:'sample'})).saved)
  assert.equal((await app.command('factory.routing.current')).routing.stages.review.model,'sample')
  assert.equal(calls.length,0)
})

test('installation guide starts with the assistant and references only shipped MCP tools',async()=>{
  const {tools}=await import('../factory/assistant-actions.mjs')
  const source=readFileSync('skills/install-factory/SKILL.md','utf8')
  const desktop=source.split('## 1. Intake')[0]
  const names=[...desktop.matchAll(/`(factory_\w+)`/g)].map(match=>match[1])
  assert.equal(names[0],'factory_onboard')
  assert(names.includes('factory_select') && names.includes('factory_subscription'))
  for(const name of names)assert(tools.some(tool=>tool.name===name),name)
  assert.equal(source,readFileSync('.claude/skills/install-factory/SKILL.md','utf8'))
})

test('package, lockfile and bundled plugin advertise the same version',()=>{
  const version=JSON.parse(readFileSync('package.json')).version
  const lock=JSON.parse(readFileSync('package-lock.json'))
  assert.equal(lock.version,version)
  assert.equal(lock.packages[''].version,version)
  assert.equal(JSON.parse(readFileSync('plugins/engineer-factory/.claude-plugin/plugin.json')).version,version)
})

test('desktop upgrade instructions and package identity stay aligned',()=>{
  const read=path=>readFileSync(path,'utf8')
  const desktop=read('packaging/ubuntu/engineer-factory.desktop')
  const icon=desktop.match(/^Icon=([a-z-]+)$/m)?.[1]
  assert.equal(icon,'engineer-factory')
  assert.match(read('packaging/ubuntu/'+icon+'.svg'),/viewBox="0 0 128 128"/)
  const meta=read('packaging/ubuntu/io.github.ayrtonmsa.EngineerFactory.metainfo.xml')
  assert(meta.includes('<launchable type="desktop-id">engineer-factory.desktop</launchable>'))
  assert(meta.includes('<project_license>LicenseRef-'+JSON.parse(read('package.json')).license+'</project_license>'))
  for(const file of ['README.md','skills/install-factory/SKILL.md']){
    const guide=read(file)
    for(const term of ['App Center','GDebi','dpkg-query -W engineer-factory','SHA-256'])assert(guide.includes(term),file+' omits '+term)
  }
})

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
