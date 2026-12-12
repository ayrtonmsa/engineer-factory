import { projectReadiness } from '../src/project-readiness.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { Store } from '../src/store.mjs'
import { Projects, snapshot, diagnose } from '../src/projects.mjs'
import { prepareProposal, decideProposal, proposalBaseHashes, bindProposalBaseHashes } from '../src/proposals.mjs'
import { Workflows } from '../src/workflows.mjs'
import { safePath, digest, workspaceDigest } from '../src/files.mjs'
import { stagePrompt, workspaceProposalSchema } from '../src/model.mjs'

function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(), 'engineer-factory-unit-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repository = join(root, 'repository'), source = join(root, 'instructions')
  mkdirSync(repository); mkdirSync(source)
  execFileSync('git', ['init', repository], { stdio: 'ignore' })
  writeFileSync(join(repository, 'app.js'), 'export const value = 1\n')
  writeFileSync(join(repository, 'AGENTS.md'), 'STALE WORKTREE INSTRUCTIONS')
  writeFileSync(join(source, 'AGENTS.md'), 'CURRENT SELECTED INSTRUCTIONS')
  execFileSync('git', ['-C', repository, 'add', '.'])
  execFileSync('git', ['-C', repository, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-m', 'Fixture'], { stdio: 'ignore' })
  const store = new Store(join(root, 'data')), projects = new Projects(store)
  const project = projects.save({ repository, instructionsRoot: source, instructionPaths: ['AGENTS.md', 'docs'] })
  const model = { async run() { return { result: { summary: 'Done', paths: [], proposals: [], findings: [], validationGaps: [] }, usage: null } } }
  const workflows = new Workflows(store, projects, model)
  return { root, repository, source, store, projects, project, workflows, model }
}

test('selected uncommitted instructions are frozen and never fall back to a worktree', t => {
  const sut = makeSut(t)
  const first = snapshot(sut.project)
  writeFileSync(join(sut.source, 'AGENTS.md'), 'NEW INSTRUCTIONS')
  assert.equal(first.files[0].content, 'CURRENT SELECTED INSTRUCTIONS')
  assert.notEqual(first.digest, snapshot(sut.project).digest)
  rmSync(join(sut.source, 'AGENTS.md'))
  assert.throws(() => snapshot(sut.project), /missing/)
  assert.equal(snapshot(sut.project, true).files.length, 0)
})

test('path traversal and symlink instruction sources are rejected', t => {
  const sut = makeSut(t)
  assert.throws(() => safePath(sut.source, '../repository/app.js'), /escapes/)
  symlinkSync(sut.repository, join(sut.source, 'docs'))
  assert.throws(() => snapshot(sut.project), /Symbolic/)
})

test('diagnosis identifies dangerous commands without running them', t => {
  const sut = makeSut(t)
  writeFileSync(join(sut.repository, 'package.json'), JSON.stringify({ dependencies: { sequelize: '5' }, scripts: { start: 'pkill -9 node', test: 'touch NEVER' } }))
  const result = diagnose(sut.project)
  assert.equal(result.stack.persistence, 'sequelize')
  assert.equal(result.scripts[0].risk, 'requires_explicit_review')
  assert.equal(result.scripts.every(item => item.executable === false), true)
  assert.equal(existsSync(join(sut.repository, 'NEVER')), false)
})

test('proposal generation does not write and approval requires the exact reviewed digest', t => {
  const sut = makeSut(t)
  const proposal = prepareProposal(sut.store, { id: 'task', target: 'instructions' }, sut.project, sut.source, { title: 'Clarify rule', reason: 'Accepted review', changes: [{ path: 'AGENTS.md', content: 'APPROVED RULE' }] })
  assert.equal(readFileSync(join(sut.source, 'AGENTS.md'), 'utf8'), 'CURRENT SELECTED INSTRUCTIONS')
  assert.throws(() => decideProposal(sut.store, proposal, 'approve', 'wrong', 'Approved'), /changed/)
  decideProposal(sut.store, proposal, 'approve', proposal.digest, 'Reviewed exact diff')
  assert.equal(readFileSync(join(sut.source, 'AGENTS.md'), 'utf8'), 'APPROVED RULE')
  assert.throws(() => decideProposal(sut.store, proposal, 'approve', proposal.digest, 'Again'), /no longer pending/)
})

test('stale approval validates all files before the first mutation', t => {
  const sut = makeSut(t)
  mkdirSync(join(sut.source, 'docs')); writeFileSync(join(sut.source, 'docs', 'rule.md'), 'old')
  const proposal = prepareProposal(sut.store, { id: 'task', target: 'instructions' }, sut.project, sut.source, { title: 'Rules', reason: 'Evidence', changes: [{ path: 'AGENTS.md', content: 'new' }, { path: 'docs/rule.md', content: 'new' }] })
  writeFileSync(join(sut.source, 'docs', 'rule.md'), 'human edit')
  assert.throws(() => decideProposal(sut.store, proposal, 'approve', proposal.digest, 'Approve'), /changed/)
  assert.equal(readFileSync(join(sut.source, 'AGENTS.md'), 'utf8'), 'CURRENT SELECTED INSTRUCTIONS')
})

test('rejected instruction proposals cannot be applied later', t => {
  const sut = makeSut(t)
  const proposal = prepareProposal(sut.store, { id: 'task', target: 'instructions' }, sut.project, sut.source, { title: 'Rule', reason: 'Evidence', changes: [{ path: 'AGENTS.md', content: 'new' }] })
  decideProposal(sut.store, proposal, 'reject', proposal.digest, 'Not a reusable convention')
  assert.throws(() => decideProposal(sut.store, proposal, 'approve', proposal.digest, 'Changed mind'), /no longer pending/)
})

test('instruction proposals cannot write application code or credentials', t => {
  const sut = makeSut(t)
  const propose = path => prepareProposal(sut.store, { id: 'task', target: 'instructions' }, sut.project, sut.source, { title: 'Rule', reason: 'Evidence', changes: [{ path, content: 'new' }] })
  assert.throws(() => propose('app.js'), /documentation/)
  assert.throws(() => propose('.env'), /Protected/)
})

test('implementation requires a new owned workspace and preserves the original', t => {
  const sut = makeSut(t)
  assert.throws(() => sut.workflows.create({ projectId: sut.project.id, profile: 'feature', goal: 'Change value' }), /isolated/)
  const workspace = sut.projects.workspace(sut.project.id, 'HEAD')
  const task = sut.workflows.create({ projectId: sut.project.id, profile: 'feature', goal: 'Change value', workspaceId: workspace.id })
  const proposal = prepareProposal(sut.store, task, sut.project, workspace.path, { title: 'Value', reason: 'Scope', changes: [{ path: 'app.js', content: 'export const value = 2\n' }] }, ['app.js'])
  decideProposal(sut.store, proposal, 'approve', proposal.digest, 'Approved')
  assert.equal(readFileSync(join(sut.repository, 'app.js'), 'utf8'), 'export const value = 1\n')
  assert.notEqual(workspaceDigest(workspace.path), task.baseline)
})

test('workspace locks coordinate distinct application instances', t => {
  const sut = makeSut(t)
  const release = sut.workflows.resourceLock(sut.repository)
  try { assert.throws(() => new Workflows(new Store(join(sut.root, 'other')), sut.projects, sut.model).resourceLock(sut.repository), /still owns|EEXIST/) }
  finally { release() }
})

test('restart never replays a running operation or partial proposal', t => {
  const sut = makeSut(t)
  sut.store.put('tasks', { id: 'interrupted', status: 'running' })
  sut.store.put('proposals', { id: 'partial', status: 'applying', appliedPaths: ['a.md'] })
  new Workflows(sut.store, sut.projects, sut.model)
  assert.equal(sut.store.get('tasks', 'interrupted').status, 'interrupted')
  assert.equal(sut.store.get('proposals', 'partial').status, 'recovery_required')
})

test('changed predecessor evidence blocks a dependent task', t => {
  const sut = makeSut(t)
  const parent = sut.workflows.create({ projectId: sut.project.id, profile: 'question', goal: 'Inspect' })
  parent.status = 'completed'; parent.finalDigest = workspaceDigest(sut.repository); sut.store.put('tasks', parent)
  const child = sut.workflows.create({ projectId: sut.project.id, profile: 'question', goal: 'Follow up', dependencies: [parent.id] })
  sut.workflows.integrate(child.id, 'Same current revision reviewed')
  writeFileSync(join(sut.repository, 'app.js'), 'changed')
  assert.throws(() => sut.workflows.checkDependencies(sut.store.get('tasks', child.id)), /changed after review/)
})

test('bound project skill must exist in the frozen bundle', t => {
  const sut = makeSut(t)
  assert.throws(() => stagePrompt({ profile: 'feature' }, { ...sut.project, skills: { plan: 'repo-plan' } }, snapshot(sut.project), 'plan', {}, []), /missing from the frozen/)
})


test('simplification and understanding require project skills even when another checkout contains them', t => {
  const sut = makeSut(t)
  for (const [stage, profile, skill] of [['simplify','feature','repo-simplify'], ['understanding','understanding','repo-delivery-understanding'], ['execute','simplify','repo-simplify']]) {
    const directory = join(sut.repository, '.codex/skills', skill)
    mkdirSync(directory, { recursive: true }); writeFileSync(join(directory, 'SKILL.md'), 'Wrong checkout guidance')
    assert.throws(() => stagePrompt({ profile }, sut.project, snapshot(sut.project), stage, {}, []), error => error.message.includes(skill) && error.message.includes('fonte de instruções fixada'))
  }
})

test('custom simplification and understanding bindings use frozen project procedures without built-ins', t => {
  const sut = makeSut(t)
  for (const [stage, profile, binding] of [['simplify','feature','simplify'], ['understanding','understanding','understanding'], ['execute','simplify','simplify'], ['propose','improvement','propose']]) {
    const path = 'docs/custom-' + binding + '.md'
    const frozen = { ...snapshot(sut.project), files: [{ path, content: 'CUSTOM PROJECT PROCEDURE' }] }
    const prompt = stagePrompt({ profile, results: [] }, { ...sut.project, skills: { [binding]: path } }, frozen, stage, {}, [], '/frozen')
    assert.match(prompt, /CUSTOM PROJECT PROCEDURE/)
    assert.ok(prompt.includes('\nSTAGE INSTRUCTIONS\nSelected project skill: ' + path))
    assert.doesNotMatch(prompt, /Look for unused additions with proven lack of consumers|Treat questions as a maintenance aid/)
    assert.throws(() => stagePrompt({ profile }, { ...sut.project, skills: { [binding]: path } }, snapshot(sut.project), stage, {}, []), /não há substituição interna/)
  }
})


test('instruction improvement requires an explicit project binding without affecting onboarding', t => {
  const sut = makeSut(t)
  const frozen = snapshot(sut.project)
  assert.throws(() => stagePrompt({ profile: 'improvement' }, sut.project, frozen, 'propose', {}, []), /Skills por etapa \(propose\)/)
  const prompt = stagePrompt({ profile: 'onboarding', results: [] }, sut.project, frozen, 'propose', {}, [])
  assert.match(prompt, /Prepare a project/)
  assert.doesNotMatch(prompt, /# Continuous improvement/)
})


test('readiness reports per-activity gaps from the selected source and respects custom bindings', t => {
  const sut = makeSut(t)
  const project = { ...sut.project, instructionPaths: ['AGENTS.md', '.codex/skills'], skills: { answer: 'custom-answer' } }
  mkdirSync(join(sut.repository, '.codex/skills/custom-answer'), { recursive: true })
  writeFileSync(join(sut.repository, '.codex/skills/custom-answer/SKILL.md'), 'Wrong checkout')
  let report = projectReadiness(project)
  assert.equal(report.activities.find(item => item.id === 'question').available, false)
  assert.equal(report.activities.find(item => item.id === 'onboarding').available, true)
  assert.equal(report.activities.find(item => item.id === 'improvement').missing[0].stage, 'propose')
  mkdirSync(join(sut.source, '.codex/skills/custom-answer'), { recursive: true })
  writeFileSync(join(sut.source, '.codex/skills/custom-answer/SKILL.md'), 'Selected project procedure')
  report = projectReadiness(project)
  assert.equal(report.activities.find(item => item.id === 'question').available, true)
  assert.equal(report.activities.find(item => item.id === 'feature').available, false)
  assert.ok(report.activities.find(item => item.id === 'feature').missing.some(item => item.skill === 'repo-simplify'))
  const broken = projectReadiness({ ...project, instructionsRef: 'missing-branch' })
  assert.ok(broken.sourceError)
  assert.equal(broken.activities.some(item => item.available), false)
})

test('compact proposals match the original bytes once, reject overlap and preserve unrelated text', t => {
  const sut = makeSut(t), original = 'one\r\n22\r\none\r\n'
  writeFileSync(join(sut.repository,'app.js'),original)
  const prepare = (edits, baseSha256 = digest(original)) => prepareProposal(sut.store,{ id:'task',target:'workspace' },sut.project,sut.repository,
    { title:'Edit',reason:'Scope',changes:[{ path:'app.js',baseSha256,edits }] },['app.js'])
  const edit = { search:'22', replacement:'$&$1' }
  assert.throws(() => prepare([edit],'stale'), /changed/)
  assert.throws(() => prepare([{ search:'one',replacement:'' }]), /exactly once/)
  assert.throws(() => prepare([edit,{ search:'22\r\n',replacement:'x' }]), /overlap/)
  assert.throws(() => prepare([{ search:'missing',replacement:'' }]), /exactly once/)
  assert.throws(() => prepare([{ startLine:2, search:'one',replacement:'' }]), /original line/)
  assert.throws(() => prepare([{ startLine:0, search:'one',replacement:'' }]), /Invalid edit line/)
  assert.throws(() => prepare([{ startLine:3, search:'one',replacement:'' }],'stale'), /changed/)
  assert.throws(() => prepare([edit,{ startLine:2,search:'22',replacement:'3' }]), /overlap/)
  const proposal = prepare([edit])
  assert.equal(readFileSync(join(sut.repository,'app.js'),'utf8'),original)
  assert.equal(proposal.changes[0].after,'one\r\n$&$1\r\none\r\n')
  assert.throws(() => decideProposal(sut.store,proposal,'approve','wrong','Approve'), /changed/)
  decideProposal(sut.store,proposal,'approve',proposal.digest,'Approve exact bytes')
  assert.equal(readFileSync(join(sut.repository,'app.js'),'utf8'),proposal.changes[0].after)
})

test('anchored workspace edits use the exact path from the prompt and reject later changes', t => {
  const { repository, project, store } = makeSut(t)
  const task = { id: 'task', cwd: repository, project, target: 'workspace' }
  const paths = ['app.js']
  const path = join(repository, 'app.js')
  const before = readFileSync(path, 'utf8')
  const bases = proposalBaseHashes(task, paths)
  const hash = bases['app.js']
  const truncated = hash.slice(0, 24) + hash.slice(32)
  const suggestion = baseSha256 => ({
    title: 'Update export', reason: 'Approved scope',
    changes: [{ path: 'app.js', baseSha256, edits: [{ search: 'value = 1', replacement: 'value = 2' }] }],
  })
  const prepare = (draft, baseHashes) => {
    const { proposals: [bound] } = bindProposalBaseHashes({ proposals: [draft] }, baseHashes)
    return prepareProposal(store, task, project, repository, bound, paths)
  }

  const draft = suggestion(truncated)
  const withoutOwnHash = Object.create(bases)
  assert.throws(() => prepare(draft, withoutOwnHash), /File changed since the edit was prepared/)
  const proposal = prepare(draft, bases)
  assert.deepEqual(prepare(suggestion(digest(before)), withoutOwnHash).changes, proposal.changes)
  assert.equal(draft.changes[0].baseSha256, truncated)
  assert.deepEqual(proposal.changes, [{ path: 'app.js', before, after: 'export const value = 2\n' }])
  assert.equal(readFileSync(path, 'utf8'), before)
  assert.throws(() => decideProposal(store, proposal, 'approve', 'wrong', 'Approve'), /Proposal changed/)

  const later = before + '// Operator change\n'
  writeFileSync(path, later)
  assert.throws(() => prepare(suggestion(digest(later)), bases), /File changed since the edit was prepared/)
  assert.throws(() => decideProposal(store, proposal, 'approve', proposal.digest, 'Approve'), /File changed since proposal/)
  assert.equal(readFileSync(path, 'utf8'), later)
  assert.equal(store.get('proposals', proposal.id).status, 'pending')
})

test('an explicit whole-file deletion checks the original digest and waits for a human decision', t => {
  const sut = makeSut(t)
  const original = readFileSync(join(sut.repository,'app.js'),'utf8')
  const prepare = baseSha256 => {
    const result = { proposals: [
      { title:'Remove obsolete file',reason:'Approved scope',changes:[{path:'app.js',deleteFile:true,baseSha256}] },
    ] }
    const { proposals: [bound] } = bindProposalBaseHashes(result, { 'app.js': digest(original) })
    return prepareProposal(sut.store,{ id:'task',target:'workspace' },sut.project,sut.repository,bound,['app.js'])
  }
  assert.throws(() => prepare(digest('stale')),/File changed/)
  const proposal = prepare(digest(original))
  assert.equal(proposal.changes[0].after,null)
  assert.equal(readFileSync(join(sut.repository,'app.js'),'utf8'),original)
})

test('proposal schema offers removal only for explicitly approved paths without constraining other text', t => {
  const {repository,project}=makeSut(t)
  writeFileSync(join(repository,'empty.ts'),'')
  assert.deepEqual(Object.keys(proposalBaseHashes({cwd:repository,project,target:'workspace'},['app.js','empty.ts'])),['app.js'])
  const schema=workspaceProposalSchema(['edit.ts','obsolete.ts'],['obsolete.ts','outside.ts'])
  const [edits,rewrite,remove]=schema.properties.proposals.items.properties.changes.items.anyOf
  assert.deepEqual(remove.properties.path.enum,['obsolete.ts'])
  assert.deepEqual(edits.properties.path.enum,['edit.ts','obsolete.ts'])
  assert.equal(rewrite.properties.content.minLength,1)
  assert.deepEqual(schema.properties.summary,{type:'string'})
  assert.equal(workspaceProposalSchema(['edit.ts']).properties.proposals.items.properties.changes.items.anyOf.length,2)
  const mixed = workspaceProposalSchema(['existing.ts','new.ts'], [], ['existing.ts'])
  const slots = mixed.properties.proposals.items.properties.changes
  assert.deepEqual(slots.required, ['existing.ts','new.ts'])
  assert.ok(slots.properties['new.ts'].anyOf.some(op => op.properties?.content))
  assert.ok(!slots.properties['existing.ts'].anyOf.some(op => op.properties?.content))
  const editAndDelete = workspaceProposalSchema(['edit.ts','old.ts'], ['old.ts'], ['edit.ts','old.ts'])
  const existingSlots = editAndDelete.properties.proposals.items.properties.changes
  assert.deepEqual(existingSlots.required, ['edit.ts','old.ts'])
  assert.ok(existingSlots.properties['old.ts'].anyOf.some(op => op.properties?.deleteFile))
  assert.ok(!existingSlots.properties['edit.ts'].anyOf.some(op => op.properties?.deleteFile))
  const existing = workspaceProposalSchema(['existing.ts'], [], ['existing.ts'])
  assert.deepEqual(existing.properties.proposals.items.properties.changes.items.anyOf.map(change => change.required.includes('edits')),[true])
})
