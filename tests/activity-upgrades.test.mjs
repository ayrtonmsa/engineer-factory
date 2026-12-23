import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {writeFileSync,readFileSync} from 'node:fs'
import {makeSut} from './parity-fixture.mjs'
import {git,digest} from '../src/files.mjs'
import {configureWorktrees,pullWorkspaceChoice,openPullWorkspace} from '../src/project-worktrees.mjs'
import {mergePreview,validateResolution} from '../src/merge-conflicts.mjs'
import {recurringFindings} from '../src/workflows.mjs'
import {mobileDecisions,mobilePrompt,formTimeout} from '../factory/mobile-decisions.mjs'
import {focusedTestPaths} from '../src/focused-tests.mjs'

test('PR checkout attaches the original branch, reuses ownership and preserves dirty work',t=>{
  const {app,repository,project}=makeSut(t)
  const configured=configureWorktrees(app.store,{projectId:project.id,skillPath:'AGENTS.md'})
  const headSha=git(repository,['rev-parse','HEAD'])
  const headBranch='topic/mixed-case'
  git(repository,['branch',headBranch])
  git(repository,['branch','head'])
  git(repository,['branch','base'])
  const snapshot={headBranch,headSha,directory:repository}
  const preview=()=>pullWorkspaceChoice(app.store,configured,snapshot)
  const open=choice=>openPullWorkspace(app.store,configured,snapshot,choice,app.projects)
  assert.equal(preview().mode,'attach')
  const workspace=open(preview())
  const reuse=preview()
  assert.equal(reuse.mode,'reuse')
  assert.equal(open(reuse).id,workspace.id)
  writeFileSync(join(workspace.path,'local.txt'),'preserve')
  assert.throws(()=>open(reuse),/dirty/)
  assert.equal(readFileSync(join(workspace.path,'local.txt'),'utf8'),'preserve')
  assert.throws(()=>pullWorkspaceChoice(app.store,configured,{...snapshot,headSha:'0'.repeat(40)}),/differs/)
  assert.throws(()=>pullWorkspaceChoice(app.store,configured,{...snapshot,fork:true}),/Fork/)
})

test('merge preview binds conflict and clean paths without modifying the checkout',async t=>{
  const {app,repository,project}=makeSut(t)
  git(repository,['checkout','-b','other'])
  writeFileSync(join(repository,'file.txt'),'incoming\n')
  writeFileSync(join(repository,'clean.txt'),'clean\n')
  git(repository,['add','.'])
  git(repository,['commit','-m','incoming'])
  git(repository,['checkout','develop'])
  writeFileSync(join(repository,'file.txt'),'local\n')
  git(repository,['commit','-am','ours'])
  const args={projectId:project.id,profile:'feature',goal:'Reconcile',baseOrigin:'local',revision:'develop',mergeRevision:'other',workspaceBranch:'feature/DEMO-1'}
  const base=await app.command('task.base-preview',args)
  const merge=mergePreview(project,base.headSha,base.merge.theirs)
  assert.deepEqual(merge.conflicts,['file.txt'])
  assert.equal(merge.clean[0].content,'clean\n')
  assert.equal(git(repository,['status','--porcelain']),'')
  const changes=[{path:'clean.txt',after:'clean\n'},{path:'file.txt',after:'resolved'}]
  validateResolution(merge,[{changes}])
  changes[1].after=merge.inputs[0].content
  assert.throws(()=>validateResolution(merge,[{changes}]))
  git(repository,['branch','-f','other','develop'])
  await assert.rejects(app.command('task.create',{...args,baseChoiceDigest:base.digest}),/No merge conflict|changed/)
})

test('Codex tier is frozen at creation and PR feedback cannot use generic feature',async t=>{
  const {app,project,workspace}=makeSut(t)
  const args={projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Fixture'}
  await assert.rejects(app.command('task.create',{...args,goal:'Resolver comentários do PR #23'}),/pr-fix/)
  await app.command('settings.codex-speed',{serviceTier:'fast'})
  const fast=await app.command('task.create',args)
  assert.equal(fast.project.activityModel.serviceTier,'fast')
  const ordinary=await app.command('task.create',{...args,activityModel:{serviceTier:'default'}})
  assert.equal(ordinary.project.activityModel.serviceTier,'default')
  assert.equal(app.store.get('tasks',fast.id).project.activityModel.serviceTier,'fast')
})

test('approved deletion-only plan creates a pending proposal without a model',async t=>{
  const {app,task,calls}=makeSut(t)
  const plan={baseline:task.baseline,summary:'Remove obsolete fixture',paths:['file.txt'],details:{deletionPaths:['file.txt']},
    documentation:{openApi:{paths:[]},other:{paths:[]}},instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  task.status='awaiting_plan_approval'
  task.plan={...plan,digest:digest(plan)}
  app.store.put('tasks',task)
  const pending=await app.command('task.approve-plan',{id:task.id,digest:task.plan.digest,note:'Reviewed'})
  assert.equal(pending.status,'awaiting_changes_approval')
  assert.equal(calls.length,0)
  assert.equal(app.store.get('proposals',pending.proposalIds[0]).changes[0].after,null)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('persistent form grants reconnect without transferring a decision or enabling future projects',async()=>{
  let time=1,shown=0,reply=true
  const server={getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>{
    shown++
    return {action:'accept',content:{authorize:reply}}
  }}
  const preview={revision:digest('trust'),projects:[{id:'p'},{id:'other'}],trusted:['p']}
  const packet={client:'fixture',projectId:'p',details:{id:'task',operatorDigest:digest('task'),
    input:{taskId:'task',digest:digest('budget'),limits:{tokens:2000}},proposed:{tokens:2000}}}
  let forms=mobileDecisions(server,()=>time)
  const confirm=verify=>forms.confirm('Budget',packet,new AbortController().signal,x=>x,'factory_budget',verify)
  forms.sync('p',preview)
  assert.equal(await confirm(),true)
  assert.equal(shown,1)
  forms=mobileDecisions(server,()=>time)
  assert.equal(forms.status('p').enabled,false)
  forms.sync('p',preview)
  forms.sync('other',preview)
  assert.equal(forms.status('other').enabled,false)
  assert.equal(forms.status('p').persistent,true)
  time+=9*3600000
  reply=false
  await assert.rejects(confirm())
  assert.equal(shown,2)
  reply=true
  let checks=0
  await assert.rejects(confirm(()=>{
    if(++checks===2)forms.sync('p',{...preview,revision:digest('replacement')})
  }))
  assert.equal(shown,3)
  assert.equal(forms.status('p').enabled,true)
  assert.equal(await confirm(),true)
  assert.equal(shown,4)
  const incompatible=mobileDecisions({getClientCapabilities:()=>({})})
  incompatible.sync('p',preview)
  assert.equal(incompatible.status('p').enabled,false)
  assert.match(incompatible.status('p').next,/elicitation.form/)
  assert.throws(()=>incompatible.authorization('fixture','p'))
})

test('mobile activity routing excludes configuration and validates the final page again',async()=>{
  const details={id:'task',operatorDigest:digest('task'),baseline:digest('baseline'),
    input:{id:'task',digest:digest('baseline'),category:'unit',reference:'fixture-run'}}
  assert(mobilePrompt('factory_evidence',details))
  assert(!mobilePrompt('factory_evidence',{...details,input:{...details.input,digest:digest('stale')}}))
  for(const tool of ['factory_mobile','factory_select','factory_setup','factory_codex_speed','factory_register'])
    assert(!mobilePrompt(tool,details))
  assert(mobilePrompt('factory_decision',{id:'task',operatorDigest:digest('task'),status:'running'}))
  assert(mobilePrompt('factory_delegation',{request:{id:'task',planDigest:digest('plan')},plan:{digest:digest('plan')}}))
  assert(mobilePrompt('factory_verify',{id:'task',network:false,digest:digest('checks'),checks:[{}]}))
  assert(mobilePrompt('factory_review_batch',{projectId:'p',sources:['https://github.com/example/test/pull/1']}))
  let shown=0,checks=0
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>{
    shown++
    return {action:'accept',content:{next:true,authorize:true}}
  }})
  forms.set('p',true)
  await assert.rejects(forms.confirm('Evidence',{client:'fixture',projectId:'p',details:{...details,description:'x'.repeat(40000)}},
    new AbortController().signal,x=>x,'factory_evidence',()=>{if(++checks===3)throw Error('Access revoked')}))
  assert.equal(shown,1)
})

test('mobile evidence timeout requires a new preview and a second human response',async()=>{
  let time=0,shown=0
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>{
    if(++shown===1)time+=formTimeout
    return {action:'accept',content:{authorize:true}}
  }},()=>time)
  forms.set('p',true)
  const packet={client:'fixture',projectId:'p',details:{id:'task',operatorDigest:digest('task'),baseline:digest('base'),
    input:{id:'task',digest:digest('base'),reference:'fixture-run'}}}
  const confirm=()=>forms.confirm('Evidence',packet,new AbortController().signal,x=>x,'factory_evidence')
  await assert.rejects(confirm(),{name:'TimeoutError'})
  assert.equal(forms.status('p').reopen.tool,'factory_evidence')
  assert.equal(shown,1)
  assert.equal(await confirm(),true)
  assert.equal(shown,2)
  assert(!forms.status('p').reopen)
})

test('interactive approval is scoped, expires and rejects an unchecked confirmation',async()=>{
  let time=1,reply=true
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async()=>({action:'accept',content:{authorize:reply}})},()=>time)
  const confirm=()=>forms.confirm('Approve',{projectId:'demo',details:{operatorDigest:'bound',plan:{digest:'a12345678'}}},new AbortController().signal,x=>x)
  forms.set('other',true)
  await assert.rejects(confirm())
  forms.set('demo',true)
  assert.equal(await confirm(),true)
  reply=false
  await assert.rejects(confirm())
  time+=9*3600000
  await assert.rejects(confirm())
})

test('recurrence uses prior corrections and isolated test selection adds matching suites',t=>{
  const {task}=makeSut(t)
  task.findingDecisions=[{decision:'remediate',rootCauses:['a']}]
  assert.deepEqual(recurringFindings(task,[{severity:'required',rootCauseKey:'a'},{severity:'required',rootCauseKey:'b'}]),['a'])
  writeFileSync(join(task.cwd,'cart.test.js'),'test')
  git(task.cwd,['add','cart.test.js'])
  git(task.cwd,['commit','-m','Existing suite'])
  task.baseSha=git(task.cwd,['rev-parse','HEAD'])
  writeFileSync(join(task.cwd,'cart.js'),'changed')
  assert.ok(focusedTestPaths(task,{mode:'isolated',pathPattern:'test'}).includes('cart.test.js'))
})

test('MCP verification reuses only identical passing reports and supports a fresh run',async t=>{
  const {dispatch}=await import('../factory/assistant-actions.mjs')
  const {project,task}=makeSut(t)
  const input={id:task.id,projectId:project.id}
  const preview={...input,digest:'v1',checks:[{mode:'full'}]}
  const report={id:'report',preview:{...preview},taskId:task.id,results:[{mode:'full',status:'passed',exitCode:0}]}
  let approvals=0,runs=0
  const ctx={scope:()=>[project.id],ui:{tr:(_,en)=>en,confirm:()=>{approvals++;return true}},
    command:async name=>{
      if(name==='factory.activities')return [task]
      if(name==='verification.preview')return preview
      if(name==='verification.run')runs++
      return report
    }}
  assert.equal((await dispatch(ctx,'factory_verify',input)).reused,true)
  assert.equal(approvals,0)
  await dispatch(ctx,'factory_verify',{...input,force:true})
  preview.digest='v2'
  await dispatch(ctx,'factory_verify',input)
  assert.equal(approvals,2)
  assert.equal(runs,2)
})

test('automatic remediation holds a recurrent blocker before reserving another call',t=>{
  const {app,task,calls}=makeSut(t)
  const finding={id:'new',rootCauseKey:'same',title:'Retry',severity:'required',repairPaths:['file.txt'],recommendation:'Share the precondition'}
  Object.assign(task,{status:'awaiting_findings_decision',stage:'quality',autoConduct:true,delegateProposals:true,
    plan:{digest:'approved',approval:{digest:'approved'}},remediationRounds:1,
    findingDecisions:[{decision:'remediate',rootCauses:['same'],baseline:'earlier',ids:['old']}],
    results:[{stage:'quality',baseline:task.baseline,result:{findings:[finding]}}]})
  app.store.put('tasks',task)
  app.workflows.conduct(task)
  const held=app.store.get('tasks',task.id)
  assert.equal(held.automaticHoldContext.kind,'recurring_findings')
  assert.equal(held.automaticHoldContext.strategy[0].recommendation,finding.recommendation)
  assert.equal(held.remediationRounds,1)
  assert.equal(calls.length,0)
})

test('MCP blocks generic PR fixes before prompting and keeps normal feature goals available',async t=>{
  const {dispatch}=await import('../factory/assistant-actions.mjs')
  const {project}=makeSut(t)
  const ctx={scope:()=>[project.id],ui:{},command:()=>assert.fail('No service calls before intent validation')}
  for(const goal of ['Ajustar o PR 17','Resolve comments on the pull request','https://github.com/example/fixture/pull/11']){
    await assert.rejects(dispatch(ctx,'factory_create',{kind:'feature',projectId:project.id,goal,revision:'develop',workspaceBranch:'feature/DEMO-5'}),
      error=>error.code==='pr_fix_required')
  }
  const {looksLikePullFix}=await import('../src/pull-feedback.mjs')
  assert.equal(looksLikePullFix({goal:'Add a PR dashboard'}),false)
})

test('selected instruction references use the pinned source and never follow arbitrary links',async t=>{
  const {snapshot}=await import('../src/projects.mjs')
  const {mkdirSync}=await import('node:fs')
  const {repository,project}=makeSut(t)
  mkdirSync(join(repository,'.codex'),{recursive:true})
  writeFileSync(join(repository,'AGENTS.md'),'Read `.codex/rules.md`, `.codex/COMMANDS.md` and `.codex/private.md`.')
  for(const path of ['rules','COMMANDS','private'])writeFileSync(join(repository,'.codex',path+'.md'),'original')
  git(repository,['add','.'])
  git(repository,['commit','-m','Registered source'])
  const source={...project,instructionPaths:['AGENTS.md'],instructionsRoot:repository,instructionsRef:'HEAD',includeInstructionReferences:true}
  writeFileSync(join(repository,'.codex/rules.md'),'changed')
  const frozen=snapshot(source)
  assert.equal(frozen.files.length,3)
  assert.equal(frozen.files.find(f=>f.path==='.codex/rules.md').content,'original')
  assert.equal(snapshot({...source,includeInstructionReferences:false}).files.length,1)
  assert.notEqual(snapshot({...source,instructionsRef:null}).digest,frozen.digest)
})

test('planner form lists numbered questions, separates accepting draft from editing and caches only timed out drafts bound to the same preview',async()=>{
  let time=0,reply,seen=[]
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    seen.push(input)
    assert.equal(input.requestedSchema.properties.answer.default,'draft')
    assert.ok(input.requestedSchema.required.includes('answerSource'))
    assert.ok(input.requestedSchema.required.includes('answer'))
    return {action:'accept',content:reply}
  }},()=>time)
  forms.set('p',true)
  const selection={id:'task',projectId:'p'}
  const packet={projectId:'p',details:{id:'task',stage:'plan',status:'awaiting_answers',operatorDigest:digest('bound'),questions:['Qual ambiente?','Manter legado?'],text:'draft',preview:{selection,startDigest:digest(selection),blocked:[]}}}
  reply={authorize:true,answerSource:'Aceitar o rascunho fornecido',answer:'draft'}
  assert.deepEqual(await forms.confirm('Answer',packet,new AbortController().signal,x=>x,'factory_answer'),{answer:'draft'})
  assert.match(seen.at(-1).message,/Perguntas:\n1\. Qual ambiente\?\n2\. Manter legado\?/)
  assert.deepEqual(seen.at(-1).requestedSchema.properties.answerSource.enum,['Aceitar o rascunho fornecido','Usar a resposta editada'])
  reply={authorize:true,answerSource:'Usar a resposta editada',answer:'edited'}
  assert.deepEqual(await forms.confirm('Answer',packet,new AbortController().signal,x=>x,'factory_answer'),{answer:'edited'})
  reply={authorize:true,answerSource:'Accept the supplied draft',answer:'draft'}
  assert.deepEqual(await forms.confirm('Answer',packet,new AbortController().signal,(_,en)=>en,'factory_answer'),{answer:'draft'})
  assert.match(seen.at(-1).message,/Questions:\n1\. Qual ambiente\?\n2\. Manter legado\?/)
  assert.deepEqual(seen.at(-1).requestedSchema.properties.answerSource.enum,['Accept the supplied draft','Use the edited answer'])
  reply={authorize:true,answerSource:'Use the edited answer',answer:'edited'}
  assert.deepEqual(await forms.confirm('Answer',packet,new AbortController().signal,(_,en)=>en,'factory_answer'),{answer:'edited'})
  for(const bad of [
    {authorize:true,answerSource:'Aceitar o rascunho fornecido',answer:'edited'},
    {authorize:true,answerSource:'Usar a resposta editada',answer:'draft'},
    {authorize:true,answerSource:'Usar a resposta editada',answer:' draft '},
    {authorize:true,answer:'edited'},
  ]){
    reply=bad
    await assert.rejects(forms.confirm('Answer',packet,new AbortController().signal,x=>x,'factory_answer'))
  }
  await assert.rejects(forms.answer('p','a','draft',async()=>{throw new DOMException('expired','TimeoutError')}))
  assert.throws(()=>forms.recover('q','a'))
  assert.throws(()=>forms.recover('p','b'))
  assert.equal(forms.recover('p','a'),'draft')
  time+=16*60000
  assert.throws(()=>forms.recover('p','a'))
})

test('planner freezes nested policy references and ignores arbitrary Markdown outside trusted roots',async t=>{
  const {repository,project}=makeSut(t)
  const {snapshot}=await import('../src/projects.mjs')
  const {mkdirSync}=await import('node:fs')
  mkdirSync(join(repository,'.codex/policies'),{recursive:true})
  writeFileSync(join(repository,'AGENTS.md'),'@RTK.md and .codex/rules.md')
  writeFileSync(join(repository,'RTK.md'),'Read .codex/COMMANDS.md')
  writeFileSync(join(repository,'.codex/COMMANDS.md'),'@RTK.md')
  writeFileSync(join(repository,'.codex/rules.md'),'Use `.codex/policies/design.md` and .secrets/private.md')
  writeFileSync(join(repository,'.codex/policies/design.md'),'domain guidance')
  const frozen=snapshot({...project,includeInstructionReferences:true})
  assert.equal(frozen.files.length,5)
  assert(frozen.files.some(file=>file.content==='domain guidance'))
})

test('safe ESLint fixes survive a rejected sibling preview without touching disk',async t=>{
  const {task}=makeSut(t)
  const {assessActivityLint}=await import('../src/activity-lint.mjs')
  const paths=['one.ts','two.ts']
  for(const path of paths)writeFileSync(join(task.cwd,path),'bad\n')
  task.plan={paths,approval:{digest:'fixture'}}
  const checked=[]
  const result=await assessActivityLint(task,undefined,async(cwd,installation,names,signal,changes=[])=>{
    checked.push(changes.map(item=>item.path))
    return names.map(name=>{
      const fixed=changes.some(change=>change.path===name)
      const messages=!fixed?[{line:1,column:1,ruleId:'fixture',severity:2,message:'bad',fix:{range:[0,3],text:'good'}}]:
        name==='two.ts'?[{line:1,column:1,ruleId:'other',severity:2,message:'new issue'}]:[]
      return {filePath:join(cwd,name),messages,errorCount:messages.length,warningCount:0}
    })
  },{context:{installation:{status:'matched'}}})
  assert.deepEqual(result.changes,[{path:'one.ts',content:'good\n'}])
  assert.equal(result.evidence.preview.status,'partial_verified')
  assert.deepEqual(checked.at(-1),['one.ts'])
  for(const path of paths)assert.equal(readFileSync(join(task.cwd,path),'utf8'),'bad\n')
})

test('automatic small test-only PR route keeps review, protects high risk and retains Quality without tests',async()=>{
  const {scopedReviewStages}=await import('../factory/operator-actions.mjs')
  const {recommendStageRoute}=await import('../src/stage-routing.mjs')
  const na={status:'not_applicable'}
  const task={kind:'pr-fix',target:'workspace',profile:'feature',lintBeforeReview:true,
    stages:['plan','execute','simplify','documentation-check','quality','review','understanding'],
    plan:{paths:['lib.test.ts'],documentation:{openApi:na,other:na}}}
  task.recommendedStageRoute=recommendStageRoute(task,task.plan)
  assert.deepEqual(scopedReviewStages(task,'automatic'),['quality','review'])
  const withTests=pathPattern=>({...task,testBeforeReview:true,project:{testRecipes:{isolated:{pathPattern}}}})
  assert.deepEqual(scopedReviewStages(withTests('\\.test\\.ts$'),'automatic'),['review'])
  assert.deepEqual(scopedReviewStages(withTests('\\.spec\\.ts$'),'automatic'),['quality','review'])
  assert.equal(scopedReviewStages({...task,risk:'red'},'automatic'),undefined)
  assert.equal(scopedReviewStages(task,'manual'),undefined)
})

test('incremental scope accepts only signed prior test plans with identical acceptance criteria',async()=>{
  const {compatibleReviewedPlan}=await import('../src/workflows.mjs')
  const body={paths:['tests/a.ts'],details:{acceptanceCriteria:['same scope']},summary:'first'}
  const prior={...body,digest:digest(body),approval:{digest:digest(body)}}
  const task={kind:'pr-fix',plan:{...body,summary:'revised'}}
  assert(compatibleReviewedPlan(task,prior))
  assert(!compatibleReviewedPlan(task,{...prior,summary:'altered'}))
  task.plan.details={acceptanceCriteria:['different']}
  assert(!compatibleReviewedPlan(task,prior))
})

test('real focused runner discovers the touched synthetic test and executes offline',async t=>{
  const {app,task,project}=makeSut(t)
  const {previewFocusedTests,runFocusedTests}=await import('../src/focused-tests.mjs')
  writeFileSync(join(task.cwd,'sample.test.mjs'),"import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('synthetic sum',()=>assert.equal(1+1,2))\n")
  const configured=await app.command('project.test-recipes',{id:project.id,
    isolated:{command:process.execPath,args:['--test','{paths}'],pathPattern:'[.]test[.]mjs$'}})
  const input={...task,project:configured}
  const preview=previewFocusedTests(input)
  assert.deepEqual(preview.paths,['sample.test.mjs'])
  const result=await runFocusedTests(input,{mode:'isolated',digest:preview.digest,runTriage:false})
  assert.equal(result.status,'passed',JSON.stringify(result).slice(0,500))
})

test('automatic read consent is exact, session-local, revocable and expires',async()=>{
  const {automaticReads}=await import('../factory/operator-actions.mjs')
  let time=100
  const reads=automaticReads(()=>time)
  const url='https://github.com/org/repo/pull/1'
  reads.allow('p','Org/Repo')
  assert(reads.allows('p',url))
  assert(!automaticReads().allows('p',url))
  assert(!reads.allows('q',url))
  assert(!reads.allows('p',url+'?other'))
  assert(!reads.allows('p',url.replace('repo','other')))
  reads.revoke('p')
  assert(!reads.allows('p',url))
  reads.allow('p','Org/Repo')
  time+=8*3600000
  assert(!reads.allows('p',url))
})

test('trusted mobile workspace and start decisions bind to the exact project and displayed packet',async()=>{
  let change
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async(input,options)=>{
    assert(options.timeout>895000 && options.timeout<=900000)
    assert.deepEqual(input.requestedSchema.required,['authorize'])
    assert.equal(input.requestedSchema.properties.authorize.type,'boolean')
    assert(!Object.hasOwn(input.requestedSchema.properties.authorize,'default'))
    change?.()
    return {action:'accept',content:{authorize:true}}
  }})
  forms.set('p',true)
  const confirm=(details,tool)=>forms.confirm('Confirm',{projectId:'p',details},new AbortController().signal,x=>x,tool)
  const workspace={base:{digest:digest('base')},goal:'fixture',limits:{}}
  assert.equal(await confirm(workspace,'factory_create'),true)
  change=()=>{workspace.goal='changed'}
  await assert.rejects(confirm(workspace,'factory_create'))
  change=null
  await assert.rejects(confirm(workspace,'factory_resume'))
  const selection={projectId:'p',id:'fixture'}
  const start={selection,notice:'Start',blocked:[],startDigest:digest(selection)}
  assert.equal(await confirm(start,'factory_resume'),true)
  assert(mobilePrompt('factory_decision',start))
  assert(!mobilePrompt('factory_delegation',start))
  assert.equal(await confirm(start,'factory_decision'),true)
  start.selection.id='changed'
  await assert.rejects(confirm(start,'factory_resume'))
  start.selection.projectId='other'
  start.startDigest=digest(start.selection)
  await assert.rejects(confirm(start,'factory_create'))
})

test('inherited automatic PR reads honor an explicit manual override',async()=>{
  const {operatorActions,automaticReads}=await import('../factory/operator-actions.mjs')
  const reads=automaticReads()
  reads.allow('p','example/demo')
  const actions=operatorActions(async name=>{
    if(name==='project.operator-catalog')return {missing:[]}
    if(name==='factory.setup-status')return {conduct:'automatic'}
    if(name==='source.import')return {items:[],errors:[{reason:'network_unavailable'}]}
    assert.fail(name)
  },{reads,tr:x=>x,confirm:async()=>false,info:()=>{}})
  const create=conduct=>actions.create('p','pr-fix',{goal:'fixture',selection:{provider:'codex'},url:'https://github.com/example/demo/pull/2',conduct})
  assert.equal((await create()).status,'import_failed')
  assert.equal(await create('manual'),undefined)
})

test('expired forms require a new preview and explicit consent, never a saved approval',async()=>{
  let time=1,reply
  const messages=[]
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    messages.push(input.message)
    return reply()
  }},()=>time)
  const packet={client:'client',projectId:'p',details:{id:'activity',status:'awaiting_plan_approval',
    operatorDigest:'state',plan:{digest:digest('plan'),summary:'Review the complete plan'}}}
  const decide=()=>forms.confirm('Approve',packet,new AbortController().signal,x=>x,'factory_decision')
  forms.set('p',true)
  const yes={action:'accept',content:{authorize:'Confirmar'}}
  for(const response of [{action:'decline',content:yes.content},{action:'cancel'}, {action:'accept',content:{}},
      {action:'accept',content:{authorize:'true'}},{action:'accept',content:{digest:'12345678'}}]){
    reply=()=>response
    await assert.rejects(decide())
    assert(!forms.status('p').reopen)
  }
  reply=()=>{time+=formTimeout;return yes}
  await assert.rejects(decide(),{name:'TimeoutError'})
  assert.equal(forms.status('p').reopen.tool,'factory_decision')
  assert(!forms.status('other').reopen)
  reply=()=>yes
  assert(await decide())
  assert.match(messages.at(-1),/Nova confirmação/)
  assert.match(messages.at(-1),/Review the complete plan/)
  assert(!forms.status('p').reopen)
  reply=()=>{throw new DOMException('Timeout','TimeoutError')}
  await assert.rejects(decide())
  packet.details.plan.summary='Different plan'
  packet.details.plan.digest=digest('other')
  reply=()=>({action:'decline'})
  await assert.rejects(decide())
  assert.doesNotMatch(messages.at(-1),/Nova confirmação/)
  reply=()=>{forms.set('p',false);forms.set('p',true);return yes}
  await assert.rejects(decide())
})

test('SDK form transport presents the decision without a digest field and preserves the complete plan',async t=>{
  const {Client}=await import('@modelcontextprotocol/sdk/client/index.js')
  const {Server}=await import('@modelcontextprotocol/sdk/server/index.js')
  const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js')
  const {ElicitRequestSchema}=await import('@modelcontextprotocol/sdk/types.js')
  const [a,b]=InMemoryTransport.createLinkedPair()
  const client=new Client({name:'fixture',version:'1'},{capabilities:{elicitation:{form:{}}}})
  const server=new Server({name:'fixture',version:'1'},{capabilities:{}})
  t.after(async()=>{await client.close();await server.close()})
  const plan={summary:'Generic test plan',paths:['lib/sample.js'],digest:digest('sample')}
  client.setRequestHandler(ElicitRequestSchema,request=>{
    const {message,requestedSchema}=request.params
    assert.deepEqual(Object.keys(requestedSchema.properties),['authorize','note'])
    assert.match(message,/Project · "Fixture"/)
    assert.match(message,/15 minute/)
    assert(message.includes(JSON.stringify(plan.paths[0])))
    assert(message.includes(plan.digest))
    assert.deepEqual(requestedSchema.properties.authorize.enum,['Cancel','Confirm'])
    return {action:'accept',content:{authorize:'Confirm'}}
  })
  await server.connect(b)
  await client.connect(a)
  const forms=mobileDecisions(server)
  forms.set('project',true)
  const packet={projectId:'project',client:'test',projectName:'Fixture',
    details:{id:'task',operatorDigest:digest('task'),status:'awaiting_plan_approval',plan}}
  assert.ok((await forms.confirm('Review',packet,new AbortController().signal,(pt,en)=>en,'factory_decision')).note)
})

test('long forms share one deadline and reading a page cannot approve a plan',async()=>{
  const packet={projectId:'fixture',details:{status:'awaiting_plan_approval',operatorDigest:digest('state'),plan:{digest:digest('plan'),summary:'📄'.repeat(9500)+' END'}}}
  let time=0,accept=false
  const pages=[]
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async(input,options)=>{
    pages.push(input.message)
    assert(Buffer.byteLength(input.message)<=32000)
    assert(!input.message.includes('\ufffd'))
    if(input.requestedSchema.properties.next){
      assert(!input.requestedSchema.properties.authorize)
      time+=15000
      return {action:'accept',content:{next:true}}
    }
    assert.equal(options.timeout,formTimeout-15000)
    return {action:'accept',content:accept?{authorize:'Confirmar'}:{next:true}}
  }},()=>time)
  forms.set('fixture',true)
  const confirm=()=>forms.confirm('Approve',packet,new AbortController().signal,x=>x,'factory_decision')
  await assert.rejects(confirm())
  assert.equal(pages.length,2)
  assert.match(pages[1],/ END/)
  accept=true
  assert(await confirm())
  packet.details.plan.summary='X'.repeat(96001)
  await assert.rejects(confirm())
  assert.equal(pages.length,4)
})

test('multi-file proposal review lists affected paths, includes both versions and requires the final decision',async()=>{
  const messages=[]
  const forms=mobileDecisions({getClientCapabilities:()=>({elicitation:{form:{}}}),elicitInput:async input=>{
    messages.push(input.message)
    return input.requestedSchema.properties.next?{action:'accept',content:{next:true}}:{action:'decline'}
  }})
  forms.set('p',true)
  const proposal={digest:digest('proposal'),changes:[
    {path:'fixture.txt',before:'old version'+'a'.repeat(75000),after:'b'.repeat(75000)+'new version'},
    {path:'removed.txt',before:'obsolete',after:null}]}
  const packet={client:'fixture',projectId:'p',details:{operatorDigest:'bound',status:'awaiting_changes_approval',proposal}}
  const confirm=()=>forms.confirm('Review',packet,new AbortController().signal,x=>x,'factory_decision')
  await assert.rejects(confirm())
  assert.match(messages[0],/removed.txt/)
  assert.match(messages[0],/old version/)
  assert.match(messages.at(-1),/new version/)
  const count=messages.length
  proposal.changes[0].after='x'.repeat(256000)
  await assert.rejects(confirm())
  assert.equal(messages.length,count)
})
