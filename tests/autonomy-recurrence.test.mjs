import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { makeSut } from './parity-fixture.mjs'
import { createClient } from '../factory/client-setup.mjs'
import { dispatch } from '../factory/assistant-actions.mjs'
import { writeJson } from '../src/files.mjs'
import { stageCalls, budgetStop } from '../src/usage.mjs'
import { recurringFindings } from '../src/workflows.mjs'

const impact = {status:'not_applicable',reason:'Internal fixture change',paths:[],targets:[],evidence:['file.txt']}
const output = (extra={}) => ({summary:'Check the fixture rules',paths:[],questions:[],findings:[],proposals:[],
  validationGaps:[],documentation:{openApi:impact,other:impact},...extra})
const explanation = {objective:'Correct the fixture rules',changes:'Corrected the selected rules',
  decisions:'Keep the approved scope',flow:'Apply each correction before review',
  troubleshooting:'Compare the recorded findings',validation:'Synthetic review only',
  risks:'No live provider validation',questions:'Which rules changed?'}
const common = 'tests/common.test.mjs'
const rules = [
  {rootCauseKey:'negative-stock',symbol:'reserve',reason:'Negative quantities increase available stock',
    reproduction:'Reserve negative quantities and observe increased stock instead of rejection',
    observation:'Negative quantities increase stock',broken:'quantity => 10 - quantity',fixed:'quantity => quantity < 0 ? null : 10 - quantity'},
  {rootCauseKey:'duplicate-invoice',symbol:'charge',reason:'Duplicate invoices trigger repeated charges',
    reproduction:'Submit duplicate invoices and observe repeated charges instead of one payment',
    observation:'Duplicate invoices produce repeated charges',broken:'paid => true',fixed:'paid => !paid'},
  {rootCauseKey:'expired-coupon',symbol:'discount',reason:'Expired coupons reduce the order total',
    reproduction:'Apply expired coupons and observe a reduced total instead of the original price',
    observation:'Expired coupons reduce the total',broken:'expired => 5',fixed:'expired => expired ? 0 : 5'},
]

function scenario(layout) {
  const files = rules.map(rule => layout === 'implementation' ? 'rules.mjs' : rule.symbol+'.mjs')
  const findings = rules.map((rule,index) => {
    const {rootCauseKey,symbol,reason,reproduction,observation} = rule
    const location = files[index]+':'+(layout === 'implementation' ? index+1 : 1)
    return {rootCauseKey,title:reason,reason,reproduction,location:location+' '+symbol,
      evidence:[location,observation],recommendation:'Correct '+symbol+' and cover the failing input',
      remediationSkill:'repo-execute',severity:'required',disposition:'must_fix_in_scope',
      repairPaths:[files[index],...(layout === 'shared test' ? [common] : [])]}
  })
  const paths = [...new Set(findings.flatMap(item => item.repairPaths))]
  const change = (selected,round) => output({paths:selected,proposals:[{title:'Update fixture rules',
    reason:'Correct the selected behavior',changes:selected.map(path => ({path,content:path === common
      ? 'export const coveredRules = '+round+'\n'
      : rules.flatMap((rule,index) => files[index] === path
        ? ['export const '+rule.symbol+' = '+(index < round ? rule.fixed : rule.broken)] : []).join('\n')+'\n'}))}]})
  return {paths,findings,change}
}

function withInput(item,name,container) {
  return {...item,reason:item.reason+' for '+name+(container ? ' in '+container : ''),
    reproduction:item.reproduction+' for '+name,evidence:[item.evidence[0],item.evidence[1]+' for '+name]}
}

function withReportLabels(item,name,container,source,report) {
  const finding = withInput(item,name,container)
  finding.reproduction += ' from '+source
  finding.evidence[1] += ' in '+report
  return finding
}

function withObservedContainer(item,name,container) {
  const finding = withInput(item,name,container)
  finding.evidence[1] += ' in '+container
  return finding
}

function stockFailure(item,moved,extraEvidence=[]) {
  const ref = moved ? 'rules.mjs:3' : 'rules.mjs:1'
  return {...item,rootCauseKey:moved ? 'renamed-rule' : item.rootCauseKey,
    location:ref+(moved ? ' allocate' : ' reserve'),
    reason:moved ? 'Negative amounts raise stock' : 'Negative quantities increase stock',
    reproduction:moved ? 'Allocate negative amounts and observe higher stock' :
      'Reserve negative quantities and observe increased stock',
    evidence:[ref,'Stock rose from ten to eleven',...extraEvidence]}
}

async function fixture(t,fullAuto,{layout='implementation',limits={},third=items=>[items[2]],noProgress=false,
  firstFinding=item=>item,partialHistory=false,missingCorrection=false}={}) {
  const {paths,findings,change} = scenario(layout)
  const initial = [firstFinding(findings[0])]
  if (partialHistory) initial.push({...findings[0],rootCauseKey:'invalid-reservation-result',
    title:'Invalid reservations return a balance',reason:'Invalid reservations return a balance instead of null',
    reproduction:'Submit invalid reservations with a negative amount and inspect the returned balance',
    evidence:[findings[0].evidence[0],'Invalid reservations return a balance']})
  const results = [output({paths}),change(paths,0),output(),output(),output({findings:initial}),
    change(findings[0].repairPaths,1),output(),output(),output({findings:[findings[1]]}),
    noProgress ? output() : change(findings[1].repairPaths,2),output(),output(),
    output({findings:third(structuredClone(findings))}),change(findings[2].repairPaths,3),
    output(),output(),output(),output(),output({paths,understanding:explanation})]
  const sut = makeSut(t,results,async()=>({status:'ready'}))
  const {app,project,repository,calls} = sut
  const projectId = project.id
  const command = (...args) => app.command(...args)
  const read = id => app.store.get('tasks',id)
  const wait = async id => {
    for (let i=0;i<500;i++) {
      const task = read(id)
      if (!app.workflows.active.has(id) && !['queued','running'].includes(task.status)) return task
      await delay(20)
    }
    assert.fail('The synthetic activity did not settle')
  }
  await command('task.validation-check',{id:sut.task.id})
  for (const skill of ['repo-simplify','repo-delivery-understanding']) {
    const directory = join(repository,'.codex','skills',skill)
    mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Synthetic procedure for '+skill)
  }
  app.projects.save({...project,instructionPaths:['AGENTS.md','.codex/skills']})
  const settings = {projectId,profile:'feature',limits:{maxAttempts:19,maxCallsPerProvider:19,maxRemediationRounds:3,...limits}}
  const preview = await command('settings.activity-preview',settings)
  await command('settings.activity-apply',{...settings,digest:preview.digest,confirm:true})

  // Stop only at the decision under test. The first two rounds use normal conduct.
  const conduct = app.workflows.conduct.bind(app.workflows)
  const gate = t.mock.method(app.workflows,'conduct',task => {
    if (task.status === 'awaiting_findings_decision' && task.remediationRounds === 2) return
    return conduct(task)
  })
  const goal = 'Correct the inventory, invoice and coupon rules'
  let id, policy
  if (fullAuto) {
    const client = createClient(app.store.root,'manual')
    writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
    const ctx = {command,client,administrativeRoot:app.store.root,scope:()=>[projectId],
      ui:{tr:(_,en)=>en,confirm:()=>assert.fail('Unexpected local prompt')}}
    policy = await command('full-auto.preview',{projectId,client,paths})
    const enabled = await command('full-auto.enable',{projectId,digest:policy.digest,confirm:true})
    assert.equal(enabled.status,'active')
    const started = await dispatch(ctx,'factory_full_auto',{projectId,goal})
    assert.equal(started.started,true,started.reason)
    id = started.id
  } else {
    const selection = await command('task.limits-preview',{projectId,profile:'feature'})
    const draft = await command('task.create',{projectId,profile:'feature',goal,createWorkspace:true,revision:'develop',
      autoConduct:true,requestedConduct:'automatic',lintBeforeReview:true,splitPolicy:false,
      limits:selection.limits,limitSelection:{digest:selection.digest,overrides:{}}})
    id = draft.id
    await command('task.validation-check',{id})
    await command('task.start',{id})
    const planned = await wait(id)
    assert.equal(planned.status,'awaiting_plan_approval',planned.error)
    await command('task.approve-plan',{id,digest:planned.plan.digest,note:'Approve the synthetic rule changes',conduct:'automatic'})
  }
  const before = await wait(id)
  gate.mock.restore()
  assert.equal(before.status,'awaiting_findings_decision',before.error || before.automaticHold)
  assert.equal(before.stage,'quality')
  if (limits.maxAttempts===13 || limits.maxCallsPerProvider===13) {
    const markers=()=>app.store.events(id).filter(e=>e.type==='automatic_capacity_shortfall')
    assert.equal(before.remediationRounds,1)
    assert.equal(before.findingDecisions.length,1)
    assert.equal(before.attempts,9)
    assert.equal(before.automaticHold,undefined)
    assert.equal(markers().length,1)
    assert.equal(markers()[0].data.minimumAttempts,15)
    assert.equal((await command('task.inspect',{id})).budget.projection.minimumAttempts,15)
    conduct(read(id)); conduct(read(id))
    await wait(id)
    assert.equal(markers().length,1)
    assert.deepEqual(read(id),before)
    assert.equal(calls.length,9)
    assert.deepEqual(stageCalls(app.store.stageUsageEvents(id)),{codex:9})
    return {before}
  }
  assert.equal(before.remediationRounds,2)
  assert.equal(before.findingDecisions.length,2)
  assert.equal(before.attempts,13)
  assert.equal(before.automaticHold,undefined)
  assert.deepEqual(before.results.map(row=>row.stage),['plan','execute','simplify','documentation-check','quality',
    'remediate','simplify','documentation-check','quality','remediate','simplify','documentation-check','quality'])
  const assertCallCounts = expected => {
    assert.equal(calls.length,expected)
    assert.deepEqual(stageCalls(app.store.stageUsageEvents(id)),{codex:expected})
  }
  assertCallCounts(13)
  for (const [index,decision] of before.findingDecisions.entries()) {
    const review = before.results[4+index*4]
    assert.equal(decision.baseline,review.baseline)
    assert.deepEqual(decision.ids,review.result.findings.map(item=>item.id))
    assert.deepEqual(decision.rootCauses,(index === 0 ? initial : [findings[1]]).map(item=>item.rootCauseKey))
    if (fullAuto) {
      assert.equal(decision.actor,'full_auto_policy')
      assert.equal(decision.policyDigest,policy.digest)
      assert.equal(decision.planDigest,before.plan.digest)
      assert.ok(decision.findingDigest)
    }
  }
  if (partialHistory) {
    const reviews = before.results.filter(row=>row.stage==='quality')
    assert.equal(reviews.length,3)
    assert.equal(reviews[2].baseline,before.baseline)
    const selected = reviews[0].result.findings
    const current = reviews[2].result.findings[0]
    assert.equal(selected.length,2)
    assert.equal(before.findingDecisions[0].ids.length,2)
    // The independent coupon clears both complete decisions before truncation.
    assert.deepEqual(recurringFindings(before,[findings[2]]),[])
    // Preserve the original decision and its receipts while losing one selected finding.
    assert.equal(selected.pop().id,before.findingDecisions[0].ids[1])
    assert.equal(selected[0].id,before.findingDecisions[0].ids[0])
    assert.equal(before.findingDecisions[0].paths.some(path=>current.repairPaths.includes(path)),false)
  }
  if (missingCorrection) {
    // Keep the original finding, decision and later stages intact.
    const [removed] = before.results.splice(5,1)
    assert.equal(removed.stage,'remediate')
    assert.equal(removed.baseline,before.findingDecisions[0].baseline)
    assert.ok(removed.result.proposals.length)
  }
  if (partialHistory || missingCorrection) app.store.put('tasks',before)
  const run = async () => { conduct(read(id)); return wait(id) }
  const cycles = () => app.store.events(id).filter(event=>event.type==='remediation_cycle_detected')
  return {app,id,before,paths,run,cycles,assertCallCounts,policy,repository}
}

function unchanged(before,after) {
  assert.deepEqual(after.findingDecisions,before.findingDecisions)
  assert.equal(after.baseline,before.baseline)
  assert.deepEqual(after.plan,before.plan)
  assert.deepEqual(after.limits,before.limits)
  assert.deepEqual(after.fullAuto,before.fullAuto)
  assert.deepEqual(after.proposalIds,before.proposalIds)
  assert.equal(after.remediationRounds,2)
  assert.equal(after.attempts,13)
}

for (const fullAuto of [false,true]) {
  const mode = fullAuto ? 'Full Auto' : 'AutoConduct'
  for (const variant of ['implementation','shared test','disjoint','shared article']) {
    const layout = variant==='shared article' ? 'implementation' : variant
    test(mode+' continues an independent third correction with '+variant+' paths',async t=>{
      const {app,before,paths,run,cycles,assertCallCounts,policy,repository} = await fixture(t,fullAuto,{layout,
        firstFinding:f=>variant==='shared article' ? {...f,evidence:[f.evidence[0],'The '+f.evidence[1].toLowerCase()]} : f})
      const current = before.results.at(-1).result.findings[0]
      const overlap = before.findingDecisions.map(row=>row.paths.filter(path=>current.repairPaths.includes(path)))
      const shared = layout === 'implementation' ? ['rules.mjs'] : layout === 'shared test' ? [common] : []
      assert.deepEqual(overlap,[shared,shared])
      const after = await run()
      assert.equal(after.status,'ready_for_manual_review',after.error || after.automaticHold)
      assert.equal(after.remediationRounds,3)
      assert.equal(after.attempts,19)
      assertCallCounts(19)
      assert.equal(cycles().length,0)
      assert.deepEqual(after.results.slice(13).map(row=>row.stage),
        ['remediate','simplify','documentation-check','quality','review','understanding'])
      assert.deepEqual(after.findingDecisions.slice(0,2),before.findingDecisions)
      const decision = after.findingDecisions[2]
      assert.deepEqual(decision.ids,[current.id])
      assert.deepEqual(decision.paths,current.repairPaths)
      assert.equal(decision.baseline,before.baseline)
      assert.deepEqual(after.plan,before.plan)
      assert.deepEqual(after.plan.paths,paths)
      assert.equal(after.plan.approval.digest,after.plan.digest)
      assert.deepEqual(after.limits,before.limits)
      assert.deepEqual(after.fullAuto,before.fullAuto)
      if (fullAuto) {
        assert.equal(decision.actor,'full_auto_policy')
        assert.equal(decision.policyDigest,policy.digest)
        assert.equal(decision.planDigest,after.plan.digest)
        assert.equal(decision.runId,after.fullAuto.runId)
        assert.ok(decision.findingDigest)
      }
      assert.equal(after.lintBeforeReview,true)
      assert.equal(after.lintEvidence.baseline,after.baseline)
      assert.equal(after.understanding.baseline,after.baseline)
      assert.equal(after.finalDigest,after.baseline)
      assert.match(readFileSync(join(after.cwd,current.repairPaths[0]),'utf8'),/expired \? 0 : 5/)
      assert.equal(readFileSync(join(repository,'file.txt'),'utf8'),'before')
      assert.equal(app.store.list('deliveries').length,0)
    })
  }

  const renamed = (original,current) => ({...original,rootCauseKey:'renamed-rule',title:'A different title',
    location:current.location,repairPaths:current.repairPaths})
  const repeatedReason = /^Repeated or unresolved required finding\./
  const uncertainReason = /^Uncertain recurrence:/
  for (const [label,options,previous,causes,expectedReason] of [
    ['renamed source with extra observation label',{firstFinding:item=>withObservedContainer(item,'units','cart depot'),
      third:([first])=>[{...withObservedContainer(first,'amount','basket outlet'),rootCauseKey:'renamed-rule'}]},[0],['renamed-rule'],uncertainReason],
    ['stable cause',{third:([first,,last])=>[{...last,rootCauseKey:first.rootCauseKey}]},[0],['negative-stock'],repeatedReason],
    ['renamed equivalent across files',{layout:'disjoint',third:([first,,last])=>[renamed(first,last)]},[0],['renamed-rule'],repeatedReason],
    ['renamed compound input',{firstFinding:item=>withInput(item,'quantity_input'),
      third:([first])=>[{...withInput(first,'requested_amount'),rootCauseKey:'renamed-rule'}]},[0],['renamed-rule']],
    ['repeated input labels',{firstFinding:item=>withInput(item,'quantity input'),
      third:([first])=>[{...withInput(first,'requested amount'),rootCauseKey:'renamed-rule'}]},[0],['renamed-rule']],
    ['one observed label and a renamed container',{firstFinding:item=>withInput(item,'units','cart'),
      third:([first])=>[{...withInput(first,'amount','basket'),rootCauseKey:'renamed-rule'}]},[0],['renamed-rule']],
    ['renamed input and observed container',{firstFinding:item=>withObservedContainer(item,'units','cart'),
      third:([first])=>[{...withObservedContainer(first,'amount','basket'),rootCauseKey:'renamed-rule'}]},
      [0],['renamed-rule'],uncertainReason],
    ['repeated input labels and an unobserved container',{firstFinding:item=>withInput(item,'quantity input','cart'),
      third:([first])=>[{...withInput(first,'requested amount','basket'),rootCauseKey:'renamed-rule'}]},
      [0],['renamed-rule'],uncertainReason],
    ['renamed labels with the same corroborated stock failure',{
      firstFinding:item=>withReportLabels(item,'quantity input','cart','form','ledger'),
      third:([first])=>[{...withReportLabels(first,'requested amount','basket','panel','journal'),rootCauseKey:'renamed-rule'}]},
      [0],['renamed-rule'],uncertainReason],
    ['renamed labels with the same stock failure and a paraphrased observation',{
      firstFinding:item=>withReportLabels({...item,evidence:[item.evidence[0],'Inventory rose from ten to eleven']},'quantity input','cart','form','ledger'),
      third:([first])=>[{...withReportLabels({...first,evidence:[first.evidence[0],'Inventory rose from ten to eleven']},'requested amount','basket','panel','journal'),rootCauseKey:'renamed-rule'}]},
      [0],['renamed-rule'],uncertainReason],
    ['repeated input labels moved across files',{layout:'disjoint',firstFinding:item=>withInput(item,'quantity input','cart'),
      third:([first,,last])=>[renamed(withInput(first,'requested amount','basket'),last)]},
      [0],['renamed-rule'],uncertainReason],
    // The same input evidence distinguishes both stock reports from the intervening invoice failure.
    ['moved citation with identical observations',{firstFinding:item=>stockFailure(item,false,['Negative input']),
      third:([first])=>[stockFailure(first,true,['Negative input'])]},[0],['renamed-rule']],
    ['renamed equivalent with partial history across files',{layout:'disjoint',partialHistory:true,
      third:([first,,last])=>[renamed(first,last)]},[0],['renamed-rule'],uncertainReason],
    ['unverified independence with partial history across files',{layout:'disjoint',partialHistory:true},
      [0],['expired-coupon'],uncertainReason],
    ['insufficient reopening evidence',{layout:'disjoint',third:([first,,last])=>[
      {...renamed(first,last),evidence:[last.evidence[0]],reopeningEvidence:'The citation moved to another file'}]},
      [0,1],['renamed-rule'],uncertainReason],
    ['mixed selection',{third:([,second,last])=>[last,renamed(second,last)]},[1],['renamed-rule']],
    ['missing failure evidence',{third:([,,last])=>[{...last,evidence:[],reproduction:''}]},[0,1],['expired-coupon']],
    // The coupon observation cannot corroborate the stock reproduction against either prior decision.
    ['unchanged invariant',{third:([first,,last])=>[{...last,reproduction:first.reproduction}]},[0,1],['expired-coupon']],
    ['missing correction result',{missingCorrection:true},[0],['expired-coupon'],uncertainReason],
    ['no correction progress',{noProgress:true},[1],['expired-coupon'],repeatedReason],
  ]) {
    test(mode+' holds the complete selection for '+label,async t=>{
      const {before,run,cycles,assertCallCounts} = await fixture(t,fullAuto,options)
      const held = await run()
      unchanged(before,held)
      assert.equal(held.status,'awaiting_findings_decision')
      assert.equal(held.stage,'quality')
      const context = held.automaticHoldContext
      assert.equal(context.kind,'recurring_findings')
      assert.equal(context.message,held.automaticHold)
      if (expectedReason) assert.match(context.message,expectedReason)
      assert.deepEqual(context.causes,causes)
      assert.equal(context.baseline,before.baseline)
      assert.equal(context.round,2)
      assert.deepEqual(context.previous,previous.map(index=>{
        const {baseline,ids} = before.findingDecisions[index]
        return {baseline,ids}
      }))
      assert.equal(context.strategy.length,1)
      assert.equal(cycles().length,1)
      assert.equal(cycles()[0].data.message,context.message)
      const repeated = await run()
      unchanged(held,repeated)
      assert.deepEqual(repeated.automaticHoldContext,context)
      assert.equal(cycles().length,1)
      assertCallCounts(13)
    })
  }

  for (const [label,limits] of [['rounds',{maxRemediationRounds:2}],['attempts',{maxAttempts:13}],
    ['provider calls',{maxCallsPerProvider:13}]]) {
    test(mode+' respects exhausted '+label+' without classifying independent causes as recurring',async t=>{
      if (label!=='rounds') {
        const {before}=await fixture(t,fullAuto,{limits})
        assert.equal(before.stage,'quality')
        // Confirm the exact hard stop against real usage from a separate 13-call fixture.
        const history=await fixture(t,fullAuto)
        const capped={...history.before,limits:{...history.before.limits,...limits}}
        assert.equal(budgetStop(capped,history.app.store.stageUsageEvents(history.id),'codex'),
          label==='attempts'?'attempts':'provider_calls')
        history.assertCallCounts(13)
        return
      }
      const {before,run,cycles,assertCallCounts} = await fixture(t,fullAuto,{limits})
      const after = await run()
      unchanged(before,after)
      assert.equal(after.status,'awaiting_findings_decision')
      assert.equal(cycles().length,0)
      assertCallCounts(13)
    })
  }

  for (const [label,alter] of [
    ['stale approval',task=>{task.plan.approval.digest='stale'}],
    ['changed plan',task=>{task.plan.summary='Unapproved replacement'}],
    ['stale review baseline',task=>{task.results.at(-1).baseline='stale'}],
    ['workspace drift',task=>writeFileSync(join(task.cwd,'rules.mjs'),'// External fixture change\n')],
    ['partial review',task=>Object.assign(task.results.at(-1).result.reviewAssessment,
      {objectiveGate:'partial',remainingChecks:['Inspect the remaining operation']})],
    ['missing delegation',task=>{task.delegateProposals=false}],
    ['unapproved path',task=>{task.results.at(-1).result.findings[0].repairPaths.push('outside.mjs')}],
    ['existing hold',task=>{task.automaticHold='Operator decision pending'}],
  ]) {
    test(mode+' refuses another correction with '+label,async t=>{
      const {app,id,before,run,cycles,assertCallCounts} = await fixture(t,fullAuto)
      const altered = structuredClone(before)
      alter(altered)
      app.store.put('tasks',altered)
      const after = await run()
      unchanged(altered,after)
      assert.equal(after.status,'awaiting_findings_decision')
      if (altered.automaticHold) assert.equal(after.automaticHold,altered.automaticHold)
      assert.equal(cycles().length,0)
      assertCallCounts(13)
      assert.equal(app.store.get('tasks',id).remediationRounds,2)
    })
  }
}

test('a renamed operation and moved citation cannot distinguish an identical stock observation',t=>{
  const {task} = makeSut(t)
  const {findings,change} = scenario('implementation')
  const original = {...stockFailure(findings[0],false),id:'original'}
  const moved = {...stockFailure(findings[0],true),id:'moved'}
  task.findingDecisions = [{decision:'remediate',baseline:'original',ids:[original.id],
    rootCauses:[original.rootCauseKey],paths:original.repairPaths}]
  task.results = [{stage:'quality',baseline:'original',result:output({findings:[original]})},
    {stage:'remediate',baseline:'original',result:change(original.repairPaths,1)},
    {stage:'quality',baseline:task.baseline,result:output({findings:[moved]})}]
  assert.deepEqual(original.evidence.slice(1),moved.evidence.slice(1))
  assert.notEqual(original.evidence[0],moved.evidence[0])
  assert.deepEqual(recurringFindings(task,[moved]),[moved.rootCauseKey])
})

test('legacy keys, incomplete selections and contradictory progress remain conservative',t=>{
  const {task} = makeSut(t)
  const {findings,change} = scenario('implementation')
  const [first,second,current] = findings
  first.id = 'first'
  second.id = 'second'
  current.id = 'current'
  task.findingDecisions = [{decision:'remediate',rootCauses:[first.rootCauseKey]}]
  assert.deepEqual(recurringFindings(task,[first]),[first.rootCauseKey])
  assert.deepEqual(recurringFindings(task,[current]),[current.rootCauseKey])
  const decision = {decision:'remediate',baseline:'original',ids:['first','second'],
    rootCauses:[first.rootCauseKey,second.rootCauseKey],paths:['rules.mjs']}
  task.findingDecisions = [decision]
  task.results = [{stage:'quality',baseline:'original',result:output({findings:[first,second]})},
    {stage:'remediate',baseline:'original',result:change(['rules.mjs'],2)},
    {stage:'quality',baseline:task.baseline,result:output({findings:[current]})}]
  assert.deepEqual(recurringFindings(task,[current]),[])
  task.results[0].result.findings.pop()
  assert.deepEqual(recurringFindings(task,[current]),[current.rootCauseKey])
  task.results[0].result.findings.push(second)
  task.results.at(-1).result.reviewAssessment = {priorFindings:[{rootCauseKey:first.rootCauseKey,status:'persists'}]}
  assert.deepEqual(recurringFindings(task,[current]),[current.rootCauseKey])
  assert.deepEqual(recurringFindings(task,[{...current,severity:'optional'}]),[])
})
