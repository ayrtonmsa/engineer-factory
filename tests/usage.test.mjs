import test from 'node:test'
import assert from 'node:assert/strict'
import { isStageUsageEvent, taskUsage, usageBreakdown, budgetStop } from '../src/usage.mjs'
import { stagePrompt } from '../src/model.mjs'

function makeSut(overrides={}) {
  return {tokens:1359626,limits:{tokens:1000000},results:[
    {stage:'plan',usage:{input_tokens:680795,cached_input_tokens:595712,output_tokens:10507}},
    {stage:'execute',usage:{input_tokens:639292,cached_input_tokens:551936,output_tokens:29032}},
  ],...overrides}
}
test('usage separates cached input without double counting output and preserves historical total budget',()=>{
  const task=makeSut(),usage=taskUsage(task)
  assert.equal(usage.total,1359626);assert.equal(usage.cached,1147648);assert.equal(usage.uncached,172439);assert.equal(usage.output,39539)
  assert.equal(usage.budgetTokens,1359626);assert.equal(usage.stages[0].usage.total,691302)
  const changed=taskUsage({...task,limits:{tokenBasis:'uncached_output'}})
  assert.equal(changed.budgetTokens,211978);assert.equal(task.tokens,1359626)
})
test('unknown cache and unattributed usage remain fully budgeted, malformed usage is not guessed',()=>{
  const task=makeSut({tokens:200,limits:{tokenBasis:'uncached_output'},results:[{stage:'execute',usage:{input_tokens:100,output_tokens:20}}]})
  const usage=taskUsage(task);assert.equal(usage.unknownCacheInput,100);assert.equal(usage.unattributed,80);assert.equal(usage.budgetTokens,200)
  assert.equal(usageBreakdown({input_tokens:100,cached_input_tokens:101,output_tokens:20}).cached,null)
  assert.equal(usageBreakdown({input_tokens:-1,output_tokens:20}),null)
})
test('research and provider decisions are included and cached decision replays are not counted twice',()=>{
  const usage=taskUsage(makeSut({tokens:180,results:[],limits:{tokenBasis:'uncached_output'},questionCheckpoints:[{research:[{usage:{input_tokens:100,cached_input_tokens:60,output_tokens:20}}]}],decisionAssessments:[{id:'one',providerRequests:1,usage:{input_tokens:50,output_tokens:10}},{id:'cached',providerRequests:0,usage:{input_tokens:50,output_tokens:10}}]}))
  assert.equal(usage.total,180);assert.equal(usage.budgetTokens,120);assert.equal(usage.unknownCacheInput,50);assert.equal(usage.unattributed,0)
})
test('compact stage context keeps project instructions and exact aliases while omitting unrelated host procedures',()=>{
  const repeated='PROJECT POLICY: never run project tests. '.repeat(30)
  const frozen={digest:'frozen',source:'/selected',files:[{path:'AGENTS.md',content:repeated},{path:'.codex/rules.md',content:repeated},{path:'docs/POLICY.md',content:'Keep this selected policy mandatory.'},{path:'.codex/skills/unused/SKILL.md',content:'NOT INLINE'}]}
  const task={profile:'hotfix',target:'workspace',results:[],goal:'Fix bounded behavior'}
  const prompt=stagePrompt(task,{},frozen,'execute',{},[],'/private/frozen.json')
  assert.equal(prompt.split(repeated).length,2)
  assert.match(prompt,/SOURCE .codex\/rules.md\nIdentical frozen content/)
  assert.match(prompt,/Keep this selected policy mandatory/)
  assert.match(prompt,/For execute\/remediate:/)
  assert.match(prompt,/remainingWork must contain only unfinished/);assert.doesNotMatch(prompt,/PlanDetails must state|Review assessment must echo/)
  const review=stagePrompt(task,{},frozen,'review',{},[],'/private/frozen.json')
  assert.equal(review.split('\nSTAGE INSTRUCTIONS\n')[0],prompt.split('\nSTAGE INSTRUCTIONS\n')[0])
  assert.ok(review.indexOf(repeated)<review.indexOf('STAGE INSTRUCTIONS'))
  assert.match(review,/Review assessment must echo/);assert.doesNotMatch(review,/DeliveryDetails separates/)
  assert.doesNotMatch(prompt,/For draft-pr:|For onboarding:|For quality\/review:/)
  assert.match(prompt,/independent reviews must still verify/)
  assert.match(prompt,/\.codex\/skills\/unused\/SKILL.md/);assert.doesNotMatch(prompt,/NOT INLINE/)
})

test('unlimited usage keeps measured cache, unattributed volume and independent stops',()=>{
  for(const tokenBasis of ['total','uncached_output']){
    const limits={tokens:'unlimited',tokenBasis,tokenPolicy:'pause_before_call',maxAttempts:3,maxCallsPerProvider:1}
    const task=makeSut({limits,tokens:13000000,attempts:1})
    const usage=taskUsage(task)
    assert.equal(usage.total,13000000)
    assert.equal(usage.cached,1147648)
    assert.equal(usage.unattributed,13000000-1359626)
    assert.equal(usage.budgetTokens,tokenBasis==='total'?13000000:11852352)
    assert.equal(usage.warningMilestone,0)
    assert.equal(budgetStop(task),null)
    assert.equal(budgetStop({...task,attempts:3}),'attempts')
    assert.equal(budgetStop(task,[{type:'runtime_selected',data:{attemptId:'one',provider:'codex'}}],'codex'),'provider_calls')
    assert.equal(budgetStop({...task,limits:{...limits,tokens:10000000}}),'tokens')
    const unknown=taskUsage({...task,results:[{stage:'plan',usage:{input_tokens:12000000,output_tokens:100}}]})
    assert.equal(unknown.unknownCacheInput,12000000)
    assert.equal(unknown.budgetTokens,13000000)
    assert.equal(unknown.warningMilestone,0)
  }
  for(const [tokens,expected] of [[999,null],[1000,'tokens'],[1001,'tokens']]){
    const task=makeSut({tokens,results:[],limits:{tokens:1000,maxAttempts:2,tokenPolicy:'pause_before_call'}})
    assert.equal(budgetStop(task),expected)
  }
})

test('token warnings advance at each million and follow the selected counting basis',()=>{
  for(const [tokens,milestone] of [[999999,0],[1000000,1],[1999999,1],[2000000,2],[5400000,5]]){
    const usage=taskUsage(makeSut({tokens,results:[]}));assert.equal(usage.warningMilestone,milestone);assert.equal(usage.tokenPolicy,'warning_only')
  }
  assert.equal(taskUsage(makeSut({limits:{tokenBasis:'uncached_output'}})).warningMilestone,0)
})

test('review prompts carry explicit documentation omissions without rewriting approved scope',()=>{
  const decision={decision:'omit',paths:['README.md'],baseline:'current',note:'Operator says unnecessary'}
  const task={profile:'hotfix',target:'workspace',baseline:'current',results:[],documentationDecisions:[decision]}
  const prompt=stagePrompt(task,{}, {digest:'frozen',source:'/selected',files:[]},'quality',{},[])
  assert.match(prompt,/Operator says unnecessary/);assert.match(prompt,/accepted scope decision or limitation/)
  assert.match(prompt,/Stale-baseline decisions are historical/)
})

test('review receives current validation evidence and the baseline of each previous assessment', () => {
  const task = makeSut({
    profile: 'code-review', target: 'read', baseline: 'current',
    validationEvidence: [{ digest: 'old', status: 'passed' }, { digest: 'current', status: 'failed' }, { status: 'passed' }],
    results: [{ stage: 'quality', baseline: 'old', result: { summary: 'Previous inspection' } }, { stage: 'quality', result: {} }],
  })
  const prompt = stagePrompt(task, {}, { files: [] }, 'review', {}, [])
  const context = JSON.parse(prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  assert.deepEqual(context.validationEvidence, [{ digest: 'current', status: 'failed' }])
  assert.deepEqual(context.results.map(record => record.baseline), ['old', null])
})

test('resumed execution keeps decisions and selected findings without the duplicate rendered review', () => {
  const finding = { id:'finding', reason:'Fix ownership', evidence:['query.ts'] }
  const priorReview = { baseline:'base', digest:'review', findings:[finding], markdown:'Rendered review', validationGaps:['CI pending'], responses:['Scope agreed'] }
  const task = makeSut({ reusedPlanFrom:'parent', plan:{approval:{digest:'plan'}}, results:[], priorReview, selectedFindings:[finding] })
  const context = stage => JSON.parse(stagePrompt(task, {}, { files:[{path:'.codex/skills/repo-openapi-docs/SKILL.md',content:'OpenAPI instructions'}] }, stage, {}, []).split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  const execution = context('execute')
  assert.deepEqual(execution.selectedFindings,[finding])
  assert.deepEqual(execution.priorReview.responses,['Scope agreed'])
  assert.deepEqual(execution.priorReview.validationGaps,['CI pending'])
  assert.equal(execution.priorReview.markdown,undefined)
  assert.deepEqual(context('review').priorReview,priorReview)
  priorReview.stages = [{ stage:'quality', result:{ findings:[finding] } }]
  const { markdown, ...structured } = priorReview
  for (const stage of ['quality','review']) {
    assert.deepEqual(context(stage).priorReview,structured)
  }
  for (const stage of ['remediate','documentation-check','openapi']) {
    assert.deepEqual(context(stage).priorReview,execution.priorReview)
    assert.deepEqual(context(stage).selectedFindings,[finding])
  }
  assert.equal(priorReview.markdown,'Rendered review')
})

test('journal usage includes failed output and matches accepted and rejected results by thread', () => {
  const usage = {input_tokens:10, cached_input_tokens:7, output_tokens:3}
  const task = makeSut({tokens:26, results:[{stage:'execute',threadId:'ok',usage}],
    invalidOutputs:[{stage:'execute',threadId:'invalid',validationError:'missing path',usage}]})
  const events = []
  for (const threadId of ['lost','invalid','ok']) {
    events.push({type:'stage_started', data:{stage:'execute'}},
      {type:'model',at:'2026-01-01T00:00:00Z',data:{type:'thread.started',threadId}},
      {type:'model',at:'2026-01-01T00:00:03Z',data:{type:'usage',usage}})
    if (threadId==='lost') events.push({type:'failed',data:{error:'Malformed response'}})
  }
  const report = taskUsage(task, events)
  assert.equal(report.stages.length,3)
  assert.deepEqual(report.stages.map(row=>row.seconds),[3,3,3])
  assert.equal(report.stages.find(row=>row.threadId==='lost').reason,'Malformed response')
  assert.equal(report.total,39)
  assert.equal(report.cached,21)
  assert.equal(report.output,9)
})

test('attempt IDs preserve tier attribution across failures, retries and results without thread IDs', () => {
  const usage={input_tokens:10,cached_input_tokens:7,output_tokens:3}
  const fast={stage:'execute',provider:'codex',serviceTier:'fast',requestedServiceTier:'fast',serviceTierApplied:true}
  const ignored={...fast,provider:'claude',serviceTier:null,serviceTierApplied:false}
  const at='2026-01-01T00:00:00Z'
  const task=makeSut({tokens:39,limits:{tokenBasis:'uncached_output'},
    results:[{stage:'execute',attemptId:'accepted',at,usage,requestedRuntime:ignored},
      {stage:'execute',at,recoveredFrom:{taskId:'earlier'},requestedRuntime:fast}],
    invalidOutputs:[{stage:'execute',attemptId:'invalid',at,usage,requestedRuntime:fast,validationError:'Missing path'}]})
  const events=[]
  for(const [attemptId,runtime,reason] of [
    ['lost',fast,'Malformed output'], ['invalid',fast,'Missing path'], ['accepted',ignored,null],
  ]) {
    events.push({type:'runtime_selected',at,data:{...runtime,attemptId}}, {type:'model',at,data:{type:'usage',usage}})
    if(reason)events.push({type:'invalid_execution_output',at,data:{reason}})
  }
  events.push({type:'stage_finished',at,data:{stage:'quality',status:'queued'}},
    {type:'interrupted_on_restart',at})
  const view=taskUsage(task,events)
  assert.deepEqual(view,taskUsage(task,events.filter(isStageUsageEvent)))
  assert.equal(view.stages.length,3)
  const rows=Object.fromEntries(view.stages.map(row=>[row.attemptId,row]))
  assert.equal(rows.lost.reason,'Malformed output')
  assert.equal(rows.lost.serviceTier,'fast')
  assert.equal(rows.invalid.reason,'Missing path')
  assert.equal(rows.accepted.reason,undefined)
  assert.equal(rows.accepted.provider,'claude')
  assert.equal(rows.accepted.serviceTier,null)
  assert.equal(rows.accepted.requestedServiceTier,'fast')
  assert.equal(rows.accepted.serviceTierApplied,false)
  assert.equal(view.total,39)
  assert.equal(view.cached,21)
  assert.equal(view.budgetTokens,18)
})

test('a restart before retransmission preserves usage for the partial output attempt', () => {
  const at = '2026-01-01T00:00:00Z'
  const stage = 'execute'
  const attemptId = 'partial'
  const usage = { input_tokens: 10, cached_input_tokens: 7, output_tokens: 3 }
  const requestedRuntime = { stage, provider: 'codex', serviceTier: 'fast', requestedServiceTier: 'fast', serviceTierApplied: true }
  const task = makeSut({ status: 'interrupted', tokens: 13, results: [{ stage, attemptId, at, usage, requestedRuntime }] })
  const events = [
    { type: 'stage_started', at, data: { stage } },
    { type: 'runtime_selected', at, data: { ...requestedRuntime, attemptId } },
    { type: 'model', at, data: { type: 'usage', usage } },
    { type: 'stage_output_recorded', at, data: { stage } },
    { type: 'output_incomplete', at, status: 'queued', data: { missing: ['next.txt'], retry: true } },
    { type: 'interrupted_on_restart', at, status: 'interrupted' },
  ]

  const report = taskUsage(task, events)
  assert.deepEqual(taskUsage(task, events.filter(isStageUsageEvent)), report)
  assert.equal(report.stages.length, 1)
  const [attempt] = report.stages
  assert.equal(attempt.attemptId, attemptId)
  assert.equal(attempt.reason, undefined)
  assert.equal(attempt.provider, 'codex')
  assert.equal(attempt.serviceTier, 'fast')
  assert.deepEqual(attempt.usage, { input: 10, cached: 7, uncached: 3, output: 3, total: 13 })
  assert.equal(report.total, 13)
  assert.equal(report.unattributed, 0)
})

test('expanding a focused review closes its usage attempt before a restart', () => {
  const at = '2026-01-01T00:00:00Z'
  const usage = { input_tokens: 10, cached_input_tokens: 7, output_tokens: 3 }
  const runtime = { provider: 'codex', serviceTier: 'fast', requestedServiceTier: 'fast', serviceTierApplied: true }
  const task = makeSut({ tokens: 13, results: [], limits: { tokenBasis: 'uncached_output' } })
  const restart = { type: 'interrupted_on_restart', at }
  const events = [
    { type: 'stage_started', at, data: { stage: 'review' } },
    { type: 'runtime_selected', at, data: { ...runtime, stage: 'review', attemptId: 'focused' } },
    { type: 'model', at, data: { type: 'usage', usage } },
    { type: 'continuation_review_expanded', at, data: { reason: 'Full review required' } },
    restart,
  ]
  const report = taskUsage(task, events)
  assert.deepEqual(report, taskUsage(task, events.filter(isStageUsageEvent)))
  assert.equal(report.stages.length, 1)
  const [focused] = report.stages
  assert.equal(focused.attemptId, 'focused')
  assert.equal(focused.reason, undefined)
  assert.equal(focused.provider, 'codex')
  assert.equal(focused.serviceTier, 'fast')
  assert.equal(focused.serviceTierApplied, true)
  assert.deepEqual(focused.usage, { input: 10, cached: 7, uncached: 3, output: 3, total: 13 })
  assert.equal(report.total, 13)
  assert.equal(report.budgetTokens, 6)
  assert.equal(report.unattributed, 0)

  const resumedEvents = [...events,
    { type: 'stage_started', at, data: { stage: 'quality' } },
    { type: 'runtime_selected', at, data: { ...runtime, stage: 'quality', attemptId: 'full' } },
    { type: 'model', at, data: { type: 'usage', usage } },
    restart,
  ]
  const resumed = taskUsage(task, resumedEvents)
  assert.deepEqual(resumed, taskUsage(task, resumedEvents.filter(isStageUsageEvent)))
  assert.deepEqual(resumed.stages.map(({ attemptId, reason }) => [attemptId, reason]),
    [['focused', undefined], ['full', 'interrupted_on_restart']])
  assert.equal(resumed.total, 26)
  assert.equal(resumed.cached, 14)
})

test('clarity and fixture checks reach simplify execution and independent design reviews', () => {
  const frozen = {files:[{path:'.codex/skills/repo-simplify/SKILL.md',content:'Project conventions'}]}
  const prompt = (profile,stage) => stagePrompt({profile,results:[]},{skills:{}},frozen,stage,{},[])
  for (const [profile,stage] of [['feature','simplify'],['simplify','execute'],['feature','quality'],['feature','review']]) {
    const text = prompt(profile,stage)
    assert.match(text,/names at their call sites/)
    assert.match(text,/existing compatible fakes/)
    assert.match(text,/direct consumers, ownership and nearby precedents/)
  }
  assert.doesNotMatch(prompt('feature','plan'),/names at their call sites/)
})

test('usage distribution excludes only verified cache and counts measured activities',async()=>{
  const {usageDistribution}=await import('../src/usage.mjs')
  const usage=taskUsage(makeSut({tokens:1250000,results:[{stage:'review',usage:{input_tokens:1200000,cached_input_tokens:1100000,output_tokens:50000}}]}))
  const [overall,review]=usageDistribution([{profile:'review',usage},{profile:'other',usage:{total:0}}])
  assert.equal(overall.activities,1)
  assert.equal(review.total.atLeastMillion,1)
  assert.equal(review.uncachedAndOutput.atLeastMillion,0)
  assert.equal(review.uncachedAndOutput.median,150000)
})

test('repeated PR summaries retain the baseline and reference the first exact occurrence',()=>{
  const summary='same result '.repeat(200)
  const task=makeSut({kind:'pr-fix',profile:'feature',results:['one','two'].map(baseline=>({stage:'execute',baseline,result:{summary}}))})
  const prompt=stagePrompt(task,{},{files:[]},'review',{},[])
  const context=JSON.parse(prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  assert.equal(context.results[0].summary,summary)
  assert.equal(context.results[1].summary,'See TASK.results[0].summary.')
  assert.equal(context.results[1].baseline,'two')
  assert.equal(task.results[1].result.summary,summary)
})
