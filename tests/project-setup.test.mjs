import {DashboardCache} from "../src/dashboard-cache.mjs"
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {application} from '../src/application.mjs'
import {git,workspaceDigest} from '../src/files.mjs'
import {assertProposalPath,buildProposal,frozenBaseHashes} from '../src/proposals.mjs'
import {snapshot} from '../src/projects.mjs'
const skills=['repo-plan','repo-execute','repo-quality','repo-code-review','repo-qna','repo-commit','repo-pr-write','repo-worktree','repo-openapi-docs','repo-feature-brainstorm','repo-feature-decompose','repo-feature-split-prs','repo-simplify','repo-delivery-understanding']
const expectedInstructionPaths = [
  'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.github/copilot-instructions.md', 'CONTRIBUTING.md',
  '.codex/skills', '.claude/skills', '.agents/skills', '.gemini/skills', 'skills',
  'docs/ARCHITECTURE.md', 'docs/CONVENTIONS.md', 'docs/TESTING.md', 'docs/API_CONTRACT.md',
]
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

test('new local and branch registrations use the same optional defaults', async t => {
  const { app, repository, preview, save } = makeSut(t)
  const claude = join(repository, 'CLAUDE.md')
  writeFileSync(claude, 'Optional instructions')
  git(repository, ['add', 'CLAUDE.md'])
  git(repository, ['commit', '-m', 'Add optional instructions'])

  const local = await app.command('project.save', { repository, instructionsRoot: repository })
  assert.deepEqual(local.instructionPaths, expectedInstructionPaths)
  assert.deepEqual(local.requiredInstructionPaths, ['AGENTS.md'])
  const packet = await preview()
  assert.deepEqual(packet.instructionPaths, expectedInstructionPaths)
  assert.deepEqual(packet.missing, [])
  const branch = await save()
  assert.deepEqual(branch.instructionPaths, expectedInstructionPaths)
  assert.deepEqual(branch.requiredInstructionPaths, ['AGENTS.md'])

  for (const project of [local, branch]) {
    assert.ok(snapshot(project).files.some(file => file.path === 'CLAUDE.md'))
  }
  git(repository, ['rm', 'CLAUDE.md'])
  git(repository, ['commit', '-m', 'Remove optional instructions'])
  for (const project of [local, branch]) {
    assert.equal(snapshot(project).files.some(file => file.path === 'CLAUDE.md'), false)
  }
})

for (const instructionsRef of [null, 'develop']) test(`direct reselection from ${instructionsRef || 'a folder'} rejects excluded requirements before saving and captures the new entry`, async t => {
  const { app, repository } = makeSut(t)
  const source = { repository, instructionsRoot: repository, instructionsRef }
  const project = await app.command('project.save', source)
  mkdirSync(join(repository, 'docs'))
  writeFileSync(join(repository, 'CLAUDE.md'), 'New entry')
  writeFileSync(join(repository, 'docs/guide.md'), 'Required guide')
  if (instructionsRef) {
    git(repository, ['add', 'CLAUDE.md', 'docs/guide.md'])
    git(repository, ['commit', '-m', 'Add replacement instructions'])
  }
  const edit = { ...source, id: project.id, entryInstruction: 'CLAUDE.md', instructionPaths: ['CLAUDE.md', 'docs'] }
  await assert.rejects(app.command('project.save', edit), /instruction selection: AGENTS\.md/)
  await assert.rejects(app.command('project.save', { ...edit, instructionPaths: ['docs'], requiredInstructionPaths: [] }), /instruction selection: CLAUDE\.md/)
  assert.deepEqual(app.store.get('projects', project.id), project)
  const saved = await app.command('project.save', { ...edit, requiredInstructionPaths: ['docs/guide.md'] })
  assert.deepEqual(saved.requiredInstructionPaths, ['docs/guide.md'])
  assert.equal(saved.entryInstruction, 'CLAUDE.md')
  const files = snapshot(app.store.get('projects', project.id)).files
  assert.deepEqual(files.map(({ path, content }) => [path, content]), [['CLAUDE.md', 'New entry'], ['docs/guide.md', 'Required guide']])
})

test('guided setup reads optional instructions from the selected ref through confirmation', async t => {
  const { app, repository } = makeSut(t)
  const input = { repository }
  const before = await app.command('project.setup-preview', input)
  symlinkSync('AGENTS.md', join(repository, 'CLAUDE.md'))
  const preview = await app.command('project.setup-preview', input)
  assert.equal(preview.digest, before.digest)
  assert.deepEqual(preview.missing, [])
  assert.deepEqual(preview.localMismatch, [])
  const project = await app.command('project.setup', { ...input, digest: preview.digest })
  const frozen = snapshot(project)
  assert.equal(frozen.digest, preview.instructionDigest)
  assert.equal(frozen.files.some(file => file.path === 'CLAUDE.md'), false)

  await assert.rejects(app.command('project.save', { repository, instructionsRoot: repository }), /Symbolic links are not supported/)
  await assert.rejects(app.command('project.setup-preview', { ...input, instructionPaths: ['AGENTS.md', '../outside.md'] }), /Path escapes its owner/)
  git(repository, ['add', 'CLAUDE.md'])
  git(repository, ['commit', '-m', 'Version the optional link'])
  await assert.rejects(app.command('project.setup-preview', input), /Unsupported selected instruction path: CLAUDE\.md/)
})

test('guided setup rejects an automatically captured requirement outside the selection', async t => {
  const { app, repository, input } = makeSut(t)
  const policy = '.codex/review-policy.json'
  writeFileSync(join(repository, policy), JSON.stringify({ version: 1 }))
  git(repository, ['add', '--', policy])
  git(repository, ['commit', '-m', 'Add project review policy'])
  const config = { ...input, instructionPaths: ['AGENTS.md'], requiredInstructionPaths: [policy] }
  const error = /instruction selection: \.codex\/review-policy\.json/
  await assert.rejects(app.command('project.setup-preview', config), error)
  await assert.rejects(app.command('project.save', { ...config, instructionsRoot: repository }), error)
  assert.equal(app.store.list('projects').length, 0)

  const selected = { ...config, instructionPaths: [...config.instructionPaths, policy] }
  const preview = await app.command('project.setup-preview', selected)
  assert.deepEqual(preview.missing, [])
  const saved = await app.command('project.setup', { ...selected, digest: preview.digest })
  assert.deepEqual(saved.requiredInstructionPaths, [policy])
})

test('ref registration accepts equivalent selection paths and preserves their spelling', async t => {
  const { app, repository, input } = makeSut(t)
  mkdirSync(join(repository, 'docs'))
  writeFileSync(join(repository, 'docs/guide.md'), 'Required guide')
  git(repository, ['add', 'docs/guide.md'])
  git(repository, ['commit', '-m', 'Add required guide'])

  const instructionPaths = ['./docs//', './AGENTS.md']
  const config = {
    ...input, instructionsRoot: repository, instructionPaths,
    entryInstruction: 'AGENTS.md', requiredInstructionPaths: ['docs/guide.md'],
  }
  await assert.rejects(app.command('project.save', { ...config, instructionPaths: ['./docs//', './AGENTS.md/'] }),
    /instruction selection: AGENTS\.md/)
  const project = await app.command('project.save', config)
  assert.deepEqual(project.instructionPaths, instructionPaths)

  const guided = { ...input, id: project.id }
  const packet = await app.command('project.setup-preview', guided)
  assert.deepEqual(packet.instructionPaths, instructionPaths)
  assert.deepEqual(packet.missing, [])
  assert.equal(snapshot(project).digest, packet.instructionDigest)
  await assert.rejects(app.command('project.setup', {
    ...guided, instructionPaths: ['docs', 'AGENTS.md'], digest: packet.digest,
  }), /configuração mudou/)
  const saved = await app.command('project.setup', { ...guided, digest: packet.digest })
  assert.deepEqual(saved.instructionPaths, instructionPaths)
  assert.equal(snapshot(saved).digest, packet.instructionDigest)
  assert.doesNotThrow(() => assertProposalPath(saved, 'instructions', 'docs/guide.md', []))
  assert.throws(() => assertProposalPath(saved, 'instructions', 'docs-extra/guide.md', []), /outside configured instruction paths/)
})

test('guided setup migrates local instructions with relative paths to a branch', async t => {
  const { app, repository, input } = makeSut(t)
  mkdirSync(join(repository, 'docs'))
  writeFileSync(join(repository, 'docs/guide.md'), 'Required guide')
  git(repository, ['add', 'docs/guide.md'])
  git(repository, ['commit', '-m', 'Add required guide'])

  const entryInstruction = './AGENTS.md'
  const requiredInstructionPaths = ['./docs/guide.md', entryInstruction]
  const instructionPaths = [...requiredInstructionPaths, '.codex/skills/repo-qna']
  const project = await app.command('project.save', {
    repository, instructionsRoot: repository, instructionPaths, entryInstruction, requiredInstructionPaths,
  })
  assert.equal(project.instructionsRef, null)
  const guided = { ...input, id: project.id }
  const entryFile = join(repository, 'AGENTS.md')
  const entryBytes = readFileSync(entryFile)
  writeFileSync(entryFile, 'Uncommitted local instructions')
  const mismatched = await app.command('project.setup-preview', guided)
  assert.deepEqual(mismatched.localMismatch, ['AGENTS.md'])
  await assert.rejects(app.command('project.setup', { ...guided, digest: mismatched.digest }), /checkout local dos scripts difere/)
  writeFileSync(entryFile, entryBytes)

  const packet = await app.command('project.setup-preview', guided)
  assert.deepEqual(packet.missing, [])
  assert.deepEqual(packet.localMismatch, [])
  assert.equal(packet.worktree.skillPath, 'AGENTS.md')
  const saved = await app.command('project.setup', { ...guided, digest: packet.digest })
  assert.equal(saved.id, project.id)
  assert.equal(saved.instructionsRef, 'develop')
  for (const record of [packet, saved]) {
    assert.deepEqual(record.instructionPaths, instructionPaths)
    assert.deepEqual(record.requiredInstructionPaths, requiredInstructionPaths)
    assert.equal(record.entryInstruction, entryInstruction)
  }
  const frozen = snapshot(saved)
  assert.deepEqual(frozen.files.map(file => file.path).sort(), ['.codex/skills/repo-qna/SKILL.md', 'AGENTS.md', 'docs/guide.md'])
  assert.equal(frozen.digest, packet.instructionDigest)
  assert.equal(saved.worktree.skillPath, 'AGENTS.md')
  assert.equal(saved.worktree.skillDigest, frozen.files.find(file => file.path === 'AGENTS.md').digest)
  const diagnosis = await app.command('project.diagnose', { id: saved.id })
  assert.equal(diagnosis.readiness.implementation, true)

  const readiness = await app.command('project.readiness', { id: saved.id })
  assert.equal(readiness.activities.find(activity => activity.id === 'question').available, true)
  assert.deepEqual(readiness.inventory.documents, [
    { path: './AGENTS.md', status: 'present' },
    { path: './docs/guide.md', status: 'present' },
  ])

  const task = await app.command('task.create', { projectId: saved.id, profile: 'onboarding', goal: 'Clarify the entry guide' })
  const hashes = frozenBaseHashes(app.store.get('snapshots', task.snapshotId))
  const before = entryBytes.toString('utf8')
  const after = 'Clarified instructions'
  const change = { path: 'AGENTS.md', baseSha256: hashes['AGENTS.md'], edits: [{ search: before, replacement: after, startLine: null }] }
  const prepare = changes => buildProposal(task, task.project, repository, { title: 'Clarify entry', reason: 'Update the guide', changes })
  const proposal = prepare([change])
  assert.equal(proposal.status, 'pending')
  assert.deepEqual(proposal.changes, [{ path: 'AGENTS.md', before, after }])
  assert.throws(() => prepare([{ ...change, path: 'docs/other.md' }]), /outside configured instruction paths/)
  assert.throws(() => prepare([{ ...change, baseSha256: '0'.repeat(64) }]), /File changed since the edit was prepared/)
  assert.throws(() => prepare([change, { ...change, path: entryInstruction }]), /Duplicate file in proposal/)
  assert.deepEqual(readFileSync(entryFile), entryBytes)
})

test('saving a project edit preserves its original creation time', async t => {
  const { app, repository } = makeSut(t)
  const first = new Date('2026-01-01T12:00:00.000Z')
  const second = new Date('2026-01-02T12:00:00.000Z')
  t.mock.timers.enable({ apis: ['Date'], now: first })
  const config = { repository, instructionsRoot: repository }
  const project = await app.command('project.save', config)
  assert.equal(project.createdAt, first.toISOString())

  t.mock.timers.setTime(second.getTime())
  const updated = await app.command('project.save', { ...config, id: project.id, name: 'Edited project' })
  assert.equal(updated.createdAt, first.toISOString())
  assert.equal(updated.name, 'Edited project')
  const persisted = app.store.get('projects', project.id)
  assert.equal(persisted.createdAt, first.toISOString())
  assert.equal(persisted.name, 'Edited project')

  const another = await app.command('project.save', { ...config, name: 'Another project' })
  assert.notEqual(another.id, project.id)
  assert.equal(another.createdAt, second.toISOString())
})

test('reconfiguring a project preserves ordered selections and explicit requirements', async t => {
  const { app, repository, input } = makeSut(t)
  writeFileSync(join(repository, 'PROJECT.md'), 'Entry instructions')
  writeFileSync(join(repository, 'GUIDANCE.md'), 'Required instructions')
  git(repository, ['add', 'PROJECT.md', 'GUIDANCE.md'])
  git(repository, ['commit', '-m', 'Add custom instructions'])
  const instructionPaths = ['GUIDANCE.md', 'PROJECT.md']
  const config = { repository, instructionsRoot: repository, instructionPaths, entryInstruction: 'PROJECT.md', requiredInstructionPaths: ['GUIDANCE.md'] }
  const project = await app.command('project.save', config)
  const updated = await app.command('project.save', { id: project.id, repository, instructionsRoot: repository })
  const guided = { ...input, id: updated.id }
  const packet = await app.command('project.setup-preview', guided)
  assert.deepEqual(packet.instructionPaths, instructionPaths)
  assert.deepEqual(packet.requiredInstructionPaths, config.requiredInstructionPaths)
  assert.equal(packet.entryInstruction, config.entryInstruction)
  assert.equal(packet.skills.includes('repo-worktree'), false)
  assert.equal(packet.worktree.skillPath, config.entryInstruction)
  assert.deepEqual(packet.missing, [])
  await assert.rejects(app.command('project.setup', {
    ...guided, instructionPaths: [...instructionPaths].reverse(), digest: packet.digest,
  }), /configuração mudou/)
  const saved = await app.command('project.setup', { ...guided, digest: packet.digest })
  assert.equal(saved.worktree.skillPath, config.entryInstruction)
  assert.equal(saved.worktree.skillDigest, snapshot(saved).files.find(file => file.path === config.entryInstruction).digest)
  for (const record of [updated, saved]) {
    assert.deepEqual(record.instructionPaths, instructionPaths)
    assert.deepEqual(record.requiredInstructionPaths, config.requiredInstructionPaths)
    assert.equal(record.entryInstruction, config.entryInstruction)
    assert.equal(snapshot(record).digest, packet.instructionDigest)
  }
  git(repository, ['rm', 'GUIDANCE.md'])
  git(repository, ['commit', '-m', 'Remove required instructions'])
  assert.deepEqual((await app.command('project.setup-preview', guided)).missing, ['GUIDANCE.md'])
  assert.throws(() => snapshot(saved), /Required selected-source instruction is missing: GUIDANCE\.md/)
})

test('guided setup verifies origin HEAD and rechecks the suggestion before saving', async t => {
  const { app, repository, input, preview } = makeSut(t)
  const origin = 'refs/remotes/origin/'
  git(repository, ['branch', 'main'])
  git(repository, ['update-ref', origin + 'main', 'HEAD'])
  git(repository, ['update-ref', origin + 'develop', 'HEAD'])
  git(repository, ['symbolic-ref', origin + 'HEAD', origin + 'main'])
  const state = () => [workspaceDigest(repository), git(repository, ['symbolic-ref', 'HEAD']),
    git(repository, ['for-each-ref', '--format=%(refname) %(objectname) %(symref)'])]
  const before = state()
  const selection = { ...input, baseBranch: '', hotfixBaseBranch: 'release/stable' }
  const packet = await app.command('project.setup-preview', selection)
  assert.equal(packet.baseBranch, 'main')
  assert.equal(packet.instructionsRef, 'develop')
  assert.equal(packet.effectiveHotfixBaseBranch, 'release/stable')
  assert.equal((await preview()).baseBranch, 'develop')
  assert.deepEqual(state(), before)
  assert.equal(app.store.list('projects').length, 0)

  git(repository, ['symbolic-ref', origin + 'HEAD', origin + 'develop'])
  const changed = state()
  await assert.rejects(app.command('project.setup', { ...selection, digest: packet.digest }), /configuração mudou/)
  assert.equal(app.store.list('projects').length, 0)
  assert.deepEqual(state(), changed)
  const fresh = await app.command('project.setup-preview', selection)
  assert.equal(fresh.baseBranch, 'develop')
  assert.notEqual(fresh.digest, packet.digest)
  const saved = await app.command('project.setup', { ...selection, digest: fresh.digest })
  assert.equal(saved.baseBranch, 'develop')
  assert.equal(saved.hotfixBaseBranch, 'release/stable')
  assert.deepEqual(state(), changed)
})

test('guided setup accepts only verified origin targets or a unique conventional local branch', async t => {
  const { app, repository, input } = makeSut(t)
  const selection = { ...input, baseBranch: '' }
  const check = () => app.command('project.setup-preview', selection)
  assert.equal((await check()).baseBranch, 'develop')
  git(repository, ['branch', 'main'])
  await assert.rejects(check(), /Choose a base branch explicitly/)
  git(repository, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/missing'])
  await assert.rejects(check(), /Choose a base branch explicitly/)
  git(repository, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/heads/main'])
  await assert.rejects(check(), /Choose a base branch explicitly/)
  git(repository, ['branch', '-m', 'topic'])
  selection.instructionsRef = 'topic'
  assert.equal((await check()).baseBranch, 'main')
  git(repository, ['branch', '-d', 'main'])
  git(repository, ['tag', 'main'])
  await assert.rejects(check(), /Choose a base branch explicitly/)
  await assert.rejects(app.command('project.setup-preview', { ...selection, baseBranch: 'main' }), /unavailable locally/)
  git(repository, ['branch', 'master'])
  assert.equal((await check()).baseBranch, 'master')
  git(repository, ['update-ref', 'refs/remotes/origin/release/current', 'HEAD'])
  git(repository, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/release/current'])
  assert.equal((await check()).baseBranch, 'release/current')
  assert.equal(app.store.list('projects').length, 0)
})

test('guided setup retains a valid custom base and requires explicit repair of a missing one', async t => {
  const { app, repository, input } = makeSut(t)
  git(repository, ['branch', 'release/current'])
  git(repository, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  git(repository, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])
  const choice = { ...input, baseBranch: 'release/current', hotfixBaseBranch: 'release/stable' }
  const first = await app.command('project.setup-preview', choice)
  assert.equal(first.baseBranch, 'release/current')
  const saved = await app.command('project.setup', { ...choice, digest: first.digest })
  const existing = { ...input, id: saved.id }
  const blank = { ...existing, baseBranch: '' }
  assert.equal((await app.command('project.setup-preview', blank)).baseBranch, 'release/current')
  git(repository, ['branch', '-d', 'release/current'])
  assert.equal((await app.command('project.setup-preview', existing)).baseBranch, 'release/current')
  await assert.rejects(app.command('project.setup-preview', blank), /unavailable locally/)
  await assert.rejects(app.command('project.setup-preview', { ...existing, baseBranch: 'release/current' }), /unavailable locally/)
  const repair = { ...existing, baseBranch: 'main' }
  const reviewed = await app.command('project.setup-preview', repair)
  assert.equal(reviewed.baseBranch, 'main')
  assert.equal(reviewed.effectiveHotfixBaseBranch, 'release/stable')
  await assert.rejects(app.command('project.setup', { ...repair, digest: first.digest }), /configuração mudou/)
  assert.deepEqual(app.store.get('projects', saved.id), saved)
  const updated = await app.command('project.setup', { ...repair, digest: reviewed.digest })
  assert.equal(updated.baseBranch, 'main')
  assert.equal(updated.instructionsRef, 'develop')
  assert.equal(updated.hotfixBaseBranch, 'release/stable')
  assert.equal(git(repository, ['symbolic-ref', 'HEAD']), 'refs/heads/develop')
})

test('guided registration validates the optional hotfix base before confirmation', async t => {
  const { app, input } = makeSut(t)
  await assert.rejects(app.command('project.setup-preview', { ...input, hotfixBaseBranch: 'release.lock' }), /Invalid hotfix base branch/)
  assert.equal(app.store.list('projects').length, 0)

  const selection = { ...input, hotfixBaseBranch: 'release/stable' }
  const preview = await app.command('project.setup-preview', selection)
  assert.equal(preview.baseBranch, 'develop')
  assert.equal(preview.effectiveHotfixBaseBranch, selection.hotfixBaseBranch)
  const project = await app.command('project.setup', { ...selection, digest: preview.digest })
  assert.equal(project.hotfixBaseBranch, selection.hotfixBaseBranch)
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
  const project = await sut.app.command('project.save', {
    repository: sut.repository, instructionsRoot,
    instructionPaths: ['AGENTS.md', '.codex/skills', '.codex/skill-catalog.json'],
  })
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

test('historical instruction and worktree records remain readable after source removal', async t => {
  const { app, repository } = makeSut(t)
  const catalogPath = '.codex/engineer-loop/src/skill-catalog.mts'
  mkdirSync(join(repository, '.codex/engineer-loop/src'), { recursive: true })
  writeFileSync(join(repository, catalogPath), 'Invalid historical catalog')
  writeFileSync(join(repository, 'RTK.md'), 'Historical shell instructions')
  const instructionPaths = ['AGENTS.md', 'RTK.md', catalogPath, '.codex/skills']
  const project = await app.command('project.save', {
    repository, instructionsRoot: repository, instructionPaths, requiredInstructionPaths: ['AGENTS.md', 'RTK.md', catalogPath],
  })
  await app.command('project.worktree.configure', { projectId: project.id })
  await assert.rejects(app.command('project.enable-skill-catalog', { id: project.id }), /Unknown application command/)
  assert.ok((await app.command('project.skills', { id: project.id })).some(skill => skill.name === 'repo-plan'))
  const task = await app.command('task.create', {
    projectId: project.id, profile: 'feature', goal: 'Historical workspace fixture',
    createWorkspace: true, workspaceBranch: 'feature/HIST-1', revision: 'develop',
  })
  const workspace = app.store.get('workspaces', task.workspaceId)
  workspace.context.graph = 'present'
  app.store.put('workspaces', workspace)
  const storedProject = app.store.get('projects', project.id)
  const frozen = app.store.get('snapshots', task.snapshotId)
  assert.ok(frozen.files.some(file => file.path === catalogPath && file.content === 'Invalid historical catalog'))
  for (const path of ['RTK.md', catalogPath]) rmSync(join(repository, path))

  for (const input of [{}, { view: 'dashboard' }]) {
    const overview = await app.command('overview', input)
    assert.deepEqual(overview.projects.find(item => item.id === project.id).instructionPaths, instructionPaths)
    assert.deepEqual(overview.workspaces.find(item => item.id === workspace.id).context, workspace.context)
    assert.equal(overview.tasks.find(item => item.id === task.id).id, task.id)
  }
  const inspected = await app.command('task.inspect', { id: task.id })
  assert.deepEqual(inspected.task.project.instructionPaths, instructionPaths)
  assert.equal(inspected.instructions.digest, frozen.digest)
  assert.equal(inspected.instructions.changed, true)
  assert.match(inspected.instructions.error, /Required selected-source instruction is missing: RTK\.md/)
  assert.deepEqual(app.store.get('projects', project.id), storedProject)
  assert.deepEqual(app.store.get('workspaces', workspace.id), workspace)
  assert.deepEqual(app.store.get('snapshots', task.snapshotId), frozen)
})

test('goal search uses indexed literal matches without loading activity histories in the registered project', async t => {
  const s=makeSut(t),project=await s.save(),store=s.app.store
  const other={...project,id:'other-project'}
  store.put('projects',other)
  const records=[
    {id:'active',projectId:project.id,goal:'Check [Scope].* privately'},
    {id:'archived',projectId:project.id,goal:'[SCOPE].*',organization:{state:'archived'}},
    {id:'foreign',projectId:other.id,goal:'[scope].*'},
    {id:'title-only',projectId:project.id,title:'[scope].*',goal:'Unrelated'},
    {id:'missing',projectId:project.id},
    {id:'invalid',projectId:project.id,goal:{text:'[scope].*'}},
  ]
  for(const task of records)store.put('tasks',task)
  const list=t.mock.method(store,'list'),get=t.mock.method(store,'get')
  const forbidden=['put','event','events','stageUsageEvents','timingEvents','lock'].map(name=>t.mock.method(store,name,()=>assert.fail('Unexpected '+name)))
  const search=query=>s.app.command('task.search-goals',{projectId:project.id,query})
  assert.deepEqual(await search('  [sCoPe].*  '),{ids:['active','archived']})
  assert.equal(list.mock.callCount(),0)
  assert.deepEqual(get.mock.calls.map(call=>call.arguments),[['projects',project.id]])
  assert.deepEqual(await search('x'.repeat(200)),{ids:[]})
  assert.equal(list.mock.callCount(),0)
  assert.ok(forbidden.every(method=>method.mock.callCount()===0))
})

test('goal search rejects malformed, oversized and unregistered inputs before listing tasks', async t => {
  const s=makeSut(t),project=await s.save(),projectId=project.id
  const list=t.mock.method(s.app.store,'list')
  const invalid=[null,[],false,'text',{}, {projectId}, {query:'value'},
    {projectId,query:null},{projectId,query:[]},{projectId,query:{}},{projectId,query:42},
    {projectId,query:''},{projectId,query:' \t\n '},{projectId,query:'x'.repeat(201)},
    {projectId,query:'\u{1f680}'.repeat(101)},{projectId,query:'value',id:'unexpected'},
    {projectId:[],query:'value'},{projectId:'',query:'value'},{projectId:'../outside',query:'value'},
    {projectId:'x'.repeat(129),query:'value'},{projectId:'missing-project',query:'private-term'}]
  for(const input of invalid){
    await assert.rejects(s.app.command('task.search-goals',input),error=>{
      assert.doesNotMatch(error.message,/private-term|ENOENT/)
      return /Goal search|project identifier|search query|registered project/.test(error.message)
    })
  }
  assert.equal(list.mock.callCount(),0)
})

test('compact dashboard preserves detail commands and manual refresh bypasses cached checkouts', async t=>{
  const s=makeSut(t),project=await s.save()
  const task=await s.app.command('task.create',{projectId:project.id,profile:'question',goal:'Inspect the example'})
  const read=(fresh=false)=>s.app.command('overview',{view:'dashboard',fresh})
  const dashboard=await read()
  assert.equal(dashboard.tasks[0].id,task.id)
  assert.equal(dashboard.tasks[0].results,undefined)
  assert.equal(Object.hasOwn(dashboard.tasks[0],'goal'),false)
  assert.deepEqual(await s.app.command('task.search-goals',{projectId:project.id,query:'INSPECT THE EXAMPLE'}),{ids:[task.id]})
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

test('guided tracking-only base reaches task.base-preview with its exact SHA and no checkout changes',async t=>{
  const {app,repository,input}=makeSut(t)
  const run=(...args)=>git(repository,args)
  const sha=run('rev-parse','HEAD')
  run('update-ref','refs/remotes/origin/release/current',sha)
  run('symbolic-ref','refs/remotes/origin/HEAD','refs/remotes/origin/release/current')
  run('commit','--allow-empty','-m','Different instruction tip')
  run('tag','release/current')
  const state=()=>[run('symbolic-ref','HEAD'),run('rev-parse','HEAD'),run('show-ref'),workspaceDigest(repository)]
  const before=state()
  const setup={...input,baseBranch:''}
  const preview=await app.command('project.setup-preview',setup)
  const project=await app.command('project.setup',{...setup,digest:preview.digest})
  assert.equal(project.baseBranch,'release/current')
  const choice=await app.command('task.base-preview',{projectId:project.id,profile:'feature',baseOrigin:'local',
    revision:project.baseBranch,workspaceBranch:'feature/TEST-42'})
  assert.equal(choice.headSha,sha)
  assert.equal(choice.baseSha,sha)
  assert.deepEqual(choice.conflicts,[])
  assert.deepEqual(state(),before)
})
