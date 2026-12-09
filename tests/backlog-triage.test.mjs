import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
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
  assert.equal(calls[0].project.model,'gpt-6.2-sol')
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
  const readyRun = await app.command('task.triage-promote', { taskId: triage.id, readyOnly: true })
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
