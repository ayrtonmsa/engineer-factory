import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { application } from '../src/application.mjs'
import { digest, git } from '../src/files.mjs'
import { makeSut } from './parity-fixture.mjs'

const impact = { status:'not_applicable', reason:'No contract change', paths:[], targets:[], evidence:['file.txt'] }
const output = (extra={}) => ({ summary:'Synthetic review fixture', paths:['file.txt'], proposals:[], questions:[],
  findings:[], validationGaps:[], documentation:{ openApi:impact, other:impact }, ...extra })
const change = (content, path='file.txt') => output({ paths:[path], proposals:[{ title:'Update fixture', reason:'Scoped correction', cause:'Fixture',
  evidence:['file.txt:1'], changes:[{ path, content }] }] })
const privateText = 'PRIVATE_FIXTURE_SENTINEL'
const finding = { rootCauseKey:'fixture-regression', title:privateText, severity:'required',
  remediationSkill:'repo-execute', location:'file.txt:1', reason:'The fixture misses a boundary case.',
  reproduction:'Static fixture', recommendation:'Cover both sides of the boundary.', prComment:privateText,
  repairPaths:['file.txt'], evidence:['file.txt:1','AGENTS.md:1'] }
const optional = { ...finding, rootCauseKey:'optional-suggestion', severity:'optional', disposition:'optional' }
const explain = output({ understanding:{ objective:'Fixture', changes:'Changed file.txt', decisions:'Scoped',
  flow:'Local', troubleshooting:'Compare file.txt', validation:'Static', risks:'Fixture only', questions:'None' } })
const empty = () => [output(), change('ready'), output(), output(), output(), output(), explain]
const repeated = () => [
  output(), change('missing boundary'), output(), output(), output({findings:[finding,finding,optional]}),
  change('first correction'), output(), output(), output(), output({findings:[finding,optional]}),
  change('final correction'), output(), output(), output(), output(), explain,
]

function prepareRepo(sut) {
  writeFileSync(join(sut.repository,'AGENTS.md'),'Check file.txt at its boundary.\n')
  for (const skill of ['repo-execute','repo-simplify','repo-delivery-understanding']) {
    const path = join(sut.repository,'.codex','skills',skill)
    mkdirSync(path,{recursive:true})
    writeFileSync(join(path,'SKILL.md'),'Synthetic '+skill)
  }
  git(sut.repository,['add','.'])
  git(sut.repository,['commit','-m','Fixture guidance'])
  return sut.app.projects.save({...sut.project,instructionPaths:['AGENTS.md','.codex/skills']})
}

async function wait(app,id,status) {
  for (let attempt=0;attempt<400;attempt++) {
    const state=app.store.get('tasks',id)
    if (!app.workflows.active.has(id) && !['running','queued'].includes(state.status)) {
      assert.equal(state.status,status,state.error || state.automaticHold)
      return state
    }
    await delay(10)
  }
  assert.fail('Fixture workflow did not settle.')
}

async function start(sut, project, maxRemediationRounds=2) {
  const {app}=sut
  const task=await app.command('task.create',{projectId:project.id,profile:'feature',createWorkspace:true,
    revision:'develop',goal:'Exercise the fixture boundary',lintBeforeReview:false,splitPolicy:false,limits:{maxAttempts:22,maxRemediationRounds}})
  await app.command('task.start',{id:task.id})
  const planned=await wait(app,task.id,'awaiting_plan_approval')
  await app.command('task.approve-plan',{id:task.id,digest:planned.plan.digest,note:'Fixture plan'})
  return wait(app,task.id,'awaiting_changes_approval')
}

async function decision(sut,task,decision='approve') {
  const proposal=sut.app.store.get('proposals',task.proposalIds.at(-1))
  await sut.app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision,note:'Fixture decision'})
}

async function completeRepeated(sut,project,dismissedCause,stages=['quality','review']) {
  const task=await start(sut,project,stages.length)
  const input={projectId:project.id,id:task.id}
  assert.equal((await sut.app.command('task.prevention-report',input)).report,null)
  await decision(sut,task)
  for (const stage of stages) {
    const held=await wait(sut.app,task.id,'awaiting_findings_decision')
    assert.equal(held.stage,stage)
    assert.equal((await sut.app.command('task.prevention-report',input)).report,null)
    const findings=held.results.at(-1).result.findings
    const dismissed=findings.filter(item=>item.rootCauseKey===dismissedCause).map(item=>item.id)
    if(dismissed.length) await sut.app.command('findings.select',{taskId:task.id,ids:dismissed,decision:'false_positive',note:'Fixture evidence disproves this finding'})
    const ids=[...new Set(findings.filter(item=>item.severity==='required' && !dismissed.includes(item.id)).map(item=>item.id))]
    await sut.app.command('findings.select',{taskId:task.id,ids,decision:'remediate',note:privateText})
    await decision(sut,await wait(sut.app,task.id,'awaiting_changes_approval'))
  }
  return wait(sut.app,task.id,'ready_for_manual_review')
}

for (const categories of [['A','B'],['A','A','B']]) {
  test('retains every reviewed occurrence of a conflicting cause: '+categories.join(', '),async t=>{
    const responses=repeated()
    const variant=category=>({...finding,category})
    const stages=['quality','review']
    responses[4]=output({findings:[variant(categories[0]),variant(categories[0])]})
    responses[9]=output({findings:[variant(categories[1])]})
    if(categories.length===3){
      stages.push('quality')
      responses[13]=output({findings:[variant(categories[2])]})
      responses.splice(14,0,change('third correction'),output(),output(),output())
    }
    const sut=makeSut(t,responses)
    const project=prepareRepo(sut)
    const task=await completeRepeated(sut,project,undefined,stages)
    const input={projectId:project.id,id:task.id}
    const {report}=await sut.app.command('task.prevention-report',input)
    assert.equal(report.recurrenceCount,1)
    const [cause]=report.causes
    assert.equal(cause.count,categories.length)
    assert.equal(cause.omittedOccurrences,0)
    assert.equal(cause.conflict,true)
    assert.deepEqual(cause.occurrences.map(row=>row.stage),stages)
    assert.deepEqual(cause.occurrences.map(row=>row.round),categories.map((_,index)=>index))
    assert.deepEqual(cause.occurrences.map(row=>row.disposition),categories.map(()=>'remediate'))
    const indexes=cause.occurrences.map(row=>row.resultIndex)
    assert.equal(new Set(indexes).size,categories.length)
    assert.deepEqual(indexes.map(index=>task.results[index].result.findings[0].category),categories)
    assert.ok(cause.recommendations.every(item=>!item.selectable))
    await assert.rejects(sut.app.command('task.prevention-followup-preview',{...input,
      recommendationIds:[cause.recommendations[0].id]}),/unavailable or has not been triaged/)
  })
}

test('records all reviewed rounds once, redacts text, and keeps handoff evidence across restart',async t=>{
  const sut=makeSut(t,[...repeated(),...empty()])
  const project=prepareRepo(sut)
  const first=await completeRepeated(sut,project)
  const second=await start(sut,project)
  await decision(sut,second)
  const completedSecond=await wait(sut.app,second.id,'ready_for_manual_review')
  const input={projectId:project.id,id:first.id}
  const read=app=>app.command('task.prevention-report',input)
  const before=await read(sut.app)
  const cause=before.report.causes.find(cause=>cause.recommendations.some(item=>item.selectable))
  assert.equal(cause.count,2)
  assert.equal(cause.classification,'documented')
  assert.deepEqual(cause.occurrences.map(item=>[item.stage,item.round,item.disposition]),[
    ['quality',0,'remediate'],['review',1,'remediate'],
  ])
  assert.notEqual(cause.occurrences[0].baseline,cause.occurrences[1].baseline)
  const other=before.report.causes.find(item=>item.id!==cause.id)
  assert.equal(other.count,2)
  assert.ok(other.recommendations.every(item=>!item.selectable))
  assert.doesNotMatch(JSON.stringify(before),new RegExp(privateText))
  assert.equal(first.prevention.digest,before.report.digest)
  assert.equal((await sut.app.command('task.prevention-report',{projectId:project.id,id:second.id})).report.recurrenceCount,0)
  const discover=await sut.app.command('task.prevention-list',{projectId:project.id})
  assert.deepEqual(new Set(discover.activities.map(item=>item.id)),new Set([first.id,second.id]))
  const snapshot=await sut.app.command('task.inspect',{id:first.id})
  const calls=sut.calls.length
  assert.equal(calls,repeated().length+empty().length)
  const events=app=>app.store.events(first.id).filter(event=>event.type==='review_prevention_recorded')
  assert.equal(events(sut.app).length,1)
  const root=sut.app.store.root
  const secondJournal=sut.app.store.events(second.id)
  const secondRecord=sut.app.store.path('tasks',second.id)
  await sut.app.close()
  unlinkSync(secondRecord)
  const restarted=application({root,origin:'http://127.0.0.1:4338',model:sut.app.workflows.model})
  t.after(()=>restarted.close())
  const restoreInput={projectId:project.id,id:second.id}
  assert.deepEqual(await restarted.command('project.missing-activities',{projectId:project.id}),[second.id])
  const preview=await restarted.command('task.restore-preview',restoreInput)
  assert.equal(preview.checkpointDigest,digest(completedSecond))
  assert.equal(secondJournal.at(-2).type,'review_prevention_recorded')
  await assert.rejects(restarted.command('task.restore-apply',{...restoreInput,digest:'stale',confirm:true}),/exact recovery/)
  const restored=await restarted.command('task.restore-apply',{...restoreInput,digest:preview.digest,confirm:true})
  assert.equal(restored.restored,true)
  assert.deepEqual(restarted.store.get('tasks',second.id),completedSecond)
  assert.deepEqual(restarted.store.events(second.id),secondJournal)
  assert.equal((await restarted.command('task.prevention-report',restoreInput)).report.digest,completedSecond.prevention.digest)
  assert.deepEqual(await read(restarted),before)
  assert.deepEqual(await read(restarted),before)
  assert.equal(events(restarted).length,1)
  const historical=restarted.store.get('tasks',second.id)
  delete historical.preventionProtocol
  delete historical.prevention
  for(const record of historical.results)delete record.prevention
  restarted.store.put('tasks',historical)
  const legacy=await restarted.command('task.prevention-report',{projectId:project.id,id:second.id})
  assert.equal(legacy.report.history,'verified_historical_transitions')
  assert.equal(legacy.report.recurrenceCount,0)
  const after=await restarted.command('task.inspect',{id:first.id})
  assert.deepEqual(after.reviewStatus,snapshot.reviewStatus)
  assert.equal(after.task.status,'ready_for_manual_review')
  assert.equal(sut.calls.length,calls)
})

test('historical branch guidance binds exact destination, stale confirmations, scope and draft identity',async t=>{
  const responses=repeated()
  const sut=makeSut(t,responses)
  let project=prepareRepo(sut)
  const {app,repository}=sut
  const task=await completeRepeated(sut,project)
  const branch='instructions'
  git(repository,['switch','-c',branch])
  writeFileSync(join(repository,'AGENTS.md'),'Check file.txt at its boundary.\nBranch-only guidance.\n')
  git(repository,['add','AGENTS.md'])
  git(repository,['commit','-m','Branch instructions'])
  const revision=git(repository,['rev-parse','HEAD'])
  git(repository,['switch','develop'])
  project=app.projects.save({...project,instructionsRef:branch})
  const input={projectId:project.id,id:task.id}
  const report=(await app.command('task.prevention-report',input)).report
  const cause=report.causes.find(cause=>cause.recommendations.some(item=>item.selectable))
  const recommendationIds=[cause.recommendations.find(item=>item.kind==='documentation').id]
  const select={...input,recommendationIds}
  const preview=()=>app.command('task.prevention-followup-preview',select)
  const confirm=digest=>app.command('task.prevention-followup-prepare',{...select,digest,confirm:true,note:'Use reviewed instruction branch'})
  const first=await preview()
  assert.equal(first.base.instructionRef,branch)
  assert.equal(first.base.revision,revision)
  assert.deepEqual(first.paths,['AGENTS.md'])
  assert.ok(first.base.conflicts.length)
  const other=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md'],name:'Other fixture'})
  await assert.rejects(app.command('task.prevention-report',{...input,projectId:other.id}),/in this project/)
  await assert.rejects(app.command('task.prevention-followup-preview',{...select,note:'unexpected'}),/Invalid prevention request/)
  git(repository,['branch','-f',branch,'develop'])
  await assert.rejects(confirm(first.digest),/current prevention preview/)
  git(repository,['branch','-f',branch,revision])
  app.projects.save({...project,skills:{...project.skills,execute:'repo-missing'}})
  await assert.rejects(preview(),/Required prevention draft skill is missing/)
  app.projects.save(project)
  const packet=await preview()
  const calls=sut.calls.length
  const [created,reused]=await Promise.all([confirm(packet.digest),confirm(packet.digest)])
  assert.deepEqual(created,reused)
  assert.equal(sut.calls.length,calls)
  const draft=app.store.get('tasks',created.id)
  const frozen=app.store.get('snapshots',draft.snapshotId)
  assert.equal(draft.status,'draft')
  assert.equal(draft.plan,null)
  assert.equal(draft.baseSha,revision)
  assert.equal(frozen.ref,branch)
  assert.equal(frozen.revision,revision)
  assert.match(readFileSync(join(draft.cwd,'AGENTS.md'),'utf8'),/Branch-only guidance/)
  assert.doesNotMatch(readFileSync(join(repository,'AGENTS.md'),'utf8'),/Branch-only guidance/)
  assert.equal(draft.preventionFollowup.sourceId,task.id)
  assert.equal(draft.parentTaskId,null)
  assert.equal(draft.source,null)
  assert.equal(Boolean(draft.autoConduct || draft.delegateProposals || draft.lintBeforeReview || draft.testBeforeReview),false)
  assert.equal((await app.command('task.prevention-report',{projectId:project.id,id:draft.id})).report,null)
  assert.equal((await app.command('task.inspect',{id:task.id})).task.status,'ready_for_manual_review')
  await assert.rejects(app.command('task.scope-preview',{taskId:draft.id}),/prevention destinations/)
  const validation={...input,recommendationIds:[cause.recommendations.find(item=>item.kind==='validation').id]}
  await assert.rejects(app.command('task.prevention-followup-preview',{...validation,destinationPaths:{validation:'.git/config'}}),/Protected file/)
  const script=await app.command('task.prevention-followup-preview',validation)
  assert.deepEqual(script.paths,['scripts/validate-review-prevention.mjs'])
  assert.equal(script.base.revision,git(repository,['rev-parse','develop']))
  assert.notEqual(script.base.revision,revision)
  await app.command('project.test-recipes',{id:project.id,isolated:{command:'node',args:script.paths}})
  const updated=await app.command('task.prevention-followup-preview',validation)
  await assert.rejects(app.command('task.prevention-followup-prepare',{...validation,digest:script.digest,confirm:true,note:'Stale recipes'}),/current prevention preview/)
  const validationDraft=await app.command('task.prevention-followup-prepare',{...validation,digest:updated.digest,confirm:true,note:'Prepare validation source'})
  responses.push(output({paths:script.paths}))
  await app.command('task.start',{id:validationDraft.id})
  const scriptPlan=await wait(app,validationDraft.id,'awaiting_plan_approval')
  assert.equal(Boolean(scriptPlan.testBeforeReview || scriptPlan.workspaceValidation),false)
  await assert.rejects(app.command('task.approve-plan',{id:scriptPlan.id,digest:scriptPlan.plan.digest,note:'Enable automatic run',testBeforeReview:true}),/disabled automatic checks/)
  responses.push(output())
  await app.command('task.start',{id:draft.id})
  const outOfScope=await wait(app,draft.id,'failed')
  assert.match(outOfScope.error,/exact prevention destinations/)
  assert.deepEqual(outOfScope.proposalIds,[])
  writeFileSync(join(task.cwd,'file.txt'),'Stale source')
  await assert.rejects(confirm(packet.digest),/source workspace changed/)
})

test('prevention drafts bind effective feature limits and reject obsolete confirmations before allocation',async t=>{
  const sut=makeSut(t,repeated())
  const project=prepareRepo(sut)
  const {app}=sut
  const task=await completeRepeated(sut,project)
  const input={projectId:project.id,id:task.id}
  const {report}=await app.command('task.prevention-report',input)
  const recommendation=report.causes.flatMap(cause=>cause.recommendations).find(item=>item.kind==='documentation' && item.selectable)
  const selection={...input,recommendationIds:[recommendation.id]}
  const preview=()=>app.command('task.prevention-followup-preview',selection)
  const confirm=digest=>app.command('task.prevention-followup-prepare',{...selection,digest,confirm:true,note:'Confirm feature limits'})
  const saveDefaults=async defaults=>{
    const {digest}=await app.command('settings.activity-preview',defaults)
    await app.command('settings.activity-apply',{...defaults,digest,confirm:true})
  }

  await saveDefaults({profile:'feature',limits:{tokens:2000000,maxAttempts:21,maxRemediationRounds:1}})
  await saveDefaults({projectId:project.id,limits:{tokens:3000000,maxCallsPerProvider:5}})
  await saveDefaults({projectId:project.id,profile:'feature',limits:{tokens:'unlimited',maxRemediationRounds:2}})
  const first=await preview()
  const expected={tokens:'unlimited',tokenBasis:'uncached_output',tokenPolicy:'pause_before_call',autoRepair:false,
    maxAttempts:21,maxCallsPerProvider:5,maxRemediationRounds:2}
  assert.deepEqual(first.limits,expected)

  await saveDefaults({profile:'feature',limits:{tokens:4000000,maxAttempts:21,maxRemediationRounds:1}})
  assert.equal((await preview()).digest,first.digest)
  await saveDefaults({projectId:project.id,limits:{tokens:3000000,maxCallsPerProvider:6}})
  const current=await preview()
  assert.notEqual(current.digest,first.digest)
  assert.deepEqual(current.limits,{...expected,maxCallsPerProvider:6})

  const recordIds=collection=>app.store.list(collection).map(row=>row.id).sort()
  const before={tasks:recordIds('tasks'),workspaces:recordIds('workspaces')}
  const calls=sut.calls.length
  await assert.rejects(confirm(first.digest),/current prevention preview/)
  assert.deepEqual(recordIds('tasks'),before.tasks)
  assert.deepEqual(recordIds('workspaces'),before.workspaces)

  const created=await confirm(current.digest)
  const draft=app.store.get('tasks',created.id)
  assert.equal(draft.status,'draft')
  assert.equal(draft.attempts,0)
  assert.notEqual(draft.workspaceId,task.workspaceId)
  assert.deepEqual(draft.limits,{...current.limits,minutes:45})
  assert.deepEqual(await confirm(current.digest),created)
  assert.deepEqual(recordIds('tasks'),[...before.tasks,draft.id].sort())
  assert.deepEqual(recordIds('workspaces'),[...before.workspaces,draft.workspaceId].sort())
  assert.equal(sut.calls.length,calls)
})

test('a rejected proposal leaves prevention ineligible',async t=>{
  const sut=makeSut(t,[output(),change('rejected')])
  const project=prepareRepo(sut)
  const task=await start(sut,project)
  await decision(sut,task,'reject')
  const stopped=await wait(sut.app,task.id,'revision_required')
  assert.equal(stopped.prevention,undefined)
  assert.equal((await sut.app.command('task.prevention-report',{projectId:project.id,id:task.id})).report,null)
  assert.equal(sut.calls.length,2)
})

test('external coverage gaps preserve prevention eligibility only with review evidence',async t=>{
  for (const hasEvidence of [true,false]) {
    await t.test(hasEvidence ? 'coverage with evidence' : 'coverage without evidence',async t=>{
      const sut=makeSut(t,empty())
      const project=prepareRepo(sut)
      const {app}=sut
      const gap='External test execution is pending.'
      const model=app.workflows.model
      const run=model.run.bind(model)
      model.run=async input=>{
        const outcome=await run(input)
        const assessment=outcome.result.reviewAssessment
        if (assessment) {
          outcome.result.validationGaps=[gap]
          assessment.coverage=assessment.coverage.map(row=>({
            ...row,evidence:hasEvidence ? row.evidence : [],gaps:[gap],
          }))
        }
        return outcome
      }
      const task=await start(sut,project)
      await decision(sut,task)
      const finished=await wait(app,task.id,'ready_for_manual_review')
      const {reviewStatus}=await app.command('task.inspect',{id:task.id})
      assert.equal(reviewStatus.verdict,'approved_with_conditions')
      assert.equal(reviewStatus.objectiveGate,'pass')
      assert.deepEqual(reviewStatus.remainingChecks,[])
      assert.ok(reviewStatus.conditions.some(item=>item.text===gap))
      const coverage=finished.results.findLast(item=>item.stage==='review').result.reviewAssessment.coverage
      const row=coverage.find(item=>item.path==='file.txt')
      assert.deepEqual(row.gaps,[gap])
      assert.deepEqual(row.evidence,hasEvidence ? ['file.txt'] : [])
      const result=await app.command('task.prevention-report',{projectId:project.id,id:task.id})
      const {activities}=await app.command('task.prevention-list',{projectId:project.id})
      if (hasEvidence) {
        assert.equal(result.report.baseline,finished.finalDigest)
        assert.equal(result.report.digest,finished.prevention.digest)
        assert.deepEqual(activities,[{id:task.id,...finished.prevention}])
      } else {
        assert.equal(result.report,null)
        assert.equal(result.reason,'completion_unverified')
        assert.deepEqual(activities,[])
      }
    })
  }
})

test('post-handoff remediation hides the old summary and records the new reviewed baseline once',async t=>{
  const firstRun=empty()
  firstRun[4]=output({findings:[optional]})
  const sut=makeSut(t,[...firstRun,change('corrected after handoff'),output(),output(),
    output({findings:[optional]}),output(),explain])
  const project=prepareRepo(sut)
  const {app}=sut
  const task=await start(sut,project)
  const input={projectId:project.id,id:task.id}
  await decision(sut,task)
  const first=await wait(app,task.id,'ready_for_manual_review')
  const overviewTask=async()=>(await app.command('overview',{})).tasks.find(row=>row.id===task.id)
  assert.equal(first.prevention.baseline,first.finalDigest)
  assert.equal(first.prevention.recurrenceCount,0)
  assert.deepEqual((await overviewTask()).prevention,first.prevention)
  await app.command('validation.failure',{taskId:task.id,digest:first.finalDigest,reference:'fixture-ci-1',
    failures:[{title:'Fixture check failed',recommendation:'Correct the fixture boundary',paths:['file.txt']}]})
  const held=await wait(app,task.id,'awaiting_findings_decision')
  assert.equal(held.stage,'done')
  assert.equal((await overviewTask()).prevention,null)
  for(const command of ['task.report','task.inspect']){
    const view=await app.command(command,{id:task.id})
    assert.equal((command==='task.inspect' ? view.task : view).prevention,null)
  }
  assert.equal((await app.command('task.prevention-report',input)).report,null)
  assert.deepEqual((await app.command('task.prevention-list',input)).activities,[])
  await app.command('task.findings',{id:task.id,decision:'remediate',note:'Apply the fixture correction'})
  const correction=await wait(app,task.id,'awaiting_changes_approval')
  assert.equal((await app.command('task.report',{id:task.id})).prevention,null)
  await decision(sut,correction)
  const final=await wait(app,task.id,'ready_for_manual_review')
  const {report}=await app.command('task.prevention-report',input)
  assert.notEqual(final.finalDigest,first.finalDigest)
  assert.equal(report.baseline,final.finalDigest)
  assert.equal(report.digest,final.prevention.digest)
  assert.equal(report.recurrenceCount,1)
  assert.deepEqual(report.causes[0].occurrences.map(item=>item.baseline),[first.finalDigest,final.finalDigest])
  assert.deepEqual((await overviewTask()).prevention,final.prevention)
  assert.deepEqual((await app.command('task.report',{id:task.id})).prevention,final.prevention)
  assert.deepEqual((await app.command('task.inspect',{id:task.id})).task.prevention,final.prevention)
  assert.deepEqual((await app.command('task.prevention-list',input)).activities,[{id:task.id,...final.prevention}])
  assert.deepEqual((await app.command('task.prevention-report',input)).report,report)
  const events=app.store.events(task.id).filter(event=>event.type==='review_prevention_recorded')
  assert.deepEqual(events.map(event=>event.data.digest),[first.prevention.digest,final.prevention.digest])
  assert.equal(sut.calls.length,13)

  const historical=app.store.get('tasks',task.id)
  delete historical.preventionProtocol
  delete historical.prevention
  for(const record of historical.results) delete record.prevention
  app.store.put('tasks',historical)
  assert.equal(Object.hasOwn(await overviewTask(),'prevention'),false)
  const legacy=(await app.command('task.prevention-report',input)).report
  assert.equal(legacy.history,'verified_historical_transitions')
  assert.equal(legacy.baseline,final.finalDigest)
  assert.equal(legacy.recurrenceCount,1)
  assert.deepEqual(legacy.causes[0].occurrences.map(row=>row.resultIndex),
    report.causes[0].occurrences.map(row=>row.resultIndex))
  assert.ok(legacy.causes[0].occurrences.every(row=>historical.results[row.resultIndex].stage==='quality'))

  historical.results.find(record=>record.stage==='validation.failure').baseline=final.finalDigest
  app.store.put('tasks',historical)
  assert.equal((await app.command('task.prevention-report',input)).report,null)
})

test('review retry evidence and historical dispositions remain traceable across report pages',async t=>{
  const untriaged=Array.from({length:4},(_,index)=>({...finding,rootCauseKey:'fixture-gap-'+index,
    severity:'validation_gap',disposition:'external_evidence',evidence:['file.txt:1']}))
  const rejected={...finding,rootCauseKey:'fixture-disproven',evidence:['file.txt:1'],
    reopeningEvidence:'The corrected fixture supplies a different boundary observation.'}
  const observations=[{...finding,evidence:['file.txt:1']},rejected,...untriaged]
  const responses=repeated()
  responses[4]=output({findings:observations})
  responses[9]=output({findings:observations})
  responses.splice(4,0,output({findings:[observations[0]],reviewAssessment:{coverage:[]}}))
  const sut=makeSut(t,responses)
  const project=prepareRepo(sut)
  const {app}=sut
  const task=await completeRepeated(sut,project,rejected.rootCauseKey)
  const input={projectId:project.id,id:task.id}
  const read=async(page={})=>(await app.command('task.prevention-report',{...input,...page})).report
  const first=await read()
  assert.equal(first.recurrenceCount,6)
  assert.equal(first.causes.length,4)
  assert.equal(first.nextOffset,4)
  const second=await read({offset:first.nextOffset,digest:first.digest})
  assert.equal(second.digest,first.digest)
  assert.equal(second.nextOffset,null)
  assert.equal(second.causes.length,2)
  const causes=[...first.causes,...second.causes]
  assert.equal(new Set(causes.map(cause=>cause.id)).size,6)
  const events=app.store.events(task.id)
  const invalid=events.find(event=>event.type==='invalid_review_output')
  const retry=events.find(event=>event.type==='review_response_retry')
  assert.ok(invalid && retry)
  assert.ok(first.failures.some(row=>row.stage==='quality' && row.attempt===invalid.frame.attempts &&
    row.evidence.some(item=>item.id===invalid.id && item.kind==='invalid_review_output')))
  assert.deepEqual(first.orchestration,{action:'inspect_review_output_retries',evidence:[retry.id]})
  const causeFor=key=>causes.find(cause=>cause.occurrences.some(({resultIndex,findingIds})=>
    task.results[resultIndex].result.findings.some(item=>item.rootCauseKey===key && findingIds.includes(item.id))))
  const corrected=causeFor(finding.rootCauseKey)
  assert.equal(corrected.count,2)
  assert.equal(corrected.classification,'possible_guidance_gap')
  assert.equal(corrected.guidance,null)
  assert.ok(corrected.recommendations.some(item=>item.action==='document_execution_check' && item.selectable))
  assert.deepEqual(causeFor(rejected.rootCauseKey).occurrences.map(row=>row.disposition),['false_positive','false_positive'])
  assert.ok(causeFor(rejected.rootCauseKey).recommendations.every(item=>!item.selectable))
  for(const item of untriaged){
    const cause=causeFor(item.rootCauseKey)
    assert.deepEqual(cause.occurrences.map(row=>row.disposition),['untriaged','untriaged'])
    assert.ok(cause.recommendations.every(row=>!row.selectable))
  }

  // Simulate contradictory receipts in retained history. The command rejects a second live decision.
  const saved=app.store.get('tasks',task.id)
  const occurrence=corrected.occurrences[0]
  saved.findingDecisions.push({ids:occurrence.findingIds,baseline:occurrence.baseline,decision:'out_of_scope'})
  app.store.put('tasks',saved)
  await assert.rejects(read({offset:first.nextOffset,digest:first.digest}),/report changed/)
  const updated=await read()
  assert.notEqual(updated.digest,first.digest)
  const tail=await read({offset:updated.nextOffset,digest:updated.digest})
  const disputed=[...updated.causes,...tail.causes].find(cause=>cause.id===corrected.id)
  assert.deepEqual(disputed.occurrences.map(row=>row.disposition),['conflicting','remediate'])
  assert.ok(disputed.recommendations.every(item=>!item.selectable))
  await assert.rejects(app.command('task.prevention-followup-preview',{...input,
    recommendationIds:[corrected.recommendations[0].id]}),/unavailable or has not been triaged/)
})

test('a completed prevention draft and its continuation keep the confirmed scope without new reports',async t=>{
  const responses=repeated()
  const sut=makeSut(t,responses)
  const project=prepareRepo(sut)
  const {app}=sut
  const source=await completeRepeated(sut,project)
  const input={projectId:project.id,id:source.id}
  const {report}=await app.command('task.prevention-report',input)
  const recommendation=report.causes.flatMap(cause=>cause.recommendations)
    .find(item=>item.selectable && item.kind==='validation')
  const request={...input,recommendationIds:[recommendation.id]}
  const preview=await app.command('task.prevention-followup-preview',request)
  const draft=await app.command('task.prevention-followup-prepare',{...request,digest:preview.digest,
    confirm:true,note:'Prepare a synthetic regression check'})
  const [path]=preview.paths
  async function finish(id,content){
    responses.push(output({paths:[path]}),change(content,path),output(),output(),output(),output(),explain)
    await app.command('task.start',{id})
    const planned=await wait(app,id,'awaiting_plan_approval')
    assert.deepEqual(planned.plan.paths,[path])
    await app.command('task.approve-plan',{id,digest:planned.plan.digest,note:'Approve the confirmed destination'})
    const pending=await wait(app,id,'awaiting_changes_approval')
    const proposal=app.store.get('proposals',pending.proposalIds.at(-1))
    assert.deepEqual(proposal.changes.map(item=>item.path),[path])
    await decision(sut,pending)
    const completed=await wait(app,id,'ready_for_manual_review')
    assert.equal(completed.finalDigest,completed.baseline)
    for(const stage of ['execute','quality','review']){
      const record=completed.results.findLast(row=>row.stage===stage)
      assert.ok(record)
      if(stage!=='execute') assert.equal(record.result.reviewAssessment.reviewedBaseline,completed.finalDigest)
      assert.equal(record.prevention,undefined)
    }
    assert.equal(completed.prevention,undefined)
    assert.equal((await app.command('task.prevention-report',{...input,id})).report,null)
    assert.equal(app.store.events(id).some(event=>event.type==='review_prevention_recorded'),false)
    return completed
  }
  const completed=await finish(draft.id,'export const fixtureBoundary = 1\n')
  const continuation=await app.command('task.create',{projectId:project.id,profile:'feature',
    parentTaskId:completed.id,workspaceId:completed.workspaceId,risk:'red',goal:'Refine the synthetic regression check'})
  assert.deepEqual(continuation.preventionFollowup,completed.preventionFollowup)
  await assert.rejects(app.command('task.scope-preview',{taskId:continuation.id}),/prevention destinations/)
  const refined=await finish(continuation.id,'export const fixtureBoundary = 2\n')
  assert.equal(refined.preventionFollowup.sourceId,source.id)
  assert.deepEqual((await app.command('task.prevention-list',{projectId:project.id})).activities.map(row=>row.id),[source.id])
})

test('prevention previews reject incompatible or dirty instruction folders and project verifiers',async t=>{
  const sut=makeSut(t,repeated())
  const project=prepareRepo(sut)
  const {app,repository}=sut
  const source=await completeRepeated(sut,project)
  const input={projectId:project.id,id:source.id}
  const {report}=await app.command('task.prevention-report',input)
  const recommendation=report.causes.flatMap(cause=>cause.recommendations)
    .find(item=>item.selectable && item.kind==='documentation')
  const preview=()=>app.command('task.prevention-followup-preview',{...input,recommendationIds:[recommendation.id]})
  const original=await preview()
  assert.deepEqual(original.paths,['AGENTS.md'])
  const calls=sut.calls.length
  const activities=app.store.taskRows().length

  const folder=join(sut.root,'instructions')
  mkdirSync(folder)
  cpSync(join(repository,'AGENTS.md'),join(folder,'AGENTS.md'))
  cpSync(join(repository,'.codex'),join(folder,'.codex'),{recursive:true})
  app.projects.save({...project,instructionsRoot:folder})
  await assert.rejects(preview(),/configured instruction folder has no matching isolated checkout/)
  app.projects.save(project)

  const entry=join(repository,'AGENTS.md')
  const clean=readFileSync(entry)
  writeFileSync(entry,'Uncommitted fixture guidance\n')
  await assert.rejects(preview(),/instruction bytes differ from the isolated revision/)
  writeFileSync(entry,clean)

  const verifierPath='.codex/review/check.mjs'
  const verifierSource='export {}\n'
  mkdirSync(join(repository,'.codex','review'))
  writeFileSync(join(repository,verifierPath),verifierSource)
  writeFileSync(join(repository,'.codex','review-policy.json'),JSON.stringify({version:1,verifier:{
    path:verifierPath,sha256:digest(verifierSource),extensions:['.mjs'],messages:{fixture:'Fixture policy'},
  }}))
  await assert.rejects(preview(),/cannot run project hooks or a review verifier/)
  assert.equal(app.store.taskRows().length,activities)
  assert.equal(sut.calls.length,calls)
})
