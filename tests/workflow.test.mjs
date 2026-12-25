import {installFixtureCli} from './native-cli-fixture.mjs'
import {Model, stagePrompt} from '../src/model.mjs'
import { pluginManifestPath, verifiedPluginVersion } from '../src/plugin-version-evidence.mjs'
import { workspaceContext } from '../src/workspace-context.mjs'
import { operationIndex } from '../src/change-evidence.mjs'
import { withContract } from './contract-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, readdirSync, chmodSync, linkSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Store } from '../src/store.mjs'
import { Projects } from '../src/projects.mjs'
import { Workflows, approvedWorkflowRead } from '../src/workflows.mjs'
import { Checkpoints, genericAnswer, normalizeQuestion, repeatedPlannerQuestions, uniqueQuestions } from '../src/checkpoints.mjs'
import { localProviderConsent } from '../src/local-provider-consent.mjs'
import { prepareProposal, decideProposal, proposalDigest } from '../src/proposals.mjs'
import { createReadOnlyTools } from '../src/factory-read-mcp.mjs'
import { assessActivityLint } from '../src/activity-lint.mjs'
import { taskUsage } from '../src/usage.mjs'
import { validateTestRecipes } from '../src/focused-tests.mjs'
import { ScopeDecisions } from '../src/scope-decisions.mjs'
import { TaskRecovery } from '../src/task-recovery.mjs'
import { productImprovements } from '../src/product-improvements.mjs'
import { handoffSummary, reviewReport } from '../src/review-report.mjs'
import { profiles } from '../src/profiles.mjs'
import { digest, workspaceDigest } from '../src/files.mjs'

function makeSut(t, results, withSkill = true, stageResults = {}, prepareRepository = null, repositoryPath = 'repository') {
  const root = mkdtempSync(join(tmpdir(), 'engineer-factory-flow-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const store = new Store(join(root, 'data'))
  const repository = join(root, repositoryPath); mkdirSync(repository)
  execFileSync('git', ['init', repository], { stdio: 'ignore' })
  writeFileSync(join(repository, 'AGENTS.md'), 'Project instructions')
  writeFileSync(join(repository, 'file.txt'), 'before')
  for (const name of ['repo-simplify','repo-delivery-understanding','fixture-instruction-improvement']) { mkdirSync(join(repository,'.codex/skills',name), {recursive:true}); writeFileSync(join(repository,'.codex/skills',name,'SKILL.md'), 'Fixture project procedure: '+name) }
  if (withSkill) { mkdirSync(join(repository, '.codex/skills/repo-openapi-docs'), { recursive: true }); writeFileSync(join(repository, '.codex/skills/repo-openapi-docs/SKILL.md'), 'Use verified HTTP contracts.') }
  prepareRepository?.(repository)
  execFileSync('git', ['-C', repository, 'add', '.'])
  execFileSync('git', ['-C', repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture'], { stdio: 'ignore' })
  const projects = new Projects(store)
  const project = projects.save({ repository, instructionsRoot: repository, instructionPaths: ['AGENTS.md', '.codex/skills'], skills: { propose: 'fixture-instruction-improvement' } })
  const workspace = projects.workspace(project.id, 'HEAD')
  const prompts = [], calls = []
  const model = { async run(input) {
    prompts.push(input.prompt)
    const stage = JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]).stage
    calls.push({stage,provider:input.project.provider,bytes:Buffer.byteLength(input.prompt,'utf8')})
    if (stageResults[stage]?.length) return { result: withContract(input, stageResults[stage].shift()), usage: null }
    if (stage === 'simplify') return { result: withContract(input,result({ summary: 'Current implementation has no evidenced redundant behavior.' })), usage: null }
    if (stage === 'understanding') return { result: result({ paths: ['file.txt'], understanding: explanation() }), usage: null }
    assert.ok(results.length, 'Unexpected model turn'); return { result: withContract(input,results.shift()), usage: null }
  } }
  const workflows = new Workflows(store, projects, model)
  return { root, repository, store, project, workspace, workflows, prompts, calls }
}
const explanation = () => ({ objective: 'Bounded fixture change', changes: 'file.txt: updated content', decisions: 'The approved scope selects this file.', flow: 'Read file.txt', troubleshooting: 'Compare the approved content with file.txt', validation: 'Fixture execution only; project CI pending', risks: 'Real runtime unverified', questions: 'Where does the behavior live? file.txt' })
const none = () => ({ status: 'not_applicable', reason: 'No affected documented contract', paths: [], targets: [], evidence: ['file.txt'] })
const documentation = () => ({ openApi: none(), other: none() })
const required = (path, target = 'GET /items') => ({ status: 'required', reason: 'Changed observable contract', paths: [path], targets: [target], evidence: ['file.txt'] })
const result = overrides => ({ documentation: documentation(), summary: 'Summary', paths: [], proposals: [], findings: [], validationGaps: ['Runtime validation pending'], ...overrides })
async function settled(sut, key, status) {
  for (let attempt = 0; attempt < (sut.waitAttempts || 100); attempt++) {
    const task = sut.store.get('tasks', key)
    if (task.status === status && !sut.workflows.active.has(key)) return task
    if (task.status === 'failed') throw new Error(task.error)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.fail('Expected task state: ' + status)
}

test('evidence submitted during quality survives completion and reaches code review', async t => {
  const sut = makeSut(t, [result({}),result({})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review with validation evidence'})
  const model = sut.workflows.model
  const run = model.run.bind(model)
  model.run = async input => {
    if (!sut.prompts.length) sut.workflows.evidence(task.id, {digest:task.baseline,category:'manual',status:'passed',reference:'Verified examples'})
    return run(input)
  }
  sut.workflows.enqueue(task.id)
  const completed = await settled(sut,task.id,'completed')
  assert.equal(completed.validationEvidence.length,1)
  assert.match(sut.prompts[1],/Verified examples/)
})

for(const stage of ['quality','review'])for(const statuses of [['passed'],['failed'],['failed','passed'],['failed','pending']]){
  test(`late ${statuses.join(' then ')} during ${stage} preserves evidence without repeating review`,async t=>{
    const sut=makeSut(t,[result({questions:[],validationGaps:[]}),result({questions:[],validationGaps:[]})])
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review synthetic late evidence'})
    const run=sut.workflows.model.run.bind(sut.workflows.model)
    const observed=[]
    sut.workflows.model.run=async input=>{
      const current=sut.store.get('tasks',task.id)
      observed.push(current.stage)
      const outcome=await run(input)
      if(current.stage===stage){
        outcome.result.reviewAssessment.verdict='approved'
        for(const status of statuses)sut.workflows.evidence(task.id,{digest:task.baseline,category:'manual',status,reference:'fixture-late'})
      }
      return outcome
    }
    sut.workflows.enqueue(task.id)
    const done=await settled(sut,task.id,'completed')
    assert.deepEqual(observed,['quality','review'])
    assert.equal(done.attempts,2)
    assert.deepEqual(done.validationEvidence.map(item=>item.status),statuses)
    const record=done.results.find(item=>item.stage===stage)
    const active=statuses.at(-1)==='failed'
    assert.equal(record.result.validationGaps.length,Number(active))
    assert.deepEqual(record.result.questions,[])
    assert.equal(record.result.reviewAssessment.verdict,active?'approved_with_conditions':'approved')
    assert.equal(done.results.length,2)
    const measured=measureWorkflow(sut,done)
    assert.deepEqual(measured.stages,['quality','review'])
    assert.equal(measured.reservations,2)
    assert.equal(measured.bytes,Buffer.byteLength(sut.prompts.join(''),'utf8'))
  })
}

test('missing review coverage gets one targeted correction before stage completion',async t=>{
  const sut=makeSut(t,[result({}),result({}),result({})])
  writeFileSync(join(sut.workspace.path,'file.txt'),'review this change')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Inspect changed files'})
  const run=sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run=async input=>{
    const outcome=await run(input)
    if(sut.prompts.length===1)outcome.result.reviewAssessment.coverage=[]
    return outcome
  }
  sut.workflows.enqueue(task.id)
  const done=await settled(sut,task.id,'completed')
  assert.equal(done.invalidOutputs.length,1)
  assert.match(sut.prompts[2],/matching scope in TASK.results/)
  assert.equal(done.results[0].reviewScopeDigest,done.results[1].reviewScopeDigest)
  assert.match(sut.prompts[1],/Missing review coverage: file.txt/)
  assert.deepEqual(done.results.map(record=>record.stage),['quality','review'])
})

test('read-only PR review completes both stages with unanswered questions and required findings', async t => {
  const finding = { title: 'Contract <mismatch>', severity: 'required', evidence: ['file.txt'], recommendation: 'Clarify with author' }
  const sut=makeSut(t,[result({questions:['Is the header required?'],findings:[finding]}),result({questions:['Which clients use this?'],findings:[]})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review another developer PR'})
  sut.workflows.enqueue(task.id)
  const completed=await settled(sut,task.id,'completed')
  assert.deepEqual(completed.results.map(item=>item.stage),['quality','review'])
  assert.equal(completed.answers.length,0)
  assert.equal(completed.proposalIds.length,0)
  const report=reviewReport(completed)
  const html=readFileSync(join(sut.store.root,'reports','review-'+task.id+'.html'),'utf8')
  assert.match(html,/Contract &lt;mismatch&gt;/)
  assert.match(html,/Which clients use this/)
  assert.match(html,/Ajustes necessários/)
  for(const prompt of sut.prompts){
    assert.match(prompt,/complementary read-only checklist/)
    assert.match(prompt,/Fixture project procedure: repo-simplify/)
  }
  assert.equal(report.complete,true);assert.equal(report.verdict,'Ajustes necessários')
  assert.deepEqual(report.questions,['Is the header required?','Which clients use this?'])
  assert.match(report.markdown,/Quality \/ QA/);assert.match(report.markdown,/Code review/)
  assert.match(sut.prompts[1],/Questions and required findings are report content/)
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
  assert.equal(reviewReport({...completed,status:'failed'}).complete,false)
})

test('implementation questions continue to block', async t => {
  const sut=makeSut(t,[result({questions:['Choose scope']})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Implement a bounded change'})
  sut.workflows.enqueue(task.id)
  await settled(sut,task.id,'awaiting_answers')
  assert.equal(sut.prompts.length,1)
  assert.equal(reviewReport(sut.store.get('tasks',task.id)),null)
})

test('all activity profiles preserve their entry gates and structured delivery contracts',async t=>{
  for(const profile of profiles){
    const analysis={decision:'keep_together',reason:'Cohesive fixture',baseRole:'Feature',evidence:['file.txt'],slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:['Optional author clarification']}
    const sut=makeSut(t,[result({paths:['file.txt'],featureAnalysis:analysis,pullRequest:{title:'Fixture PR',body:'Fixture change and validation'},questions:profile.target==='read'?['Author clarification']:[]}),result()])
    if(profile.id==='discovery'){mkdirSync(join(sut.repository,'.codex/skills/repo-feature-brainstorm'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-brainstorm/SKILL.md'),'Fixture discovery')}
    if(profile.id.startsWith('feature-')){mkdirSync(join(sut.repository,'.codex/skills/repo-'+profile.id),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-'+profile.id,'SKILL.md'),'Fixture analysis policy')}
    if(profile.id==='backlog-triage'){
      assert.throws(()=>sut.workflows.create({projectId:sut.project.id,profile:profile.id,goal:'Missing import'}),/cards importados/)
      continue // Full triage lifecycle uses the application import and remote snapshot fixture.
    }
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:profile.target==='workspace'?sut.workspace.id:null,profile:profile.id,goal:'Bounded '+profile.id})
    sut.workflows.enqueue(task.id)
    const done=await settled(sut,task.id,profile.id==='review-fix'?'ready_for_manual_review':profile.target==='workspace'?'awaiting_plan_approval':'completed')
    if(profile.target==='workspace'&&profile.id!=='review-fix'){assert.ok(done.plan.details.acceptanceCriteria.length);assert.ok(done.plan.details.rollbackPlan);assert.equal(done.plan.approval,undefined)}
    else {assert.equal(done.proposalIds.length,0);assert.equal(done.answers.length,0)}
    if(profile.id==='hotfix'){assert.equal(done.limits.maxRemediationRounds,1);assert.throws(()=>sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'hotfix',goal:'Incident',limits:{maxRemediationRounds:2}}),/uma rodada/)}
  }
})

test('partial static review finishes both read-only stages but remains incomplete',async t=>{
  const first=result()
  const sut=makeSut(t,[first,result()])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Complete bounded audit'})
  first.reviewAssessment={reviewedBaseline:task.baseline,verdict:'blocked',objectiveGate:'partial',remainingChecks:['Inspect consumer'],gates:['scope','architecture','security','reliability','contracts','tests','design'].map(name=>({name,status:'pending',reason:'Static inspection pending',evidence:[]})),coverage:[],priorFindings:[]}
  sut.workflows.enqueue(task.id)
  const done=await settled(sut,task.id,'incomplete')
  assert.deepEqual(done.results.map(item=>item.stage),['quality','review']);assert.equal(reviewReport(done).complete,false)
})

test('incomplete execution cannot silently advance or create proposals',async t=>{
  const sut=makeSut(t,[result({paths:['file.txt']}),result({deliveryDetails:{completedItems:['Partial analysis'],deviations:[],remainingWork:['Finish required behavior']},proposals:[{title:'Incomplete edit',reason:'Not ready',changes:[{path:'file.txt',content:'after'}]}]})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Bounded implementation'})
  sut.workflows.enqueue(task.id);const plan=await settled(sut,task.id,'awaiting_plan_approval');sut.workflows.approvePlan(task.id,plan.plan.digest,'Approve bounded fixture')
  const stopped=await settled(sut,task.id,'revision_required');assert.equal(stopped.stage,'execute');assert.equal(stopped.proposalIds.length,0)
  const event = sut.store.events(task.id).find(item => item.type === 'delivery_incomplete')
  assert.equal(event?.status, 'revision_required')
  assert.deepEqual(event.data, { stage: 'execute', remainingWork: ['Finish required behavior'] })
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
})

test('first plan approval binds the selected model to one task and checks both runner revisions', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt'] }), result({ proposals: [
    { title: 'Change', reason: 'Fixture', changes: [{ path: 'file.txt', content: 'after' }] }
  ] })])
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Fixture edit' })
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut, task.id, 'awaiting_plan_approval')
  const activityModel = { model: 'gpt-6.2-sol', reasoning: 'medium', serviceTier: 'fast' }
  const runnerChange = { from: planned.runtime.digest, to: 'updated-runner' }
  sut.workflows.runtime = { ...planned.runtime, digest: runnerChange.to }
  const approve = (digest, transition) => sut.workflows.approvePlan(task.id, digest, 'Approve exact plan and runner', activityModel, transition)
  assert.throws(() => approve(planned.plan.digest, { ...runnerChange, from: 'stale' }), /Runner change/)
  assert.throws(() => approve('stale', runnerChange), /Plan is not pending/)
  approve(planned.plan.digest, runnerChange)
  const actual = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.deepEqual(actual.results.at(-1).requestedRuntime, {
    stage:'execute', provider:'codex', ...activityModel, requestedServiceTier:'fast', serviceTierApplied:true, source:'activity',
  })
  assert.equal(sut.store.get('projects', task.projectId).activityModel, undefined)
  assert.deepEqual(actual.plan.approval.runnerChange, runnerChange)
})

test('a custom non-Codex step skips Codex readiness even with a Codex primary', async t => {
  const sut = makeSut(t, [result({ answerDetails: {
    shortAnswer: 'The fixture file contains before.',
    evidence: ['file.txt'], assumptions: [], unverified: [],
    recommendation: 'Use file.txt as the fixture baseline.',
  } })])
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'question', goal: 'Read the synthetic fixture' })
  task.customSteps = [{ stage: 'answer', provider: 'gemini', label: 'Fixture step', mode: 'read' }]
  task.project.providerPolicy = { provider: 'codex', stages: {} }
  sut.store.put('tasks', task)
  sut.workflows.decisions = { assertReady() { assert.fail('Unexpected Codex readiness') }, route() { assert.fail('Unexpected Codex routing') } }
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'completed')
  assert.equal(done.results[0].requestedRuntime.provider, 'gemini')
  assert.equal(done.results[0].requestedRuntime.model, null)
  assert.equal(done.results[0].requestedRuntime.serviceTier, null)
})

test('feature workflow requires plan and file approvals before both independent reviews', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt'] }), result({ proposals: [{ title: 'Change', reason: 'Approved goal', changes: [{ path: 'file.txt', content: 'after' }] }] }), result(), result(), result()],
    true, { simplify: [result({ proposals: [anchoredChange('file.txt', 'after', 'simplified')] })] })
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Change the file' })
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut, task.id, 'awaiting_plan_approval')
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'before')
  sut.workflows.approvePlan(task.id, planned.plan.digest, 'Approve scope')
  const implemented = await settled(sut, task.id, 'awaiting_changes_approval')
  const proposal = sut.store.get('proposals', implemented.proposalIds[0])
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'before')
  sut.workflows.decide(proposal.id, { decision: 'approve', digest: proposal.digest, note: 'Approve exact change' })
  const simplifying = await approveNext(sut, task.id)
  assert.equal(simplifying.stage, 'simplify')
  const completed = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(completed.results.map(item => item.stage), ['plan', 'execute', 'simplify', 'documentation-check', 'quality', 'review', 'understanding'])
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'simplified')
  assert.equal(readFileSync(join(sut.repository, 'file.txt'), 'utf8'), 'before')
})

test('instruction improvement waits for a distinct human decision', async t => {
  const sut = makeSut(t, [result({ proposals: [{ title: 'Clarify', reason: 'Accepted review', changes: [{ path: 'AGENTS.md', content: 'Improved instructions' }] }] })])
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'improvement', goal: 'Improve instructions' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.equal(readFileSync(join(sut.repository, 'AGENTS.md'), 'utf8'), 'Project instructions')
  const proposal = sut.store.get('proposals', pending.proposalIds[0])
  sut.workflows.decide(proposal.id, { decision: 'reject', digest: proposal.digest, note: 'Not sufficiently supported' })
  assert.equal(sut.store.get('tasks', task.id).status, 'completed')
  assert.equal(readFileSync(join(sut.repository, 'AGENTS.md'), 'utf8'), 'Project instructions')
})

test('invalid task data never allocates a workspace', t => {
  const sut=makeSut(t, [])
  const before=readdirSync(join(sut.store.root,'workspaces')).sort()
  const input={projectId:sut.project.id,profile:'feature',goal:'Bounded goal',createWorkspace:true,revision:'HEAD'}
  for(const change of [{goal:''},{limits:{minutes:999}},{dependencies:['missing']},{feedbackIds:['missing']}]) {
    assert.throws(()=>sut.workflows.create({...input,...change}))
    assert.deepEqual(readdirSync(join(sut.store.root,'workspaces')).sort(),before)
  }
  assert.equal(sut.store.list('tasks').length,0)
})

test('task creation coordinates clone ownership and leaves execution explicit', t => {
  const sut=makeSut(t, [])
  const task=sut.workflows.create({projectId:sut.project.id,profile:'feature',goal:'Bounded goal',createWorkspace:true,revision:'HEAD'})
  assert.equal(task.status,'draft')
  assert.ok(task.workspaceId)
  assert.notEqual(task.workspaceId,sut.workspace.id)
  assert.equal(sut.store.get('workspaces',task.workspaceId).path,task.cwd)
})

test('failed task persistence rolls back only the newly allocated clone', t => {
  const sut=makeSut(t, [])
  const before=readdirSync(join(sut.store.root,'workspaces')).sort()
  const put=sut.store.put.bind(sut.store)
  sut.store.put=(collection,value)=>{if(collection==='tasks')throw new Error('Injected write failure');return put(collection,value)}
  assert.throws(()=>sut.workflows.create({projectId:sut.project.id,profile:'feature',goal:'Bounded goal',createWorkspace:true,revision:'HEAD'}),/Injected write failure/)
  assert.deepEqual(readdirSync(join(sut.store.root,'workspaces')).sort(),before)
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
  assert.equal(readFileSync(join(sut.repository,'file.txt'),'utf8'),'before')
})

async function approveNext(sut, id) {
  const pending = await settled(sut, id, 'awaiting_changes_approval')
  const proposal = pending.proposalIds.map(id => sut.store.get('proposals', id)).find(item => item.status === 'pending')
  sut.workflows.decide(proposal.id, { decision: 'approve', digest: proposal.digest, note: 'Approve reviewed diff' })
  return pending
}
async function startPlanned(sut, profile = 'feature') {
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile, limits: { maxAttempts: 20 }, goal: 'Update contract and documentation' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id, pending.plan.digest, 'Approve documented scope')
  return task
}
const change = (path, content) => ({ title: 'Reconcile', reason: 'Approved contract', changes: [{ path, content }] })
test('workflow evidence requires a current local approval and exact checkout', t => {
  const sut = makeSut(t, [])
  const path = '.github/workflows/validate.yml', cwd = sut.workspace.path
  mkdirSync(join(cwd, '.github/workflows'), { recursive: true })
  writeFileSync(join(cwd, path), 'name: Fixture\n')
  const baseline = workspaceDigest(cwd), frozen = { digest: digest('fixture') }
  const legacyPlan = { paths: [path], baseline, instructionDigest: frozen.digest }
  const plan = { ...legacyPlan, workflowSha256: digest('name: Fixture\n') }
  plan.digest = digest(plan)
  const task = { cwd, baseline, plan, stage: 'execute', target: 'workspace', proposalIds: [] }
  const read = (current = task) => approvedWorkflowRead(sut.store, current, frozen, [path], { [path]: digest('name: Fixture\n') })
  assert.equal(read(), null)
  plan.approval = { actor: 'local_operator', digest: plan.digest, note: 'Approved fixture' }
  assert.equal(read().sha256, digest('name: Fixture\n'))
  assert.equal(approvedWorkflowRead(sut.store, task, frozen, [path], { [path]: digest('name: Other\n') }), null)
  legacyPlan.digest = digest(legacyPlan)
  legacyPlan.approval = { ...plan.approval, digest: legacyPlan.digest }
  assert.equal(read({ ...task, plan: legacyPlan }), null)
  plan.approval.actor = 'jira_policy'
  assert.equal(read(), null)
  plan.approval.actor = 'local_operator'
  plan.approval.digest = digest('stale')
  assert.equal(read(), null)
  plan.approval.digest = plan.digest
  plan.paths.push('unapproved')
  assert.equal(read(), null)
  plan.paths.pop()
  task.stage = 'review'
  assert.equal(read(), null)
  task.stage = 'execute'
  writeFileSync(join(cwd, path), 'name: Changed\n')
  assert.equal(read(), null)
})

for (const variant of ['visible', 'ignored replacement', 'ignored creation']) {
  test('execute binds workflow evidence before approval for ' + variant, async t => {
    const path = '.github/workflows/validate.yml'
    const sut = makeSut(t, [result({ paths: [path] }), result({ questions: ['Inspect workflow evidence?'] })])
    const cwd = sut.workspace.path, file = join(cwd, path)
    const original = 'name: Fixture\n', changed = 'name: Changed after approval\n'
    mkdirSync(join(cwd, '.github/workflows'), { recursive: true })
    if (variant !== 'visible') writeFileSync(join(cwd, '.gitignore'), '/' + path + '\n')
    if (variant !== 'ignored creation') writeFileSync(file, original)
    const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id,
      profile: 'feature', goal: 'Check protected workflow evidence' })
    sut.workflows.enqueue(task.id)
    const pending = await settled(sut, task.id, 'awaiting_plan_approval')
    assert.equal(pending.plan.workflowSha256, variant === 'visible' ? digest(original) : undefined)
    const { digest: planDigest, ...body } = pending.plan
    assert.equal(digest(body), planDigest)
    sut.workflows.concurrency = 0
    sut.workflows.approvePlan(task.id, planDigest, 'Approve fixture workflow scope')
    if (variant !== 'visible') writeFileSync(file, changed)
    assert.equal(workspaceDigest(cwd), pending.plan.baseline)
    const run = t.mock.method(sut.workflows.model, 'run')
    sut.workflows.concurrency = 1
    sut.workflows.pump()
    const held = await settled(sut, task.id, 'awaiting_answers')
    assert.equal(held.stage, 'execute')
    assert.equal(run.mock.callCount(), 1)
    const [input] = run.mock.calls[0].arguments
    const sent = JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
    assert.equal(sent.proposalBaseHashes[path], digest(variant === 'visible' ? original : changed))
    if (variant === 'visible') {
      assert.deepEqual(input.workflowRead, { path, sha256: digest(original), planDigest,
        baseline: pending.plan.baseline, stage: 'execute' })
    } else {
      assert.equal(input.workflowRead, null)
      const reader = createReadOnlyTools({ cwd, paths: [path], workflowRead: input.workflowRead })
      assert.throws(() => reader.call('read_file', { path }), /unavailable or stale/)
    }
  })
}

test('review reads the applied workflow only through a current approved receipt', t => {
  const sut=makeSut(t,[])
  const path='.github/workflows/validate.yml',cwd=sut.workspace.path
  const before='name: Original\n',after='name: Reviewed fixture\n'
  mkdirSync(join(cwd,'.github/workflows'),{recursive:true})
  writeFileSync(join(cwd,path),before)
  const frozen={digest:digest('fixture')}
  const plan={paths:[path],baseline:workspaceDigest(cwd),instructionDigest:frozen.digest}
  plan.digest=digest(plan)
  plan.approval={actor:'local_operator',digest:plan.digest,note:'Approve workflow fixture'}
  const task={id:'workflow-fixture',cwd,plan,stage:'review',target:'workspace',proposalIds:[],baseline:plan.baseline}
  const proposal=prepareProposal(sut.store,task,sut.project,cwd,change(path,after),plan.paths)
  task.proposalIds.push(proposal.id)
  const read=()=>approvedWorkflowRead(sut.store,task,frozen,[path],{[path]:digest(before)})
  assert.equal(read(),null)
  const receipt=decideProposal(sut.store,proposal,'approve',proposal.digest,'Approve fixture bytes')
  assert.equal(read(),null)
  task.baseline=workspaceDigest(cwd)
  const grant=read()
  assert.deepEqual(grant,{path,stage:'review',sha256:digest(after),baseline:task.baseline,planDigest:plan.digest})
  const reader=createReadOnlyTools({cwd,paths:[path],workflowRead:grant})
  assert.match(reader.call('read_file',{path}).content,/Reviewed fixture/)
  for(const alter of [
    record=>record.status='pending',record=>record.appliedPaths=[],
    record=>record.taskId='another-task',record=>record.target='instructions',record=>record.root=sut.repository,
    record=>record.decision.decision='reject',record=>record.decision.digest=digest('stale'),
    record=>record.changes[0].before='tampered',record=>record.changes[0].path='other.yml',
    record=>{record.changes[0].after=before;record.digest=proposalDigest(record);record.decision.digest=record.digest}
  ]){
    const altered=structuredClone(receipt);alter(altered)
    sut.store.put('proposals',altered)
    assert.equal(read(),null)
  }
  sut.store.put('proposals',receipt)
  assert.deepEqual(read(),grant)
  assert.equal(approvedWorkflowRead(sut.store,task,{digest:digest('other')},[path]),null)
  assert.equal(approvedWorkflowRead(sut.store,task,frozen,[]),null)
  writeFileSync(join(cwd,path),before)
  task.baseline=workspaceDigest(cwd)
  assert.equal(read(),null)
  assert.throws(()=>reader.call('read_file',{path}),/stale/)
})

const pluginFixture = '{\n  "name": "engineer-factory",\n  "description": "PRIVATE_MANIFEST_SENTINEL",\n  "version": "1.2.3"\n}\n'
const pluginTask = input => JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])

function writePluginFixture(root, content) {
  mkdirSync(join(root, 'plugins/engineer-factory/.claude-plugin'), {recursive:true})
  writeFileSync(join(root, pluginManifestPath), content)
}

function makePluginSut(t, before = pluginFixture, after = before.replace('1.2.3', '1.2.4'), repositoryPath) {
  const paths = [pluginManifestPath, 'file.txt']
  const sut = makeSut(t, [result({paths}), result({paths, proposals:[change(pluginManifestPath, after), change('file.txt', 'release fixture')]}),
    result(), result(), result(), result()], true, {}, repository => writePluginFixture(repository, before), repositoryPath)
  // The temporary principal represents the running product checkout in this fixture.
  sut.workflows.productRoot = sut.repository
  sut.waitAttempts = 1000
  return sut
}

async function applyPluginFixture(sut) {
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  await approveNext(sut, task.id)
  return task
}

function assertPluginTaskChangeRejected(store, current, read, mutate) {
  const altered = structuredClone(current)
  mutate(altered)
  store.put('tasks', altered)
  try {
    assert.equal(read(current), null, 'A stale task must not retain plugin evidence')
    assert.equal(read(altered), null, 'An altered task must not acquire plugin evidence')
  } finally {
    store.put('tasks', current)
  }
}

function assertPluginProposalChangeRejected(store, proposal, read, mutate) {
  const altered = structuredClone(proposal)
  mutate(altered)
  store.put('proposals', altered)
  try {
    assert.equal(read(), null, 'An altered proposal must not retain plugin evidence')
  } finally {
    store.put('proposals', proposal)
  }
}

function markPluginReviewIncomplete(review, paths = [pluginManifestPath]) {
  review.objectiveGate = 'partial'
  review.verdict = 'blocked'
  review.remainingChecks = paths.map(path => 'Inspect ' + path)
  for (const path of paths) review.coverage.find(row => row.path === path).gaps = ['Protected patch unavailable']
}

test('both independent reviewers receive only the verified plugin version patch, including coverage repair', async t => {
  const sut = makePluginSut(t)
  const calls = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    await input.beforeDispatch?.()
    const outcome = await run(input)
    if (!['quality', 'review'].includes(sent.stage)) {
      assert.equal(sent.pluginVersionEvidence, undefined)
      return outcome
    }
    calls.push({input, sent})
    if (calls.length === 1) outcome.result.reviewAssessment.coverage = []
    return outcome
  }
  const task = await applyPluginFixture(sut)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  const proposal = sut.store.get('proposals', done.proposalIds[0])
  const expected = {kind:'plugin_version_only', path:pluginManifestPath, oldVersion:'1.2.3', newVersion:'1.2.4',
    baseSha:done.baseSha, baseline:done.baseline, planDigest:done.plan.digest, proposalDigest:proposal.digest,
    beforeSha256:digest(pluginFixture), afterSha256:digest(pluginFixture.replace('1.2.3', '1.2.4'))}
  assert.notEqual(done.baseline, done.plan.baseline)
  assert.deepEqual(calls.map(({sent}) => sent.stage), ['quality', 'quality', 'review'])
  assert.match(calls[1].input.prompt, /Missing review coverage/)
  for (const {input, sent} of calls) {
    assert.deepEqual(sent.pluginVersionEvidence, expected)
    assert.deepEqual(new Set(sent.requiredReviewPaths), new Set([pluginManifestPath, 'file.txt']))
    assert.equal(input.workflowRead, null)
    assert.equal(sent.reviewEdits, undefined)
    assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
    assert.match(input.prompt, /host-verified complete version-only patch/)
    if (sent.stage === 'review') assert.doesNotMatch(input.prompt, /Use Quality coverage on the current baseline/)
    const compact = stagePrompt({...done, stage:sent.stage, requiredReviewPaths:sent.requiredReviewPaths},
      {...done.project, provider:'openai-compatible'}, sut.store.get('snapshots', done.snapshotId), sent.stage, {}, [], null, expected)
    assert.deepEqual(pluginTask({prompt:compact}).pluginVersionEvidence, expected)
    assert.doesNotMatch(compact, /PRIVATE_MANIFEST_SENTINEL/)
    const context = workspaceContext(input.cwd, input.project, input.evidence)
    assert.doesNotMatch(context, /PRIVATE_MANIFEST_SENTINEL/)
    assert.match(context, /release fixture/)
  }
  assert.equal(done.results.filter(row => ['quality','review'].includes(row.stage)).length, 2)
  assert.equal(sut.workflows.verifiedReviewEdits(done, {paths:[pluginManifestPath], proposalIds:[proposal.id]}), null)
  const reader = createReadOnlyTools({cwd:done.cwd, baseSha:done.baseSha, paths:[pluginManifestPath], workflowRead:null})
  const similar = pluginManifestPath.replace('engineer-factory', 'another-plugin')
  for (const path of [pluginManifestPath, similar]) {
    for (const ref of ['head', 'base']) assert.throws(() => reader.call('read_file', {path, ref}), /protected path/)
    assert.throws(() => reader.call('get_file_diff', {path}), /protected path/)
    assert.throws(() => reader.call('search_code', {query:'version', pathPrefix:path}), /protected path/)
    const batch = reader.call('read_batch', {files:[{path}], searches:[{query:'version', pathPrefix:path}]})
    assert.equal(batch.rejected, 2)
    assert.doesNotMatch(JSON.stringify(batch), /PRIVATE_MANIFEST_SENTINEL/)
  }
  assert.deepEqual(reader.call('search_code', {query:'PRIVATE_MANIFEST_SENTINEL'}).matches, [])
  assert.deepEqual(reader.call('list_changed_files', {}).files.map(item => item.path), ['file.txt'])
})

for (const variant of ['valid', 'project', 'source', 'manifest hash', 'directory', 'directory name']) {
  test('packaged plugin evidence checks the private registration: ' + variant, async t => {
    const repositoryPath = variant === 'directory' ? 'factory-source-Fixture'
      : join('data', variant === 'directory name' ? 'unregistered-source' : 'factory-source-Fixture')
    const sut = makePluginSut(t, pluginFixture, undefined, repositoryPath)
    const product = join(sut.root, 'installed-product')
    writePluginFixture(product, pluginFixture)
    const files = {[pluginManifestPath]:digest(variant === 'manifest hash' ? 'different bytes' : pluginFixture)}
    writeFileSync(join(product, 'self-source.json'), JSON.stringify(files))
    sut.store.put('settings', {id:'self-project', projectId:variant === 'project' ? 'other' : sut.project.id,
      source:variant === 'source' ? digest('stale inventory') : digest(files)})
    sut.workflows.productRoot = product
    const stages = []
    const run = sut.workflows.model.run.bind(sut.workflows.model)
    sut.workflows.model.run = async input => {
      const sent = pluginTask(input)
      await input.beforeDispatch?.()
      const outcome = await run(input)
      if (!['quality', 'review'].includes(sent.stage)) return outcome
      stages.push(sent.stage)
      assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
      if (variant === 'valid') {
        assert.equal(sent.pluginVersionEvidence.kind, 'plugin_version_only')
        assert.equal(sent.pluginVersionEvidence.oldVersion, '1.2.3')
        assert.equal(sent.pluginVersionEvidence.newVersion, '1.2.4')
        assert.equal(sent.pluginVersionEvidence.baseline, sent.baseline)
        assert.equal(sent.pluginVersionEvidence.beforeSha256, digest(pluginFixture))
      } else {
        assert.equal(sent.pluginVersionEvidence, undefined)
        markPluginReviewIncomplete(outcome.result.reviewAssessment)
      }
      return outcome
    }
    const task = await applyPluginFixture(sut)
    await settled(sut, task.id, variant === 'valid' ? 'ready_for_manual_review' : 'revision_required')
    assert.deepEqual(stages, variant === 'valid' ? ['quality', 'review'] : ['quality'])
  })
}

test('historical omission remains bound to its approved baseline through reapproval', async t => {
 const prior=change('file.txt','independent reviewed update')
 const manifest=change(pluginManifestPath,pluginFixture.replace('1.2.3','1.2.4'))
 const docs=['README.md']
 const impact={openApi:none(),other:required(docs[0],'Release guidance')}
 const initial=['file.txt',...docs]
 const queue=[result({paths:initial,documentation:impact}),result({paths:['file.txt'],proposals:[prior]}),result({paths:docs,documentation:impact}),result({proposals:[change(docs[0],'Release guidance')]}),result()]
 queue.push(result({paths:[pluginManifestPath]}),result({paths:[pluginManifestPath],proposals:[manifest]}),result(),result())
 const sut=makeSut(t,queue,true,{},repo=>writePluginFixture(repo,pluginFixture))
 sut.workflows.productRoot=sut.repository
 sut.waitAttempts=500
 const run=sut.workflows.model.run.bind(sut.workflows.model)
 let checks=[]
 sut.workflows.model.run=async input=>{
   const reply=await run(input)
   const p=pluginTask(input)
   if(p.stage==='quality'){
     checks.push(p.pluginVersionEvidence?.newVersion??null)
     const a=reply.result.reviewAssessment
     a.objectiveGate='partial'
     a.verdict='blocked'
     a.remainingChecks=['Verify synthetic file.txt']
     if(p.requiredReviewPaths.includes(pluginManifestPath)&&!p.pluginVersionEvidence)markPluginReviewIncomplete(a)
   }
   return reply
 }
 const task=await startPlanned(sut)
 await approveNext(sut,task.id)
 {
   const pendingDoc=await settled(sut,task.id,'awaiting_changes_approval')
   assert.equal(pendingDoc.stage,'documentation')
   const rejected=sut.store.get('proposals',pendingDoc.proposalIds.at(-1))
   sut.workflows.decide(rejected.id,{decision:'reject',digest:rejected.digest,note:'Do not update this guide'})
   await settled(sut,task.id,'revision_required')
   const recovery=new TaskRecovery(sut.store,sut.workflows)
   const preview=recovery.omissionPreview(task.id)
   recovery.omitDocumentation({taskId:task.id,digest:preview.digest,note:'Skip the previous guide',acceptRuntime:true})
   const held=await settled(sut,task.id,'revision_required')
   assert.equal(held.stage,'quality')
   new Checkpoints(sut.store,sut.workflows,sut.workflows.model).revise({taskId:task.id,digest:held.plan.digest,note:'Add manifest version to currently applied update',continue:true})
   const pending=await settled(sut,task.id,'awaiting_plan_approval')
   sut.workflows.approvePlan(task.id,pending.plan.digest,'Approve updated fixture')
 }
 await approveNext(sut,task.id)
 const end=await settled(sut,task.id,'revision_required')
 assert.equal(end.stage,'quality')
 assert.equal(end.proposalIds.length,3)
 assert.equal(end.documentationDecisions.length,1)
 assert.notEqual(end.baseline,end.documentationDecisions[0].baseline)
 const frozen=sut.store.get('snapshots',end.snapshotId)
 const verify=sample=>verifiedPluginVersion(sut.workflows,sample,frozen,['file.txt',pluginManifestPath])
 assert.equal(verify(end)?.newVersion,'1.2.4')
 for(const key of ['baseline','digest','proposalDigest','note']){
   assertPluginTaskChangeRejected(sut.store,end,verify,value=>{value.documentationDecisions[0][key]='stale'})
   assert.equal(verify(end)?.newVersion,'1.2.4')
 }
 assert.equal(checks.at(-1),'1.2.4')
})

test('plugin evidence preserves confirmed documentation omissions and refuses stale or missing receipts', async t => {
  const docs = ['README.md', 'guide.md']
  const impact = {openApi:none(), other:{...required(docs[0], 'Release guidance'), paths:docs}}
  const sut = makeSut(t, [
    result({paths:[pluginManifestPath, ...docs], documentation:impact}),
    result({proposals:[change(pluginManifestPath, pluginFixture.replace('1.2.3', '1.2.4'))]}),
    result({paths:docs, documentation:impact}),
    result({proposals:docs.map(path => change(path, 'Release guidance'))}), result(), result(),
  ], true, {}, repository => writePluginFixture(repository, pluginFixture))
  sut.workflows.productRoot = sut.repository
  sut.waitAttempts = 1000
  const stages = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    if (['quality', 'review'].includes(sent.stage)) {
      stages.push(sent.stage)
      assert.equal(sent.pluginVersionEvidence.newVersion, '1.2.4')
      assert.equal(sent.pluginVersionEvidence.baseline, sent.baseline)
      assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
      if (sent.stage === 'quality') {
        const current = sut.store.tasksWhere(row => row.status === 'running')[0]
        const frozen = sut.store.get('snapshots', current.snapshotId)
        const read = task => verifiedPluginVersion(sut.workflows, task, frozen, sent.requiredReviewPaths)
        assert.deepEqual(read(current), sent.pluginVersionEvidence)
        for (const mutate of [
          value => { value.documentationDecisions = [] },
          value => { value.documentationDecisions.pop() },
          value => { value.documentationDecisions[0].decision = 'reject' },
          value => { value.documentationDecisions[0].baseline = digest('stale') },
          value => { value.documentationDecisions[0].digest = digest('other preview') },
          value => { value.documentationDecisions[0].proposalDigest = digest('other proposal') },
          value => { value.documentationDecisions[0].proposalId = value.proposalIds[0] },
          value => { value.documentationDecisions[0].paths = [pluginManifestPath] },
          value => { value.documentationDecisions[0].originalRejection.note = 'changed' },
          value => { value.documentationDecisions[0].note = 'changed' },
          value => { value.documentation.other.paths = [] },
        ]) {
          assertPluginTaskChangeRejected(sut.store, current, read, mutate)
        }
        const rejected = sut.store.get('proposals', current.documentationDecisions[0].proposalId)
        for (const mutate of [
          value => { value.status = 'pending' },
          value => { value.decision.digest = digest('stale') },
          value => { value.changes[0].after = 'changed' },
        ]) {
          const altered = structuredClone(rejected)
          mutate(altered)
          sut.store.put('proposals', altered)
          assert.equal(read(current), null)
        }
        sut.store.put('proposals', rejected)
        assert.deepEqual(read(current), sent.pluginVersionEvidence)
      }
    }
    await input.beforeDispatch?.()
    return run(input)
  }
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.equal(pending.stage, 'documentation')
  for (const id of pending.proposalIds.slice(1)) {
    const proposal = sut.store.get('proposals', id)
    sut.workflows.decide(id, {decision:'reject', digest:proposal.digest, note:'Omit release guidance'})
  }
  const held = await settled(sut, task.id, 'revision_required')
  const recovery = new TaskRecovery(sut.store, sut.workflows)
  const preview = recovery.omissionPreview(task.id)
  const confirmation = {taskId:task.id, digest:preview.digest, note:'Continue without these guides', acceptRuntime:true}
  assert.throws(() => recovery.omitDocumentation({...confirmation, digest:'stale'}), /Confirm/)
  assert.deepEqual(stages, [])
  recovery.omitDocumentation(confirmation)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(stages, ['quality', 'review'])
  assert.deepEqual(done.plan, held.plan)
  assert.deepEqual(done.proposalIds, held.proposalIds)
  assert.deepEqual(done.documentationDecisions.flatMap(item => item.paths), docs)
  for (const item of done.documentationDecisions) {
    assert.equal(sut.store.get('proposals', item.proposalId).status, 'rejected')
    assert.equal(item.baseline, done.baseline)
    assert.throws(() => readFileSync(join(done.cwd, item.paths[0])), /ENOENT/)
  }
})

test('plugin evidence follows successive local scope amendments and rejects inconsistent receipts', async t => {
  const impact = {openApi:none(), other:required('README.md', 'Release guidance')}
  const finding = {title:'Missing recovery guidance', severity:'required', repairPaths:['guide.md'],
    evidence:['README.md'], recommendation:'Describe recovery'}
  const sut = makeSut(t, [
    result({paths:[pluginManifestPath]}),
    result({proposals:[change(pluginManifestPath, pluginFixture.replace('1.2.3', '1.2.4'))]}),
    result({paths:['README.md'], documentation:impact}),
    result({proposals:[change('README.md', 'Release guidance')]}),
    result(), result({findings:[finding]}),
    result({proposals:[change('guide.md', 'Recovery guidance')]}), result(), result(),
  ], true, {}, repository => writePluginFixture(repository, pluginFixture))
  sut.workflows.productRoot = sut.repository
  sut.waitAttempts = 1000
  const reviews = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    if (['quality', 'review'].includes(sent.stage)) {
      const current = sut.store.tasksWhere(row => row.status === 'running')[0]
      const proof = sent.pluginVersionEvidence
      assert.equal(proof.planDigest, current.plan.digest)
      assert.equal(proof.baseline, current.baseline)
      assert.equal(proof.proposalDigest, sut.store.get('proposals', current.proposalIds[0]).digest)
      assert.equal(proof.newVersion, '1.2.4')
      assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
      reviews.push([sent.stage, proof.planDigest, proof.baseline])
      if (sent.stage === 'quality' && current.planRevisions.length === 2) {
        const frozen = sut.store.get('snapshots', current.snapshotId)
        const read = task => verifiedPluginVersion(sut.workflows, task, frozen, sent.requiredReviewPaths)
        assert.deepEqual(read(current), proof)
        for (const mutate of [
          value => { value.planRevisions.shift() },
          value => { value.planRevisions.pop() },
          value => { value.planRevisions.reverse() },
          value => { value.planRevisions[0].plan.paths = [] },
          value => { value.planRevisions[0].plan.approval.actor = 'jira_policy' },
          value => { value.planRevisions[0].priorDigest = digest('stale') },
          value => { value.planRevisions[0].baseline = digest('stale') },
          value => { value.planRevisions[0].added = [pluginManifestPath] },
          value => { value.planRevisions[0].amendmentDigest = digest('another preview') },
          value => { value.planRevisions[1].plan.approval.actor = 'mcp_operator' },
          value => { value.planRevisions[1].plan.documentation.other.paths.push(pluginManifestPath) },
          value => { value.planRevisions[1].amendmentDigest = digest('another finding') },
          value => { value.planRevisions[1].note = 'Changed scope decision' },
          value => { value.plan.approval.actor = 'delegated_documentation' },
          value => { value.plan.approval.amendmentDigest = digest('stale') },
          value => { value.findingDecisions = [] },
          value => { value.findingDecisions[0].paths = [pluginManifestPath] },
        ]) {
          assertPluginTaskChangeRejected(sut.store, current, read, mutate)
        }
        assert.deepEqual(read(current), proof)
      }
    }
    await input.beforeDispatch?.()
    return run(input)
  }
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const held = await settled(sut, task.id, 'revision_required')
  const recovery = new TaskRecovery(sut.store, sut.workflows)
  const preview = recovery.amendmentPreview(task.id)
  assert.deepEqual(preview.scope.implementation, [pluginManifestPath])
  assert.throws(() => recovery.amendDocumentation({taskId:task.id, digest:'stale', note:'Approve guide'}), /displayed scope/)
  const amended = recovery.amendDocumentation({taskId:task.id, digest:preview.digest, note:'Approve guide'})
  assert.deepEqual(amended.planRevisions[0].plan, held.plan)
  await approveNext(sut, task.id)
  const reviewed = await settled(sut, task.id, 'awaiting_findings_decision')
  const scopes = new ScopeDecisions(sut.store, sut.workflows, recovery)
  const selection = {taskId:task.id, ids:reviewed.results.at(-1).result.findings.map(item => item.id)}
  const scope = scopes.findingPreview(selection)
  assert.deepEqual(scope.added, ['guide.md'])
  assert.throws(() => scopes.approveFindings({...selection, digest:'stale', note:'Approve recovery'}), /Finding scope changed/)
  const corrected = scopes.approveFindings({...selection, digest:scope.digest, note:'Approve recovery'})
  assert.deepEqual(corrected.planRevisions[1].plan, amended.plan)
  await approveNext(sut, task.id)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.equal(done.planRevisions.length, 2)
  assert.notEqual(done.plan.digest, amended.plan.digest)
  assert.notEqual(done.baseline, reviewed.baseline)
  assert.deepEqual(reviews, [
    ['quality', amended.plan.digest, reviewed.baseline], ['review', amended.plan.digest, reviewed.baseline],
    ['quality', done.plan.digest, done.baseline], ['review', done.plan.digest, done.baseline],
  ])
})

async function approveRevisedPluginPlan(sut, held) {
  const checkpoints = new Checkpoints(sut.store, sut.workflows, sut.workflows.model)
  const revision = {taskId:held.id, digest:held.plan.digest, note:'Review the complete release scope', continue:true}
  assert.throws(() => checkpoints.revise({...revision, digest:'stale'}), /Displayed plan changed/)
  checkpoints.revise(revision)
  const pending = await settled(sut, held.id, 'awaiting_plan_approval')
  assert.deepEqual(pending.planRevisions[0].plan, held.plan)
  assert.deepEqual(pending.proposalIds, held.proposalIds)
  assert.equal(pending.plan.baseline, held.baseline)
  assert.notEqual(pending.plan.digest, held.plan.digest)
  assert.throws(() => sut.workflows.approvePlan(held.id, held.plan.digest, 'Stale scope'), /not pending or changed/)
  sut.workflows.approvePlan(held.id, pending.plan.digest, 'Approve the current release scope')
}

test('plugin evidence verifies a historical documentation omission after replanning and reassessment', t =>
  verifyReplannedPluginOmission(t, false))

test('plugin evidence verifies fresh confirmation of historical and current documentation rejections', t =>
  verifyReplannedPluginOmission(t, true))

async function verifyReplannedPluginOmission(t, reconfirm) {
  const impact = {openApi:none(), other:required('README.md', 'Release guidance')}
  const reassessment = reconfirm ? impact : documentation()
  const guides = reassessment.other.paths
  const sut = makeSut(t, [
    result({paths:['file.txt', 'README.md'], documentation:impact}),
    result({proposals:[change('file.txt', 'release fixture')]}),
    result({paths:['README.md'], documentation:impact}),
    result({proposals:[change('README.md', 'Release guidance')]}), result(),
    result({paths:['file.txt', pluginManifestPath, ...guides], documentation:reassessment}),
    result({proposals:[change(pluginManifestPath, pluginFixture.replace('1.2.3', '1.2.4'))]}),
    result({paths:guides, documentation:reassessment}),
    ...(reconfirm ? [result({proposals:[change('README.md', 'Updated release guidance')]})] : []),
    result(), result(),
  ], true, {}, repository => writePluginFixture(repository, pluginFixture))
  sut.workflows.productRoot = sut.repository
  sut.waitAttempts = 1000
  const reviews = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    await input.beforeDispatch?.()
    const outcome = await run(input)
    if (!['quality', 'review'].includes(sent.stage)) return outcome
    reviews.push([sent.stage, sent.baseline])
    assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
    if (reviews.length === 1) {
      assert.deepEqual(sent.requiredReviewPaths, ['file.txt'])
      assert.equal(sent.pluginVersionEvidence, undefined)
      const assessment = outcome.result.reviewAssessment
      assessment.objectiveGate = 'partial'
      assessment.verdict = 'blocked'
      assessment.remainingChecks = ['Inspect the complete release scope for file.txt']
      assessment.coverage[0].gaps = ['Release scope requires replanning']
      return outcome
    }
    const current = sut.store.tasksWhere(row => row.status === 'running')[0]
    const proof = sent.pluginVersionEvidence
    assert.deepEqual(new Set(sent.requiredReviewPaths), new Set(['file.txt', pluginManifestPath]))
    assert.equal(proof.planDigest, current.plan.digest)
    const manifest = sut.store.get('proposals', current.proposalIds[2])
    assert.equal(manifest.changes[0].path, pluginManifestPath)
    assert.equal(proof.proposalDigest, manifest.digest)
    assert.equal(proof.baseline, current.baseline)
    assert.equal(proof.oldVersion, '1.2.3')
    assert.equal(proof.newVersion, '1.2.4')
    assert.notEqual(current.documentationDecisions[0].baseline, current.baseline)
    assert.deepEqual(current.documentation.other.paths, guides)
    assert.equal(current.documentationDecisions.length, reconfirm ? 3 : 1)
    if (reconfirm) {
      const [historical, repeated, latest] = current.documentationDecisions
      assert.equal(repeated.proposalId, historical.proposalId)
      assert.equal(repeated.proposalDigest, historical.proposalDigest)
      assert.deepEqual(repeated.originalRejection, historical.originalRejection)
      assert.equal(latest.proposalId, current.proposalIds.at(-1))
      assert.notEqual(latest.proposalId, historical.proposalId)
      assert.equal(repeated.baseline, current.baseline)
      assert.equal(latest.baseline, current.baseline)
      assert.equal(repeated.digest, latest.digest)
      assert.notEqual(repeated.digest, historical.digest)
    }
    if (sent.stage === 'quality') {
      const frozen = sut.store.get('snapshots', current.snapshotId)
      const read = task => verifiedPluginVersion(sut.workflows, task, frozen, sent.requiredReviewPaths)
      assert.deepEqual(read(current), proof)
      for (const mutate of [
        value => { value.documentationDecisions = [] },
        value => { value.documentationDecisions[0].baseline = value.baseline },
        value => { value.documentationDecisions[0].baseline = digest('unrelated baseline') },
        value => { value.documentationDecisions[0].digest = digest('changed omission') },
        value => { value.documentationDecisions[0].proposalDigest = digest('changed proposal') },
        value => { value.documentationDecisions[0].originalRejection.note = 'Changed rejection' },
        value => { value.documentationDecisions[0].paths = [pluginManifestPath] },
        value => { value.planRevisions[0].plan.documentation.other.paths = [] },
      ]) assertPluginTaskChangeRejected(sut.store, current, read, mutate)
      if (reconfirm) {
        for (const mutate of [
          value => { value.documentationDecisions.splice(1, 1) },
          value => { value.documentationDecisions.reverse() },
          value => { value.documentationDecisions[1].proposalId = value.documentationDecisions[2].proposalId },
          value => { value.documentationDecisions[2].proposalId = value.documentationDecisions[0].proposalId },
          value => { value.documentationDecisions[1].paths = ['other.md'] },
          value => { value.documentationDecisions[2].paths = [pluginManifestPath] },
          value => { value.documentationDecisions[1].digest = value.documentationDecisions[0].digest },
          value => { value.documentationDecisions[2].digest = digest('changed confirmation') },
          value => { value.documentationDecisions[1].proposalDigest = value.documentationDecisions[2].proposalDigest },
          value => { value.documentationDecisions[2].proposalDigest = digest('changed rejection') },
          value => { value.documentationDecisions[1].baseline = value.documentationDecisions[0].baseline },
          value => { value.documentationDecisions[1].originalRejection.note = 'Changed historical rejection' },
          value => { value.documentation.other.paths = [] },
        ]) assertPluginTaskChangeRejected(sut.store, current, read, mutate)
      }
      assert.deepEqual(read(current), proof)
    }
    return outcome
  }
  const task = await startPlanned(sut)
  const recovery = new TaskRecovery(sut.store, sut.workflows)
  async function omitGuide(previous) {
    const pending = await settled(sut, task.id, 'awaiting_changes_approval')
    assert.equal(pending.stage, 'documentation')
    const rejected = sut.store.get('proposals', pending.proposalIds.at(-1))
    sut.workflows.decide(rejected.id, {decision:'reject', digest:rejected.digest, note:'Omit release guidance'})
    await settled(sut, task.id, 'revision_required')
    const preview = recovery.omissionPreview(task.id)
    const confirmation = {taskId:task.id, digest:preview.digest, note:'Continue without this guide', acceptRuntime:true}
    assert.deepEqual(preview.proposals.map(item => item.id), previous ? [previous.proposalId, rejected.id] : [rejected.id])
    if (previous) {
      assert.notEqual(preview.baseline, previous.baseline)
      assert.notEqual(preview.digest, previous.digest)
      assert.throws(() => recovery.omitDocumentation({...confirmation, digest:previous.digest}), /Confirm/)
      assert.deepEqual(sut.store.get('tasks', task.id).documentationDecisions, [previous])
      assert.deepEqual(reviews, [['quality', previous.baseline]])
    }
    recovery.omitDocumentation(confirmation)
    return rejected
  }
  await approveNext(sut, task.id)
  const rejected = await omitGuide()
  const held = await settled(sut, task.id, 'revision_required')
  assert.equal(held.stage, 'quality')
  assert.equal(held.results.at(-1).result.reviewAssessment.objectiveGate, 'partial')
  assert.equal(held.documentationDecisions[0].baseline, held.baseline)
  await approveRevisedPluginPlan(sut, held)
  await approveNext(sut, task.id)
  if (reconfirm) await omitGuide(held.documentationDecisions[0])
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.notEqual(done.baseline, held.baseline)
  assert.deepEqual(done.documentationDecisions.slice(0, 1), held.documentationDecisions)
  assert.equal(done.documentationDecisions.length, reconfirm ? 3 : 1)
  assert.equal(sut.store.get('proposals', rejected.id).status, 'rejected')
  if (reconfirm) assert.equal(sut.store.get('proposals', done.proposalIds.at(-1)).status, 'rejected')
  assert.throws(() => readFileSync(join(done.cwd, 'README.md')), /ENOENT/)
  assert.deepEqual(done.results.filter(row => row.stage === 'documentation-check').map(row =>
    [row.baseline, row.result.documentation.other.status]), [[held.baseline, 'required'], [done.baseline, reassessment.other.status]])
  assert.deepEqual(reviews, [['quality', held.baseline], ['quality', done.baseline], ['review', done.baseline]])
}

test('plugin evidence verifies two documentation omissions across different baselines', async t => {
  const impact = {openApi:none(), other:required('README.md', 'Release guidance')}
  const sut = makeSut(t, [
    result({paths:['file.txt', 'README.md'], documentation:impact}),
    result({proposals:[change('file.txt', 'release fixture')]}),
    result({paths:['README.md'], documentation:impact}),
    result({proposals:[change('README.md', 'Release guidance')]}), result(),
    result({paths:['file.txt', pluginManifestPath,'README.md'], documentation:impact}),
    result({proposals:[change(pluginManifestPath, pluginFixture.replace('1.2.3', '1.2.4'))]}),
    result({paths:['README.md'],documentation:impact}), result({proposals:[change('README.md','Reassessed guidance')]}), result(), result(),
  ], true, {}, repository => writePluginFixture(repository, pluginFixture))
  sut.workflows.productRoot = sut.repository
  sut.waitAttempts = 1000
  const reviews = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    await input.beforeDispatch?.()
    const outcome = await run(input)
    if (!['quality', 'review'].includes(sent.stage)) return outcome
    reviews.push([sent.stage, sent.baseline])
    assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
    if (reviews.length === 1) {
      assert.deepEqual(sent.requiredReviewPaths, ['file.txt'])
      assert.equal(sent.pluginVersionEvidence, undefined)
      const assessment = outcome.result.reviewAssessment
      assessment.objectiveGate = 'partial'
      assessment.verdict = 'blocked'
      assessment.remainingChecks = ['Inspect the complete release scope for file.txt']
      assessment.coverage[0].gaps = ['Release scope requires replanning']
      return outcome
    }
    const current = sut.store.tasksWhere(row => row.status === 'running')[0]
    const proof = sent.pluginVersionEvidence
    assert.deepEqual(new Set(sent.requiredReviewPaths), new Set(['file.txt', pluginManifestPath]))
    assert.equal(proof.planDigest, current.plan.digest)
    assert.equal(proof.proposalDigest, sut.store.get('proposals', current.proposalIds.at(-2)).digest)
    assert.equal(proof.baseline, current.baseline)
    assert.equal(proof.oldVersion, '1.2.3')
    assert.equal(proof.newVersion, '1.2.4')
    assert.notEqual(current.documentationDecisions[0].baseline, current.baseline)
    assert.deepEqual(current.documentation.other.paths, ['README.md'])
    assert.equal(current.documentationDecisions.length,3)
    if (sent.stage === 'quality') {
      const frozen = sut.store.get('snapshots', current.snapshotId)
      const read = task => verifiedPluginVersion(sut.workflows, task, frozen, sent.requiredReviewPaths)
      assert.deepEqual(read(current), proof)
      for (const mutate of [
        value => { value.documentationDecisions = [] },
        value => { value.documentationDecisions[1].proposalId=value.documentationDecisions[2].proposalId },
        value => { value.documentationDecisions[1].proposalDigest=digest('stale') },
        value => { value.documentationDecisions[1].paths=['file.txt'] },
        value => { value.documentationDecisions[1].digest=value.documentationDecisions[0].digest },
        value => { value.documentationDecisions[0].baseline = value.baseline },
        value => { value.documentationDecisions[0].baseline = digest('unrelated baseline') },
        value => { value.documentationDecisions[0].digest = digest('changed omission') },
        value => { value.documentationDecisions[0].proposalDigest = digest('changed proposal') },
        value => { value.documentationDecisions[0].originalRejection.note = 'Changed rejection' },
        value => { value.documentationDecisions[0].paths = [pluginManifestPath] },
        value => { value.planRevisions[0].plan.documentation.other.paths = [] },
      ]) assertPluginTaskChangeRejected(sut.store, current, read, mutate)
      assert.deepEqual(read(current), proof)
    }
    return outcome
  }
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.equal(pending.stage, 'documentation')
  const rejected = sut.store.get('proposals', pending.proposalIds.at(-1))
  sut.workflows.decide(rejected.id, {decision:'reject', digest:rejected.digest, note:'Omit release guidance'})
  await settled(sut, task.id, 'revision_required')
  const recovery = new TaskRecovery(sut.store, sut.workflows)
  const preview = recovery.omissionPreview(task.id)
  recovery.omitDocumentation({taskId:task.id, digest:preview.digest, note:'Continue without this guide', acceptRuntime:true})
  const held = await settled(sut, task.id, 'revision_required')
  assert.equal(held.stage, 'quality')
  assert.equal(held.results.at(-1).result.reviewAssessment.objectiveGate, 'partial')
  assert.equal(held.documentationDecisions[0].baseline, held.baseline)
  await approveRevisedPluginPlan(sut, held)
  await approveNext(sut, task.id)
  const again=await settled(sut,task.id,'awaiting_changes_approval')
  assert.equal(again.stage,'documentation')
  const second=sut.store.get('proposals',again.proposalIds.at(-1))
  sut.workflows.decide(second.id,{decision:'reject',digest:second.digest,note:'Omit updated guidance'})
  await settled(sut,task.id,'revision_required')
  const repeated=recovery.omissionPreview(task.id)
  assert.deepEqual(repeated.proposals.map(p=>p.id),[rejected.id,second.id])
  recovery.omitDocumentation({taskId:task.id,digest:repeated.digest,note:'Omit both on new baseline',acceptRuntime:true})
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.notEqual(done.baseline, held.baseline)
  assert.deepEqual(done.documentationDecisions.slice(0,1),held.documentationDecisions)
  assert.equal(sut.store.get('proposals', rejected.id).status, 'rejected')
  assert.throws(() => readFileSync(join(done.cwd, 'README.md')), /ENOENT/)
  assert.deepEqual(done.results.filter(row => row.stage === 'documentation-check').map(row =>
    [row.baseline, row.result.documentation.other.status]), [[held.baseline, 'required'], [done.baseline, 'required']])
  assert.deepEqual(reviews, [['quality', held.baseline], ['quality', done.baseline], ['review', done.baseline]])
})

for (const priorManifest of [false, true]) {
  test('plugin evidence after full replanning ' + (priorManifest ? 'refuses a historical manifest change' : 'verifies historical receipts'), async t => {
    const manifest = change(pluginManifestPath, pluginFixture.replace('1.2.3', '1.2.4'))
    const other = change('file.txt', 'release fixture')
    const impact = {openApi:none(), other:required('README.md', 'Release guidance')}
    const sut = makeSut(t, [
      result({paths:[priorManifest ? pluginManifestPath : 'file.txt']}),
      result({proposals:[priorManifest ? manifest : other]}),
      result({paths:['README.md'], documentation:impact}),
      result({paths:['file.txt', pluginManifestPath]}),
      result({proposals:[priorManifest ? other : manifest]}), result(), result(), result(),
    ], true, {}, repository => writePluginFixture(repository, pluginFixture))
    sut.workflows.productRoot = sut.repository
    sut.waitAttempts = 1000
    const reviews = []
    const run = sut.workflows.model.run.bind(sut.workflows.model)
    sut.workflows.model.run = async input => {
      const sent = pluginTask(input)
      await input.beforeDispatch?.()
      const outcome = await run(input)
      if (!['quality', 'review'].includes(sent.stage)) return outcome
      reviews.push(sent.stage)
      assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
      assert.deepEqual(new Set(sent.requiredReviewPaths), new Set(['file.txt', pluginManifestPath]))
      if (priorManifest) {
        assert.equal(sent.pluginVersionEvidence, undefined)
        markPluginReviewIncomplete(outcome.result.reviewAssessment)
        return outcome
      }
      const current = sut.store.tasksWhere(row => row.status === 'running')[0]
      const [historical, applied] = current.proposalIds.map(id => sut.store.get('proposals', id))
      const proof = sent.pluginVersionEvidence
      assert.equal(proof.planDigest, current.plan.digest)
      assert.equal(proof.proposalDigest, applied.digest)
      assert.equal(proof.baseline, current.baseline)
      assert.equal(proof.oldVersion, '1.2.3')
      assert.equal(proof.newVersion, '1.2.4')
      if (sent.stage === 'quality') {
        const frozen = sut.store.get('snapshots', current.snapshotId)
        const read = task => verifiedPluginVersion(sut.workflows, task, frozen, sent.requiredReviewPaths)
        assert.deepEqual(read(current), proof)
        for (const mutate of [
          value => { value.planRevisions = [] },
          value => { value.planRevisions[0].plan.approval.note = 'Changed approval' },
          value => { value.planRevisions[0].plan.baseline = digest('stale baseline') },
          value => { value.planRevisions[0].plan.paths = [pluginManifestPath] },
          value => { value.plan.baseline = digest('unrelated baseline') },
          value => { value.proposalIds.shift() },
          value => { value.proposalIds.reverse() },
        ]) assertPluginTaskChangeRejected(sut.store, current, read, mutate)
        for (const mutate of [
          value => { value.status = 'pending' },
          value => { value.appliedPaths = [] },
          value => { value.decision.digest = digest('stale receipt') },
          value => { value.decision.note = 'Changed decision' },
          value => {
            value.changes[0].after = 'different content'
            value.digest = proposalDigest(value)
            value.decision.digest = value.digest
          },
        ]) {
          const altered = structuredClone(historical)
          mutate(altered)
          sut.store.put('proposals', altered)
          try { assert.equal(read(current), null) } finally { sut.store.put('proposals', historical) }
        }
        assert.deepEqual(read(current), proof)
      }
      return outcome
    }
    const task = await startPlanned(sut)
    await approveNext(sut, task.id)
    const held = await settled(sut, task.id, 'revision_required')
    assert.equal(held.stage, 'documentation-check')
    await approveRevisedPluginPlan(sut, held)
    await approveNext(sut, task.id)
    const done = await settled(sut, task.id, priorManifest ? 'revision_required' : 'ready_for_manual_review')
    assert.equal(done.proposalIds.length, 2)
    assert.equal(done.proposalIds[0], held.proposalIds[0])
    assert.notEqual(done.baseline, held.baseline)
    assert.deepEqual(reviews, priorManifest ? ['quality'] : ['quality', 'review'])
    if (priorManifest) {
      const assessment = done.results.at(-1).result.reviewAssessment
      assert.equal(assessment.verdict, 'blocked')
      assert.equal(assessment.objectiveGate, 'partial')
      assert.deepEqual(assessment.remainingChecks, ['Inspect ' + pluginManifestPath])
    }
  })
}

test('the distributed public envelope supports an exact release version replacement', async t => {
  const before = readFileSync(join(import.meta.dirname, '..', pluginManifestPath), 'utf8')
  const {version} = JSON.parse(before)
  const next = version === '9.8.7' ? '9.8.8' : '9.8.7'
  const after = before.replace(/("version"\s*:\s*")[^"]+"/, '$1' + next + '"')
  const sut = makePluginSut(t, before, after)
  const task = await applyPluginFixture(sut)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  const reviews = sut.prompts.map(prompt => pluginTask({prompt})).filter(item => ['quality','review'].includes(item.stage))
  assert.equal(reviews.length, 2)
  for (const review of reviews) {
    assert.equal(review.pluginVersionEvidence.oldVersion, version)
    assert.equal(review.pluginVersionEvidence.newVersion, next)
    assert.equal(review.pluginVersionEvidence.baseline, done.baseline)
    assert.equal(review.pluginVersionEvidence.afterSha256, digest(after))
  }
})

for (const [variant, transform, target = 'update'] of [
  ['wrong product name in the base', text => text.replace('engineer-factory', 'another-plugin'), 'base'],
  ['duplicate name in the base', text => text.replace('"name":', '"name": "other", "name":'), 'base'],
  ['sensitive field in the base', text => text.replace('"description":', '"token":'), 'base'],
  ['another field', text => text.replace('PRIVATE_MANIFEST_SENTINEL', 'changed')],
  ['extra whitespace', text => text + '\n'],
  ['line endings', text => text.replaceAll('\n', '\r\n')],
  ['key order', text => JSON.stringify({version:'1.2.4', name:'engineer-factory', description:'PRIVATE_MANIFEST_SENTINEL'})],
  ['duplicate version', text => text.replace('"version":', '"version":"1.2.3", "version":')],
  ['escaped duplicate key', text => text.replace('"version":', '"\\u0076ersion":"1.2.3", "version":')],
  ['invalid JSON', text => text.slice(0, -2)],
  ['leading zero', text => text.replace('1.2.4', '01.2.4')],
  ['prerelease version', text => text.replace('1.2.4', '1.2.4-rc.1')],
  ['non-string version', text => text.replace('"1.2.4"', '124')],
  ['byte order mark', text => '\ufeff' + text],
]) {
  test('plugin evidence refuses ' + variant + ' and rejects a fabricated complete assessment', async t => {
    const sut = target === 'base'
      ? makePluginSut(t, transform(pluginFixture))
      : makePluginSut(t, pluginFixture, transform(pluginFixture.replace('1.2.3', '1.2.4')))
    let reviews = 0
    const run = sut.workflows.model.run.bind(sut.workflows.model)
    sut.workflows.model.run = async input => {
      const outcome = await run(input)
      const sent = pluginTask(input)
      if (sent.stage === 'quality') {
        assert.equal(sent.pluginVersionEvidence, undefined)
        assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL/)
        if (++reviews === 2) markPluginReviewIncomplete(outcome.result.reviewAssessment)
      }
      return outcome
    }
    const task = await applyPluginFixture(sut)
    const held = await settled(sut, task.id, 'revision_required')
    assert.equal(reviews, 2)
    assert.match(held.invalidOutputs.at(-1).validationError, /Protected plugin patch unavailable/)
    const assessment = held.results.at(-1).result.reviewAssessment
    assert.equal(assessment.objectiveGate, 'partial')
    assert.equal(assessment.verdict, 'blocked')
    assert.ok(assessment.remainingChecks[0].includes(pluginManifestPath))
    assert.equal(held.results.some(row => row.stage === 'review'), false)
  })
}

test('plugin evidence requires the current product, scope, snapshots, receipts, index and regular file', async t => {
  const sut = makePluginSut(t)
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  let checked = false
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    if (sent.stage === 'quality') {
      const task = sut.store.tasksWhere(row => row.status === 'running')[0]
      const frozen = sut.store.get('snapshots', task.snapshotId)
      const paths = sent.requiredReviewPaths
      const read = (current = task, snapshot = frozen, required = paths) => verifiedPluginVersion(sut.workflows, current, snapshot, required)
      const proof = read()
      assert.ok(proof)
      assert.equal(read(task, frozen, ['file.txt']), null)
      assert.equal(read({...task, stage:'execute'}), null)
      assert.equal(read({...task, target:'read'}), null)
      assert.equal(read({...task, workspaceId:'other'}), null)
      assert.equal(read({...task, projectId:'other'}), null)
      assert.equal(read({...task, baseline:digest('stale')}), null)
      assert.equal(read({...task, baseSha:'0'.repeat(40)}), null)
      assert.equal(read(task, {...frozen, files:[]}), null)
      const root = sut.workflows.productRoot
      sut.workflows.productRoot = task.cwd
      assert.equal(read(), null)
      sut.workflows.productRoot = root
      for (const mutate of [
        value => { value.plan.approval.actor = 'jira_policy' },
        value => { value.plan.approval.note = '' },
        value => { value.plan.approval.digest = digest('stale') },
        value => { value.plan.paths = ['file.txt'] },
        value => { value.plan.instructionDigest = digest('stale') },
        value => { value.proposalIds.shift() },
      ]) {
        assertPluginTaskChangeRejected(sut.store, task, read, mutate)
      }
      const receipt = sut.store.get('proposals', task.proposalIds[0])
      for (const mutate of [
        value => { value.status = 'pending' }, value => { value.appliedPaths = [] },
        value => { value.projectId = 'another' }, value => { value.taskId = 'another' },
        value => { value.root = sut.repository }, value => { value.target = 'instructions' },
        value => { value.decision.decision = 'reject' }, value => { value.decision.digest = digest('stale') },
        value => { value.changes[0].before += ' ' },
        value => { value.changes[0].after += ' '; value.digest = proposalDigest(value); value.decision.digest = value.digest },
      ]) {
        const altered = structuredClone(receipt)
        mutate(altered)
        sut.store.put('proposals', altered)
        assert.equal(read(), null)
      }
      sut.store.put('proposals', receipt)
      assert.deepEqual(read(), proof)
      const file = join(task.cwd, pluginManifestPath)
      const bytes = readFileSync(file)
      chmodSync(file, 0o755)
      assert.equal(read(), null)
      chmodSync(file, 0o644)
      const other = join(sut.root, 'manifest-copy')
      linkSync(file, other)
      assert.equal(read(), null)
      rmSync(other)
      rmSync(file)
      symlinkSync(join(sut.repository, pluginManifestPath), file)
      assert.equal(read(), null)
      rmSync(file)
      writeFileSync(file, Buffer.concat([bytes, Buffer.from([0xff])]))
      assert.equal(read(), null)
      writeFileSync(file, bytes)
      execFileSync('git', ['-C', task.cwd, 'add', '--', pluginManifestPath])
      assert.equal(read(), null)
      execFileSync('git', ['-C', task.cwd, 'restore', '--staged', '--', pluginManifestPath])
      assert.deepEqual(read(), proof)
      checked = true
    }
    await input.beforeDispatch?.()
    return run(input)
  }
  const task = await applyPluginFixture(sut)
  await settled(sut, task.id, 'ready_for_manual_review')
  assert.equal(checked, true)
})

for (const point of ['dispatch', 'response', 'repair']) {
  test('stale plugin evidence stops review at ' + point, async t => {
    const sut = makePluginSut(t)
    const run = sut.workflows.model.run.bind(sut.workflows.model)
    let attempts = 0, sent = 0
    sut.workflows.model.run = async input => {
      if (pluginTask(input).stage !== 'quality') return run(input)
      attempts++
      assert.equal(typeof input.beforeDispatch, 'function')
      const invalidate = () => {
        const current = sut.store.tasksWhere(row => row.status === 'running')[0]
        const proposal = sut.store.get('proposals', current.proposalIds[0])
        proposal.decision.digest = digest('replaced receipt')
        sut.store.put('proposals', proposal)
      }
      if (point === 'dispatch' || point === 'repair' && attempts === 2) invalidate()
      await input.beforeDispatch()
      sent++
      const outcome = await run(input)
      if (point === 'response') invalidate()
      if (point === 'repair') outcome.result.reviewAssessment.coverage = []
      return outcome
    }
    const task = await applyPluginFixture(sut)
    const failed = await settled(sut, task.id, 'failed')
    assert.match(failed.error, /Plugin version evidence changed/)
    assert.equal(failed.results.some(row => ['quality','review'].includes(row.stage)), false)
    assert.equal(sent, point === 'dispatch' ? 0 : 1)
    assert.equal(attempts, point === 'repair' ? 2 : 1)
  })
}

test('a manifest created in the workspace cannot acquire tracked plugin evidence', async t => {
  const sut = makeSut(t, [result({paths:[pluginManifestPath]}),
    result({proposals:[change(pluginManifestPath, pluginFixture)]}), result(), result()])
  sut.workflows.productRoot = sut.repository
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const outcome = await run(input)
    const sent = pluginTask(input)
    if (sent.stage === 'quality') {
      assert.equal(sent.pluginVersionEvidence, undefined)
      markPluginReviewIncomplete(outcome.result.reviewAssessment)
    }
    return outcome
  }
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const held = await settled(sut, task.id, 'revision_required')
  assert.equal(held.results.at(-1).result.reviewAssessment.objectiveGate, 'partial')
})

const truncatedHash = hash => hash.slice(0, 24) + hash.slice(32)
const anchoredChange = (path, before, replacement) => ({
  title: 'Edit ' + path, reason: 'Fixture scope',
  changes: [{ path, baseSha256: truncatedHash(digest(before)), edits: [{ search: before, replacement, startLine: null }] }],
})

test('OpenAPI uses frozen skill after implementation and requires a separate exact diff approval', async t => {
  const impact = { openApi: required('api.yaml'), other: none() }
  const sut = makeSut(t, [result({ paths: ['file.txt', 'api.yaml'], documentation: impact }), result({ proposals: [change('file.txt', 'after')] }), result({ paths: ['api.yaml'], documentation: impact }), result({ proposals: [change('api.yaml', 'verified contract')] }), result(), result()])
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const docs = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.equal(docs.stage, 'openapi')
  assert.throws(() => readFileSync(join(sut.workspace.path, 'api.yaml')), /ENOENT/)
  assert.ok(sut.prompts.some(prompt => prompt.includes('\nSTAGE INSTRUCTIONS\n$repo-openapi-docs\n')))
  await approveNext(sut, task.id)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(done.results.map(item => item.stage), ['plan', 'execute', 'simplify', 'documentation-check', 'openapi', 'quality', 'review', 'understanding'])
  assert.equal(readFileSync(join(sut.workspace.path, 'api.yaml'), 'utf8'), 'verified contract')
})

test('documentation-only profile routes non-HTTP docs without requiring an OpenAPI skill', async t => {
  const impact = { openApi: none(), other: required('README.md', 'Operation') }
  const sut = makeSut(t, [result({ paths: ['README.md'], documentation: impact }), result({ paths: ['README.md'], documentation: impact }), result({ proposals: [anchoredChange('README.md', 'Old guidance', 'Operational behavior')] }), result(), result()], false)
  writeFileSync(join(sut.workspace.path, 'README.md'), 'Old guidance')
  const task = await startPlanned(sut, 'documentation')
  const pending = await approveNext(sut, task.id)
  assert.equal(pending.stage, 'documentation')
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.equal(done.results.some(item => item.stage === 'openapi'), false)
  assert.equal(readFileSync(join(task.cwd, 'README.md'), 'utf8'), 'Operational behavior')
})

test('documentation assessment that restates its required edit as remaining work still schedules the writer', async t => {
  const impact = { openApi: none(), other: required('README.md', 'Operation') }
  const pending = { completedItems: ['Assessed README.md'], deviations: [], remainingWork: ['Update README.md Operation section'] }
  const sut = makeSut(t, [result({ paths: ['README.md'], documentation: impact }), result({ paths: ['README.md'], documentation: impact, deliveryDetails: pending }), result({ proposals: [change('README.md', 'Operational behavior')] }), result(), result()], false)
  const task = await startPlanned(sut, 'documentation')
  const writer = await approveNext(sut, task.id)
  assert.equal(writer.stage, 'documentation')
  await settled(sut, task.id, 'ready_for_manual_review')
})

test('documentation assessment remaining work without a required documentation edit still holds the activity', async t => {
  const impact = { openApi: none(), other: required('README.md', 'Operation') }
  const pending = { completedItems: ['Assessed README.md'], deviations: [], remainingWork: ['Confirm runtime behavior manually'] }
  const sut = makeSut(t, [result({ paths: ['README.md'], documentation: impact }), result({ documentation: documentation(), deliveryDetails: pending })], false)
  const task = await startPlanned(sut, 'documentation')
  const held = await settled(sut, task.id, 'revision_required')
  assert.match(held.error, /trabalho pendente/)
})

test('a new documentation target requires revised human scope even if its file was approved', async t => {
  const planned = { openApi: required('api.yaml'), other: none() }
  const discovered = { openApi: required('api.yaml', 'POST /items'), other: none() }
  const sut = makeSut(t, [result({ paths: ['api.yaml'], documentation: planned }), result({ paths: ['api.yaml'], documentation: discovered })])
  const task = await startPlanned(sut)
  const held = await settled(sut, task.id, 'revision_required')
  assert.match(held.error, /scope expanded/)
  assert.equal(sut.store.list('proposals').length, 0)
})

test('missing OpenAPI skill blocks before plan approval instead of using target guidance', async t => {
  const sut = makeSut(t, [result({ paths: ['api.yaml'], documentation: { openApi: required('api.yaml'), other: none() } })], false)
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'hotfix', goal: 'Fix contract' })
  sut.workflows.enqueue(task.id)
  for (let i = 0; i < 100 && sut.store.get('tasks', task.id).status !== 'failed'; i++) await new Promise(resolve => setTimeout(resolve, 5))
  assert.match(sut.store.get('tasks', task.id).error, /skill is missing/)
  assert.equal(sut.store.get('tasks', task.id).plan, null)
})

test('remediation repeats documentation assessment and specialized reconciliation before reviews', async t => {
  const impact = { openApi: required('api.yaml'), other: none() }
  const check = () => result({ paths: ['api.yaml'], documentation: impact })
  const sut = makeSut(t, [result({ paths: ['file.txt','api.yaml'], documentation: impact }), result(), check(), result(), result({ findings: [{ title: 'Missing response', evidence: ['api.yaml'], severity: 'required', recommendation: 'Correct API docs' }] }), result(), check(), result({ proposals: [change('api.yaml', 'corrected response')] }), result(), result()])
  const task = await startPlanned(sut, 'fix-code-review')
  await settled(sut, task.id, 'awaiting_findings_decision')
  sut.workflows.findings(task.id, 'remediate', 'Approve correction within documented scope')
  await approveNext(sut, task.id)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(done.results.map(item => item.stage), ['plan', 'execute', 'documentation-check', 'openapi', 'quality', 'remediate', 'simplify', 'documentation-check', 'openapi', 'quality', 'review', 'understanding'])
})

test('specialized documentation stage cannot write implementation or broaden a manually revised proposal', async t => {
  const impact = { openApi: required('api.yaml'), other: none() }
  const sut = makeSut(t, [result({ paths: ['file.txt', 'api.yaml'], documentation: impact }), result(), result({ paths: ['api.yaml'], documentation: impact }), result({ proposals: [change('api.yaml', 'docs')] })])
  const task = await startPlanned(sut)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.throws(() => sut.workflows.reviseProposal(pending.proposalIds[0], [{ path: 'file.txt', content: 'unauthorized behavior' }], 'Expand correction'), /outside the approved plan/)
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'before')
})

test('read-only code review never inserts documentation writers', async t => {
  const sut = makeSut(t, [result(), result()])
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'code-review', goal: 'Review contract' })
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'completed')
  assert.deepEqual(done.results.map(item => item.stage), ['quality', 'review'])
  assert.equal(sut.store.list('proposals').length, 0)
})


test('newly discovered documentation files cannot inherit implementation write authority', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt', 'api.yaml'] }), result(), result({ paths: ['api.yaml'], documentation: { openApi: required('api.yaml'), other: none() } })])
  const task = await startPlanned(sut)
  await settled(sut, task.id, 'revision_required')
  assert.equal(sut.store.list('proposals').length, 0)
})

test('custom flow cannot omit the mandatory assessment even when optional reviews are disabled', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt'] }), result(), result()])
  const manifest = JSON.stringify({devDependencies:{eslint:'8.0.0'}})
  for (const root of [sut.repository,sut.workspace.path]) writeFileSync(join(root,'package.json'),manifest)
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'workspace', stages: ['plan', 'execute'], goal: 'Bounded implementation' })
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut, task.id, 'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id, planned.plan.digest, 'Approve scope')
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(done.results.map(item => item.stage), ['plan', 'execute', 'documentation-check', 'understanding'])
  assert.deepEqual(done.workspaceValidation.checks.eslint,{status:'missing_binary',reason:'binary_not_found'})
  assert.equal(sut.store.events(task.id).some(event=>event.type==='workspace_validation_blocked'),false)
})


test('an unavailable isolated recipe gates execute only for matching paths',async t=>{
  const missing = './fixture-missing-runner'
  for (const path of ['file.txt','tests/fixture.test.mjs']) {
    await t.test(path,async t=>{
      const sut = makeSut(t,[result({paths:[path]}),result({proposals:[change(path,'after')]}),result(),result(),result()])
      const {recipes,digest} = validateTestRecipes({isolated:{command:missing,args:['{paths}'],pathPattern:'^tests/'}})
      sut.store.put('projects',{...sut.project,testRecipes:recipes,testRecipesDigest:digest})
      sut.workflows.focusedTestRunner = async()=>assert.fail('The unavailable recipe must never run.')
      const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Check focused test path applicability'})
      sut.workflows.enqueue(task.id)
      const planned = await settled(sut,task.id,'awaiting_plan_approval')
      sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve scope')

      if (path.startsWith('tests/')) {
        const blocked = await settled(sut,task.id,'blocked')
        assert.equal(blocked.attempts,planned.attempts)
        assert.equal(blocked.workspaceValidation.checks.isolated.reason,'binary_not_found')
        assert.equal(sut.prompts.length,1)
        return
      }

      const pending = await approveNext(sut,task.id)
      assert.equal(pending.attempts,planned.attempts+1)
      assert.equal(pending.workspaceValidation.checks.isolated.reason,'binary_not_found')
      const done = await settled(sut,task.id,'ready_for_manual_review')
      assert.ok(done.results.some(entry=>entry.stage==='quality'))
      assert.equal(done.testEvidence.status,'skipped_no_paths')
      assert.deepEqual(done.testEvidence.paths,[])
      assert.equal(sut.store.events(task.id).some(event=>event.type==='workspace_validation_blocked'),false)
    })
  }
})

test('a package-less target can execute and use an independent recipe despite principal inventory errors',async t=>{
  const sut = makeSut(t,[result({paths:['file.txt']}),result({proposals:[change('file.txt','after')]}),result(),result(),result()])
  writeFileSync(join(sut.repository,'package.json'),'{"private":true}')
  writeFileSync(join(sut.repository,'pnpm-workspace.yaml'),'packages: &members ["packages/*"]\n')
  const {recipes,digest} = validateTestRecipes({isolated:{command:'node',args:['{paths}']}})
  sut.store.put('projects',{...sut.project,testRecipes:recipes,testRecipesDigest:digest})
  sut.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const calls = []
  sut.workflows.focusedTestRunner = async(cwd,command,args)=>{
    calls.push({cwd,command,args})
    return {exitCode:0,durationMs:1,stdout:'',stderr:''}
  }

  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Verify package-less target preparation'})
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve scope')
  const pending = await approveNext(sut,task.id)
  assert.equal(pending.attempts,planned.attempts+1)
  assert.equal(pending.workspaceValidation.packages,'not_declared')
  assert.equal(pending.workspaceValidation.dependencyOrigin,'none')
  assert.deepEqual(pending.workspaceValidation.differences,[])
  assert.equal(pending.workspaceValidation.canInstall,false)
  assert.equal(pending.workspaceValidation.checks.eslint.status,'not_declared')
  assert.equal(pending.workspaceValidation.checks.isolated.status,'ready')

  const done = await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.testEvidence.status,'passed')
  assert.deepEqual(calls,[{cwd:task.cwd,command:'node',args:['file.txt']}])
  assert.equal(sut.store.events(task.id).some(event=>event.type==='workspace_validation_blocked'),false)
})

test('Blocking questions reach checkpoints without a second provider call', async t => {
  const sut = makeSut(t, [result({ questions: ['Which contract is intended?'] })])
  sut.workflows.decisions = { assertReady() {}, route: async task => ({ project: task.project, assessment: null }), advise: async () => assert.fail('Unexpected advisory request') }
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Bounded work' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_answers')
  assert.equal(pending.plan, null)
  assert.deepEqual(pending.decisionAssessments, [])
  assert.equal(pending.questionCheckpoints[0].status,'open')
  assert.equal(sut.store.list('proposals').length, 0)
})


test('unresolved planning uncertainty creates a blocking checkpoint even without model questions',async t=>{
  const sut=makeSut(t,[result({paths:['file.txt'],uncertainties:[{kind:'product_decision',question:'Which contract is approved?',evidence:['file.txt']}]})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Clarify contract'})
  sut.workflows.enqueue(task.id)
  const pending=await settled(sut,task.id,'awaiting_answers')
  assert.equal(pending.plan,null);assert.equal(pending.questionCheckpoints.length,1)
})


test('required external artifacts pause the pipeline before reviews instead of allowing model generation',async t=>{
  const sut=makeSut(t,[result({paths:['migration.sql'],externalArtifacts:[{path:'migration.sql',kind:'migration',reason:'Operator-generated artifact'}]}),result()])
  const task=await startPlanned(sut)
  const paused=await settled(sut,task.id,'awaiting_artifacts')
  assert.equal(paused.stage,'documentation-check')
  assert.equal(paused.results.some(item=>['quality','review'].includes(item.stage)),false)
  assert.equal(sut.store.list('proposals').length,0)
})


test('simplification proposes only reviewed changed paths and waits for exact approval', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt'] }), result({ proposals: [change('file.txt', 'redundant implementation')] }), result(), result(), result()], true,
    { simplify: [result({ summary: 'Remove a redundant branch while preserving output.', proposals: [change('file.txt', 'simpler implementation')] })] })
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.equal(pending.stage, 'simplify')
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'redundant implementation')
  await approveNext(sut, task.id)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.equal(readFileSync(join(sut.workspace.path, 'file.txt'), 'utf8'), 'simpler implementation')
  assert.equal(done.understanding.baseline, done.finalDigest)
  assert.equal(done.results.at(-1).stage, 'understanding')
})

test('simplification cannot change an untouched approved path or broaden a manual revision', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt','untouched.txt'] }), result({ proposals: [change('file.txt','after')] })], true,
    { simplify: [result({ proposals: [change('file.txt','simpler')] })] })
  const task = await startPlanned(sut)
  await approveNext(sut, task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  const proposal = pending.proposalIds.map(id => sut.store.get('proposals',id)).find(item => item.status === 'pending')
  assert.equal(pending.stage,'simplify')
  assert.throws(() => sut.workflows.reviseProposal(proposal.id,[{path:'untouched.txt',content:'scope creep'}],'Broaden cleanup'),/outside the approved plan/)
  sut.workflows.decide(proposal.id,{decision:'reject',digest:proposal.digest,note:'Keep current implementation; revise scope separately'})
  assert.equal(sut.store.get('tasks',task.id).status,'revision_required')
})

test('a final explanation cannot write files or silently omit maintenance evidence', async t => {
  for (const output of [result({ paths:['file.txt'], understanding:explanation(), proposals:[change('file.txt','unauthorized')] }), result({ paths:['file.txt'], understanding:{objective:'Incomplete'} })]) {
    const sut=makeSut(t,[],true,{understanding:[output]})
    const task=sut.workflows.create({projectId:sut.project.id,profile:'understanding',goal:'Explain file.txt'})
    sut.workflows.enqueue(task.id)
    for(let i=0;i<100&&sut.store.get('tasks',task.id).status!=='failed';i++)await new Promise(resolve=>setTimeout(resolve,5))
    assert.equal(sut.store.get('tasks',task.id).status,'failed')
    assert.equal(sut.store.list('proposals').length,0)
    assert.equal(readFileSync(join(sut.repository,'file.txt'),'utf8'),'before')
  }
})

test('explicit understanding profile explains a flow without creating a workspace', async t => {
  const sut=makeSut(t,[])
  const task=sut.workflows.create({projectId:sut.project.id,profile:'understanding',goal:'Explain the file.txt flow'})
  sut.workflows.enqueue(task.id)
  const done=await settled(sut,task.id,'completed')
  assert.equal(done.workspaceId,null)
  assert.equal(done.understanding.changes,'file.txt: updated content')
  assert.deepEqual(done.results.map(item=>item.stage),['understanding'])
})


test('a required simplification finding blocks until an explicit disposition', async t => {
  const sut=makeSut(t,[result({paths:['file.txt']}),result(),result(),result(),result()],true,
    {simplify:[result({findings:[{title:'Redundant path obscures a required guard',evidence:['file.txt'],severity:'required',recommendation:'Inspect the guard before delivery'}]})]})
  writeFileSync(join(sut.workspace.path,'file.txt'),'pending simplification')
  const task=await startPlanned(sut)
  const pending=await settled(sut,task.id,'awaiting_findings_decision')
  assert.equal(pending.stage,'simplify')
  assert.equal(pending.results.some(item=>item.stage==='understanding'),false)
  sut.workflows.findings(task.id,'accept','Operator reviewed the guard and accepts the bounded finding')
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.findingDecisions.at(-1).decision,'accept')
  assert.ok(done.understanding)
})

test('new stages select frozen project skills and never read changed live guidance', async t => {
  const sut=makeSut(t,[result({paths:['file.txt']}),result(),result(),result(),result()])
  for(const name of ['repo-simplify','repo-delivery-understanding']) {
    const directory=join(sut.repository,'.codex/skills',name);mkdirSync(directory,{recursive:true})
    writeFileSync(join(directory,'SKILL.md'),'Original frozen procedure: '+name)
  }
  writeFileSync(join(sut.workspace.path,'file.txt'),'pending simplification')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Bounded feature',provider:'codex'})
  for(const name of ['repo-simplify','repo-delivery-understanding'])writeFileSync(join(sut.repository,'.codex/skills',name,'SKILL.md'),'STALE REPLACEMENT MUST NOT LOAD')
  sut.workflows.enqueue(task.id)
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve frozen scope')
  await settled(sut,task.id,'ready_for_manual_review')
  for(const name of ['repo-simplify','repo-delivery-understanding']) {
    const prompt=sut.prompts.find(value=>value.includes('\nSTAGE INSTRUCTIONS\n$'+name+'\n'))
    assert.ok(prompt)
    assert.ok(prompt.includes('Original frozen procedure: '+name))
    assert.ok(prompt.includes('immutable JSON snapshot '+JSON.stringify(sut.store.path('snapshots',task.snapshotId))))
    assert.doesNotMatch(prompt,/Use verified HTTP contracts\./)
    assert.equal(prompt.includes('STALE REPLACEMENT MUST NOT LOAD'),false)
  }
})


test('feature analyses use frozen skills, stay read-only and reject implementation routing', async t => {
  const analysis = { decision: 'keep_together', reason: 'One cohesive change', baseRole: 'Single feature', evidence: ['file.txt'], slices: [], waves: [], integrationOrder: [], risks: [], openQuestions: [] }
  for (const name of ['feature-decompose', 'feature-split-prs']) {
    const sut = makeSut(t, [result({ featureAnalysis: analysis })])
    mkdirSync(join(sut.repository, '.codex/skills/repo-' + name), { recursive: true })
    writeFileSync(join(sut.repository, '.codex/skills/repo-' + name, 'SKILL.md'), 'FROZEN ANALYSIS POLICY')
    const task = sut.workflows.create({ projectId: sut.project.id, profile: name, goal: 'Assess feature' })
    sut.workflows.enqueue(task.id)
    const done = await settled(sut, task.id, 'completed')
    assert.equal(done.featureAnalysis.decision, 'keep_together')
    assert.equal(done.workspaceId, null)
    assert.equal(done.proposalIds.length, 0)
    assert.match(sut.prompts[0], /FROZEN ANALYSIS POLICY/)
    assert.throws(() => sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Wrong route', executionSkill: 'repo-' + name, skillInput: { scope: 'Feature' } }), /implementation skill/)
  }
})

test('analysis fails closed for missing skills and file proposals', async t => {
  const sut = makeSut(t, [result({ proposals: [change('file.txt', 'unauthorized')] })])
  assert.throws(() => sut.workflows.create({ projectId: sut.project.id, profile: 'feature-decompose', goal: 'Assess' }), /missing from the frozen/)
  mkdirSync(join(sut.repository, '.codex/skills/repo-feature-decompose'), { recursive: true })
  writeFileSync(join(sut.repository, '.codex/skills/repo-feature-decompose/SKILL.md'), 'Read only')
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'feature-decompose', goal: 'Assess' })
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'failed')
  assert.match(done.error, /read-only/)
  assert.equal(done.proposalIds.length, 0)
})


test('analysis can inspect a dirty sibling worktree but rejects a foreign repository', async t => {
  const sut = makeSut(t, [result({ featureAnalysis: { decision: 'keep_together', reason: 'Cohesive', baseRole: 'Single feature', evidence: ['file.txt'], slices: [], waves: [], integrationOrder: [], risks: [], openQuestions: [] } })])
  mkdirSync(join(sut.repository, '.codex/skills/repo-feature-split-prs'), { recursive: true })
  writeFileSync(join(sut.repository, '.codex/skills/repo-feature-split-prs/SKILL.md'), 'SELECTED SOURCE ONLY')
  const sibling = join(sut.root, 'sibling')
  execFileSync('git', ['-C', sut.repository, 'worktree', 'add', '--detach', sibling, 'HEAD'], { stdio: 'ignore' })
  writeFileSync(join(sibling, 'file.txt'), 'Dirty feature to preserve')
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'feature-split-prs', analysisWorktree: sibling, goal: 'Assess existing diff' })
  writeFileSync(join(sut.repository, '.codex/skills/repo-feature-split-prs/SKILL.md'), 'NEW SOURCE MUST NOT REPLACE FROZEN SKILL')
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'completed')
  assert.equal(done.cwd, sibling)
  assert.equal(done.workspaceId, null)
  assert.equal(readFileSync(join(sibling, 'file.txt'), 'utf8'), 'Dirty feature to preserve')
  assert.match(sut.prompts[0], /SELECTED SOURCE ONLY/)
  assert.doesNotMatch(sut.prompts[0], /NEW SOURCE MUST NOT REPLACE/)
  assert.equal(sut.workflows.analysisFreshness(done), 'current')
  writeFileSync(join(sibling, 'file.txt'), 'Later operator change')
  assert.equal(sut.workflows.analysisFreshness(done), 'stale')
  assert.throws(() => sut.workflows.create({ projectId: sut.project.id, profile: 'feature-split-prs', analysisWorktree: sut.workspace.path, goal: 'Foreign clone' }), /registered repository/)
  assert.throws(() => sut.workflows.create({ projectId: sut.project.id, profile: 'feature', analysisWorktree: sibling, createWorkspace: true, goal: 'Cannot write' }), /read-only analysis/)
})

function documentationTask(sut){
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Fixture documentation assessment'})
  task.stage='documentation-check';task.stageIndex=0;task.stages=['documentation-check'];task.plan={paths:['file.txt'],documentation:documentation()}
  sut.store.put('tasks',task);return task
}
test('contradictory documentation gets one bounded correction and retains rejected output and usage',async t=>{
  const bad=result({documentation:{openApi:{...none(),targets:['Should be evidence only']},other:none()}})
  const sut=makeSut(t,[bad,result()]),task=documentationTask(sut)
  const run=sut.workflows.model.run.bind(sut.workflows.model);sut.workflows.model.run=async input=>({...await run(input),usage:{input_tokens:10,cached_input_tokens:5,output_tokens:2}})
  sut.workflows.enqueue(task.id)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.attempts,2);assert.equal(done.tokens,24);assert.equal(done.invalidOutputs.length,1)
  assert.deepEqual(done.invalidOutputs[0].result,bad);assert.equal(done.results.length,1)
  assert.match(sut.prompts[1],/HOST OUTPUT VALIDATION.*not_applicable/s)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})
test('repeated contradictory documentation fails closed without unbounded model retries',async t=>{
  const bad=result({documentation:{openApi:{...none(),targets:['Contradiction']},other:none()}})
  const sut=makeSut(t,[bad,bad]),task=documentationTask(sut)
  sut.workflows.enqueue(task.id)
  for(let i=0;i<100&&sut.workflows.active.has(task.id);i++)await new Promise(resolve=>setTimeout(resolve,10))
  const failed=sut.store.get('tasks',task.id)
  assert.equal(failed.status,'failed');assert.equal(sut.prompts.length,2);assert.equal(failed.invalidOutputs.length,2);assert.equal(failed.results.length,0)
  assert.equal(failed.stage,'documentation-check');assert.equal(sut.store.list('proposals').length,0)
})

test('review-fix reviews first and selected corrections return to an approvable plan in the same task',async t=>{
  const finding={title:'Mismatch',severity:'required',rootCauseKey:'fixture',evidence:['file.txt'],recommendation:'Correct fixture'}
  const sut=makeSut(t,[result({findings:[finding]}),result({paths:['file.txt']})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'review-fix',goal:'Review then correct'})
  sut.workflows.enqueue(task.id);const held=await settled(sut,task.id,'awaiting_findings_decision')
  assert.equal(held.stage,'review');assert.equal(held.plan,null)
  sut.workflows.findings(task.id,'remediate','Correct only this cause')
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  assert.equal(planned.id,task.id);assert.equal(planned.stage,'plan');assert.equal(planned.selectedFindings.length,1);assert.equal(planned.plan.approval,undefined)
})

test('new features use frozen discovery before planning while existing task stages remain unchanged',async t=>{
  const sut=makeSut(t,[result({summary:'Discovery evidence'}),result({paths:['file.txt']})])
  const existing=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Existing task'})
  mkdirSync(join(sut.repository,'.codex/skills/repo-feature-brainstorm'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-brainstorm/SKILL.md'),'Discover bounded scope')
  const fresh=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'New task'})
  assert.equal(fresh.stage,'intake');assert.equal(sut.store.get('tasks',existing.id).stage,'plan')
  sut.workflows.enqueue(fresh.id);await settled(sut,fresh.id,'awaiting_plan_approval');assert.match(sut.prompts[0],/\$repo-feature-brainstorm/)
})

test('evidenced planning schedules frozen decomposition, and keep-together resumes the same plan gate',async t=>{
  const analysis={decision:'keep_together',reason:'Coupling outweighs coordination benefit',baseRole:'Single change',evidence:['file.txt'],slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}
  const sut=makeSut(t,[result({splitAssessment:{recommended:true,reason:'Check distinct outcomes',evidence:['file.txt']}}),result({featureAnalysis:analysis})])
  mkdirSync(join(sut.repository,'.codex/skills/repo-feature-decompose'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-decompose/SKILL.md'),'FROZEN DECOMPOSITION')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Assess coherent deliverables'});sut.workflows.enqueue(task.id)
  const held=await settled(sut,task.id,'awaiting_plan_approval');assert.deepEqual(held.results.map(item=>item.stage),['plan','feature-decompose']);assert.equal(held.plan.approval,undefined);assert.equal(held.proposalIds.length,0);assert.equal(held.stage,'feature-decompose');assert.match(sut.prompts[1],/FROZEN DECOMPOSITION/)
})

test('small work and hotfixes skip decomposition even when the frozen skill is available',async t=>{
  for(const [profile,recommended] of [['feature',false],['hotfix',true]]){
    const sut=makeSut(t,[result({splitAssessment:{recommended,reason:'Fixture assessment',evidence:['file.txt']}})])
    mkdirSync(join(sut.repository,'.codex/skills/repo-feature-decompose'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-decompose/SKILL.md'),'Read only')
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile,goal:'Small cohesive scope'});sut.workflows.enqueue(task.id)
    const held=await settled(sut,task.id,'awaiting_plan_approval');assert.equal(held.results.length,1);assert.equal(held.stage,'plan')
  }
})

test('final review can assess extraction before handoff without automatically applying a split',async t=>{
  const analysis={decision:'split',reason:'Two independent behaviors',baseRole:'Foundation',evidence:['file.txt'],slices:['a','b'].map(id=>({id,parentFeature:'feature',title:id,paths:[id+'.txt'],dependsOn:[],branch:'feature/'+id,startRef:'proposed',worktree:'proposed',prTarget:'develop',acceptanceCriteria:['Behavior'],validation:['CI pending'],edits:[]})),waves:[['a','b']],integrationOrder:['a','b'],risks:[],openQuestions:[]}
  const sut=makeSut(t,[],true,{review:[result({splitAssessment:{recommended:true,reason:'Independent outcomes',evidence:['file.txt']}})],'feature-split-prs':[result({featureAnalysis:analysis})]})
  mkdirSync(join(sut.repository,'.codex/skills/repo-feature-split-prs'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-split-prs/SKILL.md'),'EXTRACTION POLICY')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Review completed work'});task.stageIndex=task.stages.indexOf('review');task.stage='review';task.plan={paths:['file.txt'],approval:{note:'Fixture scope'},externalArtifacts:[]};sut.store.put('tasks',task);sut.workflows.enqueue(task.id)
  const held=await settled(sut,task.id,'awaiting_split_decision');assert.equal(held.stage,'feature-split-prs');assert.equal(held.featureAnalysis.decision,'split');assert.equal(sut.store.list('tasks').length,1);assert.equal(sut.store.list('splits').length,0)
})

test('analysis questions block integrated continuation and answers resume that same analysis',async t=>{
  const analysis={decision:'keep_together',reason:'Cohesive scope',baseRole:'Single change',evidence:['file.txt'],slices:[],waves:[],integrationOrder:[],risks:[],openQuestions:[]}
  const sut=makeSut(t,[result({splitAssessment:{recommended:true,reason:'Potential independent outcomes',evidence:['file.txt']}}),result({featureAnalysis:analysis,questions:['Confirm the shared contract?']}),result({featureAnalysis:analysis})])
  mkdirSync(join(sut.repository,'.codex/skills/repo-feature-decompose'),{recursive:true});writeFileSync(join(sut.repository,'.codex/skills/repo-feature-decompose/SKILL.md'),'Read only')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Assess boundaries'});sut.workflows.enqueue(task.id)
  const held=await settled(sut,task.id,'awaiting_answers');assert.equal(held.stage,'feature-decompose');assert.deepEqual(held.questions,['Confirm the shared contract?'])
  sut.workflows.answer(task.id,'Use the current contract');const planned=await settled(sut,task.id,'awaiting_plan_approval');assert.equal(planned.id,task.id);assert.equal(planned.answers.length,1);assert.equal(sut.store.list('tasks').length,1)
})


test('instruction improvement without a bound project skill fails before model execution', async t => {
  const sut = makeSut(t, [])
  const project = { ...sut.project, skills: {} }; sut.store.put('projects', project)
  const task = sut.workflows.create({ projectId: project.id, profile: 'improvement', goal: 'Improve project instructions' })
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'failed')
  assert.match(done.error, /Skills por etapa/)
  assert.equal(sut.prompts.length, 0)
  assert.equal(done.proposalIds.length, 0)
})

test('one mixed triage routes two frozen skills with separate scope and approvals', async t => {
  const impact = { openApi: required('api.yaml'), other: none() }
  const check = () => result({paths:['api.yaml'], documentation:impact})
  const finding = skill => ({title: skill, remediationSkill: skill, evidence:['file.txt'], severity:'required', recommendation:'Correct the selected cause'})
  const sut = makeSut(t, [
    result({paths:['file.txt','api.yaml'], documentation:impact}), result(), check(), result(),
    result({findings:[finding('repo-execute'),finding('repo-openapi-docs')]}),
    result({proposals:[change('file.txt','fixed')]}), result({proposals:[change('api.yaml','fixed docs')]}),
    check(), result(), result(), result(),
  ])
  const task = await startPlanned(sut)
  const paused = await settled(sut, task.id, 'awaiting_findings_decision')
  const selected = paused.results.at(-1).result.findings
  sut.workflows.findings(task.id, 'remediate', 'Fix both causes', selected)
  const code = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.deepEqual(code.selectedFindings.map(item => item.id), [selected[0].id])
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'), 'before')
  assert.throws(() => sut.workflows.reviseProposal(code.proposalIds.at(-1), [{path:'api.yaml',content:'early'}], 'Attempt'), /outside the approved plan/)
  await approveNext(sut, task.id)
  const docs = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.deepEqual(docs.selectedFindings.map(item => item.id), [selected[1].id])
  assert.equal(docs.remediationSkill, 'repo-openapi-docs')
  assert.throws(() => sut.workflows.reviseProposal(docs.proposalIds.at(-1), [{path:'file.txt',content:'again'}], 'Attempt'), /outside the approved plan/)
  await approveNext(sut, task.id)
  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.equal(done.remediationRounds, 1)
  assert.equal(done.findingDecisions.length, 1)
  assert.deepEqual(done.findingDecisions[0].ids, selected.map(item => item.id))
  assert.deepEqual(done.results.slice(-7).map(item => item.stage), ['remediate','simplify','documentation-check','openapi','quality','review','understanding'])
})

test('pure OpenAPI remediation repeats the reviews at the corrected baseline', async t => {
  const impact = {openApi:required('api.yaml'),other:none()}
  const sut = makeSut(t, [
    result({paths:['api.yaml'],documentation:impact}), result({paths:['api.yaml'],documentation:impact}), result(),
    result({findings:[{title:'Document auth',remediationSkill:'repo-openapi-docs',severity:'required',recommendation:'Add auth',evidence:['api.yaml']}]}),
    result({proposals:[change('api.yaml','corrected')]}), result(), result(),
  ])
  const task = await startPlanned(sut)
  await settled(sut,task.id,'awaiting_findings_decision')
  sut.workflows.findings(task.id,'remediate','Correct contract')
  await approveNext(sut,task.id)
  const done = await settled(sut,task.id,'ready_for_manual_review')
  assert.deepEqual(done.results.slice(-4).map(item=>item.stage), ['remediate','quality','review','understanding'])
  assert.ok(done.results.slice(-3).every(item=>item.baseline === done.finalDigest))
})

test('preparation freezes guides and applies only the reviewed document proposal', async t => {
  const path = '.codex/skills/_shared/architecture.md'
  const changes = [{ path, content: 'The fixture entry is file.txt.' }]
  const sut = makeSut(t, [result({ proposals: [{ title: 'Document entry', reason: 'Missing architecture', evidence: ['file.txt'], changes }] })])
  const create = options => sut.workflows.create({ projectId: sut.project.id, profile: 'onboarding', goal: 'Prepare instructions', ...options })
  const task = create({})
  assert.deepEqual(task.preparation.topics, ['architecture', 'testing'])
  const frozen = sut.store.get('snapshots', task.snapshotId)
  assert.equal(task.preparation.digest, frozen.preparation.digest)
  sut.workflows.enqueue(task.id)
  const waiting = await settled(sut, task.id, 'awaiting_changes_approval')
  assert.match(sut.prompts[0], /# Reconstruct the implemented architecture/)
  assert.doesNotMatch(sut.prompts[0], /^\$fixture-instruction-improvement/)
  const proposal = sut.store.get('proposals', waiting.proposalIds[0])
  assert.throws(() => readFileSync(join(sut.repository, path)), /ENOENT/)
  assert.throws(() => sut.workflows.decide(proposal.id, { decision: 'approve', digest: 'stale', note: 'Reviewed' }), /changed/)
  sut.workflows.decide(proposal.id, { decision: 'approve', digest: proposal.digest, note: 'Reviewed' })
  assert.equal(readFileSync(join(sut.repository, path), 'utf8'), changes[0].content)
  assert.deepEqual(create({}).preparation.topics, ['testing'])
  assert.deepEqual(create({ preparationMode: 'architecture' }).preparation.topics, ['architecture'])
  assert.equal(sut.store.get('snapshots', task.snapshotId).preparation.digest, frozen.preparation.digest)
  assert.throws(() => create({ preparationMode: '../unsafe' }), /inválida/)
  assert.throws(() => create({ profile: 'question', preparationMode: 'both' }), /Preparar projeto/)
})

test('instruction proposals receive frozen base hashes so tool-less workers can anchor edits', async t => {
  const { createHash } = await import('node:crypto')
  const base = createHash('sha256').update('Project instructions').digest('hex')
  const edit = { title: 'Clarify tests', reason: 'Testing guidance', changes: [{ path: 'AGENTS.md', baseSha256: base, edits: [{ search: 'Project instructions', replacement: 'Project instructions\nRun node --test.', startLine: null }] }] }
  const sut = makeSut(t, [result({ paths: ['AGENTS.md'], proposals: [edit], deliveryDetails: { completedItems: ['Proposed AGENTS.md edit'], deviations: [], remainingWork: [] } })])
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'onboarding', goal: 'Prepare instructions' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  const sent = JSON.parse(sut.prompts[0].split('\n\nTASK\n')[1].trimStart().split('\n')[0])
  assert.equal(sent.proposalBaseHashes['AGENTS.md'], base)
  assert.equal(Object.keys(sent.proposalBaseHashes)[0], 'AGENTS.md')
  const proposal = sut.store.get('proposals', pending.proposalIds[0])
  assert.match(proposal.changes[0].after, /Run node --test/)
})

test('instruction proposals from a ref reject equivalent paths across groups', async t => {
  const { createHash } = await import('node:crypto')
  const before = 'Project instructions'
  const baseSha256 = createHash('sha256').update(before).digest('hex')
  const entryInstruction = './AGENTS.md'
  const proposals = ['AGENTS.md', entryInstruction].map(path => ({
    title: 'Clarify ' + path,
    reason: 'Testing guidance',
    changes: [{ path, baseSha256, edits: [{ search: before, replacement: 'Updated instructions', startLine: null }] }],
  }))
  const sut = makeSut(t, [result({ proposals })])
  const project = new Projects(sut.store).save({
    ...sut.project,
    instructionsRef: 'HEAD',
    instructionPaths: [entryInstruction, '.codex/skills'],
    entryInstruction,
    requiredInstructionPaths: [entryInstruction],
  })
  const task = sut.workflows.create({ projectId: project.id, profile: 'onboarding', goal: 'Prepare instructions' })
  sut.workflows.enqueue(task.id)

  const failed = await settled(sut, task.id, 'failed')
  assert.match(failed.error, /Independent proposals overlap/)
  assert.deepEqual(failed.proposalIds, [])
  assert.deepEqual(sut.store.list('proposals'), [])
  assert.equal(readFileSync(join(sut.repository, 'AGENTS.md'), 'utf8'), before)
})

test('complete preparation guidance permits zero proposals', async t => {
  const sut = makeSut(t, [result()])
  for (const name of ['ARCHITECTURE.md', 'test-authoring.md']) writeFileSync(join(sut.repository, '.codex/skills', name), 'Existing fixture guidance')
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'onboarding', goal: 'Verify existing guidance' })
  assert.deepEqual(task.preparation.topics, [])
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'completed')
  assert.deepEqual(done.proposalIds, [])
  assert.doesNotMatch(sut.prompts[0], /# Reconstruct the implemented architecture|# Reconstruct the project's testing practice/)
})

test('ambiguous overlapping proposals stop before a full-stage retry', async t => {
  const paths = ['dto.txt', 'file.txt']
  const dto = change('dto.txt', 'new DTO')
  const sut = makeSut(t, [result({paths}), result({paths, proposals:[dto,dto]})])
  const task = sut.workflows.create({projectId:sut.project.id, workspaceId:sut.workspace.id,
    profile:'feature', goal:'Expose DTO', limits:{maxAttempts:4}})
  sut.workflows.enqueue(task.id)
  const {plan} = await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,plan.digest,'Approve scope')
  const failed = await settled(sut,task.id,'failed')
  assert.equal(failed.plan.approval.digest,plan.digest)
  assert.equal(failed.attempts,2)
  assert.match(failed.error,/missing from proposal output: file.txt.*Repeated proposal paths: dto.txt.*retry stopped/)
  assert.equal(failed.invalidOutputs.length,1)
  assert.deepEqual(failed.proposalIds,[])
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('omitted approved files are requested without regenerating valid proposal groups',async t=>{
  const paths=['file.txt','next.txt']
  const sut=makeSut(t,[result({paths}),result({paths,proposals:[change('file.txt','after')]}),
    result({paths:['next.txt'],proposals:[change('next.txt','next')]})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'hotfix',goal:'Two approved changes'})
  sut.workflows.enqueue(task.id)
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve both files')
  const pending=await settled(sut,task.id,'awaiting_changes_approval')
  assert.equal(pending.proposalIds.length,2)
  assert.match(sut.prompts.at(-1),/Resume only the missing output files listed here: \["next.txt"\]/)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('inconsistent transport output records missing paths and empty remaining work for revision', async t => {
  const paths = ['file.txt', 'next.txt']
  const deliveryDetails = { completedItems: ['Prepared first file'], deviations: [], remainingWork: [], missingOutputPaths: ['next.txt'] }
  const sut = makeSut(t, [result({ paths }), result({ paths, deliveryDetails, proposals: [change('file.txt', 'after')] })])
  const task = await startPlanned(sut, 'hotfix')
  const stopped = await settled(sut, task.id, 'revision_required')
  assert.equal(stopped.stage, 'execute')
  assert.equal(stopped.proposalIds.length, 0)
  assert.equal(sut.store.list('proposals').length, 0)
  const events = sut.store.events(task.id)
  const event = events.find(item => item.type === 'delivery_incomplete')
  assert.equal(event?.status, 'revision_required')
  assert.deepEqual(event.data, { stage: 'execute', remainingWork: [], missingOutputPaths: ['next.txt'] })
  assert.equal(events.some(item => item.type === 'output_incomplete'), false)
})

test('a transport-only interruption retains completed proposals and resumes only missing files under the same approval', async t => {
  const paths = ['file.txt','next.txt']
  const first = anchoredChange('file.txt', 'before', 'after')
  const second = anchoredChange('next.txt', 'second file', 'second replacement')
  const incomplete = { completedItems:['Prepared first file'],deviations:[],remainingWork:['Transmit next.txt'],missingOutputPaths:['next.txt'] }
  const sut = makeSut(t,[result({paths}),result({deliveryDetails:incomplete,proposals:[first]}),
    result({deliveryDetails:incomplete}),result({proposals:[second]})])
  writeFileSync(join(sut.workspace.path, 'next.txt'), 'second file')
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'hotfix',goal:'Fixture'})
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut,task.id,'awaiting_plan_approval')
  assert.equal(planned.results[0].requestedRuntime.serviceTier,'default')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approved')
  const paused = await settled(sut,task.id,'revision_required')
  assert.deepEqual(paused.pendingOutput.missing,['next.txt'])
  const [retained] = paused.pendingOutput.records.map(index => paused.results[index])
  assert.equal(retained.result.proposals[0].changes[0].baseSha256, digest('before'))
  assert.equal(retained.originalResult.proposals[0].changes[0].baseSha256, first.changes[0].baseSha256)
  assert.equal(sut.store.list('proposals').length,0)
  assert.throws(()=>sut.workflows.resumeOutput(task.id,'stale'),/current incomplete/)
  writeFileSync(join(sut.workspace.path,'file.txt'),'drift')
  assert.throws(()=>sut.workflows.resumeOutput(task.id,planned.plan.digest),/Workspace changed/)
  writeFileSync(join(sut.workspace.path,'file.txt'),'before')
  sut.workflows.resumeOutput(task.id,planned.plan.digest)
  const done = await settled(sut,task.id,'awaiting_changes_approval')
  assert.deepEqual(done.results.map(record => record.stage),['plan','execute','execute','execute'])
  assert.equal(done.proposalIds.length,2)
  assert.equal(done.plan.approval.digest,planned.plan.digest)
  assert.match(sut.prompts.at(-1),/Resume only the missing output files/)
  const resumed = JSON.parse(sut.prompts.at(-1).split('\n\nTASK\n')[1].trimStart().split('\n')[0])
  assert.deepEqual(resumed.proposalBaseHashes, { 'next.txt': digest('second file') })
  assert.deepEqual(done.proposalIds.flatMap(id => sut.store.get('proposals', id).changes), [
    { path: 'file.txt', before: 'before', after: 'after' },
    { path: 'next.txt', before: 'second file', after: 'second replacement' },
  ])
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
  assert.equal(readFileSync(join(sut.workspace.path,'next.txt'),'utf8'),'second file')
})

for (const scenario of ['only tests planned','mixed plan only tests changed','production changed']) {
  const testOnly = scenario !== 'production changed'
  test('continuation documentation respects the actual changed scope: '+scenario, async t => {
    const impact = { openApi:required('api.yaml'), other:none() }
    const outputs = [result({paths:['file.txt','api.yaml'],documentation:impact}),
      result({proposals:[change('file.txt','after')]}),result({paths:['api.yaml'],documentation:impact}),
      result({proposals:[change('api.yaml','verified contract')]}),result(),result()]
    const sut = makeSut(t,outputs)
    const parent = await startPlanned(sut)
    await approveNext(sut,parent.id)
    await approveNext(sut,parent.id)
    const reviewed = await settled(sut,parent.id,'ready_for_manual_review')
    const path = testOnly ? 'api.test.js' : 'api.js'
    const paths = [path,'api.yaml',...(scenario === 'mixed plan only tests changed' ? ['file.txt'] : [])]
    const child = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,parentTaskId:parent.id,profile:'hotfix',goal:'Follow-up'})
    outputs.push(result({paths,documentation:impact,planDetails:{ reuseParentDocumentation:true,
      acceptanceCriteria:['Verification'],steps:[{description:'Verify',paths,validation:'Fixture'}],risks:[],stopConditions:[],
      assumptions:[],exclusions:[],rollbackPlan:'Restore',evidence:['file.txt'],patternChecks:paths.map(path=>({path,precedentPath:'file.txt',classification:'existing_pattern',reason:'Existing fixture',evidence:['file.txt']})) }}),
      result({proposals:[change(path,'new fixture')]}))
    if (!testOnly) outputs.push(result({paths:['api.yaml'],documentation:impact}),result())
    outputs.push(result(),result())
    sut.workflows.enqueue(child.id)
    const planned = await settled(sut,child.id,'awaiting_plan_approval')
    assert.equal(planned.baseline,reviewed.finalDigest)
    sut.workflows.approvePlan(child.id,planned.plan.digest,'Approve scope')
    await approveNext(sut,child.id)
    const done = await settled(sut,child.id,'ready_for_manual_review')
    assert.equal(done.results.some(item=>item.stage==='documentation-check'),!testOnly)
    assert.equal(done.results.some(item=>item.stage==='openapi'),!testOnly)
    assert.equal(done.documentationReuse?.parentId,testOnly ? parent.id : undefined)
    assert.deepEqual(done.results.slice(-3).map(item=>item.stage),['quality','review','understanding'])
  })
}

test('automatic test triage uses the speed queued for Quality and defers changes during triage', async t => {
  const sut = makeSut(t, [result({ paths: ['file.txt'] }), result({ proposals: [change('file.txt', 'after')] }), result(), result(), result()])
  const { recipes, digest } = validateTestRecipes({ isolated: { command: 'node', args: ['{paths}'] } })
  sut.store.put('projects', { ...sut.project, testRecipes: recipes, testRecipesDigest: digest })
  sut.workflows.workspaceDependencies.focusedSandboxProbe = async () => true
  sut.workflows.focusedTestRunner = async () => ({
    exitCode: 1, durationMs: 1, stdout: '', stderr: 'AssertionError: fixture failed',
  })
  const task = sut.workflows.create({
    projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Review a failed test',
    lintBeforeReview: false, activityModel: { serviceTier: 'fast' },
  })
  assert.equal(task.testBeforeReview, true)
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  const triageTiers = []
  sut.workflows.model.run = async input => {
    if (input.evidence?.testTriage) {
      triageTiers.push(input.project.serviceTier)
      sut.workflows.configureActivityModel(task.id, { serviceTier: 'fast' })
      return { result: { summary: 'Fixture test failed', failures: [] } }
    }
    const outcome = await run(input)
    if (sut.store.get('tasks', task.id).stage === 'documentation-check') sut.workflows.concurrency = 0
    return outcome
  }
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut, task.id, 'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id, planned.plan.digest, 'Approve fixture scope')
  await approveNext(sut, task.id)

  const queued = await settled(sut, task.id, 'queued')
  assert.equal(queued.stage, 'quality')
  sut.workflows.configureActivityModel(task.id, { serviceTier: 'default' })
  assert.equal(sut.workflows.scheduledModel(task.id).settings.serviceTier, 'default')
  sut.workflows.concurrency = 1
  sut.workflows.pump()

  const done = await settled(sut, task.id, 'ready_for_manual_review')
  assert.deepEqual(triageTiers, ['default'])
  assert.equal(done.testEvidence.triageMeta.requestedRuntime.serviceTier, 'default')
  assert.equal(done.results.find(row => row.stage === 'quality').requestedRuntime.serviceTier, 'default')
  assert.equal(done.results.find(row => row.stage === 'review').requestedRuntime.serviceTier, 'fast')
  assert.equal(sut.workflows.scheduledModel(task.id), null)
})

test('changing speed while running preserves the in-flight attempt and affects the next stage', async t => {
  const sut = makeSut(t,[result({paths:['file.txt']}),result({proposals:[change('file.txt','after')]})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'hotfix',goal:'Fixture',activityModel:{}})
  const usage={input_tokens:10,cached_input_tokens:4,output_tokens:3}
  const run=sut.workflows.model.run.bind(sut.workflows.model)
  const executorTiers = []
  sut.workflows.model.run=async input=>{
    executorTiers.push(input.project.serviceTier)
    input.onEvent({type:'usage',usage})
    return {...await run(input),usage,threadId:null}
  }
  sut.workflows.enqueue(task.id)
  sut.workflows.configureActivityModel(task.id,{ model:'another-model',reasoning:'high',serviceTier:'fast' })
  assert.throws(()=>sut.workflows.configureActivityModel(task.id,{serviceTier:null}),/Invalid service tier/)
  assert.equal(sut.workflows.scheduledModel(task.id).settings.serviceTier,'fast')
  const planned = await settled(sut,task.id,'awaiting_plan_approval')
  assert.equal(planned.results[0].requestedRuntime.serviceTier,'default')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve')
  const done = await settled(sut,task.id,'awaiting_changes_approval')
  assert.equal(done.results[1].requestedRuntime.serviceTier,'fast')
  assert.deepEqual(executorTiers, ['default', 'fast'])
  const recorded=taskUsage(done,sut.store.events(task.id))
  assert.deepEqual(recorded,taskUsage(done,sut.store.stageUsageEvents(task.id)))
  assert.equal(recorded.total,26)
  assert.equal(recorded.cached,8)
  assert.deepEqual(recorded.stages.map(row=>[row.stage,row.provider,row.serviceTier]),[
    ['plan','codex','default'], ['execute','codex','fast'],
  ])
  assert.equal(done.results[1].requestedRuntime.model,'another-model')
  assert.equal(done.results[1].requestedRuntime.reasoning,'high')
  assert.equal(sut.workflows.scheduledModel(task.id),null)
  assert.equal(sut.workflows.configureActivityModel(task.id,{}).project.activityModel,undefined)
})

test('approved file hashes and anchored edits produce the intended diff in one execution', async t => {
  const before = '  limit = 11\r\n  limit = 11\r\n'
  const after = '  limit = 11\r\n  limit = 50\r\n'
  const sut = makeSut(t,[result({paths:['file.txt','api.yaml'],documentation:{openApi:required('api.yaml'),other:none()}}),result(),result(),result()])
  writeFileSync(join(sut.workspace.path,'file.txt'),before)
  writeFileSync(join(sut.workspace.path,'api.yaml'),'reserved for documentation')
  const model = sut.workflows.model
  const original = model.run.bind(model)
  model.run = async input => {
    const task = JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
    if (task.stage === 'simplify') {
      assert.deepEqual(task.proposalBaseHashes, { 'file.txt': digest(after) })
      return original(input)
    }
    if (task.stage !== 'execute') {
      assert.equal(task.proposalBaseHashes,undefined)
      return original(input)
    }
    assert.deepEqual(Object.keys(task.proposalBaseHashes),['file.txt'])
    return {result:withContract(input,result({proposals:[{title:'Update second limit',reason:'Fixture',changes:[
      {path:'file.txt',baseSha256:truncatedHash(task.proposalBaseHashes['file.txt']),edits:[{startLine:2,search:'  limit = 11',replacement:'  limit = 50'}]}
    ]}]}))}
  }
  const task = await startPlanned(sut,'hotfix')
  const pending = await settled(sut,task.id,'awaiting_changes_approval')
  const proposal = sut.store.get('proposals',pending.proposalIds[0])
  assert.equal(pending.attempts,2)
  const execution = pending.results.at(-1)
  assert.equal(execution.originalResult.proposals[0].changes[0].baseSha256, truncatedHash(digest(before)))
  assert.equal(execution.result.proposals[0].changes[0].baseSha256, digest(before))
  assert.deepEqual(proposal.changes, [{ path: 'file.txt', before, after }])
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),before)
  sut.workflows.decide(proposal.id, { decision: 'approve', digest: proposal.digest, note: 'Approve exact CRLF edit' })
  const ready = await settled(sut,task.id,'ready_for_manual_review')
  assert.ok(ready.results.some(record => record.stage === 'simplify'))
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),after)
})

test('a rejected execution can present the same plan in a fresh activity without reusing approval', async t => {
  const sut = makeSut(t, [result({paths:['file.txt']}), result({proposals:[change('file.txt','wrong')]})])
  const parent = await startPlanned(sut)
  const pending = await settled(sut,parent.id,'awaiting_changes_approval')
  const proposal = sut.store.get('proposals',pending.proposalIds[0])
  sut.workflows.decide(proposal.id,{digest:proposal.digest,decision:'reject',note:'Incorrect implementation.'})
  const input = {projectId:parent.projectId,workspaceId:parent.workspaceId,parentTaskId:parent.id,
    goal:parent.goal,profile:parent.profile,rejectedPlanDigest:pending.plan.digest}
  const child = sut.workflows.create(input)
  assert.equal(child.status,'awaiting_plan_approval')
  assert.equal(child.plan.digest,pending.plan.digest)
  assert.equal(child.plan.approval,undefined)
  assert.deepEqual(child.proposalIds,[])
  assert.match(child.answers.at(-1).text,/Incorrect implementation/)
  assert.equal(sut.store.get('proposals',proposal.id).status,'rejected')
  writeFileSync(join(parent.cwd,'file.txt'),'drift')
  assert.throws(()=>sut.workflows.create(input),/checkout changed/)
})

test('current documentation is verified at assessment and advances directly to quality',async t=>{
  const impact = {openApi:required('api.yaml'),other:none()}
  const current = {...impact,openApi:{...impact.openApi,status:'current',evidence:['api.yaml matches GET /items']}}
  const sut=makeSut(t,[result({paths:['file.txt'],documentation:{openApi:none(),other:none()}}),result(),
    result({paths:['api.yaml'],documentation:current}),result(),result()])
  const task=await startPlanned(sut)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.documentation.openApi.status,'current')
  assert.deepEqual(done.results.map(r=>r.stage),['plan','execute','documentation-check','quality','review','understanding'])
})

function measureWorkflow(sut,task,events=sut.store.events(task.id)) {
  const reservations=events.filter(event=>event.type==='runtime_selected').map(event=>event.data)
  assert.equal(new Set(reservations.map(item=>item.attemptId)).size,reservations.length)
  const recipients=sut.calls.map(({stage,provider})=>({stage,provider}))
  assert.deepEqual(reservations.map(({stage,provider})=>({stage,provider})),recipients)
  assert.equal(task.attempts,sut.calls.length)
  assert.equal(sut.prompts.length,sut.calls.length)
  const revisions=new Set()
  let repeatedRevision=0
  for(const record of task.results){
    if(!record.attemptId || !record.baseline || record.recoveredFrom)continue
    const identity=JSON.stringify([record.stage,record.baseline])
    if(revisions.has(identity))repeatedRevision++
    revisions.add(identity)
  }
  const decisions=events.filter(event=>['plan_approved','proposal_decided','findings_decided'].includes(event.type))
  return {recipients,stages:recipients.map(item=>item.stage),reservations:reservations.length,
    repeatedRevision,decisions:decisions.length,bytes:sut.calls.reduce((sum,item)=>sum+item.bytes,0)}
}

// The reference preserves all values but changes property order. This exercises
// the full-evidence path without reconstructing a prompt or changing its meaning.
async function measuredCorrection(t,{reference=false,stale=false,risk='green'}={}) {
  const path='internal/value.js'
  const before='function value() {\n  return 1\n}\n'
  const after=before.replace('  return','    return')
  const finding={title:'Align the internal return',rootCauseKey:'fixture-indentation',severity:'required',
    remediationSkill:'repo-execute',repairPaths:[path],evidence:[path,'界'.repeat(1500)],recommendation:'Align the return statement'}
  const clean=()=>result({questions:[],validationGaps:[],uncertainties:[]})
  const sut=makeSut(t,[],true,{
    plan:[result({paths:[path]})],execute:[result({paths:[path],proposals:[change(path,before)]})],
    simplify:[clean(),clean()],
    'documentation-check':[stale?result({validationGaps:['Prior assessment needs verification']}):clean(),clean()],
    quality:[result({findings:[finding]}),clean()],review:[clean()],
    remediate:[result({paths:[path],proposals:[anchoredChange(path,before,after)]})],
  })
  mkdirSync(join(sut.workspace.path,'internal'),{recursive:true})
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',risk,
    lintBeforeReview:false,testBeforeReview:false,splitPolicy:false,limits:{maxAttempts:20},goal:'Measure a synthetic internal correction'})
  sut.workflows.enqueue(task.id)
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve the synthetic scope')
  await approveNext(sut,task.id)
  const held=await settled(sut,task.id,'awaiting_findings_decision')
  const selected=held.results.at(-1).result.findings
  assert.equal(selected.length,1)
  const equivalent=selected.map(item=>Object.fromEntries(Object.entries(item).reverse()))
  assert.deepEqual(equivalent,selected)
  assert.notEqual(JSON.stringify(equivalent),JSON.stringify(selected))
  sut.workflows.findings(task.id,'remediate','Align the internal return',reference?equivalent:selected)
  await approveNext(sut,task.id)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  const events=sut.store.events(task.id)
  const measured=measureWorkflow(sut,done,events)
  const reads=[]
  const report=productImprovements({
    tasksWhere:matches=>sut.store.tasksWhere(matches),
    events:id=>{reads.push(id);assert.equal(id,task.id);return events},
  },'en',{projectId:task.projectId,id:task.id})
  assert.deepEqual(reads,[task.id])
  assert.equal(report.totalActivities,1)
  assert.equal(report.completion.calls,measured.reservations)
  assert.equal(report.completion.repeatedRevision,measured.repeatedRevision)
  assert.equal(report.completion.repeatedStages,measured.stages.length-new Set(measured.stages).size)
  assert.equal(report.completion.repeatedDecisions,0)
  assert.equal(report.completion.countedTokens,null)
  assert.equal(report.completion.comparison.additional,null)
  assert.equal(report.completion.comparison.uncertain,true)
  assert.ok(done.initialProjection)
  assert.equal(report.completion.comparison.projectedAttempts,done.initialProjection.projectedAttempts)
  assert.doesNotMatch(JSON.stringify(report),/fixture-indentation|internal\/value\.js|Measure a synthetic internal correction/)
  measured.historyReads=reads.length
  const route=events.findLast(event=>event.type==='remediation_route').data
  const start=measured.stages.lastIndexOf('remediate')+1
  assert.deepEqual(measured.stages.slice(start),route.stages)
  const reviewPrompts=sut.prompts.slice(start).map(prompt=>JSON.parse(prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]))
  const quality=reviewPrompts.find(packet=>packet.stage==='quality')
  const supplied=quality.selectedFindings[0]
  if(reference)assert.deepEqual(supplied,selected[0])
  else {
    assert(Number.isInteger(supplied.resultIndex))
    assert.deepEqual(quality.results[supplied.resultIndex].findings.find(item=>item.id===supplied.id),selected[0])
  }
  for(const stage of ['quality','review']){
    const record=done.results.findLast(item=>item.stage===stage)
    assert.equal(record.baseline,done.baseline)
    assert.equal(record.result.reviewAssessment.gates.length,7)
    assert(record.result.reviewAssessment.coverage.some(item=>item.path===path))
  }
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),after)
  return {...measured,reason:route.reason,reviewBytes:sut.calls.slice(start).reduce((sum,item)=>sum+item.bytes,0)}
}

for(const exhausted of [false,true])test('the final provider check preserves the last valid attempt, exhausted='+exhausted,async t=>{
  const sut=makeSut(t,[result({questions:[],validationGaps:[]})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',
    goal:'Check the provider reservation boundary'})
  task.limits={...task.limits,maxAttempts:1,maxCallsPerProvider:1,tokenPolicy:'pause_before_call'}
  task.status='queued'
  assert.equal(task.stage,'quality')
  sut.store.put('tasks',task)
  const consent=localProviderConsent({store:sut.store,workflows:sut.workflows,
    account:()=>null,dialog:async()=>'cancel',probeVersion:async()=>null})
  t.after(()=>consent.close())
  const probe=t.mock.fn(async()=>{
    if(exhausted)sut.store.event(task,'runtime_selected',{stage:'quality',provider:'codex',attemptId:'prior-reservation'})
  })
  sut.workflows.providerConsent={...consent,originalQualityProbe:()=>probe}
  await sut.workflows.perform(task,new AbortController())
  assert.equal(probe.mock.callCount(),1)
  const current=sut.store.get('tasks',task.id)
  const reservations=sut.store.events(task.id).filter(event=>event.type==='runtime_selected')
  assert.equal(reservations.length,1)
  assert.equal(reservations[0].data.attemptId==='prior-reservation',exhausted)
  assert.equal(current.attempts,exhausted?0:1)
  assert.equal(sut.calls.length,exhausted?0:1)
  if(exhausted){
    assert.equal(current.status,'blocked')
    assert.equal(current.budgetProvider,'codex')
    assert.equal(sut.store.events(task.id).filter(event=>event.type==='budget_paused').length,1)
  }else assert.equal(current.stage,'review')
})

test('paired synthetic workflows measure complete prompts and actual reconciliation calls',async t=>{
  const observations=[]
  for(const options of [{},{stale:true},{risk:'red'}]){
    const reference=await measuredCorrection(t,{...options,reference:true})
    const current=await measuredCorrection(t,options)
    const full=Boolean(options.stale || options.risk==='red')
    assert.deepEqual(current.recipients,reference.recipients)
    assert.equal(current.reservations,reference.reservations)
    assert.equal(current.repeatedRevision,reference.repeatedRevision)
    assert.equal(current.decisions,reference.decisions)
    assert.equal(current.decisions,4)
    assert.equal(current.historyReads,reference.historyReads)
    assert.equal(current.historyReads,1)
    assert.equal(current.reservations,full?11:9)
    assert.equal(current.reason,full?'full_reconciliation':'verified_internal_indentation')
    assert.equal(reference.reason,current.reason)
    assert.deepEqual(current.stages.slice(current.stages.lastIndexOf('remediate')+1),
      full?['simplify','documentation-check','quality','review','understanding']:['quality','review','understanding'])
    assert(reference.reviewBytes-current.reviewBytes>3500)
    assert(reference.bytes-current.bytes>3500)
    observations.push(current)
    t.diagnostic(JSON.stringify({scenario:options,reference,current,
      contextBytesSaved:reference.bytes-current.bytes,reservationDifference:reference.reservations-current.reservations}))
  }
  const [eligible,stale,red]=observations
  for(const control of [stale,red]){
    assert.equal(control.reservations-eligible.reservations,2)
    assert(control.bytes>eligible.bytes)
  }
})

test('mixed fixes limited to tests and documentation return to independent reviews of the applied lines', async t => {
  const impact = {openApi:required('api.yaml'),other:none()}
  const finding = skill => ({title:skill,remediationSkill:skill,severity:'required',evidence:['api.yaml'],recommendation:'Correct coverage'})
  const sut = makeSut(t,[
    result({paths:['file.test.ts','api.yaml'],documentation:impact}),
    result({proposals:[change('file.test.ts','initial test')]}),
    result({paths:['api.yaml'],documentation:impact}), result({proposals:[anchoredChange('api.yaml','old docs','initial docs')]}),
    result({findings:[finding('repo-execute'),finding('repo-openapi-docs')]}),
    result({proposals:[anchoredChange('file.test.ts','initial test','corrected test')]}),
    result({proposals:[anchoredChange('api.yaml','initial docs','corrected docs')]}),
    result(),result(),
  ])
  writeFileSync(join(sut.workspace.path, 'api.yaml'), 'old docs')
  const task = await startPlanned(sut)
  await approveNext(sut,task.id)
  await approveNext(sut,task.id)
  await settled(sut,task.id,'awaiting_findings_decision')
  sut.workflows.findings(task.id,'remediate','Correct both findings')
  await approveNext(sut,task.id)
  await approveNext(sut,task.id)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.deepEqual(done.results.slice(-5).map(r=>r.stage),['remediate','remediate','quality','review','understanding'])
  const contexts=sut.prompts.map(p=>JSON.parse(p.split('\n\nTASK\n')[1].trimStart().split('\n')[0]))
  const quality=contexts.findLast(c=>c.stage==='quality')
  assert.deepEqual(quality.reviewEdits.map(e=>e.added),[['corrected test'],['corrected docs']])
  const events=sut.store.events(task.id)
  const route=events.findLast(event=>event.type==='remediation_route').data
  assert.deepEqual(events.filter(event=>event.type==='review_scope_selected').map(event=>[event.data.stage,event.data.mode]),
    [['quality','incremental'],['review','full']])
  assert.deepEqual(route.stages,['quality','review','understanding'])
  const measured=measureWorkflow(sut,done,events)
  assert.deepEqual(measured.stages.slice(-5),['remediate','remediate','quality','review','understanding'])
  assert.equal(measured.reservations,done.attempts)
  assert.equal(route.reason,'test_or_openapi')
  const afterCorrection=contexts.slice(contexts.findLastIndex(item=>item.stage==='remediate')+1)
  assert.deepEqual(afterCorrection.map(item=>item.stage),route.stages)
  assert.equal(done.results.filter(record=>record.stage==='quality').length,2)
  assert.equal(done.results.filter(record=>record.stage==='review').length,1)
  assert.equal(done.results.findLast(record=>record.stage==='quality').result.reviewAssessment.gates.length,7)
  assert.equal(done.results.findLast(record=>record.stage==='review').result.reviewAssessment.gates.length,7)
  const receipts=done.reviewDelta.proposalIds.map(id=>sut.store.get('proposals',id))
  assert(receipts.every(item=>item.decision.digest===proposalDigest(item)))
  assert.deepEqual(sut.workflows.verifiedReviewEdits(done,done.reviewDelta),quality.reviewEdits)
  assert.equal(sut.workflows.verifiedReviewEdits(done,{...done.reviewDelta,paths:['file.test.ts']}),null)
  const stale=structuredClone(receipts[0])
  stale.decision.digest='stale'
  sut.store.put('proposals',stale)
  assert.equal(sut.workflows.verifiedReviewEdits(done,done.reviewDelta),null)
  sut.store.put('proposals',receipts[0])
  assert.ok(quality.results.every(r=>r.stage==='quality'||r.stage==='review'))
  assert.equal(contexts.find(c=>c.stage==='review').reviewEdits, undefined)
})

test('failed plan continuation validates baseline and instructions and requests fresh approval without discovery',async t=>{
  const sut=makeSut(t,[result({paths:['file.txt']}),result({proposals:[change('outside.ts','unapproved')]})])
  const parent=await startPlanned(sut)
  const failed=await settled(sut,parent.id,'failed')
  const input={projectId:parent.projectId,profile:parent.profile,goal:parent.goal,parentTaskId:parent.id,
    workspaceId:parent.workspaceId,continuePlanDigest:failed.plan.digest}
  const child=sut.workflows.create(input)
  assert.equal(child.status,'awaiting_plan_approval')
  assert.equal(child.plan.approval,undefined)
  assert.equal(child.plan.digest,failed.plan.digest)
  assert.equal(child.attempts,0)
  assert.throws(()=>sut.workflows.create({...input,goal:'New scope'}),/scope or checkout changed/)
  writeFileSync(join(sut.repository,'AGENTS.md'),'Updated instructions')
  assert.throws(()=>sut.workflows.create(input),/instructions changed/)
})

test('usage emitted before a provider parsing failure survives task failure',async t=>{
  const sut=makeSut(t,[])
  sut.workflows.model.run=async ({onEvent})=>{
    onEvent({type:'thread.started',threadId:'broken'})
    onEvent({type:'usage',usage:{input_tokens:10,cached_input_tokens:3,output_tokens:4}})
    throw new Error('Malformed response')
  }
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Confirm usage'})
  sut.workflows.enqueue(task.id)
  const failed=await settled(sut,task.id,'failed')
  assert.equal(failed.tokens,14)
  assert.equal(failed.results.length,0)
})

test('requested lint proposes a changed-line fix before quality and shares verification with review',async t=>{
  const sut=makeSut(t,[result({paths:['new.ts']}),result({proposals:[change('new.ts','bad\n')]}),
    result(),result(),result()])
  const cwd=sut.workspace.path
  const manifest = JSON.stringify({devDependencies:{eslint:'8.0.0'}})
  writeFileSync(join(sut.repository,'package.json'),manifest)
  writeFileSync(join(cwd,'package.json'),manifest)
  sut.waitAttempts = 500
  writeFileSync(join(cwd,'fixture.ts'),'export const fixture = 1\n')
  writeFileSync(join(cwd,'.gitignore'),'node_modules\n')
  const ignored = Array.from({length:11},(_,index)=>'00-ignored-' + index + '.ts')
  for (const path of ignored) writeFileSync(join(cwd,path),'// ignored by the workspace configuration\n')
  execFileSync('git',['-C',cwd,'add','--','.gitignore','package.json','fixture.ts',...ignored])
  execFileSync('git',['-C',cwd,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','core.hooksPath=/dev/null','commit','-m','Track lint probe fixtures'],{stdio:'ignore'})
  mkdirSync(join(sut.repository,'node_modules/eslint'),{recursive:true})
  mkdirSync(join(sut.repository,'node_modules/.bin'))
  writeFileSync(join(sut.repository,'node_modules/eslint/package.json'),'{"version":"8.0.0"}')
  writeFileSync(join(sut.repository,'node_modules/.bin/eslint'),`#!/usr/bin/env node
const fs=require('node:fs'),path=require('node:path');
if(process.argv[2]==='--print-config'){
  console.log(process.argv[3].startsWith('00-ignored-')?'undefined':JSON.stringify({rules:{fixture:2}})); process.exit(0);
}
const file=path.resolve('new.ts'),source=fs.readFileSync(file,'utf8').trim(),bad=source!=='good';
console.log(JSON.stringify([{filePath:file,errorCount:Number(bad),warningCount:0,messages:bad?[{line:1,severity:2,column:1,message:'Fixture reports a bad word',ruleId:'fixture',fix:{range:[0,source.length],text:source==='bad'?'intermediate':'good'}}]:[]}]))`)
  execFileSync('chmod',['+x',join(sut.repository,'node_modules/.bin/eslint')])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Verify lint before review'})
  assert.equal(task.workspaceValidation.status,'pending')
  execFileSync('chmod',['-x',join(sut.repository,'node_modules/.bin/eslint')])
  sut.workflows.enqueue(task.id)
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve')
  const blocked=await settled(sut,task.id,'blocked')
  assert.equal(blocked.attempts,planned.attempts)
  assert.equal(blocked.plan.approval.digest,planned.plan.digest)
  assert.equal(blocked.workspaceValidation.checks.eslint.reason,'permission_denied')
  assert.ok(sut.store.events(task.id).some(event=>event.type==='workspace_validation_blocked'))
  execFileSync('chmod',['+x',join(sut.repository,'node_modules/.bin/eslint')])
  sut.workflows.enqueue(task.id)
  const implementation=await approveNext(sut,task.id)
  assert.equal(implementation.workspaceValidation.checks.eslint.status,'inconclusive')
  assert.equal(implementation.workspaceValidation.checks.eslint.reason,'probe_limit_reached')
  const lint=await settled(sut,task.id,'awaiting_changes_approval')
  assert.equal(lint.workspaceValidation.checks.eslint.path,'new.ts')
  assert.equal(lint.stage,'quality')
  assert.equal(lint.lintEvidence.onChangedLines,1)
  assert.equal(lint.lintEvidence.preview.errors,0)
  const residual = await assessActivityLint(lint,undefined,async (root,installation,paths,signal,changes=[])=>[{
    filePath:join(root,'new.ts'),errorCount:1,warningCount:0,
    messages:[changes.length ? {line:1,ruleId:'secondary',message:'New error',severity:2}
      : {line:1,ruleId:'original',message:'Initial error',severity:2,fix:{range:[0,3],text:'intermediate'}}],
  }])
  assert.equal(residual.evidence.preview.status,'new_diagnostics')
  assert.deepEqual(residual.changes,[])
  const report=sut.store.get('lint-reports',lint.lintEvidence.reportId)
  assert.equal(report.installation.eslint,'8.0.0')
  assert.equal(report.diagnostics[0].message,'Fixture reports a bad word')
  assert.equal(report.diagnostics[0].column,1)
  assert.equal(readFileSync(join(cwd,'new.ts'),'utf8'),'bad\n')
  await approveNext(sut,task.id)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.lintEvidence.status,'passed')
  assert.equal(done.lintEvidence.baseline,done.finalDigest)
  assert.equal(handoffSummary(done).lint.errorsOnChangedLines,0)
  assert.equal(handoffSummary({...done,lintEvidence:{...done.lintEvidence,baseline:'older'}}).lint,null)
  assert.equal(readFileSync(join(cwd,'new.ts'),'utf8'),'good\n')
  assert.equal(done.results.filter(record=>record.stage==='quality').length,1)
})

test('new workspace activities default to lint and respect an explicit opt-out', t=>{
  const sut=makeSut(t,[])
  const input={projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Prepare delivery'}
  assert.equal(sut.workflows.create(input).lintBeforeReview,true)
  assert.ok(!sut.workflows.create({...input,lintBeforeReview:false}).lintBeforeReview)
})

test('a scoped amendment resumes the retained assessment, keeps implementation authority and rejects stale decisions',async t=>{
  const impact={openApi:none(),other:required('README.md','Run the new suite')}
  const sut=makeSut(t,[result({paths:['file.txt']}),result({proposals:[change('file.txt','after')]}),
    result({paths:['README.md'],documentation:impact}),result({proposals:[change('README.md','Run fixture suite')]}),result(),result()])
  const task=await startPlanned(sut)
  await approveNext(sut,task.id)
  const held=await settled(sut,task.id,'revision_required')
  const recovery=new TaskRecovery(sut.store,sut.workflows)
  const preview=recovery.amendmentPreview(task.id)
  assert.deepEqual(preview.scope.added,['README.md'])
  assert.deepEqual(preview.scope.implementation,['file.txt'])
  assert.deepEqual(preview.scope.removed,[])
  assert.throws(()=>recovery.amendDocumentation({taskId:task.id,digest:'stale',note:'Approve'}),/displayed scope/)
  const resumed=recovery.amendDocumentation({taskId:task.id,digest:preview.digest,note:'Approve README extension'})
  assert.equal(resumed.stage,'documentation')
  assert.deepEqual(resumed.planRevisions.at(-1).plan,held.plan)
  assert.notEqual(resumed.plan.digest,held.plan.digest)
  await approveNext(sut,task.id)
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.results.filter(r=>r.stage==='plan').length,1)
  assert.equal(done.results.filter(r=>r.stage==='documentation-check').length,1)
})

test('delegated decisions are opt-in, plan-bound, recorded per exact proposal and revocable',async t=>{
  const sut=makeSut(t,[result({paths:['file.txt']}),result({proposals:[change('file.txt','after')]})])
  const task=await startPlanned(sut)
  const held=await settled(sut,task.id,'awaiting_changes_approval')
  const proposal=sut.store.get('proposals',held.proposalIds[0])
  const input={delegated:true,decision:'approve',digest:proposal.digest,planDigest:held.plan.digest,note:'Reviewed delegated change'}
  assert.throws(()=>sut.workflows.decide(proposal.id,input),/Delegated approval/)
  sut.workflows.configureDelegation({id:task.id,enabled:true,planDigest:held.plan.digest})
  assert.throws(()=>sut.workflows.decide(proposal.id,{...input,planDigest:'old'}),/Delegated approval/)
  sut.workflows.configureDelegation({id:task.id,enabled:false,planDigest:held.plan.digest})
  assert.throws(()=>sut.workflows.decide(proposal.id,input),/Delegated approval/)
  sut.workflows.configureDelegation({id:task.id,enabled:true,planDigest:held.plan.digest})
  sut.workflows.closing=true
  assert.equal(sut.workflows.decide(proposal.id,input).decision.actor,'delegated_agent')
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'after')
})

test('a docs-only plan stops an implementation finding before spending a remediation attempt',async t=>{
  const impact={openApi:none(),other:required('README.md','Run tests')}
  const sut=makeSut(t,[result({paths:['README.md'],documentation:impact}),result({paths:['README.md'],documentation:impact}),result(),
    result({findings:[{title:'Broken test',evidence:['test.ts'],severity:'required',recommendation:'Fix the test',repairPaths:['test.ts']}]})])
  const task=await startPlanned(sut)
  const held=await settled(sut,task.id,'awaiting_findings_decision')
  assert.throws(()=>sut.workflows.findings(task.id,'remediate','Fix test'),/authorize implementation files/)
  assert.equal(sut.store.get('tasks',task.id).attempts,held.attempts)
})

test('a README finding adds only that path and reaches human review without replaying the plan', async t => {
  const impact={openApi:none(),other:required('README.md','Recovery')}
  const sut=makeSut(t,[
    result({paths:['README.md'],documentation:impact}),
    result({paths:['README.md'],documentation:impact}),
    result({proposals:[change('README.md','first version')]}),
    result(), result({findings:[{title:'Missing recovery step',severity:'required',repairPaths:['README.md'],evidence:['README.md'],recommendation:'Describe replay'}]}),
    result({proposals:[change('README.md','revised recovery procedure')]}),
    result(), result()
  ])
  const task=await startPlanned(sut,'documentation')
  await approveNext(sut, task.id)
  const held=await settled(sut,task.id,'awaiting_findings_decision')
  const scopes=new ScopeDecisions(sut.store,sut.workflows,new TaskRecovery(sut.store,sut.workflows))
  const input={taskId:task.id,ids:held.results.at(-1).result.findings.map(f=>f.id)}
  const preview=scopes.findingPreview(input)
  scopes.approveFindings({...input,digest:preview.digest,note:'Approve the recovery documentation finding'})
  const pending=await approveNext(sut,task.id)
  assert.equal(pending.stage,'documentation')
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(readFileSync(join(task.cwd,'README.md'),'utf8'),'revised recovery procedure')
  assert.deepEqual(done.results.map(r=>r.stage),['plan','documentation-check','documentation','quality','review','documentation','quality','review','understanding'])
  assert.deepEqual(sut.store.events(task.id).filter(e=>e.type==='stage_skipped').map(e=>e.data.stage),['execute','simplify'])
  assert.equal(done.results.at(-1).baseline,done.finalDigest)
})

test('quality and review share indexed changed paths and test references on the same baseline',async t=>{
  const sut=makeSut(t,[result(),result()])
  writeFileSync(join(sut.workspace.path,'value.ts'),'export function exampleValue() { return 1 }\n')
  writeFileSync(join(sut.workspace.path,'value.test.ts'),'exampleValue()\n')
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review both files'})
  sut.workflows.enqueue(task.id)
  await settled(sut,task.id,'completed')
  const evidence=sut.store.list('change-evidence')
  assert.equal(evidence.length,1)
  assert.equal(evidence[0].files.find(item=>item.path==='value.ts').symbols[0].name,'exampleValue')
  assert.equal(evidence[0].testCandidates[0].path,'value.test.ts')
  for (const prompt of sut.prompts) assert.ok(prompt.includes(sut.store.path('change-evidence',evidence[0].id)))
})

test('OpenAPI navigation links inline and block path references to an operation and flags a missing file', t=>{
  const sut = makeSut(t)
  const cwd = sut.workspace.path
  writeFileSync(join(cwd,'openapi.yaml'),'paths:\n  "/v1/orders": { "$ref": "./orders.yaml" }\n  "/v2/orders":\n    "$ref": "./orders.yaml"\n')
  writeFileSync(join(cwd,'orders.yaml'),"get:\n  responses:\n    '200':\n      $ref: './missing.yaml#/Response'\n")
  writeFileSync(join(cwd,'orders.routes.ts'),"ordersRouter.get(\n  '/orders', listOrders)\n")
  const index = operationIndex({cwd,plan:{paths:['orders.routes.ts'],documentation:{openApi:{paths:['orders.yaml']}}}})
  assert.deepEqual(index.operations[0].routeCandidates,['/v1/orders','/v2/orders'])
  assert.deepEqual(index.sourceRoutes[0],{path:'orders.routes.ts',line:1,router:'ordersRouter',method:'GET',relativeRoute:'/orders'})
  assert.ok(index.references.some(ref=>ref.target==='missing.yaml' && !ref.present))
})

test('project automatic conduct waits for plan consent then reaches human review without a client', async t => {
  const sut = makeSut(t, [result({paths:['file.txt']}), result({proposals:[
    {title:'Change', reason:'Approved change', changes:[{path:'file.txt',content:'after'}]}
  ]}), result(), result(), result()])
  sut.workflows.projects.save({...sut.project, autoConduct:true})
  const input = {projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Apply bounded change'}
  assert.equal(sut.workflows.create({...input,autoConduct:false}).autoConduct, undefined)
  const task = sut.workflows.create(input)
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut,task.id,'awaiting_plan_approval')
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve this plan')
  const done = await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(sut.store.get('proposals',done.proposalIds[0]).decision.actor,'delegated_agent')
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'after')
})

test('changed shadowing gets one bounded low-effort repair before the first quality review', async t => {
  const sut = makeSut(t, [result({paths:['new.ts']}), result({proposals:[change('new.ts','shadowed\n')]}),
    result(), result(), result()], true, {remediate:[result({proposals:[change('new.ts','scoped\n')]})]})
  const modules = join(sut.repository,'node_modules')
  const manifest = JSON.stringify({devDependencies:{eslint:'8.0.0'}})
  writeFileSync(join(sut.repository,'package.json'),manifest)
  writeFileSync(join(sut.workspace.path,'package.json'),manifest)
  writeFileSync(join(sut.workspace.path,'fixture.ts'),'export const fixture = 1\n')
  sut.waitAttempts = 500
  mkdirSync(join(modules,'eslint'),{recursive:true})
  mkdirSync(join(modules,'.bin'))
  writeFileSync(join(modules,'eslint/package.json'),'{"version":"8.0.0"}')
  writeFileSync(join(modules,'.bin/eslint'),`#!/usr/bin/env node
if (process.argv[2] === '--print-config') {
  console.log(JSON.stringify({rules:{'no-shadow':2}}))
  process.exit(0)
}
const fs = require('node:fs'), path = require('node:path')
const report = process.argv.slice(5).map(name => {
  const filePath = path.resolve(name)
  const bad = fs.readFileSync(filePath,'utf8').includes('shadowed')
  return {filePath,errorCount:Number(bad),warningCount:0,messages:bad?[{ruleId:'no-shadow',line:1,column:1,severity:2,message:'Shadowed name'}]:[]}
})
console.log(JSON.stringify(report))`,{mode:0o755})
  writeFileSync(join(sut.repository,'.codex/review-policy.json'),JSON.stringify({version:1,lintRepairRules:['no-shadow']}))
  sut.workflows.projects.save({...sut.project,automaticRouting:true,reasoning:'auto'})
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Verify repair routing',autoConduct:true})
  sut.workflows.enqueue(task.id)
  const planned=await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve scoped edit')
  const done=await settled(sut,task.id,'ready_for_manual_review')
  assert.equal(done.workspaceValidation.dependencyOrigin,'principal')
  assert.equal(done.workspaceValidation.checks.eslint.status,'ready')
  assert.equal(done.lintEvidence.status,'passed')
  assert.equal(done.lintEvidence.baseline,done.finalDigest)
  assert.equal(done.results.filter(r=>r.stage==='quality').length,1)
  const repair=done.results.find(r=>r.stage==='remediate')
  assert.equal(repair.requestedRuntime.reasoning,'low')
  assert.equal(repair.requestedRuntime.model,null)
  assert.equal(repair.requestedRuntime.source,'automatic')
  assert.equal(repair.requestedRuntime.reason,'local-lint-repair')
})

test('server conduct leaves product questions for the operator', async t => {
  const sut = makeSut(t,[result({paths:['file.txt']}),result({questions:['Which public contract should change?']})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Bounded change',autoConduct:true})
  sut.workflows.enqueue(task.id)
  const plan = await settled(sut,task.id,'awaiting_plan_approval')
  sut.workflows.approvePlan(task.id,plan.plan.digest,'Approve bounded plan')
  const held = await settled(sut,task.id,'awaiting_answers')
  assert.equal(held.proposalIds.length,0)
  assert.equal(readFileSync(join(sut.workspace.path,'file.txt'),'utf8'),'before')
})

test('reconciliation requires an applied human decision and verifies current instruction bytes', async t => {
  const sut = makeSut(t, [result({ proposals: [{ title: 'Clarify', reason: 'Recorded need', changes: [{ path: 'AGENTS.md', content: 'Revised' }] }] })])
  const task = sut.workflows.create({ projectId:sut.project.id, profile:'improvement', goal:'Clarify instructions' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_changes_approval')
  const proposal = sut.store.get('proposals', pending.proposalIds[0])
  assert.throws(() => sut.workflows.reconcileInstructions(task.id), /applied instruction decision/)
  sut.workflows.decide(proposal.id, { decision:'approve', digest:proposal.digest, note:'Approve displayed revision' })
  sut.store.put('tasks', pending)
  writeFileSync(join(sut.repository,'AGENTS.md'), 'Later change')
  assert.throws(() => sut.workflows.reconcileInstructions(task.id), /content changed/)
  writeFileSync(join(sut.repository,'AGENTS.md'), 'Revised')
  assert.equal(sut.workflows.reconcileInstructions(task.id).status, 'completed')
})

test('recovers a complete recorded execution with repeated identical removals through the approval boundary', async t => {
  const paths = ['file.txt']
  const sut = makeSut(t, [result({paths})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Remove obsolete fixture'})
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const outcome = await run(input)
    outcome.result.planDetails.deletionPaths = paths
    return outcome
  }
  sut.workflows.enqueue(task.id)
  const waiting = await settled(sut,task.id,'awaiting_plan_approval')
  const {digest} = await import('../src/files.mjs')
  const deletion = {path:'file.txt',deleteFile:true,baseSha256:digest(Buffer.from('before'))}
  const valid = result({questions:[],paths,deliveryDetails:{completedItems:['Remove obsolete file'],deviations:[],remainingWork:[]},
    proposals:[{title:'Remove fixture',reason:'Obsolete',changes:[deletion,deletion]}]})
  // Simulate a previously recorded failure, after this exact plan's approval.
  const failed = {...waiting,status:'failed',stage:'execute',plan:{...waiting.plan,approval:{at:waiting.createdAt,digest:waiting.plan.digest}},
    invalidOutputs:[{stage:'execute',baseline:waiting.baseline,at:waiting.updatedAt,result:valid,
      requestedRuntime:{stage:'execute',provider:'codex',serviceTier:'fast',requestedServiceTier:'fast',serviceTierApplied:true},
      usage:{input_tokens:5,output_tokens:1}}]}
  sut.store.put('tasks',failed)
  const cont = sut.workflows.create({projectId:task.projectId,workspaceId:task.workspaceId,parentTaskId:task.id,
    profile:task.profile,goal:task.goal,continuePlanDigest:waiting.plan.digest})
  sut.workflows.approvePlan(cont.id,cont.plan.digest,'Approve same plan')
  const recovered = await settled(sut,cont.id,'awaiting_changes_approval')
  assert.equal(sut.prompts.length,1)
  assert.equal(recovered.results.at(-1).recoveredFrom.taskId,task.id)
  assert.equal(recovered.results.at(-1).requestedRuntime.serviceTier,'fast')
  assert.equal(taskUsage(recovered,sut.store.stageUsageEvents(cont.id)).total,0)
  assert.equal(sut.store.events(cont.id).some(event=>event.type==='runtime_selected'),false)
  assert.equal(sut.store.get('proposals',recovered.proposalIds[0]).changes.length,1)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
  assert.equal(sut.store.get('tasks',task.id).invalidOutputs[0].result.proposals[0].changes.length,2)
})

for (const provider of ['claude','gemini']) {
  test(provider + ' prepares external skills and carries the selected worker through human review', async t => {
    const skill = '.codex/skills/repo-plan/SKILL.md'
    const sut = makeSut(t, [
      result({proposals:[{title:'Prepare plan skill',reason:'Missing procedure',changes:[{path:skill,content:'Fixture external planning procedure'}]}]}),
      result({paths:['file.txt']}),
      result({proposals:[{title:'Edit fixture',reason:'Approved change',changes:[{path:'file.txt',content:'after'}]}]}),
      result(),result(),result()
    ])
    sut.waitAttempts=2000
    installFixtureCli(t,provider,sut.root)
    t.mock.method(globalThis,'fetch',async url=>{
      assert.equal(provider,'claude')
      assert.equal(url,'https://api.anthropic.com/api/oauth/usage')
      return Response.json({extra_usage:{is_enabled:false}})
    })
    const nativeModel=new Model(sut.store.root,{prepareCodex(){assert.fail('Unexpected Codex access')}})
    const scripted=sut.workflows.model
    sut.workflows.model={async run(input){
      const {result}=await scripted.run(input)
      writeFileSync(join(sut.root,'reply.json'),JSON.stringify(result))
      return nativeModel.run(input)
    }}
    const external = join(sut.root,'external')
    mkdirSync(external)
    writeFileSync(join(external,'AGENTS.md'),'External fixture instructions')
    for (const name of ['repo-simplify','repo-delivery-understanding']) {
      mkdirSync(join(external,'.codex/skills',name),{recursive:true})
      writeFileSync(join(external,'.codex/skills',name,'SKILL.md'),'External '+name)
    }
    sut.project = sut.workflows.projects.save({...sut.project,instructionsRoot:external,skills:{plan:'repo-plan'}})
    sut.store.put('settings',{id:'provider',provider})
    const onboarding=sut.workflows.create({projectId:sut.project.id,profile:'onboarding',goal:'Prepare project skills'})
    sut.workflows.enqueue(onboarding.id)
    await approveNext(sut,onboarding.id)
    assert.equal(readFileSync(join(external,skill),'utf8'),'Fixture external planning procedure')
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Fixture edit'})
    sut.store.put('settings',{id:'provider',provider:'codex'})
    sut.workflows.enqueue(task.id)
    const planned=await settled(sut,task.id,'awaiting_plan_approval')
    sut.workflows.approvePlan(task.id,planned.plan.digest,'Approve fixture plan')
    await approveNext(sut,task.id)
    const done=await settled(sut,task.id,'ready_for_manual_review')
    assert.ok(done.results.every(record=>record.requestedRuntime.provider===provider))
    assert.match(sut.prompts[1],/Fixture external planning procedure/)
    assert.equal(sut.store.get('tasks',onboarding.id).results[0].requestedRuntime.provider,provider)
  })
}

function pluginLineChecks(paths) {
  return paths.map(path => 'Inspect (' + path + '#L12).')
}

function omitShortPluginCheck(assessment, longer) {
  assessment.remainingChecks.shift()
  assessment.remainingChecks.push('Inspect ' + longer + '#L12.', 'Inspect ' + longer + '#L12extra')
}

function assertPluginReviewRepairs(done, calls, paths) {
  const stages = ['quality', 'review']
  assert.deepEqual(calls, stages.flatMap(stage => [{stage, repair:false}, {stage, repair:true}]))
  assert.deepEqual(done.invalidOutputs.map(item => item.stage), stages)
  for (const invalid of done.invalidOutputs) assert.match(invalid.validationError, /Protected plugin patch unavailable/)
  assert.deepEqual(done.results.map(item => item.stage), stages)
  for (const {baseline, result:answer} of done.results) {
    const assessment = answer.reviewAssessment
    assert.equal(baseline, done.baseline)
    assert.equal(assessment.reviewedBaseline, baseline)
    assert.equal(assessment.objectiveGate, 'partial')
    assert.equal(assessment.verdict, 'blocked')
    assert.deepEqual(assessment.remainingChecks, pluginLineChecks(paths))
    for (const path of paths) assert.ok(assessment.coverage.find(row => row.path === path).gaps.length)
  }
}

for (const invalidSuffix of [false, true]) test(invalidSuffix
  ? 'normal reviews reject an invalid suffix on the only manifest reference'
  : 'normal reviews require an explicit manifest check when longer protected paths overlap', async t => {
  const paths = [pluginManifestPath, pluginManifestPath + ' copy', pluginManifestPath + ' copy old', pluginManifestPath + '.backup']
  const sut = makeSut(t, [result(), result(), result(), result()], true, {}, repository => {
    writePluginFixture(repository, pluginFixture)
    for (const path of paths.slice(1)) writeFileSync(join(repository, path), 'PRIVATE_COPY_BEFORE')
  })
  sut.waitAttempts = 1000
  writePluginFixture(sut.workspace.path, pluginFixture.replace('1.2.3', '1.2.4'))
  for (const path of paths.slice(1)) writeFileSync(join(sut.workspace.path, path), 'PRIVATE_COPY_AFTER')
  const calls = []
  const run = sut.workflows.model.run.bind(sut.workflows.model)
  sut.workflows.model.run = async input => {
    const sent = pluginTask(input)
    const repair = input.prompt.includes('HOST REVIEW VALIDATION:')
    calls.push({stage:sent.stage, repair})
    assert.notEqual(input.evidence.packedReview, true)
    assert.equal(sent.pluginVersionEvidence, undefined)
    assert.deepEqual(new Set(sent.requiredReviewPaths), new Set(paths))
    assert.doesNotMatch(input.prompt, /PRIVATE_MANIFEST_SENTINEL|PRIVATE_COPY_BEFORE|PRIVATE_COPY_AFTER/)
    const outcome = await run(input)
    const assessment = outcome.result.reviewAssessment
    markPluginReviewIncomplete(assessment, paths)
    if (!repair && invalidSuffix) {
      assessment.remainingChecks = pluginLineChecks(paths)
      assessment.remainingChecks[0] = 'Inspect ' + paths[0] + '#L12extra'
    } else if (!repair) omitShortPluginCheck(assessment, paths[1])
    else {
      assert.ok(input.prompt.includes(pluginManifestPath + ' in remainingChecks'))
      assessment.remainingChecks = pluginLineChecks(paths)
    }
    return outcome
  }
  const task = sut.workflows.create({projectId:sut.project.id, workspaceId:sut.workspace.id,
    profile:'code-review', goal:'Inspect protected release files'})
  sut.workflows.enqueue(task.id)
  const done = await settled(sut, task.id, 'incomplete')
  assertPluginReviewRepairs(done, calls, paths)
  for (const invalid of done.invalidOutputs) {
    assert.ok(invalid.validationError.includes(pluginManifestPath + ' in remainingChecks'))
  }
})

for (const scenario of ['single', 'mixed', 'invalid suffix']) {
  const mixed = scenario === 'mixed'
  const invalidSuffix = scenario === 'invalid suffix'
  test(invalidSuffix ? 'Gemini replay rejects an invalid suffix on the only manifest reference'
    : 'Gemini replay requires gaps for ' + (mixed ? 'every omitted plugin patch alongside visible changes' : 'another plugin manifest'), async t => {
    const other = 'plugins/another-plugin/.claude-plugin/plugin.json'
    const omitted = mixed ? [other, other + '.backup', other + ' copy'] : [other]
    const sut = makeSut(t, [result(), result()], true, {}, repository => {
      mkdirSync(join(repository, 'plugins/another-plugin/.claude-plugin'), {recursive:true})
      for (const path of omitted) writeFileSync(join(repository, path), 'PRIVATE_REPLAY_BEFORE')
    })
    sut.waitAttempts = 1000
    for (const path of omitted) writeFileSync(join(sut.workspace.path, path), 'PRIVATE_REPLAY_AFTER')
    if (mixed) writeFileSync(join(sut.workspace.path, 'file.txt'), 'VISIBLE_REPLAY_PATCH')
    const original = sut.workflows.create({projectId:sut.project.id, workspaceId:sut.workspace.id,
      profile:'code-review', goal:'Inspect fixture changes'})
    sut.workflows.enqueue(original.id)
    const completed = await settled(sut, original.id, 'completed')
    const frozen = sut.store.get('snapshots', original.snapshotId)
    const replay = sut.workflows.repeatReview({id:original.id, instructionDigest:frozen.digest, provider:'gemini'})
    const calls = []
    sut.workflows.model.run = async input => {
      const {stage} = sut.store.get('tasks', replay.id)
      const repair = input.prompt.includes('HOST REVIEW VALIDATION:')
      calls.push({stage, repair})
      assert.equal(input.evidence.packedReview, true)
      assert.doesNotMatch(input.prompt, /PRIVATE_REPLAY_BEFORE|PRIVATE_REPLAY_AFTER/)
      assert.match(input.prompt, /Protected patches omitted/)
      for (const path of omitted) assert.ok(input.prompt.includes(path))
      if (mixed) assert.match(input.prompt, /VISIBLE_REPLAY_PATCH/)
      const answer = structuredClone(completed.results.find(row => row.stage === stage).result)
      const assessment = answer.reviewAssessment
      if (repair || mixed || invalidSuffix) {
        markPluginReviewIncomplete(assessment, omitted)
        if (repair) assessment.remainingChecks = pluginLineChecks(omitted)
        else if (invalidSuffix) assessment.remainingChecks = ['Inspect ' + other + '#L12extra']
        else if (stage === 'quality') assessment.coverage.find(row => row.path === omitted[1]).gaps = []
        else omitShortPluginCheck(assessment, omitted[2])
      }
      return {result:answer, usage:null}
    }
    sut.workflows.enqueue(replay.id)
    const done = await settled(sut, replay.id, 'incomplete')
    assertPluginReviewRepairs(done, calls, omitted)
    if (invalidSuffix) {
      for (const invalid of done.invalidOutputs) assert.ok(invalid.validationError.includes(other + ' in remainingChecks'))
    }
    if (mixed) {
      assert.ok(done.invalidOutputs[0].validationError.includes(omitted[1]))
      assert.ok(done.invalidOutputs[1].validationError.includes(other + ' in remainingChecks'))
      for (const {result:answer} of done.results) {
        assert.deepEqual(answer.reviewAssessment.coverage.find(row => row.path === 'file.txt').gaps, [])
      }
    }
  })
}

test('repeat review binds a fresh read-only activity to the original checkout and instructions',async t=>{
  const sut=makeSut(t,[result(),result()])
  const original=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Inspect fixture'})
  sut.workflows.enqueue(original.id)
  await settled(sut,original.id,'completed')
  const frozen=sut.store.get('snapshots',original.snapshotId)
  const request={id:original.id,instructionDigest:frozen.digest,provider:'gemini'}
  writeFileSync(join(sut.repository,'AGENTS.md'),'Changed project rules')
  assert.throws(()=>sut.workflows.repeatReview({...request,instructionDigest:'stale'}),/digest/)
  const replay=sut.workflows.repeatReview(request)
  assert.equal(replay.snapshotId,original.snapshotId)
  assert.equal(replay.repeatedReviewId,original.id)
  assert.deepEqual(replay.results,[])
  assert.equal(replay.project.providerPolicy.provider,'gemini')
  writeFileSync(join(sut.workspace.path,'file.txt'),'changed checkout')
  assert.throws(()=>sut.workflows.repeatReview(request),/checkout changed/)
})

test('a failed hook resumes the same stage only with the original applied proposal', async t => {
  const {verifyHookEvidence} = await import('../src/agent-hooks.mjs')
  const {proposalDigest} = await import('../src/proposals.mjs')
  const sut = makeSut(t,[result({}),result({})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Verify recovery'})
  const proposal = {id:'fixture-patch',taskId:task.id,changes:[],status:'applied',title:'Approved fixture'}
  proposal.digest = proposalDigest(proposal)
  proposal.decision = {decision:'approve',digest:proposal.digest}
  sut.store.put('proposals',proposal)
  task.proposalIds.push(proposal.id)
  sut.store.put('tasks',task)
  const run = sut.workflows.model.run
  sut.workflows.model.run = async () => verifyHookEvidence([{event:'Stop'}],[])
  sut.workflows.enqueue(task.id)
  const failed = await settled(sut,task.id,'failed')
  assert.match(failed.error,/quality.*Missing: Stop/)
  assert.deepEqual(failed.nativeHookCheckpoint.applied,[{id:proposal.id,digest:proposal.digest}])
  sut.store.put('proposals',{...proposal,title:'Altered fixture'})
  assert.throws(()=>sut.workflows.enqueue(task.id),/Applied proposal changed/)
  sut.store.put('proposals',proposal)
  sut.workflows.model.run = run
  sut.workflows.enqueue(task.id)
  const completed = await settled(sut,task.id,'completed')
  assert.deepEqual(completed.results.map(record=>record.stage),['quality','review'])
})

for(const scenario of ['empty','syntax','schema','repair','valid']) {
  test('native Gemini Quality enforces its deadline and contract for '+scenario+' output',async t=>{
    const sut=makeSut(t,[result({}),result({}),result({})])
    sut.waitAttempts=2000
    const record=installFixtureCli(t,'gemini',sut.root)
    const nativeModel=new Model(sut.store.root,{prepareCodex(){assert.fail('Unexpected Codex access')}})
    const scripted=sut.workflows.model
    const deadlines=[]
    const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',
      goal:'Review synthetic Gemini output',provider:'gemini',limits:{minutes:12,autoRepair:!['syntax','schema'].includes(scenario)}})
    let now=1000
    t.mock.method(performance,'now',()=>now)
    sut.workflows.model={async run(input){
      const {result:answer}=await scripted.run(input)
      const stage=sut.calls.at(-1).stage
      if(stage!=='quality') {
        assert.equal(Object.hasOwn(input,'qualityDeadline'),false)
        return {result:answer,usage:null}
      }
      deadlines.push(input.qualityDeadline)
      now+=5000
      const envelope={status:'SUCCESS',usage:{input_tokens:7,output_tokens:3},detail:'SYNTHETIC_PRIVATE_MARKER'}
      if(scenario==='empty')Object.assign(envelope,{structured_output:null,response:'  '})
      else if(scenario==='syntax' || (scenario==='repair' && deadlines.length===1))envelope.response='{} trailing'
      else {
        if(scenario==='schema')answer.reviewAssessment.gates=[]
        Object.assign(envelope,{structured_output:answer,response:'invalid fallback'})
      }
      writeFileSync(join(sut.root,'reply.json'),JSON.stringify(answer))
      writeFileSync(join(sut.root,'gemini-stream.json'),JSON.stringify({result:envelope}))
      return nativeModel.run(input)
    }}
    sut.workflows.enqueue(task.id)
    const succeeds=['valid','repair'].includes(scenario)
    const done=await settled(sut,task.id,succeeds?'completed':'failed')
    const events=sut.store.events(task.id)
    const repair=scenario==='repair'
    assert.deepEqual(deadlines,repair?[721000,721000]:[721000])
    const calls=readFileSync(record,'utf8').trim().split('\n').map(row=>JSON.parse(row)).filter(args=>args.includes('--print-timeout'))
    assert.deepEqual(calls.map(args=>args[args.indexOf('--print-timeout')+1]),repair?['685s','680s']:['685s'])
    assert.equal(events.filter(event=>event.type==='review_response_retry').length,repair?1:0)
    assert.equal(done.tokens,repair?20:10)
    assert.equal(done.attempts,deadlines.length+(succeeds?1:0))
    assert.equal(sut.store.list('invalid-review-answers').length,['syntax','repair'].includes(scenario)?1:0)
    assert.equal(events.filter(event=>event.type==='invalid_review_output').length,['syntax','schema','repair'].includes(scenario)?1:0)
    if(succeeds) {
      assert.deepEqual(done.results.map(entry=>entry.stage),['quality','review'])
      assert.equal(done.results[0].result.reviewAssessment.verdict,'approved_with_conditions')
    } else {
      assert.equal(done.stage,'quality')
      assert.equal(done.results.length,0)
      assert.deepEqual(sut.calls.map(call=>call.stage),['quality'])
      assert.doesNotMatch(done.error,/SYNTHETIC_PRIVATE_MARKER/)
      if(scenario==='empty') {
        assert.equal(done.error,'GEMINI_NO_OUTPUT: Gemini returned no Quality output.')
        assert.doesNotMatch(JSON.stringify(events),/SYNTHETIC_PRIVATE_MARKER/)
      } else if(scenario==='syntax')assert.match(done.error,/exactly one valid JSON value/)
      else assert.match(done.error,/every review gate exactly once/)
    }
  })
}

test('Quality deadlines stay absent for other providers',async t=>{
  const sut=makeSut(t,[result({}),result({})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review fixture',provider:'codex'})
  const run=sut.workflows.model.run
  sut.workflows.model.run=async input=>{
    assert.equal(Object.hasOwn(input,'qualityDeadline'),false)
    return run(input)
  }
  sut.workflows.enqueue(task.id)
  await settled(sut,task.id,'completed')
  assert.deepEqual(sut.calls.map(call=>call.stage),['quality','review'])
})

test('a malformed review answer is retained privately and repaired in the same activity', async t => {
  const {parseFinalAnswer} = await import('../src/review-output.mjs')
  const sut = makeSut(t,[result({}),result({})])
  const task = sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'code-review',goal:'Review fixture'})
  const run = sut.workflows.model.run
  sut.workflows.model.run = async input => {
    sut.workflows.model.run = run
    return parseFinalAnswer('{} trailing')
  }
  sut.workflows.enqueue(task.id)
  await settled(sut,task.id,'completed')
  assert.equal(sut.store.list('invalid-review-answers')[0].raw,'{} trailing')
  assert.equal(sut.store.events(task.id).filter(e=>e.type==='review_response_retry').length,1)
  assert.match(sut.prompts[0],/Correct only the JSON formatting/)
})

test('private rename verification rejects changed SQL, values, public names and incomplete references',async()=>{
  const {privateRenameEvidence} = await import('../src/private-renames.mjs')
  const before = 'const limit = 8; export class Repo { private block() { return `SELECT ${limit}` } list() { return this.block() } }'
  const after = before.replaceAll('block','readBlock').replaceAll('limit','candidateLimit')
  assert.equal(privateRenameEvidence('repo.ts',before,after).renamed.length,2)
  for (const changed of [after.replace('8','12'),after.replace('SELECT','DELETE'),after.replace('list','all'),after.replace('this.readBlock','this.block')])
    assert.equal(privateRenameEvidence('repo.ts',before,changed),null)
})

test('a rejected plan preserves evidence and names the failing step without retrying or expanding scope',async t=>{
  const planDetails={acceptanceCriteria:['Check result'],risks:[],stopConditions:[],assumptions:[],exclusions:[],
    rollbackPlan:'Revert scoped changes',evidence:['file.txt'],patternChecks:[{path:'file.txt',precedentPath:'file.txt',
      classification:'existing_pattern',reason:'Use established pattern',evidence:['file.txt']}],
    steps:[{description:'Check prerequisite',validation:'Read evidence',paths:[]},
      {description:'Update scoped file',validation:'Inspect changes',paths:['file.txt','other.txt']}]}
  const sut=makeSut(t,[result({paths:['file.txt'],planDetails})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Scoped fixture',limits:{autoRepair:false}})
  sut.workflows.enqueue(task.id)
  const failed=await settled(sut,task.id,'failed')
  assert.match(failed.error,/Plan step 2 .*outside the candidate list at position 2/)
  assert.deepEqual(failed.invalidOutputs[0].result.planDetails.steps,planDetails.steps)
  assert.equal(failed.invalidOutputs[0].validationError,failed.error)
  assert.equal(failed.plan,null)
  assert.equal(sut.prompts.length,1)
  assert.equal(sut.store.events(task.id).filter(event=>event.type==='invalid_plan_output').length,1)
})

test('failed plan retry binds the runner and budget and stays a draft until explicit start', async t=>{
  const sut=makeSut(t,[result({paths:['file.txt'],planDetails:null}),result({paths:['file.txt']})])
  const task=sut.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'feature',
    goal:'Scoped fixture',limits:{maxAttempts:1,maxCallsPerProvider:1,autoRepair:false}})
  sut.workflows.enqueue(task.id)
  await settled(sut,task.id,'failed')
  const recovery=new TaskRecovery(sut.store,sut.workflows)
  const input={taskId:task.id,projectId:sut.project.id,tokens:3000000}
  const initial=recovery.planRetryPreview(input)
  sut.workflows.runtime={...sut.workflows.runtime,digest:'updated'}
  const decision={...input,digest:initial.digest,confirm:true,acceptRuntime:true,note:'Review only'}
  assert.throws(()=>recovery.preparePlanRetry(decision),/exact/)
  const packet=recovery.planRetryPreview(input)
  decision.digest=packet.digest
  assert.throws(()=>recovery.preparePlanRetry({...decision,acceptRuntime:false}),/exact/)
  assert.throws(()=>recovery.preparePlanRetry({...decision,tokens:4000000}),/exact/)
  writeFileSync(join(task.cwd,'file.txt'),'changed')
  assert.throws(()=>recovery.preparePlanRetry(decision),/changed/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  assert.equal(recovery.preparePlanRetry(decision).status,'draft')
  assert.throws(()=>recovery.preparePlanRetry(decision),/failed feature/)
  assert.equal(sut.prompts.length,1)
  sut.workflows.enqueue(task.id)
  const ready=await settled(sut,task.id,'awaiting_plan_approval')
  assert.equal(sut.prompts.length,2)
  assert.equal(ready.attempts,2)
  assert.equal(ready.limits.maxCallsPerProvider,2)
  assert.equal(ready.plan.approval,undefined)
  assert.equal(ready.invalidOutputs.length,1)
})

test('planner prompt requires routine self-resolution, product-decision separation, research guidance and recommendation with consequence', async t => {
  const sut = makeSut(t, [
    result({ paths: ['file.txt'] }),
    result({ questions: ['Confirm execution detail?'] }),
    result({ questions: ['Second execution detail?'] }),
  ])
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Bounded feature' })
  sut.workflows.enqueue(task.id)
  const planned = await settled(sut, task.id, 'awaiting_plan_approval')
  sut.workflows.approvePlan(planned.id, planned.plan.digest, 'Approve scope')
  await settled(sut, task.id, 'awaiting_answers')
  const planPrompt = sut.prompts[0]
  assert.match(planPrompt, /resolve routine technical questions yourself from TASK\.goal, prior TASK\.answers, permitted repository evidence and frozen instructions before escalating/)
  assert.match(planPrompt, /Distinguish product or scope decisions and ask only those in questions/)
  assert.match(planPrompt, /question\.research without inventing permissions or adding network access/)
  assert.match(planPrompt, /Deduplicate remaining questions, and write each question with a readable recommendation and its consequence/)
  assert.doesNotMatch(sut.prompts[1], /resolve routine technical questions yourself/)
  sut.workflows.answer(task.id, 'ok')
  await settled(sut, task.id, 'awaiting_answers')
  assert.equal(sut.prompts.length, 3)
})

test('planner questions deduplicate, block generic acknowledgements without mutation, accept short factual answers and hold repeated questions', async t => {
  const sut = makeSut(t, [
    result({ questions: ['Qual ambiente?', '  qual   ambiente?  ', 'Manter legado?'] }),
    result({ questions: ['  QUAL ambiente?  ', 'Confirmar retenção?'] }),
    result({ paths: ['file.txt'] }),
  ])
  const checkpoints = new Checkpoints(sut.store, sut.workflows, sut.workflows.model)
  const task = sut.workflows.create({ projectId: sut.project.id, workspaceId: sut.workspace.id, profile: 'feature', goal: 'Clarify planner choices' })
  sut.workflows.enqueue(task.id)
  const pending = await settled(sut, task.id, 'awaiting_answers')
  assert.deepEqual(pending.questions, ['Qual ambiente?', 'Manter legado?'])
  assert.deepEqual(pending.results.at(-1).result.questions, pending.questions)
  assert.equal(pending.questionCheckpoints.length, 2)
  assert.equal(normalizeQuestion('  Qual   ambiente? '), 'qual ambiente?')
  assert.deepEqual(uniqueQuestions(['A', '  a  ', 'B']), ['A', 'B'])
  assert.equal(genericAnswer('Qual ambiente?\nok\n\nManter legado?\nContinuar!', pending.questions), true)
  assert.equal(genericAnswer('Line 1\nLine 2\nok', ['Line 1\nLine 2']), true)
  for (const factual of ['Produção', 'Não', '42', 'yes']) assert.equal(genericAnswer(factual, pending.questions), false)
  assert.deepEqual(repeatedPlannerQuestions({ baseline: pending.baseline }, pending.questions), [])

  const snapshotBefore = structuredClone(pending)
  const eventsBefore = sut.store.events(task.id).length
  for (const generic of ['ok', 'OK!', 'Okay.', 'continue', 'Continuar...', 'Qual ambiente?\nok\n\nManter legado?\nContinuar!']) {
    assert.throws(() => sut.workflows.answer(task.id, generic), /Generic acknowledgements do not resolve planner questions/)
    assert.deepEqual(sut.store.get('tasks', task.id), snapshotBefore)
    assert.equal(sut.store.events(task.id).length, eventsBefore)
    assert.equal(sut.calls.length, 1)
  }
  assert.throws(() => checkpoints.resolve({ taskId: task.id, questionId: pending.questionCheckpoints[0].id, kind: 'operator_decision', note: 'Continuar!', continue: true }), /Generic acknowledgements do not resolve planner questions/)
  assert.deepEqual(sut.store.get('tasks', task.id), snapshotBefore)
  assert.equal(sut.store.events(task.id).length, eventsBefore)

  sut.workflows.answer(task.id, 'Qual ambiente?\nProdução\n\nManter legado?\nNão')
  const repeated = await settled(sut, task.id, 'awaiting_answers')
  assert.deepEqual(repeated.questions, ['QUAL ambiente?', 'Confirmar retenção?'])
  assert.deepEqual(repeated.results.at(-1).result.questions, repeated.questions)
  assert.match(repeated.error, /Planner repeated already resolved questions on this baseline/)
  assert.match(repeated.error, /QUAL ambiente\?/)
  const holdEvent = sut.store.events(task.id).filter(event => event.type === 'planner_questions_repeated').at(-1)
  assert.deepEqual(holdEvent?.data, { questions: ['QUAL ambiente?', 'Confirmar retenção?'], repeated: ['QUAL ambiente?'] })

  const stored = sut.store.get('tasks', task.id)
  const firstOpen = stored.questionCheckpoints.find(item => item.status === 'open' && item.text === 'QUAL ambiente?')
  firstOpen.research.push({ baseline: stored.baseline, evidence: [{ path: 'file.txt', digest: digest(readFileSync(join(stored.cwd, 'file.txt'))) }], questions: [] })
  sut.store.put('tasks', stored)
  const afterFact = checkpoints.resolve({ taskId: task.id, questionId: firstOpen.id, kind: 'source_fact', note: 'ok' })
  assert.deepEqual(afterFact.questions, ['Confirmar retenção?'])

  sut.workflows.answer(task.id, '42')
  const ready = await settled(sut, task.id, 'awaiting_plan_approval')
  assert.equal(ready.error, null)
  assert.deepEqual(ready.plan.paths, ['file.txt'])
})

test('deduplicated and trimmed questions stay synchronized with stage results for intake transitions and review finding decisions', async t => {
  const { factoryApplication } = await import('../factory/application.mjs')
  const intakeSut = makeSut(t, [result({ questions: [' Which scope? ', 'which   scope?'] })])
  mkdirSync(join(intakeSut.repository, '.codex/skills/repo-feature-brainstorm'), { recursive: true })
  writeFileSync(join(intakeSut.repository, '.codex/skills/repo-feature-brainstorm/SKILL.md'), 'Discover bounded scope')
  const app = factoryApplication({ root: join(intakeSut.root, 'data'), origin: 'http://localhost', model: intakeSut.workflows.model })
  t.after(() => app.close())
  const intakeTask = app.workflows.create({ projectId: intakeSut.project.id, workspaceId: intakeSut.workspace.id, profile: 'feature', goal: 'Discovery dedupe sync' })
  assert.equal(intakeTask.stage, 'intake')
  await app.command('task.start', { id: intakeTask.id })
  const intakeHeld = await settled(app, intakeTask.id, 'awaiting_answers')
  assert.deepEqual(intakeHeld.questions, ['Which scope?'])
  assert.deepEqual(intakeHeld.results.at(-1).result.questions, ['Which scope?'])
  const resolvedIntake = await app.command('task.intake-resolve', {
    id: intakeTask.id, projectId: intakeSut.project.id, operatorDigest: digest(intakeHeld),
    questionId: intakeHeld.questionCheckpoints[0].id, note: 'Only this scope', confirm: true,
  })
  assert.equal(resolvedIntake.status, 'draft')
  const preview = await app.command('task.intake-plan-preview', { id: intakeTask.id, projectId: intakeSut.project.id })
  assert.deepEqual(preview.questions, ['Which scope?'])
  assert.equal(preview.stage, 'plan')

  const finding = { title: 'Mismatch', severity: 'required', rootCauseKey: 'fixture', evidence: ['file.txt'], recommendation: 'Correct fixture' }
  const reviewSut = makeSut(t, [result({ findings: [finding], questions: [' Confirm scope? ', 'confirm   scope?'] })])
  const checkpoints = new Checkpoints(reviewSut.store, reviewSut.workflows, reviewSut.workflows.model)
  const reviewTask = reviewSut.workflows.create({ projectId: reviewSut.project.id, workspaceId: reviewSut.workspace.id, profile: 'review-fix', goal: 'Review finding decision sync' })
  reviewSut.workflows.enqueue(reviewTask.id)
  const reviewHeld = await settled(reviewSut, reviewTask.id, 'awaiting_answers')
  assert.equal(reviewHeld.stage, 'review')
  assert.deepEqual(reviewHeld.questions, ['Confirm scope?'])
  assert.deepEqual(reviewHeld.results.at(-1).result.questions, ['Confirm scope?'])
  const resolvedReview = checkpoints.resolve({
    taskId: reviewTask.id, questionId: reviewHeld.questionCheckpoints[0].id, kind: 'operator_decision',
    note: 'Defer outside this change', findingDecision: { findingId: reviewHeld.results.at(-1).result.findings[0].id, effect: 'future_debt' },
  })
  assert.equal(resolvedReview.status, 'draft')
  assert.deepEqual(resolvedReview.findingDecisions.at(-1).rootCauses, ['fixture'])
  assert.equal(resolvedReview.findingDecisions.at(-1).effect, 'future_debt')
})

test('version proof tracks earlier applied work through a revised plan', async t=>{
 const paths=['file.txt',pluginManifestPath]
 const prior=change('file.txt','independent reviewed update')
 const manifest=change(pluginManifestPath,pluginFixture.replace('1.2.3','1.2.4'))
 const docs=['README.md']
 const impact={openApi:none(),other:required(docs[0],'Release guidance')}
 const initial=['file.txt',...docs]
 const queue=[result({paths:initial,documentation:impact}),result({paths:['file.txt'],proposals:[prior]}),result({paths:docs,documentation:impact}),result({proposals:[change(docs[0],'Release guidance')]}),result()]
 queue.push(result({paths:[pluginManifestPath]}),result({paths:[pluginManifestPath],proposals:[manifest]}),result(),result())
 const sut=makeSut(t,queue,true,{},repo=>writePluginFixture(repo,pluginFixture))
 sut.workflows.productRoot=sut.repository
 sut.waitAttempts=500
 const run=sut.workflows.model.run.bind(sut.workflows.model)
 let checks=[]
 sut.workflows.model.run=async input=>{
   const reply=await run(input)
   const p=pluginTask(input)
   if(p.stage==='quality'){
     checks.push(p.pluginVersionEvidence?.newVersion??null)
     const a=reply.result.reviewAssessment
     a.objectiveGate='partial'
     a.verdict='blocked'
     a.remainingChecks=['Verify synthetic file.txt']
     if(p.requiredReviewPaths.includes(pluginManifestPath)&&!p.pluginVersionEvidence)markPluginReviewIncomplete(a)
   }
   return reply
 }
 const task=await startPlanned(sut)
 await approveNext(sut,task.id)
 {
   const pendingDoc=await settled(sut,task.id,'awaiting_changes_approval')
   assert.equal(pendingDoc.stage,'documentation')
   const rejected=sut.store.get('proposals',pendingDoc.proposalIds.at(-1))
   sut.workflows.decide(rejected.id,{decision:'reject',digest:rejected.digest,note:'Do not update this guide'})
   await settled(sut,task.id,'revision_required')
   const recovery=new TaskRecovery(sut.store,sut.workflows)
   const preview=recovery.omissionPreview(task.id)
   recovery.omitDocumentation({taskId:task.id,digest:preview.digest,note:'Skip the previous guide',acceptRuntime:true})
   const held=await settled(sut,task.id,'revision_required')
   assert.equal(held.stage,'quality')
   new Checkpoints(sut.store,sut.workflows,sut.workflows.model).revise({taskId:task.id,digest:held.plan.digest,note:'Add manifest version to currently applied update',continue:true})
   const pending=await settled(sut,task.id,'awaiting_plan_approval')
   sut.workflows.approvePlan(task.id,pending.plan.digest,'Approve updated fixture')
 }
 await approveNext(sut,task.id)
 const end=await settled(sut,task.id,'revision_required')
 assert.equal(end.stage,'quality')
 assert.equal(end.proposalIds.length,3)
 assert.equal(end.documentationDecisions.length,1)
 assert.notEqual(end.baseline,end.documentationDecisions[0].baseline)
 console.log('HISTORICAL '+JSON.stringify({kind:'omission',checks,stage:end.stage,receipts:end.proposalIds.length}))
 const frozen=sut.store.get('snapshots',end.snapshotId)
 const verify=sample=>verifiedPluginVersion(sut.workflows,sample,frozen,['file.txt',pluginManifestPath])
 for(const key of ['baseline','digest','proposalDigest','note']){
   const altered=structuredClone(end)
   altered.documentationDecisions[0][key]='stale'
   assert.equal(verify(altered),null)
 }
 assert.equal(checks.at(-1),'1.2.4')
})
