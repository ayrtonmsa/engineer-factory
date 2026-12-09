import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../src/files.mjs'
import { validateStageContract, validatePlanPrecedents, reviewGates, separateQualityCorroboration } from '../src/stage-contract.mjs'
import { reviewReport } from '../src/review-report.mjs'

function makeSut(t) {
  const cwd=mkdtempSync(join(tmpdir(),'stage-contract-'));t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  git(cwd,['init']);git(cwd,['config','user.name','Fixture']);git(cwd,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(cwd,'file.txt'),'before');git(cwd,['add','.']);git(cwd,['commit','-m','Fixture'])
  const task={cwd,baseSha:git(cwd,['rev-parse','HEAD']),baseline:'baseline',stage:'quality',target:'read',profile:'code-review',stages:['quality','review'],results:[],status:'completed'}
  writeFileSync(join(cwd,'file.txt'),'after')
  const result={summary:'Evidence',questions:[],proposals:[],findings:[],validationGaps:[],reviewAssessment:{reviewedBaseline:task.baseline,verdict:'approved',objectiveGate:'pass',remainingChecks:[],gates:reviewGates.map(name=>({name,status:'pass',reason:'Observed source behavior',evidence:['file.txt']})),coverage:[{path:'file.txt',behavior:'Changed fixture content',evidence:['file.txt'],gaps:[]}],priorFindings:[]}}
  return {task,result,validate:()=>validateStageContract(task,result)}
}
test('existing patterns need a real checkout precedent and a new boundary can record the absence of one', t=>{
  const {task} = makeSut(t)
  const check = {path:'next.txt',classification:'existing_pattern',precedentPath:'file.txt'}
  const verify = () => validatePlanPrecedents(task,{planDetails:{patternChecks:[check]}})
  verify()
  for (const path of ['missing.txt','../file.txt',null]) {
    check.precedentPath = path
    assert.throws(verify,/Unverified plan precedent/)
  }
  check.classification = 'boundary_change'
  verify()
})

test('review gates reject stale baseline, missing file coverage and contradictory approval',t=>{
  const sut=makeSut(t);sut.validate()
  sut.result.reviewAssessment.reviewedBaseline='stale';assert.throws(sut.validate,/baseline/)
  sut.result.reviewAssessment.reviewedBaseline='baseline';sut.result.reviewAssessment.coverage=[];assert.throws(sut.validate,/every changed file/)
  sut.result.reviewAssessment.coverage=[{path:'file.txt',behavior:'Content',evidence:['file.txt'],gaps:[]}]
  sut.result.reviewAssessment.gates[2].status='fail';assert.throws(sut.validate,/approval/)
  sut.result.reviewAssessment.verdict='blocked';sut.validate()
})
test('external evidence is conditional while unfinished static inspection remains partial',t=>{
  const sut=makeSut(t);sut.result.reviewAssessment.gates[5].status='pending';sut.result.reviewAssessment.verdict='approved_with_conditions';sut.result.validationGaps=['CI not executed'];sut.validate()
  sut.result.reviewAssessment.objectiveGate='partial';assert.throws(sut.validate,/remaining checks/)
  sut.result.reviewAssessment.remainingChecks=['Inspect direct consumer'];assert.throws(sut.validate,/cannot recommend approval/)
  sut.result.reviewAssessment.verdict='blocked';sut.validate()
  sut.task.results=['quality','review'].map(stage=>({stage,baseline:'baseline',result:sut.result}))
  assert.equal(reviewReport(sut.task).complete,false)
})
test('previous findings cannot disappear without current re-review evidence',t=>{
  const sut=makeSut(t);sut.task.priorReview={findings:[{rootCauseKey:'cause'}]}
  assert.throws(sut.validate,/prior root cause/)
  sut.result.reviewAssessment.priorFindings=[{rootCauseKey:'cause',status:'fixed',reason:'Changed',evidence:[]}]
  assert.throws(sut.validate,/current evidence/)
  sut.result.reviewAssessment.priorFindings[0].evidence=['file.txt'];sut.validate()
})
test('all read-only stages reject proposals even when the result contains questions',t=>{
  const sut=makeSut(t);sut.result.questions=['Question'];sut.result.proposals=[{title:'Unexpected edit'}]
  for(const stage of ['quality','review','answer','understanding','draft-pr','feature-decompose','feature-split-prs']){sut.task.stage=stage;assert.throws(sut.validate,/read-only/)}
})

test('same-baseline Quality corroboration is preserved separately without rewriting historical resolutions', t => {
  const sut = makeSut(t); sut.task.stage = 'review'
  const finding = {rootCauseKey:'quality-cause',priority:'high',disposition:'must_fix_in_scope',category:'reliability',severity:'required'}
  sut.task.results = [{stage:'quality',baseline:sut.task.baseline,result:{findings:[finding]}}]
  sut.result.findings = [finding]; sut.result.reviewAssessment.verdict = 'blocked'
  const entry = {rootCauseKey:'quality-cause',status:'persists',reason:'Confirmed in source',evidence:['file.txt']}
  sut.result.reviewAssessment.priorFindings = [entry]
  const normalized = separateQualityCorroboration(sut.task,sut.result)
  validateStageContract(sut.task,normalized)
  assert.deepEqual(normalized.qualityCorroboration,[entry])
  assert.deepEqual(sut.result.reviewAssessment.priorFindings,[entry])
  sut.task.priorReview = {findings:[finding]}
  assert.equal(separateQualityCorroboration(sut.task,sut.result),sut.result)
  sut.validate()
})
test('unknown, stale, unsupported or fixed Quality entries still fail historical validation', t => {
  const sut=makeSut(t);sut.task.stage='review';sut.result.reviewAssessment.verdict='blocked'
  const entry={rootCauseKey:'cause',status:'persists',reason:'Observed',evidence:['file.txt']}
  sut.result.reviewAssessment.priorFindings=[entry]
  const check=()=>validateStageContract(sut.task,separateQualityCorroboration(sut.task,sut.result))
  assert.throws(check,/prior root cause/)
  sut.task.results=[{stage:'quality',baseline:'stale',result:{findings:[{rootCauseKey:'cause'}]}}]
  assert.throws(check,/prior root cause/)
  sut.task.results[0].baseline=sut.task.baseline
  assert.throws(check,/prior root cause/)
  sut.result.findings=[{rootCauseKey:'cause',priority:'low',disposition:'optional',category:'design',severity:'optional'}]
  entry.status='fixed';assert.throws(check,/prior root cause/)
  entry.status='persists';entry.evidence=[];assert.throws(check,/prior root cause/)
})

test('execution catches a partial proposal reported as a complete multi-file change', t => {
  const { task, result, validate } = makeSut(t)
  task.stage = 'execute'
  task.target = 'workspace'
  result.deliveryDetails = { completedItems: [], deviations: [], remainingWork: [], missingOutputPaths: [] }
  result.paths = ['file.txt', 'other.txt']
  result.proposals = [{ changes: [{ path: 'file.txt', content: null }] }]
  assert.throws(validate, /missing from proposal output: other.txt/)
  result.paths = ['file.txt']
  assert.throws(validate, /deletions require deleteFile/)
  result.proposals[0].changes = [{ path:'file.txt', deleteFile:true, baseSha256:'hash' }]
  assert.throws(validate, /deletion is outside the approved plan/)
  task.plan = { details: { deletionPaths:['file.txt'] } }
  validate()
  result.proposals[0].changes = [{ path:'file.txt', content:'updated' }]
  validate()
})

test('OpenAPI revisions reject empty replacements and claimed paths without a change', t => {
  const { task, result, validate } = makeSut(t)
  Object.assign(task,{stage:'openapi',target:'workspace'})
  result.deliveryDetails = { completedItems:[], deviations:[], remainingWork:[] }
  result.paths = ['detail.yaml','schemas.yaml']
  result.proposals = [{changes:[{path:'schemas.yaml',content:''}]}]
  assert.throws(validate,/empty file/)
  result.proposals[0].changes[0].content='Detail:\n  type: object\n'
  assert.throws(validate,/detail.yaml/)
})

test('repeated removal normalization preserves conflicts and approval units',async()=>{
  const {normalizeRepeatedDeletions}=await import('../src/stage-contract.mjs')
  const remove={path:'a',deleteFile:true,baseSha256:'a'.repeat(64)}
  const other={...remove,baseSha256:'b'.repeat(64)}
  const edit={path:'a',content:'new'}
  const result={proposals:[{changes:[remove,remove,other,edit,edit]},{changes:[remove]}]}
  const normalized=normalizeRepeatedDeletions(result)
  assert.deepEqual(normalized.proposals.map(p=>p.changes),[[remove,other,edit,edit],[remove]])
  assert.equal(result.proposals[0].changes.length,5)
  assert.equal(normalizeRepeatedDeletions(normalized),normalized)
})
