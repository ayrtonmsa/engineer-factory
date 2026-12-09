import {DashboardCache} from "../src/dashboard-cache.mjs"
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {application} from '../src/application.mjs'
import {git,workspaceDigest} from '../src/files.mjs'
import {assertProposalPath} from '../src/proposals.mjs'
import {snapshot} from '../src/projects.mjs'
const skills=['repo-plan','repo-execute','repo-quality','repo-code-review','repo-qna','repo-commit','repo-pr-write','repo-worktree','repo-openapi-docs','repo-feature-brainstorm','repo-feature-decompose','repo-feature-split-prs','repo-simplify','repo-delivery-understanding']
function makeSut(t,preparation={environment:"operator_pending",nodeModules:"missing"}){
  const root=mkdtempSync(join(tmpdir(),'engineer-setup-')),repository=join(root,'repository');mkdirSync(repository)
  t.after(()=>rmSync(root,{recursive:true,force:true}));git(repository,['init','-b','develop']);git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(repository,'AGENTS.md'),'Committed develop instructions');writeFileSync(join(repository,'.gitignore'),'.worktrees/\n');writeFileSync(join(repository,'file.txt'),'source')
  for(const name of skills){const path=join(repository,'.codex/skills',name);mkdirSync(path,{recursive:true});writeFileSync(join(path,'SKILL.md'),'Fixture '+name)}
  mkdirSync(join(repository,'scripts'));writeFileSync(join(repository,'scripts/worktree.cjs'),`const {execFileSync}=require('node:child_process');const args=process.argv.slice(2);const value=name=>args[args.indexOf(name)+1];execFileSync('git',['worktree','add','-b',value('--branch'),'--',value('--path'),value('--start-ref')],{stdio:'ignore'});console.log(JSON.stringify(${JSON.stringify(preparation)})); // --base\n`)
  git(repository,['add','.']);git(repository,['commit','-m','Published source'])
  const app=application({root:join(root,'state'),origin:'http://localhost',model:{run(){throw Error('No provider')}}});t.after(()=>app.close())
  const input={repository,instructionsRef:'develop'}
  const preview=()=>app.command('project.setup-preview',input)
  const save=async()=>{const p=await preview();return app.command('project.setup',{...input,digest:p.digest})}
  return {root,repository,app,input,preview,save}
}

test('guided registration discovers committed skills and creates worktrees only on explicit activity creation',async t=>{
  const s=makeSut(t),before=workspaceDigest(s.repository),p=await s.preview();assert.deepEqual(p.missing,[]);assert.equal(s.app.store.list('projects').length,0)
  const project=await s.save();assert.equal(project.instructionsRef,'develop');assert.equal(project.skills['commit-plan'],'repo-commit');assert.equal(project.worktree.createScript,'scripts/worktree.cjs');assert.equal(workspaceDigest(s.repository),before)
  const task=await s.app.command('task.create',{projectId:project.id,profile:'feature',goal:'Fixture change',createWorkspace:true,revision:'develop',workspaceBranch:'feature/TEST-1'})
  assert.ok(task.cwd.startsWith(join(s.repository,'.worktrees')));assert.equal(git(task.cwd,['rev-parse','HEAD']),p.revision);assert.equal(s.app.store.get('workspaces',task.workspaceId).bootstrap,'operator_pending');assert.equal(task.status,'draft')
})

test('branch instructions exclude dirty/untracked files and follow the ref independently of target checkout',async t=>{
  const s=makeSut(t),project=await s.save();writeFileSync(join(s.repository,'AGENTS.md'),'UNCOMMITTED');mkdirSync(join(s.repository,'.codex/skills/repo-extra'));writeFileSync(join(s.repository,'.codex/skills/repo-extra/SKILL.md'),'UNTRACKED')
  let frozen=snapshot(project);assert.equal(frozen.files.find(f=>f.path==='AGENTS.md').content,'Committed develop instructions');assert.equal(frozen.files.some(f=>f.path.includes('repo-extra')),false)
  git(s.repository,['checkout','-b','feature/other']);git(s.repository,['add','AGENTS.md']);git(s.repository,['commit','-m','Other branch instructions'])
  frozen=snapshot(project);assert.equal(frozen.files.find(f=>f.path==='AGENTS.md').content,'Committed develop instructions');assert.equal(frozen.revision,git(s.repository,['rev-parse','develop']))
})

test('stale setup approvals and local wrapper changes cannot authorize different code',async t=>{
  const s=makeSut(t),p=await s.preview();writeFileSync(join(s.repository,'AGENTS.md'),'New committed rules');git(s.repository,['add','AGENTS.md']);git(s.repository,['commit','-m','Update'])
  await assert.rejects(s.app.command('project.setup',{...s.input,digest:p.digest}),/configuração mudou/)
  writeFileSync(join(s.repository,'scripts/worktree.cjs'),'unexpected wrapper')
  const mismatch=await s.preview();assert.deepEqual(mismatch.localMismatch,['scripts/worktree.cjs']);await assert.rejects(s.app.command('project.setup',{...s.input,digest:mismatch.digest}),/checkout local/);assert.equal(s.app.store.list('projects').length,0)
})

test('new activities capture updated develop while existing activity snapshots remain frozen',async t=>{
  const s=makeSut(t),project=await s.save();const create=()=>s.app.command('task.create',{projectId:project.id,profile:'question',goal:'Read source'})
  const old=await create();writeFileSync(join(s.repository,'AGENTS.md'),'Updated source');git(s.repository,['add','AGENTS.md']);git(s.repository,['commit','-m','Rules update']);const fresh=await create()
  assert.notEqual(s.app.store.get('snapshots',old.snapshotId).digest,s.app.store.get('snapshots',fresh.snapshotId).digest);assert.equal(s.app.store.get('snapshots',old.snapshotId).files.find(f=>f.path==='AGENTS.md').content,'Committed develop instructions')
  assert.equal(s.app.workflows.instructionStatus(old).changed,true)
})

test('missing project procedures are reported without silently using legacy or local-only skills',async t=>{
  const s=makeSut(t);git(s.repository,['rm','.codex/skills/repo-plan/SKILL.md']);git(s.repository,['commit','-m','Remove plan']);mkdirSync(join(s.repository,'.codex/skills/repo-plan'),{recursive:true});writeFileSync(join(s.repository,'.codex/skills/repo-plan/SKILL.md'),'Local fallback')
  const p=await s.preview();assert.ok(p.unavailableSkills.includes('repo-plan'));const project=await s.save();assert.equal(project.skills.plan,undefined)
  await assert.rejects(s.app.command('task.create',{projectId:project.id,profile:'feature',createWorkspace:true,revision:'develop',goal:'Implement fixture'}),/repo-plan/)
  assert.equal(s.app.store.list('workspaces').length,0)
})

test('changed committed wrapper dependencies require a new configuration before creating environments',async t=>{
  const s=makeSut(t);const wrapper=join(s.repository,'scripts/worktree.cjs');writeFileSync(wrapper,"require('./helper.cjs');\n"+readFileSync(wrapper,'utf8'));writeFileSync(join(s.repository,'scripts/helper.cjs'),'module.exports = 1');git(s.repository,['add','scripts']);git(s.repository,['commit','-m','Wrapper dependency'])
  const project=await s.save();assert.ok(project.worktree.scripts.some(item=>item.path==='scripts/helper.cjs'))
  writeFileSync(join(s.repository,'scripts/helper.cjs'),'module.exports = 2');git(s.repository,['add','scripts/helper.cjs']);git(s.repository,['commit','-m','Updated dependency'])
  assert.throws(()=>s.app.projects.workspace(project.id,'develop',null,'feature/TEST-2'),/procedimento.*mudou/);assert.equal(s.app.store.list('workspaces').length,0)
})

for(const [preparation,expected] of [
  [{environment:'prepared',envTest:'copied',nodeModules:'present_unverified'},'operator_pending'],
  [{environment:'prepared',envTest:'reused',nodeModules:'installed'},'wrapper_completed'],
  [{envTest:'copied',nodeModules:'seeded'},'wrapper_completed'],
  [{envTest:'missing',nodeModules:'installed'},'operator_pending'],
  [{},'operator_pending'],
]) test('activity preserves bootstrap evidence '+JSON.stringify(preparation),async t=>{
  const s=makeSut(t,preparation),project=await s.save()
  const task=await s.app.command('task.create',{projectId:project.id,profile:'feature',goal:'Fixture change',createWorkspace:true,revision:'develop',workspaceBranch:'feature/TEST-99'})
  const workspace=s.app.store.get('workspaces',task.workspaceId)
  assert.equal(workspace.bootstrap,expected)
  assert.equal(workspace.preparation.envTest,preparation.envTest||null)
})

test('local source captures newly authored skills and audits references in the selected directory', async t => {
  const sut = makeSut(t)
  const instructionsRoot = join(sut.root, 'local-instructions')
  mkdirSync(instructionsRoot)
  writeFileSync(join(instructionsRoot, 'AGENTS.md'), 'Local rules')
  const project = await sut.app.command('project.save', { repository: sut.repository, instructionsRoot })
  const create = () => sut.app.command('task.create', { projectId: project.id, profile: 'onboarding', goal: 'Check instructions' })
  const previous = await create()
  const directory = join(instructionsRoot, '.codex/skills/repo-quality')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, 'SKILL.md'), 'Use [tests](references/tests.md).')
  writeFileSync(join(instructionsRoot, '.codex/skill-catalog.json'), JSON.stringify([{ name: 'repo-special' }]))
  const current = await create()
  assert.equal(current.project.skills.quality, 'repo-quality')
  const read = task => sut.app.store.get('snapshots', task.snapshotId)
  assert.equal(read(previous).files.length, 1)
  assert.notEqual(read(previous).digest, read(current).digest)
  const report = () => sut.app.command('project.readiness', { id: project.id })
  assert.ok((await report()).inventory.skills.some(item => item.path === '.codex/skills/repo-special/SKILL.md' && item.status === 'missing'))
  const missingPath = '.codex/skills/repo-quality/references/tests.md'
  assert.deepEqual((await report()).inventory.references, [{ source: '.codex/skills/repo-quality/SKILL.md', path: missingPath, status: 'missing' }])
  mkdirSync(join(directory, 'references'))
  writeFileSync(join(instructionsRoot, missingPath), ' ')
  assert.equal((await report()).inventory.references[0].status, 'empty')
  writeFileSync(join(instructionsRoot, missingPath), 'Test guidance')
  assert.deepEqual((await report()).inventory.references, [])
  assert.equal((await report()).inventory.skills.find(item => item.stage === 'execute').status, 'missing')
})

test('dashboard cache expires folder and checkout observations and follows committed instruction refs', async t=>{
  const s=makeSut(t),project=await s.save()
  let now=0
  const cache=new DashboardCache(()=>now)
  const original=cache.checkout(s.repository)
  const folder={...project,instructionsRef:null}
  const before=cache.readiness(folder,original)
  assert.equal(original.dirty,false)
  const skill='.codex/skills/repo-plan/SKILL.md'
  writeFileSync(join(s.repository,skill),'')
  assert.equal(cache.checkout(s.repository).dirty,false)
  assert.equal(cache.readiness(folder,original),before)
  now+=15000
  assert.equal(cache.checkout(s.repository).dirty,true)
  assert.ok(cache.readiness(folder,original).activities.some(item=>item.missing.some(m=>m.path===skill)))
  const committed=cache.readiness(project,original)
  assert.equal(committed.activities.some(item=>item.missing.some(m=>m.path===skill)),false)
  git(s.repository,['add',skill]);git(s.repository,['commit','-m','Change instruction'])
  const next=cache.readiness(project,original)
  assert.notEqual(next.revision,committed.revision)
  assert.ok(next.activities.some(item=>item.missing.some(m=>m.path===skill)))
})

test('compact dashboard preserves detail commands and manual refresh bypasses cached checkouts', async t=>{
  const s=makeSut(t),project=await s.save()
  const task=await s.app.command('task.create',{projectId:project.id,profile:'question',goal:'Inspect the example'})
  const read=(fresh=false)=>s.app.command('overview',{view:'dashboard',fresh})
  const dashboard=await read()
  assert.equal(dashboard.tasks[0].id,task.id)
  assert.equal(dashboard.tasks[0].results,undefined)
  assert.ok(Array.isArray((await s.app.command('overview')).tasks[0].results))
  assert.ok(Array.isArray((await s.app.command('task.inspect',{id:task.id})).task.results))
  writeFileSync(join(s.repository,'file.txt'),'external edit')
  assert.equal((await read()).projects[0].currentCheckout.dirty,false)
  assert.equal((await read(true)).projects[0].currentCheckout.dirty,true)
})

test('project hook authorization binds frozen scripts to the selected project revision',async t=>{
  const s=makeSut(t)
  const path=join(s.repository,'.codex/hooks')
  mkdirSync(path)
  const manifest={hooks:{SessionStart:[{hooks:[{type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:5}]}]}}
  writeFileSync(join(s.repository,'.codex/hooks.json'),JSON.stringify(manifest))
  writeFileSync(join(path,'dispatcher.mjs'),'// first revision')
  git(s.repository,['add','.codex']);git(s.repository,['commit','-m','Fixture hook'])
  const project=await s.save(),id=project.id
  const view=await s.app.command('project.hooks-preview',{id})
  assert.equal(view.enabled,false)
  assert.equal(snapshot(project).agentHooks,undefined)
  await assert.rejects(s.app.command('project.hooks-enable',{id,digest:'stale',authorizeExecution:true}),/Approve/)
  await s.app.command('project.hooks-enable',{id,digest:view.digest,authorizeExecution:true})
  const selected=s.app.store.get('projects',id),frozen=snapshot(selected)
  assert.equal(frozen.agentHooks.digest,view.digest)
  writeFileSync(join(path,'dispatcher.mjs'),'// second revision')
  git(s.repository,['add','.codex']);git(s.repository,['commit','-m','Update hook'])
  assert.throws(()=>snapshot(selected),/hooks changed/)
  assert.equal(frozen.agentHooks.scripts[0].content,'// first revision')
  await s.app.command('project.hooks-disable',{id,digest:view.digest})
  assert.equal(snapshot(s.app.store.get('projects',id)).agentHooks,undefined)
})

test('first registration prepares a bare instruction tree and reuses the same project', async t => {
  const sut = makeSut(t)
  git(sut.repository, ['rm','-r','AGENTS.md','.codex','scripts'])
  git(sut.repository, ['commit','-m','Plain repository'])
  git(sut.repository, ['branch','-m','main'])
  const before = workspaceDigest(sut.repository)
  const input = {repository:sut.repository}
  const project = await sut.app.command('project.prepare',input)
  assert.equal(project.baseBranch,'main')
  assert.equal((await sut.app.command('project.prepare',input)).id,project.id)
  const preview = await sut.app.command('project.setup-preview',{...input,instructionsRef:'main'})
  assert.ok(preview.missing.includes('AGENTS.md'))
  const task = await sut.app.command('task.create',{projectId:project.id,profile:'onboarding',goal:'Prepare instructions'})
  assert.equal(task.status,'draft')
  assert.equal(workspaceDigest(sut.repository),before)
})

test('native worktree setup needs no project skills or wrapper and uses the reviewed revision', async t => {
  const sut = makeSut(t)
  git(sut.repository,['rm','-r','scripts/worktree.cjs','.codex/skills'])
  git(sut.repository,['commit','-m','Native Git worktrees'])
  const input = sut.input
  const preview = await sut.app.command('project.setup-preview',input)
  assert.deepEqual(preview.missing,[])
  const project = await sut.app.command('project.setup',{...input,digest:preview.digest})
  const workspace = await sut.app.command('workspace.create',{projectId:project.id,revision:preview.revision})
  assert.equal(git(workspace.path,['rev-parse','HEAD']),preview.revision)
  assert.equal(workspace.bootstrap,'operator_pending')
})

test('wrapper proposals require a separately selected onboarding scope',async t=>{
  const sut=makeSut(t)
  const project=await sut.save()
  const create=options=>sut.app.command('task.create',{projectId:project.id,profile:'onboarding',goal:'Prepare project',...options})
  const ordinary=await create({})
  const requested=await create({prepareWorktreeWrapper:true})
  const check=(task,path)=>assertProposalPath(task.project,'instructions',path,[])
  assert.throws(()=>check(ordinary,'scripts/worktree.cjs'))
  check(requested,'scripts/worktree.cjs')
  assert.throws(()=>check(requested,'scripts/setup.cjs'))
  assert.ok(sut.app.store.get('snapshots',requested.snapshotId).files.some(file=>file.path==='scripts/worktree.cjs'))
  assert.equal(sut.app.store.get('projects',project.id).prepareWorktreeWrapper,undefined)
})

test('guided preparation uses the selected external source and freezes its Factory worker',async t=>{
  const {app,repository,root}=makeSut(t)
  const instructionsRoot=join(root,'external')
  mkdirSync(instructionsRoot)
  await app.command('factory.provider',{provider:'claude'})
  const project=await app.command('project.prepare',{repository,instructionsRoot})
  const task=await app.command('task.create',{projectId:project.id,profile:'onboarding',goal:'Prepare the external source'})
  const frozen=app.store.get('snapshots',task.snapshotId)
  assert.equal(frozen.source,instructionsRoot)
  assert.equal(frozen.files.length,0)
  await app.command('factory.provider',{provider:'gemini'})
  assert.equal(app.store.get('tasks',task.id).project.providerPolicy.provider,'claude')
  await assert.rejects(app.command('project.prepare',{repository,instructionsRoot:repository}),/fonte/)
})
