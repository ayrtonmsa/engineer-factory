import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {makeSut} from './parity-fixture.mjs'
import {createClient} from '../factory/client-setup.mjs'
import {dispatch} from '../factory/assistant-actions.mjs'
import {writeJson} from '../src/files.mjs'
import {validateTestRecipes} from '../src/focused-tests.mjs'

const impact={status:'not_applicable',reason:'Internal fixture change',paths:[],targets:[],evidence:['file.txt']}
const result=(extra={})=>({summary:'Check the fixture rules',paths:[],questions:[],findings:[],proposals:[],
  validationGaps:[],documentation:{openApi:impact,other:impact},...extra})
const explanation={objective:'Correct the fixture rules',changes:'Corrected the selected rules',
  decisions:'Keep the approved scope',flow:'Apply each correction before review',
  troubleshooting:'Compare the recorded findings',validation:'Synthetic review only',
  risks:'No live provider validation',questions:'Which rules changed?'}

async function exercise(t,fullAuto,kind){
  const path='tests/logic.test.mjs'
  const paths=['rules.mjs',path]
  const finding={rootCauseKey:'negative-stock',title:'Cover a negative quantity',severity:'required',
    reason:'Negative quantities increase stock',reproduction:'Reserve a negative quantity',
    location:path+':1 reserve',evidence:[path+':1','Negative quantities increase stock'],
    recommendation:'Test the negative input',repairPaths:[path],disposition:'must_fix_in_scope',remediationSkill:'repo-execute'}
  const change=(files,findings=[])=>result({paths:Object.keys(files),findings,proposals:[{
    title:'Update fixture rules',reason:'Cover the failing input',
    changes:Object.entries(files).map(([path,content])=>({path,content}))}]})
  const source="import assert from 'node:assert/strict'\nimport {reserve} from '../rules.mjs'\n"+
    "assert.equal(reserve(-1),"+(kind==='fail'?'11':'null')+")\n"
  const results=[result({paths}),change({'rules.mjs':'export const reserve = n => n < 0 ? null : 10-n\n',[path]:'// placeholder\n'}),
    change({[path]:source},[finding]),result(),result(),result(),result({paths,understanding:explanation})]
  const {app,project,repository,calls,task}=makeSut(t,results,async()=>({status:'ready'}))
  const projectId=project.id
  const command=(...args)=>app.command(...args)
  await command('task.validation-check',{id:task.id})
  for(const skill of ['repo-simplify','repo-delivery-understanding']){
    const base=join(repository,'.codex','skills',skill)
    mkdirSync(base,{recursive:true})
    writeFileSync(join(base,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const {recipes,digest}=validateTestRecipes({isolated:{command:'node',args:['--test','{paths}']}})
  app.store.put('projects',{...app.store.get('projects',projectId),testRecipes:recipes,testRecipesDigest:digest})
  const client=createClient(app.store.root,'manual')
  writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
  const budget={projectId,profile:'feature',limits:{maxAttempts:18,maxCallsPerProvider:18,maxRemediationRounds:3}}
  const reviewed=await command('settings.activity-preview',budget)
  await command('settings.activity-apply',{...budget,digest:reviewed.digest,confirm:true})
  const ctx={command,client,administrativeRoot:app.store.root,scope:()=>[projectId],
    ui:{tr:(_,en)=>en,confirm:()=>({note:'Isolated fixture'})}}
  const call=(tool,extra)=>dispatch(ctx,'factory_'+tool,{projectId,...extra})
  const goal='Verify synthetic rules change'
  let id,policy
  const read=()=>app.store.get('tasks',id)
  const wait=async predicate=>{
    for(let i=0;i<1000;i++){
      if(app.isIdle() && predicate(read()))return read()
      await delay(20)
    }
    assert.fail('Unexpected state '+read().status+' '+read().error)
  }
  if(kind==='recurring'){
    const conduct=app.workflows.conduct.bind(app.workflows)
    t.mock.method(app.workflows,'conduct',current=>{
      if(current.status==='awaiting_findings_decision' && current.stage==='simplify' && !current.findingDecisions?.length){
        // Simulate a truncated prior correction whose missing evidence cannot clear this cause.
        current.findingDecisions=[{decision:'remediate',ids:['prior'],rootCauses:[finding.rootCauseKey],baseline:'prior'}]
        app.store.put('tasks',current)
      }
      return conduct(current)
    })
  }
  if(fullAuto){
    policy=await command('full-auto.preview',{projectId,client,paths})
    await command('full-auto.enable',{projectId,digest:policy.digest,confirm:true})
    if(kind==='revoke'){
      const original=app.workflows.isolatedDecision.bind(app.workflows)
      t.mock.method(app.workflows,'isolatedDecision',async(...args)=>{
        const value=await original(...args)
        if(!args[1])await command('full-auto.disable',{projectId,digest:policy.digest})
        return value
      })
    }
    const created=await call('full_auto',{goal})
    assert.ok(created.started,created.reason)
    id=created.id
  }else{
    const draft=await call('create',{kind:'feature',revision:'develop',workspaceBranch:'feature/EF-048-fixture',
      goal,conduct:'automatic',draftOnly:true})
    id=draft.id
    await command('task.validation-check',{id})
    assert.equal((await call('resume',{id})).started,true)
    await wait(task=>task.status==='awaiting_plan_approval')
    await call('decision',{id})
  }
  const events=type=>app.store.events(id).filter(e=>e.type===type)
  const end=await wait(task=>task.status==='ready_for_manual_review' ||
    task.status==='awaiting_findings_decision' && (task.automaticHold || events('resolution_verification_incomplete').length))
  const reports=()=>app.store.list('test-reports').filter(row=>row.taskId===id)
  if(kind==='recurring'){
    assert.equal(end.automaticHoldContext?.kind,'recurring_findings')
    assert.equal(events('simplification_test_reserved').length,0)
    assert.equal(reports().length,0)
    assert.equal(calls.length,3)
    return
  }
  if(fullAuto){
    assert.equal(events('simplification_test_reserved').length,kind==='revoke'?0:1)
    if(kind!=='pass'){
      const preview=await command('task.tests.preview',{id,mode:'isolated'})
      await assert.rejects(command('task.tests.run',{id,mode:'isolated',digest:preview.digest,runTriage:false}),/Full Auto/)
    }
  }
  assert.equal(new Set(reports().map(row=>row.attemptReportId)).size,kind==='revoke'?0:1)
  if(kind!=='revoke'){
    assert.equal(reports().length,2)
    assert.ok(reports().every(row=>row.baseline===end.baseline && row.attemptReportId===end.testEvidence.attemptReportId))
    assert.equal(end.testEvidence.status,kind==='pass'?'passed':'failed')
  }
  if(kind==='pass'){
    assert.equal(end.status,'ready_for_manual_review')
    assert.equal(end.findingDecisions[0].decision,'resolved_by_proposal')
    if(fullAuto)assert.equal(end.findingDecisions[0].policyDigest,policy.digest)
    assert.equal(end.understanding.baseline,end.finalDigest)
    assert.deepEqual(events('runtime_selected').map(e=>e.data.stage),
      ['plan','execute','simplify','documentation-check','quality','review','understanding'])
    assert.equal(calls.length,7)
  }else{
    assert.equal(end.status,'awaiting_findings_decision')
    assert.equal(end.stage,'simplify')
    assert.deepEqual(end.findingDecisions || [],[])
    assert.equal(calls.length,3)
    if(fullAuto && kind==='fail'){
      app.workflows.conduct(end)
      await delay(100)
      assert.equal(events('simplification_test_reserved').length,1)
      assert.equal(reports().length,2)
    }
  }
}
for(const full of [false,true])for(const kind of full?['pass','fail','revoke','recurring']:['pass','fail','recurring']){
  test((full?'Full Auto':'AutoConduct')+' verifies only a fresh isolated Simplify test: '+kind,t=>exercise(t,full,kind))
}
