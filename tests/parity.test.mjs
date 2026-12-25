import { withContract } from './contract-fixture.mjs'
import { makeSut, paused } from './parity-fixture.mjs'
import { factoryApplication } from '../factory/application.mjs'
import { createProviderRuntimes } from '../src/provider-runtimes.mjs'
import { acquireProcessLock } from '../src/process-lock.mjs'
import { PullRequests } from '../src/pull-requests.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { git, workspaceDigest, digest } from '../src/files.mjs'
import { checkpointQuestions, identifyFindings } from '../src/checkpoints.mjs'
import { Model, pendingReviewContext } from '../src/model.mjs'
import { prepareProposal } from '../src/proposals.mjs'
import { feedbackSelectionDigest, selectedFeedback } from '../src/pull-feedback.mjs'
import { collectFeedbackPrecedents, feedbackEvidence } from '../src/repository-precedents.mjs'
import { validateFeedbackAssessment } from '../src/stage-contract.mjs'
import { InvalidReviewJson } from '../src/review-output.mjs'
import { dailyBudget } from '../src/daily-stage-budget.mjs'
import { budgetView } from '../src/task-recovery.mjs'
import { attachImages, imagePaths } from '../src/inputs.mjs'

async function fixtureCli(t, { root, app }) {
  const token = randomUUID()
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.method, 'POST')
      assert.equal(request.url, '/api/command')
      assert.equal(request.headers['x-engineer-token'], token)
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const { command, input } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      response.end(JSON.stringify(await app.command(command, input)))
    } catch (error) {
      response.writeHead(400)
      response.end(JSON.stringify({ error: error.message }))
    }
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  t.after(() => new Promise(resolve => server.close(resolve)))
  const session = { origin: 'http://127.0.0.1:' + server.address().port, token }
  writeFileSync(join(app.store.root, 'session.json'), JSON.stringify(session), { mode: 0o600 })
  const cli = fileURLToPath(new URL('../factory/cli.mjs', import.meta.url))
  const run = promisify(execFile)
  return async (command, input) => {
    const path = join(root, command + '.json')
    writeFileSync(path, JSON.stringify(input))
    const { stdout } = await run(process.execPath, [cli, command, path], {
      env: { ...process.env, ENGINEER_FACTORY_DATA: app.store.root }, timeout: 30000,
    })
    return JSON.parse(stdout)
  }
}

function makeRuntimeSut(t) {
  const root=mkdtempSync(join(tmpdir(),'factory-runtime-parity-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const product=join(root,'runtime-fixture')
  mkdirSync(product)
  writeFileSync(join(product,'package.json'),JSON.stringify({optionalDependencies:{'@openai/codex-sdk':'0.177.1'}}))
  const probes=[]
  const runtimes=createProviderRuntimes({root:product,home:product,searchPath:product,
    resolveSdk:()=>{throw Error('No optional SDK')},probe:async command=>{probes.push(command);return {stdout:''}}})
  const app=factoryApplication({root:join(root,'runtime-state'),origin:'http://localhost',runtimes})
  t.after(()=>app.close())
  return {root,app,probes}
}

test('the authenticated CLI returns the same on-demand runtime report as the application',async t=>{
  const {root,app,probes}=makeRuntimeSut(t)
  const cli=await fixtureCli(t,{root,app})
  const direct=await app.command('factory.runtimes',{})
  assert.equal(direct.codexSdk.pin,'0.177.1')
  assert.equal(direct.codexSdk.status,'missing')
  assert.equal(direct.agy.status,'missing')
  assert.equal(direct.claude.status,'missing')
  assert.deepEqual(await cli('factory.runtimes',{}),direct)
  await assert.rejects(cli('factory.runtimes',{command:'agy update'}),/empty object/)
  assert.deepEqual(probes,[])
  assert.deepEqual(app.store.list('settings'),[])
})

const result = overrides => ({summary:'Source answer',paths:['file.txt'],questions:[],proposals:[],findings:[],validationGaps:[],...overrides})
const reviewWithPendingSuite = baseline => ({stage:'review',baseline,result:result({
  validationGaps:['Full suite pending'],
  reviewAssessment:{reviewedBaseline:baseline,verdict:'approved_with_conditions',objectiveGate:'pass',
    gates:[],coverage:[],remainingChecks:[],priorFindings:[]},
})})

test('administrative closure preserves incomplete evidence and blocks execution until restored',async t=>{
  const sut=makeSut(t)
  const before=paused(sut,'awaiting_answers');before.questions=['Unresolved contract'];sut.app.store.put('tasks',before)
  const closed=await sut.app.command('task.organize',{id:before.id,action:'close',note:'Superseded by a complete review'})
  assert.equal(closed.status,'awaiting_answers');assert.deepEqual(closed.questions,before.questions)
  assert.deepEqual(closed.results,before.results);assert.deepEqual(closed.plan,before.plan)
  assert.equal(closed.organization.state,'closed')
  await assert.rejects(sut.app.command('task.answer',{id:before.id,text:'Do not submit'}),/Reabra/)
  const archived=await sut.app.command('task.organize',{id:before.id,action:'archive',note:'Keep history out of active list'})
  assert.equal(archived.organization.state,'archived')
  await sut.app.command('task.organize',{id:before.id,action:'group',group:'SSE feature',note:'Group related work'})
  const restored=await sut.app.command('task.organize',{id:before.id,action:'reopen',note:'Restore pending review'})
  assert.equal(restored.organization.state,'active');assert.equal(restored.organization.group,'SSE feature');assert.equal(restored.status,'awaiting_answers')
  restored.status='running';sut.app.store.put('tasks',restored)
  await assert.rejects(sut.app.command('task.organize',{id:before.id,action:'archive',note:'Unsafe'}),/Interrompa/)
})

test('author responses bind the displayed report and are inherited as context without accepting findings',async t=>{
  const sut=makeSut(t)
  const task=paused(sut,'completed');task.target='read';task.profile='code-review';task.stages=['quality','review'];task.stage='done'
  const finding={rootCauseKey:'contract',title:'Contract',severity:'required',evidence:['file.txt'],recommendation:'Confirm intent'}
  task.results=['quality','review'].map(stage=>({stage,baseline:task.baseline,result:result({questions:['Which contract?'],findings:[finding]})}));sut.app.store.put('tasks',task)
  const report=(await sut.app.command('task.report',{id:task.id})).reviewReport
  await assert.rejects(sut.app.command('task.review-response',{id:task.id,digest:'stale',subject:'Which contract?',text:'Approved protocol',source:'Author'}),/parecer mudou/)
  const answered=await sut.app.command('task.review-response',{id:task.id,digest:report.digest,subject:'Which contract?',text:'Approved protocol',source:'Author'})
  assert.equal(answered.status,'completed');assert.equal(answered.results[0].result.findings[0].severity,'required');assert.equal(answered.findingDecisions,undefined)
  const continuation=await sut.app.command('task.create',{projectId:task.projectId,workspaceId:task.workspaceId,parentTaskId:task.id,profile:'code-review',goal:'Review updated implementation'})
  assert.equal(continuation.inheritedResponses[0].text,'Approved protocol');assert.equal(continuation.priorReview.findings.length,1);assert.equal(continuation.status,'draft')
})

test('fresh remote base/head are pinned in isolated storage without updating the original checkout',async t=>{
  const sut=makeSut(t),remote=join(sut.root,'remote.git')
  execFileSync('git',['init','--bare',remote],{stdio:'ignore'})
  git(sut.repository,['remote','add','origin',remote]);git(sut.repository,['push','origin','develop'])
  git(sut.repository,['checkout','-b','feature']);writeFileSync(join(sut.repository,'file.txt'),'feature')
  git(sut.repository,['add','file.txt']);git(sut.repository,['commit','-m','Feature']);git(sut.repository,['push','origin','feature'])
  const before=workspaceDigest(sut.repository)
  const snapshot=await sut.app.command('git.prepare',{projectId:sut.project.id,baseBranch:'develop',headBranch:'feature'})
  assert.notEqual(snapshot.baseSha,snapshot.headSha)
  const workspace=await sut.app.command('git.checkout',{snapshotId:snapshot.id,digest:snapshot.digest})
  assert.equal(git(workspace.path,['rev-parse','HEAD']),snapshot.headSha)
  assert.equal(workspaceDigest(sut.repository),before)
  const review=sut.app.workflows.create({projectId:sut.project.id,workspaceId:workspace.id,profile:'code-review',goal:'Review fixed heads'})
  const inspected=await sut.app.command('task.inspect',{id:review.id})
  assert.match(inspected.review.diff,/feature/)
  assert.equal(review.reviewProvenance.headSha,snapshot.headSha)
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'--upload-pack=bad'))
})

test('implementation creation uses the displayed remote commits and records a starting ref exception', async t => {
  const sut = makeSut(t), { app, repository, project } = sut
  const remote = join(sut.root, 'base.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  git(repository, ['remote', 'add', 'origin', remote])
  git(repository, ['push', 'origin', 'develop'])
  git(repository, ['commit', '--allow-empty', '-m', 'Fixture starting point'])
  git(repository, ['push', 'origin', 'HEAD:refs/heads/fixture-start'])
  await app.command('project.save', { ...project, hotfixBaseBranch: 'release' })
  const { hotfixBaseBranch, ...partial } = app.store.get('projects', project.id)
  const other = await app.command('project.save', { ...project, id: undefined, name: 'Independent fixture' })
  assert.equal(other.hotfixBaseBranch, null)
  assert.equal((await app.command('project.save', { ...partial, autoConduct: true })).hotfixBaseBranch, hotfixBaseBranch)
  const url = 'https://linear.app/fixture/issue/FIX-2/fixture'
  app.store.put('source-imports', { id: 'hotfix-import', projectId: project.id, errors: [], items: [{ url, provider: 'linear', key: 'FIX-2',
    body: 'Investigate a retry failure.' }] })
  const cli = await fixtureCli(t, sut)
  const prepared = await cli('git.prepare', { projectId: project.id, baseBranch: 'develop', headBranch: 'fixture-start' })
  assert.notEqual(prepared.baseSha, prepared.headSha)
  const input = { projectId: project.id, sourceImportId: 'hotfix-import', cardUrl: url, profile: 'feature', workspaceBranch: 'feature/FIX-2',
    goal: 'Implement fixture', baseOrigin: 'remote', gitSnapshotId: prepared.id, gitSnapshotDigest: prepared.digest }
  const choice = await cli('task.base-preview', input)
  assert.deepEqual(choice.card, { key: 'FIX-2', title: 'FIX-2', url })
  assert.equal(choice.expectedBranch, 'develop')
  assert.deepEqual(choice.conflicts, ['starting_ref'])
  assert.equal(choice.delegation.proposals, true)
  const workspaceCount = app.store.list('workspaces').length
  await assert.rejects(app.command('task.create', input), /Confirm the displayed base/)
  await assert.rejects(app.command('task.create', { ...input, baseChoiceDigest: choice.digest }), /Explain the base exception/)
  await assert.rejects(app.command('task.create', { ...input, workspaceBranch: 'feature/FIX-2-other', baseChoiceDigest: choice.digest, baseOverrideNote: 'Fixture exception' }), /Confirm the displayed base/)
  assert.equal(app.store.list('workspaces').length, workspaceCount)
  writeFileSync(join(repository, 'file.txt'), 'advance the remote')
  git(repository, ['add', 'file.txt']); git(repository, ['commit', '-m', 'Advance'])
  git(repository, ['push', 'origin', 'HEAD:refs/heads/fixture-start'])
  const task = await cli('task.create', { ...input, baseChoiceDigest: choice.digest, baseOverrideNote: 'Fixture exception', actor: 'forged' })
  assert.equal(task.branch, 'feature/FIX-2')
  assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), prepared.headSha)
  const inspected = (await cli('task.inspect', { id: task.id })).task
  assert.equal(inspected.implementationBase.digest, choice.digest)
  assert.equal(inspected.implementationBase.actor, 'local_operator')
  assert.equal(inspected.implementationBase.note, 'Fixture exception')
  assert.equal(inspected.status, 'draft')
})

test('manual registration rejects hotfix bases that cannot be used for remote preparation', async t => {
  const { app, project } = makeSut(t)
  for (const hotfixBaseBranch of ['release.lock', 'release.lock/next', 'release//next', 'release/.next', 'x'.repeat(152)]) {
    await assert.rejects(app.command('project.save', { ...project, hotfixBaseBranch }), /Invalid hotfix base branch/)
    assert.equal(app.store.get('projects', project.id).hotfixBaseBranch, null)
  }
  const updated = await app.command('project.save', { ...project, hotfixBaseBranch: 'release/stable' })
  assert.equal(updated.hotfixBaseBranch, 'release/stable')
  const cleared = await app.command('project.save', { ...updated, hotfixBaseBranch: null })
  assert.equal(cleared.hotfixBaseBranch, null)
})

test('implementation base follows the selected profile and project settings across card descriptions', async t => {
  const { app, project, repository } = makeSut(t)
  assert.equal(project.baseBranch, 'develop')
  assert.equal(project.hotfixBaseBranch, null)
  git(repository, ['branch', 'integration/next'])
  git(repository, ['branch', 'release/stable'])
  const card = { key: 'FIX-3', title: 'Repair retries', url: 'https://linear.app/fixture/issue/FIX-3/retries' }
  const importId = 'retry-import'
  const descriptions = [
    { body: 'Investigate retry handling.' },
    { result: { structuredContent: { description: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hotfix requested for retry handling.' }] },
    ] } } } },
  ]
  for (const [settings, regular, hotfix] of [
    [{}, 'develop', 'develop'],
    [{ baseBranch: 'integration/next' }, 'integration/next', 'integration/next'],
    [{ baseBranch: 'integration/next', hotfixBaseBranch: 'release/stable' }, 'integration/next', 'release/stable'],
  ]) {
    await app.command('project.save', { ...project, ...settings })
    for (const [profile, revision, prefix] of [['feature', regular, 'feature'], ['hotfix', hotfix, 'fix']]) {
      const workspaceBranch = prefix + '/' + card.key
      const input = { projectId: project.id, sourceImportId: importId, cardUrl: card.url, profile,
        workspaceBranch, baseOrigin: 'local', revision }
      const previews = []
      for (const description of descriptions) {
        app.store.put('source-imports', { id: importId, projectId: project.id, errors: [],
          items: [{ ...card, provider: 'linear', ...description }] })
        const preview = await app.command('task.base-preview', input)
        assert.deepEqual(preview.card, card)
        assert.equal(preview.profile, profile)
        assert.equal(preview.workspaceBranch, workspaceBranch)
        assert.equal(preview.expectedBranch, revision)
        assert.deepEqual(preview.conflicts, [])
        previews.push(preview)
      }
      assert.deepEqual(previews[0], previews[1])
    }
  }
})

test('implementation base preserves literal remote branches and local revision aliases', async t => {
  const { app, project, repository, root } = makeSut(t)
  const developSha = git(repository, ['rev-parse', 'HEAD'])
  const remote = join(root, 'branch-identity.git')
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  git(repository, ['remote', 'add', 'origin', remote])
  git(repository, ['push', 'origin', 'develop'])
  git(repository, ['checkout', '--detach'])
  writeFileSync(join(repository, 'file.txt'), 'literal remote branch')
  git(repository, ['commit', '-am', 'Literal remote branch'])
  const literalSha = git(repository, ['rev-parse', 'HEAD'])
  git(repository, ['push', 'origin', 'HEAD:refs/heads/origin/develop'])
  git(repository, ['checkout', 'develop'])
  git(repository, ['fetch', 'origin'])

  const input = { projectId: project.id, profile: 'feature', goal: 'Compare exact branch identities' }
  const previewRemote = async branch => {
    const snapshot = await app.command('git.prepare', { projectId: project.id, baseBranch: branch, headBranch: branch })
    const selection = { ...input, baseOrigin: 'remote', gitSnapshotId: snapshot.id, gitSnapshotDigest: snapshot.digest }
    return { selection, choice: await app.command('task.base-preview', selection) }
  }
  const { choice: regular } = await previewRemote('develop')
  assert.deepEqual(regular.conflicts, [])
  assert.equal(regular.headSha, developSha)

  const { selection, choice } = await previewRemote('origin/develop')
  const conflicts = ['comparison_base', 'starting_ref']
  assert.deepEqual(choice.conflicts, conflicts)
  assert.equal(choice.expectedBranch, 'develop')
  assert.equal(choice.baseRef, 'origin/develop')
  assert.equal(choice.headRef, 'origin/develop')
  assert.equal(choice.baseSha, literalSha)
  assert.equal(choice.headSha, literalSha)
  assert.notEqual(choice.headSha, regular.headSha)

  const confirmation = { ...selection, baseChoiceDigest: choice.digest }
  const workspaceCount = app.store.list('workspaces').length
  await assert.rejects(app.command('task.create', confirmation), /Explain the base exception/)
  assert.equal(app.store.list('workspaces').length, workspaceCount)
  const note = 'Use the literal branch for this fixture'
  const task = await app.command('task.create', { ...confirmation, baseOverrideNote: note })
  assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), literalSha)
  const { task: inspected } = await app.command('task.inspect', { id: task.id })
  assert.equal(inspected.implementationBase.digest, choice.digest)
  assert.equal(inspected.implementationBase.note, note)

  const previewLocal = (revision, profile = input.profile) => app.command('task.base-preview', { ...input, profile, baseOrigin: 'local', revision })
  for (const revision of ['develop', 'refs/heads/develop', 'origin/develop', 'refs/remotes/origin/develop']) {
    const local = await previewLocal(revision)
    assert.deepEqual(local.conflicts, [], revision)
    assert.equal(local.headSha, developSha, revision)
  }
  git(repository, ['branch', 'origin/develop', literalSha])
  const literalRevisions = ['origin/develop', 'refs/heads/origin/develop']
  for (const revision of literalRevisions) {
    const literal = await previewLocal(revision)
    assert.deepEqual(literal.conflicts, conflicts, revision)
    assert.equal(literal.headSha, literalSha, revision)
  }

  const tracking = await previewLocal('refs/remotes/origin/develop')
  assert.deepEqual(tracking.conflicts, [])
  assert.equal(tracking.headSha, developSha)

  await app.command('project.save', { ...project, hotfixBaseBranch: 'origin/develop' })
  const createLocalHotfix = (revision, baseChoiceDigest, baseOverrideNote) => app.command('task.create', {
    ...input, profile: 'hotfix', baseOrigin: 'local', revision, baseChoiceDigest, baseOverrideNote,
  })
  for (const revision of literalRevisions) {
    const hotfix = await previewLocal(revision, 'hotfix')
    assert.deepEqual(hotfix.conflicts, [], revision)
    assert.equal(hotfix.expectedBranch, 'origin/develop')
    assert.deepEqual([hotfix.baseRef, hotfix.headRef], [revision, revision])
    assert.deepEqual([hotfix.baseSha, hotfix.headSha], [literalSha, literalSha])

    const created = await createLocalHotfix(revision, hotfix.digest)
    const { task: saved } = await app.command('task.inspect', { id: created.id })
    assert.equal(saved.baseBranch, 'origin/develop', revision)
    assert.equal(saved.implementationBase.baseRef, revision)
    assert.equal(saved.implementationBase.digest, hotfix.digest)
    assert.equal(git(saved.cwd, ['rev-parse', 'HEAD']), literalSha, revision)
  }
  const trackingRevision = 'refs/remotes/origin/develop'
  const hotfixTracking = await previewLocal(trackingRevision, 'hotfix')
  assert.deepEqual(hotfixTracking.conflicts, conflicts)
  assert.equal(hotfixTracking.headSha, developSha)
  const tracked = await createLocalHotfix(trackingRevision, hotfixTracking.digest, 'Use the tracking ref for this fixture')
  const { task: savedTracking } = await app.command('task.inspect', { id: tracked.id })
  assert.equal(savedTracking.baseBranch, 'develop')
  assert.equal(savedTracking.implementationBase.baseRef, trackingRevision)
  assert.equal(git(savedTracking.cwd, ['rev-parse', 'HEAD']), developSha)
})

test('local base confirmation rejects a different branch identity at the same commit', async t => {
  const { app, project, repository } = makeSut(t)
  await app.command('project.save', { ...project, hotfixBaseBranch: 'release/stable' })
  const sha = git(repository, ['rev-parse', 'develop'])
  git(repository, ['update-ref', 'refs/remotes/origin/develop', sha])
  const input = { projectId: project.id, profile: 'hotfix', baseOrigin: 'local', revision: 'origin/develop',
    goal: 'Confirm the local hotfix base', baseOverrideNote: 'Use the displayed local branch for this fixture' }

  const before = await app.command('task.base-preview', input)
  assert.equal(before.localBaseBranch, 'develop')
  git(repository, ['branch', 'origin/develop', sha])
  const current = await app.command('task.base-preview', input)
  assert.equal(current.localBaseBranch, 'origin/develop')
  for (const preview of [before, current]) {
    assert.deepEqual([preview.baseRef, preview.headRef], [input.revision, input.revision])
    assert.deepEqual([preview.baseSha, preview.headSha], [sha, sha])
    assert.deepEqual(preview.conflicts, ['comparison_base', 'starting_ref'])
  }
  assert.notEqual(current.digest, before.digest)

  const workspaceCount = app.store.list('workspaces').length
  await assert.rejects(app.command('task.create', { ...input, baseChoiceDigest: before.digest }), /Confirm the displayed base/)
  assert.equal(app.store.list('workspaces').length, workspaceCount)
  const created = await app.command('task.create', { ...input, baseChoiceDigest: current.digest })
  const { task } = await app.command('task.inspect', { id: created.id })
  assert.equal(task.baseBranch, current.localBaseBranch)
  assert.equal(task.implementationBase.localBaseBranch, current.localBaseBranch)
  assert.equal(task.implementationBase.digest, current.digest)
  assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), sha)
})

test('agent materialization confirms the base at each suggestion index', async t => {
  const { app, project, repository } = makeSut(t)
  git(repository, ['checkout', '-b', 'release'])
  writeFileSync(join(repository, 'file.txt'), 'release fixture')
  git(repository, ['commit', '-am', 'Release fixture'])
  git(repository, ['checkout', 'develop'])
  await app.command('project.save', { ...project, hotfixBaseBranch: 'release' })
  const suggestions = [
    { profile: 'feature', goal: 'Implement the regular change', predecessorIndexes: [] },
    { profile: 'hotfix', goal: 'Implement the release correction', predecessorIndexes: [0] },
  ]
  const id = 'confirmed-batch'
  app.store.put('conversations', { id, projectId: project.id, status: 'completed', result: { tasks: suggestions } })
  const choices = []
  const heads = []
  for (const [index, revision] of ['develop', 'release'].entries()) {
    const selection = { baseOrigin: 'local', revision }
    const preview = await app.command('task.base-preview', { projectId: project.id, ...suggestions[index], ...selection })
    heads.push(git(repository, ['rev-parse', revision]))
    assert.equal(preview.headSha, heads[index])
    choices.push({ ...selection, baseChoiceDigest: preview.digest })
  }
  assert.notEqual(heads[0], heads[1])
  const count = app.store.list('workspaces').length
  await assert.rejects(app.command('agent.materialize', { id, choices: [choices[1], choices[0]] }), /Confirm the displayed base/)
  assert.equal(app.store.list('workspaces').length, count)
  const batch = await app.command('agent.materialize', { id, choices })
  assert.equal(batch.createdTasks.length, 2)
  for (const [index, taskId] of batch.createdTasks.entries()) {
    const { task } = await app.command('task.inspect', { id: taskId })
    assert.equal(task.goal, suggestions[index].goal)
    assert.equal(task.implementationBase.digest, choices[index].baseChoiceDigest)
    assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), heads[index])
    assert.deepEqual(task.dependencies, index === 0 ? [] : [batch.createdTasks[0]])
  }
})

test('a failed remote prepare requires selecting and confirming a local revision', async t => {
  const sut = makeSut(t), { app, repository, project } = sut
  git(repository, ['remote', 'add', 'origin', join(sut.root, 'missing.git')])
  await assert.rejects(app.command('git.prepare', { projectId: project.id }))
  const input = { projectId: project.id, profile: 'feature', goal: 'Local fallback' }
  const before = app.store.list('workspaces').length
  const taskCount = app.store.list('tasks').length
  const workspace = app.projects.workspace.bind(app.projects)
  let allocations = 0
  app.projects.workspace = (...args) => { allocations++; return workspace(...args) }
  await assert.rejects(app.command('task.create', { ...input, baseOrigin: 'remote' }), /Prepare/)
  await assert.rejects(app.command('task.create', { ...input, createWorkspace: true }), /Prepare the remote Git base/)
  assert.equal(allocations, 0)
  assert.equal(app.store.list('workspaces').length, before)
  assert.equal(app.store.list('tasks').length, taskCount)
  const local = { ...input, baseOrigin: 'local', revision: 'develop' }
  const choice = await app.command('task.base-preview', local)
  const task = await app.command('task.create', { ...local, baseChoiceDigest: choice.digest })
  assert.equal(task.implementationBase.origin, 'local')
  assert.equal(task.baseSha, choice.headSha)
  const legacy = await app.command('task.create', { ...input, createWorkspace: true, revision: 'develop' })
  assert.equal(legacy.baseSha, choice.headSha)
  assert.equal(allocations, 2)
})

test('commit plan requires exact reviewed files, hook authorization and explicit publication',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const review = reviewWithPendingSuite(task.baseline)
  const sharedReason = 'Confirm release behavior in CI'
  review.result.reviewAssessment.gates = ['tests','contracts'].map(name=>({
    name,status:'pending',reason:sharedReason,evidence:[],
  }))
  const legacy = (id,validationItemId,category,status='passed') => ({
    id,digest:task.baseline,validationItemId,coversItem:true,category,status,
    reference:'ci/'+id,at:'2026-01-01',actor:'local_operator',
  })
  const oldId = text => digest(['review-condition',task.baseline,text])
  const history = [
    legacy('legacy-full-suite',oldId('Full suite pending'),'manual'),
    legacy('legacy-shared-reason',oldId(sharedReason),'manual'),
    legacy('legacy-eslint','eslint','lint','pending'),
  ]
  sut.app.store.put('tasks',{...task,lintBeforeReview:false,results:[review],validationEvidence:history})
  const configureIntegration = name => sut.app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration:{command:process.execPath,args:[name,'{paths}']},
  }})
  await configureIntegration('delivered-integration')
  await sut.app.command('task.validation-check',{id:task.id})
  sut.app.workflows.focusedTestRunner = async()=>({exitCode:0,durationMs:1})
  const testInput = {id:task.id,mode:'integration',confirmDependenciesReady:true,runTriage:false}
  const testPreview = await sut.app.command('task.tests.preview',testInput)
  const attempt = await sut.app.command('task.tests.run',{...testInput,digest:testPreview.digest})
  const before = await sut.app.command('task.inspect',{id:task.id})
  const integration = view => view.mergeValidation.checks.find(item=>item.id==='integration')
  assert.equal(integration(before).status,'passed')
  assert.equal(integration(before).recipeDigest,attempt.recipeDigest)
  const check = (view,id) => view.mergeValidation.checks.find(item=>item.id===id)
  const conditionFor = gate => before.reviewStatus.conditions.find(item=>item.sources.some(source=>source.gate===gate))
  const tests = conditionFor('tests')
  const contracts = conditionFor('contracts')
  assert.notEqual(tests.id,contracts.id)
  assert.equal(check(before,tests.id).status,'pending')
  assert.equal(check(before,contracts.id).status,'pending')
  assert.equal(check(before,history[0].validationItemId).status,'passed')
  assert.equal(check(before,history[1].validationItemId),undefined)
  assert.equal(check(before,'eslint').status,'not_applicable')

  const cli = await fixtureCli(t,sut)
  const evidence = {id:task.id,digest:task.baseline,validationItemId:tests.id,coversItem:true,
    category:'manual',status:'passed',reference:'ci/fixture-release-tests'}
  await assert.rejects(cli('task.evidence',{...evidence,validationItemId:history[1].validationItemId}),/Select a validation item/)
  await cli('task.evidence',evidence)
  const open = await cli('task.report',{id:task.id})
  assert.equal(check(open,tests.id).status,'passed')
  assert.equal(check(open,contracts.id).status,'pending')
  assert.equal(open.mergeValidation.pendingCount,before.mergeValidation.pendingCount-1)
  assert.equal(open.reviewReport.digest,before.reviewReport.digest)
  assert.deepEqual(open.validationEvidence.slice(0,history.length),history)

  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'Update fixture',paths:['file.txt']}]})
  await assert.rejects(sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Yes'}),/hook/)
  const committed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve exact commit and fixture hooks',hooksAuthorized:true})
  assert.equal(committed.status,'completed');assert.equal(committed.completed.length,1)
  const closed = sut.app.store.get('tasks',task.id)
  assert.equal(closed.organization.state,'closed')
  assert.equal(closed.organization.deliveryId,plan.id)
  assert.equal(closed.status,'ready_for_manual_review')
  assert.notEqual(closed.baseline,task.baseline)
  const inspected = await sut.app.command('task.inspect',{id:task.id})
  const reported = await sut.app.command('task.report',{id:task.id})
  assert.equal(inspected.task.baseline,closed.baseline)
  assert.equal(reported.baseline,closed.baseline)
  await configureIntegration('replacement-integration')
  const inspectedAfterChange = await sut.app.command('task.inspect',{id:task.id})
  const reportedAfterChange = await sut.app.command('task.report',{id:task.id})
  for (const view of [inspected,reported,inspectedAfterChange,reportedAfterChange]) {
    assert.deepEqual(integration(view),integration(before))
    assert.deepEqual(view.reviewStatus,before.reviewStatus)
    assert.equal(view.reviewReport.digest,before.reviewReport.digest)
    assert.equal(view.mergeValidation.baseline,task.baseline)
    const checked = check(view,tests.id)
    assert.equal(checked.status,'passed')
    assert.equal(checked.evidence.reference,evidence.reference)
    assert.equal(check(view,contracts.id).status,'pending')
    assert.equal(check(view,history[0].validationItemId).evidence.reference,history[0].reference)
    assert.equal(check(view,history[1].validationItemId),undefined)
    assert.equal(check(view,'eslint').status,'not_applicable')
    assert.deepEqual((view.task?.validationEvidence || view.validationEvidence).slice(0,history.length),history)
  }
  const historicalAttempt = await sut.app.command('task.test-report',{
    ...testInput,baseline:task.baseline,attemptReportId:attempt.attemptReportId,
  })
  assert.equal(historicalAttempt.recipeDigest,attempt.recipeDigest)
  assert.equal(historicalAttempt.status,'passed')
  await assert.rejects(sut.app.command('task.merge-validation-preview',{id:task.id}),/Reabra|open activity/)
  await assert.rejects(sut.app.command('task.evidence',evidence),/Reabra/)
  const replay=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Same approval',hooksAuthorized:true})
  assert.deepEqual(replay.completed,committed.completed)
  assert.equal(sut.app.store.events(task.id).filter(event=>event.type==='commits_created').length,1)
  assert.equal(readFileSync(join(sut.repository,'file.txt'),'utf8'),'before')
  const remote=join(sut.root,'delivery.git');execFileSync('git',['init','--bare',remote],{stdio:'ignore'})
  const publication=await sut.app.command('git.publish-plan',{deliveryId:plan.id,remote,branch:'review/fixture'})
  assert.throws(()=>git(remote,['rev-parse','refs/heads/review/fixture']))
  await assert.rejects(sut.app.command('git.publish',{id:publication.id,digest:'stale',note:'Send'}),/exact remote/)
  sut.app.store.put('publications',{...publication,branch:'changed'})
  await assert.rejects(sut.app.command('git.publish',{id:publication.id,digest:publication.digest,note:'Previous approval'}),/exact remote/)
  sut.app.store.put('publications',publication)
  await sut.app.command('git.publish',{id:publication.id,digest:publication.digest,note:'Authorize fixture remote'})
  assert.equal(git(remote,['rev-parse','refs/heads/review/fixture']),publication.head)
})

test('commit receipts keep the recipes in effect at delivery and reopening requires a reviewed baseline',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  app.store.put('tasks',{...task,results:[reviewWithPendingSuite(task.baseline)]})
  const configure = attempt => app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:process.execPath,args:[attempt + '-isolated','{paths}']},
    integration:{command:process.execPath,args:[attempt + '-integration','{paths}']},
    typecheck:{command:'node',args:[attempt + '-types.mjs']},
    openapi:{command:'node',args:[attempt + '-contract.mjs']},
  }})
  const inspect = () => app.command('task.inspect',{id:task.id})
  const check = (view,mode) => view.mergeValidation.checks.find(item=>item.id===mode)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  await configure('original')
  await app.command('task.validation-check',{id:task.id})
  const testInput = {id:task.id,mode:'integration',confirmDependenciesReady:true,runTriage:false}
  const testPreview = await app.command('task.tests.preview',testInput)
  let runs = 0
  app.workflows.focusedTestRunner = async()=>{
    runs++
    return {exitCode:0,durationMs:1}
  }
  const attempt = await app.command('task.tests.run',{...testInput,digest:testPreview.digest})
  const recipeDigest = check(await inspect(),'isolated').recipeDigest
  await app.command('task.evidence',{id:task.id,digest:task.baseline,validationItemId:'isolated',
    coversItem:true,category:'unit',status:'passed',reference:'ci/original-isolated',recipeDigest})
  const original = await inspect()
  assert.equal(check(original,'isolated').status,'passed')
  assert.equal(check(original,'integration').status,'passed')

  const plan = await app.command('git.plan',{taskId:task.id,groups:[{message:'Update fixture',paths:['file.txt']}]})
  await configure('replacement')
  const preview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks.map(item=>item.id),['isolated','integration'])
  const beforeClose = await inspect()
  const delivered = await app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve fixture hooks',hooksAuthorized:true})
  assert.equal(delivered.status,'completed')
  const closed = await inspect()
  assert.notEqual(closed.task.baseline,task.baseline)
  assert.equal(closed.mergeValidation.baseline,task.baseline)
  assert.deepEqual(closed.reviewStatus,original.reviewStatus)

  await configure('original')
  for (const view of [closed,await inspect(),await app.command('task.report',{id:task.id})]) {
    for (const mode of ['isolated','integration','typecheck','openapi']) {
      assert.equal(check(view,mode).status,'pending')
      assert.equal(check(view,mode).recipeDigest,check(beforeClose,mode).recipeDigest)
      assert.equal(check(view,mode).scope,check(beforeClose,mode).scope)
      assert.notEqual(check(view,mode).recipeDigest,check(original,mode).recipeDigest)
    }
  }
  const oldReport = await app.command('task.test-report',{...testInput,baseline:task.baseline,attemptReportId:attempt.attemptReportId})
  assert.equal(oldReport.status,'passed')
  assert.equal(oldReport.recipeDigest,check(original,'integration').recipeDigest)
  assert.equal(closed.task.validationEvidence.at(-1).recipeDigest,recipeDigest)

  // Older receipts still expose the review and attempts when the closing recipe is unknown.
  const {testRecipesAtDelivery: _unrecorded, ...legacyReceipt} = delivered
  app.store.put('deliveries',legacyReceipt)
  const legacy = await inspect()
  assert.deepEqual(legacy.reviewStatus,original.reviewStatus)
  assert.equal(check(legacy,'integration').status,'unknown')
  assert.equal(check(legacy,'isolated').status,'unknown')
  assert.equal(check(legacy,'typecheck'),undefined)
  assert.equal(check(legacy,'openapi'),undefined)

  app.store.put('deliveries',delivered)
  const reopened = await app.command('task.organize',{id:task.id,action:'reopen',note:'Inspect the committed workspace'})
  assert.equal(reopened.baseline,workspaceDigest(task.cwd))
  assert.equal(reopened.organization.deliveryId,undefined)
  for (const view of [await inspect(),await app.command('task.report',{id:task.id})]) {
    assert.deepEqual(view.reviewStatus,original.reviewStatus)
    assert.deepEqual(view.mergeValidation,closed.mergeValidation)
    assert.equal(view.reviewReport.digest,original.reviewReport.digest)
  }
  const overview = await app.command('overview',{view:'dashboard'})
  assert.deepEqual(overview.tasks.find(item=>item.id===task.id).handoff.mergeValidation,closed.mergeValidation)
  const approval = {id:task.id,digest:preview.digest,note:'Retry validation',confirmDependenciesReady:true}
  const postCommitEvidence = {id:task.id,digest:reopened.baseline,validationItemId:'integration',coversItem:true,
    category:'integration',status:'passed',reference:'ci/post-commit',recipeDigest:check(original,'integration').recipeDigest}
  const evidenceEvents = () => app.store.events(task.id).filter(item=>item.type==='validation_evidence_recorded')
  const beforeRejectedEvidence = evidenceEvents()
  await assert.rejects(app.command('task.evidence',postCommitEvidence),/create a continuation/i)
  await assert.rejects(app.command('task.merge-validation-preview',{id:task.id}),/create a continuation/i)
  await assert.rejects(app.command('task.merge-validation-run',approval),/create a continuation/i)
  app.store.put('tasks',{...reopened,results:[]})
  await assert.rejects(app.command('task.merge-validation-preview',{id:task.id}),/create a continuation/i)
  await assert.rejects(app.command('task.evidence',postCommitEvidence),/create a continuation/i)
  assert.deepEqual(evidenceEvents(),beforeRejectedEvidence)
  assert.deepEqual(app.store.get('tasks',task.id).validationEvidence,reopened.validationEvidence)
  assert.equal(app.store.get('tasks',task.id).mergeValidationApproval,undefined)
  assert.equal(app.store.events(task.id).some(item=>item.type==='merge_validation_approved'),false)
  assert.equal(runs,1)
  assert.equal(sut.calls.length,0)
})

test('failed hook cannot be bypassed and retry uses the displayed new digest',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const hook=join(sut.repository,'.git/hooks/pre-commit');writeFileSync(hook,'#!/bin/sh\nexit 1\n');chmodSync(hook,0o755)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'Change',paths:['file.txt']}]})
  const failed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve fixture hooks',hooksAuthorized:true})
  assert.equal(failed.status,'failed');assert.notEqual(failed.digest,plan.digest)
  assert.notEqual(sut.app.store.get('tasks',task.id).organization?.state,'closed')
  await assert.rejects(sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Retry',hooksAuthorized:true}),/exact commit/)
  assert.equal(git(sut.workspace.path,['rev-parse','HEAD']),plan.head)
})

test('question research uses frozen instructions and source resolution rejects evidence drift',async t=>{
  const sut=makeSut(t,[result()]);const task=paused(sut,'awaiting_answers');task.questions=['What does file.txt contain?'];checkpointQuestions(task,task.questions);sut.app.store.put('tasks',task)
  const question=task.questionCheckpoints[0]
  const researched=await sut.app.command('question.research',{taskId:task.id,questionId:question.id})
  assert.equal(researched.research[0].evidence[0].path,'file.txt')
  assert.match(sut.calls[0].prompt,/FROZEN INSTRUCTIONS/)
  writeFileSync(join(task.cwd,'file.txt'),'changed')
  await assert.rejects(sut.app.command('question.resolve',{taskId:task.id,questionId:question.id,kind:'source_fact',note:'Verified'}),/workspace changed/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  const resolved=await sut.app.command('question.resolve',{taskId:task.id,questionId:question.id,kind:'source_fact',note:'The source contains before'})
  assert.equal(resolved.status,'draft');assert.equal(resolved.questionCheckpoints[0].status,'resolved')
})

test('rejected question research bills each call and leaves source resolution open', async t => {
  const sut = makeSut(t)
  const { app } = sut
  const task = paused(sut, 'awaiting_answers')
  task.questions = ['What does file.txt contain?']
  checkpointQuestions(task, task.questions)
  app.store.put('tasks', task)
  const { id: questionId } = task.questionCheckpoints[0]
  const input = { taskId: task.id, questionId }
  const inspect = () => app.command('task.inspect', { id: task.id })
  const usage = { input_tokens: 10, cached_input_tokens: 6, output_tokens: 3 }
  const failures = []
  for (const [mode, error] of [['executor', /Fixture research failed/], ['boundary', /Path escapes its owner/],
    ['cancel', /research interrupted/], ['baseline', /evidence changed/]]) {
    app.workflows.model.run = async ({ onEvent, signal }) => {
      onEvent({ type: 'usage', usage: { input_tokens: 2, output_tokens: 1 } })
      onEvent({ type: 'usage', usage })
      if (mode === 'executor') throw new Error('Fixture research failed')
      if (mode === 'cancel') await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
      if (mode === 'baseline') writeFileSync(join(task.cwd, 'file.txt'), 'changed during research')
      return { result: result(mode === 'boundary' ? { paths: ['../outside.txt'] } : {}), usage: null }
    }
    const rejected = assert.rejects(app.command('question.research', input), error)
    if (mode === 'cancel') assert.equal((await app.command('question.cancel', { taskId: task.id })).status, 'stopping')
    await rejected
    if (mode === 'baseline') writeFileSync(join(task.cwd, 'file.txt'), 'before')

    const view = await inspect()
    const [question] = view.checkpoints
    assert.equal(question.status, 'open')
    assert.deepEqual(question.research, [])
    assert.equal(question.researchFailures.length, failures.length + 1)
    const receipt = question.researchFailures.at(-1)
    assert.deepEqual(receipt.usage, usage)
    assert.equal(receipt.requestedRuntime.stage, 'answer')
    assert.equal(receipt.baseline, task.baseline)
    failures.push(receipt.id)
    assert.equal(view.task.tokens, failures.length * 13)
    assert.equal(view.task.currentResearch, null)
    assert.equal(view.usage.cached, failures.length * 6)
    assert.equal(view.usage.unattributed, 0)
    const report = await app.command('task.report', { id: task.id })
    assert.deepEqual(report.usage, view.usage)
    assert.equal(report.tokens, view.task.tokens)
  }
  assert.equal(new Set(failures).size, failures.length)
  await assert.rejects(app.command('question.resolve', { ...input, kind: 'source_fact', note: 'Verify the source' }), /Source evidence is missing/)
  await assert.rejects(app.command('question.reuse', { ...input, sourceTaskId: task.id, sourceQuestionId: questionId }), /QnA reuse requires/)

  app.workflows.model.run = async ({ onEvent }) => {
    onEvent({ type: 'usage', usage })
    return { result: result(), usage }
  }
  const accepted = await app.command('question.research', input)
  assert.equal(accepted.research.length, 1)
  assert.deepEqual(accepted.research[0].usage, usage)
  assert.equal(accepted.researchFailures.length, failures.length)
  const view = await inspect()
  assert.equal(view.task.tokens, (failures.length + 1) * 13)
  assert.equal(view.usage.total, view.task.tokens)
  assert.equal(view.usage.cached, (failures.length + 1) * 6)
})

for (const effect of ['future_debt', 'before_merge']) {
  test('question resolves its selected review cause with effect ' + effect, async t => {
    const sut = makeSut(t)
    const task = paused(sut, 'awaiting_answers')
    task.stage = 'quality'
    task.questions = ['When should we repair this?']
    checkpointQuestions(task, task.questions)
    task.results.push({stage: task.stage, baseline: task.baseline, result: result({
      questions: task.questions, findings: [
        {id:'one', rootCauseKey:'producer'}, {id:'two', rootCauseKey:'producer'},
        {id:'other', rootCauseKey:'unrelated'},
      ],
    })})
    sut.app.store.put('tasks', task)
    const input = {taskId:task.id, questionId:task.questionCheckpoints[0].id,
      kind:'operator_decision', note:'Explicit delivery decision'}
    await assert.rejects(sut.app.command('question.resolve', {...input,
      findingDecision:{findingId:'stale', effect}}), /current finding/)
    const resolved = await sut.app.command('question.resolve', {...input,
      findingDecision:{findingId:'one', effect}})
    const decision = resolved.findingDecisions.at(-1)
    assert.equal(decision.effect, effect)
    assert.deepEqual(decision.ids, ['one','two'])
    assert.deepEqual(resolved.questionCheckpoints[0].resolution.findingDecision, decision)
    assert.equal(resolved.answers.length, 1)
    await assert.rejects(sut.app.command('question.resolve', input), /open question/)
  })
}

test('plan revision invalidates the old approval and selected findings leave other blockers pending',async t=>{
  const sut=makeSut(t);let task=paused(sut,'awaiting_plan_approval')
  const revised=await sut.app.command('task.revise-plan',{taskId:task.id,digest:'plan',note:'Revise explicit contract'})
  assert.equal(revised.plan,null);assert.equal(revised.stage,'plan')
  task=paused(sut,'awaiting_findings_decision');const review=result({findings:[{title:'One',evidence:['file.txt'],severity:'required',recommendation:'Fix one'},{title:'Two',evidence:['file.txt:2'],severity:'required',recommendation:'Fix two'}]});identifyFindings(task,review);task.results.push({stage:'quality',result:review});sut.app.store.put('tasks',task)
  const triaged=await sut.app.command('findings.select',{taskId:task.id,ids:[review.findings[0].id],decision:'false_positive',note:'Evidence disproves first only'})
  assert.equal(triaged.status,'awaiting_findings_decision');assert.equal(triaged.findingDecisions.length,1)
})

test('artifact import preserves provenance and cannot write before exact approval',async t=>{
  const sut=makeSut(t);const task=paused(sut,'draft'),source=join(sut.root,'generated.sql');writeFileSync(source,'CREATE TABLE fixture (id INT);')
  const pending=await sut.app.command('artifact.import',{taskId:task.id,path:'migration.sql',source,provenance:'Generated by fixture operator',reference:'ci/fixture'})
  assert.throws(()=>readFileSync(join(task.cwd,'migration.sql')),/ENOENT/)
  await assert.rejects(sut.app.command('artifact.approve',{id:pending.artifact.id,digest:pending.artifact.digest,proposalDigest:'stale',note:'Approve'}),/changed/)
  const applied=await sut.app.command('artifact.approve',{id:pending.artifact.id,digest:pending.artifact.digest,proposalDigest:pending.proposal.digest,note:'Approve generated artifact'})
  assert.equal(readFileSync(join(task.cwd,'migration.sql'),'utf8'),'CREATE TABLE fixture (id INT);')
  assert.equal(applied.stage,'documentation-check');assert.equal(applied.externalArtifacts[0].sourceDigest,digest('CREATE TABLE fixture (id INT);'))
})

test('merge-only recipes neither block implementation nor run automatically before review',async t=>{
  for (const missing of ['typecheck','openapi']) {
    await t.test(missing + ' unavailable',async t=>{
      const impact = {status:'not_applicable',reason:'Private fixture change',paths:[],targets:[],evidence:['file.txt']}
      const documentation = {openApi:impact,other:impact}
      const proposal = {title:'Update fixture',reason:'Exercise the approved change',changes:[{path:'file.txt',content:'after'}]}
      const sut = makeSut(t,[result({documentation}),result({proposals:[proposal]}),
        result({documentation}),result(),result()])
      const {app,project,workspace} = sut
      const available = missing === 'typecheck' ? 'openapi' : 'typecheck'
      const recipes = {
        isolated:{command:'node',args:['unit.mjs','{paths}']},
        integration:{command:process.execPath,args:['integration.mjs']},
        [available]:{command:'node',args:[available + '.mjs']},
        [missing]:{command:'./missing-fixture-validator',args:[]},
      }
      await app.command('project.test-recipes',{id:project.id,recipes})
      const runs = []
      app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
      app.workflows.focusedTestRunner = async(cwd,command,args)=>{
        runs.push({cwd,command,args})
        return {exitCode:0,durationMs:1,stdout:'',stderr:''}
      }
      const task = await app.command('task.create',{projectId:project.id,workspaceId:workspace.id,
        profile:'feature',goal:'Verify automatic validation boundaries'})
      const id = task.id
      assert.equal(task.testBeforeReview,true)
      const readiness = await app.command('task.validation-check',{id})
      assert.equal(readiness.checks[available].status,'ready')
      assert.equal(readiness.checks[missing].status,'missing_binary')
      assert.deepEqual(runs,[])
      await app.command('task.start',{id})
      await idle(sut)
      const planned = app.store.get('tasks',id)
      assert.equal(planned.status,'awaiting_plan_approval',planned.error)
      await app.command('task.approve-plan',{id,digest:planned.plan.digest,note:'Approve fixture scope',
        selectedStages:['documentation-check','quality','review']})
      await idle(sut)
      const pending = app.store.get('tasks',id)
      assert.equal(pending.status,'awaiting_changes_approval',pending.error)
      assert.equal(pending.workspaceValidation.checks[missing].status,'missing_binary')
      assert.deepEqual(runs,[])
      const change = app.store.get('proposals',pending.proposalIds[0])
      await app.command('proposal.decide',{id:change.id,decision:'approve',digest:change.digest,note:'Approve fixture change'})
      await idle(sut)
      const done = app.store.get('tasks',id)
      assert.equal(done.status,'ready_for_manual_review',done.error)
      assert.deepEqual(done.results.map(item=>item.stage),['plan','execute','documentation-check','quality','review'])
      assert.equal(done.workspaceValidation.checks[available].status,'ready')
      assert.equal(done.workspaceValidation.checks[missing].status,'missing_binary')
      assert.equal(done.testEvidence.mode,'isolated')
      assert.equal(done.testEvidence.status,'passed')
      assert.deepEqual(runs,[{cwd:workspace.path,command:'node',args:['unit.mjs','file.txt']}])
      const reports = app.store.list('test-reports').filter(item=>item.taskId===id)
      assert.ok(reports.length > 0)
      assert.ok(reports.every(item=>item.mode==='isolated'))
      assert.equal(app.store.events(id).some(item=>item.type==='workspace_validation_blocked' || item.type==='merge_validation_approved'),false)
    })
  }
})

test('explicit project checks share CLI authorization and keep local and external evidence independent',async t=>{
  const sut = makeSut(t), {app} = sut
  const task = paused(sut), id = task.id
  const recipes = {
    typecheck:{command:'node',args:['check types.mjs','literal value'],prerequisites:'Fixture inputs',timeoutMs:5000},
    openapi:{command:'node',args:['verify.mjs']},
  }
  const sharedUrlLines = [
    JSON.stringify({url:'https://example.invalid/spec?token="synthetic-first synthetic-last"&format=json',detail:'visible'}),
    JSON.stringify({url:'https://example.invalid/spec#auth="synthetic-start \\"synthetic-inner\\" synthetic-end"&view=full',password:'synthetic-adjacent synthetic-tail',detail:'visible'}),
    JSON.stringify({url:'https://example.invalid/spec?key="synthetic-cut synthetic-tail;synthetic-end#synthetic-fragment',detail:'visible'}),
    'https://example.invalid/spec?token=\\"synthetic-truncated synthetic-remainder',
    'url=https://example.invalid/spec?token=synthetic-url,password="synthetic-first synthetic-last",detail=visible',
    "url=https://example.invalid/spec#auth=synthetic-head,synthetic-middle;synthetic-tail;clientSecret='synthetic-start, synthetic-end',detail=visible",
    String.raw`url=https://example.invalid/spec?token=\"synthetic-first synthetic-last\",password="synthetic-next synthetic-tail",detail=visible`,
    String.raw`url=https://example.invalid/spec#auth=\"synthetic-head synthetic-end\";clientSecret=\"synthetic-second synthetic-rest\",password="synthetic-third synthetic-tail";apiKey='synthetic-fourth synthetic-final',detail=visible`,
    String.raw`url=https://example.invalid/spec?key=\"synthetic-prefix synthetic-end\",synthetic-suffix;synthetic-rest#synthetic-fragment&format=json`,
    String.raw`url=https://example.invalid/spec?token=\"synthetic-cut synthetic-rest,password="synthetic-next synthetic-tail",synthetic-remainder`,
  ]
  const generatedStart = sharedUrlLines.length
  const urlPrefix = 'url=https://x.test/?token='
  const hiddenUrl = urlPrefix + '[redacted]'
  const quotes = ["'",'"',"\\'",'\\"']
  const urlCases = []
  for (const separator of ['&','?', '#',',',';',':','=']) {
    for (const assignment of [' = ', ' : ']) {
      const field = separator + 'password' + assignment
      const input = urlPrefix + 'synthetic-first' + field + '"synthetic-next synthetic-tail"'
      const parameter = /[?&#]/.test(separator) && assignment === ' = '
      const structured = /[,;]/.test(separator)
      const expected = parameter ? field + '[redacted]' : structured ? field + '"[redacted]"' : ''
      urlCases.push([input,hiddenUrl + expected])
    }
  }
  urlCases.push(
    [urlPrefix + 'synthetic-first&password\t=\t"synthetic-next synthetic-tail"&format=json',
      hiddenUrl + '&password\t=\t[redacted]&format=json'],
    [urlPrefix + 'synthetic-first#auth : "synthetic-next&format=json synthetic-tail"',hiddenUrl],
    [urlPrefix + 'synthetic-first;password = synthetic-next synthetic-tail',hiddenUrl],
    [urlPrefix + 'synthetic-first--password synthetic-next synthetic-tail',hiddenUrl],
  )
  for (const assignment of ['=\u00a0','\u00a0=','\u2003=\u2003','\t\u202f=\u3000\t']) {
    const field = '&password' + assignment
    urlCases.push([
      urlPrefix + 'synthetic-first' + field + '"synthetic-next synthetic-tail"&format=json',
      hiddenUrl + field + '[redacted]&format=json',
    ])
  }
  urlCases.push(
    [urlPrefix + '\u00a0synthetic-first&format=json',urlPrefix + '\u00a0[redacted]&format=json'],
    [urlPrefix + "'synthetic-cut password:\u2003'synthetic-next&format=json synthetic-tail'",hiddenUrl],
  )
  for (const opening of quotes) {
    const incompatible = opening.endsWith("'") ? '"' : "'"
    for (const separator of [' password: ', ' password= ', ' password:', ' password=', ' --password ', ' --api-key\t']) {
      const prefix = urlPrefix + opening + 'synthetic-cut' + separator + opening
      urlCases.push(
        [prefix + 'synthetic-next&format=json synthetic-tail' + opening,hiddenUrl],
        [prefix + '&format=json synthetic-tail' + opening,hiddenUrl],
      )
    }
    urlCases.push(
      [urlPrefix + opening + 'synthetic-cut' + opening + 'synthetic-rest&format=json synthetic-tail',hiddenUrl],
      [urlPrefix + opening + 'synthetic-cut' + opening + ',synthetic-rest synthetic-tail&format=json',hiddenUrl],
      [urlPrefix + opening + 'synthetic-first' + opening + ',synthetic-rest;synthetic-end#synthetic-fragment&format=json',hiddenUrl + '&format=json'],
    )
    for (const adjacent of quotes) {
      const password = `,password=${adjacent}synthetic-next synthetic-tail${adjacent}`
      const suffix = password + ",apiKey='synthetic-final',detail=visible"
      const redactedPassword = adjacent.length === 1 ? `${adjacent}[redacted]${adjacent}` : '[redacted]'
      urlCases.push(
        [urlPrefix + opening + 'synthetic-cut' + password + ',detail=visible',hiddenUrl],
        [urlPrefix + opening + 'synthetic-cut' + incompatible + 'synthetic-rest' + suffix,hiddenUrl],
        [urlPrefix + opening + 'synthetic-first synthetic-last' + opening + suffix,
          hiddenUrl + `,password=${redactedPassword},apiKey='[redacted]',detail=visible`],
      )
    }
    urlCases.push(
      [urlPrefix + opening + 'synthetic-cut synthetic-tail',hiddenUrl],
      [urlPrefix + 'synthetic-prefix' + opening + 'synthetic-rest synthetic-tail',hiddenUrl],
      [urlPrefix + opening + 'synthetic-first' + opening + opening + 'synthetic-rest synthetic-tail',hiddenUrl],
      [urlPrefix + opening + 'synthetic-first synthetic-last' + opening + '&format=json',hiddenUrl + '&format=json'],
    )
  }
  for (const opening of ["'",'"']) {
    const url = 'https://example.invalid/spec?token='
    urlCases.push([
      JSON.stringify({url:url + opening + 'synthetic-cut',password:'synthetic-next synthetic-tail',detail:'visible'}),
      JSON.stringify({url:url + '[redacted]',password:'[redacted]',detail:'visible'}),
    ])
  }
  for (const quote of ["'",'"']) {
    for (const separator of [',',';']) {
      const field = separator + 'password=' + quote
      const next = separator + 'apiKey=' + quote
      urlCases.push([
        urlPrefix + 'synthetic-first' + field + 'synthetic-cut' + next + 'synthetic-next synthetic-tail' + quote + ',detail=visible',
        hiddenUrl + field + '[redacted]' + quote,
      ])
    }
  }
  // The shared fixture joins rows with LF. A trailing CR produces CRLF.
  for (const [ending,assignment,diagnostic] of [
    ['', '&password =', 'public-diagnostic-lf'],
    ['\r', '&password\t=\t', 'public-diagnostic-crlf'],
    ['', '&password\u00a0=\u00a0', 'public-diagnostic-nbsp-lf'],
    ['\r', '&password\u2003=\u00a0', 'public-diagnostic-unicode-crlf'],
  ]) {
    urlCases.push(
      [urlPrefix + 'synthetic-first' + assignment + ending,hiddenUrl + assignment + '[redacted]' + ending],
      [diagnostic,diagnostic],
    )
  }
  for (const separator of [',',';']) {
    for (const ending of ['','\r']) {
      const diagnostic = '"public diagnostic"'
      urlCases.push(
        [urlPrefix + 'synthetic-first' + separator + 'password=' + ending,hiddenUrl + ending],
        [diagnostic,diagnostic],
      )
    }
  }
  for (const ending of ['\r','\u2028','\u2029']) {
    const diagnostic = ending + 'public diagnostic after empty parameter'
    urlCases.push([urlPrefix + '\u00a0' + diagnostic,urlPrefix + '\u00a0[redacted]' + diagnostic])
  }
  urlCases.push(['public line after URL cases','public line after URL cases'])
  sharedUrlLines.push(...urlCases.map(([input])=>input))
  const multilineStart = sharedUrlLines.length
  const jsonSeparators = ['\n','\r\n'].flatMap(ending=>[ending + ':', ':' + ending, ending + ':' + ending])
  const multilineJson = jsonSeparators.map(separator=>
    `{"url":"https://example.invalid/spec?token=synthetic-first","password"${separator}"synthetic-next synthetic-tail","detail":"visible"}`)
  const escapedKeyCases = ['\n','\r\n'].map(ending=>
    String.raw`{"url":"https://example.invalid/spec?token=synthetic-first","password":${ending}"synthetic-next:synthetic-tail","detail \"public\"":"visible"}`)
  multilineJson.push(...escapedKeyCases)
  sharedUrlLines.push(...('[' + multilineJson.join(',') + ']').split('\n'))
  const serializedUrls = sharedUrlLines.join('\n') + '\n'
  assert.ok(serializedUrls.length < 20000)
  const configure = values => app.command('project.test-recipes',{id:task.projectId,recipes:values})
  await configure(recipes)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const execution = []
  app.workflows.focusedTestRunner = async(cwd,command,args,timeout)=>{
    execution.push({cwd,command,args,timeout})
    return args[0] === 'verify.mjs' ? {exitCode:2,durationMs:2,
      stdout:serializedUrls + JSON.stringify({password:'synthetic-first "synthetic-middle", synthetic-last',detail:'visible'}) +
        "\nhttps://example.invalid/spec?token='synthetic-prefix',synthetic-suffix;synthetic-end#synthetic-fragment&format=json" +
        '\n' + JSON.stringify({url:'https://example.invalid/spec?token=synthetic-url',password:'synthetic-adjacent synthetic-last',detail:'visible'}) +
        '\n--token synthetic-plain --api-key "synthetic-one, synthetic-two" --format json' +
        '\n--api-key=synthetic-left,synthetic-right --format text' +
        '\nhttps://example.invalid/spec?token=synthetic-query,synthetic-comma;synthetic-semicolon#synthetic-fragment&format=json' +
        '\nhttps://example.invalid/spec?format=text&key=synthetic-key,synthetic-key-tail;synthetic-key-end' +
        '\nhttps://example.invalid/spec?token="synthetic-quoted \\"synthetic-escaped",synthetic-suffix&format=json' +
        '\n' + JSON.stringify({url:'https://example.invalid/spec?token=',password:'synthetic-empty-adjacent',detail:'visible'}) +
        '\nhttps://example.invalid/spec?token="synthetic-cut,synthetic-tail;synthetic-end#synthetic-fragment',
      stderr:serializedUrls + "uncertain failure token=synthetic-value secret='synthetic-start, synthetic-end' detail=visible\n" +
        "--password\t'synthetic-with spaces' --clientSecret synthetic-client detail=visible\n" +
        '--password synthetic-first,synthetic-last --format json\n' +
        'password=synthetic-field,detail=visible\n' +
        "https://example.invalid/spec?view=full&key='synthetic-key',synthetic-rest;synthetic-final#synthetic-anchor&format=yaml\n" +
        JSON.stringify({url:"https://example.invalid/spec#auth='synthetic-auth',synthetic-tail;synthetic-end#synthetic-fragment",password:'synthetic-next synthetic-final',detail:'visible'}) + '\n' +
        'https://example.invalid/spec?view=full&access_token=synthetic-access;synthetic-part,synthetic-tail#synthetic-anchor&format=yaml\n' +
        'https://example.invalid/spec#auth=synthetic-auth,synthetic-auth-tail;synthetic-auth-end detail=visible\n' +
        'https://example.invalid/spec?view=full&key="synthetic-cut, synthetic-tail;synthetic-end#synthetic-fragment\n' +
        'https://example.invalid/spec#auth="synthetic-start\\"synthetic-escaped synthetic-rest\n' +
        'https://example.invalid/spec?token=\'synthetic-single, synthetic-single-tail\n' +
        'credential="synthetic-cut, synthetic-tail'}
      : {exitCode:0,durationMs:1,stdout:'private fixture output'}
  }
  const readiness = await app.command('task.validation-check',{id})
  assert.equal(readiness.checks.typecheck.status,'ready')
  assert.equal(readiness.checks.openapi.status,'ready')
  assert.deepEqual(execution,[])
  const preview = checkIds => app.command('task.merge-validation-preview',{id,checkIds})
  const run = (view,extra={}) => app.command('task.merge-validation-run',{id,checkIds:view.checkIds,digest:view.digest,note:'Approve fixture checks',...extra})
  await assert.rejects(preview(['typecheck']),/reviewed baseline/)
  const review = reviewWithPendingSuite(task.baseline)
  review.result.validationGaps = ['Typecheck and OpenAPI verification']
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,plan:{...task.plan,paths:[]},results:[review]})
  assert.deepEqual((await preview(undefined)).checks,[])
  for (const invalid of [[],null,'typecheck',['typecheck','typecheck'],['other'],['integration'],['typecheck','other']]) {
    await assert.rejects(preview(invalid),/eligible/)
  }
  const cli = await fixtureCli(t,sut)
  const checkIds = ['typecheck','openapi']
  const view = await cli('task.merge-validation-preview',{id,checkIds})
  assert.deepEqual(view.checks.map(item=>item.id),checkIds)
  assert.deepEqual(view.checks[0].args,recipes.typecheck.args)
  assert.equal(view.checks[0].cwd,'.')
  assert.equal(view.checks[0].scope,'project')
  assert.equal(view.checks[0].environment,'sandbox')
  assert.equal(view.checks[0].timeoutMs,5000)
  assert.equal(view.checks[0].prerequisites,'Fixture inputs')
  assert.equal(view.checks[0].recipeDigest,readiness.recipeDigests.typecheck)
  assert.equal(JSON.stringify(view).includes(task.cwd),false)
  await assert.rejects(run(view,{note:' '}),/approval/)
  await assert.rejects(run(view,{checkIds:['typecheck']}),/expired/)
  await assert.rejects(run(view,{checkIds:undefined}),/expired/)
  await assert.rejects(run(view,{checkIds:['openapi','typecheck']}),/expired/)
  await configure({...recipes,openapi:{command:'node',args:['changed.mjs']}})
  await assert.rejects(run(view),/expired/)
  await configure(recipes)
  const prior = await preview(checkIds)
  await app.command('task.evidence',{id,digest:task.baseline,category:'manual',status:'passed',reference:'ci/independent'})
  await assert.rejects(run(prior),/expired/)
  assert.deepEqual(execution,[])
  const approved = await preview(checkIds)
  const outcome = await cli('task.merge-validation-run',{id,checkIds,digest:approved.digest,note:'Run both displayed checks'})
  assert.deepEqual(execution.map(item=>item.args),[recipes.typecheck.args,recipes.openapi.args])
  assert.equal(execution[0].cwd,task.cwd)
  assert.equal(execution[0].timeout,5000)
  assert.deepEqual(outcome.results.map(item=>item.evidence.status),['passed','failed'])
  const [types,contract] = outcome.results.map(item=>item.evidence)
  assert.equal(contract.failureKind,'unknown')
  assert.equal(contract.validationItemId,'openapi')
  assert.equal(contract.source,'factory')
  assert.ok(contract.approvalId && contract.attemptReportId && contract.validationIdentity)
  assert.equal(contract.recipeDigest,approved.checks[1].recipeDigest)
  const report = await app.command('task.test-report',{id,mode:'openapi',baseline:task.baseline,attemptReportId:contract.attemptReportId})
  assert.equal(report.validationItemId,'openapi')
  const events = app.store.events(id)
  const approval = events.findLast(item=>item.type==='merge_validation_approved').data
  const checked = events.findLast(item=>item.type==='merge_validation_checked' && item.data.check==='openapi').data
  assert.equal(approval.digest,approved.digest)
  for (const item of [contract,report,checked]) {
    assert.equal(item.approvalId,approval.id)
    assert.equal(item.executionDigest,approved.checks[1].executionDigest)
    assert.equal(item.source,'factory')
    assert.equal(item.attemptReportId,contract.attemptReportId)
  }
  const baselineReport = await app.command('task.test-report',{id,mode:'openapi',baseline:task.baseline})
  assert.equal(baselineReport.attemptReportId,contract.attemptReportId)
  for (const saved of [report,baselineReport]) {
    assert.doesNotMatch(JSON.stringify(saved),/synthetic-/)
    for (const channel of [saved.stdout,saved.stderr]) {
      const lines = channel.split('\n')
      const [complete,escaped,truncated,unfinished,compact,compound,adjacent,consecutive,ambiguous,incomplete] = lines
      assert.deepEqual(JSON.parse(complete),{url:'https://example.invalid/spec?token=[redacted]&format=json',detail:'visible'})
      assert.deepEqual(JSON.parse(escaped),{url:'https://example.invalid/spec#auth=[redacted]&view=full',password:'[redacted]',detail:'visible'})
      assert.deepEqual(JSON.parse(truncated),{url:'https://example.invalid/spec?key=[redacted]',detail:'visible'})
      assert.equal(unfinished,'https://example.invalid/spec?token=[redacted]')
      assert.equal(compact,'url=https://example.invalid/spec?token=[redacted],password="[redacted]",detail=visible')
      assert.equal(compound,"url=https://example.invalid/spec#auth=[redacted];clientSecret='[redacted]',detail=visible")
      assert.equal(adjacent,'url=https://example.invalid/spec?token=[redacted],password="[redacted]",detail=visible')
      assert.equal(consecutive,`url=https://example.invalid/spec#auth=[redacted];clientSecret=[redacted],password="[redacted]";apiKey='[redacted]',detail=visible`)
      assert.equal(ambiguous,'url=https://example.invalid/spec?key=[redacted]&format=json')
      assert.equal(incomplete,'url=https://example.invalid/spec?token=[redacted]')
      const generated = lines.slice(generatedStart,multilineStart)
      const sanitizedJson = lines.slice(multilineStart,sharedUrlLines.length).join('\n')
      assert.deepEqual(JSON.parse(sanitizedJson),jsonSeparators.map(()=>({
        url:'https://example.invalid/spec?token=[redacted]',password:'[redacted]',detail:'visible',
      })).concat(escapedKeyCases.map(()=>({
        url:'https://example.invalid/spec?token=[redacted]',password:'[redacted]','detail "public"':'visible',
      }))))
      assert.equal(generated.length,urlCases.length)
      for (const [index,[input,expected]] of urlCases.entries()) {
        assert.equal(generated[index],expected,input)
        if (input.startsWith('{')) assert.deepEqual(JSON.parse(generated[index]),JSON.parse(expected))
      }
    }
    const [fields,quotedUrl,structured,options,commaOption,queryUrl,keyUrl,escapedUrl,emptyUrl,truncatedUrl] = saved.stdout.split('\n').slice(sharedUrlLines.length)
    assert.equal(quotedUrl,'https://example.invalid/spec?token=[redacted]&format=json')
    assert.deepEqual(JSON.parse(structured),{url:'https://example.invalid/spec?token=[redacted]',password:'[redacted]',detail:'visible'})
    assert.deepEqual(JSON.parse(fields),{password:'[redacted]',detail:'visible'})
    assert.equal(options,'--token [redacted] --api-key "[redacted]" --format json')
    assert.equal(commaOption,'--api-key=[redacted] --format text')
    assert.equal(queryUrl,'https://example.invalid/spec?token=[redacted]&format=json')
    assert.equal(keyUrl,'https://example.invalid/spec?format=text&key=[redacted]')
    assert.equal(escapedUrl,'https://example.invalid/spec?token=[redacted]&format=json')
    assert.deepEqual(JSON.parse(emptyUrl),{url:'https://example.invalid/spec?token=[redacted]',password:'[redacted]',detail:'visible'})
    assert.equal(truncatedUrl,'https://example.invalid/spec?token=[redacted]')
    assert.equal(saved.stderr.split('\n').slice(sharedUrlLines.length).join('\n'),"uncertain failure token=[redacted] secret='[redacted]' detail=visible\n" +
      "--password\t'[redacted]' --clientSecret [redacted] detail=visible\n" +
      '--password [redacted] --format json\n' +
      'password=[redacted],detail=visible\n' +
      'https://example.invalid/spec?view=full&key=[redacted]&format=yaml\n' +
      JSON.stringify({url:'https://example.invalid/spec#auth=[redacted]',password:'[redacted]',detail:'visible'}) + '\n' +
      'https://example.invalid/spec?view=full&access_token=[redacted]&format=yaml\n' +
      'https://example.invalid/spec#auth=[redacted] detail=visible\n' +
      'https://example.invalid/spec?view=full&key=[redacted]\n' +
      'https://example.invalid/spec#auth=[redacted]\n' +
      'https://example.invalid/spec?token=[redacted]\n' +
      'credential="[redacted]"')
  }
  for (const reportId of [contract.reportId,contract.attemptReportId]) {
    const stored = app.store.get('test-reports',reportId)
    assert.doesNotMatch(JSON.stringify(stored),/synthetic-/)
    assert.equal(stored.stdout,report.stdout)
    assert.equal(stored.stderr,report.stderr)
  }
  await assert.rejects(app.command('task.test-report',{id,mode:'typecheck',attemptReportId:contract.attemptReportId}),/does not belong/)
  const inspect = () => app.command('task.inspect',{id})
  const row = (view,mode) => view.mergeValidation.checks.find(item=>item.id===mode)
  const current = await inspect()
  const overview = await app.command('overview',{view:'dashboard',fresh:true})
  for (const value of [current,await app.command('task.report',{id}),overview.tasks.find(item=>item.id===id).handoff]) {
    assert.equal(row(value,'typecheck').status,'passed')
    assert.equal(row(value,'openapi').status,'unknown')
    assert.equal(row(value,'openapi').evidence.attemptReportId,contract.attemptReportId)
    assert.equal(value.mergeValidation.checks.find(item=>item.kind==='condition').status,'pending')
    assert.equal(JSON.stringify(value).includes('private fixture output'),false)
  }
  const manual = {id,digest:task.baseline,validationItemId:'openapi',coversItem:true,category:'openapi',status:'passed',reference:'ci/contract'}
  await assert.rejects(app.command('task.evidence',{...manual,recipeDigest:types.recipeDigest}),/recipe/)
  await assert.rejects(app.command('task.evidence',{...manual,category:'typecheck',recipeDigest:contract.recipeDigest}),/category/)
  await app.command('task.evidence',{...manual,recipeDigest:contract.recipeDigest})
  assert.equal(row(await inspect(),'openapi').source,'operator')
  await configure({...recipes,openapi:{command:'node',args:['replacement.mjs']}})
  const replaced = await inspect()
  assert.equal(row(replaced,'openapi').status,'pending')
  assert.equal(row(replaced,'typecheck').evidence.attemptReportId,types.attemptReportId)
  assert.equal(replaced.reviewReport.digest,current.reviewReport.digest)
  await configure({typecheck:recipes.typecheck})
  await app.command('task.evidence',{id,digest:task.baseline,category:'openapi',status:'passed',reference:'ci/external-contract'})
  const external = (await inspect()).mergeValidation.checks.find(item=>item.evidence?.reference==='ci/external-contract')
  assert.equal(external.kind,'external')
  assert.equal(external.evidence.category,'openapi')
  assert.equal(sut.calls.length,0)
})

test('filtered merge checks execute in the approved order using only matching reviewed paths',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed text')
  writeFileSync(join(sut.workspace.path,'reviewed spec.json'),'{}')
  const task = paused(sut), id = task.id
  const recipes = {
    typecheck:{command:'node',args:['types.mjs','{paths}','--json','{pathsJson}'],pathPattern:'[.]txt$'},
    openapi:{command:'node',args:['contract.mjs','{paths}','--json','{pathsJson}'],pathPattern:'[.]json$'},
  }
  await app.command('project.test-recipes',{id:task.projectId,recipes})
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const execution = []
  app.workflows.focusedTestRunner = async(cwd,command,args)=>{
    execution.push({cwd,command,args})
    return {exitCode:0,durationMs:1}
  }
  await app.command('task.validation-check',{id})
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,
    plan:{...task.plan,paths:['file.txt','reviewed spec.json','planned.json','planned.txt']},
    results:[reviewWithPendingSuite(task.baseline)]})
  const checkIds = ['openapi','typecheck']
  const expected = [
    {id:'openapi',scope:'touched-openapi',paths:['reviewed spec.json'],
      args:['contract.mjs','reviewed spec.json','--json','["reviewed spec.json"]']},
    {id:'typecheck',scope:'touched-typecheck',paths:['file.txt'],
      args:['types.mjs','file.txt','--json','["file.txt"]']},
  ]
  const preview = await app.command('task.merge-validation-preview',{id,checkIds})
  assert.deepEqual(preview.checkIds,checkIds)
  assert.deepEqual(preview.checks.map(({id,scope,paths,args})=>({id,scope,paths,args})),expected)
  assert.deepEqual(execution,[])
  const outcome = await app.command('task.merge-validation-run',{id,checkIds,digest:preview.digest,
    note:'Approve filtered checks in the displayed order'})
  assert.equal(outcome.status,'completed')
  assert.deepEqual(execution,expected.map(({args})=>({cwd:task.cwd,command:'node',args})))
  assert.deepEqual(outcome.results.map(item=>item.id),checkIds)
  for (const [index,{id:mode,scope,paths,args}] of expected.entries()) {
    const {evidence} = outcome.results[index]
    assert.equal(evidence.status,'passed')
    assert.equal(evidence.validationItemId,mode)
    assert.equal(evidence.baseline,task.baseline)
    assert.equal(evidence.executionDigest,preview.checks[index].executionDigest)
    assert.equal(evidence.scope,scope)
    assert.deepEqual(evidence.paths,paths)
    const report = await app.command('task.test-report',{id,mode,attemptReportId:evidence.attemptReportId})
    assert.deepEqual(report.args,args)
    assert.deepEqual(report.paths,paths)
    const row = outcome.mergeValidation.checks.find(item=>item.id===mode)
    assert.equal(row.status,'passed')
    assert.equal(row.scope,scope)
    assert.deepEqual(row.paths,paths)
    assert.equal(row.evidence.attemptReportId,evidence.attemptReportId)
  }
  assert.equal(sut.calls.length,0)
})

test('explicit merge selection cannot run a subset when integration is unavailable',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut), id = task.id
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration:{command:'./missing-fixture-integration',args:['{paths}']},
    typecheck:{command:'node',args:['check.mjs']},
  }})
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  let runs = 0
  app.workflows.focusedTestRunner = async()=>{runs++; return {exitCode:0,durationMs:1}}
  const readiness = await app.command('task.validation-check',{id})
  assert.equal(readiness.checks.integration.status,'missing_binary')
  assert.equal(readiness.checks.typecheck.status,'ready')
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,
    results:[reviewWithPendingSuite(task.baseline)]})
  const checkIds = ['integration','typecheck']
  const preview = await app.command('task.merge-validation-preview',{id,checkIds})
  assert.deepEqual(preview.checkIds,checkIds)
  assert.deepEqual(preview.checks.map(item=>item.id),['typecheck'])
  assert.deepEqual(preview.excluded.find(item=>item.id==='integration'),{id:'integration',reason:'binary_not_found'})
  const before = app.store.get('tasks',id)
  const events = app.store.events(id)
  const reports = app.store.list('test-reports')
  await assert.rejects(app.command('task.merge-validation-run',{id,checkIds,digest:preview.digest,
    note:'Approve both fixture checks',confirmDependenciesReady:true}),/selected checks are unavailable/)
  assert.equal(runs,0)
  assert.deepEqual(app.store.get('tasks',id),before)
  assert.deepEqual(app.store.events(id),events)
  assert.deepEqual(app.store.list('test-reports'),reports)
  assert.equal(sut.calls.length,0)
})

test('invalid dependency metadata prevents approved project checks from starting',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'package.json'),'{invalid manifest')
  const task = paused(sut), id = task.id
  const checkIds = ['typecheck','openapi']
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    typecheck:{command:'node',args:['types.mjs']},
    openapi:{command:'node',args:['contract.mjs']},
  }})
  let probes = 0, calls = 0
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>{probes++; return true}
  app.workflows.focusedTestRunner = async()=>{calls++; return {exitCode:0,durationMs:1}}
  const readiness = await app.command('task.validation-check',{id})
  for (const mode of checkIds) {
    assert.deepEqual(readiness.checks[mode],{status:'config_resolution_failed',reason:'invalid_dependency_inputs'})
  }
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,
    plan:{...task.plan,paths:['package.json']},results:[reviewWithPendingSuite(task.baseline)]})
  const view = await app.command('task.merge-validation-preview',{id,checkIds})
  assert.deepEqual(view.checks.map(item=>item.id),checkIds)
  const outcome = await app.command('task.merge-validation-run',{id,checkIds,digest:view.digest,note:'Verify dependency safeguards'})
  assert.equal(probes,0)
  assert.equal(calls,0)
  assert.equal(sut.calls.length,0)
  assert.deepEqual(outcome.results.map(item=>item.id),checkIds)
  const inspected = await app.command('task.inspect',{id})
  for (const {id:mode,evidence} of outcome.results) {
    assert.equal(evidence.status,'failed')
    assert.equal(evidence.failureKind,'not_started')
    assert.equal(evidence.reason,'invalid_dependency_inputs')
    assert.ok(evidence.attemptReportId)
    const report = await app.command('task.test-report',{id,mode,baseline:task.baseline,attemptReportId:evidence.attemptReportId})
    assert.equal(report.validationItemId,mode)
    assert.equal(report.failureKind,'not_started')
    assert.equal(report.reason,'invalid_dependency_inputs')
    assert.equal(report.exitCode,null)
    for (const result of [outcome,inspected]) {
      const row = result.mergeValidation.checks.find(item=>item.id===mode)
      assert.equal(row.status,'did_not_start')
      assert.equal(row.reason,'invalid_dependency_inputs')
      assert.equal(row.source,'factory')
      assert.equal(row.evidence.attemptReportId,evidence.attemptReportId)
    }
  }
})

test('project validation records startup failures without host fallback and rejects stale attempts',async t=>{
  const sut = makeSut(t), {app} = sut
  const task = paused(sut), id = task.id
  const configure = recipes => app.command('project.test-recipes',{id:task.projectId,recipes})
  const recipes = {typecheck:{command:'node',args:['check.mjs']},openapi:{command:'missing-fixture-validator',args:[]}}
  await configure(recipes)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>false
  let calls = 0
  app.workflows.focusedTestRunner = async()=>{calls++; return {exitCode:0,durationMs:1}}
  const readiness = await app.command('task.validation-check',{id})
  assert.equal(readiness.checks.typecheck.reason,'sandbox_unavailable')
  assert.equal(readiness.checks.openapi.status,'missing_binary')
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,results:[reviewWithPendingSuite(task.baseline)]})
  const preview = checkIds => app.command('task.merge-validation-preview',{id,checkIds})
  const run = view => app.command('task.merge-validation-run',{id,checkIds:view.checkIds,digest:view.digest,note:'Approve fixture verification'})
  const failed = await run(await preview(['typecheck','openapi']))
  assert.equal(calls,0)
  assert.deepEqual(failed.results.map(item=>item.evidence.failureKind),['not_started','not_started'])
  assert.deepEqual(failed.results.map(item=>item.evidence.reason),['sandbox_unavailable','binary_not_found'])
  assert.ok(failed.results.every(item=>item.evidence.attemptReportId))
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const before = app.store.list('test-reports')
  app.workflows.focusedTestRunner = async()=>{
    await configure({...recipes,typecheck:{command:'node',args:['changed.mjs']}})
    return {exitCode:0,durationMs:1}
  }
  await assert.rejects(run(await preview(['typecheck'])),/inputs changed/)
  assert.deepEqual(app.store.list('test-reports'),before)
  await configure(recipes)
  app.workflows.focusedTestRunner = async()=>{
    const current = app.store.get('tasks',id)
    app.store.put('tasks',{...current,mergeValidationApproval:{...current.mergeValidationApproval,id:'superseded'}})
    return {exitCode:0,durationMs:1}
  }
  await assert.rejects(run(await preview(['typecheck'])),/inputs changed/)
  assert.deepEqual(app.store.list('test-reports'),before)
  app.workflows.focusedTestRunner = async(_cwd,_command,_args,_timeout,signal)=>{
    await app.command('task.stop',{id})
    signal.throwIfAborted()
  }
  const interrupted = await run(await preview(['typecheck']))
  assert.equal(interrupted.status,'interrupted')
  assert.equal(interrupted.results[0].evidence.reason,'process_interrupted')
  assert.equal(interrupted.results[0].evidence.failureKind,'environment')
  await configure({typecheck:{...recipes.typecheck,pathPattern:'[.]unmatched$'}})
  const detail = await app.command('task.inspect',{id})
  assert.equal(detail.mergeValidation.checks.find(item=>item.id==='typecheck').status,'not_applicable')
  await assert.rejects(preview(['typecheck']),/eligible/)
  assert.equal(sut.calls.length,0)
})

test('bounded evidence history retains the latest compatible result for each reviewed recipe',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut), id = task.id
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:'node',args:['unit.mjs']},
    integration:{command:'node',args:['integration.mjs']},
    typecheck:{command:'node',args:['types.mjs']},
  }})
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  app.workflows.focusedTestRunner = async()=>({exitCode:0,durationMs:1})
  const readiness = await app.command('task.validation-check',{id})
  const entry = (mode,attemptReportId,overrides={}) => ({mode,attemptReportId,baseline:task.baseline,
    recipeDigest:readiness.recipeDigests[mode],status:'passed',ranAt:'2026-01-01T00:00:00.000Z',...overrides})
  const isolated = entry('isolated','reviewed-unit')
  const integration = entry('integration','reviewed-integration')
  const previousRecipe = entry('integration','previous-recipe',{recipeDigest:digest('previous recipe')})
  const other = Array.from({length:17},(_,index)=>entry('integration','other-'+index,{baseline:digest('other baseline')}))
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,
    results:[reviewWithPendingSuite(task.baseline)],focusedTests:[isolated,integration,previousRecipe,...other]})
  const inspect = () => app.command('task.inspect',{id})
  const check = (view,mode) => view.mergeValidation.checks.find(item=>item.id===mode)
  assert.equal(check(await inspect(),'integration').evidence.attemptReportId,integration.attemptReportId)
  const checkIds = ['typecheck']
  const preview = await app.command('task.merge-validation-preview',{id,checkIds})
  const outcome = await app.command('task.merge-validation-run',{id,checkIds,digest:preview.digest,note:'Approve fixture typecheck'})
  const after = await inspect()
  assert.equal(after.task.focusedTests.length,20)
  assert.deepEqual(after.task.focusedTests.slice(0,3),[isolated,integration,previousRecipe])
  assert.equal(after.task.focusedTests.some(item=>item.attemptReportId==='other-0'),false)
  assert.equal(check(after,'isolated').evidence.attemptReportId,isolated.attemptReportId)
  assert.equal(check(after,'integration').status,'passed')
  assert.equal(check(after,'integration').evidence.attemptReportId,integration.attemptReportId)
  assert.equal(check(after,'typecheck').evidence.attemptReportId,outcome.results[0].evidence.attemptReportId)

  // Distinct historical recipes leave no duplicate to evict. A focused run may observe different bytes.
  const distinct = Array.from({length:18},(_,index)=>entry('integration','old-'+index,{recipeDigest:digest(['old',index])}))
  app.store.put('tasks',{...app.store.get('tasks',id),focusedTests:[integration,outcome.results[0].evidence,...distinct]})
  writeFileSync(join(task.cwd,'file.txt'),'different bytes')
  const input = {id,mode:'integration',confirmDependenciesReady:true,runTriage:false}
  const focused = await app.command('task.tests.preview',input)
  assert.notEqual(focused.baseline,task.baseline)
  const ran = await app.command('task.tests.run',{...input,digest:focused.digest})
  writeFileSync(join(task.cwd,'file.txt'),'reviewed bytes')
  const restored = await inspect()
  assert.equal(restored.task.focusedTests.length,20)
  assert.equal(restored.task.focusedTests.at(-1).attemptReportId,ran.attemptReportId)
  assert.equal(restored.task.focusedTests.some(item=>item.attemptReportId==='old-0'),false)
  assert.equal(check(restored,'integration').evidence.attemptReportId,integration.attemptReportId)
  assert.equal(check(restored,'typecheck').evidence.attemptReportId,outcome.results[0].evidence.attemptReportId)
  assert.equal(sut.calls.length,0)
})

test('focused runs after reopening retain the delivered attempt at the history limit',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut), id = task.id
  const integration = {command:process.execPath,args:['integration.mjs']}
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration,typecheck:{command:'node',args:['delivered-types.mjs']},
  }})
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  app.workflows.focusedTestRunner = async()=>({exitCode:0,durationMs:1})
  await app.command('task.validation-check',{id})
  app.store.put('tasks',{...app.store.get('tasks',id),lintBeforeReview:false,
    results:[reviewWithPendingSuite(task.baseline)]})
  const checkIds = ['typecheck']
  const preview = await app.command('task.merge-validation-preview',{id,checkIds})
  const outcome = await app.command('task.merge-validation-run',{id,checkIds,digest:preview.digest,note:'Approve fixture typecheck'})
  const deliveredAttempt = outcome.results[0].evidence
  assert.equal(deliveredAttempt.status,'passed')
  const other = Array.from({length:19},(_,index)=>({mode:'integration',baseline:task.baseline,
    recipeDigest:digest(['historical recipe',index]),attemptReportId:'old-'+index,status:'passed'}))
  app.store.put('tasks',{...app.store.get('tasks',id),focusedTests:[deliveredAttempt,...other]})
  const plan = await app.command('git.plan',{taskId:id,groups:[{message:'Update fixture',paths:['file.txt']}]})
  const receipt = await app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve fixture delivery',hooksAuthorized:true})
  assert.equal(receipt.status,'completed')
  assert.equal(receipt.testRecipesAtDelivery.typecheck.recipeDigest,deliveredAttempt.recipeDigest)
  await app.command('project.test-recipes',{id:task.projectId,recipes:{integration}})
  const reopened = await app.command('task.organize',{id,action:'reopen',note:'Inspect the delivered fixture'})
  assert.equal(reopened.organization.deliveryId,undefined)
  assert.notEqual(reopened.finalDigest,receipt.baseline)
  const inspect = () => app.command('task.inspect',{id})
  const before = await inspect()
  const types = before.mergeValidation.checks.find(item=>item.id==='typecheck')
  assert.equal(types.status,'passed')
  assert.equal(types.evidence.attemptReportId,deliveredAttempt.attemptReportId)
  const input = {id,mode:'integration',confirmDependenciesReady:true,runTriage:false}
  const focused = await app.command('task.tests.preview',input)
  assert.equal(focused.baseline,reopened.finalDigest)
  const ran = await app.command('task.tests.run',{...input,digest:focused.digest})
  const after = await inspect()
  assert.equal(after.task.focusedTests.length,20)
  assert.equal(after.task.focusedTests[0].attemptReportId,deliveredAttempt.attemptReportId)
  assert.equal(after.task.focusedTests.at(-1).attemptReportId,ran.attemptReportId)
  assert.equal(after.task.focusedTests.some(item=>item.attemptReportId==='old-0'),false)
  for (const view of [after,await app.command('task.report',{id})]) {
    assert.deepEqual(view.mergeValidation,before.mergeValidation)
    assert.deepEqual(view.reviewStatus,before.reviewStatus)
  }
  assert.equal(sut.calls.length,0)
})

test('merge retry is selective, serialized, and preserves reviewed state after a partial attempt',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  const initialReadiness = await app.command('task.validation-check',{id:task.id})
  assert.equal(initialReadiness.baseline,task.baseline)
  assert.equal(initialReadiness.checks.integration.status,'not_declared')
  const integrationTool = join(sut.root,'fixture-integration')
  writeFileSync(integrationTool,'#!/bin/sh\nexit 0\n',{mode:0o700})
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:process.execPath,args:['isolated','{paths}']},
    integration:{command:integrationTool,args:['integration','{paths}'],prerequisites:'Fixture services'},
  }})
  app.store.put('tasks',{...app.store.get('tasks',task.id),lintBeforeReview:false,
    results:[reviewWithPendingSuite(task.baseline)]})
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const seen = []
  function holdIntegration() {
    let start, release
    const started = new Promise(resolve=>{start=resolve})
    const barrier = new Promise(resolve=>{release=resolve})
    t.after(release)
    return {started,barrier,start,release}
  }
  let attempt = holdIntegration()
  app.workflows.focusedTestRunner = async (_cwd,_command,args,_timeout,signal)=>{
    seen.push(args[0])
    if (args[0] === 'isolated') return {exitCode:0,durationMs:1}
    attempt.start()
    await attempt.barrier
    signal.throwIfAborted()
    return {exitCode:0,durationMs:1}
  }
  const before = await app.command('task.inspect',{id:task.id})
  assert.equal(before.mergeValidation.checks.find(item=>item.id==='integration').status,'pending')
  const afterConfig = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(afterConfig.checks.map(check=>check.id),['isolated','integration'])
  const readiness = await app.command('task.validation-check',{id:task.id})
  assert.equal(readiness.checks.integration.status,'ready')
  const preview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks.map(check=>check.id),['isolated','integration'])
  const [condition] = before.reviewStatus.conditions
  assert.deepEqual(preview.excluded.find(item=>item.id===condition.id),{
    id:condition.id, text:condition.text, reason:'external_executor_required',
  })
  const approval = {id:task.id,digest:preview.digest,note:'Run the listed checks'}
  await assert.rejects(app.command('task.merge-validation-run',approval),/confirm/)
  assert.deepEqual(seen,[])
  const running = app.command('task.merge-validation-run',{...approval,confirmDependenciesReady:true})
  await Promise.race([attempt.started,running.then(()=>assert.fail('Integration did not start'))])
  try {
    const during = await app.command('task.inspect',{id:task.id})
    assert.equal(during.mergeValidation.checks.find(item=>item.id==='isolated').status,'passed')
    await assert.rejects(app.command('task.merge-validation-run',{...approval,confirmDependenciesReady:true}),/active|busy/)
    await app.command('task.stop',{id:task.id})
  } finally { attempt.release() }
  const outcome = await running
  assert.equal(outcome.status,'interrupted')
  assert.deepEqual(seen,['isolated','integration'])
  const retry = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(retry.checks.map(check=>check.id),['integration'])
  const after = await app.command('task.inspect',{id:task.id})
  const report = await app.command('task.report',{id:task.id})
  assert.equal(after.reviewReport.digest,before.reviewReport.digest)
  assert.deepEqual(after.reviewStatus,before.reviewStatus)
  assert.deepEqual(report.mergeValidation,after.mergeValidation)
  assert.deepEqual(after.task.plan.approval,before.task.plan.approval)
  assert.equal(after.task.status,'ready_for_manual_review')
  assert.equal(after.task.attempts,before.task.attempts)
  assert.equal(sut.calls.length,0)
  const passed = after.task.testEvidence
  const full = await app.command('task.test-report',{id:task.id,attemptReportId:passed.attemptReportId})
  assert.equal(full.validationIdentity,passed.validationIdentity)
  assert.equal(full.baseline,task.baseline)
  await app.command('task.evidence',{id:task.id,digest:task.baseline,validationItemId:condition.id,coversItem:true,
    category:'manual',status:'passed',reference:'https://ci.example/runs/42'})
  await assert.rejects(app.command('task.merge-validation-run',{...approval,digest:retry.digest,confirmDependenciesReady:true}),/expired/)
  const cli = await fixtureCli(t,sut)
  const external = await cli('task.report',{id:task.id})
  assert.equal(external.mergeValidation.checks.find(item=>item.id===condition.id).status,'passed')
  assert.equal(external.mergeValidation.checks.find(item=>item.id==='integration').status,'pending')
  assert.equal(external.reviewReport.digest,before.reviewReport.digest)

  const beforeToolChange = await app.command('task.merge-validation-preview',{id:task.id})
  assert.ok(!beforeToolChange.excluded.some(item=>item.id===condition.id))
  writeFileSync(integrationTool,'#!/bin/sh\nexit 0\n# Replacement fixture executable\n')
  assert.equal(workspaceDigest(task.cwd),task.baseline)
  await assert.rejects(app.command('task.merge-validation-run',{...approval,digest:beforeToolChange.digest,confirmDependenciesReady:true}),/expired/)
  assert.deepEqual(seen,['isolated','integration'])

  const beforeDrift = await app.command('task.merge-validation-preview',{id:task.id})
  const priorReports = app.store.list('test-reports')
  attempt = holdIntegration()
  const drifting = app.command('task.merge-validation-run',{...approval,digest:beforeDrift.digest,confirmDependenciesReady:true})
  await Promise.race([attempt.started,drifting.then(()=>assert.fail('Integration did not start'))])
  try { writeFileSync(join(task.cwd,'file.txt'),'new bytes') }
  finally { attempt.release() }
  await assert.rejects(drifting,/create a continuation/i)
  assert.deepEqual(app.store.list('test-reports'),priorReports)
  const retained = await app.command('task.inspect',{id:task.id})
  assert.equal(retained.task.testEvidence.reportId,passed.reportId)
  assert.equal(retained.reviewReport.digest,before.reviewReport.digest)
  assert.equal(retained.mergeValidation.checks.find(item=>item.id==='integration').status,'pending')
  assert.deepEqual(seen,['isolated','integration','integration'])
  assert.equal(sut.calls.length,0)
  await assert.rejects(app.command('task.merge-validation-preview',{id:task.id}),/create a continuation/i)
})

test('merge retry includes multiline network failures and excludes assertion failures and incidental logs',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration:{command:process.execPath,args:['{paths}']},
  }})
  const incidentalMessage = 'ECONNREFUSED was handled during setup, but the result was missing'
  const network = 'FAIL service.test.mjs\n  Error: connect ECONNREFUSED 127.0.0.1:4100\n    at openConnection (service.mjs:12:3)'
  const tapFailure = field => `TAP version 13\nnot ok 1 - reads records\n  ---\n  ${field}\n  ...\n1..1\n# fail 1`
  const specHeader = '✖ reads records (2.4ms)\nℹ fail 1\n\n✖ failing tests:\n\n'
  const specCase = 'test at service.test.mjs:8:1\n✖ reads records (2.4ms)\n'
  const connection = '  Error: connect ECONNREFUSED 127.0.0.1:4100\n      at openConnection (service.mjs:12:3)'
  const specNetwork = specHeader + specCase + connection
  const directAssertion = [
    'AssertionError [ERR_ASSERTION]: response status differs', '    at checkResponse (service.test.mjs:18:5)',
  ].join('\n')
  const directValues = ['Expected: 200','Received: 502','Tests: 1 failed'].join('\n')
  const consoleValues = [
    'FAIL recovery.test.mjs','  ● Console','    console.log',
    '      Expected: 200','      Received: 502','','      Tests: 1 failed',
  ].join('\n')
  const jestAssertion = [
    'FAIL service.test.mjs', '  ● returns a result', '    expect(received).toBeDefined()', '    Received: undefined',
  ].join('\n')
  const tapAssertion = tapFailure("code: 'ERR_ASSERTION'")
  const multilineTapAssertion = tapFailure([
    'error: |-', '    ok status expected', '    not ok was returned', "  code: 'ERR_ASSERTION'",
  ].join('\n'))
  for (const [output,status,reason,eligible] of [
    [{stderr:`Error: ${incidentalMessage}`},
      'unknown','cause_not_recorded',[]],
    [{stderr:'Error: connect ECONNREFUSED 127.0.0.1:4100'},'pending','test_environment_unavailable',['integration']],
    [{stdout:tapFailure(`error: '${incidentalMessage}'`)},
      'unknown','cause_not_recorded',[]],
    [{stdout:tapFailure("code: 'ECONNREFUSED'")},'pending','test_environment_unavailable',['integration']],
    [{stdout:tapFailure("error: 'connect ECONNREFUSED 127.0.0.1:4100'")},
      'pending','test_environment_unavailable',['integration']],
    [{stderr:[
      'FAIL service.test.mjs', '  ● connects', '', connection, '', '  ● returns a result', '',
      '    expect(received).toBeDefined()', '', '    Received: undefined',
    ].join('\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:specNetwork},'pending','test_environment_unavailable',['integration']],
    [{stdout:[consoleValues,specNetwork].join('\n')},'pending','test_environment_unavailable',['integration']],
    [{stdout:[specNetwork,consoleValues].join('\r\n')},'pending','test_environment_unavailable',['integration']],
    [{stdout:[specNetwork,consoleValues,'  Expected: 200','  Received: 502','','  Tests: 1 failed'].join('\n')},
      'failed_code','test_assertion_failed',[]],
    ...[
      directAssertion,directValues,'Expected value: available\r\nReceived: undefined',
      'Expected value: available\n      Received: undefined\nTests: 1 failed',
      '  Expected: 200\r\n\tReceived: 502\r\nTests: 1 failed',
      '  Expected: 200\n  Received: 502\n  Tests: 1 failed',
      '  Expected: 200\n  Received: 502\n\nTests: 1 failed',
      '\tExpected value: available\r\n      Received: undefined\r\n \t\r\n\r\n\t  Tests: 1 failed',
      '  AssertionError [ERR_ASSERTION]: response status differs\n\t\n    Tests: 1 failed',
      'Expected: 200\n\tReceived: 502',jestAssertion,
    ].flatMap(failure => [
      [{stdout:[failure,specNetwork].join('\n')},'failed_code','test_assertion_failed',[]],
      [{stdout:[specNetwork,failure].join('\r\n')},'failed_code','test_assertion_failed',[]],
    ]),
    [{stdout:[specNetwork,'Expected: 200','    at readRecords (service.mjs:12:3)','Received: 502'].join('\n')},
      'pending','test_environment_unavailable',['integration']],
    [{stdout:[specNetwork,'    Expected: 200','    Received: 502'].join('\n')},
      'pending','test_environment_unavailable',['integration']],
    ...['    at readRecords (service.mjs:12:3)','    console.log','  ● reads records','  Tests: 1 passed'].map(line => [
      {stdout:[specNetwork,'  Expected: 200','  Received: 502','',line,'  Tests: 1 failed'].join('\r\n')},
      'pending','test_environment_unavailable',['integration'],
    ]),
    [{stdout:[specNetwork,'  Expected: 200','  Received: 502'].join('\n'),stderr:'\n  Tests: 1 failed'},
      'pending','test_environment_unavailable',['integration']],
    [{stdout:[tapAssertion,specNetwork].join('\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:[specNetwork,tapAssertion].join('\r\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:[multilineTapAssertion,specNetwork].join('\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:[specNetwork,multilineTapAssertion].join('\r\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:[specNetwork,'','test at service.test.mjs:16:1','✖ checks the result (1.8ms)',
      '  AssertionError [ERR_ASSERTION]: result was missing'].join('\n')},'failed_code','test_assertion_failed',[]],
    [{stdout:`${connection}\n✔ recovers (1.2ms)\n${specHeader}${specCase}  Error: result was missing`},
      'unknown','cause_not_recorded',[]],
    [{exitCode:0,stdout:`${connection}\n✔ recovers (1.2ms)\nℹ fail 0`},'passed',undefined,[]],
    [{stderr:[
      'FAIL service.test.mjs', '  ● returns a result',
      `    Error: ${incidentalMessage}`,
    ].join('\n')},'unknown','cause_not_recorded',[]],
    [{stderr:'FAIL service.test.mjs\n  ● connects\n    Error: ECONNREFUSED'},
      'pending','test_environment_unavailable',['integration']],
    [{stderr:network,stdout:'Tests: 1 failed'},'pending','test_environment_unavailable',['integration']],
    [{stderr:network,stdout:'AssertionError: response status differs'},'failed_code','test_assertion_failed',[]],
    [{stdout:'# Error: connect ECONNREFUSED 127.0.0.1:4100\nok 1 - retries\nnot ok 2 - returns data'},
      'unknown','cause_not_recorded',[]],
  ]) {
    app.workflows.focusedTestRunner = async()=>({exitCode:1,durationMs:1,...output})
    const input = {id:task.id,mode:'integration',confirmDependenciesReady:true,runTriage:false}
    const attempt = await app.command('task.tests.preview',input)
    await app.command('task.tests.run',{...input,digest:attempt.digest})
    const {mergeValidation} = await app.command('task.inspect',{id:task.id})
    const integration = mergeValidation.checks.find(item=>item.id==='integration')
    assert.equal(integration.status,status)
    assert.equal(integration.reason,reason)
    const retry = await app.command('task.merge-validation-preview',{id:task.id})
    assert.deepEqual(retry.checks.map(item=>item.id),eligible)
  }
  assert.equal(sut.calls.length,0)
})

test('replacing one tested recipe opens only that check and keeps retry logs in its report',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const configure = (args, isolatedArgs = 'isolated') => app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:process.execPath,args:[isolatedArgs,'{paths}']},
    integration:{command:process.execPath,args:[args,'{paths}']},
  }})
  await configure('integration')
  const marker = 'fixture subprocess output for the private test report'
  const runs = []
  app.workflows.focusedTestRunner = async (_cwd,_command,args)=>{
    runs.push(args[0])
    return args[0] === 'replacement'
      ? {exitCode:1,durationMs:1,failureKind:'code',reason:'test_assertion_failed',stdout:marker}
      : {exitCode:0,durationMs:1}
  }
  const history = []
  for (const mode of ['isolated','integration']) {
    const input = {id:task.id,mode,confirmDependenciesReady:true,runTriage:false}
    const preview = await app.command('task.tests.preview',input)
    history.push(await app.command('task.tests.run',{...input,digest:preview.digest}))
  }
  const inspect = () => app.command('task.inspect',{id:task.id})
  const check = (view,mode) => view.mergeValidation.checks.find(item=>item.id===mode)
  const before = await inspect()
  assert.equal(check(before,'integration').status,'passed')

  await configure('replacement')
  const readiness = await app.command('task.validation-check',{id:task.id})
  const current = await inspect()
  assert.equal(current.task.baseline,task.baseline)
  assert.equal(check(current,'isolated').status,'passed')
  assert.equal(check(current,'integration').status,'pending')
  const [isolated,original] = history
  assert.equal(isolated.recipeDigest,readiness.recipeDigests.isolated)
  assert.ok(original.recipeDigest)
  assert.notEqual(original.recipeDigest,readiness.recipeDigests.integration)
  const oldReport = await app.command('task.test-report',{id:task.id,mode:'integration',attemptReportId:original.attemptReportId})
  assert.equal(oldReport.recipeDigest,original.recipeDigest)
  assert.equal(oldReport.status,'passed')
  assert.equal(current.task.focusedTests.at(-1).attemptReportId,original.attemptReportId)

  const preview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks.map(item=>item.id),['integration'])
  const retried = await app.command('task.merge-validation-run',{id:task.id,digest:preview.digest,note:'Run the replacement recipe',confirmDependenciesReady:true})
  const [{evidence}] = retried.results
  assert.equal(evidence.recipeDigest,readiness.recipeDigests.integration)
  assert.equal(evidence.failureKind,'code')
  const report = await app.command('task.test-report',{id:task.id,mode:'integration',attemptReportId:evidence.attemptReportId})
  assert.equal(report.stdout,marker)
  assert.equal(report.recipeDigest,evidence.recipeDigest)
  const after = await inspect()
  assert.equal(check(after,'integration').status,'failed_code')
  assert.equal(after.task.focusedTests.at(-1).excerpt,undefined)
  for (const view of [retried,after,await app.command('overview')]) {
    assert.equal(JSON.stringify(view).includes(marker),false)
  }
  await configure('replacement','replacement')
  const isolatedPreview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(isolatedPreview.checks.map(item=>item.id),['isolated'])
  const isolatedRun = await app.command('task.merge-validation-run',{id:task.id,digest:isolatedPreview.digest,note:'Run the replacement isolated recipe'})
  const isolatedEvidence = (await inspect()).task.testEvidence
  assert.equal(isolatedEvidence.attemptReportId,isolatedRun.results[0].evidence.attemptReportId)
  assert.equal(isolatedEvidence.excerpt,undefined)
  assert.equal(JSON.stringify(isolatedRun).includes(marker),false)
  assert.equal((await app.command('task.test-report',{id:task.id,attemptReportId:isolatedEvidence.attemptReportId})).stdout,marker)
  assert.deepEqual(runs,['isolated','integration','replacement','replacement'])
  assert.equal(sut.calls.length,0)
})

test('linked operator results apply only to the confirmed test recipe on the reviewed baseline',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  const configure = integration => app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:process.execPath,args:['isolated','{paths}']},
    integration:{command:process.execPath,args:[integration,'{paths}']},
  }})
  const inspect = () => app.command('task.inspect',{id:task.id})
  const check = (view,mode) => view.mergeValidation.checks.find(item=>item.id===mode)
  const input = {id:task.id,digest:task.baseline,coversItem:true,status:'passed',reference:'ci/recipe-run'}
  await configure('original')
  await app.command('task.validation-check',{id:task.id})
  const original = await inspect()

  const oldIntegration = {...input,category:'integration',validationItemId:'integration'}
  await assert.rejects(app.command('task.evidence',{
    ...oldIntegration,recipeDigest:check(original,'integration').recipeDigest,
  }),/reviewed baseline/)
  app.store.put('tasks',{...app.store.get('tasks',task.id),results:[reviewWithPendingSuite(task.baseline)]})
  await assert.rejects(app.command('task.evidence',oldIntegration),/recipe digest/)
  oldIntegration.recipeDigest = check(original,'integration').recipeDigest
  assert.ok(oldIntegration.recipeDigest)
  const recorded = await app.command('task.evidence',oldIntegration)
  assert.equal(recorded.validationEvidence.at(-1).recipeDigest,oldIntegration.recipeDigest)
  const event = app.store.events(task.id).findLast(item=>item.type==='validation_evidence_recorded')
  assert.equal(event.data.recipeDigest,oldIntegration.recipeDigest)
  await app.command('task.evidence',{...input,category:'unit',validationItemId:'isolated',
    recipeDigest:check(original,'isolated').recipeDigest})
  const passed = await inspect()
  for (const mode of ['isolated','integration']) {
    assert.equal(check(passed,mode).status,'passed')
    assert.equal(check(passed,mode).evidence.recipeDigest,check(original,mode).recipeDigest)
  }

  await configure('replacement')
  const changed = await inspect()
  assert.equal(changed.mergeValidation.baseline,task.baseline)
  assert.equal(check(changed,'isolated').status,'passed')
  assert.equal(check(changed,'integration').status,'pending')
  const newDigest = check(changed,'integration').recipeDigest
  assert.ok(newDigest)
  assert.notEqual(newDigest,oldIntegration.recipeDigest)
  await assert.rejects(app.command('task.evidence',oldIntegration),/recipe digest/)
  const history = (await app.command('task.report',{id:task.id})).validationEvidence
  assert.deepEqual(history,passed.task.validationEvidence)
  const {recipeDigest: _legacyRecipe, ...legacy} = history[0]
  const saved = app.store.get('tasks',task.id)
  app.store.put('tasks',{...saved,validationEvidence:[...history,{...legacy,id:'legacy-integration-result'}]})
  assert.equal(check(await inspect(),'integration').status,'pending')

  const preview = await app.command('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks.map(item=>item.id),['integration'])
  await app.command('task.evidence',{...oldIntegration,recipeDigest:newDigest,reference:'ci/replacement-run'})
  const updated = await inspect()
  assert.equal(check(updated,'integration').status,'passed')
  assert.equal(check(updated,'integration').evidence.recipeDigest,newDigest)
  assert.equal(updated.task.validationEvidence[0].recipeDigest,oldIntegration.recipeDigest)
  assert.equal(sut.calls.length,0)
})

test('compact overview reuses a workspace observation while detail and retry verify current content',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration:{command:process.execPath,args:['{paths}']},
  }})
  const status = validation => validation.checks.find(item=>item.id==='integration').status
  const overview = async fresh => (await app.command('overview',{view:'dashboard',fresh}))
    .tasks.find(item=>item.id===task.id).handoff.mergeValidation
  assert.equal(status(await overview(true)),'pending')
  writeFileSync(join(task.cwd,'file.txt'),'new bytes')
  assert.equal(status(await overview(false)),'pending')
  const detail = await app.command('task.inspect',{id:task.id})
  assert.equal(status(detail.mergeValidation),'unknown')
  await assert.rejects(app.command('task.merge-validation-preview',{id:task.id}),/create a continuation/i)
  assert.equal(status(await overview(true)),'unknown')
})

test('CLI rejects links to inapplicable checks and legacy evidence cannot re-enable ESLint',async t=>{
  const sut = makeSut(t), {app,repository,workspace,project} = sut
  writeFileSync(join(workspace.path,'guide.md'),'Documented fixture behavior')
  writeFileSync(join(workspace.path,'fixture.mjs'),'export const fixture = true')
  const manifest = '{"devDependencies":{"eslint":"8.57.1"}}'
  for (const cwd of [repository,workspace.path]) writeFileSync(join(cwd,'package.json'),manifest)
  const modules = join(repository,'node_modules')
  mkdirSync(join(modules,'.bin'),{recursive:true})
  mkdirSync(join(modules,'eslint'))
  writeFileSync(join(modules,'.bin','eslint'),'fixture',{mode:0o755})
  writeFileSync(join(modules,'eslint','package.json'),'{"version":"8.57.1"}')
  const tool = await app.command('lint.preflight',{projectId:project.id,workspaceId:workspace.id})
  assert.equal(tool.status,'matched')
  const created = await app.command('task.create',{projectId:sut.project.id,workspaceId:sut.workspace.id,
    profile:'feature',goal:'Document fixture without lint',lintBeforeReview:false})
  assert.equal(created.lintBeforeReview,false)
  const task = paused({...sut,task:created})
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    integration:{command:process.execPath,args:['{paths}'],pathPattern:'[.]test[.]mjs$'},
  }})
  app.store.put('tasks',{...task,results:[reviewWithPendingSuite(task.baseline)],
    workspaceValidation:{baseline:task.baseline,checks:{eslint:{status:'ready'}}}})
  const cli = await fixtureCli(t,sut)
  const {mergeValidation} = await cli('task.inspect',{id:task.id})
  assert.equal(mergeValidation.checks.find(item=>item.id==='eslint').status,'not_applicable')
  const integration = mergeValidation.checks.find(item=>item.id==='integration')
  assert.equal(integration.status,'not_applicable')
  assert.equal(integration.reason,'no_matching_files')

  const before = app.store.get('tasks',task.id)
  const events = app.store.events(task.id)
  const lint = {id:task.id,digest:task.baseline,validationItemId:'eslint',coversItem:true,
    category:'lint',status:'pending',reference:'ci/eslint'}
  await assert.rejects(cli('task.evidence',lint),/not applicable/)
  await assert.rejects(cli('task.evidence',{
    ...lint,validationItemId:'integration',category:'integration',recipeDigest:integration.recipeDigest,
  }),/not applicable/)
  assert.deepEqual(app.store.get('tasks',task.id),before)
  assert.deepEqual(app.store.events(task.id),events)

  const legacy = {...lint,id:'legacy-eslint',at:'2026-01-01',actor:'local_operator'}
  app.store.put('tasks',{...before,validationEvidence:[legacy]})
  const inspected = await cli('task.inspect',{id:task.id})
  const reported = await cli('task.report',{id:task.id})
  assert.deepEqual(inspected.mergeValidation,mergeValidation)
  assert.deepEqual(reported.mergeValidation,mergeValidation)
  assert.deepEqual(inspected.task.validationEvidence,[legacy])
  assert.deepEqual(reported.validationEvidence,[legacy])
  const preview = await cli('task.merge-validation-preview',{id:task.id})
  assert.deepEqual(preview.checks,[])
  assert.ok(preview.excluded.some(item=>item.id==='integration' && item.reason==='no_matching_files'))
})

test('manual focused test reports follow the observed bytes and leave reviewed evidence intact',async t=>{
  const sut = makeSut(t), {app} = sut
  writeFileSync(join(sut.workspace.path,'file.txt'),'reviewed bytes')
  const task = paused(sut)
  app.workflows.workspaceDependencies.focusedSandboxProbe = async()=>true
  let runs = 0
  app.workflows.focusedTestRunner = async()=>{ runs++; return {exitCode:0,durationMs:1} }
  await app.command('project.test-recipes',{id:task.projectId,recipes:{
    isolated:{command:process.execPath,args:['{paths}']},
    integration:{command:process.execPath,args:['{paths}']},
  }})
  await app.command('task.validation-check',{id:task.id})
  for (const mode of ['isolated','integration']) {
    const input = {id:task.id,mode,confirmDependenciesReady:true,runTriage:false}
    const reviewed = await app.command('task.tests.preview',input)
    assert.equal(reviewed.baseline,task.baseline)
    writeFileSync(join(task.cwd,'file.txt'),'new bytes')
    await assert.rejects(app.command('task.tests.run',{...input,digest:reviewed.digest}),/preview expired/)
    const revised = await app.command('task.tests.preview',input)
    assert.notEqual(revised.baseline,task.baseline)
    assert.deepEqual(revised.paths,reviewed.paths)
    const ran = await app.command('task.tests.run',{...input,digest:revised.digest})
    assert.equal(ran.status,'passed')
    assert.equal(ran.baseline,revised.baseline)
    const request = {id:task.id,mode,baseline:revised.baseline}
    const report = await app.command('task.test-report',request)
    assert.equal(report.baseline,revised.baseline)
    assert.equal(report.attemptReportId,ran.attemptReportId)
    await assert.rejects(app.command('task.test-report',{id:task.id,mode}),{code:'ENOENT'})
    await assert.rejects(app.command('task.test-report',{id:task.id,mode,attemptReportId:ran.attemptReportId}),/does not belong/)
    writeFileSync(join(task.cwd,'file.txt'),'reviewed bytes')
  }
  const inspected = await app.command('task.inspect',{id:task.id})
  assert.equal(inspected.task.testEvidence,undefined)
  for (const mode of ['isolated','integration']) {
    assert.equal(inspected.mergeValidation.checks.find(item=>item.id===mode).status,'pending')
  }
  assert.equal(runs,2)
  assert.equal(sut.calls.length,0)
})

test('evidence ingress rejects credential-bearing references and free text before saving',async t=>{
  const sut = makeSut(t), {app} = sut, task = paused(sut)
  const input = {id:task.id,digest:task.baseline,status:'passed',category:'manual',reference:'local run 42'}
  await app.command('task.validation-check',{id:task.id})
  const events = app.store.events(task.id)
  for (const [evidence,message] of [
    [{...input,reference:'https://operator:fixture-secret@ci.example/run/42'},/credential-free/],
    [{...input,reference:'https://ci.example/run/42?signature=fixture-secret'},/credential-free/],
    [{...input,reference:'file:///tmp/run-42'},/credential-free/],
    [{...input,note:'token=fixture-secret'},/credential-free/],
    [{...input,validationItemId:'isolated'},/Select a validation item/],
  ]) await assert.rejects(app.command('task.evidence',evidence),error=>message.test(error.message) && !error.message.includes('fixture-secret'))
  await assert.rejects(app.command('validation.failure',{taskId:task.id,digest:task.baseline,reference:'https://ci.example/runs/1#Bearer',
    failures:[{title:'Fixture failure',recommendation:'Check expected output',paths:['file.txt']}]}),/credential-free/)
  assert.deepEqual(app.store.events(task.id),events)
  assert.deepEqual(app.store.get('tasks',task.id).validationEvidence,task.validationEvidence)
  const saved = await app.command('task.evidence',input)
  assert.equal(saved.validationEvidence.at(-1).reference,'local run 42')
  assert.equal(saved.validationEvidence.at(-1).actor,'local_operator')
})

test('pending replaces a linked failure without closing the condition',async t=>{
  const sut=makeSut(t),{app}=sut
  await app.command('task.validation-check',{id:sut.task.id})
  const task=paused(sut),{id}=task
  app.store.put('tasks',{...task,results:[reviewWithPendingSuite(task.baseline)]})
  const before=await app.command('task.inspect',{id})
  const validationItemId=before.reviewStatus.conditions[0].id
  const input={id,digest:task.baseline,category:'manual',reference:'linked-42',validationItemId,coversItem:true}
  for(const status of ['failed','pending','failed']){
    await app.command('task.evidence',{...input,status,...(status==='failed'?{failureKind:'code'}:{category:'integration'})})
    const view=await app.command('task.inspect',{id})
    assert.equal(view.mergeValidation.checks.find(item=>item.id===validationItemId).status,status==='pending'?'pending':'failed_code')
    assert.equal(pendingReviewContext(view.task).failures.length,status==='pending'?0:1)
  }
  assert.deepEqual(app.store.get('tasks',id).validationEvidence.map(item=>item.status),['failed','pending','failed'])
})

test('a complete pass in another category clears only the linked review condition',async t=>{
  const sut = makeSut(t), {app} = sut
  await app.command('task.validation-check',{id:sut.task.id})
  const task = paused(sut), {id} = task
  const review = reviewWithPendingSuite(task.baseline)
  review.result.validationGaps.push('Independent contract check')
  app.store.put('tasks',{...task,results:[review]})
  const before = await app.command('task.inspect',{id})
  const [suite,contract] = before.reviewStatus.conditions
  const input = {id,digest:task.baseline,category:'manual',status:'failed',failureKind:'code',
    reference:'ci/manual-42',coversItem:true}
  for (const condition of [suite,contract]) {
    await app.command('task.evidence',{...input,validationItemId:condition.id})
  }
  const pass = {id,digest:task.baseline,category:'integration',status:'passed',
    reference:'ci/integration-43',validationItemId:suite.id,coversItem:true}
  await assert.rejects(app.command('task.evidence',{...pass,coversItem:false}),/Select a validation item/)
  const failed = await app.command('task.inspect',{id})
  assert.deepEqual(new Set(pendingReviewContext(failed.task).failures.map(item=>item.validationItemId)),
    new Set([suite.id,contract.id]))
  await app.command('task.evidence',pass)
  const after = await app.command('task.inspect',{id})
  const check = condition => after.mergeValidation.checks.find(item=>item.id===condition.id)
  assert.equal(check(suite).status,'passed')
  assert.equal(check(suite).evidence.category,'integration')
  assert.equal(check(contract).status,'failed_code')
  assert.deepEqual(pendingReviewContext(after.task).failures.map(item=>[item.validationItemId,item.category]),
    [[contract.id,'manual']])
  assert.equal(after.task.validationEvidence.length,3)
  assert.deepEqual(after.reviewStatus,before.reviewStatus)
  assert.equal(after.reviewReport.digest,before.reviewReport.digest)
})

test('external contract validation keeps its reported startup and interruption reasons',async t=>{
  const sut = makeSut(t), task = paused(sut), {app} = sut
  const review = reviewWithPendingSuite(task.baseline)
  review.result.validationGaps = []
  review.result.reviewAssessment.gates = [
    {name:'contracts',status:'pending',reason:'Confirm the contract in CI',evidence:[]},
  ]
  app.store.put('tasks',{...task,results:[review]})
  const before = await app.command('task.inspect',{id:task.id})
  const [condition] = before.reviewStatus.conditions
  const check = view => view.mergeValidation.checks.find(item=>item.id===condition.id)
  assert.equal(check(before).status,'pending')
  const input = {id:task.id,digest:task.baseline,validationItemId:condition.id,coversItem:true,
    category:'manual',status:'failed',reference:'ci/contract-42'}
  for (const [failureKind,note,status,reason] of [
    ['not_started','CI runner image unavailable','did_not_start','CI runner image unavailable'],
    ['not_started','','did_not_start','external_start_reason_not_recorded'],
    ['environment','CI worker was terminated','pending','CI worker was terminated'],
    ['environment','','pending','process_interrupted'],
  ]) {
    await app.command('task.evidence',{...input,failureKind,note})
    for (const command of ['task.inspect','task.report']) {
      const view = await app.command(command,{id:task.id})
      assert.equal(check(view).status,status)
      assert.equal(check(view).reason,reason)
      assert.equal(check(view).evidence.reference,input.reference)
      assert.deepEqual(view.reviewStatus,before.reviewStatus)
      assert.equal(view.reviewReport.digest,before.reviewReport.digest)
    }
  }
  await app.command('task.evidence',{...input,status:'passed',reference:'ci/contract-43'})
  assert.equal(check(await app.command('task.report',{id:task.id})).status,'passed')
})

for(const stage of ['quality','review'])for(const [target,outcome,verdict,expected] of [
  ['workspace','new','approved','approved_with_conditions'],
  ['read','new','approved','approved_with_conditions'],
  ['workspace','new','approved_with_conditions','approved_with_conditions'],
  ['workspace','new','blocked','blocked'],
  ['workspace','duplicate','approved','approved'],
  ['workspace','resolved','approved','approved'],
  ['workspace','resolved with revision','approved','approved'],
  ['workspace','pending','approved','approved'],
  ['workspace','pending then failed','approved','approved_with_conditions'],
  ['workspace','linked pending','approved','approved'],
  ['workspace','linked pending then failed','approved','approved_with_conditions'],
  ['workspace','independent failure','approved','approved_with_conditions'],
])test(stage+' preserves '+outcome+' evidence during '+target+' review with '+verdict+' verdict',async t=>{
  const questions=verdict==='blocked'?['Clarify the fixture scope.']:[]
  const sut=makeSut(t,[result({paths:[],questions:[...questions]})])
  const {app}=sut
  await app.command('task.validation-check',{id:sut.task.id})
  t.mock.method(app.workflows,'pump',()=>{})
  const task=target==='read'
    ? app.workflows.create({projectId:sut.project.id,profile:'code-review',goal:'Review fixture evidence'})
    : paused(sut,'queued')
  const {id}=task
  Object.assign(task,{stage,stageIndex:task.stages.indexOf(stage),status:'queued',lintBeforeReview:false,testBeforeReview:false})
  if(target==='read')app.store.put('tasks',task)
  else approveFixturePlan(sut,task,['file.txt'])
  const evidence={id,digest:task.baseline,category:'unit',status:'failed',reference:'run-42',note:'Fixture failure'}
  if(outcome==='duplicate')await app.command('task.evidence',evidence)
  const run=app.workflows.model.run.bind(app.workflows.model)
  t.mock.method(app.workflows.model,'run',async input=>{
    await assert.rejects(app.command('task.evidence',{...evidence,digest:'older'}),/current task diff/)
    if(outcome.startsWith('linked pending')){
      // A running activity has no handoff. Inject concurrent historical records only in this fixture.
      const current=app.store.get('tasks',id)
      const linked={...evidence,validationItemId:'fixture-condition',coversItem:true}
      const statuses=outcome.endsWith('then failed')?['pending','failed']:['failed','pending']
      current.validationEvidence=statuses.map(status=>({...linked,status}))
      app.store.put('tasks',current)
    }else{
      if(outcome==='pending then failed')await app.command('task.evidence',{...evidence,status:'pending'})
      await app.command('task.evidence',evidence)
      if(outcome==='pending')await app.command('task.evidence',{...evidence,status:'pending'})
    }
    if(outcome==='resolved')await app.command('task.evidence',{...evidence,status:'passed'})
    if(outcome==='resolved with revision' || outcome==='independent failure'){
      if(outcome==='independent failure')await app.command('task.evidence',{...evidence,reference:'run-43'})
      await app.command('task.evidence',{...evidence,status:'passed',revision:'a'.repeat(40)})
    }
    const response=await run(input)
    response.result.reviewAssessment.verdict=verdict
    return response
  })
  await app.workflows.perform(app.store.get('tasks',id),new AbortController())
  const saved=app.store.get('tasks',id)
  assert.equal(saved.results.at(-1).stage,stage)
  assert.equal(saved.validationEvidence.length,outcome==='new'?1:outcome==='independent failure'?3:2)
  if(outcome==='resolved with revision' || outcome==='independent failure'){
    assert.equal(saved.validationEvidence[0].revision,undefined)
    assert.equal(saved.validationEvidence.at(-1).revision,'a'.repeat(40))
    assert.equal(saved.validationEvidence.at(-1).status,'passed')
  }
  const recorded=saved.results.at(-1).result
  const active=outcome==='new' || outcome==='independent failure' || outcome.endsWith('then failed')
  const needsAnswer=target==='workspace' && active
  assert.equal(saved.status==='awaiting_answers',needsAnswer)
  assert.equal(recorded.validationGaps.length,active?1:0)
  assert.equal(recorded.reviewAssessment.verdict,expected)
  assert.deepEqual(recorded.questions,needsAnswer?[...questions,...recorded.validationGaps]:questions)
  if(needsAnswer)assert.deepEqual(saved.questions,recorded.questions)
  if(target==='read'){
    assert.equal(saved.status,stage==='quality'?'queued':'completed')
    const {html}=await app.command('task.review-html',{id,includeHtml:true,locale:'en'})
    const label=stage==='quality'?'Quality':'Code review'
    assert.ok(html.includes(label+' · Approved with conditions'))
    assert.ok(html.includes(recorded.validationGaps[0]))
  }
  assert.equal(saved.remediationRounds,0)
  assert.equal(sut.calls.length,1)
  assert.equal(saved.proposalIds.length,0)
})

test('external validation failures become selectable findings bound to the reviewed workspace',async t=>{
  const sut=makeSut(t),task=paused(sut),{app}=sut
  task.stage='done'
  task.stageIndex=task.stages.length
  task.results=[reviewWithPendingSuite(task.baseline)]
  approveFixturePlan(sut,task,['file.txt'])
  t.mock.method(app.workflows,'pump',()=>{})
  const before = await app.command('task.inspect',{id:task.id})
  await assert.rejects(app.command('validation.failure',{taskId:task.id,digest:'stale',reference:'ci/1',failures:[]}),/current CI/)
  const failed=await app.command('validation.failure',{taskId:task.id,digest:task.baseline,reference:'ci/1',failures:[{title:'Contract failed',recommendation:'Fix bounded behavior',paths:['file.txt','file.txt']}]})
  assert.equal(failed.status,'awaiting_findings_decision');assert.equal(failed.results.at(-1).result.findings[0].severity,'required')
  assert.equal(failed.results.at(-1).stage,'validation.failure')
  assert.equal(failed.results.at(-1).baseline,task.baseline)
  assert.deepEqual(failed.results.at(-1).result.findings[0].repairPaths,['file.txt'])
  app.workflows.conduct(failed)
  assert.equal(app.store.get('tasks',task.id).status,'awaiting_findings_decision')
  assert.equal(failed.stage,'done')
  const expected=['remediate','simplify','documentation-check','quality','review','understanding']
  const {budget}=await app.command('task.inspect',{id:task.id})
  assert.deepEqual(budget.remediationEstimate.stages,expected)
  assert.deepEqual(budget.projection.rows.map(row=>row.stage),expected)
  assert.equal(budget.projection.minimumAttempts,failed.attempts+expected.length)
  assert.equal(budget.projection.rounds,failed.remediationRounds+1)
  for (const command of ['task.inspect','task.report']) {
    const after = await app.command(command,{id:task.id})
    assert.deepEqual(after.reviewStatus,before.reviewStatus)
    assert.equal(after.mergeValidation.baseline,task.baseline)
    const external = after.mergeValidation.checks.find(item=>item.kind==='external')
    assert.equal(external.evidence.status,'failed')
    assert.equal(external.evidence.reference,'ci/1')
  }
  await assert.rejects(app.command('task.merge-validation-preview',{id:task.id}),/Resolve pending findings/)
  const queued=await app.command('task.findings',{id:task.id,decision:'remediate',note:'Correct the external failure'})
  assert.equal(queued.stage,'remediate')
  assert.equal(queued.reviewDelta,null)
  assert.deepEqual((await app.command('task.inspect',{id:task.id})).budget.projection.rows.map(row=>row.stage),expected)
  app.workflows.next(queued)
  assert.deepEqual(queued.stages.slice(queued.stageIndex),expected.slice(1))
})

for(const stage of ['done','quality','review'])
  for(const owners of [['remediate','openapi'],['remediate','documentation'],...(stage==='done'?[['remediate','openapi','documentation'],['documentation']]:[])])
  for(const selective of [false,true])test('external repair groups at '+stage+' follow approved owners '+owners.join('+')+' selective='+selective,async t=>{
    const sut=makeSut(t),{app}=sut
    await app.command('task.validation-check',{id:sut.task.id})
    const task=paused(sut),{id}=task
    task.stage=stage
    task.stageIndex=stage==='done'?task.stages.length:task.stages.indexOf(stage)
    if(stage!=='done')task.status='failed'
    task.autoConduct=true;task.delegateProposals=true
    const paths={remediate:'implementation.md',openapi:'api.yaml',documentation:'guide.md'}
    approveFixturePlan(sut,task,Object.values(paths))
    const {approval,digest:old,...plan}=task.plan
    for(const [kind,path] of [['openApi',paths.openapi],['other',paths.documentation]]){
      plan.documentation[kind]={status:'required',reason:'External repair fixture',paths:[path],targets:['Fixture'],evidence:[path]}
    }
    const key=digest(plan)
    task.plan={...plan,digest:key,approval:{...approval,digest:key}}
    app.store.put('tasks',task)
    const frozen=app.store.get('snapshots',task.snapshotId)
    frozen.files.push({path:'.codex/skills/repo-openapi-docs/SKILL.md',content:'Fixture OpenAPI procedure'})
    app.store.put('snapshots',frozen)
    t.mock.method(app.workflows,'pump',()=>{})
    const selected=owners.map(owner=>paths[owner])
    const failures=[{title:'Mixed failure',recommendation:'Correct approved files',paths:[...selected,selected[0]]}]
    if(selective && stage!=='done')failures.push({title:'Independent finding',recommendation:'Review separately',
      paths:[owners.includes('openapi')?paths.documentation:paths.openapi]})
    const failed=await app.command('validation.failure',{taskId:id,digest:task.baseline,reference:'ci/mixed',failures})
    assert.equal(failed.stage,stage)
    assert.equal(failed.results.at(-1).stage,'validation.failure')
    const [finding,independent]=failed.results.at(-1).result.findings
    assert.deepEqual(finding.evidence,['ci/mixed',...selected,selected[0]])
    assert.deepEqual(finding.repairPaths,selected)
    app.workflows.conduct(failed)
    assert.equal(app.store.get('tasks',id).status,'awaiting_findings_decision')
    assert.equal(failed.remediationRounds,0)
    assert.equal(finding.disposition,undefined)
    if(stage!=='done')await assert.rejects(app.command('findings.scope-preview',{taskId:id,ids:[finding.id]}),/Review baseline changed/)
    if(independent){
      const triaged=await app.command('findings.select',{taskId:id,ids:[independent.id],decision:'accept',note:'Handle separately'})
      assert.equal(triaged.status,'awaiting_findings_decision')
      assert.equal(triaged.remediationRounds,0)
      assert.deepEqual(triaged.results,failed.results)
      await assert.rejects(app.command('findings.select',{taskId:id,ids:[independent.id],decision:'remediate',note:'Stale selection'}),/already been decided/)
      app.workflows.conduct(triaged)
      assert.equal(app.store.get('tasks',id).status,'awaiting_findings_decision')
    }
    const forecast=async()=> (await app.command('task.inspect',{id})).budget.projection.rows.map(row=>row.stage)
    const before=await forecast()
    assert.deepEqual(before.slice(0,owners.length),owners)
    const decision={decision:'remediate',note:'Repair each authorized group'}
    const queued=selective?await app.command('findings.select',{taskId:id,ids:[finding.id],...decision}):await app.command('task.findings',{id,...decision})
    assert.deepEqual(queued.findingBatches.map(batch=>[batch.stage,batch.paths]),owners.map(owner=>[owner,[paths[owner]]]))
    assert.equal(queued.remediationRounds,1)
    assert.equal(queued.reviewDelta,null)
    assert.deepEqual(queued.findingDecisions.at(-1).ids,[finding.id])
    if(independent)assert.deepEqual(queued.findingDecisions.map(item=>item.decision),['accept','remediate'])
    assert.deepEqual(queued.results,failed.results)
    assert.deepEqual(await forecast(),before)
    for(const owner of owners){
      assert.equal(queued.stage,owner)
      app.workflows.next(queued)
    }
    assert.equal(queued.stage,'simplify')
    assert.deepEqual(queued.stages.slice(queued.stageIndex),['simplify','documentation-check','quality','review','understanding'])
    assert.deepEqual(queued.plan,task.plan)
  })

for(const reason of ['omitted','artifact','missing specialist'])test('external evidence rejects '+reason+' before persistence',async t=>{
  const sut=makeSut(t),{app}=sut
  await app.command('task.validation-check',{id:sut.task.id})
  const task=paused(sut),path='api.yaml'
  task.stage='done';task.stageIndex=task.stages.length
  approveFixturePlan(sut,task,['file.txt',path],reason==='artifact'?[{path,kind:'generated',reason:'Fixture'}]:[])
  const {approval,digest:old,...plan}=task.plan
  if(reason!=='artifact')plan.documentation.openApi={status:'required',paths:[path],targets:['Fixture'],reason:'Fixture',evidence:[path]}
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{...approval,digest:key}}
  if(reason==='omitted')task.documentationDecisions=[{baseline:task.baseline,decision:'omit',paths:[path]}]
  app.store.put('tasks',task)
  await assert.rejects(app.command('validation.failure',{taskId:task.id,digest:task.baseline,reference:'ci/invalid',
    failures:[{title:'Invalid route',recommendation:'Review ownership',paths:['file.txt',path]}]}),/approved path|OpenAPI skill/)
  assert.deepEqual(app.store.get('tasks',task.id),task)
})

test('external failures without explicit paths remain manual and bounded by the approved plan',async t=>{
  const sut=makeSut(t),{app}=sut
  await app.command('task.validation-check',{id:sut.task.id})
  const task=paused(sut)
  task.stage='done'
  task.stageIndex=task.stages.length
  task.autoConduct=true
  task.delegateProposals=true
  approveFixturePlan(sut,task,['file.txt'])
  t.mock.method(app.workflows,'pump',()=>{})
  const report=paths=>app.command('validation.failure',{taskId:task.id,digest:task.baseline,reference:'ci/2',
    failures:[{title:'External check failed',recommendation:'Review the approved implementation',paths}]})
  await assert.rejects(report(['outside.txt']),/inside the approved scope/)
  assert.equal(app.store.get('tasks',task.id).status,'ready_for_manual_review')
  const failed=await report([])
  const finding=failed.results.at(-1).result.findings[0]
  assert.equal(Object.hasOwn(finding,'repairPaths'),false)
  assert.deepEqual(finding.evidence,['ci/2'])
  app.workflows.conduct(failed)
  const pending=app.store.get('tasks',task.id)
  assert.equal(pending.status,'awaiting_findings_decision')
  assert.equal(pending.remediationRounds,task.remediationRounds)
  assert.deepEqual(pending.findingDecisions||[],[])
  const queued=await app.command('task.findings',{id:task.id,decision:'remediate',note:'Review the failure within the approved scope'})
  assert.equal(queued.status,'queued')
  assert.equal(queued.stage,'remediate')
  assert.equal(queued.remediationRounds,task.remediationRounds+1)
  assert.deepEqual(queued.selectedFindings.map(item=>item.id),[finding.id])
  assert.deepEqual(queued.plan,task.plan)
})

test('partial proposal recovery requires a fresh digest and a new reviewed continuation',async t=>{
  const sut=makeSut(t),task=paused(sut,'failed')
  const proposal=prepareProposal(sut.app.store,task,sut.project,task.cwd,{title:'Change',reason:'Fixture',changes:[{path:'file.txt',content:'after'},{path:'migration.sql',content:'SQL'}]},task.plan.paths)
  writeFileSync(join(task.cwd,'file.txt'),'after');proposal.status='recovery_required';sut.app.store.put('proposals',proposal)
  const view=await sut.app.command('proposal.recover',{id:proposal.id})
  await assert.rejects(sut.app.command('proposal.recover',{id:proposal.id,digest:'old',action:'rollback',note:'Recover'}),/displayed recovery/)
  const recovered=await sut.app.command('proposal.recover',{id:proposal.id,digest:view.digest,action:'rollback',note:'Revert partial fixture change'})
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before');assert.equal(recovered.status,'revision_required')
})

test('context promotion is versioned and becomes stale after its evidence changes',async t=>{
  const sut=makeSut(t),task=paused(sut)
  const context=await sut.app.command('context.promote',{taskId:task.id,kind:'decision',note:'Use the owning file',paths:['file.txt']})
  assert.ok(context.digest);assert.equal((await sut.app.command('task.report',{id:task.id})).context[0].current,true)
  writeFileSync(join(task.cwd,'file.txt'),'new')
  assert.equal((await sut.app.command('task.report',{id:task.id})).context[0].current,false)
})

test('images are immutable copies and malformed inputs are rejected',t=>{
  const sut=makeSut(t),image=join(sut.root,'image.png');writeFileSync(image,Buffer.from([137,80,78,71,13,10,26,10,0]))
  const images=attachImages(sut.app.store,[image]);writeFileSync(image,'changed source')
  assert.equal(imagePaths({images}).length,1)
  writeFileSync(images[0].path,'tampered');assert.throws(()=>imagePaths({images}),/changed/)
  assert.throws(()=>attachImages(sut.app.store,[image]),/PNG/)
})


test('dependent tasks integrate only reviewed unchanged predecessors and reject conflicting content',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'dependency');const predecessor=paused(sut)
  const workspace=sut.app.projects.workspace(sut.project.id,'HEAD')
  const target=sut.app.workflows.create({projectId:sut.project.id,workspaceId:workspace.id,profile:'feature',goal:'Dependent change',dependencies:[predecessor.id]})
  const prepared=await sut.app.command('dependencies.prepare',{taskId:target.id})
  assert.equal(readFileSync(join(workspace.path,'file.txt'),'utf8'),'before')
  await sut.app.command('dependencies.approve',{id:prepared.id,digest:prepared.digest,note:'Approve reviewed predecessor'})
  const integrated=sut.app.store.get('tasks',target.id)
  assert.equal(readFileSync(join(workspace.path,'file.txt'),'utf8'),'dependency')
  assert.doesNotThrow(()=>sut.app.workflows.checkDependencies(integrated))
  writeFileSync(join(sut.workspace.path,'file.txt'),'drift')
  assert.throws(()=>sut.app.workflows.checkDependencies(integrated),/changed after review/)
})

test('per-stage runtime and protected risk model reach the executor without changing project settings',async t=>{
  const sut=makeSut(t,[result({paths:[]})])
  const project=sut.app.projects.save({...sut.project,reasoning:'medium',stageModels:{review:{model:'stage-fixture',reasoning:'low'}},riskModel:'protected-fixture'})
  const task=sut.app.workflows.create({projectId:project.id,profile:'code-review',goal:'Risk review',risk:'red'})
  task.stage='review';task.stageIndex=1;task.status='queued';sut.app.store.put('tasks',task)
  await sut.app.workflows.perform(task,new AbortController())
  assert.equal(sut.calls[0].project.model,'protected-fixture');assert.equal(sut.calls[0].project.reasoning,'high')
  assert.equal(sut.app.store.get('projects',project.id).model,'')
})

test('specialized skills require frozen availability and required project parameters',async t=>{
  const sut=makeSut(t)
  const directory=join(sut.repository,'.codex/skills/repo-special');mkdirSync(directory,{recursive:true});writeFileSync(join(directory,'SKILL.md'),'---\nname: repo-special\ndescription: Fixture implementation\n---\nUse the fixture scope.')
  const project=sut.app.projects.save({...sut.project,instructionPaths:['AGENTS.md','.codex/skills']})
  const catalog=await sut.app.command('project.skills',{id:project.id});assert.equal(catalog[0].name,'repo-special')
  assert.throws(()=>sut.app.workflows.create({projectId:project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Special work',executionSkill:'repo-special',skillInput:{}}),/inputs are missing/)
  const task=sut.app.workflows.create({projectId:project.id,workspaceId:sut.workspace.id,profile:'feature',goal:'Special work',executionSkill:'repo-special',skillInput:{scope:'Fixture'}})
  assert.equal(task.executionSkill,'repo-special')
})

test('a confirmed local base provisions the worktree required by a specialized skill', async t => {
  const { app, project, repository } = makeSut(t)
  const directory = join(repository, '.codex/skills/repo-special')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'SKILL.md'), '---\nname: repo-special\ndescription: Fixture implementation\n---\nUse the fixture scope.')
  await app.command('project.save', { ...project, instructionPaths: ['AGENTS.md', '.codex/skills'] })

  const selection = { projectId: project.id, profile: 'feature', baseOrigin: 'local', revision: 'develop' }
  const input = { ...selection, goal: 'Special work', executionSkill: 'repo-special', skillInput: { scope: 'Fixture' } }
  const previous = await app.command('task.base-preview', selection)
  git(repository, ['commit', '--allow-empty', '-m', 'Advance the local base'])
  const workspaceCount = app.store.list('workspaces').length
  await assert.rejects(app.command('task.create', { ...input, baseChoiceDigest: previous.digest }), /Confirm the displayed base/)
  assert.equal(app.store.list('workspaces').length, workspaceCount)

  const current = await app.command('task.base-preview', selection)
  assert.notEqual(current.headSha, previous.headSha)
  const task = await app.command('task.create', { ...input, baseChoiceDigest: current.digest })
  assert.equal(task.status, 'draft')
  assert.equal(task.executionSkill, 'repo-special')
  assert.equal(task.implementationBase.digest, current.digest)
  assert.equal(app.store.list('workspaces').length, workspaceCount + 1)
  assert.equal(git(task.cwd, ['rev-parse', 'HEAD']), current.headSha)
})

test('PR publication binds exact remote head and reuses only an identical existing draft',async t=>{
  const sut=makeSut(t),task=paused(sut)
  const publication={id:'publication',taskId:task.id,status:'published',baseline:task.baseline,remote:'https://github.com/fixture/repo.git',branch:'feature/fixture',head:git(task.cwd,['rev-parse','HEAD'])};sut.app.store.put('publications',publication)
  const draft={url:'https://github.com/fixture/repo/pull/1',title:'Fixture title',body:'Fixture body',headRefOid:publication.head,
    headRefName:publication.branch,baseRefName:'develop',state:'OPEN',isCrossRepository:false,isDraft:true}
  let response=[draft]
  const calls=[];const prs=new PullRequests(sut.app.store,sut.app.workflows,args=>{calls.push(args);return JSON.stringify(response)},()=>publication.head+'\trefs/heads/feature/fixture')
  const plan=prs.plan({publicationId:publication.id,title:'Fixture title',body:'Fixture body',baseBranch:'develop'})
  assert.equal(calls.length,0)
  assert.throws(()=>prs.publish({id:plan.id,digest:'stale',note:'Approve'}),/exact PR/)
  sut.app.store.put('pull-requests',{...plan,body:'Changed after preview'})
  assert.throws(()=>prs.publish({id:plan.id,digest:plan.digest,note:'Previous approval'}),/exact PR/)
  sut.app.store.put('pull-requests',plan)
  sut.app.store.put('publications',{...publication,branch:'different'})
  assert.throws(()=>prs.publish({id:plan.id,digest:plan.digest,note:'Previous approval'}),/publication changed/)
  assert.equal(calls.length,0)
  sut.app.store.put('publications',publication)
  for(response of [null,{},[draft,draft],...[{state:'CLOSED'},{isDraft:false},{isDraft:undefined},{isCrossRepository:true},
    {baseRefName:'main'},{headRefName:'other'},{headRefOid:'stale'},{body:'different'},{title:'different'},
    {url:'https://github.com/fixture/other/pull/1'}].map(change=>[{...draft,...change}])]){
    assert.throws(()=>prs.publish({id:plan.id,digest:plan.digest,note:'Approve'}),/Reconcile manually/)
    assert.equal(sut.app.store.get('pull-requests',plan.id).status,'pending')
  }
  assert.ok(calls.every(args=>args[1]==='list'))
  response=[draft]
  calls.length=0
  const published=prs.publish({id:plan.id,digest:plan.digest,note:'Approve fixture draft'})
  assert.equal(published.status,'published');assert.equal(calls.length,1);assert.equal(calls[0][1],'list')
})


test('server startup recovers only a dead-owner lock and preserves a live owner',t=>{
  const sut=makeSut(t),path=join(sut.root,'server.lock')
  writeFileSync(path,JSON.stringify({pid:2147483647,origin:'http://127.0.0.1:4338'}))
  acquireProcessLock(path,'http://127.0.0.1:4338')
  assert.equal(JSON.parse(readFileSync(path,'utf8')).pid,process.pid)
  assert.throws(()=>acquireProcessLock(path,'http://127.0.0.1:4338'),/still owns/)
  assert.equal(JSON.parse(readFileSync(path,'utf8')).pid,process.pid)
})


test('expected Husky hooks must be configured before committing a reviewed change',async t=>{
  const sut=makeSut(t);mkdirSync(join(sut.repository,'.husky'));writeFileSync(join(sut.repository,'.husky/pre-commit'),'exit 0')
  writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'Fixture',paths:['file.txt']}]})
  assert.equal(plan.hooks.missingSetup,true)
  const failed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve',hooksAuthorized:true})
  assert.equal(failed.status,'failed');assert.equal(git(task.cwd,['rev-parse','HEAD']),plan.head)
})

test('configured worktree hooks identify missing sourced Husky support at planning time',async t=>{
  const sut=makeSut(t), cwd=sut.repository
  mkdirSync(join(cwd,'.husky'))
  writeFileSync(join(cwd,'.husky/pre-commit'),'#!/bin/sh\n. "$(dirname -- "$0")/_/husky.sh"\n')
  git(cwd,['config','core.hooksPath','.husky'])
  writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'Fixture',paths:['file.txt']}]})
  assert.deepEqual(plan.hooks.missingHelpers,[join(cwd,'.husky/_/husky.sh')])
  assert.equal(plan.hooks.missingSetup,true)
})

test('task creation binds a project snapshot and rolls back an unreferenced remote clone on persistence failure',async t=>{
  const sut=makeSut(t)
  const pinned={id:'pinned',projectId:sut.project.id,directory:sut.repository,headSha:git(sut.repository,['rev-parse','HEAD']),baseBranch:'release/next',digest:'displayed'}
  sut.app.store.put('git-snapshots',pinned)
  const input={projectId:sut.project.id,profile:'feature',goal:'Bounded task',gitSnapshotId:pinned.id,gitSnapshotDigest:pinned.digest}
  const count=sut.app.store.list('workspaces').length
  await assert.rejects(()=>sut.app.command('task.create',{...input,gitSnapshotDigest:'stale'}),/displayed Git snapshot/)
  assert.equal(sut.app.store.list('workspaces').length,count)
  sut.app.store.put('git-snapshots',{...pinned,projectId:'another-project'})
  await assert.rejects(()=>sut.app.command('task.create',input),/displayed Git snapshot/)
  sut.app.store.put('git-snapshots',pinned)
  const created=await sut.app.command('task.create',input)
  assert.equal(created.baseBranch,'release/next');assert.equal(created.baseSha,pinned.headSha)
  assert.equal(created.reviewProvenance.digest,'displayed');assert.equal(created.status,'draft')
  const put=sut.app.store.put.bind(sut.app.store)
  sut.app.store.put=(collection,value)=>{if(collection==='tasks')throw new Error('fixture persistence failure');return put(collection,value)}
  await assert.rejects(()=>sut.app.command('task.create',input),/persistence failure/)
  assert.equal(sut.app.store.list('workspaces').length,count+1)
  assert.equal(workspaceDigest(sut.repository),workspaceDigest(sut.workspace.path))
})


test('activity uses the previewed source snapshot and rejects partial or foreign imports',async t=>{
  const sut=makeSut(t)
  const source={id:'source-fixture',projectId:sut.project.id,items:[{provider:'jira',body:'Acceptance criteria'}],errors:[]}
  sut.app.store.put('source-imports',source)
  const input={projectId:sut.project.id,profile:'question',goal:'Explain the linked requirement',sourceImportId:source.id}
  const task=await sut.app.command('task.create',input)
  assert.deepEqual(task.source,source);assert.equal(task.status,'draft');assert.equal(sut.calls.length,0)
  sut.app.store.put('source-imports',{...source,errors:[{message:'Unavailable'}]})
  await assert.rejects(()=>sut.app.command('task.create',input),/Importe todos/)
  sut.app.store.put('source-imports',{...source,projectId:'another-project'})
  await assert.rejects(()=>sut.app.command('task.create',input),/Importe todos/)
})

test('imported PR preparation checks project and GitHub repository and uses the pull ref for fork heads',async t=>{
  const sut=makeSut(t)
  git(sut.repository,['remote','add','origin','git@github.com:org/repo.git'])
  const item={provider:'github',kind:'pull',url:'https://github.com/org/repo/pull/42',pull:{base:{ref:'develop',sha:'a'.repeat(40)},head:{ref:'fork-feature',sha:'b'.repeat(40)}}}
  sut.app.store.put('source-imports',{id:'import',projectId:sut.project.id,items:[item],errors:[]})
  let observed
  const {GitDelivery}=await import('../src/git-delivery.mjs')
  const delivery=new GitDelivery(sut.app.store,sut.app.projects,sut.app.workflows)
  delivery.prepare=(input,pull)=>{observed={input,pull};return observed}
  delivery.prepareImportedPull({projectId:sut.project.id,sourceImportId:'import'})
  assert.equal(observed.pull.headRef,'refs/pull/42/head')
  assert.equal(observed.input.headBranch,'fork-feature')
  assert.throws(()=>delivery.prepareImportedPull({projectId:'foreign',sourceImportId:'import'}),/outro projeto/)
  git(sut.repository,['remote','set-url','origin','https://github.com/other/repo.git'])
  assert.throws(()=>delivery.prepareImportedPull({projectId:sut.project.id,sourceImportId:'import'}),/outro repositório/)
  git(sut.repository,['remote','set-url','origin','https://github.com/org/repo.git'])
  sut.app.store.put('source-imports',{id:'import',projectId:sut.project.id,items:[item,{...item,url:'https://github.com/org/repo/pull/43'}],errors:[]})
  assert.throws(()=>delivery.prepareImportedPull({projectId:sut.project.id,sourceImportId:'import'}),/único PR/)
  delivery.prepareImportedPull({projectId:sut.project.id,sourceImportId:'import',url:item.url})
  assert.equal(observed.pull.pullUrl,item.url)
})

test('pull snapshots fetch exact PR refs and reject changed imported SHAs',async t=>{
  const sut=makeSut(t),remote=join(sut.root,'remote.git')
  execFileSync('git',['init','--bare',remote],{stdio:'ignore'})
  git(sut.repository,['remote','add','origin',remote]);git(sut.repository,['push','origin','develop'])
  const baseSha=git(sut.repository,['rev-parse','HEAD'])
  git(sut.repository,['checkout','-b','fork-feature']);writeFileSync(join(sut.repository,'file.txt'),'fork change')
  git(sut.repository,['add','.']);git(sut.repository,['commit','-m','Fork change']);git(sut.repository,['push','origin','HEAD:refs/pull/42/head'])
  const headSha=git(sut.repository,['rev-parse','HEAD']),before=workspaceDigest(sut.repository)
  const {GitDelivery}=await import('../src/git-delivery.mjs')
  const delivery=new GitDelivery(sut.app.store,sut.app.projects,sut.app.workflows)
  const input={projectId:sut.project.id,baseBranch:'develop',headBranch:'fork-feature'}
  const pull={headRef:'refs/pull/42/head',expected:{base:{sha:baseSha},head:{sha:headSha}},sourceImportId:'import',pullUrl:'https://github.com/org/repo/pull/42'}
  const record=await delivery.prepare(input,pull)
  assert.equal(record.headSha,headSha);assert.equal(record.sourceImportId,'import')
  assert.equal(workspaceDigest(sut.repository),before)
  await assert.rejects(delivery.prepare(input,{...pull,expected:{base:{sha:baseSha},head:{sha:'0'.repeat(40)}}}),/mudou desde a importação/)
})

test('imported cards create named feature and fix branches in owned clones and preserve the source checkout',async t=>{
  const sut=makeSut(t),before=workspaceDigest(sut.repository),head=git(sut.repository,['symbolic-ref','--short','HEAD'])
  const url='https://example.atlassian.net/browse/DEMO2-9999'
  sut.app.store.put('source-imports',{id:'card-import',projectId:sut.project.id,items:[{provider:'jira',key:'DEMO2-9999',title:'Imported feature title',url}],errors:[]})
  for(const [profile,prefix] of [['feature','feature'],['hotfix','fix']]){
    const task=await sut.app.command('task.create',{projectId:sut.project.id,profile,goal:'Implement imported requirements',createWorkspace:true,revision:'develop',sourceImportId:'card-import',cardUrl:url,workspaceBranch:prefix+'/DEMO2-9999'})
    assert.equal(task.title,'Imported feature title');assert.equal(task.branch,prefix+'/DEMO2-9999')
    assert.equal(git(task.cwd,['symbolic-ref','--short','HEAD']),task.branch)
    assert.equal(task.card.key,'DEMO2-9999');assert.equal(task.status,'draft')
    assert.equal(task.baseBranch,'develop')
  }
  assert.equal(workspaceDigest(sut.repository),before)
  assert.equal(git(sut.repository,['symbolic-ref','--short','HEAD']),head)
  const count=sut.app.store.list('workspaces').length
  await assert.rejects(()=>sut.app.command('task.create',{projectId:sut.project.id,profile:'feature',goal:'Duplicate',createWorkspace:true,revision:'develop',sourceImportId:'card-import',cardUrl:url,workspaceBranch:'feature/DEMO2-9999'}),/Já existe/)
  await assert.rejects(()=>sut.app.command('task.create',{projectId:sut.project.id,profile:'hotfix',goal:'Wrong branch',createWorkspace:true,sourceImportId:'card-import',cardUrl:url,workspaceBranch:'feature/DEMO2-9999'}),/branch mudou/)
  await assert.rejects(()=>sut.app.command('task.create',{projectId:sut.project.id,profile:'feature',goal:'Foreign card',createWorkspace:true,sourceImportId:'card-import',cardUrl:'https://example.com/TEST-1',workspaceBranch:'feature/TEST-1'}),/card da importação/)
  assert.equal(sut.app.store.list('workspaces').length,count)
})

test('a single inferred card names new feature and hotfix workspaces in preview and creation', async t => {
  const { app, project, repository } = makeSut(t)
  const card = { key: 'FIX-9', title: 'Repair retries', url: 'https://fixture.atlassian.net/browse/FIX-9' }
  const sourceImportId = 'single-card'
  app.store.put('source-imports', { id: sourceImportId, projectId: project.id, links: [card.url],
    items: [{ ...card, provider: 'jira' }], errors: [] })
  const sha = git(repository, ['rev-parse', 'develop'])
  const allocateWorkspace = app.projects.workspace.bind(app.projects)
  let allocations = 0
  app.projects.workspace = (...args) => {
    allocations++
    return allocateWorkspace(...args)
  }

  for (const [profile, prefix] of [['feature', 'feature'], ['hotfix', 'fix']]) {
    const input = { projectId: project.id, sourceImportId, profile, baseOrigin: 'local', revision: 'develop',
      goal: 'Implement the imported card' }
    const branch = prefix + '/' + card.key
    const preview = await app.command('task.base-preview', input)
    assert.deepEqual(preview.card, card)
    assert.equal(preview.workspaceBranch, branch)
    assert.equal(preview.headSha, sha)
    assert.deepEqual(preview.conflicts, [])

    const count = app.store.list('workspaces').length
    const stale = await app.command('task.base-preview', { ...input, workspaceBranch: branch + '-previous' })
    const allocationsBeforeRejection = allocations
    await assert.rejects(app.command('task.create', { ...input, baseChoiceDigest: stale.digest }), /Confirm the displayed base/)
    assert.equal(allocations, allocationsBeforeRejection)
    assert.equal(app.store.list('workspaces').length, count)

    const task = await app.command('task.create', { ...input, baseChoiceDigest: preview.digest })
    assert.equal(allocations, allocationsBeforeRejection + 1)
    const workspace = app.store.get('workspaces', task.workspaceId)
    assert.deepEqual(task.card, card)
    assert.equal(task.implementationBase.digest, preview.digest)
    assert.equal(task.branch, branch)
    assert.equal(workspace.branch, branch)
    assert.equal(git(workspace.path, ['symbolic-ref', '--short', 'HEAD']), branch)
    assert.equal(git(workspace.path, ['rev-parse', 'HEAD']), sha)
  }
})

test('implementation preview and creation validate an explicit card branch suffix', async t => {
  const { app, project } = makeSut(t)
  const card = { key: 'FIX-9', title: 'Repair retries', url: 'https://fixture.atlassian.net/browse/FIX-9' }
  const sourceImportId = 'hotfix-card-branch'
  app.store.put('source-imports', { id: sourceImportId, projectId: project.id, links: [card.url],
    items: [{ ...card, provider: 'jira' }], errors: [] })
  const input = { projectId: project.id, sourceImportId, cardUrl: card.url, profile: 'hotfix',
    baseOrigin: 'local', revision: 'develop', goal: 'Implement the imported card', workspaceBranch: 'fix/FIX-9-my_change' }
  const error = /Use uma branch feature\/CARD/
  await assert.rejects(app.command('task.base-preview', input), error)
  await assert.rejects(app.command('task.create', input), error)

  const selected = { ...input, workspaceBranch: 'fix/FIX-9-my-change' }
  const preview = await app.command('task.base-preview', selected)
  assert.equal(preview.workspaceBranch, selected.workspaceBranch)
  const task = await app.command('task.create', { ...selected, baseChoiceDigest: preview.digest })
  const workspace = app.store.get('workspaces', task.workspaceId)
  assert.equal(git(workspace.path, ['symbolic-ref', '--short', 'HEAD']), selected.workspaceBranch)
})

test('implementation preview and creation enforce the explicit workspace branch length limit', async t => {
  const { app, project } = makeSut(t)
  const card = { key: 'FIX-9', title: 'Repair retries', url: 'https://fixture.atlassian.net/browse/FIX-9' }
  const sourceImportId = 'hotfix-branch-length'
  app.store.put('source-imports', { id: sourceImportId, projectId: project.id, links: [card.url],
    items: [{ ...card, provider: 'jira' }], errors: [] })
  const input = { projectId: project.id, sourceImportId, cardUrl: card.url, profile: 'hotfix',
    baseOrigin: 'local', revision: 'develop', goal: 'Implement the imported card' }

  const allocateWorkspace = app.projects.workspace.bind(app.projects)
  let allocations = 0
  app.projects.workspace = (...args) => {
    allocations++
    return allocateWorkspace(...args)
  }

  const workspaceBranch = 'fix/FIX-9-' + 'a'.repeat(140)
  const selected = { ...input, workspaceBranch }
  const preview = await app.command('task.base-preview', selected)
  assert.equal(preview.workspaceBranch, workspaceBranch)

  const tooLong = { ...input, workspaceBranch: workspaceBranch + 'a' }
  const error = /Use uma branch feature\/CARD/
  await assert.rejects(app.command('task.base-preview', tooLong), error)
  await assert.rejects(app.command('task.create', { ...tooLong, baseChoiceDigest: preview.digest }), error)
  assert.equal(allocations, 0)

  const task = await app.command('task.create', { ...selected, baseChoiceDigest: preview.digest })
  assert.equal(allocations, 1)
  const workspace = app.store.get('workspaces', task.workspaceId)
  assert.equal(git(workspace.path, ['symbolic-ref', '--short', 'HEAD']), workspaceBranch)
})

test('a direct card link supplies context for existing and new workspaces', async t => {
  const { app, project, workspace } = makeSut(t)
  const source = { provider: 'jira', key: 'FIX-9', url: 'https://fixture.atlassian.net/browse/FIX-9',
    body: 'Hotfix requested for retry handling.' }
  app.connectors.resolve = async (connectorId, url) => {
    assert.equal(connectorId, 'fixture')
    assert.equal(url, source.url)
    return source
  }
  const input = { projectId: project.id, profile: 'hotfix', goal: 'Review the linked issue',
    connectorId: 'fixture', sourceUrl: source.url }
  const count = app.store.list('workspaces').length
  await assert.rejects(app.command('task.create', input), /select an explicit local revision/i)
  assert.equal(app.store.list('workspaces').length, count)
  const task = await app.command('task.create', { ...input, workspaceId: workspace.id })
  assert.equal(task.workspaceId, workspace.id)
  assert.equal(task.cwd, workspace.path)
  assert.deepEqual(task.source, source)
  assert.equal(task.status, 'draft')
  assert.equal(app.store.list('workspaces').length, count)

  const created = await app.command('task.create', { ...input, createWorkspace: true, revision: 'develop' })
  assert.equal(created.profile, 'hotfix')
  assert.deepEqual(created.source, source)
  assert.equal(git(created.cwd, ['rev-parse', 'HEAD']), git(workspace.path, ['rev-parse', 'HEAD']))
  assert.equal(app.store.list('workspaces').length, count + 1)
})

test('named branch rejects an existing source branch without replacing it',async t=>{
  const sut=makeSut(t);git(sut.repository,['branch','feature/TEST-999'])
  const before=git(sut.repository,['rev-parse','feature/TEST-999']),count=sut.app.store.list('workspaces').length
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-999'),/branch já existe/)
  assert.equal(git(sut.repository,['rev-parse','feature/TEST-999']),before)
  assert.equal(sut.app.store.list('workspaces').length,count)
})

test('uploaded images pass through task creation as private immutable evidence',async t=>{
  const sut=makeSut(t),content=Buffer.from([137,80,78,71,13,10,26,10,0])
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'question',goal:'Investigate email images',images:[{name:'../../email.png',base64:content.toString('base64')}]})
  assert.equal(task.images.length,1);assert.equal(task.images[0].name,'../../email.png')
  assert.ok(task.images[0].path.startsWith(join(sut.app.store.root,'images')+'/'))
  assert.deepEqual(readFileSync(imagePaths(task)[0]),content)
  assert.throws(()=>attachImages(sut.app.store,[{name:'x.png',base64:'not base64'}]),/encoding/)
  assert.throws(()=>attachImages(sut.app.store,[{name:'x.png',base64:Buffer.from('text').toString('base64')}]),/PNG/)
  assert.throws(()=>attachImages(sut.app.store,Array(6).fill({name:'x.png',base64:content.toString('base64')})),/five/)
})

test('code reference records actual checkout independently of comparison base and preserves historical tasks',async t=>{
  const sut=makeSut(t)
  git(sut.repository,['checkout','-b','main'])
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'question',goal:'Investigate actual checkout',revision:'develop'})
  assert.equal(task.baseBranch,'develop');assert.equal(task.codeReference.branch,'main')
  assert.equal(task.codeReference.commit,task.baseSha);assert.equal(task.codeReference.dirty,false)
  const overview=await sut.app.command('overview')
  assert.equal(overview.projects[0].currentCheckout.branch,'main')
  git(sut.repository,['checkout','--detach'])
  writeFileSync(join(sut.repository,'file.txt'),'local changes')
  const view=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(view.task.codeReference.branch,'main');assert.equal(view.currentCheckout.branch,null);assert.equal(view.currentCheckout.dirty,true)
  delete task.codeReference;sut.app.store.put('tasks',task)
  const historical=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(historical.task.codeReference,undefined);assert.equal(sut.app.store.get('tasks',task.id).codeReference,undefined)
})

function retainedDelivery(sut){
  const task=paused(sut,'revision_required')
  const none={status:'not_applicable',reason:'Fixture',paths:[],targets:[],evidence:['file.txt']}
  task.plan={paths:['file.txt'],documentation:{openApi:none,other:none},instructionDigest:sut.app.store.get('snapshots',task.snapshotId).digest,baseline:task.baseline}
  task.plan.digest=digest(task.plan);task.plan.approval={digest:task.plan.digest,note:'Approved fixture scope'}
  task.stage='execute';task.stageIndex=1;task.tokens=1200;task.limits.tokens=1000;task.attempts=2
  task.error='A etapa informou trabalho pendente. Confira os desvios e crie uma continuação.'
  task.results=[{stage:'execute',baseline:task.baseline,result:result({deliveryDetails:{completedItems:['Proposed file'],deviations:[],remainingWork:['Host application','External CI']},proposals:[{title:'Fixture edit',reason:'Approved scope',changes:[{path:'file.txt',content:'after'}]}]})}]
  sut.app.store.put('tasks',task);return task
}
const recoveryInput=(task,packet)=>({taskId:task.id,digest:packet.digest,confirmComplete:true,acceptRuntime:true,note:'Reviewed completed proposal and external pending items',classifications:['host_approval','external_validation'],limits:{tokens:2000}})

test('a missing single-file output can be restored only against its recorded hash and approved path', async t => {
  const sut = makeSut(t), task = retainedDelivery(sut)
  const output = task.results.at(-1).result
  output.paths = ['file.txt']
  output.proposals = []
  output.deliveryDetails.completedItems = ['Prepared UTF-8 content, SHA-256 ' + digest('after')]
  sut.app.store.put('tasks', task)
  const input = { taskId: task.id, restoredFile: { path: 'file.txt', content: 'after' } }
  await assert.rejects(sut.app.command('task.recovery-preview', { ...input, restoredFile: { path: 'other', content: 'after' } }), /single missing file/)
  await assert.rejects(sut.app.command('task.recovery-preview', { ...input, restoredFile: { path: 'file.txt', content: 'changed' } }), /SHA-256/)
  const packet = await sut.app.command('task.recovery-preview', input)
  const recovered = await sut.app.command('task.recover-delivery', { ...recoveryInput(task, packet), ...input })
  assert.equal(recovered.status, 'awaiting_changes_approval')
  assert.deepEqual(recovered.results, task.results)
  assert.equal(readFileSync(join(task.cwd, 'file.txt'), 'utf8'), 'before')
})

test('retained delivery recovery preserves unlimited accounting and rejects a lower threshold',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.limits.tokens='unlimited'
  task.limits.tokenPolicy='pause_before_call'
  task.tokens=12000000
  sut.app.store.put('tasks',task)
  const packet=await sut.app.command('task.recovery-preview',{taskId:task.id})
  const input=recoveryInput(task,packet)
  await assert.rejects(sut.app.command('task.recover-delivery',input),/only increase/)
  await assert.rejects(sut.app.command('task.recover-delivery',{...input,digest:'expired',limits:{}}),/preview changed/)
  assert.equal(sut.app.store.get('tasks',task.id).status,'revision_required')
  const recovered=await sut.app.command('task.recover-delivery',{...input,limits:{}})
  assert.equal(recovered.status,'awaiting_changes_approval')
  assert.equal(recovered.limits.tokens,'unlimited')
  assert.equal(recovered.tokens,12000000)
  assert.equal(recovered.attempts,task.attempts)
  assert.deepEqual(recovered.results,task.results)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
  const view=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(view.usage.warningMilestone,0)
  assert.equal(view.budget.projection.risks.tokens,false)
  assert.equal(view.budget.exhausted,false)
})

test('retained delivery recovery preserves activity, evidence and counters and requires separate file approval',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.runtime={digest:'older-runner'}
  task.workspaceValidation={version:1,status:'pending'}
  sut.app.store.put('tasks',task)
  const packet=await sut.app.command('task.recovery-preview',{taskId:task.id})
  const {report}=await sut.app.workflows.workspaceDependencies.check(sut.app.store.get('tasks',task.id))
  assert.equal(report.status,'checked')
  assert.equal((await sut.app.command('task.recovery-preview',{taskId:task.id})).digest,packet.digest)
  assert.equal(packet.runtimeChanged,true);assert.equal(packet.proposals[0].changes[0].before,'before')
  assert.equal(sut.app.store.list('proposals').length,0)
  await assert.rejects(sut.app.command('task.recover-delivery',{...recoveryInput(task,packet),acceptRuntime:false}),/runner change/)
  await assert.rejects(sut.app.command('task.recover-delivery',{...recoveryInput(task,packet),classifications:['unfinished','external_validation']}),/Classify/)
  const recovered=await sut.app.command('task.recover-delivery',recoveryInput(task,packet))
  assert.equal(recovered.id,task.id);assert.equal(recovered.workspaceId,task.workspaceId);assert.equal(recovered.status,'awaiting_changes_approval')
  assert.deepEqual(recovered.results,task.results);assert.equal(recovered.tokens,1200);assert.equal(recovered.attempts,2)
  assert.equal(recovered.limits.tokens,2000);assert.equal(recovered.recoveryDecisions[0].previousRuntime.digest,'older-runner')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before');assert.equal(sut.calls.length,0)
  await assert.rejects(sut.app.command('task.recover-delivery',recoveryInput(task,packet)),/stopped standalone/)
  const proposal=sut.app.store.get('proposals',recovered.proposalIds[0])
  await assert.rejects(sut.app.command('proposal.decide',{id:proposal.id,decision:'approve',digest:'stale',note:'Reviewed'}),/changed/)
  sut.app.workflows.closing=true
  await sut.app.command('proposal.decide',{id:proposal.id,decision:'approve',digest:proposal.digest,note:'Approve exact fixture diff'})
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'after')
})

test('recovery rejects stale previews, changed files, changed plans and rejected proposal decisions',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  const packet=await sut.app.command('task.recovery-preview',{taskId:task.id})
  task.results[0].result.summary='Changed result';sut.app.store.put('tasks',task)
  await assert.rejects(sut.app.command('task.recover-delivery',recoveryInput(task,packet)),/preview changed/)
  writeFileSync(join(task.cwd,'file.txt'),'external edit')
  await assert.rejects(sut.app.command('task.recovery-preview',{taskId:task.id}),/Workspace changed/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  task.plan.paths.push('other.txt');sut.app.store.put('tasks',task)
  await assert.rejects(sut.app.command('task.recovery-preview',{taskId:task.id}),/approved plan changed/)
  task.plan.paths.pop();sut.app.store.put('tasks',task)
  sut.app.store.put('proposals',{id:'rejected',taskId:task.id,status:'rejected'})
  await assert.rejects(sut.app.command('task.recovery-preview',{taskId:task.id}),/decisions must not be bypassed/)
})

test('recovery validates all proposals before persistence and rolls back failed preparation',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.results[0].result.proposals.push({title:'Outside scope',reason:'Invalid fixture',changes:[{path:'outside.txt',content:'bad'}]});sut.app.store.put('tasks',task)
  await assert.rejects(sut.app.command('task.recovery-preview',{taskId:task.id}),/outside the approved plan/)
  assert.equal(sut.app.store.list('proposals').length,0)
  task.results[0].result.proposals.pop();sut.app.store.put('tasks',task)
  const packet=await sut.app.command('task.recovery-preview',{taskId:task.id}),put=sut.app.store.put.bind(sut.app.store)
  sut.app.store.put=(collection,value)=>{if(collection==='tasks')throw new Error('Fixture persistence failure');return put(collection,value)}
  await assert.rejects(sut.app.command('task.recover-delivery',recoveryInput(task,packet)),/persistence failure/)
  sut.app.store.put=put
  assert.equal(sut.app.store.list('proposals').length,0);assert.equal(sut.app.store.get('tasks',task.id).status,'revision_required')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('budget increases bind the displayed usage and do not restart or erase exhausted tasks',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  const view=await sut.app.command('task.inspect',{id:task.id})
  await assert.rejects(sut.app.command('task.budget',{taskId:task.id,digest:view.budget.digest,limits:{tokens:500},note:'Lower'}),/only increase/)
  const updated=await sut.app.command('task.budget',{taskId:task.id,digest:view.budget.digest,limits:{tokens:2000,maxAttempts:15},note:'More room for remaining stages'})
  assert.equal(updated.tokens,1200);assert.equal(updated.status,'revision_required');assert.equal(sut.calls.length,0)
  await assert.rejects(sut.app.command('task.budget',{taskId:task.id,digest:view.budget.digest,limits:{tokens:3000},note:'Stale'}),/Budget changed/)
  updated.status='running';sut.app.store.put('tasks',updated)
  await assert.rejects(sut.app.command('task.budget',{taskId:task.id,digest:view.budget.digest,limits:{tokens:3000},note:'Active'}),/paused/)
})

test('operator can select a cache-aware budget without resetting consumption or automatically resuming',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.results[0].usage={input_tokens:1100,cached_input_tokens:1000,output_tokens:100};sut.app.store.put('tasks',task)
  const before=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(before.budget.exhausted,false)
  await sut.app.command('task.budget',{taskId:task.id,digest:before.budget.digest,limits:{tokenBasis:'uncached_output'},note:'Use verified cache-aware counting'})
  const after=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(after.budget.exhausted,false);assert.equal(after.usage.budgetTokens,200);assert.equal(after.task.tokens,1200)
  assert.equal(after.task.status,'revision_required');assert.equal(sut.calls.length,0)
  sut.app.workflows.closing=true;after.task.status='draft';sut.app.store.put('tasks',after.task)
  const queued=await sut.app.command('task.start',{id:task.id});assert.equal(queued.status,'queued');assert.equal(sut.calls.length,0)
})

test('exceeding tokens never blocks admission or recovery but exhausted stages still block',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.tokens=2000000;sut.app.store.put('tasks',task)
  const packet=await sut.app.command('task.recovery-preview',{taskId:task.id})
  assert.equal(packet.budget.exhausted,false);assert.equal(packet.budget.usage.warningMilestone,2)
  const input=recoveryInput(task,packet);delete input.limits
  const recovered=await sut.app.command('task.recover-delivery',input)
  assert.equal(recovered.limits.tokens,1000);assert.equal(recovered.status,'awaiting_changes_approval')
  recovered.status='draft';sut.app.store.put('tasks',recovered);sut.app.workflows.closing=true
  const queued=await sut.app.command('task.start',{id:task.id});assert.equal(queued.status,'queued')
  queued.status='draft';queued.attempts=queued.limits.maxAttempts;sut.app.store.put('tasks',queued)
  await assert.rejects(sut.app.command('task.start',{id:task.id}),/stage limit exhausted/)
})

test('explicit documentation retry keeps same workspace and approvals and rejects stale authorization',async t=>{
  const sut=makeSut(t),task=retainedDelivery(sut)
  task.status='failed';task.stage='documentation-check';task.stageIndex=task.stages.indexOf(task.stage);task.error='Non-applicable documentation cannot schedule targets.';task.runtime={digest:'prior-runner'}
  sut.app.store.put('tasks',task);sut.app.workflows.closing=true
  const packet=await sut.app.command('task.documentation-retry-preview',{taskId:task.id})
  await assert.rejects(sut.app.command('task.retry-documentation',{taskId:task.id,digest:'stale',acceptRuntime:true,note:'Retry only documentation'}),/Confirm/)
  const retried=await sut.app.command('task.retry-documentation',{taskId:task.id,digest:packet.digest,acceptRuntime:true,note:'Operator requested correction and continuation'})
  assert.equal(retried.status,'queued');assert.equal(retried.stage,'documentation-check');assert.equal(retried.workspaceId,task.workspaceId)
  assert.deepEqual(retried.plan,task.plan);assert.deepEqual(retried.results,task.results);assert.equal(retried.attempts,task.attempts)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before');assert.equal(sut.calls.length,0)
  await assert.rejects(sut.app.command('task.retry-documentation',{taskId:task.id,digest:packet.digest,acceptRuntime:true,note:'Replay'}),/paused/)
})

test('resume a retained current assessment without repeating it or admitting new writes', async t => {
  const sut = makeSut(t), task = retainedDelivery(sut)
  task.stage = 'documentation-check'
  task.stageIndex = task.stages.indexOf(task.stage)
  task.error = 'Documentation scope expanded. Create a continuation and approve a revised plan before any documentation write.'
  const openApi = {status:'required', paths:['api.yaml'], targets:['GET /items'], reason:'Checked schema', evidence:['api.yaml']}
  const assessment = result({paths:['api.yaml'], uncertainties:[], documentation:{openApi, other:task.plan.documentation.other}})
  task.results.push({stage:task.stage, baseline:task.baseline, result:assessment})
  sut.app.store.put('tasks',task)
  const input = {taskId:task.id}
  await assert.rejects(sut.app.command('task.documentation-retry-preview',input), /scope decision/)
  openApi.status = 'current'
  sut.app.store.put('tasks',task)
  sut.app.workflows.closing = true
  const preview = await sut.app.command('task.documentation-retry-preview',input)
  assert.equal(preview.reuseAssessment,true)
  const resumed = await sut.app.command('task.retry-documentation',{...input,digest:preview.digest,acceptRuntime:true,note:'Use verified assessment'})
  assert.equal(resumed.stage,'quality')
  assert.deepEqual(resumed.plan,task.plan)
  assert.equal(resumed.attempts,task.attempts)
  assert.equal(sut.calls.length,0)
})

function rejectedDocumentation(sut){
  const task=retainedDelivery(sut)
  task.stage='documentation';task.stages=['plan','execute','documentation-check','documentation','quality','review'];task.stageIndex=3
  task.documentation={openApi:{status:'not_applicable',paths:[],targets:[]},other:{status:'required',paths:['file.txt'],targets:['Fixture docs']}}
  task.plan.documentation=task.documentation
  const {digest:oldDigest,approval,...plan}=task.plan;task.plan={...plan,digest:digest(plan)};task.plan.approval={...approval,digest:task.plan.digest}
  const proposal=prepareProposal(sut.app.store,task,task.project,task.cwd,{title:'Document fixture',reason:'Approved documentation',changes:[{path:'file.txt',content:'documentation'}]},['file.txt'])
  proposal.status='rejected';proposal.decision={decision:'reject',note:'Not needed for this change',digest:proposal.digest};sut.app.store.put('proposals',proposal)
  task.proposalIds=[proposal.id];sut.app.store.put('tasks',task);return {task,proposal}
}
test('explicit documentation omission advances same task and preserves rejected proposal and original plan',async t=>{
  const sut=makeSut(t),{task,proposal}=rejectedDocumentation(sut);sut.app.workflows.closing=true
  const preview=await sut.app.command('task.documentation-omit-preview',{taskId:task.id})
  await assert.rejects(sut.app.command('task.omit-documentation',{taskId:task.id,digest:'stale',note:'Continue without docs',acceptRuntime:true}),/Confirm/)
  const next=await sut.app.command('task.omit-documentation',{taskId:task.id,digest:preview.digest,note:'Operator explicitly dispenses with documentation',acceptRuntime:true})
  assert.equal(next.id,task.id);assert.equal(next.workspaceId,task.workspaceId);assert.equal(next.stage,'quality');assert.equal(next.status,'queued')
  assert.deepEqual(next.plan,task.plan);assert.equal(sut.app.store.get('proposals',proposal.id).status,'rejected')
  assert.equal(next.documentationDecisions[0].proposalDigest,proposal.digest)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before');assert.equal(sut.calls.length,0)
  await assert.rejects(sut.app.command('task.omit-documentation',{taskId:task.id,digest:preview.digest,note:'Replay',acceptRuntime:true}),/paused/)
})
test('documentation omission fails closed for changed files, implementation rejection and pending proposals',async t=>{
  const sut=makeSut(t),{task,proposal}=rejectedDocumentation(sut)
  writeFileSync(join(task.cwd,'file.txt'),'external')
  await assert.rejects(sut.app.command('task.documentation-omit-preview',{taskId:task.id}),/Workspace or stage changed/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  task.stage='execute';sut.app.store.put('tasks',task)
  await assert.rejects(sut.app.command('task.documentation-omit-preview',{taskId:task.id}),/rejected documentation/)
  task.stage='documentation';sut.app.store.put('tasks',task);proposal.status='pending';sut.app.store.put('proposals',proposal)
  await assert.rejects(sut.app.command('task.documentation-omit-preview',{taskId:task.id}),/pending proposal/)
})

function deliverySkill(sut,name){
  const task=sut.app.store.get('tasks',sut.task.id),frozen=sut.app.store.get('snapshots',task.snapshotId)
  frozen.files.push({path:`.codex/skills/${name}/SKILL.md`,content:'Fixture '+name+' procedure',digest:digest('Fixture '+name+' procedure')});frozen.digest=digest(frozen.files);sut.app.store.put('snapshots',frozen)
}

test('agent commit planning uses the frozen skill, preserves files and supports explicit exclusions',async t=>{
  const sut=makeSut(t,[{summary:'One coherent change',questions:[],groups:[{message:'fix: update fixture',paths:['file.txt'],reason:'Behavior'}],excluded:[{path:'notes.txt',reason:'Unrelated operator notes'}]}]);deliverySkill(sut,'repo-commit')
  writeFileSync(join(sut.workspace.path,'file.txt'),'after');writeFileSync(join(sut.workspace.path,'notes.txt'),'private notes');const task=paused(sut)
  const before=git(task.cwd,['rev-parse','HEAD'])
  const prepared=await sut.app.command('git.suggest',{taskId:task.id,notes:'Only the implementation'})
  assert.match(sut.calls[0].prompt,/\$repo-commit/);assert.equal(git(task.cwd,['rev-parse','HEAD']),before);assert.equal(git(task.cwd,['diff','--cached','--name-only']),'')
  const plan=sut.app.store.get('deliveries',prepared.commitPlanning.deliveryId)
  const committed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve fixture',hooksAuthorized:true})
  assert.equal(committed.status,'completed');assert.equal(git(task.cwd,['status','--porcelain']),'?? notes.txt');assert.equal(committed.completed.length,1)
})

test('ambiguous commit scope asks questions without creating an executable plan',async t=>{
  const sut=makeSut(t,[{summary:'Scope question',questions:['Include the notes?'],groups:[],excluded:[]}]);deliverySkill(sut,'repo-commit');writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const prepared=await sut.app.command('git.suggest',{taskId:task.id})
  assert.deepEqual(prepared.commitPlanning.questions,['Include the notes?']);assert.equal(sut.app.store.list('deliveries').length,0)
})

test('mutating pre-commit hooks are allowed only inside selected files and final subjects are verified',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after');const hook=join(sut.repository,'.git/hooks/pre-commit');writeFileSync(hook,'#!/bin/sh\nprintf formatted > file.txt\ngit add -- file.txt\n');chmodSync(hook,0o755);const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'fix: format fixture',paths:['file.txt']}]})
  const committed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Authorize fixture formatting hooks',hooksAuthorized:true})
  assert.equal(committed.status,'completed');assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'formatted');assert.equal(committed.completed[0].subject,'fix: format fixture')
})

test('commit delivery accepts two approved multiline messages and a ticket in the subject', async t => {
  const sut = makeSut(t)
  const cwd = sut.workspace.path
  const branch = 'feature/FIX-42'
  git(cwd, ['switch', '-c', branch])
  git(cwd, ['config', '--local', 'i18n.commitEncoding', 'ISO-8859-1'])
  git(cwd, ['config', '--local', 'i18n.logOutputEncoding', 'ISO-8859-1'])
  writeFileSync(join(cwd, 'file.txt'), 'after')
  writeFileSync(join(cwd, 'migration.sql'), 'select 1;\n')
  const hook = join(sut.repository, '.git/hooks/commit-msg')
  writeFileSync(hook, '#!/bin/sh\nsed -i "1s/^fix: /fix(FIX-42): /" "$1"\n')
  chmodSync(hook, 0o755)
  const task = paused(sut)
  sut.app.store.put('tasks', { ...task, branch })
  const trailer = 'Co-Authored-By: Fixture Contributor <coauthor@example.invalid>'
  const firstBody = `\n\nExplain the café fixture change.\n  Preserve this indentation.\n\n${trailer}`
  const secondMessage = `chore: add a migration\n\nExplain the second café fixture group.\n\n\n# Keep this comment in the approved message.\n\n${trailer}`
  const plan = await sut.app.command('git.plan', { taskId: task.id, groups: [
    { message: `fix: update fixture \t${firstBody}\n\n`, paths: ['file.txt'] },
    { message: secondMessage, paths: ['migration.sql'] },
  ] })
  const delivery = await sut.app.command('git.commit', { id: plan.id, digest: plan.digest, note: 'Approve both fixture messages', hooksAuthorized: true })
  assert.equal(delivery.status, 'completed', delivery.failureReason)
  const shas = git(cwd, ['rev-list', '--reverse', `${plan.head}..HEAD`]).split('\n')
  assert.equal(shas.length, 2)
  assert.deepEqual(delivery.completed.map(commit => commit.sha), shas)
  assert.deepEqual(delivery.completed.map(commit => commit.subject), ['fix(FIX-42): update fixture', 'chore: add a migration'])
  const messages = [`fix(FIX-42): update fixture${firstBody}`, secondMessage]
  assert.deepEqual(shas.map(sha => git(cwd, ['show', '-s', '--encoding=UTF-8', '--format=%B', sha])), messages)
  for (const [index, sha] of shas.entries()) {
    const commit = git(cwd, ['cat-file', 'commit', sha])
    assert.equal(commit.slice(commit.indexOf('\n\n') + 2), messages[index])
  }
  assert.equal(git(cwd, ['config', '--local', '--get', 'i18n.commitEncoding']), 'ISO-8859-1')
})

test('a changed commit body blocks the next group and an approved retry', async t => {
  const sut = makeSut(t)
  const cwd = sut.workspace.path
  writeFileSync(join(cwd, 'file.txt'), 'after')
  writeFileSync(join(cwd, 'migration.sql'), 'select 1;\n')
  const hook = join(sut.repository, '.git/hooks/commit-msg')
  writeFileSync(hook, '#!/bin/sh\nsed -i "s/^Approved body\\.$/Changed body./" "$1"\n')
  chmodSync(hook, 0o755)
  const task = paused(sut)
  const plan = await sut.app.command('git.plan', { taskId: task.id, groups: [
    { message: 'fix: update fixture\n\nApproved body.', paths: ['file.txt'] },
    { message: 'chore: add a migration', paths: ['migration.sql'] },
  ] })
  const commit = digest => sut.app.command('git.commit', { id: plan.id, digest, note: 'Approve fixture delivery', hooksAuthorized: true })
  const failed = await commit(plan.digest)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.failureReason, 'Final commit body differs from the approved message.')
  assert.equal(failed.completed.length, 1)
  const [{ sha, subject }] = failed.completed
  assert.equal(subject, 'fix: update fixture')
  assert.equal(git(cwd, ['show', '-s', '--format=%B', sha]), 'fix: update fixture\n\nChanged body.')
  await assert.rejects(commit(plan.digest), /exact commit/)
  const retried = await commit(failed.digest)
  assert.equal(retried.status, 'failed')
  assert.equal(retried.failureReason, failed.failureReason)
  assert.deepEqual(retried.completed, failed.completed)
  assert.equal(git(cwd, ['rev-list', `${plan.head}..HEAD`]), sha)
  assert.notEqual(sut.app.store.get('tasks', task.id).organization?.state, 'closed')
})

test('batch hook failure creates no commits and replanning preserves content while clearing only reviewed staging',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after');const hook=join(sut.repository,'.git/hooks/pre-commit');writeFileSync(hook,'#!/bin/sh\nexit 1\n');chmodSync(hook,0o755);const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'fix: fixture',paths:['file.txt']}]})
  await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Run fixture hook',hooksAuthorized:true})
  const preview=await sut.app.command('git.replan-preview',{id:plan.id})
  await assert.rejects(sut.app.command('git.replan',{id:plan.id,digest:'stale',note:'Retry'}),/displayed/)
  await sut.app.command('git.replan',{id:plan.id,digest:preview.digest,note:'Reviewed the exact failure diff'})
  assert.equal(git(task.cwd,['rev-parse','HEAD']),plan.head);assert.equal(git(task.cwd,['diff','--cached','--name-only']),'');assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'after')
})

test('PR skill prepares reusable content and Markdown requires its own exact proposal approval',async t=>{
  const draft=result({pullRequest:{title:'Fixture PR',body:'Evidence-backed fixture description'}})
  const sut=makeSut(t,[draft,draft]);deliverySkill(sut,'repo-pr-write');writeFileSync(join(sut.workspace.path,'file.txt'),'after');git(sut.workspace.path,['add','file.txt']);git(sut.workspace.path,['commit','-m','fix: fixture']);const task=paused(sut)
  const prepared=await sut.app.command('pr.draft',{taskId:task.id})
  assert.match(sut.calls[0].prompt,/\$repo-pr-write/);assert.equal(prepared.prDraft.title,'Fixture PR')
  assert.equal((await sut.app.command('pr.draft',{taskId:task.id})).prDraft.digest,prepared.prDraft.digest)
  assert.equal(sut.calls.length,1)
  await sut.app.command('pr.draft',{taskId:task.id,notes:'Include the operator check'})
  assert.equal(sut.calls.length,2)
  const proposal=await sut.app.command('pr.draft-file-preview',{taskId:task.id})
  await assert.rejects(sut.app.command('pr.save-draft',{taskId:task.id,digest:'stale',note:'Save'}),/changed/)
  await sut.app.command('pr.save-draft',{taskId:task.id,digest:proposal.digest,note:'Approve this Markdown export'})
  assert.match(readFileSync(join(task.cwd,'pr-description.md'),'utf8'),/Fixture PR/)
  assert.equal(sut.app.store.list('publications').length,0)
})

test('OpenAPI findings route directly to the documentation skill and retain its approved file boundary',async t=>{
  const sut=makeSut(t);deliverySkill(sut,'repo-openapi-docs');sut.app.workflows.closing=true
  const task=paused(sut,'awaiting_findings_decision');task.plan.documentation={openApi:{paths:['api.yml']},other:{paths:[]}};task.plan.paths=['file.txt','api.yml'];task.results=[{stage:'review',result:result({findings:[{id:'api',rootCauseKey:'api',title:'Document response',severity:'required',remediationSkill:'repo-openapi-docs',evidence:['api.yml'],recommendation:'Correct schema'}]})}];sut.app.store.put('tasks',task)
  const next=await sut.app.command('task.findings',{id:task.id,decision:'remediate',note:'Correct only the API documentation'})
  assert.equal(next.stage,'remediate');assert.equal(next.remediationSkill,'repo-openapi-docs')
  const {proposalPaths}=await import('../src/documentation.mjs');assert.deepEqual(proposalPaths(next),['api.yml'])
})

test('resolved research can resume immediately and records the explicit answer without another start',async t=>{
  const sut=makeSut(t);sut.app.workflows.closing=true;const task=paused(sut,'awaiting_answers');task.questions=['Choose environment'];checkpointQuestions(task,task.questions);sut.app.store.put('tasks',task)
  const next=await sut.app.command('question.resolve',{taskId:task.id,questionId:task.questionCheckpoints[0].id,kind:'operator_decision',note:'Production',continue:true})
  assert.equal(next.status,'queued');assert.equal(next.answers.at(-1).text,'Production')
})

test('failed commit correction stays in the same task with approved paths and renewed reviews',async t=>{
  const sut=makeSut(t);sut.app.workflows.closing=true;writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const hook=join(sut.repository,'.git/hooks/pre-commit');writeFileSync(hook,'#!/bin/sh\nexit 1\n');chmodSync(hook,0o755);const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'fix: fixture',paths:['file.txt']}]})
  await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Fixture hooks',hooksAuthorized:true})
  const preview=await sut.app.command('git.replan-preview',{id:plan.id})
  const next=await sut.app.command('git.correct-hook',{id:plan.id,digest:preview.digest,note:'Propose the smallest fixture correction',acceptRuntime:true})
  assert.equal(next.id,task.id);assert.equal(next.stage,'remediate');assert.equal(next.status,'queued');assert.deepEqual(next.hookRecovery.paths,['file.txt']);assert.equal(next.proposalIds.length,0)
})

test('hooks cannot add unapproved files and failed delivery cannot bless them through replanning',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const hook=join(sut.repository,'.git/hooks/pre-commit');writeFileSync(hook,'#!/bin/sh\nprintf outside > unrelated.txt\n');chmodSync(hook,0o755);const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'fix: fixture',paths:['file.txt']}]})
  const failed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Run fixture hooks',hooksAuthorized:true})
  assert.equal(failed.status,'failed');assert.equal(git(task.cwd,['rev-parse','HEAD']),plan.head)
  await assert.rejects(sut.app.command('git.replan-preview',{id:plan.id}),/Unexpected changed files/)
})

test('skill approval wording becomes a pending commit plan, never an approval or a blocking scope question',async t=>{
  const sut=makeSut(t,[{summary:'Prepared',questions:['aprovar plano de commits: yes/no'],groups:[{message:'fix: fixture',paths:['file.txt'],reason:'Bounded'}],excluded:[]}]);deliverySkill(sut,'repo-commit');writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const prepared=await sut.app.command('git.suggest',{taskId:task.id})
  assert.deepEqual(prepared.commitPlanning.questions,[]);assert.deepEqual(prepared.commitPlanning.approvalRequests,['aprovar plano de commits: yes/no'])
  const plan=sut.app.store.get('deliveries',prepared.commitPlanning.deliveryId)
  assert.equal(plan.status,'pending');assert.equal(plan.approval,undefined);assert.equal(git(task.cwd,['rev-parse','HEAD']),plan.head)
})

test('retained commit plan recovery uses exact saved contents and rejects stale previews or genuine questions',async t=>{
  const sut=makeSut(t);writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  task.commitPlanning={summary:'Prepared previously',questions:['aprovar plano de commits: yes/no'],groups:[{message:'fix: retained',paths:['file.txt'],reason:'Existing plan'}],excluded:[],baseline:task.finalDigest,instructionDigest:sut.app.store.get('snapshots',task.snapshotId).digest};sut.app.store.put('tasks',task)
  const preview=await sut.app.command('git.retained-preview',{taskId:task.id})
  await assert.rejects(sut.app.command('git.prepare-retained',{taskId:task.id,digest:'stale'}),/changed/)
  const next=await sut.app.command('git.prepare-retained',{taskId:task.id,digest:preview.digest})
  const plan=sut.app.store.get('deliveries',next.commitPlanning.deliveryId)
  assert.deepEqual(plan.groups,task.commitPlanning.groups);assert.equal(plan.status,'pending');assert.equal(sut.calls.length,0);assert.equal(git(task.cwd,['diff','--cached','--name-only']),'')
  next.commitPlanning.deliveryId=null;next.commitPlanning.questions=['aprovar plano de commits: yes/no','Include unrelated files?'];sut.app.store.put('tasks',next)
  await assert.rejects(sut.app.command('git.retained-preview',{taskId:task.id}),/scope questions/)
})

test('answering a scope question and revising its plan preserves unrelated open questions', async t => {
  const sut = makeSut(t)
  const task = paused(sut,'awaiting_answers')
  task.questions = ['Expand contract files?', 'Which consumer?']
  checkpointQuestions(task,task.questions)
  sut.app.store.put('tasks',task)
  const [scope, other] = task.questionCheckpoints
  const input = {taskId:task.id, digest:task.plan.digest, questionId:scope.id, note:'Include the contract file.', continue:true}
  const revised = await sut.app.command('task.revise-plan',input)
  assert.equal(revised.plan,null)
  assert.equal(revised.stage,'plan')
  assert.equal(revised.status,'awaiting_answers')
  assert.deepEqual(revised.questions,[other.text])
  assert.deepEqual(revised.questionCheckpoints.map(item=>item.status),['resolved','open'])
  assert.equal(revised.answers.find(item=>item.questions.includes(scope.text)).text,input.note)
  await assert.rejects(sut.app.command('task.revise-plan',input),/changed/)
})

test('hunk preview uses immutable CRLF snapshots and revision refuses changed workspace files', async t => {
  const sut = makeSut(t)
  const file = join(sut.workspace.path,'file.txt')
  writeFileSync(file,'first\r\nkeep\r\nlast')
  const task = paused(sut,'awaiting_changes_approval')
  const proposal = prepareProposal(sut.app.store,task,task.project,task.cwd,{
    title:'Two edits',reason:'Fixture',changes:[{path:'file.txt',content:'FIRST\r\nkeep\r\nLAST'}],
  },task.plan.paths)
  task.proposalIds=[proposal.id];sut.app.store.put('tasks',task)
  const preview = await sut.app.command('proposal.hunks',{id:proposal.id,digest:proposal.digest})
  assert.deepEqual(preview[0].hunks,[
    {beforeStart:0,removed:1,afterStart:0,added:1},{beforeStart:2,removed:1,afterStart:2,added:1},
  ])
  const input={id:proposal.id,digest:proposal.digest,changes:[{path:'file.txt',content:'FIRST\r\nkeep\r\nlast'}],note:'Keep first hunk'}
  await assert.rejects(sut.app.command('proposal.revise',{...input,digest:'stale'}),/changed/)
  writeFileSync(file,'operator edit')
  await assert.rejects(sut.app.command('proposal.revise',input),/changed/)
  writeFileSync(file,'first\r\nkeep\r\nlast')
  const revision=await sut.app.command('proposal.revise',input)
  assert.notEqual(revision.digest,proposal.digest)
  assert.equal(readFileSync(file,'utf8'),'first\r\nkeep\r\nlast')
  await assert.rejects(sut.app.command('proposal.decide',{...input,decision:'approve'}),/no longer pending/)
})

test('delivery summary groups only linked project activities and preserves independent statuses', async t => {
  const sut=makeSut(t);const parent=paused(sut,'failed')
  const child=await sut.app.command('task.create',{projectId:parent.projectId,workspaceId:parent.workspaceId,parentTaskId:parent.id,profile:'question',goal:'Inspect implementation'})
  await sut.app.command('task.create',{projectId:parent.projectId,workspaceId:parent.workspaceId,profile:'question',goal:'Unrelated inquiry'})
  const {delivery}=await sut.app.command('task.inspect',{id:child.id})
  assert.deepEqual(delivery.activities.map(item=>[item.id,item.status]),[[parent.id,'failed'],[child.id,'draft']])
  assert.equal(delivery.approvedPlans,1)
  assert.equal(delivery.firstEvidenceAt,null)
})

test('plain and dollar-prefixed commit requests resolve only against a fresh frozen review', async t => {
  const sut=makeSut(t)
  deliverySkill(sut,'repo-commit')
  const task=paused(sut)
  task.project.automaticRouting=true
  task.project.reasoning='auto'
  sut.app.store.put('tasks',task)
  const resolve=skill=>sut.app.command('skill.resolve',{skill,cwd:task.cwd})
  const route=await resolve('repo-commit')
  assert.deepEqual(route,await resolve('$repo-commit'))
  assert.equal(route.command,'git.suggest')
  assert.equal(route.runtime.model,null)
  assert.equal(route.runtime.source,'automatic')
  assert.equal(route.runtime.reason,'delivery')
  assert.equal(route.runtime.reasoning,'low')
  assert.equal(sut.calls.length,0)
  writeFileSync(join(task.cwd,'file.txt'),'changed after review')
  assert.equal((await resolve('repo-commit')).command,undefined)
  await assert.rejects(resolve('use repo-commit'),/exact/)
})

test('lint preflight checks the root declaration before reading dependency inventory', async t => {
  const {app,project,repository,workspace} = makeSut(t)
  for (const [cwd,workspaceId] of [[repository,undefined],[workspace.path,workspace.id]]) {
    const check = () => app.command('lint.preflight',{projectId:project.id,workspaceId})
    const manifest = join(cwd,'package.json')
    writeFileSync(join(cwd,'pnpm-workspace.yaml'),"{packages: ['apps/*']}\n")
    writeFileSync(manifest,'{}')
    assert.deepEqual(await check(),{status:'not_declared'})
    writeFileSync(manifest,'{"devDependencies":{"eslint":"8.57.1"}}')
    assert.deepEqual(await check(),{status:'no_verified_installation',reason:'invalid_dependency_inputs'})
  }
})

test('lint preflight checks the declared plugin before selecting an ESLint executable', async t => {
  const sut=makeSut(t),cwd=sut.repository
  const check=()=>sut.app.command('lint.preflight',{projectId:sut.project.id,workspaceId:sut.workspace.id})
  assert.deepEqual(await check(),{status:'not_declared'})
  const put=(dir,file,data)=>{mkdirSync(join(cwd,dir),{recursive:true});writeFileSync(join(cwd,dir,file),data)}
  put('.','package.json',JSON.stringify({devDependencies:{eslint:'8.57.1','@typescript-eslint/parser':'7.18.0'}}))
  writeFileSync(join(sut.workspace.path,'package.json'),readFileSync(join(cwd,'package.json')))
  put('node_modules/.bin','eslint','fixture')
  chmodSync(join(cwd,'node_modules/.bin/eslint'),0o755)
  put('node_modules/eslint','package.json','{"version":"8.57.1"}')
  put('node_modules/@typescript-eslint/parser','package.json','{"version":"8.72.0"}')
  assert.deepEqual(await check(),{status:'no_verified_installation',reason:'unverified_packages'})
  put('node_modules/@typescript-eslint/parser','package.json','{"version":"7.18.0"}')
  assert.deepEqual(await check(),{status:'matched',eslintVersion:'8.57.1',
    packages:{eslint:'8.57.1','@typescript-eslint/parser':'7.18.0'}})

  for (const lockfile of ['npm-shrinkwrap.json','package-lock.json']) {
    const paths = [cwd,sut.workspace.path].map(root=>join(root,lockfile))
    for (const path of paths) writeFileSync(path,'fixture-private-lockfile-marker')
    assert.deepEqual(await check(),{status:'no_verified_installation',reason:'invalid_dependency_inputs'},lockfile)
    for (const path of paths) rmSync(path)
  }
})

test('project and activity commands validate their Codex speed selections and freeze stage settings', async t=>{
  const {app,project}=makeSut(t)
  const legacy={...project,stageModels:{answer:{reasoning:'low',serviceTier:'fast'}}}
  app.store.put('projects',legacy)
  const create={projectId:project.id,profile:'question',goal:'Explain the fixture',provider:'codex'}
  const inspect=async id=>(await app.command('task.inspect',{id})).modelPreview.find(row=>row.stage==='answer')
  const oldTask=await app.command('task.create',create)
  assert.equal((await inspect(oldTask.id)).serviceTier,'default')
  const {stageModels: _, ...projectSettings}=project
  const saved=await app.command('project.save',{...projectSettings,autoConduct:true})
  assert.equal(saved.stageModels.answer.reasoning,'low')
  assert.equal(saved.stageModels.answer.serviceTier,undefined)
  for(const serviceTier of ['priority','FAST','',null]) {
    await assert.rejects(app.command('project.save',{...saved,stageModels:{answer:{serviceTier}}}),/Invalid service tier/)
    await assert.rejects(app.command('task.create',{...create,activityModel:{serviceTier}}),/Invalid service tier/)
  }
  assert.deepEqual(app.store.get('projects',project.id),saved)
  const routed = await app.command('project.save',{...saved,stageModels:{answer:{serviceTier:'fast'},review:{reasoning:'low'}}})
  const activity=await app.command('task.create',{...create,activityModel:{serviceTier:'default'}})
  assert.equal((await inspect(activity.id)).serviceTier,'default')
  await assert.rejects(app.command('task.model',{id:activity.id,activityModel:{serviceTier:'FAST'}}),/Invalid service tier/)
  assert.equal((await inspect(activity.id)).requestedServiceTier,'default')
  await app.command('task.model',{id:activity.id,activityModel:{}})
  assert.equal((await inspect(activity.id)).serviceTier,'fast')
  assert.equal((await inspect(oldTask.id)).serviceTier,'default')
  const inheritSetup = { id: project.id, instructionsRef: 'develop', stageModels: null }
  const inheritedPreview = await app.command('project.setup-preview', inheritSetup)
  assert.deepEqual(inheritedPreview.settings.stageModels, routed.stageModels)
  const inheritedProject = await app.command('project.setup', { ...inheritSetup, digest: inheritedPreview.digest })
  assert.deepEqual(inheritedProject.stageModels, routed.stageModels)

  const setup={id:project.id,instructionsRef:'develop',stageModels:{answer:{serviceTier:'default'}}}
  const preview=await app.command('project.setup-preview',setup)
  assert.equal(preview.settings.stageModels.answer.serviceTier,'default')
  const changed={...setup,stageModels:{answer:{serviceTier:'fast'}}}
  await assert.rejects(app.command('project.setup-preview',{...setup,stageModels:{answer:{serviceTier:null}}}),/Invalid service tier/)
  await assert.rejects(app.command('project.setup',{...changed,digest:preview.digest}),/configuração mudou/)
  const configured=await app.command('project.setup',{...setup,digest:preview.digest})
  assert.equal(configured.stageModels.answer.serviceTier,'default')
  assert.equal((await inspect(activity.id)).serviceTier,'fast')

  const { worktree, ...settings } = configured
  assert.ok(worktree)
  const updated = await app.command('project.save', { ...settings, autoConduct: false })
  assert.equal(updated.autoConduct, false)
  assert.deepEqual(updated.worktree, worktree)
  assert.deepEqual(app.store.get('projects', project.id), updated)
})

test('inspected activity model settings round-trip and only an explicit tier configures speed', async t => {
  const { app, task: { id } } = makeSut(t)
  const configure = activityModel => app.command('task.model', { id, activityModel })
  const inspect = () => app.command('task.inspect', { id })
  const settings = { model: 'fixture-model', reasoning: 'low', serviceTier: 'fast' }
  await configure(settings)
  const first = await inspect()
  assert.deepEqual(first.task.project.activityModel, { ...settings, serviceTierConfigured: true })
  await configure(first.task.project.activityModel)
  const roundTrip = await inspect()
  assert.deepEqual(roundTrip.task.project.activityModel, first.task.project.activityModel)
  assert.deepEqual(roundTrip.modelPreview, first.modelPreview)
  const answer = view => view.modelPreview.find(row => row.stage === 'answer')
  assert.equal(answer(roundTrip).model, settings.model)
  assert.equal(answer(roundTrip).reasoning, 'low')
  assert.equal(answer(roundTrip).serviceTier, 'fast')

  await configure({ serviceTierConfigured: true })
  const unconfigured = await inspect()
  assert.equal(unconfigured.task.project.activityModel, undefined)
  assert.equal(answer(unconfigured).requestedServiceTier, null)

  await configure({ ...settings, serviceTierConfigured: false })
  assert.deepEqual((await inspect()).task.project.activityModel, first.task.project.activityModel)
  await assert.rejects(configure({ serviceTier: 'invalid', serviceTierConfigured: false }), /Invalid service tier/)
  await assert.rejects(configure({ ...settings, unexpected: true }), /Invalid activity model settings/)
  assert.deepEqual((await inspect()).task.project.activityModel, first.task.project.activityModel)
})

test('scheduled model settings can be sent back to task.model', async t => {
  const { app, task } = makeSut(t)
  const { id } = task
  task.status = 'queued'
  app.store.put('tasks', task)

  const inspect = async () => (await app.command('task.inspect', { id })).scheduledModel
  assert.equal(await inspect(), undefined)
  const settings = { model: 'fixture-model', reasoning: 'low', serviceTier: 'fast' }
  await app.command('task.model', { id, activityModel: settings })
  const scheduledModel = await inspect()
  assert.deepEqual(scheduledModel, settings)
  await app.command('task.model', { id, activityModel: scheduledModel })
  assert.deepEqual(await inspect(), settings)

  await app.command('task.model', { id, activityModel: {} })
  assert.deepEqual(await inspect(), {})
})

test('custom skill previews use the provider of each frozen step', async t => {
  const { app, project, repository } = makeSut(t)
  const directory = join(repository, '.codex/skills/fixture')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'SKILL.md'), 'Read the fixture and report what it does.')
  const stage = 'skill:fixture'
  await app.command('project.save', {
    ...project, instructionPaths: ['AGENTS.md', '.codex/skills'],
    stageModels: { [stage]: { serviceTier: 'fast' } },
  })
  await app.command('project.custom-activities', {
    id: project.id, action: 'upsert',
    activity: { id: 'fixture-flow', label: 'Fixture flow', target: 'read', steps: [
      { stage, provider: 'codex', label: 'Fixture Codex', model: 'gpt-6.2-astra', reasoning: 'high' },
      { stage, provider: 'claude', label: 'Fixture Claude', model: 'sonnet', reasoning: 'low' },
    ] },
  })

  const overview = await app.command('overview', { view: 'dashboard' })
  const projectRows = overview.projects.find(item => item.id === project.id).modelPreviews.yellow
  assert.equal(projectRows.find(row => row.stage === stage && !row.customActivityId).requestedServiceTier, 'fast')

  const task = await app.command('task.create', { projectId: project.id, profile: 'custom:fixture-flow', goal: 'Explain the fixture' })
  const { modelPreview } = await app.command('task.inspect', { id: task.id })
  const rows = modelPreview.filter(row => row.stage === stage)
  const runtime = ({ stageIndex, label, provider, model, reasoning, serviceTier }) =>
    [stageIndex, label, provider, model, reasoning, serviceTier]
  assert.deepEqual(rows.map(runtime), [
    [0, 'Fixture Codex', 'codex', 'gpt-6.2-astra', 'high', 'fast'],
    [1, 'Fixture Claude', 'claude', 'sonnet', 'low', null],
  ])
  assert.deepEqual(projectRows.filter(row => row.customActivityId === 'fixture-flow').map(runtime), rows.map(runtime))
  assert.deepEqual(rows.map(({ stageIndex, provider, requestedServiceTier, serviceTier, serviceTierApplied }) =>
    [stageIndex, provider, requestedServiceTier, serviceTier, serviceTierApplied]), [
    [0, 'codex', 'fast', 'fast', true],
    [1, 'claude', 'fast', null, false],
  ])
})

test('overview, frozen activity, continuation and execution agree after a primary change', async t => {
  const sut = makeSut(t, [result({ answerDetails: {
    shortAnswer: 'The fixture file contains before.',
    evidence: ['file.txt'], assumptions: [], unverified: [],
    recommendation: 'Use file.txt as the fixture baseline.',
  } })])
  const { app, project } = sut
  const route = await app.command('factory.routing.preview', {
    mode: 'primary', defaultProvider: 'gemini', defaultModel: 'fixture-main', providers: ['gemini'],
    stages: { answer: { reasoning: 'low' } },
  })
  await app.command('factory.routing.apply', { digest: route.digest })
  const overview = await app.command('overview', { view: 'dashboard' })
  const row = overview.projects.find(item => item.id === project.id).modelPreviews.yellow.find(item => item.stage === 'answer')
  const input = { projectId: project.id, profile: 'question', goal: 'Explain the fixture', risk: 'yellow' }
  const task = await app.command('task.create', input)
  await app.command('factory.provider', { provider: 'claude' })
  const inherited = await app.command('task.continuation-model-previews', { id: task.id, projectId: project.id })
  const child = await app.command('task.create', { ...input, parentTaskId: task.id })
  const childRow = (await app.command('task.inspect', { id: child.id })).modelPreview.find(item => item.stage === 'answer')
  const fields = value => [value.provider, value.model, value.reasoning, value.serviceTier]
  assert.deepEqual(fields(row), ['gemini', 'fixture-main', 'low', null])
  assert.deepEqual(fields(inherited.yellow.find(item => item.stage === 'answer')), fields(row))
  assert.deepEqual(fields(childRow), fields(row))
  const fresh = await app.command('task.create', input)
  assert.equal(fresh.project.providerPolicy.provider, 'claude')
  assert.equal(fresh.project.providerPolicy.stageDefaults, undefined)
  task.status = 'queued'
  app.store.put('tasks', task)
  await app.workflows.perform(task, new AbortController())
  const inspected = await app.command('task.inspect', { id: task.id })
  assert.deepEqual(fields(inspected.task.results[0].requestedRuntime), fields(row))
  assert.equal(sut.calls[0].project.model, 'fixture-main')
  assert.equal(sut.calls[0].project.provider, 'gemini')
})

test('continuation previews retain the parent connection and refresh explicit local choices', async t => {
  const { app, project } = makeSut(t)
  for (const key of ['ENGINEER_FACTORY_OPENAI_BASE_URL', 'ENGINEER_FACTORY_OPENAI_MODEL']) {
    const previous = process.env[key]
    delete process.env[key]
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
  }
  const configure = model => app.command('factory.openai-compatible', { baseUrl: 'http://127.0.0.1:11434/v1', model })
  const input = { projectId: project.id, profile: 'question', goal: 'Explain the fixture', risk: 'yellow' }
  await configure('organization/first:tag')
  const parent = await app.command('task.create', { ...input, provider: 'gemini', stageProviders: { answer: 'openai-compatible' } })
  await configure('organization/second:tag')
  const previews = await app.command('task.continuation-model-previews', { id: parent.id, projectId: project.id })
  const row = previews.yellow.find(item => item.stage === 'answer')
  assert.equal(row.model, 'organization/first:tag')
  assert.equal(row.unrouted['openai-compatible'].model, 'organization/second:tag')
  const child = async overrides => {
    const created = await app.command('task.create', { ...input, parentTaskId: parent.id, ...overrides })
    const inspected = await app.command('task.inspect', { id: created.id })
    return inspected.modelPreview.find(item => item.stage === 'answer')
  }
  assert.equal((await child({})).model, row.model)
  for (const overrides of [{ provider: 'openai-compatible' }, { stageProviders: { answer: 'openai-compatible' } }]) {
    const selected = await child(overrides)
    assert.equal(selected.provider, 'openai-compatible')
    assert.equal(selected.model, row.unrouted['openai-compatible'].model)
    assert.equal(selected.reasoning, row.unrouted['openai-compatible'].reasoning)
  }
  assert.equal((await child({ stageProviders: {} })).provider, 'gemini')
  assert.equal(app.store.get('tasks', parent.id).project.providerPolicy.localModel, 'organization/first:tag')
})

test('continuations apply Codex speed according to the inherited or selected stage provider', async t => {
  const { app, project } = makeSut(t)
  const input = { projectId: project.id, profile: 'question', goal: 'Explain the fixture' }
  const route = reasoning => app.command('factory.routing.apply', {
    mode: 'manual', defaultProvider: 'codex',
    stages: { answer: { provider: 'claude', model: 'sonnet', reasoning } },
  })
  await route('high')
  const parent = await app.command('task.create', input)
  await route('low')
  await app.command('project.save', { ...project, stageModels: { answer: { serviceTier: 'fast' } } })

  const previewInput = { id: parent.id, projectId: project.id }
  await assert.rejects(app.command('task.continuation-model-previews', { ...previewInput, projectId: 'other' }), /another project/)
  const taskCount = app.store.list('tasks').length
  const previews = await app.command('task.continuation-model-previews', previewInput)
  assert.equal(app.store.list('tasks').length, taskCount)
  const { unrouted, ...inheritedRow } = previews.yellow.find(record => record.stage === 'answer')
  assert.equal(inheritedRow.model, 'sonnet')
  assert.equal(inheritedRow.reasoning, 'high')
  assert.equal(inheritedRow.requestedServiceTier, 'fast')

  const continuation = { ...input, parentTaskId: parent.id, activityModel: { serviceTier: 'fast' } }
  const preview = async input => {
    const { id } = await app.command('task.create', input)
    const { modelPreview } = await app.command('task.inspect', { id })
    return modelPreview.find(record => record.stage === 'answer')
  }

  const inherited = await preview(continuation)
  assert.equal(inherited.provider, 'claude')
  assert.equal(inherited.requestedServiceTier, 'fast')
  assert.equal(inherited.serviceTier, null)
  assert.equal(inherited.serviceTierApplied, false)
  assert.deepEqual(inherited, inheritedRow)

  const explicitClaude = await preview({ ...continuation, stageProviders: { answer: 'claude' } })
  assert.equal(explicitClaude.model, unrouted.claude.model)
  assert.equal(explicitClaude.reasoning, unrouted.claude.reasoning)
  assert.equal(explicitClaude.model, null)
  assert.equal(explicitClaude.reasoning, 'default')

  const selected = await preview({ ...continuation, stageProviders: { answer: 'codex' } })
  assert.equal(selected.provider, 'codex')
  assert.equal(selected.serviceTier, 'fast')
  assert.equal(selected.serviceTierApplied, true)
})

test('finding Q&A records rejected usage and binds accepted answers to the frozen review',async t=>{
  const sut=makeSut(t,[result({answerDetails:null}),result({})])
  const task=paused(sut,'completed')
  Object.assign(task,{target:'read',profile:'code-review',stages:['quality','review'],stage:'done'})
  task.project = { ...task.project, activityModel: { serviceTier: 'fast', serviceTierConfigured: true } }
  const f={rootCauseKey:'caller',title:'Caller changed',severity:'optional',recommendation:'Check callers',evidence:['file.txt']}
  task.results=task.stages.map(stage=>({stage,baseline:task.baseline,result:result({findings:[f]})}))
  sut.app.store.put('tasks',task)
  const report=(await sut.app.command('task.report',{id:task.id})).reviewReport
  const input={id:task.id,digest:report.digest,finding:'caller',question:'Which caller changed?'}
  await assert.rejects(sut.app.command('review.ask-finding',{...input,digest:'old'}),/parecer mudou/)
  await assert.rejects(sut.app.command('review.ask-finding',input),/Q&A está ausente/)
  const frozen=sut.app.store.get('snapshots',task.snapshotId)
  frozen.files.push({path:'.codex/skills/repo-qna/SKILL.md',content:'Frozen fixture Q&A'})
  sut.app.store.put('snapshots',frozen)

  const model = sut.app.workflows.model
  const run = model.run
  const usage = { input_tokens: 10, cached_input_tokens: 7, output_tokens: 3 }
  let attempts = 0
  model.run = async request => {
    attempts++
    if (attempts <= 2) request.onEvent({ type: 'usage', usage })
    if (attempts === 1) throw new Error('Invalid provider response')
    const outcome = await run(request)
    return attempts === 2 ? { ...outcome, usage } : outcome
  }
  await assert.rejects(sut.app.command('review.ask-finding',input), /Invalid provider response/)
  await assert.rejects(sut.app.command('review.ask-finding',input), /Answers require evidence/)
  const rejected = await sut.app.command('task.inspect', { id: task.id })
  assert.equal(rejected.task.findingAnswers?.length ?? 0, 0)
  assert.equal(rejected.reviewReport.digest, report.digest)
  assert.equal(rejected.task.findingQuestionFailures.length, 2)
  const ids = rejected.task.findingQuestionFailures.map(record => record.attemptId)
  assert.equal(new Set(ids).size, 2)
  for (const attemptId of ids) {
    const row = rejected.usage.stages.find(item => item.attemptId === attemptId)
    assert.equal(row.provider, 'codex')
    assert.equal(row.requestedServiceTier, 'fast')
    assert.equal(row.serviceTier, 'fast')
    assert.equal(row.serviceTierApplied, true)
    assert.equal(row.reason, 'finding_question_rejected')
    assert.equal(row.usage.total, 13)
  }
  assert.equal(rejected.usage.total, 26)
  assert.equal(rejected.usage.cached, 14)
  const overview = await sut.app.command('overview')
  assert.deepEqual(overview.tasks.find(item => item.id === task.id).usage, rejected.usage)

  const answer=await sut.app.command('review.ask-finding',input)
  assert.equal(answer.answer.shortAnswer,'Fixture source answer')
  assert.match(sut.calls.at(-1).prompt,/Frozen fixture Q&A/)
  assert.match(sut.calls.at(-1).prompt,/Which caller changed/)
  assert.match(sut.calls.at(-1).prompt,/Caller changed/)
  const after=await sut.app.command('task.inspect',{id:task.id})
  assert.equal(after.reviewReport.digest,report.digest)
  assert.equal(after.task.status,'completed')
  assert.equal(after.task.findingAnswers.length,1)
  assert.equal(after.task.findingAnswers[0].requestedRuntime.provider,'codex')
  assert.equal(after.task.findingAnswers[0].requestedRuntime.serviceTier,'fast')
  assert.equal(after.usage.stages.find(row => row.attemptId === answer.attemptId).usage.total, 2)
  assert.equal(after.usage.stages.filter(row => row.stage === 'answer').length, 3)
  assert.equal(after.usage.total, 28)
  assert.equal(after.usage.cached, 14)

  const endpoint = createServer((request, response) => {
    response.setHeader('Content-Type', 'application/json')
    if (request.method === 'GET' && request.url === '/v1/models') {
      return response.end(JSON.stringify({ data: [{ id: 'fixture' }] }))
    }
    if (request.method === 'POST' && request.url === '/v1/chat/completions') {
      request.resume()
      return response.end(JSON.stringify({
        model: 'fixture',
        usage: { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 7 }, completion_tokens: 3 },
        choices: [{ message: { content: 'Malformed JSON' } }],
      }))
    }
    response.writeHead(404).end()
  })
  t.after(() => { endpoint.close(); endpoint.closeAllConnections() })
  await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve))
  await sut.app.command('factory.openai-compatible', { baseUrl: 'http://127.0.0.1:' + endpoint.address().port + '/v1', model: 'fixture' })
  const routed = sut.app.store.get('tasks', task.id)
  routed.project.providerPolicy = { provider: 'codex', stages: { answer: 'openai-compatible' } }
  sut.app.store.put('tasks', routed)
  const adapter = new Model(sut.app.store.root)
  const receipts = []
  model.run = request => adapter.run({ ...request, onEvent(event) {
    if (event.type === 'usage') receipts.push(event.usage)
    request.onEvent(event)
  } })
  await assert.rejects(sut.app.command('review.ask-finding', input), /one valid JSON value/)
  const rejectedByAdapter = await sut.app.command('task.inspect', { id: task.id })
  const rejection = rejectedByAdapter.task.findingQuestionFailures.at(-1)
  assert.equal(receipts.length, 1)
  assert.deepEqual(rejection.usage, receipts[0])
  assert.equal(rejection.requestedRuntime.provider, 'openai-compatible')
  assert.equal(rejection.requestedRuntime.requestedServiceTier, 'fast')
  assert.equal(rejection.requestedRuntime.serviceTierApplied, false)
  assert.equal(rejectedByAdapter.task.findingAnswers.length, 1)
  const row = rejectedByAdapter.usage.stages.find(item => item.attemptId === rejection.attemptId)
  assert.equal(row.reason, 'finding_question_rejected')
  assert.equal(row.usage.total, 13)
  assert.equal(row.usage.cached, 7)
  assert.equal(rejectedByAdapter.usage.total, 41)

  writeFileSync(join(task.cwd,'file.txt'),'drift')
  await assert.rejects(sut.app.command('review.ask-finding',input),/checkout mudou/)
})

test('continue-plan presents the verified plan in another registered workspace at the same baseline',async t=>{
  const sut=makeSut(t,[result({documentation:{
    openApi:{status:'not_applicable',reason:'Private fixture',paths:[],targets:[],evidence:['file.txt']},
    other:{status:'not_applicable',reason:'Private fixture',paths:[],targets:[],evidence:['file.txt']},
  }})])
  await sut.app.command('task.model',{id:sut.task.id,activityModel:{model:'gpt-6.2-astra',reasoning:'xhigh'}})
  await sut.app.command('task.start',{id:sut.task.id})
  while(sut.app.workflows.active.has(sut.task.id)) await new Promise(resolve=>setTimeout(resolve,5))
  const parent=sut.app.store.get('tasks',sut.task.id)
  assert.equal(parent.status,'awaiting_plan_approval')
  const target=sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-511-descriptive')
  const input={id:parent.id,digest:parent.plan.digest,workspaceId:target.id}
  const child=await sut.app.command('task.continue-plan',input)
  assert.deepEqual(child.project.activityModel,{})
  assert.equal(child.branch,'feature/TEST-511-descriptive')
  assert.equal(child.plan.digest,input.digest)
  assert.equal(child.plan.approval,undefined)
  assert.equal(child.status,'awaiting_plan_approval')
  assert.equal(sut.calls.length,1)
  assert.equal((await sut.app.command('task.continue-plan',input)).id,child.id)
})

const fixtureCommit = () => ({
  summary:'One fixture commit', questions:[], excluded:[],
  groups:[{message:'fix: update fixture', paths:['file.txt'], reason:'Fixture change'}],
  hookInspection:{reusable:true, summary:'No active fixture hook'},
})

for (const [command, stage, skill] of [['git.suggest', 'commit-plan', 'repo-commit'], ['pr.draft', 'draft-pr', 'repo-pr-write']]) {
  test(`${command} retains usage on failure, counts retries, and reuses accepted output`, async t => {
    const sut = makeSut(t)
    const { app, workspace } = sut
    deliverySkill(sut, skill)
    writeFileSync(join(workspace.path, 'file.txt'), 'changed')
    if (command === 'pr.draft') {
      git(workspace.path, ['add', 'file.txt'])
      git(workspace.path, ['commit', '-m', 'fix: fixture'])
    }
    const task = paused(sut)
    const prepare = () => app.command(command, { taskId: task.id })
    const inspect = () => app.command('task.inspect', { id: task.id })
    const usage = { input_tokens: 7, cached_input_tokens: 4, output_tokens: 2 }
    const value = command === 'git.suggest' ? fixtureCommit() : result({ pullRequest: { title: 'Fixture PR', body: 'Fixture description' } })
    let calls = 0
    app.workflows.model.run = async ({ onEvent }) => {
      calls++
      onEvent({ type: 'usage', usage: { input_tokens: 2, output_tokens: 1 } })
      onEvent({ type: 'usage', usage })
      onEvent({ type: 'usage', usage })
      if (calls === 1) throw new Error('Fixture delivery failed')
      if (calls === 2) return { result: command === 'git.suggest' ? { ...value, questions: null } : result(), usage }
      return { result: value, usage }
    }

    for (const [attempt, error] of [[1, /Fixture delivery failed/], [2, /Invalid commit questions|Return a read-only PR draft/]]) {
      await assert.rejects(prepare(), error)
      const view = await inspect()
      assert.equal(view.task.deliveryPreparation.status, 'failed')
      assert.equal(view.task.deliveryUsage.length, attempt)
      const receipt = view.task.deliveryUsage.at(-1)
      assert.equal(receipt.stage, stage)
      assert.equal(receipt.requestedRuntime.stage, stage)
      assert.equal(receipt.requestedRuntime.provider, 'codex')
      assert.deepEqual(receipt.usage, usage)
      assert.equal(view.task.tokens, attempt * 9)
      assert.equal(view.usage.total, attempt * 9)
      assert.equal(view.usage.cached, attempt * 4)
      assert.equal(view.deliveries.length, 0)
      assert.equal(view.task.prDraft, undefined)
    }

    const accepted = await prepare()
    assert.equal(accepted.deliveryUsage.length, 3)
    assert.equal(new Set(accepted.deliveryUsage.map(row => row.callId)).size, 3)
    assert.equal(accepted.tokens, 27)
    const reused = await prepare()
    assert.deepEqual(reused.deliveryUsage, accepted.deliveryUsage)
    assert.equal(reused.tokens, 27)
    assert.equal(calls, 3)
  })
}

test('planning during review creates one pending approval only after the same workspace finishes review', async t => {
  const sut = makeSut(t, [fixtureCommit()])
  deliverySkill(sut, 'repo-commit')
  writeFileSync(join(sut.workspace.path, 'file.txt'), 'new')
  const task = paused(sut, 'running')
  task.stage = 'review'
  sut.app.store.put('tasks', task)
  const route = await sut.app.command('skill.resolve', {skill:'repo-commit', cwd:task.cwd})
  assert.equal(route.command, 'git.suggest')
  const early = await sut.app.command(route.command, route.input)
  assert.equal(early.earlyCommitStatus, 'waiting')
  assert.equal(early.tokens, 2)
  assert.equal(sut.app.store.list('deliveries').length, 0)
  await sut.app.command(route.command, route.input)
  assert.equal(sut.calls.length, 1)
  await assert.rejects(sut.app.command('git.plan', {taskId:task.id}), /reviewed implementation/)
  task.status = 'ready_for_manual_review'
  sut.app.workflows.save(task, 'stage_finished')
  assert.equal(sut.app.store.list('deliveries').length, 1)
  assert.equal(sut.app.store.list('deliveries')[0].status, 'pending')
  assert.equal(git(task.cwd,['diff','--cached','--name-only']), '')
})

test('changed workspace invalidates an early plan and configuration changes invalidate hook reuse', async t => {
  const sut = makeSut(t,[fixtureCommit(), fixtureCommit(), fixtureCommit()])
  deliverySkill(sut, 'repo-commit')
  writeFileSync(join(sut.workspace.path, 'file.txt'), 'first')
  let task = paused(sut, 'queued')
  task.stage = 'quality'
  sut.app.store.put('tasks',task)
  await sut.app.command('git.suggest',{taskId:task.id})
  task = sut.app.store.get('tasks',task.id)
  writeFileSync(join(task.cwd,'file.txt'),'changed after planning')
  task.status='ready_for_manual_review'
  task.baseline=task.finalDigest=workspaceDigest(task.cwd)
  sut.app.workflows.save(task,'stage_finished')
  assert.equal(sut.app.store.get('commit-drafts',task.id).status,'discarded')
  assert.equal(sut.app.store.list('deliveries').length,0)
  const discarded = (await sut.app.command('task.inspect', { id: task.id })).task
  assert.equal(discarded.tokens, 2)
  assert.equal(discarded.deliveryUsage.length, 1)
  const prepared=await sut.app.command('git.suggest',{taskId:task.id})
  assert.match(sut.calls[1].prompt,/Verified hook inspection for these paths/)
  writeFileSync(join(sut.repository,'package.json'),'{"lint-staged":{}}')
  const plan=sut.app.store.get('deliveries',prepared.commitPlanning.deliveryId)
  const rejected=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve fixture',hooksAuthorized:true})
  assert.equal(rejected.status,'failed')
  assert.match(rejected.failureReason,/hook inputs changed/)
  assert.deepEqual(rejected.completed,[])
  await sut.app.command('git.suggest',{taskId:task.id})
  assert.doesNotMatch(sut.calls[2].prompt,/Verified hook inspection for these paths/)
})

async function makeContinuationSut(t, decision, changeInstructions = false, options = {}) {
  const {paths = ['file.txt'], profile = 'hotfix', documentationCurrent, boundaryPath, risk} = options
  const outputs = [result({continuationAssessment:{decision,reason:'Checked call and contract',ruleImpact:[],documentationCurrent}}),...(options.afterReview || [])]
  if (options.fullWorkflow) outputs.unshift(result({paths:[]}))
  const sut = makeSut(t,outputs)
  const {app,workspace} = sut
  for(let i=1;i<24;i++) writeFileSync(join(workspace.path,'reviewed-'+i+'.txt'),'reviewed')
  writeFileSync(join(workspace.path,'file.txt'),'old condition')
  const parent = paused(sut)
  parent.stages=['quality','review']
  const prior = withContract({cwd:parent.cwd,prompt:'\n\nTASK\n'+JSON.stringify({...parent,stage:'review'})+'\n\nDIAGNOSIS'},result({validationGaps:['Pending external check']}))
  parent.results=parent.stages.map(stage=>({stage,baseline:parent.baseline,result:prior}))
  const impact = {status:'not_applicable',paths:[],targets:[],reason:'Internal changes',evidence:['file.txt']}
  if (documentationCurrent !== undefined) parent.documentation = {openApi:impact,other:impact}
  app.store.put('tasks',parent)
  if (changeInstructions) writeFileSync(join(sut.repository,'AGENTS.md'),'Updated fixture guidance')
  const child = app.workflows.create({profile,risk,parentTaskId:parent.id,projectId:parent.projectId,workspaceId:parent.workspaceId,goal:'Extract the condition',lintBeforeReview:false})
  if (options.fullWorkflow) {
    for (const skill of ['repo-simplify','repo-delivery-understanding']) {
      deliverySkill(sut,skill)
      deliverySkill({...sut,task:child},skill)
    }
  } else child.stages=['plan','execute',...(parent.documentation ? ['documentation-check'] : []),'quality','review','understanding']
  child.stage='plan';child.stageIndex=0;child.status='awaiting_plan_approval'
  child.plan={paths,digest:'fixture',baseline:child.baseline,documentation:parent.documentation,
    details:{reuseParentDocumentation:!!parent.documentation,patternChecks:paths.map(path=>({
      path,classification:path===boundaryPath?'boundary_change':'existing_pattern',precedentPath:'file.txt',
      reason:'Existing call',evidence:['file.txt']}))}}
  app.store.put('tasks',child)
  app.workflows.pump=()=>{}
  app.workflows.approvePlan(child.id,'fixture','Approve fixture plan')
  const task=app.store.get('tasks',child.id)
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{title:'Extract condition',reason:'Readability',changes:paths.map(path=>({path,content:'named condition'}))},paths)
  task.proposalIds=[proposal.id];task.status='awaiting_changes_approval'
  app.store.put('tasks',task)
  app.workflows.decide(proposal.id,{decision:'approve',digest:proposal.digest,note:'Fixture approval'})
  return {...sut,child:app.store.get('tasks',child.id)}
}

test('single continuation review carries 23 unchanged files and open gaps from the reviewed parent', async t=>{
  const {app,child,calls}=await makeContinuationSut(t,'equivalent')
  await app.workflows.perform(child,new AbortController())
  const packet=JSON.parse(calls[0].prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  assert.deepEqual(packet.requiredReviewPaths,['file.txt'])
  assert.equal(packet.stage,'review')
  assert.equal(packet.continuationReview.edits.length,1)
  assert.equal(child.stage,'understanding')
  assert.equal(child.results.at(-1).result.reviewAssessment.coverage.filter(item=>item.inheritedFrom).length,23)
  assert.deepEqual(child.results.at(-1).result.validationGaps,['Pending external check'])
})

test('a finding after focused review forecasts the Quality stage restored by the approved correction',async t=>{
  const finding={rootCauseKey:'condition',title:'Correct the named condition',severity:'required',
    remediationSkill:'repo-execute',repairPaths:['file.txt'],evidence:['file.txt']}
  const understanding={objective:'Explain the condition',changes:'Named the condition',decisions:'Keep the existing behavior',
    flow:'Read the named condition',troubleshooting:'Inspect file.txt',validation:'Synthetic evidence',
    risks:'The condition needs correction',questions:'Which condition is evaluated?'}
  const afterReview=[result({understanding,findings:[finding]}),result({proposals:[{title:'Correct condition',
    reason:'Resolve the required finding',changes:[{path:'file.txt',content:'corrected condition'}]}]})]
  const {app,child}=await makeContinuationSut(t,'equivalent',false,{fullWorkflow:true,documentationCurrent:true,afterReview})
  const id=child.id
  const read=()=>app.store.get('tasks',id)
  const perform=()=>app.workflows.perform(read(),new AbortController())
  assert.equal(child.stage,'simplify')
  await perform()
  assert.equal(read().stage,'documentation-check')
  await perform()
  const focused=read()
  assert.equal(focused.stage,'understanding')
  assert.ok(focused.continuationReview)
  assert.equal(focused.stages.includes('quality'),false)
  await perform()
  const initial=await app.command('task.progress',{id})
  const tail=['simplify','documentation-check','quality','review','understanding']
  assert.equal(initial.status,'awaiting_findings_decision')
  assert.deepEqual(initial.remediationEstimate.stages,['remediate',...tail])
  assert.deepEqual(initial.projection.rows.map(row=>row.stage),initial.remediationEstimate.stages)
  assert.equal(initial.projection.minimumAttempts,initial.attempts+6)
  assert.equal(initial.projection.calls.codex,6)
  assert.deepEqual(read().stages,focused.stages)
  await app.command('task.findings',{id,decision:'remediate',note:'Correct the selected condition'})
  await perform()
  const pending=await app.command('task.progress',{id})
  assert.equal(pending.status,'awaiting_changes_approval')
  assert.deepEqual(pending.remediationEstimate.stages,tail)
  assert.deepEqual(pending.projection.rows.map(row=>row.stage),tail)
  assert.equal(pending.projection.minimumAttempts,initial.projection.minimumAttempts)
  assert.equal(pending.projection.projectedAttempts,initial.projection.projectedAttempts)
  assert.equal(pending.projection.calls.codex,5)
  assert.deepEqual(read().stages,focused.stages)
  const [proposal]=pending.checkpoint.proposals
  const decision={id:proposal.id,decision:'approve',note:'Approve the reviewed correction'}
  await assert.rejects(app.command('proposal.decide',{...decision,digest:'stale'}),/Proposal changed/)
  assert.equal(workspaceDigest(child.cwd),focused.baseline)
  assert.deepEqual(read().stages,focused.stages)
  const applied=await app.command('proposal.decide',{...decision,digest:proposal.digest})
  assert.equal(applied.status,'applied')
  const current=read()
  assert.equal(current.continuationReview,null)
  assert.equal(current.remediationRounds,1)
  assert.equal(current.stage,'simplify')
  assert.equal(current.baseline,workspaceDigest(child.cwd))
  assert.notEqual(current.baseline,focused.baseline)
  const routes=app.store.events(id).filter(event=>event.type==='remediation_route')
  assert.equal(routes.length,1)
  assert.deepEqual(routes[0].data.stages,pending.remediationEstimate.stages)
  assert.deepEqual(routes[0].data.stages,initial.remediationEstimate.stages.slice(1))
  assert.deepEqual(current.stages.slice(current.stageIndex),tail)
  assert.equal(current.attempts+tail.length,initial.projection.projectedAttempts)
})

test('uncertain continuation restores both full review stages', async t=>{
  const {app,child}=await makeContinuationSut(t,'full_review')
  await app.workflows.perform(child,new AbortController())
  assert.equal(child.stage,'quality')
  assert.deepEqual(child.stages.slice(child.stageIndex,child.stageIndex+2),['quality','review'])
  assert.equal(child.results.length,0)
})

test('a three-file human correction reviews each edit, reuses confirmed documentation and carries the other 21 files', async t => {
  const paths = ['file.txt','reviewed-1.txt','reviewed-2.txt']
  const {app,child,calls} = await makeContinuationSut(t,'equivalent',false,{paths,profile:'fix-code-review',documentationCurrent:true})
  await app.workflows.perform(child,new AbortController())
  const packet = JSON.parse(calls[0].prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  assert.deepEqual(packet.requiredReviewPaths,paths)
  assert.deepEqual(packet.continuationReview.edits.map(edit=>edit.path), paths)
  assert.ok(packet.continuationReview.documentationToVerify)
  assert.equal(child.stage,'understanding')
  assert.deepEqual(child.documentationReuse.paths,paths)
  assert.equal(child.results.at(-1).result.reviewAssessment.coverage.filter(row=>row.inheritedFrom).length,21)
})

test('documentation uncertainty restores documentation and both reviews before handoff', async t => {
  const {app,child} = await makeContinuationSut(t,'equivalent',false,{profile:'fix-code-review',documentationCurrent:false})
  await app.workflows.perform(child,new AbortController())
  assert.equal(child.stage,'documentation-check')
  assert.deepEqual(child.stages.slice(child.stageIndex,child.stageIndex+3),['documentation-check','quality','review'])
  assert.equal(child.documentationReuse,undefined)
})

test('boundary changes, red risk and larger corrections keep the full review', async t => {
  for (const options of [{boundaryPath:'file.txt'},{risk:'red'},
    {paths:['file.txt','reviewed-1.txt','reviewed-2.txt','reviewed-3.txt','reviewed-4.txt']}]) {
    const {app,child,calls} = await makeContinuationSut(t,'equivalent',false,{...options,profile:'fix-code-review'})
    await app.workflows.perform(child,new AbortController())
    assert.equal(child.results.at(-1).stage,'quality')
    assert.equal(child.stage,'review')
    assert.equal(calls.length,1)
  }
})

test('an unassessed changed instruction expands a continuation to full review', async t => {
  const {app,child} = await makeContinuationSut(t,'equivalent',true)
  await app.workflows.perform(child,new AbortController())
  assert.equal(child.stage,'quality')
  assert.equal(child.continuationReview,null)
})

test('review finishing during commit planning keeps its own state and creates one delivery', async t => {
  let resolvePlan
  const pendingPlan = new Promise(resolve => { resolvePlan = resolve })
  const sut = makeSut(t)
  deliverySkill(sut,'repo-commit')
  writeFileSync(join(sut.workspace.path,'file.txt'),'changed')
  const task = paused(sut,'running')
  task.stage = 'review'
  sut.app.store.put('tasks',task)
  sut.app.workflows.model.run = () => pendingPlan
  const preparing = sut.app.command('git.suggest',{taskId:task.id})
  await assert.rejects(sut.app.command('git.suggest',{taskId:task.id}),/already running/)
  task.stage = 'done'
  task.status = 'ready_for_manual_review'
  task.tokens = 10
  sut.app.workflows.save(task,'stage_finished')
  resolvePlan({result:fixtureCommit(),usage:{input_tokens:4,output_tokens:2}})
  const completed = await preparing
  assert.equal(completed.stage,'done')
  assert.equal(completed.tokens,16)
  assert.equal(completed.earlyCommitStatus,'completed')
  const reused = await sut.app.command('git.suggest',{taskId:task.id})
  assert.equal(reused.commitPlanning.deliveryId,completed.commitPlanning.deliveryId)
  assert.equal(sut.app.store.list('deliveries').length,1)
})

for (const failurePoint of ['before review usage', 'after review usage', 'after review completion']) {
  test(`early commit failure ${failurePoint} preserves both calls`, { timeout: 10000 }, async t => {
    const sut = makeSut(t)
    const { app } = sut
    deliverySkill(sut, 'repo-commit')
    writeFileSync(join(sut.workspace.path, 'file.txt'), 'changed')
    const task = paused(sut, 'draft')
    task.stages = ['review']
    task.stage = 'review'
    app.store.put('tasks', task)

    const reviewStarted = Promise.withResolvers()
    const finishReview = Promise.withResolvers()
    const failPlanning = Promise.withResolvers()
    t.after(() => { finishReview.resolve(); failPlanning.resolve() })
    const planUsage = { input_tokens: 4, cached_input_tokens: 1, output_tokens: 2 }
    const reviewUsage = { input_tokens: 8, cached_input_tokens: 3, output_tokens: 2 }
    app.workflows.model.run = async input => {
      if (input.schema?.properties?.groups) {
        input.onEvent({ type: 'usage', usage: planUsage })
        await failPlanning.promise
        throw new Error('Fixture early planning failed')
      }
      reviewStarted.resolve(input)
      await finishReview.promise
      return { result: withContract(input, result()), usage: reviewUsage }
    }
    await app.command('task.start', { id: task.id })
    const review = await reviewStarted.promise
    const rejected = assert.rejects(app.command('git.suggest', { taskId: task.id }), /Fixture early planning failed/)
    const rejectPlanningAt = async point => {
      if (point !== failurePoint) return
      failPlanning.resolve()
      await rejected
    }
    await rejectPlanningAt('before review usage')
    review.onEvent({ type: 'usage', usage: reviewUsage })
    assert.equal(app.store.get('tasks', task.id).tokens, failurePoint === 'before review usage' ? 16 : 10)
    await rejectPlanningAt('after review usage')
    finishReview.resolve()
    await idle(sut)
    assert.equal(app.store.get('tasks', task.id).status, 'ready_for_manual_review')
    await rejectPlanningAt('after review completion')

    const view = await app.command('task.inspect', { id: task.id })
    assert.equal(view.task.stage, 'done')
    assert.equal(view.task.status, 'ready_for_manual_review')
    assert.equal(view.task.results.length, 1)
    assert.equal(view.task.results[0].stage, 'review')
    assert.equal(view.task.tokens, 16)
    assert.equal(view.task.deliveryUsage.length, 1)
    assert.equal(view.task.deliveryUsage[0].stage, 'commit-plan')
    assert.deepEqual(view.task.deliveryUsage[0].usage, planUsage)
    assert.deepEqual(Object.fromEntries(view.usage.stages.map(row => [row.stage, row.usage.total])),
      { 'commit-plan': 6, review: 10 })
    assert.equal(view.usage.cached, 4)
    assert.equal(view.usage.unattributed, 0)
    assert.equal(view.deliveries.length, 0)
  })
}

test('an extra edit outside the continuation proposal prevents parent coverage reuse', async t => {
  const {app,child,calls}=await makeContinuationSut(t,'equivalent')
  writeFileSync(join(child.cwd,'reviewed-1.txt'),'separate change')
  child.baseline=workspaceDigest(child.cwd)
  app.store.put('tasks',child)
  await app.workflows.perform(child,new AbortController())
  const packet=JSON.parse(calls[0].prompt.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0])
  assert.equal(packet.stage,'quality')
  assert.equal(packet.requiredReviewPaths.length,24)
  assert.equal(child.stage,'review')
})

async function makeFeedbackSut(t,change=true,outputs=[]) {
  const sut=makeSut(t,outputs)
  const {app}=sut
  t.mock.method(app.workflows,'pump',()=>{})
  await app.command('task.validation-check',{id:sut.task.id})
  const task=app.store.get('tasks',sut.task.id)
  assert.equal(task.workspaceValidation.status,'checked')
  const item={provider:'github',kind:'pull',url:'https://example.invalid/pull/1',pull:{state:'open',head:{sha:task.baseSha}},
    reviews:[{id:1,kind:'comment',body:change?'Cover before and explain the intended result':'Cover the before result'}]}
  task.source=selectedFeedback({items:[item]},{url:item.url,headSha:task.baseSha,ids:['1']})
  task.feedbackProtocol=1
  task.feedbackBase=task.baseSha
  task.status='awaiting_plan_approval'
  task.stage='plan';task.stageIndex=task.stages.indexOf('plan')
  const assessments=[{id:'1',kind:'comment',intent:change?'mixed':'coverage',applicability:'applicable',observed:'before',
    intended:change?'after':'before',impact:change?'change':'preserve',coverage:'Check the observable value',
    support:['file.txt:1'],contrary:[],explanation:'The unchanged fixture records the previous result.',matchesPlan:true}]
  const paths=['result.txt']
  const evidence=feedbackEvidence(task,collectFeedbackPrecedents(task),assessments,paths)
  const none={status:'not_applicable',reason:'Fixture only',paths:[],targets:[],evidence:['file.txt']}
  const plan={paths,baseline:task.baseline,externalArtifacts:[],documentation:{openApi:none,other:none},
    instructionDigest:app.store.get('snapshots',task.snapshotId).digest,feedback:{selection:feedbackSelectionDigest(task),assessments,evidence}}
  task.plan={...plan,digest:digest(plan)}
  app.store.put('tasks',task)
  t.mock.method(app.workflows,'checkPullFeedback',async()=>true)
  const approval={id:task.id,digest:task.plan.digest,note:'Reviewed the synthetic plan'}
  const contractDecision={confirmed:true,digest:task.plan.digest,reason:'The observable result must change.'}
  return {...sut,task,approval,contractDecision,read:()=>app.store.get('tasks',task.id)}
}

test('feedback requires a distinct current human contract decision before execution',async t=>{
  const {app,approval,contractDecision,read,task}=await makeFeedbackSut(t)
  const original=workspaceDigest(task.cwd)
  for(const decision of [undefined,{...contractDecision,confirmed:false},{...contractDecision,digest:'old'},{...contractDecision,reason:' '}]){
    await assert.rejects(app.command('task.approve-plan',{...approval,contractDecision:decision}),/public contract/)
    assert.equal(read().plan.approval,undefined)
  }
  await assert.rejects(app.command('task.approve-plan',{...approval,contractDecision},'policy'),/without delegation/)
  await assert.rejects(app.command('task.approve-plan',{...approval,contractDecision,selectedStages:['review']}),/both Quality/)
  assert.equal(workspaceDigest(task.cwd),original)
  await app.command('task.approve-plan',{...approval,contractDecision})
  const approved=read()
  assert.equal(approved.plan.approval.contractDecision.actor,'local_operator')
  assert.equal(approved.plan.approval.contractDecision.digest,approval.digest)
  assert.equal(approved.stage,'execute')
  assert.equal(app.store.list('proposals').length,0)
})

test('coverage keeps its observable result without a contract change authorization',async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  assert.equal(read().plan.approval.contractDecision,undefined)
  assert.equal(read().stage,'execute')
})

test('feedback rejects stale selection, evidence and remote discussion before approval',async t=>{
  const {app,task,approval,contractDecision,read}=await makeFeedbackSut(t)
  const approve=()=>app.command('task.approve-plan',{...approval,contractDecision})
  const changed=read();changed.source.items[0].reviews[0].body='Edited request';app.store.put('tasks',changed)
  await assert.rejects(approve(),/selection changed/)
  app.store.put('tasks',task)
  app.workflows.checkPullFeedback=async()=>false
  await assert.rejects(approve(),/HEAD changed/)
  app.workflows.checkPullFeedback=async()=>true
  writeFileSync(join(task.cwd,'file.txt'),'different')
  await assert.rejects(approve(),/Workspace changed/)
  assert.equal(read().plan.approval,undefined)
})

test('feedback proposal replacement, lint and delegated decisions cannot reuse consent',async t=>{
  const {app,approval,contractDecision,read}=await makeFeedbackSut(t)
  await app.command('task.approve-plan',{...approval,contractDecision})
  const task=read()
  Object.assign(task,{status:'awaiting_changes_approval',delegateProposals:true,delegateLintFixes:true,autoConduct:true})
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{title:'Synthetic change',reason:'Approved behavior',
    changes:[{path:'result.txt',content:'after'}]},task.plan.paths)
  task.proposalIds=[proposal.id];task.lintProposalId=proposal.id;app.store.put('tasks',task)
  const before=workspaceDigest(task.cwd)
  app.workflows.conduct(task)
  const input={id:proposal.id,digest:proposal.digest,decision:'approve',note:'Reviewed exact content',planDigest:task.plan.digest}
  for(const delegated of [true,'lint'])await assert.rejects(app.command('proposal.decide',{...input,delegated}),/without delegation/)
  await assert.rejects(app.command('proposal.decide',input),/exact proposal/)
  const replacement=await app.command('proposal.revise',{id:proposal.id,digest:proposal.digest,note:'Revise the fixture',changes:[{path:'result.txt',content:'after\n'}]})
  const feedbackMatch={confirmed:true,planDigest:task.plan.digest,proposalDigest:proposal.digest}
  const next={...input,id:replacement.id,digest:replacement.digest,feedbackMatch}
  await assert.rejects(app.command('proposal.decide',next),/exact proposal/)
  assert.equal(workspaceDigest(task.cwd),before)
  feedbackMatch.proposalDigest=replacement.digest
  await app.command('proposal.decide',next)
  assert.equal(readFileSync(join(task.cwd,'result.txt'),'utf8'),'after\n')
  assert.equal(app.store.get('proposals',replacement.id).feedbackMatch.actor,'local_operator')
})

for(const stage of ['quality','review'])test(stage+' independently blocks a contradictory feedback assertion',async t=>{
  const {task}=await makeFeedbackSut(t)
  task.stage=stage
  const search=collectFeedbackPrecedents(task)
  for(const change of [{matchesPlan:false},{intended:'different'}]){
    const rows=task.plan.feedback.assessments.map(row=>({...row,...change}))
    const result={feedbackAssessment:rows,questions:['Which result is correct?'],proposals:[],findings:[],
      reviewAssessment:{verdict:'approved_with_conditions',gates:[{name:'contracts',status:'pass'}]}}
    assert.throws(()=>validateFeedbackAssessment(task,result,search),/Block the review/)
    result.reviewAssessment={verdict:'blocked',gates:[{name:'contracts',status:'fail'}]}
    result.findings=[{severity:'required'}]
    assert.equal(validateFeedbackAssessment(task,result,search),rows)
  }
})

test('feedback approval rejects an actual concurrent activity update after validation settles',async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  app.workflows.checkPullFeedback=async()=>{
    const current=read()
    current.answers.push({questions:['Clarify the fixture'],text:'A concurrent answer'})
    app.store.put('tasks',current)
    return true
  }
  await assert.rejects(app.command('task.approve-plan',approval),/Activity changed during feedback verification/)
  assert.equal(read().answers.at(-1).text,'A concurrent answer')
  assert.equal(read().plan.approval,undefined)
  assert.equal(read().status,'awaiting_plan_approval')
})

for(const stage of ['execute','quality','review'])test(stage+' rejects observed drift despite a matching preservation claim',async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  const task=read()
  task.stage=stage
  const search=collectFeedbackPrecedents(task)
  const feedbackAssessment=task.plan.feedback.assessments.map(item=>({...item,observed:'different'}))
  const output=result({feedbackAssessment,paths:['result.txt'],questions:['Which observable result should be preserved?']})
  const validate=()=>validateFeedbackAssessment(task,output,search)
  output.proposals=[{changes:[{path:'result.txt',content:'different'}]}]
  assert.throws(validate,/blocking question/)
  output.proposals=[]
  output.deliveryDetails={missingOutputPaths:['result.txt']}
  assert.throws(validate,/blocking question/)
  output.deliveryDetails=null
  if(stage!=='execute'){
    const contracts={name:'contracts',status:'fail'}
    output.reviewAssessment={verdict:'blocked',gates:[contracts]}
    assert.throws(validate,/Block the review/)
    output.findings=[{severity:'required'}]
    output.reviewAssessment.verdict='approved'
    assert.throws(validate,/Block the review/)
    output.reviewAssessment.verdict='blocked'
    contracts.status='pass'
    assert.throws(validate,/Block the review/)
    contracts.status='fail'
  }
  assert.equal(validate(),feedbackAssessment)
  output.questions=[]
  assert.throws(validate,/blocking question/)
})

test('feedback artifact reservations return to planning and never create import authority',async t=>{
  const outputs=[]
  const {app,task,read,approval}=await makeFeedbackSut(t,false,outputs)
  const {documentation,feedback,paths}=task.plan
  const externalArtifacts=[{path:paths[0],kind:'generated',reason:'Synthetic generator output'}]
  const plan=result({paths,documentation,feedbackAssessment:feedback.assessments})
  outputs.push({...plan,externalArtifacts}, {...plan,questions:[],externalArtifacts:[]})
  task.plan=null
  task.status='queued'
  app.store.put('tasks',task)
  const perform=()=>app.workflows.perform(read(),new AbortController())
  await perform()
  const pending=read()
  assert.equal(pending.status,'awaiting_answers')
  assert.equal(pending.plan,null)
  assert.match(pending.questions.join(' '),/artefatos externos|external artifacts/)
  await app.command('task.answer',{id:task.id,text:'Keep only the ordinary implementation file.'})
  await perform()
  const corrected=read()
  assert.equal(corrected.status,'awaiting_plan_approval')
  const {digest:previous,...body}=corrected.plan
  const incompatible={...body,externalArtifacts}
  corrected.plan={...incompatible,digest:digest(incompatible)}
  app.store.put('tasks',corrected)
  await assert.rejects(app.command('task.approve-plan',{...approval,digest:corrected.plan.digest}),/external artifact reservations/)
  assert.equal(read().plan.approval,undefined)
  corrected.plan={...body,digest:previous}
  app.store.put('tasks',corrected)
  await app.command('task.approve-plan',{...approval,digest:previous})
  const idle=read()
  idle.status='draft'
  app.store.put('tasks',idle)
  const before=workspaceDigest(task.cwd)
  const input={taskId:task.id,path:paths[0],source:join(task.cwd,'file.txt'),provenance:'Fixture output',reference:'fixture-run'}
  for(const name of ['artifact.import','artifact.path-preview','artifact.path-approve']){
    await assert.rejects(app.command(name,input),/importing artifacts/)
  }
  assert.equal(read().status,'draft')
  assert.equal(read().pendingArtifact,undefined)
  assert.equal(app.store.list('artifacts').length,0)
  assert.equal(app.store.list('proposals').length,0)
  assert.equal(workspaceDigest(task.cwd),before)
})

for(const failure of ['changed','unavailable','cancelled'])test('feedback '+failure+' after routing prevents the first reservation',async t=>{
  const {app,approval,read,calls}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  const task=read(),controller=new AbortController()
  let routed=false
  t.mock.method(app.workflows.decisions,'route',async(_task,_signal,project)=>{
    routed=true
    return {project,assessment:null}
  })
  app.workflows.checkPullFeedback=async()=>{
    if(!routed)return true
    if(failure==='unavailable')throw new Error('Fixture unavailable')
    if(failure==='cancelled')controller.abort()
    return false
  }
  const run=app.workflows.perform(task,controller)
  if(failure==='cancelled')await assert.rejects(run,{name:'AbortError'})
  else await run
  assert.equal(routed,true)
  assert.equal(read().attempts,0)
  assert.equal(dailyBudget(app.store).used,0)
  assert.equal(calls.length,0)
  const events=app.store.events(task.id)
  assert.equal(events.filter(event=>event.type==='runtime_selected').length,0)
  assert.equal(events.findLast(event=>event.type==='feedback_check_blocked').data.reason,failure)
  assert.equal(read().proposalIds.length,0)
})

for(const repair of ['json','coverage'])test('feedback is rechecked before '+repair+' repair without charging a second attempt',async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  const task=read()
  task.stage='quality'
  task.stageIndex=task.stages.indexOf(task.stage)
  task.limits.autoRepair=true
  writeFileSync(join(task.cwd,'result.txt'),'before')
  task.baseline=workspaceDigest(task.cwd)
  app.store.put('tasks',task)
  let sent=0
  app.workflows.checkPullFeedback=async()=>{
    if(!sent)return true
    if(repair==='json')throw new Error('Fixture unavailable')
    return false
  }
  app.workflows.model.run=async input=>{
    await input.beforeDispatch()
    sent++
    input.onEvent({type:'usage',usage:{input_tokens:3,output_tokens:2}})
    if(repair==='json')throw new InvalidReviewJson('{')
    return {result:result({reviewAssessment:{coverage:[]},feedbackAssessment:task.plan.feedback.assessments})}
  }
  await app.workflows.perform(task,new AbortController())
  const events=app.store.events(task.id)
  assert.equal(sent,1)
  assert.equal(read().status,'blocked')
  assert.equal(read().attempts,1)
  assert.equal(read().tokens,5)
  assert.equal(dailyBudget(app.store).used,1)
  assert.equal(events.filter(event=>event.type==='runtime_selected').length,1)
  assert.equal(events.filter(event=>event.type==='review_response_retry').length,1)
  assert.equal(events.findLast(event=>event.type==='feedback_check_blocked').data.reason,repair==='json'?'unavailable':'changed')
  assert.equal(read().proposalIds.length,0)
})

test('adapter preparation cannot send stale feedback and preserves the existing reservation',async t=>{
  const {app,approval,read,root}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  let prepared=false,sent=false
  const local={prepareCodex:()=>({env:{CODEX_HOME:root},cleanup(){}}),settings:()=>({codex:{mode:'isolated'}})}
  app.workflows.model=new Model(app.store.root,local,async()=>{
    prepared=true
    return {startThread:()=>({runStreamed(){sent=true;throw new Error('Unexpected dispatch')}})}
  })
  app.workflows.checkPullFeedback=async()=>!prepared
  const task=read()
  await app.workflows.perform(task,new AbortController())
  assert.equal(prepared,true)
  assert.equal(sent,false)
  assert.equal(read().status,'blocked')
  assert.equal(read().attempts,1)
  assert.equal(dailyBudget(app.store).used,1)
  const events=app.store.events(task.id)
  assert.equal(events.filter(event=>event.type==='runtime_selected').length,1)
  assert.equal(events.findLast(event=>event.type==='feedback_check_blocked').data.reason,'changed')
  assert.equal(read().proposalIds.length,0)
})

for(const change of [false,true])test('tool-less feedback carries verified peers through '+(change?'an authorized mixed change':'coverage preservation'),async t=>{
  const outputs=[]
  const sut=await makeFeedbackSut(t,change,outputs)
  const {app,task,read,calls}=sut
  deliverySkill(sut,'repo-simplify')
  const implementation='export function resolveEmpty() { return 0 }\n'
  writeFileSync(join(task.cwd,'empty.mjs'),implementation)
  writeFileSync(join(task.cwd,'peer.mjs'),'export function resolveEmpty() {\n  return 0\n}\n')
  writeFileSync(join(task.cwd,'contract.yaml'),'resolveEmpty: integer or null\n')
  git(task.cwd,['add','empty.mjs','peer.mjs','contract.yaml'])
  git(task.cwd,['commit','-qm','Synthetic feedback precedents'])
  task.baseSha=git(task.cwd,['rev-parse','HEAD'])
  task.feedbackBase=task.baseSha
  task.baseline=workspaceDigest(task.cwd)
  const item={...task.source.items[0],pull:{state:'open',head:{sha:task.baseSha}},reviews:[{id:1,kind:'comment',
    body:change?'Cover resolveEmpty and decide whether it should return null':'Cover resolveEmpty returning zero'}]}
  task.source=selectedFeedback({items:[item]},{url:item.url,headSha:task.baseSha,ids:['1']})
  task.project.providerPolicy={provider:'openai-compatible',stages:{}}
  const {documentation}=task.plan
  const expected=change?'null':'0'
  const assessment={...task.plan.feedback.assessments[0],observed:'0',intended:expected,
    support:['peer.mjs:1','contract.yaml:1'],coverage:'Check the empty input result',
    explanation:change?'The peer returns zero. The contract permits null, which requires explicit approval for this operation.':'The peer returns zero and the integer contract permits it.'}
  const paths=['empty.test.mjs',...(change?['empty.mjs']:[])]
  const content="import assert from 'node:assert/strict'\nimport { resolveEmpty } from './empty.mjs'\nassert.equal(resolveEmpty(), "+expected+")\n"
  const changes=[{path:paths[0],content}]
  if(change)changes.push({path:'empty.mjs',baseSha256:digest(implementation),edits:[{search:'return 0',replacement:'return null',startLine:null}]})
  const output=extra=>result({paths,feedbackAssessment:[assessment],...extra})
  outputs.push(output({documentation,externalArtifacts:[]}),output({proposals:[{title:'Cover the result',reason:assessment.explanation,changes}]}),
    output({paths:[]}),result({paths:[],documentation}),output({}),output({}))
  task.plan=null
  task.status='queued'
  app.store.put('tasks',task)
  const perform=()=>app.workflows.perform(read(),new AbortController())
  await perform()
  const planned=read()
  assert.equal(planned.status,'awaiting_plan_approval')
  assert.equal(planned.plan.feedback.evidence.references.length,2)
  assert.equal(planned.plan.feedback.evidence.excerpts,undefined)
  const approval={id:task.id,digest:planned.plan.digest,note:'Review synthetic behavior'}
  if(change){
    await assert.rejects(app.command('task.approve-plan',approval),/public contract/)
    approval.contractDecision={confirmed:true,digest:approval.digest,reason:'Use the permitted null result for this operation.'}
  }
  await app.command('task.approve-plan',approval)
  await perform()
  assert.equal(read().status,'awaiting_changes_approval')
  const proposal=app.store.get('proposals',read().proposalIds[0])
  const decision={id:proposal.id,digest:proposal.digest,decision:'approve',note:'Checked the exact behavior',
    feedbackMatch:{confirmed:true,planDigest:approval.digest,proposalDigest:proposal.digest}}
  await assert.rejects(app.command('proposal.decide',{...decision,delegated:true}),/without delegation/)
  await app.command('proposal.decide',decision)
  assert.equal(readFileSync(join(task.cwd,paths[0]),'utf8'),content)
  assert.equal(readFileSync(join(task.cwd,'empty.mjs'),'utf8'),
    change?'export function resolveEmpty() { return null }\n':implementation)
  for(const stage of ['simplify','documentation-check','quality','review']){
    assert.equal(read().stage,stage)
    await perform()
  }
  assert.equal(read().stage,'understanding')
  const packets=calls.map(input=>JSON.parse(input.prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]))
  for(const stage of ['plan','execute','quality','review']){
    const packet=packets.find(item=>item.stage===stage)
    assert.equal(packet.feedbackSearch.base,task.baseSha)
    assert.match(packet.feedbackSearch.excerpts.find(item=>item.ref==='peer.mjs:1').content,/return 0/)
    assert.match(packet.feedbackSearch.excerpts.find(item=>item.ref==='contract.yaml:1').content,/integer or null/)
    assert.ok(!packet.goal.includes('peer.mjs'))
    assert.ok(!packet.requiredReviewPaths?.includes('peer.mjs'))
    assert.ok(!packet.writablePaths?.includes('contract.yaml'))
  }
  assert.deepEqual(packets.find(item=>item.stage==='execute').writablePaths,paths)
  assert.equal(outputs.length,0)
})

function approveFixturePlan(sut,task,paths,externalArtifacts=[]) {
  const none = { status:'not_applicable', reason:'No documentation change', paths:[], targets:[], evidence:['file.txt'] }
  const plan = { paths, baseline:task.baseline, externalArtifacts, documentation:{openApi:{...none},other:{...none}} }
  const key = digest(plan)
  task.plan = {...plan,digest:key,approval:{digest:key,note:'Approved fixture plan'}}
  sut.app.store.put('tasks',task)
}

for(const {paired,stale=false,policy} of [
  {paired:false},{paired:false,stale:true},{paired:true},{paired:true,stale:true},
  {paired:true,policy:'lintRepairRules'},{paired:true,policy:'verifier'},
])test('applied internal correction follows the forecast with stale evidence '+stale+(paired?' and an adjacent test':'')+(policy?' and frozen '+policy:''),async t=>{
  const outputs=[]
  const sut=makeSut(t,outputs)
  if(paired)for(const skill of ['repo-simplify','repo-delivery-understanding'])deliverySkill(sut,skill)
  const {app,workspace}=sut
  t.mock.method(app.workflows,'pump',()=>{})
  const path='src/internal/format.js'
  const before='function value() {\n  return 1\n}\n'
  const after='function value() {\n    return 1\n}\n'
  mkdirSync(join(workspace.path,'src/internal'),{recursive:true})
  writeFileSync(join(workspace.path,path),before)
  const testPath='src/internal/format.test.js'
  const testBefore='function check() {\n  const expected = 1\n}\n'
  const testAfter=testBefore.replace('  const','    const')
  const paths=paired?[path,testPath]:[path]
  if(paired)writeFileSync(join(workspace.path,testPath),testBefore)
  const task=paused(sut,'awaiting_changes_approval')
  const fromBaseline=task.baseline
  const unchangedScope=workspaceDigest(task.cwd,paths)
  if(policy){
    const frozen=app.store.get('snapshots',task.snapshotId)
    const descriptor={version:1}
    if(policy==='lintRepairRules')descriptor.lintRepairRules=['no-shadow']
    else {
      const path='.codex/review/check.mjs'
      const content='console.log(JSON.stringify({findings:[]}))'
      frozen.files.push({path,content,digest:digest(content)})
      descriptor.verifier={path,sha256:digest(content),extensions:['.ts'],messages:{style:'Check indentation.'}}
    }
    const content=JSON.stringify(descriptor)
    frozen.files.push({path:'.codex/review-policy.json',content,digest:digest(content)})
    frozen.digest=digest(frozen.files)
    app.store.put('snapshots',frozen)
    assert.equal(task.patternReview,undefined)
    assert.ok(!task.project.agentHookDigest)
  }
  const impact={status:'not_applicable',reason:'Internal indentation only',paths:[],targets:[],evidence:[path]}
  const documentation={openApi:impact,other:impact}
  const plan={paths,baseline:fromBaseline,externalArtifacts:[],documentation,
    instructionDigest:app.store.get('snapshots',task.snapshotId).digest,
    details:{patternChecks:paths.map(path=>({path,precedentPath:path,classification:'existing_pattern'}))}}
  const key=digest(plan)
  const finding={id:'indent',rootCauseKey:'indent',severity:'required',title:'Align the return statement',repairPaths:paths}
  const assessment={reviewedBaseline:fromBaseline,objectiveGate:'fail',remainingChecks:[],
    coverage:paths.map(path=>({path,evidence:['Reviewed the return statement'],gaps:[]})),
    gates:['security','contracts','architecture','reliability'].map(name=>({name,status:'pass'}))}
  Object.assign(task,{stage:'remediate',stageIndex:task.stages.indexOf('quality'),risk:'green',attempts:6,remediationRounds:1,
    plan:{...plan,digest:key,approval:{digest:key,note:'Approve the internal correction'}},documentation,
    selectedFindings:[finding],reviewDelta:{fromBaseline,paths:[],proposalIds:[]},
    results:[{stage:'simplify',baseline:fromBaseline,result:result({paths})},
      {stage:'documentation-check',baseline:stale?'older':fromBaseline,result:result({paths,documentation})},
      {stage:'quality',baseline:fromBaseline,result:result({paths,findings:[finding],reviewAssessment:assessment})}]})
  if(paired){
    task.lintBeforeReview=true
    task.testBeforeReview=true
    task.project.testRecipes={isolated:{mode:'isolated',command:process.execPath,args:['--test','{paths}']}}
    task.workspaceValidation={version:1,status:'checked',identity:'fixture'}
    t.mock.method(app.workflows.workspaceDependencies,'check',async()=>({
      report:{identity:'fixture',checks:{eslint:{status:'ready'},isolated:{status:'ready'}}},
      context:{identity:'fixture',tools:{isolated:{status:'ready'}}},
    }))
  }
  const original=prepareProposal(app.store,task,task.project,task.cwd,{title:'Indent return',reason:'Align the body',
    changes:[{path,content:before.replace('  return','   return')},
      ...(paired?[{path:testPath,content:testBefore.replace('  const','   const')}]:[])]},task.plan.paths)
  task.proposalIds=[original.id]
  app.store.put('tasks',task)
  const proposal=await app.command('proposal.revise',{id:original.id,digest:original.digest,
    changes:[...(paired?[{path:testPath,content:testAfter}]:[]),{path,content:after}],note:'Use the reviewed indentation'})
  const pending=app.store.get('tasks',task.id)
  const {projection,remediationEstimate:estimate}=budgetView(pending,app.store.events(task.id))
  const full=['simplify','documentation-check','quality','review','understanding']
  const requiresFull=stale||Boolean(policy)
  const expected=requiresFull?full:full.slice(2)
  assert.equal(pending.proposedInternalCorrection,!requiresFull)
  assert.deepEqual(estimate.stages,full)
  assert.deepEqual(projection.rows.filter(row=>!row.conditional).map(row=>row.stage),expected)
  assert.equal(projection.projectedAttempts-projection.minimumAttempts,requiresFull?0:2)
  assert.deepEqual(projection.calls,{codex:5})
  assert.deepEqual(projection.minimumCalls,{codex:expected.length})
  assert.deepEqual(projection.rows.filter(row=>row.conditional).map(row=>row.stage),requiresFull?[]:full.slice(0,2))
  const decision={id:proposal.id,decision:'approve',note:'Approve the reviewed correction'}
  await assert.rejects(app.command('proposal.decide',{...decision,digest:original.digest}),/Proposal changed/)
  assert.equal(workspaceDigest(task.cwd),fromBaseline)
  if(paired){
    for(const changed of [path,testPath,'file.txt']){
      const file=join(task.cwd,changed)
      const prior=readFileSync(file,'utf8')
      writeFileSync(file,prior+'\n')
      try {
        await assert.rejects(app.command('proposal.decide',{...decision,digest:proposal.digest}),/Workspace changed/)
        assert.equal(app.store.get('proposals',proposal.id).status,'pending')
      } finally { writeFileSync(file,prior) }
    }
  }
  const applied=await app.command('proposal.decide',{...decision,digest:proposal.digest})
  assert.equal(applied.status,'applied')
  assert.equal(applied.decision.digest,proposal.digest)
  const current=app.store.get('tasks',task.id)
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),after)
  if(paired)assert.equal(readFileSync(join(task.cwd,testPath),'utf8'),testAfter)
  assert.equal(workspaceDigest(task.cwd,paths),unchangedScope)
  assert.notEqual(current.baseline,fromBaseline)
  assert.equal(current.baseline,workspaceDigest(task.cwd))
  assert.equal(current.reviewDelta.toBaseline,current.baseline)
  assert.equal(current.reviewDelta.verifiedProposal,requiresFull?undefined:proposal.digest)
  const routes=app.store.events(task.id).filter(event=>event.type==='remediation_route')
  assert.equal(routes.length,1)
  const route=routes[0].data
  assert.equal(route.fromBaseline,fromBaseline)
  assert.equal(route.toBaseline,current.baseline)
  assert.deepEqual(route.paths,paired?[testPath,path]:[path])
  assert.deepEqual(route.proposals,[proposal.id])
  assert.equal(route.reason,requiresFull?'full_reconciliation':'verified_internal_indentation')
  assert.deepEqual(route.stages,expected)
  assert.equal(current.status,'queued')
  assert.equal(current.stage,expected[0])
  assert.deepEqual(current.stages.slice(current.stageIndex),route.stages)
  assert.equal(current.attempts+route.stages.length,projection.minimumAttempts)
  assert.equal(sut.calls.length,0)
  if(paired){
    const checks=[]
    t.mock.method(app.workflows,'assessActivityLint',async active=>{
      checks.push(['lint',active.baseline])
      return {changes:[],evidence:{status:'passed',diagnostics:[],paths,baseline:active.baseline}}
    })
    app.workflows.focusedTestRunner=async()=>{
      checks.push(['isolated',app.store.get('tasks',task.id).baseline])
      return {exitCode:0,durationMs:1}
    }
    const understanding={objective:'Align fixture indentation',changes:'Updated the source and test',decisions:'Keep behavior',
      flow:'Review both files',troubleshooting:'Inspect the route',validation:'Synthetic checks',
      risks:'External validation pending',questions:'Which files changed?'}
    for(const stage of expected){
      const queued=app.store.get('tasks',task.id)
      assert.equal(queued.stage,stage)
      assert.equal(queued.status,'queued')
      outputs.push(result({paths,...(stage==='documentation-check'?{documentation}:{}),
        ...(stage==='understanding'?{understanding}:{})}))
      await app.workflows.perform(queued,new AbortController())
      assert.equal(outputs.length,0)
    }
    const done=app.store.get('tasks',task.id)
    assert.deepEqual(checks,[['lint',current.baseline],['isolated',current.baseline]])
    assert.deepEqual(done.results.slice(current.results.length).map(record=>record.stage),expected)
    assert.equal(done.status,'ready_for_manual_review')
    assert.equal(done.finalDigest,current.baseline)
    assert.equal(done.attempts,projection.minimumAttempts)
    assert.equal(sut.calls.length,expected.length)
    assert.equal(done.understanding.baseline,current.baseline)
    if(policy==='verifier')assert.equal(done.patternReview.status,'no_matching_files')
    assert.equal(app.store.list('publications').length,0)
  }
})

test('an omitted document returns to the forecast before an approved production correction changes the baseline',async t=>{
  const paths=['file.txt','README.md']
  const documentation={openApi:{status:'not_applicable',reason:'No API change',paths:[],targets:[],evidence:['file.txt']},
    other:{status:'required',reason:'Describe the fixture',paths:['README.md'],targets:['Fixture'],evidence:['file.txt']}}
  const finding={rootCauseKey:'fixture-change',title:'Correct fixture behavior',severity:'required',remediationSkill:'repo-execute',
    repairPaths:['file.txt'],evidence:['file.txt'],recommendation:'Correct the implementation'}
  const sut=makeSut(t,[result({paths,findings:[finding]}),result({paths:['file.txt'],proposals:[{title:'Correct fixture',reason:'Approved finding',
    changes:[{path:'file.txt',content:'corrected fixture'}]}]}),result({paths:[]}),result({paths,documentation})])
  const {app}=sut
  await app.command('task.validation-check',{id:sut.task.id})
  assert.equal(app.store.get('tasks',sut.task.id).workspaceValidation.status,'checked')
  deliverySkill(sut,'repo-simplify')
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_changes_approval')
  const id=task.id,baseline=task.baseline
  const plan={paths,documentation,baseline,externalArtifacts:[],instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  const key=digest(plan)
  Object.assign(task,{plan:{...plan,digest:key,approval:{digest:key,note:'Approve fixture scope'}},documentation,
    stages:['plan','execute','simplify','documentation-check','documentation','quality','review','understanding'],stage:'documentation',stageIndex:4})
  task.project.providerPolicy={provider:'codex',stages:{documentation:'claude'}}
  const rejected=prepareProposal(app.store,task,task.project,task.cwd,{title:'Document fixture',reason:'Approved topic',
    changes:[{path:'README.md',content:'# Fixture\n'}]},['README.md'])
  task.proposalIds=[rejected.id]
  app.store.put('tasks',task)
  const read=()=>app.store.get('tasks',id)
  const inspect=()=>app.command('task.inspect',{id})
  const perform=async stage=>{
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    await app.workflows.perform(queued,new AbortController())
  }
  await app.command('proposal.decide',{id:rejected.id,digest:rejected.digest,decision:'reject',note:'Omit this document for now'})
  const preview=await app.command('task.documentation-omit-preview',{taskId:id})
  assert.equal((await app.command('task.documentation-omit-preview',{taskId:id})).digest,preview.digest)
  await app.command('task.omit-documentation',{taskId:id,digest:preview.digest,acceptRuntime:true,note:'Omit for the current baseline'})
  assert.equal(read().documentationDecisions[0].baseline,baseline)
  await perform('quality')
  assert.equal((await inspect()).budget.projection.calls.claude,1)
  await app.command('task.findings',{id,decision:'remediate',note:'Correct fixture behavior'})
  await perform('remediate')
  const pending=await inspect()
  const forecast=pending.budget.projection
  assert.equal(pending.task.baseline,baseline)
  assert.deepEqual(forecast.rows.filter(row=>row.conditional).map(row=>[row.stage,row.provider]),[['documentation','claude']])
  assert.deepEqual((await app.command('task.progress',{id})).projection,forecast)
  const proposal=pending.proposals.find(item=>item.status==='pending')
  await assert.rejects(app.command('proposal.decide',{id:proposal.id,digest:'stale',decision:'approve',note:'Stale approval'}),/Proposal changed/)
  assert.equal(read().baseline,baseline)
  await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve exact correction'})
  assert.notEqual(read().baseline,baseline)
  assert.equal(read().baseline,workspaceDigest(task.cwd))
  await perform('simplify')
  await perform('documentation-check')
  const scheduled=await inspect()
  assert.equal(scheduled.task.stage,'documentation')
  assert.deepEqual(scheduled.budget.projection.rows.map(row=>[row.stage,row.provider]),forecast.rows.slice(2).map(row=>[row.stage,row.provider]))
  assert.equal(scheduled.budget.projection.minimumCalls.claude,1)
  assert.equal(scheduled.budget.projection.projectedAttempts,forecast.projectedAttempts)
  assert.equal(scheduled.task.plan.approval.digest,key)
  assert.equal(app.store.get('proposals',rejected.id).status,'rejected')
})

for(const insert of [false,true])test('custom provider reservations follow documentation '+(insert?'insertion':'removal'),async t=>{
  const paths=['file.txt','README.md']
  const documentation={openApi:{status:'not_applicable',reason:'No API change',paths:[],targets:[],evidence:['file.txt']},
    other:{status:'required',reason:'Describe the fixture',paths:['README.md'],targets:['Fixture'],evidence:['file.txt']}}
  const assessed=structuredClone(documentation)
  if(!insert)assessed.other.status='current'
  const outputs=[result({paths,documentation:assessed}),...(insert?[result({paths:[]})]:[]),result(),result()]
  const sut=makeSut(t,outputs)
  const {app}=sut
  deliverySkill(sut,'verify')
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'queued')
  const plan={paths,documentation,baseline:task.baseline,externalArtifacts:[],instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  const key=digest(plan)
  const skill='skill:verify'
  const stages=['plan','execute','simplify','documentation-check',...(insert?[]:['documentation']),skill,skill,'quality','review','understanding']
  const customSteps=stages.map((stage,index)=>stage===skill
    ? {stage,mode:'read',skillName:'verify',skillPath:'.codex/skills/verify/SKILL.md',label:'Verify fixture',provider:index===stages.indexOf(skill)?'gemini':'claude'}
    : {stage,provider:'codex'})
  Object.assign(task,{profile:'custom',customSteps,stages,stage:'documentation-check',stageIndex:3,
    plan:{...plan,digest:key,approval:{digest:key,note:'Approve fixture scope'}}})
  app.store.put('tasks',task)
  const inspect=()=>app.command('task.inspect',{id:task.id})
  const run=async stage=>{
    const queued=app.store.get('tasks',task.id)
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    await app.workflows.perform(queued,new AbortController())
  }
  const before=(await inspect()).budget.projection
  assert.equal(before.rows.filter(row=>row.stage==='documentation'&&row.conditional).length,1)
  assert.equal(before.calls.gemini,insert?1:2)
  assert.equal(before.minimumCalls.gemini,1)
  assert.equal(before.calls.claude,1)
  assert.equal(before.minimumCalls.claude,insert?1:undefined)
  await run('documentation-check')
  const scheduled=await inspect()
  const expected=insert?['claude','gemini']:['gemini','gemini']
  const projected=scheduled.budget.projection
  assert.deepEqual(projected.rows.filter(row=>row.stage===skill).map(row=>row.provider),expected)
  assert.deepEqual(projected.calls,projected.minimumCalls)
  assert.deepEqual(scheduled.task.customSteps,customSteps)
  assert.equal(projected.projectedAttempts,before.minimumAttempts+Number(insert))
  if(insert)await run('documentation')
  await run(skill)
  await run(skill)
  const reserved=app.store.events(task.id).filter(event=>event.type==='runtime_selected'&&event.data.stage===skill)
  assert.deepEqual(reserved.map(event=>event.data.provider),expected)
  assert.deepEqual(sut.calls.slice(-2).map(call=>call.project.provider),expected)
  for(const provider of new Set(expected)){
    const count=expected.filter(value=>value===provider).length
    assert.ok(count<=(before.calls[provider]||0))
    assert.equal(projected.calls[provider],count)
  }
  assert.equal(outputs.length,0)
})

for(const [previous,required] of [[[],['openapi','documentation']],[['openapi','documentation'],[]],[['documentation'],['documentation']],[['openapi'],['documentation']]]){
  test('documentation assessment replaces '+previous.join(',')+' with '+required.join(','),async t=>{
    const paths=['file.txt','api.yaml','README.md']
    const topic=path=>({status:'required',reason:'Describe the fixture',paths:[path],targets:['Fixture'],evidence:['file.txt']})
    const documentation={openApi:topic('api.yaml'),other:topic('README.md')}
    const assessed=structuredClone(documentation)
    if(!required.includes('openapi'))assessed.openApi.status='current'
    if(!required.includes('documentation'))assessed.other.status='current'
    const sut=makeSut(t,[result({paths,documentation:assessed})])
    const {app}=sut
    deliverySkill(sut,'repo-openapi-docs')
    t.mock.method(app.workflows,'pump',()=>{})
    const task=paused(sut,'queued')
    const plan={paths,documentation,baseline:task.baseline,externalArtifacts:[],instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
    const key=digest(plan)
    const tail=['quality','review','understanding']
    Object.assign(task,{plan:{...plan,digest:key,approval:{digest:key,note:'Approve the fixture topics'}},
      stages:['plan','execute','simplify','documentation-check',...previous,...tail],stage:'documentation-check',stageIndex:3})
    app.store.put('tasks',task)
    const inspect=()=>app.command('task.inspect',{id:task.id})
    const initial=(await inspect()).budget.projection
    assert.deepEqual(initial.rows.map(row=>row.stage),['documentation-check','openapi','documentation',...tail])
    assert.deepEqual(initial.rows.filter(row=>row.conditional).map(row=>row.stage),['openapi','documentation'])
    assert.deepEqual(app.store.get('tasks',task.id).stages,task.stages)
    const run=app.workflows.model.run.bind(app.workflows.model)
    t.mock.method(app.workflows.model,'run',async input=>{
      const running=(await inspect()).budget.projection
      assert.deepEqual(running.rows,initial.rows.slice(1))
      assert.equal(running.projectedAttempts,initial.projectedAttempts)
      return run(input)
    })
    await app.workflows.perform(task,new AbortController())
    const {task:scheduled,budget}=await inspect()
    assert.equal(scheduled.status,'queued')
    assert.deepEqual(scheduled.stages.slice(scheduled.stageIndex),[...required,...tail])
    assert.deepEqual(budget.projection.rows.map(row=>row.stage),[...required,...tail])
    assert.ok(budget.projection.rows.every(row=>!row.conditional))
    assert.equal(budget.projection.minimumAttempts,budget.projection.projectedAttempts)
    assert.equal(budget.projection.projectedAttempts,initial.minimumAttempts+required.length)
    assert.equal(sut.calls.length,1)
  })
}

for(const kind of ['documentation','artifact','mixed'])test('approved '+kind+' plan schedules the projected writable stages',async t=>{
  const none={status:'not_applicable',reason:'No change',paths:[],targets:[],evidence:['file.txt']}
  const other=kind==='artifact'?none:{status:'required',reason:'Document the fixture',paths:['README.md'],targets:['Fixture'],evidence:['file.txt']}
  const externalArtifacts=kind==='documentation'?[]:[{path:'generated.sql',kind:'generated',reason:'External fixture generator'}]
  const paths=[...other.paths,...externalArtifacts.map(item=>item.path)]
  if(kind==='mixed')paths.push('file.txt')
  const sut=makeSut(t,[result({paths,documentation:{openApi:none,other},externalArtifacts})])
  const {app,task:{id}}=sut
  t.mock.method(app.workflows,'pump',()=>{})
  const queued=await app.command('task.start',{id})
  await app.workflows.perform(queued,new AbortController())
  const view=await app.command('task.inspect',{id})
  assert.equal(view.task.status,'awaiting_plan_approval')
  const projected=view.budget.projection.rows.filter(row=>!row.conditional).map(row=>row.stage)
  const approved=await app.command('task.approve-plan',{id,digest:view.task.plan.digest,note:'Approve the displayed reservations'})
  const skipped=app.store.events(id).filter(event=>event.type==='stage_skipped' && event.data.reason==='no_writable_paths')
  assert.deepEqual(skipped.map(event=>event.data.stage),kind==='mixed'?[]:['execute','simplify'])
  assert.ok(skipped.every(event=>event.data.planDigest===view.task.plan.digest))
  assert.equal(approved.stage,projected[0])
  assert.deepEqual(approved.stages.slice(approved.stageIndex),projected)
  assert.equal(approved.status,kind==='artifact'?'awaiting_artifacts':'queued')
  assert.equal(sut.calls.length,1)
})

for(const [path,assess,blocked,control='positive'] of [
  ['README.md',false,false],['README.md',true,false],
  ['fixture.test.mjs',false,false],['fixture.test.mjs',true,false],
  ['README.md',false,true],
  ...['thin','missing execute','missing receipt','stale receipt','same cause'].map(kind=>['README.md',false,false,kind]),
])test(`review-fix preserves final checks after ${path} correction with assessment=${assess} blocked=${blocked} control=${control}`,async t=>{
  const docs=path==='README.md'
  const correction=docs?'documentation':'remediate'
  const paths=['file.txt',path]
  const none={status:'not_applicable',reason:'No related documentation',paths:[],targets:[],evidence:['file.txt']}
  const documentation={openApi:none,other:docs?{status:'required',reason:'Describe the fixture',paths:[path],targets:['Fixture'],evidence:['file.txt']}:none}
  const current={openApi:none,other:docs?{...documentation.other,status:'current'}:none}
  const finding=(key,file)=>({rootCauseKey:key,title:'Correct '+file,severity:'required',remediationSkill:'repo-execute',
    repairPaths:[file],recommendation:'Correct the fixture',...(control==='thin'?{evidence:[file]}:key==='initial'?{
      reason:'Negative quantities increase available stock',reproduction:'Reserve negative quantities and observe increased stock instead of rejection',
      evidence:[file,'Negative quantities increase stock']}:{
      reason:'Expired coupons reduce the order total',reproduction:'Apply expired coupons and observe a reduced total instead of the original price',
      evidence:[file,'Expired coupons reduce the total']})})
  const change=(file,content)=>result({paths:[file],proposals:[{title:'Update '+file,reason:'Resolve the fixture finding',changes:[{path:file,content}]}]})
  const content=docs?'# Corrected fixture\n':'export const corrected = true\n'
  const understanding={objective:'Correct the fixture',changes:'Updated the approved files',decisions:'Preserved the final checks',
    flow:'Review the corrected baseline',troubleshooting:'Inspect the remediation route',validation:'Synthetic review only',
    risks:'External validation pending',questions:'Which files changed?'}
  const outputs=[]
  const sut=makeSut(t,outputs)
  const {app,project,workspace}=sut
  t.mock.method(app.workflows,'pump',()=>{})
  const task=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'review-fix',goal:'Review then correct the fixture',autoConduct:true})
  for(const skill of ['repo-simplify','repo-delivery-understanding'])deliverySkill({...sut,task},skill)
  const id=task.id
  const read=()=>app.store.get('tasks',id)
  async function perform(stage,output){
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    outputs.push(output)
    await app.workflows.perform(queued,new AbortController())
    assert.equal(outputs.length,0)
    return read()
  }
  app.workflows.enqueue(id)
  const initial=await perform('review',result({findings:[finding('initial','file.txt')]}))
  assert.equal(initial.stageIndex,0)
  assert.equal(initial.status,'awaiting_findings_decision')
  assert.equal(initial.plan,null)
  await app.command('task.findings',{id,decision:'remediate',note:'Authorize the initial correction'})
  const planned=await perform('plan',result({paths,documentation}))
  assert.equal(planned.status,'awaiting_plan_approval')
  const planDigest=planned.plan.digest
  const finalChecks=['quality','review','understanding']
  const selectedStages=['simplify',...(assess?['documentation-check']:[]),...finalChecks]
  await app.command('task.approve-plan',{id,digest:planDigest,note:'Approve the fixture checks',selectedStages})
  assert.deepEqual(read().stages,['review','plan','execute',...selectedStages])
  const implementation=await perform('execute',change('file.txt','implemented fixture'))
  assert.equal(implementation.status,'awaiting_changes_approval')
  app.workflows.conduct(implementation)
  await perform('simplify',result({paths:[]}))
  if(assess)await perform('documentation-check',result({paths,documentation:current}))
  const held=await perform('quality',result({paths,findings:[finding(control==='same cause'?'initial':'final-correction',path)]}))
  assert.equal(held.status,'awaiting_findings_decision')
  if(control!=='positive'){
    if(control==='missing execute')held.results.splice(2,1)
    if(control==='missing receipt')held.proposalIds=[]
    if(control==='stale receipt'){
      const receipt=app.store.get('proposals',held.proposalIds[0])
      receipt.decision.digest='stale'
      app.store.put('proposals',receipt)
    }
    app.store.put('tasks',held)
    const calls=sut.calls.length
    app.workflows.conduct(read())
    app.workflows.conduct(read())
    assert.equal(read().status,'awaiting_findings_decision')
    assert.equal(read().remediationRounds,0)
    assert.match(read().automaticHold,/^(Uncertain recurrence:|Repeated or unresolved required finding)/)
    assert.equal(sut.calls.length,calls)
    assert.equal(app.store.events(id).filter(e=>e.type==='remediation_cycle_detected').length,1)
    return
  }
  assert.equal(Boolean(held.documentation),assess)
  const before=held.baseline
  const tail=docs||assess?finalChecks:['simplify',...finalChecks]
  const conservative=docs?finalChecks:selectedStages
  const forecast=(await app.command('task.inspect',{id})).budget
  assert.deepEqual(forecast.remediationEstimate.stages,[correction,...conservative])
  assert.deepEqual(forecast.projection.rows.filter(row=>!row.conditional).map(row=>row.stage),[correction,...tail])
  assert.equal(forecast.projection.minimumAttempts,held.attempts+1+tail.length)
  app.workflows.conduct(held)
  const active=read()
  assert.equal(active.remediationRounds,1)
  assert.deepEqual(active.findingBatches[0].paths,[path])
  const queued=(await app.command('task.inspect',{id})).budget.projection
  assert.deepEqual(queued.rows.map(row=>row.stage),[correction,...conservative])
  assert.deepEqual(queued.minimumCalls,{codex:1+tail.length})
  const pending=await perform(correction,change(path,content))
  assert.equal(pending.status,'awaiting_changes_approval')
  const proposal=app.store.get('proposals',pending.proposalIds.at(-1))
  assert.equal(proposal.status,'pending')
  assert.deepEqual(proposal.changes.map(item=>item.path),[path])
  const {budget}=await app.command('task.inspect',{id})
  const progress=await app.command('task.progress',{id})
  assert.deepEqual(progress.remediationEstimate,budget.remediationEstimate)
  assert.deepEqual(progress.remediationEstimate.stages,tail)
  assert.deepEqual(progress.projection.rows.map(row=>row.stage),tail)
  assert.deepEqual(budget.projection.calls,{codex:tail.length})
  assert.deepEqual(budget.projection.minimumCalls,budget.projection.calls)
  assert.equal(budget.projection.projectedAttempts,forecast.projection.minimumAttempts)
  await assert.rejects(app.command('proposal.decide',{id:proposal.id,decision:'approve',digest:'stale',note:'Reject stale approval'}),/Proposal changed/)
  assert.equal(workspaceDigest(task.cwd),before)
  assert.equal(app.store.get('proposals',proposal.id).status,'pending')
  app.workflows.conduct(pending)
  const applied=app.store.get('proposals',proposal.id)
  assert.equal(applied.status,'applied')
  assert.equal(applied.decision.actor,'delegated_agent')
  assert.equal(applied.decision.digest,proposal.digest)
  assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
  const corrected=read()
  assert.equal(corrected.plan.approval.digest,planDigest)
  assert.equal(corrected.plan.digest,planDigest)
  assert.notEqual(corrected.baseline,before)
  assert.equal(corrected.baseline,workspaceDigest(task.cwd))
  assert.ok(corrected.stageIndex>corrected.stages.indexOf('execute'))
  const routes=app.store.events(id).filter(event=>event.type==='remediation_route')
  assert.equal(routes.length,1)
  const route=routes[0].data
  assert.deepEqual(route.stages,tail)
  assert.deepEqual(corrected.stages.slice(corrected.stageIndex),tail)
  assert.equal(route.reason,docs?'documentation_only':assess?'test_or_openapi':'full_reconciliation')
  assert.deepEqual(route.paths,[path])
  assert.deepEqual(route.proposals,[proposal.id])
  assert.equal(route.fromBaseline,before)
  assert.equal(route.toBaseline,corrected.baseline)
  const firstCall=sut.calls.length
  for(const stage of tail){
    const next=read()
    assert.ok(next.stageIndex>next.stages.indexOf('execute'))
    assert.equal(next.baseline,corrected.baseline)
    if(blocked && stage==='quality'){
      const stopped=await perform(stage,result({paths,findings:[finding('outside-plan','other.txt')]}))
      app.workflows.conduct(stopped)
      assert.equal(read().status,'awaiting_findings_decision')
      assert.equal(read().remediationRounds,1)
      assert.ok(!read().understanding)
      assert.equal(sut.calls.length,firstCall+1)
      return
    }
    await perform(stage,stage==='understanding'?result({paths,understanding}):stage==='simplify'?result({paths:[]}):result({paths}))
  }
  const done=read()
  assert.equal(done.status,'ready_for_manual_review')
  assert.equal(done.remediationRounds,1)
  assert.equal(done.finalDigest,corrected.baseline)
  assert.equal(done.understanding.baseline,corrected.baseline)
  assert.equal(done.attempts,budget.projection.projectedAttempts)
  assert.equal(sut.calls.length,firstCall+tail.length)
  assert.deepEqual(done.results.slice(corrected.results.length).map(record=>record.stage),route.stages)
  assert.ok(done.results.slice(corrected.results.length).every(record=>record.baseline===corrected.baseline))
  assert.equal(done.results.filter(record=>record.stage==='review').length,2)
})

for(const blockedAt of [null,'openapi','documentation'])test(blockedAt
  ? 'delegated correction stops before '+blockedAt+' when PR feedback cannot be verified'
  : 'three delegated ownership groups apply exact proposals and reach human review in one round',async t=>{
  const groups=[['remediate','file.txt','corrected fixture'],['openapi','api.yaml','openapi: 3.1.0\n'],['documentation','README.md','# Corrected fixture\n']]
  const paths=groups.map(([,path])=>path)
  const topic=path=>({status:'required',reason:'Correct the fixture',paths:[path],targets:['Fixture'],evidence:['file.txt']})
  const documentation={openApi:topic('api.yaml'),other:topic('README.md')}
  const current={openApi:{...documentation.openApi,status:'current'},other:{...documentation.other,status:'current'}}
  const understanding={objective:'Correct the fixture',changes:'Updated three owned files',decisions:'Preserved approved ownership',
    flow:'Apply each group and reconcile',troubleshooting:'Inspect the proposal receipts',validation:'Synthetic review only',
    risks:'External validation pending',questions:'Which files changed?'}
  const outputs=groups.map(([,path,content])=>result({paths:[path],proposals:[{title:'Correct '+path,reason:'Approved finding',changes:[{path,content}]}]}))
  outputs.push(result({paths:[]}),result({paths,documentation:current}),result(),result(),result({paths,understanding}))
  const sut=makeSut(t,outputs)
  const {app}=sut
  for(const skill of ['repo-openapi-docs','repo-simplify','repo-delivery-understanding'])deliverySkill(sut,skill)
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  const read=()=>app.store.get('tasks',task.id)
  const baseline=task.baseline
  const plan={paths,baseline,externalArtifacts:[],documentation,instructionDigest:app.store.get('snapshots',task.snapshotId).digest}
  const planDigest=digest(plan)
  const findings=groups.map(([stage,path])=>({id:stage,rootCauseKey:stage,title:'Correct '+path,severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:stage==='openapi'?'repo-openapi-docs':'repo-execute',repairPaths:[path],evidence:[path]}))
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),autoConduct:true,delegateProposals:true,
    plan:{...plan,digest:planDigest,approval:{digest:planDigest,note:'Approve the three owners'}},documentation:current,
    source:{feedback:{digest:'selected-feedback',url:'https://github.com/example/fixture/pull/1'},items:[{connectorId:'fixture'}]},
    results:[{stage:'quality',baseline,result:result({paths,findings})}]})
  const feedbackChecks=[]
  t.mock.method(app.workflows,'checkPullFeedback',async currentTask=>{
    feedbackChecks.push(currentTask.stage)
    if(currentTask.stage===blockedAt && blockedAt==='documentation')throw new Error('Fixture connection unavailable')
    return currentTask.stage!==blockedAt
  })
  app.store.put('tasks',task)
  const forecast=(await app.command('task.inspect',{id:task.id})).budget.projection
  const tail=['simplify','documentation-check','quality','review','understanding']
  const projectedTail=['simplify','documentation-check','openapi','documentation','quality','review','understanding']
  assert.deepEqual(forecast.rows.map(row=>row.stage),[...groups.map(([stage])=>stage),...projectedTail])
  assert.deepEqual(forecast.rows.filter(row=>['openapi','documentation'].includes(row.stage)).map(row=>row.conditional),[false,false,true,true])
  app.workflows.conduct(task)
  const proposalIds=[]
  const run=app.workflows.model.run.bind(app.workflows.model)
  t.mock.method(app.workflows.model,'run',async input=>{
    const running=read()
    if(running.findingBatches?.length){
      const {budget}=await app.command('task.inspect',{id:task.id})
      const remaining=[...running.findingBatches.slice(1).map(batch=>batch.stage),...projectedTail]
      assert.equal(running.status,'running')
      assert.deepEqual(budget.projection.rows.map(row=>row.stage),remaining)
      assert.deepEqual(budget.projection.calls,{codex:remaining.length})
      assert.equal(budget.projection.used.codex,running.attempts)
      assert.equal(budget.projection.projectedAttempts,forecast.projectedAttempts)
      assert.equal(budget.projection.rounds,1)
    }
    return run(input)
  })
  for(const [index,[stage,path,content]] of groups.entries()){
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    assert.equal(queued.remediationRounds,1)
    assert.deepEqual(queued.findingBatches[0].paths,[path])
    assert.deepEqual(queued.selectedFindings.map(item=>item.id),[stage])
    const projected=(await app.command('task.inspect',{id:task.id})).budget.projection
    const queuedStages=[...groups.slice(index).map(([name])=>name),...projectedTail]
    assert.deepEqual(projected.rows.map(row=>row.stage),queuedStages)
    assert.deepEqual(projected.calls,{codex:queuedStages.length})
    assert.equal(projected.projectedAttempts,forecast.projectedAttempts)
    if(index)assert.equal(projected.minimumAttempts,forecast.projectedAttempts-2)
    const beforeGroup=workspaceDigest(task.cwd)
    await app.workflows.perform(queued,new AbortController())
    assert.deepEqual(feedbackChecks,groups.slice(0,index+1).map(([name])=>name))
    if(stage===blockedAt){
      const blocked=read()
      assert.equal(blocked.status,'blocked')
      assert.equal(blocked.stage,stage)
      assert.equal(blocked.attempts,index)
      assert.equal(sut.calls.length,index)
      assert.deepEqual(blocked.proposalIds,proposalIds)
      assert.equal(app.store.list('proposals').length,index)
      assert.equal(workspaceDigest(task.cwd),beforeGroup)
      assert.equal(blocked.baseline,beforeGroup)
      assert.equal(app.store.events(task.id).findLast(event=>event.type==='feedback_check_blocked').data.reason,
        stage==='openapi'?'changed':'unavailable')
      const retry=(await app.command('task.inspect',{id:task.id})).budget.projection
      assert.deepEqual(retry.rows.map(row=>row.stage),queuedStages)
      assert.equal(retry.projectedAttempts,forecast.projectedAttempts)
      return
    }
    const packet=JSON.parse(sut.calls.at(-1).prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
    assert.deepEqual(packet.writablePaths,[path])
    assert.deepEqual(packet.selectedFindings.map(item=>item.id),[stage])
    const pending=read()
    assert.equal(pending.status,'awaiting_changes_approval')
    const proposal=app.store.get('proposals',pending.proposalIds.at(-1))
    assert.equal(proposal.status,'pending')
    assert.deepEqual(proposal.changes.map(change=>change.path),[path])
    const {budget}=await app.command('task.inspect',{id:task.id})
    const progress=await app.command('task.progress',{id:task.id})
    const remaining=[...groups.slice(index+1).map(([name])=>name),...projectedTail]
    const expectedAttempts=groups.length+tail.length
    assert.equal(pending.attempts,index+1)
    assert.deepEqual(budget.projection.rows.map(row=>row.stage),remaining)
    assert.equal(budget.projection.minimumAttempts,expectedAttempts)
    assert.equal(budget.projection.projectedAttempts,expectedAttempts+2)
    assert.deepEqual(budget.projection.minimumCalls,{codex:remaining.length-2})
    assert.deepEqual(budget.projection.calls,{codex:remaining.length})
    assert.deepEqual(budget.remediationEstimate.conditionalStages,['openapi','documentation'])
    assert.deepEqual(progress.projection.rows,budget.projection.rows)
    assert.equal(budget.remediationEstimate.minimumAttempts??budget.remediationEstimate.projectedAttempts,expectedAttempts)
    assert.deepEqual(progress.remediationEstimate,budget.remediationEstimate)
    assert.equal(progress.projection.minimumAttempts,expectedAttempts)
    assert.deepEqual(progress.projection.minimumCalls,budget.projection.minimumCalls)
    const other=paths[(index+1)%paths.length]
    await assert.rejects(app.command('proposal.revise',{id:proposal.id,digest:proposal.digest,note:'Attempt another owner',
      changes:[{path:other,content:'unauthorized'}]}),/outside the approved plan/)
    assert.equal(workspaceDigest(task.cwd),pending.baseline)
    assert.equal(app.store.get('proposals',proposal.id).status,'pending')
    app.workflows.conduct(pending)
    const applied=app.store.get('proposals',proposal.id)
    assert.equal(applied.status,'applied')
    assert.equal(applied.decision.actor,'delegated_agent')
    assert.equal(applied.decision.digest,proposal.digest)
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    proposalIds.push(proposal.id)
    const after=read()
    assert.equal(after.plan.digest,planDigest)
    assert.equal(after.plan.approval.digest,planDigest)
    assert.equal(after.automaticHold,undefined)
    assert.equal(after.remediationRounds,1)
    assert.notEqual(after.baseline,pending.baseline)
    assert.equal(after.baseline,workspaceDigest(task.cwd))
    assert.deepEqual(after.reviewDelta.paths,paths.slice(0,index+1))
    assert.deepEqual(after.reviewDelta.proposalIds,proposalIds)
  }
  const reconciled=read()
  assert.equal(reconciled.findingBatches,undefined)
  const routes=app.store.events(task.id).filter(event=>event.type==='remediation_route')
  assert.equal(routes.length,1)
  const route=routes[0].data
  assert.equal(route.reason,'full_reconciliation')
  assert.equal(route.fromBaseline,baseline)
  assert.equal(route.toBaseline,reconciled.baseline)
  assert.deepEqual(route.paths,paths)
  assert.deepEqual(route.proposals,proposalIds)
  assert.deepEqual(route.stages,tail)
  assert.deepEqual(reconciled.stages.slice(reconciled.stageIndex),route.stages)
  for(const stage of route.stages){
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    await app.workflows.perform(queued,new AbortController())
  }
  const done=read()
  assert.equal(done.status,'ready_for_manual_review')
  assert.equal(done.finalDigest,workspaceDigest(task.cwd))
  assert.equal(done.remediationRounds,1)
  assert.equal(done.findingDecisions.length,1)
  assert.equal(done.plan.digest,planDigest)
  assert.equal(done.attempts,forecast.projectedAttempts-2)
  assert.equal(sut.calls.length,groups.length+tail.length)
  assert.deepEqual(feedbackChecks,['remediate','openapi','documentation','understanding'])
  assert.deepEqual(done.results.slice(1).map(record=>record.stage),[...groups.map(([stage])=>stage),...tail])
  assert.deepEqual(done.proposalIds,proposalIds)
  assert.equal(done.understanding.baseline,done.finalDigest)
})

function mixedFindingFixture(t) {
  const sut=makeSut(t)
  const task=paused(sut,'awaiting_findings_decision')
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),autoConduct:true,delegateProposals:true})
  const findings=['file.txt','README.md'].map((path,index)=>({id:'f'+index,rootCauseKey:'shared',title:'Correct '+path,
    repairPaths:[path],severity:'required',disposition:'must_fix_in_scope',remediationSkill:'repo-execute'}))
  task.results=[{stage:'quality',baseline:task.baseline,result:result({findings})}]
  approveFixturePlan(sut,task,['file.txt','README.md'])
  const {approval,digest:prior,...plan}=task.plan
  plan.documentation.other={status:'required',reason:'Document behavior',paths:['README.md'],targets:['Behavior'],evidence:['file.txt']}
  const key=digest(plan)
  task.plan={...plan,digest:key,approval:{...approval,digest:key}}
  task.documentation=plan.documentation
  sut.app.store.put('tasks',task)
  t.mock.method(sut.app.workflows,'pump',()=>{})
  return {...sut,task,findings,read:()=>sut.app.store.get('tasks',task.id)}
}

for(const variant of ['none','one','multiple','overlap','missing','assisted','deferred','rejected','exhausted','stale'])test('simplify delegates only verified mandatory corrections: '+variant,async t=>{
  const files=variant==='none'?[]:variant==='multiple'?['first.js','second.js']:['first.js']
  const path=variant==='overlap'?'first.js':'file.txt'
  const finding={rootCauseKey:'fixture-repair',title:'Correct fixture',severity:'required',disposition:'must_fix_in_scope',
    remediationSkill:'repo-execute',repairPaths:[path],evidence:[path],recommendation:'Correct the fixture'}
  const proposals=files.map(file=>({title:'Simplify '+file,reason:'Remove duplication',changes:[{path:file,content:'simplified'}]}))
  const sut=makeSut(t,[result({paths:files,findings:[finding],proposals})])
  const {app,task:{id}}=sut
  await app.command('task.validation-check',{id})
  deliverySkill(sut,'repo-simplify')
  t.mock.method(app.workflows,'pump',()=>{})
  for(const file of ['file.txt',...files])writeFileSync(join(sut.workspace.path,file),'implementation')
  const task=paused(sut,'queued')
  Object.assign(task,{stage:'simplify',stageIndex:task.stages.indexOf('simplify'),autoConduct:variant!=='assisted',
    assistedConduct:variant==='assisted',delegateProposals:true,lintBeforeReview:false})
  if(variant==='exhausted')task.limits.maxRemediationRounds=0
  approveFixturePlan(sut,task,['file.txt',...files])
  const read=()=>app.store.get('tasks',id)
  await app.workflows.perform(read(),new AbortController())
  const pending=read()
  assert.equal(pending.status,files.length?'awaiting_changes_approval':'awaiting_findings_decision')
  if(variant==='missing')delete pending.simplificationProof
  if(variant==='stale')pending.plan.approval.digest='stale'
  app.store.put('tasks',pending)
  if(['deferred','rejected'].includes(variant)){
    const proposal=app.store.get('proposals',pending.proposalIds.at(-1))
    await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:variant==='deferred'?'defer':'reject',note:'Keep the human decision'})
  }
  app.workflows.conduct(read())
  await Promise.resolve()
  const saved=read()
  const eligible=['none','one','multiple'].includes(variant)
  assert.equal(saved.remediationRounds,eligible?1:0)
  assert.equal(saved.stage,eligible?'remediate':'simplify')
  if(eligible){
    assert.equal(saved.status,'queued')
    assert.deepEqual(saved.selectedFindings.map(item=>item.rootCauseKey),['fixture-repair'])
    assert.equal(saved.findingDecisions.length,1)
    assert.ok(saved.proposalIds.every(key=>app.store.get('proposals',key).status==='applied'))
    app.workflows.conduct(pending)
    app.workflows.conduct(read())
    assert.equal(read().remediationRounds,1)
    assert.equal(read().findingDecisions.length,1)
  }else if(['deferred','rejected','stale'].includes(variant)){
    const proposal=app.store.get('proposals',saved.proposalIds.at(-1))
    assert.equal(proposal.status,variant==='stale'?'pending':variant)
    assert.equal(saved.status,variant==='rejected'?'revision_required':'awaiting_changes_approval')
  }else assert.equal(saved.status,'awaiting_findings_decision')
  assert.equal(sut.calls.length,1)
})

for(const incomplete of [false,true])for(const decision of ['accept','false_positive','out_of_scope'])test('automatic correction excludes current '+decision+' decisions without losing the remaining cause, incomplete='+incomplete,t=>{
  const {app,task,findings,read}=mixedFindingFixture(t)
  findings[1].rootCauseKey='disposed-documentation'
  task.findingDecisions=[{baseline:task.baseline,ids:['f1'],decision},{baseline:'previous',ids:['f0'],decision:'accept'},
    ...(incomplete?[{baseline:task.baseline,ids:['f0'],decision:'remediate'}]:[])]
  const prior=structuredClone(task.findingDecisions)
  app.store.put('tasks',task)
  app.workflows.conduct(task)
  assert.deepEqual(read().findingDecisions.slice(0,prior.length),prior)
  if(incomplete){
    assert.equal(read().remediationRounds,0)
    assert.equal(read().status,'awaiting_findings_decision')
    assert.match(read().automaticHold,/^Uncertain recurrence:/)
    assert.deepEqual(read().automaticHoldContext.causes,['shared'])
    assert.equal(read().findingBatches,undefined)
    return
  }
  assert.deepEqual(read().findingBatches.map(batch=>batch.paths),[['file.txt']])
  assert.equal(read().remediationRounds,1)
})

test('automatic mixed corrections preserve approved ownership and consume one round',async t=>{
  const {app,task,read}=mixedFindingFixture(t)
  const forecast=(await app.command('task.inspect',{id:task.id})).budget.projection
  assert.deepEqual(forecast.rows.slice(0,2).map(row=>row.stage),['remediate','documentation'])
  app.workflows.conduct(task)
  const current=read()
  assert.equal(current.remediationRounds,1)
  assert.equal(current.plan.digest,task.plan.digest)
  assert.deepEqual(current.findingBatches.map(batch=>[batch.stage,batch.paths]),[['remediate',['file.txt']],['documentation',['README.md']]])
  app.workflows.next(current)
  assert.equal(current.stage,'documentation')
  assert.equal(current.remediationRounds,1)
  assert.equal(current.automaticHold,undefined)
})

for(const protection of ['delegation','omission','artifact','stale','outside','question','rejected'])test('automatic mixed corrections preserve '+protection,t=>{
  const {app,task,read}=mixedFindingFixture(t)
  if(protection==='delegation')task.delegateProposals=false
  if(protection==='omission')task.documentationDecisions=[{decision:'omit',baseline:task.baseline,paths:['README.md']}]
  if(protection==='artifact'){
    const {approval,digest:prior,...plan}=task.plan
    plan.externalArtifacts=[{path:'README.md',kind:'generated'}]
    const key=digest(plan)
    task.plan={...plan,digest:key,approval:{...approval,digest:key}}
  }
  if(protection==='stale')task.plan.approval.digest='stale'
  if(protection==='outside')task.results[0].result.findings[0].repairPaths=['outside.js']
  if(protection==='question')task.questions=['Pending decision']
  if(protection==='rejected'){
    const proposal=prepareProposal(app.store,task,task.project,task.cwd,{title:'Fixture',reason:'Protected',changes:[{path:'file.txt',content:'changed'}]},task.plan.paths)
    proposal.status='rejected'
    app.store.put('proposals',proposal)
    task.proposalIds=[proposal.id]
  }
  app.store.put('tasks',task)
  app.workflows.conduct(task)
  assert.equal(read().status,'awaiting_findings_decision')
  assert.equal(read().remediationRounds,0)
  assert.equal(read().findingBatches,undefined)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'before')
})

test('a documentation-only delegated correction verifies PR feedback before its first call',async t=>{
  const {app,task,read,calls,findings}=mixedFindingFixture(t)
  task.source={feedback:{digest:'selected',url:'https://github.com/example/fixture/pull/2'},items:[{connectorId:'fixture'}]}
  task.results[0].result.findings=[findings[1]]
  app.store.put('tasks',task)
  const check=t.mock.method(app.workflows,'checkPullFeedback',async()=>false)
  app.workflows.conduct(task)
  const queued=read()
  assert.equal(queued.stage,'documentation')
  assert.equal(queued.documentationOnlyRemediation,true)
  await app.workflows.perform(queued,new AbortController())
  assert.equal(check.mock.callCount(),1)
  assert.equal(read().status,'blocked')
  assert.equal(read().attempts,0)
  assert.equal(calls.length,0)
  assert.deepEqual(read().proposalIds,[])
  assert.equal(workspaceDigest(task.cwd),task.baseline)
})

for(const mixed of [false,true])test('manual Markdown correction follows the approved implementation route '+mixed,async t=>{
  const paths=mixed?['README.md','file.txt']:['README.md']
  const changes=paths.map(path=>({path,content:path==='README.md'?'# Corrected fixture\n':'corrected fixture'}))
  const sut=makeSut(t,[result({paths,proposals:[{title:'Correct fixture',reason:'Approved implementation finding',changes}]})])
  const {app}=sut
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  const finding={id:'manual',rootCauseKey:'manual',title:'Correct approved files',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-execute',repairPaths:paths,evidence:paths}
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),autoConduct:false,delegateProposals:false,
    results:[{stage:'quality',baseline:task.baseline,result:result({paths,findings:[finding]})}]})
  task.project.providerPolicy={provider:'codex',stages:{remediate:'codex',documentation:'gemini'}}
  approveFixturePlan(sut,task,paths)
  task.documentation=structuredClone(task.plan.documentation)
  app.store.put('tasks',task)
  const inspect=()=>app.command('task.inspect',{id:task.id})
  const initial=(await inspect()).budget.projection
  const tail=['simplify','documentation-check','quality','review','understanding']
  assert.deepEqual(initial.rows.map(row=>row.stage),['remediate',...tail])
  assert.equal(initial.rows[0].provider,'codex')
  assert.equal(initial.calls.gemini,undefined)
  const queued=await app.command('task.findings',{id:task.id,decision:'remediate',note:'Correct approved implementation'})
  assert.equal(queued.stage,'remediate')
  assert.equal(queued.findingBatches,undefined)
  assert.equal(queued.documentationOnlyRemediation,false)
  assert.deepEqual((await inspect()).budget.projection.rows.map(row=>row.stage),initial.rows.map(row=>row.stage))
  await app.workflows.perform(queued,new AbortController())
  const pending=await inspect()
  assert.equal(pending.task.status,'awaiting_changes_approval')
  assert.equal(sut.calls[0].project.provider,initial.rows[0].provider)
  assert.deepEqual(pending.budget.projection.rows.map(row=>row.stage),tail)
  assert.equal(pending.budget.projection.minimumAttempts,initial.projectedAttempts)
  const proposal=pending.proposals.find(item=>item.status==='pending')
  await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve exact implementation changes'})
  const route=app.store.events(task.id).findLast(event=>event.type==='remediation_route').data
  assert.equal(route.reason,'full_reconciliation')
  assert.deepEqual(route.stages,initial.rows.slice(1).map(row=>row.stage))
  assert.deepEqual(route.paths,paths)
  const current=app.store.get('tasks',task.id)
  assert.equal(current.plan.digest,task.plan.digest)
  assert.equal(current.baseline,workspaceDigest(task.cwd))
  assert.equal(readFileSync(join(task.cwd,'README.md'),'utf8'),changes[0].content)
})

async function sharedFindingFixture(t){
  const sut=makeSut(t),{app,task:{id}}=sut
  await app.command('task.validation-check',{id})
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  task.stage='quality'
  task.stageIndex=task.stages.indexOf(task.stage)
  const paths=['file.txt','other.js']
  const review=result({paths,findings:['independent','shared','shared'].map((rootCauseKey,index)=>{
    const path=paths[index===2?1:0]
    return {rootCauseKey,title:'Check '+path,severity:'required',disposition:'must_fix_in_scope',
      remediationSkill:'repo-execute',repairPaths:[path],evidence:[path],recommendation:'Correct '+path}
  })})
  identifyFindings(task,review)
  const [independent,first,second]=review.findings
  assert.notEqual(independent.id,first.id)
  assert.equal(first.id,second.id)
  task.results.push({stage:task.stage,baseline:task.baseline,result:review})
  approveFixturePlan(sut,task,paths)
  return {sut,app,id,task,paths,independent,first,second}
}

for(const disposition of ['accept','false_positive','out_of_scope'])for(const decision of ['accept','remediate']){
  test('ordinary '+decision+' excludes a shared ID after '+disposition,async t=>{
    const {sut,app,id,task,independent,first,second}=await sharedFindingFixture(t)
    task.findingDecisions=[
      {ids:[independent.id,first.id],decision:disposition,baseline:'older',note:'Historical decision'},
      {ids:[independent.id,first.id],decision:'remediate',baseline:task.baseline,note:'Prior correction'},
    ]
    app.store.put('tasks',task)
    const input={taskId:id,ids:[first.id],decision:disposition,note:'Decide the complete shared cause'}
    const triaged=await app.command('findings.select',input)
    assert.equal(triaged.status,'awaiting_findings_decision')
    assert.deepEqual(triaged.findingDecisions.at(-1).ids,[first.id,second.id])
    for(const ids of [[first.id],[independent.id,first.id]]){
      await assert.rejects(app.command('findings.select',{...input,ids,decision}),/already been decided/)
      assert.deepEqual(app.store.get('tasks',id),triaged)
    }
    const saved=await app.command('task.findings',{id,decision,note:'Decide only pending causes'})
    assert.deepEqual(saved.findingDecisions.slice(0,-1),triaged.findingDecisions)
    assert.deepEqual(saved.findingDecisions.at(-1).ids,[independent.id])
    assert.deepEqual(saved.findingDecisions.at(-1).rootCauses,[independent.rootCauseKey])
    assert.deepEqual(saved.results,triaged.results)
    assert.equal(saved.stage,decision==='remediate'?'remediate':'review')
    assert.equal(saved.remediationRounds,decision==='remediate'?1:0)
    if(decision==='remediate')assert.deepEqual(saved.selectedFindings,[independent])
    assert.equal(sut.calls.length,0)
  })
}

test('initial review-fix planning preserves only pending causes after partial triage',async t=>{
  const {app,id,task,independent,first}=await sharedFindingFixture(t)
  Object.assign(task,{profile:'review-fix',plan:null,stage:'review',stageIndex:0,
    stages:['review','plan','execute','simplify','documentation-check','quality','review','understanding']})
  task.results.at(-1).stage='review'
  app.store.put('tasks',task)
  const triaged=await app.command('findings.select',{taskId:id,ids:[first.id],decision:'out_of_scope',note:'Exclude the shared cause'})
  const saved=await app.command('task.findings',{id,decision:'remediate',note:'Plan the remaining cause'})
  assert.equal(saved.stage,'plan')
  assert.equal(saved.stageIndex,1)
  assert.equal(saved.status,'queued')
  assert.deepEqual(saved.selectedFindings,[independent])
  assert.deepEqual(saved.findingDecisions.slice(0,-1),triaged.findingDecisions)
  assert.deepEqual(saved.findingDecisions.at(-1).ids,[independent.id])
  assert.equal(saved.stages.at(-2),'review')
})

for(const decision of ['accept','remediate'])test('partial triage can '+decision+' every occurrence of one finding ID',async t=>{
  const {sut,app,id,paths,independent,first,second}=await sharedFindingFixture(t)
  const triaged=await app.command('findings.select',{taskId:id,ids:[independent.id],decision:'false_positive',note:'Independent cause disproved'})
  assert.equal(triaged.status,'awaiting_findings_decision')
  const selection={taskId:id,ids:[first.id],decision,note:'Decide the complete remaining cause'}
  await assert.rejects(app.command('findings.select',{...selection,ids:[first.id,'unknown']}),/Invalid finding selection/)
  assert.deepEqual(app.store.get('tasks',id),triaged)
  const decided=await app.command('findings.select',selection)
  assert.deepEqual(decided.findingDecisions.slice(0,-1),triaged.findingDecisions)
  assert.equal(decided.findingDecisions.at(-1).decision,decision)
  assert.deepEqual([...new Set(decided.findingDecisions.at(-1).ids)],[first.id])
  assert.deepEqual(decided.results,triaged.results)
  assert.equal(decided.status,'queued')
  if(decision==='remediate'){
    assert.equal(decided.stage,'remediate')
    assert.equal(decided.remediationRounds,1)
    assert.deepEqual(decided.selectedFindings,[first,second])
    assert.deepEqual(decided.selectedFindings.flatMap(item=>item.repairPaths),paths)
  }else{
    assert.equal(decided.stage,'review')
    assert.equal(decided.remediationRounds,0)
  }
  assert.equal(sut.calls.length,0)
})

test('ordinary selection rejects incomplete clusters with distinct finding IDs',async t=>{
  const sut=makeSut(t),{app,task:{id}}=sut
  await app.command('task.validation-check',{id})
  const task=paused(sut)
  approveFixturePlan(sut,task,['file.txt'])
  t.mock.method(app.workflows,'pump',()=>{})
  const failure={title:'Shared validation failure',recommendation:'Correct the fixture',paths:['file.txt']}
  const failed=await app.command('validation.failure',{taskId:id,digest:task.baseline,reference:'ci/cluster',failures:[failure,failure]})
  const [first,second]=failed.results.at(-1).result.findings
  assert.equal(first.rootCauseKey,second.rootCauseKey)
  assert.notEqual(first.id,second.id)
  const selection={taskId:id,ids:[first.id],decision:'remediate',note:'Correct the validation cluster'}
  await assert.rejects(app.command('findings.select',selection),/same root-cause cluster/)
  assert.deepEqual(app.store.get('tasks',id),failed)
  const queued=await app.command('findings.select',{...selection,ids:[first.id,second.id]})
  assert.deepEqual(queued.selectedFindings,[first,second])
  assert.equal(queued.remediationRounds,1)
})

test('partial triage removes a disposed OpenAPI promotion from the forecast and actual correction route',async t=>{
  const path='README.md'
  const sut=makeSut(t,[result({paths:[path],proposals:[{title:'Correct guide',reason:'Remaining finding',changes:[{path,content:'# Corrected fixture\n'}]}]})])
  const {app,task:{id}}=sut
  const read=()=>app.store.get('tasks',id)
  const inspect=()=>app.command('task.inspect',{id})
  await app.command('task.validation-check',{id})
  assert.equal(read().workspaceValidation.status,'checked')
  deliverySkill(sut,'repo-openapi-docs')
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  const paths=[path,'api.yaml']
  const findings=paths.map((file,index)=>({id:index?'api':'guide',rootCauseKey:file,title:'Correct '+file,severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:index?'repo-openapi-docs':'repo-execute',repairPaths:[file],evidence:[file]}))
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),attempts:5,remediationRounds:0,
    autoConduct:false,delegateProposals:false,results:[{stage:'quality',baseline:task.baseline,result:result({paths,findings})}]})
  Object.assign(task.limits,{maxAttempts:10,maxRemediationRounds:0})
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',openapi:'claude',documentation:'openai-compatible'}}
  approveFixturePlan(sut,task,paths)
  task.documentation=structuredClone(task.plan.documentation)
  app.store.put('tasks',task)
  const all={taskId:id,ids:['guide','api']}
  const original=await inspect()
  const preview=await app.command('findings.scope-preview',all)
  assert.equal(original.budget.projection.projectedAttempts,10)
  assert.equal(original.budget.projection.rows[0].stage,'openapi')
  const triaged=await app.command('findings.select',{taskId:id,ids:['api'],decision:'false_positive',note:'Schema already matches'})
  assert.equal(triaged.status,'awaiting_findings_decision')
  assert.deepEqual(triaged.results,original.task.results)
  const before=read()
  const {budget,operatorDigest}=await inspect()
  const forecast=budget.projection
  const expected=['remediate','simplify','documentation-check','quality','review','understanding']
  assert.notEqual(operatorDigest,original.operatorDigest)
  assert.deepEqual(forecast.rows.map(row=>row.stage),expected)
  assert.deepEqual(forecast.calls,{gemini:1,codex:5})
  assert.deepEqual(budget.remediationEstimate.stages,expected)
  assert.equal(forecast.projectedAttempts,11)
  assert.equal(forecast.risks.rounds,true)
  assert.equal(forecast.risks.attempts,true)
  assert.deepEqual((await app.command('task.progress',{id})).projection,forecast)
  await assert.rejects(app.command('findings.scope-preview',all),/already been decided/)
  await assert.rejects(app.command('findings.scope-approve',{...all,digest:preview.digest,note:'Obsolete selection'}),/already been decided/)
  const selection={taskId:id,ids:['guide'],decision:'remediate',note:'Correct the remaining guide'}
  await assert.rejects(app.command('findings.select',selection),/exhausted/)
  assert.deepEqual(read(),before)
  const increase={taskId:id,digest:budget.digest,limits:{maxAttempts:11,maxRemediationRounds:1},note:'Reserve the remaining route'}
  await app.command('task.budget',increase)
  await assert.rejects(app.command('task.budget',increase),/Budget changed/)
  const increased=await inspect()
  assert.equal(increased.task.remediationRounds,0)
  assert.deepEqual(increased.task.findingDecisions,before.findingDecisions)
  assert.deepEqual(increased.budget.projection.rows,forecast.rows)
  assert.equal(increased.budget.projection.risks.attempts,false)
  assert.equal(increased.budget.projection.risks.rounds,false)
  const queued=await app.command('findings.select',selection)
  assert.deepEqual(queued.selectedFindings.map(item=>item.id),['guide'])
  assert.deepEqual(queued.findingDecisions.slice(0,-1),before.findingDecisions)
  assert.equal(queued.remediationRounds,1)
  assert.deepEqual((await inspect()).budget.projection.rows,forecast.rows)
  await app.workflows.perform(queued,new AbortController())
  const pending=await inspect()
  assert.equal(pending.task.status,'awaiting_changes_approval')
  const proposal=pending.proposals.find(item=>item.status==='pending')
  assert.deepEqual(proposal.changes.map(item=>item.path),[path])
  assert.equal(pending.budget.projection.projectedAttempts,11)
  const reservation=app.store.events(id).find(event=>event.type==='runtime_selected').data
  assert.equal(reservation.stage,forecast.rows[0].stage)
  assert.equal(reservation.provider,forecast.rows[0].provider)
  await assert.rejects(app.command('proposal.decide',{id:proposal.id,digest:'stale',decision:'approve',note:'Expired approval'}),/Proposal changed/)
  assert.equal(read().baseline,before.baseline)
  await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve the selected guide change'})
  const corrected=read()
  const route=app.store.events(id).find(event=>event.type==='remediation_route').data
  assert.equal(route.reason,'full_reconciliation')
  assert.deepEqual(route.paths,[path])
  assert.deepEqual(route.stages,expected.slice(1))
  assert.deepEqual(corrected.stages.slice(corrected.stageIndex),route.stages)
  assert.equal(corrected.stage,'simplify')
  assert.notEqual(corrected.baseline,before.baseline)
  assert.deepEqual(corrected.plan,before.plan)
  assert.deepEqual(corrected.findingDecisions.slice(0,-1),before.findingDecisions)
  assert.equal(corrected.remediationRounds,1)
})

test('unheld OpenAPI ownership follows the displayed scope digest and projected review route',async t=>{
  const path='api.yaml'
  const content='openapi: 3.1.0\n'
  const sut=makeSut(t,[result({paths:[path],proposals:[{title:'Correct schema',reason:'Selected finding',changes:[{path,content}]}]})])
  const {app,task:{id}}=sut
  await app.command('task.validation-check',{id})
  const read=()=>app.store.get('tasks',id)
  assert.equal(read().workspaceValidation.status,'checked')
  deliverySkill(sut,'repo-openapi-docs')
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  const finding={id:'schema',rootCauseKey:'schema',title:'Correct schema',severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:'repo-openapi-docs',repairPaths:[path],evidence:[path]}
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),autoConduct:false,delegateProposals:false,
    results:[{stage:'quality',baseline:task.baseline,result:result({paths:[path],findings:[finding]})}]})
  task.project.providerPolicy={provider:'codex',stages:{remediate:'gemini',openapi:'claude'}}
  approveFixturePlan(sut,task,['file.txt',path])
  task.documentation=structuredClone(task.plan.documentation)
  app.store.put('tasks',task)
  const before=read()
  assert.equal(before.automaticHoldContext,undefined)
  assert.equal(before.plan.documentation.openApi.status,'not_applicable')
  const inspect=()=>app.command('task.inspect',{id})
  const forecast=(await inspect()).budget.projection
  const checks=['quality','review','understanding']
  assert.deepEqual(forecast.rows.map(row=>row.stage),['openapi',...checks])
  assert.deepEqual(forecast.calls,{claude:1,codex:3})
  assert.deepEqual((await app.command('task.progress',{id})).projection,forecast)
  const input={taskId:id,ids:[finding.id]}
  await assert.rejects(app.command('findings.select',{...input,decision:'remediate',note:'Ordinary selection'}),/authorize the OpenAPI finding paths/)
  const preview=await app.command('findings.scope-preview',input)
  assert.deepEqual(preview.added,[])
  assert.deepEqual(preview.routes.openapi.map(item=>item.path),[path])
  assert.deepEqual(preview.routes.remediate,[])
  await assert.rejects(app.command('findings.scope-approve',{...input,digest:'stale',note:'Expired scope'}),/Finding scope changed/)
  assert.deepEqual(read(),before)
  const approved=await app.command('findings.scope-approve',{...input,digest:preview.digest,note:'Approve schema ownership'})
  assert.equal(approved.plan.approval.amendmentDigest,preview.digest)
  assert.notEqual(approved.plan.digest,before.plan.digest)
  assert.deepEqual(approved.plan.paths,before.plan.paths)
  assert.equal(approved.plan.documentation.openApi.status,'required')
  assert.deepEqual(approved.plan.documentation.openApi.paths,[path])
  assert.deepEqual(approved.findingBatches.map(batch=>[batch.stage,batch.paths]),[['openapi',[path]]])
  assert.equal(approved.remediationRounds,1)
  assert.deepEqual((await inspect()).budget.projection,forecast)
  await app.workflows.perform(approved,new AbortController())
  const pending=await inspect()
  assert.equal(pending.task.status,'awaiting_changes_approval')
  const proposal=pending.proposals.find(item=>item.status==='pending')
  assert.deepEqual(proposal.changes.map(change=>change.path),[path])
  assert.deepEqual(pending.budget.projection.rows,forecast.rows.slice(1))
  const reservation=app.store.events(id).find(event=>event.type==='runtime_selected').data
  assert.equal(reservation.stage,forecast.rows[0].stage)
  assert.equal(reservation.provider,forecast.rows[0].provider)
  await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve the schema correction'})
  const corrected=read()
  assert.notEqual(corrected.baseline,before.baseline)
  assert.equal(corrected.remediationRounds,1)
  assert.equal(corrected.stage,'quality')
  assert.deepEqual(corrected.stages.slice(corrected.stageIndex),checks)
  const route=app.store.events(id).find(event=>event.type==='remediation_route').data
  assert.equal(route.reason,'documentation_only')
  assert.deepEqual(route.stages,checks)
  assert.deepEqual(route.paths,[path])
})

for(const status of ['required','current'])test('scope promotion matches the subsequent '+status+' documentation assessment',async t=>{
  const outputs=[]
  const sut=makeSut(t,outputs)
  const {app,task:{id}}=sut
  await app.command('task.validation-check',{id})
  const read=()=>app.store.get('tasks',id)
  assert.equal(read().workspaceValidation.status,'checked')
  for(const skill of ['repo-openapi-docs','repo-simplify'])deliverySkill(sut,skill)
  t.mock.method(app.workflows,'pump',()=>{})
  const task=paused(sut,'awaiting_findings_decision')
  const groups=[['remediate','file.txt','corrected fixture'],['openapi','api.yaml','openapi: 3.1.0\n'],['documentation','README.md','# Corrected fixture\n']]
  const paths=groups.map(([,path])=>path)
  const findings=groups.map(([stage,path])=>({id:stage,rootCauseKey:stage,title:'Correct '+path,severity:'required',
    disposition:'must_fix_in_scope',remediationSkill:stage==='openapi'?'repo-openapi-docs':'repo-execute',repairPaths:[path],evidence:[path]}))
  const baseline=task.baseline
  Object.assign(task,{stage:'quality',stageIndex:task.stages.indexOf('quality'),autoConduct:true,delegateProposals:true,
    results:[{stage:'quality',baseline,result:result({paths,findings})}]})
  task.project.providerPolicy={provider:'codex',stages:{openapi:'gemini',documentation:'claude'}}
  approveFixturePlan(sut,task,paths)
  task.documentation=structuredClone(task.plan.documentation)
  app.store.put('tasks',task)
  app.workflows.conduct(task)
  const held=read()
  assert.equal(held.automaticHoldContext.kind,'finding_scope')
  const inspect=()=>app.command('task.inspect',{id})
  const progress=()=>app.command('task.progress',{id})
  const input={taskId:id,ids:findings.map(item=>item.id)}
  const preview=await app.command('findings.scope-preview',input)
  assert.equal(preview.digest,held.automaticHoldContext.digest)
  assert.deepEqual(preview.added,[])
  const before=await inspect()
  const forecast=before.budget.projection
  const checks=['quality','review','understanding']
  const tail=['simplify','documentation-check',...checks]
  const topics=['openapi','documentation']
  assert.deepEqual(forecast.rows.map(row=>row.stage),['remediate',...topics,...tail.slice(0,2),...topics,...checks])
  assert.deepEqual(forecast.rows.filter(row=>row.conditional).map(row=>row.stage),['simplify','documentation-check',...topics])
  assert.deepEqual(forecast.minimumCalls,{codex:4,gemini:1,claude:1})
  assert.deepEqual(forecast.calls,{codex:6,gemini:2,claude:2})
  assert.deepEqual((await progress()).projection,forecast)
  assert.deepEqual(read(),held)
  await assert.rejects(app.command('findings.scope-approve',{...input,digest:'stale',note:'Expired selection'}),/Finding scope changed/)
  assert.deepEqual(read(),held)
  assert.equal((await inspect()).operatorDigest,before.operatorDigest)
  const approved=await app.command('findings.scope-approve',{...input,digest:preview.digest,note:'Approve the displayed ownership'})
  assert.equal(approved.automaticHold,undefined)
  assert.equal(approved.remediationRounds,1)
  assert.notEqual(approved.plan.digest,held.plan.digest)
  assert.equal(approved.plan.approval.amendmentDigest,preview.digest)
  assert.deepEqual(approved.planRevisions.at(-1).plan,held.plan)
  for(const [kind,path] of [['openApi','api.yaml'],['other','README.md']]){
    assert.equal(held.plan.documentation[kind].status,'not_applicable')
    assert.equal(approved.plan.documentation[kind].status,'required')
    assert.deepEqual(approved.plan.documentation[kind].paths,[path])
  }
  assert.deepEqual((await inspect()).budget.projection,forecast)
  async function perform(stage,output){
    const queued=read()
    assert.equal(queued.status,'queued')
    assert.equal(queued.stage,stage)
    outputs.push(output)
    await app.workflows.perform(queued,new AbortController())
    assert.equal(outputs.length,0)
  }
  for(const [index,[stage,path,content]] of groups.entries()){
    assert.deepEqual(read().findingBatches[0].paths,[path])
    await perform(stage,result({paths:[path],proposals:[{title:'Correct '+path,reason:'Selected finding',changes:[{path,content}]}]}))
    const pending=await inspect()
    const proposal=pending.proposals.find(item=>item.status==='pending')
    assert.equal(pending.task.status,'awaiting_changes_approval')
    assert.deepEqual(proposal.changes.map(change=>change.path),[path])
    assert.deepEqual((await progress()).projection,pending.budget.projection)
    assert.deepEqual(pending.budget.projection.rows.map(row=>row.stage),forecast.rows.slice(index+1).map(row=>row.stage))
    assert.equal(pending.budget.projection.projectedAttempts,forecast.projectedAttempts)
    await app.command('proposal.decide',{id:proposal.id,digest:proposal.digest,decision:'approve',note:'Approve the exact group'})
    assert.notEqual(read().baseline,pending.task.baseline)
    assert.equal(read().baseline,workspaceDigest(task.cwd))
    assert.equal(readFileSync(join(task.cwd,path),'utf8'),content)
    assert.equal(read().plan.digest,approved.plan.digest)
  }
  const routes=app.store.events(id).filter(event=>event.type==='remediation_route')
  assert.equal(routes.length,1)
  assert.equal(routes[0].data.reason,'full_reconciliation')
  assert.deepEqual(routes[0].data.paths,paths)
  assert.deepEqual(routes[0].data.stages,tail)
  assert.equal(routes[0].data.fromBaseline,baseline)
  assert.equal(routes[0].data.toBaseline,read().baseline)
  await perform('simplify',result({paths:[]}))
  const documentation=structuredClone(approved.plan.documentation)
  documentation.openApi.status=status
  documentation.other.status=status
  await perform('documentation-check',result({paths,documentation}))
  const scheduled=await inspect()
  const repeated=status==='required'?topics:[]
  assert.deepEqual(scheduled.task.stages.slice(scheduled.task.stageIndex),[...repeated,...checks])
  assert.deepEqual(scheduled.budget.projection.rows.map(row=>row.stage),[...repeated,...checks])
  assert.ok(scheduled.budget.projection.rows.every(row=>!row.conditional))
  assert.equal(scheduled.budget.projection.projectedAttempts,forecast.projectedAttempts-2+repeated.length)
  for(const stage of repeated)await perform(stage,result({paths:[]}))
  const reservations=app.store.events(id).filter(event=>event.type==='runtime_selected')
  const expected=forecast.rows.slice(0,5+repeated.length)
  assert.deepEqual(reservations.map(({data})=>[data.stage,data.provider]),expected.map(row=>[row.stage,row.provider]))
  assert.equal(read().stage,'quality')
  assert.deepEqual(read().stages.slice(read().stageIndex),checks)
  assert.equal(read().remediationRounds,1)
  assert.equal(read().findingDecisions.length,1)
})

for(const related of [true,false])test('scope approval clears only the bound automatic hold '+related,async t=>{
  const {app,task,read}=mixedFindingFixture(t)
  approveFixturePlan({app},task,['file.txt','README.md'])
  app.workflows.conduct(task)
  const held=read()
  assert.equal(held.automaticHoldContext.kind,'finding_scope')
  const input={taskId:task.id,ids:['f0','f1']}
  const preview=await app.command('findings.scope-preview',input)
  assert.equal(held.automaticHoldContext.digest,preview.digest)
  if(!related){held.automaticHold='Independent lint hold';delete held.automaticHoldContext;app.store.put('tasks',held)}
  await assert.rejects(app.command('findings.scope-approve',{...input,digest:'stale',note:'Confirm'}),/changed/)
  assert.equal(read().automaticHold,held.automaticHold)
  const approved=await app.command('findings.scope-approve',{...input,digest:preview.digest,note:'Confirm exact ownership'})
  assert.equal(approved.automaticHold,related?undefined:'Independent lint hold')
  assert.equal(approved.remediationRounds,1)
})

test('generated file reconciliation binds the actual path, exact bytes and unchanged checkout',async t=>{
  const sut=makeSut(t)
  const task=paused(sut,'awaiting_artifacts')
  task.stage='documentation-check'
  const reservedPath='generated/placeholder.sql',path='generated/actual.sql'
  approveFixturePlan(sut,task,[reservedPath],[{path:reservedPath,kind:'generated',reason:'External generator'}])
  mkdirSync(join(task.cwd,'generated'))
  writeFileSync(join(task.cwd,path),'original')
  const input={taskId:task.id,path,reservedPath,reference:'fixture evidence',provenance:'fixture generator'}
  const preview=await sut.app.command('artifact.path-preview',input)
  assert.equal(preview.content,'original')
  writeFileSync(join(task.cwd,path),'reviewed change')
  await assert.rejects(sut.app.command('artifact.path-approve',{...input,digest:preview.digest,note:'Approve'}),/changed/)
  writeFileSync(join(task.cwd,'file.txt'),'outside scope')
  await assert.rejects(sut.app.command('artifact.path-preview',input),/Other workspace changes/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  const current=await sut.app.command('artifact.path-preview',input)
  const updated=await sut.app.command('artifact.path-approve',{...input,digest:current.digest,note:'Approve exact bytes'})
  assert.deepEqual(updated.plan.paths,[path])
  assert.deepEqual(updated.planRevisions[0].plan.paths,[reservedPath])
  assert.equal(updated.externalArtifacts[0].sourceDigest,digest('reviewed change'))
  assert.equal(updated.baseline,workspaceDigest(task.cwd))
  assert.equal(updated.status,'draft')
  assert.deepEqual(git(task.cwd,['ls-files','--others','--exclude-standard']),path)
  await assert.rejects(sut.app.command('artifact.path-approve',{...input,digest:current.digest,note:'Retry'}),/paused implementation/)
})

test('finding amendment preserves the review and routes selected paths in the same checkout',async t=>{
  const sut=makeSut(t)
  sut.app.workflows.closing=true
  const task=paused(sut,'awaiting_findings_decision')
  task.stage='quality'
  task.stageIndex=task.stages.indexOf('quality')
  const findings=['test.ts','README.md'].map((path,i)=>({id:'f'+i,rootCauseKey:'shared',title:'Correct '+path,repairPaths:[path],severity:'required',evidence:['file.txt'],recommendation:'Correct it'}))
  task.results=[{stage:task.stage,baseline:task.baseline,result:result({findings})}]
  approveFixturePlan(sut,task,['file.txt'])
  const input={taskId:task.id,ids:['f0','f1']}
  await assert.rejects(sut.app.command('findings.scope-preview',{...input,ids:['f0']}),/clusters/)
  const preview=await sut.app.command('findings.scope-preview',input)
  assert.deepEqual(preview.added,['test.ts','README.md'])
  assert.deepEqual(preview.routes.documentation.map(i=>i.path),['README.md'])
  await assert.rejects(sut.app.command('findings.scope-approve',{...input,digest:'stale',note:'Approve'}),/changed/)
  writeFileSync(join(task.cwd,'file.txt'),'unreviewed')
  await assert.rejects(sut.app.command('findings.scope-approve',{...input,digest:preview.digest,note:'Approve'}),/current review/)
  writeFileSync(join(task.cwd,'file.txt'),'before')
  const updated=await sut.app.command('findings.scope-approve',{...input,digest:preview.digest,note:'Correct both findings'})
  assert.equal(updated.id,task.id)
  assert.equal(updated.stage,'remediate')
  assert.deepEqual(updated.planRevisions[0].plan.paths,['file.txt'])
  assert.deepEqual(updated.findingBatches[0].paths,['test.ts'])
  sut.app.workflows.next(updated)
  assert.equal(updated.stage,'documentation')
  assert.deepEqual(updated.selectedFindings.map(f=>f.id),['f1'])
})

test('Husky support edits invalidate both commit and push approvals', async t => {
  const sut = makeSut(t)
  const husky = join(sut.repository,'.husky')
  mkdirSync(join(husky,'_'),{recursive:true})
  mkdirSync(join(husky,'scripts'))
  const helper = join(husky,'scripts','check.js')
  writeFileSync(helper,'// initial')
  for (const name of ['commit-msg','pre-push']) {
    writeFileSync(join(husky,'_',name),'#!/bin/sh\n. "$(dirname "$0")/h"\n',{mode:0o755})
    writeFileSync(join(husky,name),'exit 0\n')
  }
  writeFileSync(join(husky,'_','h'),'exit 0\n')
  git(sut.repository,['add','.husky'])
  git(sut.repository,['config','core.hooksPath','.husky/_'])
  writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const task = paused(sut)
  const plan = () => sut.app.command('git.plan',{taskId:task.id,groups:[{message:'Fixture',paths:['file.txt']}]})
  const commit = record => sut.app.command('git.commit',{id:record.id,digest:record.digest,note:'Approve',hooksAuthorized:true})
  const first = await plan()
  assert.ok(first.hooks.files.some(file => file.path === helper))
  writeFileSync(helper,'// revised')
  assert.equal((await commit(first)).status,'failed')
  assert.equal(git(task.cwd,['rev-parse','HEAD']),first.head)
  const second = await plan()
  assert.equal((await commit(second)).status,'completed')
  const remote = join(sut.root,'remote.git')
  execFileSync('git',['init','--bare',remote],{stdio:'ignore'})
  const publication = await sut.app.command('git.publish-plan',{deliveryId:second.id,remote,branch:'fixture'})
  writeFileSync(helper,'// revised again')
  await assert.rejects(sut.app.command('git.publish',{id:publication.id,digest:publication.digest,note:'Approve'}),/pre-push/)
  assert.throws(()=>git(remote,['rev-parse','refs/heads/fixture']))
})

test('a missing project policy enables no repair and mismatched verifier bytes stay unexecuted', async t => {
  const {reviewPolicy,projectPatternReview} = await import('../src/project-pattern-review.mjs')
  const sut = makeSut(t)
  assert.deepEqual(reviewPolicy([]),{lintRepairRules:[]})
  const path = '.codex/review/example.mjs'
  const declaration = {path,sha256:digest('approved'),extensions:['.txt'],messages:{}}
  const evidence = await projectPatternReview(sut.task,declaration,[{path,content:'changed'}])
  assert.equal(evidence.status,'unverified_script')
  assert.equal(evidence.verifierDigest,digest('changed'))
})

test('an unchanged pending commit plan is reused and refresh asks the model again',async t=>{
  const plan={summary:'One coherent change',questions:[],groups:[{message:'fix: update fixture',paths:['file.txt'],reason:'Behavior'}],excluded:[]}
  const sut=makeSut(t,[plan,plan]);deliverySkill(sut,'repo-commit')
  writeFileSync(join(sut.workspace.path,'file.txt'),'after');const task=paused(sut)
  const first=await sut.app.command('git.suggest',{taskId:task.id,notes:'Same notes'})
  const reused=await sut.app.command('git.suggest',{taskId:task.id,notes:'Same notes'})
  assert.equal(sut.calls.length,1);assert.equal(reused.commitPlanning.deliveryId,first.commitPlanning.deliveryId)
  assert.ok(sut.app.store.events(task.id).some(event=>event.type==='delivery_preparation_reused'))
  await sut.app.command('git.suggest',{taskId:task.id,notes:'Same notes',refresh:true})
  assert.equal(sut.calls.length,2)
})

async function idle(sut){await new Promise(r=>setTimeout(r,20));while(sut.app.workflows.active.size)await new Promise(r=>setTimeout(r,20))}
function lintProposal(sut,{delegate=true,path='file.txt'}={}) {
  writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const task=paused(sut,'awaiting_changes_approval');task.plan.digest=task.plan.approval.digest='plan';task.stage='quality'
  task.delegateLintFixes=delegate
  const proposal=prepareProposal(sut.app.store,task,task.project,task.cwd,{title:'ESLint fixes on changed lines',reason:'Fixture lint fix',
    changes:[{path,content:'after;\n'}]},[path])
  task.proposalIds=[proposal.id];task.lintProposalId=proposal.id;sut.app.store.put('tasks',task)
  return {task,proposal}
}

test('lint delegation applies only the verified pending ESLint proposal',async t=>{
  const sut=makeSut(t);const {task,proposal}=lintProposal(sut)
  sut.app.workflows.conduct(sut.app.store.get('tasks',task.id))
  await idle(sut)
  const applied=sut.app.store.get('proposals',proposal.id)
  assert.equal(applied.status,'applied');assert.equal(applied.decision.actor,'delegated_lint')
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'after;\n')
})

test('lint fixes wait for the operator without delegation or outside the approved plan',async t=>{
  const sut=makeSut(t);const {task,proposal}=lintProposal(sut,{delegate:false})
  sut.app.workflows.conduct(sut.app.store.get('tasks',task.id))
  assert.equal(sut.app.store.get('proposals',proposal.id).status,'pending')
  const stored=sut.app.store.get('tasks',task.id);stored.delegateLintFixes=true;stored.plan.paths=['migration.sql'];sut.app.store.put('tasks',stored)
  sut.app.workflows.conduct(sut.app.store.get('tasks',task.id))
  assert.equal(sut.app.store.get('proposals',proposal.id).status,'pending')
  assert.match(sut.app.store.get('tasks',task.id).automaticHold,/Lint delegation/)
})

test('lint delegation skips when the workspace cwd is reserved or the activity is archived',async t=>{
  const sut=makeSut(t);const {task,proposal}=lintProposal(sut)
  sut.app.workflows.reserved.add(task.cwd)
  assert.equal(sut.app.workflows.conductLintFixes(sut.app.store.get('tasks',task.id)),false)
  sut.app.workflows.conduct(sut.app.store.get('tasks',task.id))
  assert.equal(sut.app.store.get('proposals',proposal.id).status,'pending')
  assert.equal(sut.app.store.get('tasks',task.id).automaticHold,undefined)
  sut.app.workflows.reserved.delete(task.cwd)
  const stored=sut.app.store.get('tasks',task.id)
  stored.organization={...(stored.organization||{}),state:'archived'}
  sut.app.store.put('tasks',stored)
  assert.equal(sut.app.workflows.conductLintFixes(sut.app.store.get('tasks',task.id)),false)
  sut.app.workflows.conduct(sut.app.store.get('tasks',task.id))
  assert.equal(sut.app.store.get('proposals',proposal.id).status,'pending')
  assert.equal(sut.app.store.get('tasks',task.id).automaticHold,undefined)
})

test('installation input persists across restart and guarded selection preserves existing routing', async t => {
  const sut = makeSut(t)
  const cli = await fixtureCli(t, sut)
  const source = readFileSync('skills/install-factory/SKILL.md','utf8')
  assert.equal(source,readFileSync('.claude/skills/install-factory/SKILL.md','utf8'))
  const example = JSON.parse(source.match(/'(\{"provider".+?\})'/)[1])
  await cli('factory.provider',{...example,provider:'gemini'})
  const {root} = sut.app.store
  sut.app.close()
  const restarted = factoryApplication({root,origin:'http://localhost'})
  t.after(()=>restarted.close())
  assert.deepEqual(await restarted.command('factory.selection'),{defaultProvider:'gemini',routed:false})
  const routing = {id:'routing',defaultProvider:'gemini',stages:{review:{provider:'claude'}}}
  restarted.store.put('settings',routing)
  await assert.rejects(restarted.command('factory.provider',example), /existing routing/)
  assert.deepEqual(restarted.store.get('settings','routing'),routing)
  assert.equal(restarted.store.get('settings','provider').provider,'gemini')
})

test('CLI review and two scoped MCP clients share report identity without write authority', async t => {
  const {Client} = await import('@modelcontextprotocol/sdk/client/index.js')
  const {StdioClientTransport} = await import('@modelcontextprotocol/sdk/client/stdio.js')
  const output = {summary:'Fixture analysis',paths:[],proposals:[],findings:[],validationGaps:['Pending fixture validation']}
  const probes = []
  const sut = makeSut(t,[output,output],async provider=>{
    probes.push(provider)
    return {status:[1,3].includes(probes.length)?'blocked':'ready'}
  })
  const cli = await fixtureCli(t,sut)
  const {id:projectId} = await cli('project.save',{repository:sut.repository,instructionsRoot:sut.repository,instructionPaths:['AGENTS.md'],name:'Pilot'})
  const {id} = await cli('task.create',{projectId,profile:'code-review',provider:'gemini',goal:'Review fixture'})
  async function connect(interactive=false,activityId) {
    const client = new Client({name:'pilot',version:'1'})
    const config = JSON.parse(readFileSync('plugins/engineer-factory/.mcp.json','utf8'))['engineer-factory']
    await client.connect(new StdioClientTransport({command:process.execPath,
      args:config.args.filter(arg=>interactive || arg!=='--interactive').map(arg=>arg.replace('${ENGINEER_FACTORY_HOME}',process.cwd())),
      env:{ENGINEER_FACTORY_DATA:sut.app.store.root,ENGINEER_FACTORY_PROJECT:projectId,...(activityId && {ENGINEER_FACTORY_ACTIVITY:activityId})}}))
    t.after(()=>client.close())
    assert.deepEqual((await client.listTools()).tools.map(tool=>tool.name),['factory_activities','factory_progress','factory_report',...(interactive && !activityId?['factory_request_review','factory_request_feature','factory_request_settings','factory_request_action']:[])])
    return async (name,args={},error=false)=>{
      const result = await client.callTool({name,arguments:args})
      assert.equal(Boolean(result.isError),error,JSON.stringify(result.content).slice(0,250))
      if(!error)return JSON.parse(result.content[0].text)
    }
  }
  const first = await connect()
  assert.deepEqual((await first('factory_activities')).activities.map(row=>row.id),[id])
  await first('factory_progress',{id:sut.task.id},true)
  await first('factory_progress',{id,projectId},true)
  await first('task.approve-plan',{id},true)
  await first('factory_report',{id:'../session'},true)
  const blocked = await cli('task.review-preview',{id})
  assert.equal(blocked.blocked.length,2)
  assert.deepEqual(probes,['gemini'])
  const {reviewDigest,selection,blocked:pending} = await cli('task.review-preview',{id})
  assert.deepEqual(pending,[])
  assert.deepEqual(selection.stages.map(stage=>stage.stage).sort(),['quality','review'])
  await assert.rejects(sut.app.command('task.start',{id,reviewDigest:'stale'}),/selection changed/)
  writeFileSync(join(sut.repository,'file.txt'),'changed')
  await assert.rejects(sut.app.command('task.start',{id,reviewDigest}),/input changed/)
  assert.equal(sut.calls.length,0)
  writeFileSync(join(sut.repository,'file.txt'),'before')
  await assert.rejects(sut.app.command('task.start',{id,reviewDigest}),/provider unavailable/)
  assert.equal(sut.calls.length,0)
  await cli('task.start',{id,reviewDigest})
  await first('factory_request_review',{},true)
  const second = await connect(true)
  await second('factory_request_review',{authorize:true},true)
  await second('factory_request_settings',{provider:'claude'},true)
  await second('factory_request_feature',{goal:'untrusted'},true)
  await second('factory_request_action',{id,decision:'approve'},true)
  await second('factory_request_action',{id:sut.task.id},true)
  let state
  for(let attempt=0;attempt<100;attempt++){
    state = await second('factory_progress',{id})
    if (!['running','queued'].includes(state.status)) break
    await new Promise(resolve=>setTimeout(resolve,50))
  }
  assert.equal(state.status,'completed')
  const {reviewReport} = await cli('task.report',{id})
  assert.equal(reviewReport.complete,true)
  const other=await cli('task.create',{projectId,profile:'code-review',provider:'gemini',goal:'Another review'})
  const restricted=await connect(true,id)
  assert.deepEqual((await restricted('factory_activities')).activities.map(row=>row.id),[id])
  await restricted('factory_progress',{id:other.id},true)
  await restricted('factory_report',{id:other.id},true)
  await restricted('factory_request_review',{},true)
  for(const read of [first,second,restricted]){
    const {report} = await read('factory_report',{id})
    assert.equal(report.digest,reviewReport.digest)
    assert.equal(report.markdown,reviewReport.markdown)
  }
  assert.equal(sut.app.store.list('proposals').length,0)
  assert.equal(git(sut.repository,['status','--porcelain']),'')
})

for(const action of ['finish','rollback','stale','changed'])test('feedback recovery binds physical files and decision receipts: '+action,async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  const task=read()
  const proposal=prepareProposal(app.store,task,task.project,task.cwd,{title:'Recovery fixture',reason:'Preserve output',
    changes:[{path:'result.txt',content:'recovered'}]},task.plan.paths)
  proposal.status='applying'
  proposal.decision={decision:'approve',actor:'local_operator',digest:proposal.digest,note:'Checked'}
  proposal.feedbackMatch={actor:'local_operator',confirmed:true,selection:task.plan.feedback.selection,
    planDigest:task.plan.digest,proposalDigest:action==='stale'?'old':proposal.digest}
  app.store.put('proposals',proposal)
  task.proposalIds=[proposal.id]
  task.status='awaiting_changes_approval'
  app.store.put('tasks',task)
  const path=join(task.cwd,'result.txt')
  if(action==='rollback')writeFileSync(path,'recovered')
  const preview=await app.command('proposal.recover',{id:proposal.id})
  if(action==='changed')app.workflows.checkPullFeedback=async()=>false
  const run=()=>app.command('proposal.recover',{id:proposal.id,digest:preview.digest,action:action==='rollback'?action:'finish',note:'Checked recovery'})
  if(['stale','changed'].includes(action)){
    await assert.rejects(run(),/fresh feedback proposal|HEAD changed/)
    assert.equal(app.store.get('proposals',proposal.id).status,'applying')
    assert.equal(read().status,'awaiting_changes_approval')
  }else{
    await run()
    assert.equal(read().status,'revision_required')
    assert.equal(read().baseline,workspaceDigest(task.cwd))
    const stored=app.store.get('proposals',proposal.id)
    assert.equal(stored.status,action==='finish'?'applied':'rolled_back')
    assert.deepEqual(stored.decision,proposal.decision)
  }
  if(action==='finish')assert.equal(readFileSync(path,'utf8'),'recovered')
  else assert.throws(()=>readFileSync(path),/ENOENT/)
})

for(const stage of ['execute','quality','review'])test('feedback rejects self citation in '+stage,async t=>{
  const {task}=await makeFeedbackSut(t,false)
  task.stage=stage
  const search=collectFeedbackPrecedents(task)
  search.references.push({path:'result.txt',ref:'result.txt:1'})
  const rows=task.plan.feedback.assessments.map(row=>({...row,support:[...row.support,'result.txt:1']}))
  assert.throws(()=>validateFeedbackAssessment(task,{feedbackAssessment:rows},search),/distinct verified/)
})

for(const changed of ['local','remote','cancel'])test('feedback rechecks after a remote wait during triage: '+changed,async t=>{
  const {app,approval,read}=await makeFeedbackSut(t,false)
  await app.command('task.approve-plan',approval)
  const task=read(),controller=new AbortController()
  let sent=false
  app.workflows.checkPullFeedback=async()=>{
    if(changed==='local')writeFileSync(join(task.cwd,'file.txt'),'unreviewed')
    if(changed==='cancel')controller.abort()
    return changed!=='remote'
  }
  const guarded=app.workflows.feedbackTriageModel(task,controller,{run:async()=>{sent=true}})
  await assert.rejects(guarded.run({}),/workspace changed|HEAD changed|aborted/i)
  assert(!sent)
})

for(const fresh of [true,false,'replace'])test('feedback automatic preservation verifies the live discussion before applying: '+fresh,async t=>{
  const {app,task,approval,read}=await makeFeedbackSut(t,false)
  const {digest:old,...plan}=task.plan
  plan.feedback.allowDelegation=true
  task.requestedConduct='automatic'
  task.plan={...plan,digest:digest(plan)}
  app.store.put('tasks',task)
  await app.command('task.approve-plan',{...approval,digest:task.plan.digest,conduct:'automatic'})
  const current=read()
  const proposal=prepareProposal(app.store,current,current.project,current.cwd,{title:'Fixture',reason:'Preserve',
    changes:[{path:'result.txt',content:'same behavior'}]},current.plan.paths)
  current.feedbackReceipts={plan:current.plan.digest,baseline:current.baseline,proposals:[{id:proposal.id,digest:proposal.digest}]}
  current.proposalIds=[proposal.id]
  current.status='awaiting_changes_approval'
  app.store.put('tasks',current)
  if(fresh==='replace'){
    const decision=async()=> (await app.command('factory.activities',{projectId:current.projectId,detail:true}))
      .find(row=>row.id===current.id).forecast.some(g=>g.reason==='proposal_changes')
    assert.equal(await decision(),false)
    await app.command('proposal.revise',{id:proposal.id,digest:proposal.digest,
      changes:[{path:'result.txt',content:'Different'}],note:'Replace fixture'})
    assert.equal(await decision(),true)
    return
  }
  app.workflows.checkPullFeedback=async()=>fresh
  await app.workflows.applyVerifiedFeedback(current)
  const saved=app.store.get('proposals',proposal.id)
  assert.equal(saved.status,fresh?'applied':'pending')
  if(fresh)assert.equal(saved.decision.actor,'delegated_agent')
  else assert(read().automaticHold)
})

test('feedback batch binds the full selection and journals both matches',async t=>{
  const {task,app,approval,read}=await makeFeedbackSut(t,false)
  const {digest:old,...plan}=task.plan
  plan.paths.push('extra.txt')
  task.plan={...plan,digest:digest(plan)}
  app.store.put('tasks',task)
  await app.command('task.approve-plan',{...approval,digest:task.plan.digest})
  const current=read()
  const batch=plan.paths.map(path=>{
    const {id,digest}=prepareProposal(app.store,current,current.project,current.cwd,
      {title:'Fixture',reason:'Preserve',changes:[{path,content:'same behavior'}]},plan.paths)
    return {id,digest}
  })
  current.proposalIds=batch.map(item=>item.id)
  current.status='awaiting_changes_approval'
  app.store.put('tasks',current)
  const request={...batch[0],batch,decision:'approve',note:'Checked both',operatorTaskId:current.id,
    projectId:current.projectId,operatorDigest:digest(current),
    feedbackBatch:{confirmed:true,planDigest:current.plan.digest,proposals:batch.slice(0,1)}}
  await assert.rejects(app.command('proposal.decide',request),/complete displayed feedback selection/)
  for(const {id} of batch)assert.equal(app.store.get('proposals',id).status,'pending')
  request.feedbackBatch.proposals=batch
  await app.command('proposal.decide',request)
  for(const {id,digest} of batch){
    const saved=app.store.get('proposals',id)
    assert.equal(saved.status,'applied')
    assert.equal(saved.feedbackMatch.proposalDigest,digest)
  }
})
