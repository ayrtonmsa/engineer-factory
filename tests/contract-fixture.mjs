import { changedReviewPaths } from '../src/stage-contract.mjs'

// Explicit simulated evidence for protocol fixtures; never used by the executor.
export function withContract(input, result) {
  const task=JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
  const stage=task.stage
  const paths=result.paths || []
  const value={...result}
  if(stage==='plan' && value.planDetails===undefined)value.planDetails={acceptanceCriteria:['Fixture behavior remains correct'],steps:[{description:'Fixture scoped step',paths,validation:'Operator fixture check'}],risks:[],stopConditions:[],assumptions:[],exclusions:[],rollbackPlan:'Restore fixture file after operator review',patternChecks:[...new Set(paths)].map(path=>({path,precedentPath:'file.txt',classification:'existing_pattern',reason:'Fixture follows its existing source',evidence:['file.txt']})),evidence:['file.txt']}
  if(stage==='answer' && value.answerDetails===undefined)value.answerDetails={shortAnswer:'Fixture source answer',evidence:['file.txt'],assumptions:[],unverified:[],recommendation:'Use the fixture evidence'}
  if(['execute','remediate','simplify','openapi','documentation','propose'].includes(stage)&&value.deliveryDetails===undefined)value.deliveryDetails={completedItems:['Fixture analysis'],deviations:[],remainingWork:[]}
  if(['quality','review'].includes(stage)){
    value.findings=(value.findings||[]).map(finding=>({...(input.schema?.properties.findings.items.properties.attribution?{attribution:{kind:'introduced',baseEvidence:'Fixture base',headEvidence:'Fixture head',explanation:'Fixture delta'}}:{}),priority:'medium',disposition:finding.severity==='required'?'must_fix_in_scope':finding.severity==='validation_gap'?'external_evidence':'optional',category:'Fixture',...finding}))
    if(value.reviewAssessment===undefined)value.reviewAssessment={reviewedBaseline:task.baseline,verdict:value.findings.some(f=>f.severity==='required')?'blocked':'approved_with_conditions',objectiveGate:'pass',remainingChecks:[],gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pass',reason:'Fixture evidence',evidence:['file.txt']})),coverage:(task.requiredReviewPaths || changedReviewPaths({...task,cwd:input.cwd})).map(path=>({path,behavior:'Fixture changed behavior',evidence:['file.txt'],gaps:[]})),priorFindings:(task.priorReview?.findings||[]).map(item=>({rootCauseKey:item.rootCauseKey,status:'not_verified',evidence:[],reason:'Fixture did not verify historical finding'}))}
  }
  return value
}
