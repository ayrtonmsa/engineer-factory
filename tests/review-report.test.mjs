import test from 'node:test'
import assert from 'node:assert/strict'
import { findingDetails, handoffSummary, reviewReport } from '../src/review-report.mjs'
import { resultSchema, reviewResultSchema } from '../src/model.mjs'
import { digest } from '../src/files.mjs'

function makeSut(finding) {
  const task={target:'read',profile:'code-review',title:'Fixture review',status:'completed',baseline:'same',baseSha:'head',results:[{stage:'quality',baseline:'same',result:{summary:'Quality result',findings:[finding]}},{stage:'review',baseline:'same',result:{summary:'Review result',findings:[]}}]}
  return {task, report:()=>reviewReport(task)}
}
test('review handoff preserves structured author guidance and unexecuted reproduction',()=>{
  const finding={title:'Contract mismatch',severity:'required',location:'api/route.ts:12',reason:'Consumers receive a different code',reproduction:'Not executed: send an expired credential and compare the documented response.',recommendation:'Align the documented response.',prComment:'Could we align this response with the actual error code?',evidence:['api/route.ts:12']}
  const report=makeSut(finding).report()
  for(const label of ['Local:','Motivo:','Como reproduzir:','Como resolver:','Comentário no PR:'])assert.ok(report.markdown.includes(label))
  assert.ok(report.markdown.includes(finding.prComment));assert.ok(report.markdown.includes(finding.reproduction))
  for(const field of ['location','reason','reproduction','prComment'])assert.ok(resultSchema.properties.findings.items.required.includes(field))
  const schema=reviewResultSchema('same',['api/route.ts','api/test.ts'])
  assert.equal(schema.properties.reviewAssessment.properties.coverage.minItems,2)
  assert.deepEqual(schema.properties.reviewAssessment.properties.reviewedBaseline.enum,['same'])
  assert.equal(schema.properties.proposals.maxItems,0)
})
test('review conditions remain attributable and independent of mutable merge results',()=>{
  const {task,report} = makeSut({title:'External compatibility run',severity:'validation_gap',disposition:'external_evidence'})
  Object.assign(task,{target:'workspace',status:'ready_for_manual_review',finalDigest:'same',
    project:{testRecipes:{isolated:{}}},testEvidence:{baseline:'same',mode:'isolated',status:'passed',ranAt:'2026-01-01'},
    workspaceValidation:{baseline:'same',checks:{eslint:{status:'ready'}}},lintBeforeReview:true})
  task.results[1].result.validationGaps = ['  Full suite pending  ']
  task.results[1].result.reviewAssessment = {reviewedBaseline:'same',verdict:'approved_with_conditions',objectiveGate:'partial',
    remainingChecks:['Read remaining consumers'],gates:[{name:'tests',status:'pending',reason:'Full suite pending',evidence:[]}],coverage:[],priorFindings:[]}
  const before = handoffSummary(task)
  const originalDigest = report().digest
  assert.equal(before.reviewStatus.verdict,'approved_with_conditions')
  assert.deepEqual(before.reviewStatus.remainingChecks,['Read remaining consumers'])
  const condition = before.mergeValidation.checks.find(item=>item.text==='Full suite pending')
  assert.equal(condition.status,'pending')
  assert.deepEqual(before.reviewStatus.conditions.find(item=>item.id===condition.id).sources,[
    {stage:'review',kind:'validation_gap'},
    {stage:'review',kind:'tests_gate',gate:'tests'},
  ])
  assert.equal(before.mergeValidation.checks.find(item=>item.id==='eslint').status,'pending')
  const isolated = before.mergeValidation.checks.find(item=>item.id==='isolated')
  assert.equal(isolated.status,'passed')
  assert.equal(before.mergeValidation.checks.find(item=>item.id==='integration').status,'not_applicable')
  const delivered = handoffSummary(task,{reviewedBaseline:'same',testRecipesAtDelivery:{
    isolated:{recipeDigest:isolated.recipeDigest,hasMatchingFiles:true},
  }})
  assert.equal(delivered.mergeValidation.checks.find(item=>item.id==='isolated').status,'pending')
  task.validationEvidence = [{digest:'old',validationItemId:condition.id,coversItem:true,status:'passed'},
    {digest:'same',validationItemId:condition.id,status:'passed'}]
  assert.equal(handoffSummary(task).mergeValidation.checks.find(item=>item.id===condition.id).status,'pending')
  task.validationEvidence.push(
    {id:'earlier-run',digest:'same',validationItemId:condition.id,coversItem:true,status:'pending'},
    {id:'run',digest:'same',validationItemId:condition.id,coversItem:true,status:'passed'},
    {id:'partial-run',digest:'same',validationItemId:condition.id,coversItem:false,status:'pending'},
  )
  const after = handoffSummary(task)
  assert.equal(after.mergeValidation.checks.find(item=>item.id===condition.id).status,'passed')
  assert.equal(after.mergeValidation.checks.find(item=>item.text==='External compatibility run').status,'pending')
  assert.deepEqual(after.reviewStatus,before.reviewStatus)
  assert.equal(report().digest,originalDigest)
  task.results[1].result.reviewAssessment.verdict = 'blocked'
  assert.equal(handoffSummary(task).reviewStatus.verdict,'blocked')
  delete task.results[1].result.reviewAssessment
  delete task.project
  assert.equal(handoffSummary(task).reviewStatus.verdict,'unknown')
  assert.equal(handoffSummary(task).mergeValidation.checks.find(item=>item.id==='integration').status,'unknown')
})

test('project check evidence follows its recipe and never resolves matching review text',()=>{
  const {task,report} = makeSut({title:'Fixture note',severity:'optional'})
  Object.assign(task,{target:'workspace',status:'ready_for_manual_review',finalDigest:'same',cwd:'fixture',
    lintBeforeReview:false,project:{testRecipes:{typecheck:{mode:'typecheck',command:'node',args:['types.mjs']},
      openapi:{mode:'openapi',command:'node',args:['contract.mjs']}}}})
  task.results[1].result.validationGaps = ['OpenAPI validation']
  const original = report().digest
  const current = () => handoffSummary(task,{observeWorkspace:()=>task.baseline})
  const check = (view,name) => view.mergeValidation.checks.find(item=>item.id===name)
  const initial = current()
  const types = check(initial,'typecheck'), contract = check(initial,'openapi')
  assert.equal(types.scope,'project')
  assert.equal(types.status,'pending')
  const receipt = {typecheck:{scope:'project',recipeDigest:types.recipeDigest,hasMatchingFiles:true},
    openapi:{scope:'project',recipeDigest:contract.recipeDigest,hasMatchingFiles:true}}
  const local = {baseline:'same',mode:'openapi',validationItemId:'openapi',source:'factory',recipeDigest:contract.recipeDigest,
    status:'failed',failureKind:'code',reason:'test_assertion_failed',ranAt:'2026-01-01',attemptReportId:'first'}
  const passed = {...local,status:'passed',failureKind:undefined,reason:undefined,ranAt:'2026-01-02',attemptReportId:'second'}
  task.focusedTests = [local,{...passed,baseline:'other'},{...passed,validationItemId:'typecheck'},
    {...passed,recipeDigest:'other'},{...passed,source:'operator'},{...passed,recipeDigest:undefined}]
  assert.equal(check(current(),'openapi').status,'failed_code')
  assert.equal(check(current(),'openapi').evidence.attemptReportId,'first')
  task.focusedTests.push(passed)
  const after = current()
  assert.equal(check(after,'openapi').evidence.attemptReportId,'second')
  assert.equal(check(after,'openapi').status,'passed')
  assert.equal(check(after,initial.reviewStatus.conditions[0].id).status,'pending')
  task.project.testRecipes.openapi.args = ['replacement.mjs']
  assert.equal(check(current(),'openapi').status,'pending')
  assert.equal(check(current(),'typecheck').recipeDigest,types.recipeDigest)
  const historical = handoffSummary(task,{reviewedBaseline:'same',testRecipesAtDelivery:receipt})
  assert.equal(check(historical,'openapi').status,'passed')
  assert.equal(check(historical,'typecheck').scope,'project')
  assert.equal(check(handoffSummary(task,{reviewedBaseline:'same'}),'openapi'),undefined)
  assert.equal(report().digest,original)
})

test('pending non-test gates expose external conditions after static inspection completes',()=>{
  const {task} = makeSut({title:'Informational finding',severity:'optional'})
  Object.assign(task,{target:'workspace',status:'ready_for_manual_review',finalDigest:'same'})
  const assessment = {reviewedBaseline:'same',verdict:'approved_with_conditions',objectiveGate:'pass',
    remainingChecks:[],gates:[
      {name:'contracts',status:'pending',reason:'Verify the published contract in CI',evidence:[]},
    ]}
  task.results[1].result.reviewAssessment = assessment
  const before = handoffSummary(task)
  const [condition] = before.reviewStatus.conditions
  assert.equal(condition.text,'Verify the published contract in CI')
  assert.deepEqual(condition.sources,[{stage:'review',kind:'review_gate',gate:'contracts'}])
  assert.equal(before.mergeValidation.checks.find(item=>item.id===condition.id).status,'pending')
  assert.equal(handoffSummary(task).reviewStatus.conditions[0].id,condition.id)

  Object.assign(assessment,{verdict:'blocked',objectiveGate:'partial',remainingChecks:[condition.text]})
  const incomplete = handoffSummary(task)
  assert.deepEqual(incomplete.reviewStatus.remainingChecks,[condition.text])
  assert.deepEqual(incomplete.reviewStatus.conditions,[])
  assert.ok(!incomplete.mergeValidation.checks.some(item=>item.id===condition.id))
})

test('a single pending gate keeps its legacy condition ID and accepts evidence linked by that ID',()=>{
  const {task} = makeSut({title:'Informational finding',severity:'optional'})
  const baseline = task.baseline
  const text = 'Verify the published contract in CI'
  const legacyId = digest(['review-condition',baseline,text])
  Object.assign(task,{target:'workspace',status:'ready_for_manual_review',finalDigest:baseline})
  task.results[1].result.reviewAssessment = {
    reviewedBaseline:baseline,verdict:'approved_with_conditions',objectiveGate:'pass',remainingChecks:[],
    gates:[{name:'contracts',status:'pending',reason:text,evidence:[]}],
  }

  const before = handoffSummary(task)
  assert.equal(before.reviewStatus.conditions.length,1)
  const [condition] = before.reviewStatus.conditions
  assert.deepEqual(condition.sources,[{stage:'review',kind:'review_gate',gate:'contracts'}])
  assert.equal(condition.id,legacyId)
  assert.equal(before.mergeValidation.checks.find(item=>item.id===legacyId).status,'pending')

  task.validationEvidence = [{digest:baseline,validationItemId:legacyId,coversItem:true,status:'passed'}]
  const after = handoffSummary(task)
  assert.equal(after.mergeValidation.checks.find(item=>item.id===legacyId).status,'passed')
})

test('identically worded gates have independent condition IDs and keep shared review sources',()=>{
  const text = 'Confirm the release in CI'
  const {task,report} = makeSut({title:text,severity:'validation_gap',disposition:'external_evidence'})
  Object.assign(task,{target:'workspace',status:'ready_for_manual_review',finalDigest:'same'})
  const [quality,review] = task.results
  quality.result.validationGaps = [text]
  const gates = ['tests','contracts'].map(name=>({name,status:'pending',reason:text,evidence:[]}))
  review.result.reviewAssessment = {reviewedBaseline:'same',verdict:'approved_with_conditions',
    objectiveGate:'pass',remainingChecks:[],gates,coverage:[],priorFindings:[]}
  const before = handoffSummary(task)
  const originalDigest = report().digest
  const conditions = before.reviewStatus.conditions
  const gateOf = condition => condition.sources.find(source=>source.gate).gate
  const ids = items => Object.fromEntries(items.map(condition=>[gateOf(condition),condition.id]))
  const {tests,contracts} = ids(conditions)
  assert.equal(conditions.length,2)
  assert.ok(tests && contracts)
  assert.notEqual(tests,contracts)
  for (const condition of conditions) {
    const gate = gateOf(condition)
    assert.equal(condition.text,text)
    assert.deepEqual(condition.sources,[
      {stage:'quality',kind:'validation_gap'}, {stage:'quality',kind:'external_finding'},
      {stage:'review',kind:gate === 'tests' ? 'tests_gate' : 'review_gate',gate},
    ])
  }
  review.result.reviewAssessment.gates = [...gates].reverse()
  assert.deepEqual(ids(handoffSummary(task).reviewStatus.conditions),ids(conditions))
  review.result.reviewAssessment.gates = gates

  const legacyId = digest(['review-condition','same',text])
  task.validationEvidence = [{digest:'same',validationItemId:legacyId,coversItem:true,status:'passed'}]
  const legacy = handoffSummary(task)
  assert.deepEqual(legacy.mergeValidation,before.mergeValidation)
  assert.ok(!legacy.mergeValidation.checks.some(item=>item.id===legacyId))

  task.validationEvidence.push({digest:'same',validationItemId:tests,coversItem:true,status:'passed'})
  const after = handoffSummary(task)
  assert.equal(after.mergeValidation.checks.find(item=>item.id===tests).status,'passed')
  assert.equal(after.mergeValidation.checks.find(item=>item.id===contracts).status,'pending')
  assert.equal(after.mergeValidation.pendingCount,before.mergeValidation.pendingCount-1)
  assert.deepEqual(after.reviewStatus,before.reviewStatus)
  assert.equal(report().digest,originalDigest)
})

test('historical findings never acquire fabricated reproduction or location',()=>{
  const finding={title:'Old finding',recommendation:'Check the contract',severity:'required',evidence:['Existing evidence']}
  const details=findingDetails(finding)
  assert.match(details.reproduction,/não registrado/);assert.match(details.location,/não registrado/)
  assert.equal(details.prComment,'Old finding\n\nCheck the contract')
  assert.deepEqual(finding,{title:'Old finding',recommendation:'Check the contract',severity:'required',evidence:['Existing evidence']})
  assert.match(makeSut(finding).report().markdown,/Existing evidence/)
})

test('same root cause is consolidated with both sources and conflicting classifications remain visible',()=>{
  const finding={rootCauseKey:'contract',title:'Mismatch',severity:'required',recommendation:'Confirm contract',evidence:['route.ts']}
  const task={target:'read',profile:'code-review',status:'completed',baseline:'same',results:[{stage:'quality',baseline:'same',result:{findings:[finding],summary:'Quality'}},{stage:'review',baseline:'same',result:{findings:[{...finding,evidence:['test.ts']}],summary:'Review'}}]}
  task.stages=['review','plan','execute','quality','review']
  const report=reviewReport(task)
  assert.deepEqual(report.stages.map(item=>item.stage),['quality','review'])
  assert.equal(report.findings.length,1);assert.deepEqual(report.findings[0].stages,['quality','review']);assert.equal(report.findings[0].occurrences.length,2)
  assert.deepEqual(report.findings[0].evidence,['route.ts','test.ts'])
  assert.equal(report.markdown.split('### Mismatch').length,2)
  task.results[1].result.findings[0].severity='optional'
  assert.equal(reviewReport(task).verdict,'Divergência entre revisores')
})

test('a preexisting defect with greater impact belongs to the PR; unchanged debt and historical records stay distinct',()=>{
  const assessment = (kind)=>({kind,baseEvidence:'Base handler',headEvidence:'Head handler',explanation:'Compare reachable fields'})
  const finding={title:'Changed payload',rootCauseKey:'payload',severity:'optional',disposition:'optional',evidence:['handler'],recommendation:'Verify output'}
  for(const [kind,group] of [['amplified','pr'],['introduced','pr'],['preexisting','debt'],['uncertain','uncertain']]){
    const report=makeSut({...finding,attribution:assessment(kind)}).report()
    assert.equal(report.findings[0].group,group)
    assert.ok(report.markdown.includes(report.findingGroups[group]))
    assert.match(report.markdown,/Base handler/)
  }
  assert.equal(makeSut(finding).report().findings[0].group,'historical')
})
