import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git } from '../src/files.mjs'
import { triageResult } from '../src/backlog-triage.mjs'

async function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(),'el-triage-'))
  const repo = join(root,'repository')
  mkdirSync(repo)
  git(repo,['init','-b','develop'])
  writeFileSync(join(repo,'AGENTS.md'),'Fixture instructions')
  git(repo,['add','.'])
  git(repo,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Base'])
  git(root,['clone','--bare',repo,'remote.git'])
  git(repo,['remote','add','origin',join(root,'remote.git')])
  writeFileSync(join(repo,'AGENTS.md'),'Uncommitted instructions')
  const calls = []
  const row = {status:'pending',effort:'easy',readiness:'ready',decision:'',remaining:'Add behavior',evidence:'Entry point inspected',paths:['AGENTS.md'],rationale:'Local change'}
  const app = application({root:join(root,'data'),origin:'http://127.0.0.1:4328',model:{async run(input) {
    calls.push(input)
    return { result:{cards:{'TEST-1':row,'TEST-2':{...row,status:'unclear',effort:'unknown',paths:[],readiness:'needs_decision',decision:'Identify endpoint'}}}, usage:{input_tokens:20,output_tokens:10} }
  }}})
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true})})
  const project = app.projects.save({repository:repo,instructionsRoot:repo,instructionPaths:['AGENTS.md']})
  const links = ['TEST-1','TEST-2'].map(key=>'https://fixture.atlassian.net/browse/'+key)
  app.store.put('connectors',{id:'fixture',kind:'jira',jiraSite:{url:'https://fixture.atlassian.net'}})
  app.connectors.resolve = async (_,url)=>({provider:'jira',url,key:url.split('/').pop(),body:'Imported scope',title:'Card'})
  const source = await app.command('source.import',{projectId:project.id,links})
  return {app,project,source,calls,repo,row}
}

test('triage pins remote develop, checks both Jira cards in one turn and preserves execution as a separate activity', async t=>{
  const {app,project,source,calls,repo,row} = await makeSut(t)
  const input = {profile:'backlog-triage',projectId:project.id,sourceImportId:source.id}
  const task = await app.command('task.create',input)
  assert.equal(task.status,'draft')
  assert.equal(task.baseSha,git(repo,['rev-parse','HEAD']))
  assert.notEqual(task.cwd,repo)
  assert.equal(git(task.cwd,['status','--porcelain']),'')
  await app.command('task.start',{id:task.id})
  for(let i=0;i<150 && !['completed','failed'].includes(app.store.get('tasks',task.id).status);i++)await new Promise(resolve=>setTimeout(resolve,20))
  const result = await app.command('task.inspect',{id:task.id})
  assert.equal(result.task.status,'completed',result.task.error)
  assert.equal(calls.length,1)
  assert.equal(calls[0].project.model,null)
  assert.equal(result.task.results[0].requestedRuntime.model,null)
  assert.equal(result.task.results[0].requestedRuntime.source,'automatic')
  assert.equal(calls[0].project.reasoning,'medium')
  assert.deepEqual(calls[0].schema.properties.cards.required,['TEST-1','TEST-2'])
  assert.equal(result.usage.total,30)
  assert.deepEqual(result.task.proposalIds,[])
  assert.equal(app.store.list('tasks').length,1)
  const revised={taskId:task.id,key:'TEST-1',previous:'easy',effort:'hard',note:'A concurrent writer was found'}
  await app.command('task.triage-effort',revised)
  await assert.rejects(app.command('task.triage-effort',revised),/estimate changed/)
  assert.equal(app.store.get('tasks',task.id).triageEstimates['TEST-1'][0].effort,'hard')
  assert.equal(result.task.results[0].result.cards['TEST-1'].effort,'easy')
  assert.throws(()=>triageResult(task,{cards:{'TEST-1':row}}),/cada card/)
  assert.throws(()=>triageResult(task,{cards:{'TEST-1':row,'TEST-2':{...row,paths:['missing.txt']}}}))
  await assert.rejects(app.command('task.create',{...input,workspaceId:task.workspaceId}),/origin.develop/)
})

test('promotion uses readiness defaults and honors an explicitly selected hotfix', async t => {
  const { app, project, source, row } = await makeSut(t)
  const triage = await app.command('task.create', { profile: 'backlog-triage', projectId: project.id, sourceImportId: source.id })
  app.store.put('tasks', { ...triage, status: 'completed', results: [{ result: { cards: {
    'TEST-1': row, 'TEST-2': { ...row, status: 'unclear', readiness: 'needs_decision' },
  } } }] })
  const selection = { taskId: triage.id, keys: ['TEST-1', 'TEST-2'] }
  const defaults = await app.command('task.triage-promote-preview', selection)
  app.store.put('source-imports', { ...source, items: source.items.map(item => ({
    ...item, body: 'Hotfix requested for retry handling.',
  })) })
  const updated = await app.command('task.triage-promote-preview', selection)
  assert.deepEqual(updated, defaults)
  const [ready, unclear] = updated.cards
  assert.deepEqual([ready.key, ready.profile, ready.base.expectedBranch], ['TEST-1', 'feature', 'develop'])
  assert.deepEqual([unclear.key, unclear.profile, unclear.base], ['TEST-2', 'question', null])

  const request = { taskId: triage.id, keys: ['TEST-1'], choices: { 'TEST-1': { profile: 'hotfix' } } }
  const preview = await app.command('task.triage-promote-preview', request)
  const [{ profile, base }] = preview.cards
  assert.equal(profile, 'hotfix')
  assert.equal(base.expectedBranch, 'develop')
  assert.deepEqual(base.conflicts, [])
  const promotion = await app.command('task.triage-promote', { ...request, choices: { 'TEST-1': {
    profile, baseOrigin: base.origin, gitSnapshotId: base.snapshotId, gitSnapshotDigest: base.snapshotDigest, baseChoiceDigest: base.digest,
  } } })
  const child = app.store.get('tasks', promotion.created[0].taskId)
  assert.equal(child.profile, 'hotfix')
  assert.equal(child.branch, 'fix/TEST-1')
  assert.equal(git(child.cwd, ['rev-parse', 'HEAD']), base.headSha)
})

test('hotfix promotion pins the explicitly configured remote base', async t => {
  const { app, project, source, repo, row } = await makeSut(t)
  const releaseBranch = 'release/stable'
  await app.command('project.save', { ...project, hotfixBaseBranch: releaseBranch })
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Release base'])
  const releaseSha = git(repo, ['rev-parse', 'HEAD'])
  git(repo, ['push', 'origin', 'HEAD:refs/heads/' + releaseBranch])

  const triage = await app.command('task.create', { profile: 'backlog-triage', projectId: project.id, sourceImportId: source.id })
  assert.notEqual(triage.baseSha, releaseSha)
  app.store.put('tasks', { ...triage, status: 'completed', results: [{ result: { cards: { 'TEST-1': row } } }] })
  const request = { taskId: triage.id, keys: ['TEST-1'], choices: { 'TEST-1': { profile: 'hotfix' } } }
  const preview = await app.command('task.triage-promote-preview', request)
  const [{ profile, base }] = preview.cards
  assert.equal(profile, 'hotfix')
  assert.equal(base.origin, 'remote')
  assert.equal(base.expectedBranch, releaseBranch)
  assert.deepEqual([base.baseRef, base.headRef], [releaseBranch, releaseBranch])
  assert.deepEqual([base.baseSha, base.headSha], [releaseSha, releaseSha])
  assert.deepEqual(base.conflicts, [])

  const promotion = await app.command('task.triage-promote', { ...request, choices: { 'TEST-1': {
    profile, baseOrigin: base.origin, gitSnapshotId: base.snapshotId, gitSnapshotDigest: base.snapshotDigest, baseChoiceDigest: base.digest,
  } } })
  const child = app.store.get('tasks', promotion.created[0].taskId)
  assert.equal(child.profile, 'hotfix')
  assert.equal(child.branch, 'fix/TEST-1')
  assert.equal(child.implementationBase.digest, base.digest)
  assert.equal(git(child.cwd, ['rev-parse', 'HEAD']), releaseSha)
})

test('promotion previews replace unavailable snapshots and snapshots from a previous origin', async t => {
  for (const scenario of ['missing record', 'missing directory', 'missing commit', 'changed origin']) {
    await t.test(scenario, async t => {
      const { app, project, source, row, repo } = await makeSut(t)
      const triage = await app.command('task.create', { profile: 'backlog-triage', projectId: project.id, sourceImportId: source.id })
      app.store.put('tasks', { ...triage, status: 'completed', results: [{ result: { cards: { 'TEST-1': row } } }] })
      const selection = { taskId: triage.id, keys: ['TEST-1'] }
      const preview = async () => (await app.command('task.triage-promote-preview', selection)).cards[0].base
      const original = await preview()
      assert.equal(original.snapshotId, triage.reviewProvenance.id)
      const choices = (base, decision = base.digest) => ({ 'TEST-1': { baseOrigin: 'remote', gitSnapshotId: base.snapshotId,
        gitSnapshotDigest: base.snapshotDigest, baseChoiceDigest: decision } })
      const snapshot = app.store.get('git-snapshots', original.snapshotId)
      if (scenario === 'changed origin') {
        const remote = join(repo, '..', 'replacement.git')
        git(repo, ['clone', '--bare', snapshot.remote, remote])
        git(repo, ['remote', 'set-url', 'origin', remote])
      }
      git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-m', 'Advance remote'])
      git(repo, ['push', 'origin', 'develop'])
      const nextSha = git(repo, ['rev-parse', 'HEAD'])
      if (scenario === 'missing record') {
        rmSync(app.store.path('git-snapshots', snapshot.id))
      } else if (scenario !== 'changed origin') {
        rmSync(snapshot.directory, { recursive: true })
        if (scenario === 'missing commit') git(repo, ['init', '--bare', snapshot.directory])
      } else {
        await assert.rejects(app.command('task.triage-promote', { ...selection, choices: choices(original) }), /configured Git remote changed/)
      }

      await assert.rejects(app.command('task.triage-promote-preview', { ...selection, choices: choices(original) }))
      const replacement = await preview()
      assert.notEqual(replacement.snapshotId, original.snapshotId)
      assert.notEqual(replacement.digest, original.digest)
      assert.equal(replacement.baseSha, nextSha)
      assert.equal(replacement.headSha, nextSha)
      assert.equal(replacement.context.triageSha, triage.baseSha)
      assert.notEqual(nextSha, triage.baseSha)
      const wrongSnapshot = { ...replacement, snapshotDigest: original.snapshotDigest }
      await assert.rejects(app.command('task.triage-promote-preview', { ...selection, choices: choices(wrongSnapshot) }), /displayed Git snapshot/)
      await assert.rejects(app.command('task.triage-promote', { ...selection, choices: choices(replacement, original.digest) }), /Confirm the displayed base/)
      assert.equal(app.store.list('tasks').length, 1)
      const promotion = await app.command('task.triage-promote', { ...selection, choices: choices(replacement) })
      const child = app.store.get('tasks', promotion.created[0].taskId)
      assert.equal(git(child.cwd, ['rev-parse', 'HEAD']), nextSha)
      assert.equal(child.implementationBase.digest, replacement.digest)
      assert.equal(child.implementationBase.context.triageSha, triage.baseSha)
    })
  }
})

test('question promotion recovery preserves the original start request', async t => {
  for (const start of [true, false]) {
    await t.test(start ? 'queues the existing draft once' : 'keeps the existing draft', async t => {
      const { app, project, source, row } = await makeSut(t)
      const triage = await app.command('task.create', { profile: 'backlog-triage', projectId: project.id, sourceImportId: source.id })
      const question = { ...row, status: 'unclear', readiness: 'needs_decision', decision: 'Identify endpoint' }
      app.store.put('tasks', { ...triage, status: 'completed', results: [{ result: { cards: { 'TEST-2': question } } }] })
      app.workflows.pump = () => {}
      const lockPath = app.store.path('locks', 'triage-promotion-' + triage.id)
      const put = app.store.put.bind(app.store)
      app.store.put = (collection, record) => {
        if (collection === 'tasks' && record.id === triage.id && record.promotedCards?.['TEST-2']) {
          assert.equal(JSON.parse(readFileSync(lockPath, 'utf8')).pid, process.pid)
          throw new Error('Fixture promotion link persistence failed')
        }
        return put(collection, record)
      }
      const input = { taskId: triage.id, keys: ['TEST-2'] }
      try {
        await assert.rejects(app.command('task.triage-promote', { ...input, start }), /promotion link persistence failed/)
      } finally { app.store.put = put }
      const [child] = app.store.list('tasks').filter(task => task.parentTaskId === triage.id)
      assert.equal(child.profile, 'question')
      assert.equal(child.status, 'draft')
      assert.equal(app.store.get('tasks', triage.id).promotedCards, undefined)

      app.close()
      const restarted = application({ root: app.store.root, origin: app.store.origin, model: app.workflows.model })
      t.after(() => restarted.close())
      restarted.workflows.pump = () => {}
      const owner = { pid: process.pid, origin: app.store.origin }
      writeFileSync(lockPath, JSON.stringify(owner))
      for (const command of ['task.triage-promote-preview', 'task.triage-promote']) {
        await assert.rejects(restarted.command(command, { ...input, start: true }), /still owns/)
        assert.deepEqual(JSON.parse(readFileSync(lockPath, 'utf8')), owner)
      }
      writeFileSync(lockPath, JSON.stringify({ ...owner, pid: 2147483647 }))
      const preview = await restarted.command('task.triage-promote-preview', { ...input, start: true })
      assert.deepEqual(preview.cards, [])
      assert.equal(preview.skipped[0].taskId, child.id)

      for (let attempt = 0; attempt < 2; attempt++) {
        const retry = await restarted.command('task.triage-promote', { ...input, start: true })
        assert.deepEqual(retry.created, [])
        assert.equal(retry.skipped[0].taskId, child.id)
        assert.equal(retry.promotedCards['TEST-2'].startRequested, start)
      }
      assert.equal(app.store.get('tasks', child.id).status, start ? 'queued' : 'draft')
      assert.equal(app.store.events(child.id).filter(event => event.type === 'queued').length, start ? 1 : 0)
      assert.equal(app.store.list('tasks').filter(task => task.parentTaskId === triage.id).length, 1)
    })
  }
})

test('triage supports Linear cards on project main branch and promotes ready or selected cards to the pipeline without duplicates', async t => {
  const root = mkdtempSync(join(tmpdir(), 'el-triage-linear-'))
  const repo = join(root, 'repository')
  mkdirSync(repo)
  git(repo, ['init', '-b', 'main'])
  writeFileSync(join(repo, 'AGENTS.md'), 'Main branch instructions')
  git(repo, ['add', '.'])
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-m', 'Base'])
  git(root, ['clone', '--bare', repo, 'remote.git'])
  git(repo, ['remote', 'add', 'origin', join(root, 'remote.git')])
  const app = application({
    root: join(root, 'data'),
    origin: 'http://127.0.0.1:4328',
    model: {
      async run() {
        return {
          result: {
            cards: {
              'LIN-1': { status: 'pending', effort: 'easy', readiness: 'ready', decision: '', remaining: 'Implement Linear feature', evidence: 'Entry checked', paths: ['AGENTS.md'], rationale: 'Ready' },
              'LIN-2': { status: 'unclear', effort: 'unknown', readiness: 'needs_decision', decision: 'Clarify API shape', remaining: 'Need spec', evidence: 'Ambiguous', paths: [], rationale: 'Unclear' },
              'LIN-3': { status: 'covered', effort: 'none', readiness: 'no_work', decision: '', remaining: 'Already done', evidence: 'Found in main', paths: ['AGENTS.md'], rationale: 'Covered' },
            },
          },
          usage: { input_tokens: 15, output_tokens: 15 },
        }
      },
    },
  })
  t.after(() => { app.close(); rmSync(root, { recursive: true, force: true }) })
  const project = app.projects.save({ repository: repo, instructionsRoot: repo, instructionPaths: ['AGENTS.md'], baseBranch: 'main' })
  app.store.put('connectors', { id: 'lin', kind: 'linear', endpoint: 'https://mcp.linear.app/mcp', taskTool: 'get_issue', readTools: ['get_issue'] })
  app.connectors.resolve = async (_, url) => ({ provider: 'linear', url, key: url.split('/').at(-2), body: 'Linear issue details', title: 'Linear task' })
  const links = ['LIN-1', 'LIN-2', 'LIN-3'].map(k => `https://linear.app/team/issue/${k}/slug`)
  const source = await app.command('source.import', { projectId: project.id, links })

  const triage = await app.command('task.create', { profile: 'backlog-triage', projectId: project.id, sourceImportId: source.id })
  assert.equal(triage.baseBranch, 'main')
  await app.command('task.start', { id: triage.id })
  for (let i = 0; i < 150 && !['completed', 'failed'].includes(app.store.get('tasks', triage.id).status); i++) await new Promise(r => setTimeout(r, 20))
  assert.equal(app.store.get('tasks', triage.id).status, 'completed')

  // Promote ready cards only -> creates LIN-1 as draft feature, skips LIN-2 (needs_decision) and LIN-3 (covered)
  const selection = { taskId: triage.id, readyOnly: true }
  await assert.rejects(app.command('task.triage-promote', selection), /Prepare and display/)
  const preview = await app.command('task.triage-promote-preview', selection)
  const { base } = preview.cards[0]
  assert.equal(base.headSha, triage.baseSha)
  assert.equal(base.remoteName, 'origin')
  const choices = { 'LIN-1': { baseOrigin: base.origin, baseChoiceDigest: base.digest,
    gitSnapshotId: base.snapshotId, gitSnapshotDigest: base.snapshotDigest } }
  await assert.rejects(app.command('task.triage-promote', { ...selection, start: true, choices }), /Confirm the displayed base/)
  const readyRun = await app.command('task.triage-promote', { ...selection, choices })
  const child = app.store.get('tasks', readyRun.created[0].taskId)
  assert.equal(child.implementationBase.digest, base.digest)
  assert.equal(child.baseSha, triage.baseSha)
  assert.equal(readyRun.created.length, 1)
  assert.equal(readyRun.created[0].key, 'LIN-1')
  assert.equal(readyRun.created[0].profile, 'feature')
  assert.equal(readyRun.created[0].status, 'draft')

  // Re-running readyOnly does not create duplicate activities
  const repeat = await app.command('task.triage-promote', { taskId: triage.id, readyOnly: true })
  assert.equal(repeat.created.length, 0)
  assert.equal(repeat.skipped[0].key, 'LIN-1')

  // Explicitly promoting LIN-2 creates a question activity; promoting covered LIN-3 is rejected
  await assert.rejects(() => app.command('task.triage-promote', { taskId: triage.id, keys: ['LIN-3'] }), /já coberto/)
  const chosen = await app.command('task.triage-promote', { taskId: triage.id, keys: ['LIN-2'] })
  assert.equal(chosen.created.length, 1)
  assert.equal(chosen.created[0].key, 'LIN-2')
  assert.equal(chosen.created[0].profile, 'question')
})

for(const temporary of [true,false])test('mobile release checks access again after preparing triage '+temporary,async t=>{
  const {app,project,source}=await makeSut(t)
  const {createClient}=await import('../factory/client-setup.mjs')
  const {writeJson}=await import('../src/files.mjs')
  const {GitDelivery}=await import('../src/git-delivery.mjs')
  const client=createClient(app.store.root,'manual'),projectId=project.id
  writeJson(join(app.store.root,'clients',client,'projects.json'),[projectId])
  const trust=async selected=>{
    const {digest}=await app.command('factory.mobile-preview',{client,selected})
    return app.command('factory.mobile-apply',{client,selected,digest,confirm:true})
  }
  const {revision}=await trust(temporary?[]:[projectId])
  const mobileDecision={client,projectId,revision}
  let until
  if(temporary){
    const session=await app.command('factory.mobile-session',{...mobileDecision,confirm:true})
    mobileDecision.session=session.session
    until=session.until
  }
  const prepare=GitDelivery.prototype.prepare
  const probe=t.mock.method(GitDelivery.prototype,'prepare',async function(...args){
    const snapshot=await prepare.apply(this,args)
    if(temporary)t.mock.method(Date,'now',()=>until+1)
    else await trust([])
    return snapshot
  })
  const creation=t.mock.method(app.workflows,'create')
  await assert.rejects(app.command('task.create',{profile:'backlog-triage',projectId,sourceImportId:source.id,mobileDecision}),/Mobile authorization changed/)
  assert.equal(probe.mock.callCount(),1)
  assert.equal(creation.mock.callCount(),0)
})
