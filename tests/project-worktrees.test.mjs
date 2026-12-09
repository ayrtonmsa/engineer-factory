import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'
import { git } from '../src/files.mjs'

function makeSut(t){
  const root=mkdtempSync(join(tmpdir(),'engineer-linked-')),repository=join(root,'repository')
  mkdirSync(repository);git(repository,['init','-b','develop']);git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  mkdirSync(join(repository,'.codex/skills/repo-worktree'),{recursive:true})
  writeFileSync(join(repository,'AGENTS.md'),'Fixture instructions')
  writeFileSync(join(repository,'.codex/skills/repo-worktree/SKILL.md'),'One branch per worktree; preserve manual work.')
  writeFileSync(join(repository,'.gitignore'),'.worktrees/\n')
  writeFileSync(join(repository,'file.txt'),'before');git(repository,['add','.']);git(repository,['commit','-m','Base'])
  const app=application({root:join(root,'data'),origin:'http://127.0.0.1:4328',model:{run(){throw Error('Unexpected provider')}}})
  const project=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md','.codex/skills'],baseBranch:'develop'})
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true})})
  const configure=input=>app.command('project.worktree.configure',{projectId:project.id,...input})
  return {root,repository,app,project,configure}
}

test('linked environments are visible in the project, registered with Git, and preserve legacy clones',async t=>{
  const sut=makeSut(t),legacy=sut.app.projects.workspace(sut.project.id,'develop')
  await sut.configure()
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'feature',goal:'Bounded change',createWorkspace:true,workspaceBranch:'feature/TEST-999-add-content',revision:'develop'})
  assert.equal(task.cwd,join(sut.repository,'.worktrees/feature-TEST-999-add-content'))
  assert.equal(git(task.cwd,['symbolic-ref','--short','HEAD']),'feature/TEST-999-add-content')
  assert.match(git(sut.repository,['worktree','list','--porcelain']),/feature-TEST-999/)
  assert.equal(git(sut.repository,['symbolic-ref','--short','HEAD']),'develop')
  assert.equal(sut.app.projects.assertWorkspace(sut.project.id,legacy.id).path,legacy.path)
  writeFileSync(join(task.cwd,'file.txt'),'manual edit')
  await assert.rejects(()=>sut.app.command('task.start',{id:task.id}),/Workspace changed/)
  assert.equal(readFileSync(join(task.cwd,'file.txt'),'utf8'),'manual edit')
  git(task.cwd,['checkout','-b','manual-branch'])
  assert.throws(()=>sut.app.projects.assertWorkspace(sut.project.id,task.workspaceId),/branch da worktree mudou/)
})

test('path collisions, symlink escapes and changed skills block before allocation',async t=>{
  const sut=makeSut(t);await sut.configure()
  mkdirSync(join(sut.repository,'.worktrees/feature-TEST-1'),{recursive:true});writeFileSync(join(sut.repository,'.worktrees/feature-TEST-1/keep'),'manual')
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-1'),/caminho.*existe/)
  assert.equal(readFileSync(join(sut.repository,'.worktrees/feature-TEST-1/keep'),'utf8'),'manual')
  writeFileSync(join(sut.repository,'.codex/skills/repo-worktree/SKILL.md'),'Changed skill')
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-2'),/skill.*mudou/)
  await sut.configure();rmSync(join(sut.repository,'.worktrees'),{recursive:true});symlinkSync(sut.root,join(sut.repository,'.worktrees'))
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-3'),/Symbolic/)
})

test('partial wrapper failure preserves a recoverable worktree without leaking subprocess diagnostics',async t=>{
  const sut=makeSut(t),script=join(sut.repository,'wrapper.cjs')
  writeFileSync(script,"const {execFileSync}=require('node:child_process');const [branch,path,sha]=process.argv.slice(2);execFileSync('git',['worktree','add','-b',branch,path,sha]);console.error('secret-value');process.exit(1)")
  git(sut.repository,['add','wrapper.cjs']);git(sut.repository,['commit','-m','Wrapper'])
  await sut.configure({createScript:'wrapper.cjs',scriptPaths:['wrapper.cjs'],args:['{branch}','{path}','{sha}']})
  assert.throws(()=>sut.app.projects.workspace(sut.project.id,'develop',null,'feature/TEST-4'),error=>error.message.includes('preservado')&&!error.message.includes('secret-value'))
  const workspace=sut.app.store.list('workspaces')[0]
  assert.equal(workspace.readiness,'needs_attention');assert.ok(existsSync(workspace.path))
  assert.throws(()=>sut.app.projects.assertWorkspace(sut.project.id,workspace.id),/recuperação/)
  writeFileSync(join(workspace.path,'file.txt'),'manual edit')
  await assert.rejects(()=>sut.app.command('workspace.recover',{id:workspace.id,note:'Checked'}),/alterações locais/)
  writeFileSync(join(workspace.path,'file.txt'),'before')
  await sut.app.command('workspace.recover',{id:workspace.id,note:'Bootstrap checked manually'})
  assert.equal(sut.app.projects.assertWorkspace(sut.project.id,workspace.id).readiness,'ready')
  sut.app.projects.discardNewWorkspace(workspace)
  assert.ok(existsSync(workspace.path))
})

test('prepared remote review becomes a separate project worktree at its pinned head',async t=>{
  const sut=makeSut(t);await sut.configure()
  const remote=join(sut.root,'remote.git');mkdirSync(remote);git(remote,['init','--bare'])
  git(sut.repository,['remote','add','origin',remote]);git(sut.repository,['push','origin','develop'])
  git(sut.repository,['checkout','-b','feature']);writeFileSync(join(sut.repository,'file.txt'),'PR change');git(sut.repository,['add','.']);git(sut.repository,['commit','-m','Feature']);git(sut.repository,['push','origin','feature']);git(sut.repository,['checkout','develop'])
  const snapshot=await sut.app.command('git.prepare',{projectId:sut.project.id,baseBranch:'develop',headBranch:'feature'})
  const task=await sut.app.command('task.create',{projectId:sut.project.id,profile:'code-review',goal:'Review',gitSnapshotId:snapshot.id,gitSnapshotDigest:snapshot.digest})
  assert.ok(task.cwd.startsWith(join(sut.repository,'.worktrees/')))
  assert.equal(git(task.cwd,['rev-parse','HEAD']),snapshot.headSha)
  assert.equal(task.reviewProvenance.baseSha,snapshot.baseSha)
  assert.equal(git(sut.repository,['symbolic-ref','--short','HEAD']),'develop')
})

test('existing worktree registration binds the displayed checkout and preserves local files', async t => {
  const { app, project, repository, configure } = makeSut(t)
  await configure()
  const path = join(repository, '.worktrees', 'manual')
  git(repository, ['worktree','add','-b','feature/manual',path])
  writeFileSync(join(path,'notes.md'),'operator notes')
  const [candidate] = await app.command('workspace.existing', {projectId:project.id})
  const input = {projectId:project.id, ...candidate}
  await assert.rejects(app.command('workspace.register', {...input, head:'obsolete'}), /worktree mudou/)
  const workspace = await app.command('workspace.register', input)
  assert.equal((await app.command('workspace.register', input)).id, workspace.id)
  const task = await app.command('task.create',{projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Implement in the selected checkout'})
  assert.equal(task.cwd,path)
  assert.equal(readFileSync(join(path,'notes.md'),'utf8'),'operator notes')
  await assert.rejects(app.command('workspace.register',{...input,path:repository}),/worktree mudou/)
})

test('transfer binds the reviewed content and destination, rejects conflicts and tolerates retries', async t => {
  const { app, project, repository, configure } = makeSut(t)
  await configure()
  const task = await app.command('task.create',{projectId:project.id,createWorkspace:true,profile:'feature',goal:'Reviewed change'})
  const { prepareProposal, decideProposal } = await import('../src/proposals.mjs')
  const paths = ['file.txt','new.txt']
  const proposed = prepareProposal(app.store,task,task.project,task.cwd,{title:'Reviewed',reason:'Test',changes:paths.map(path=>({path,content:'after'}))},paths)
  decideProposal(app.store,proposed,'approve',proposed.digest,'Approved for source')
  app.store.put('tasks',{...task,status:'ready_for_manual_review',plan:{paths,approval:{note:'Approved'}},proposalIds:[proposed.id]})
  const path = join(repository,'.worktrees','destination')
  git(repository,['worktree','add','-b','feature/destination',path])
  const input = {id:proposed.id,path}
  const preview = await app.command('proposal.transfer-preview',input)
  writeFileSync(join(path,'new.txt'),'manual')
  await assert.rejects(app.command('proposal.transfer',{...input,digest:preview.digest,note:'Approved'}),/incompatível/)
  assert.equal(readFileSync(join(path,'file.txt'),'utf8'),'before')
  rmSync(join(path,'new.txt'))
  writeFileSync(join(path,'notes.txt'),'keep')
  await assert.rejects(app.command('proposal.transfer',{...input,digest:preview.digest,note:'Approved'}),/novamente/)
  const current = await app.command('proposal.transfer-preview',input)
  await app.command('proposal.transfer',{...input,digest:current.digest,note:'Approved'})
  for (const name of paths) assert.equal(readFileSync(join(path,name),'utf8'),'after')
  assert.equal(readFileSync(join(path,'notes.txt'),'utf8'),'keep')
  const replay = await app.command('proposal.transfer-preview',input)
  assert.equal((await app.command('proposal.transfer',{...input,digest:replay.digest,note:'Checked'})).status,'already_applied')
  assert.equal(app.store.list('transfers').length,1)
})
