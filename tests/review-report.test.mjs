import test from 'node:test'
import assert from 'node:assert/strict'
import { findingDetails, reviewReport } from '../src/review-report.mjs'
import { resultSchema, reviewResultSchema } from '../src/model.mjs'

function makeSut(finding) {
  const task={target:'read',profile:'code-review',title:'Fixture review',status:'completed',baseline:'same',baseSha:'head',results:[{stage:'quality',baseline:'same',result:{summary:'Quality result',findings:[finding]}},{stage:'review',baseline:'same',result:{summary:'Review result',findings:[]}}]}
  return {report:()=>reviewReport(task)}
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
