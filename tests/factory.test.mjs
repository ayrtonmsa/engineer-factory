import test from 'node:test'
import assert from 'node:assert/strict'
import {cases,assess,inputFor} from '../factory/fixtures.mjs'
test('comparison binds findings to supplied evidence and keeps denied reads incomplete',()=>{
 for(const item of cases){
  const correct={path:item.path,verdict:item.expected,evidence:item.diff?item.diff.split('\n')[1]:'Required comparison unavailable'}
  assert.equal(assess(item,correct),item.diff?'matched':'incomplete_expected')
  assert.equal(assess(item,{...correct,path:'another.js'}),'incomplete')
  assert.ok(!inputFor(item).includes('"expected":'))
 }
})

import {readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {git} from '../src/files.mjs'
import { snapshot } from '../src/projects.mjs'
import {coverage} from '../factory/review.mjs'
import { makeFactorySut as makeSut } from './parity-fixture.mjs'
test('a Factory review pins both recipients, rules and changes before a decision',async t=>{
  const {app,root,base,head}=makeSut(t)
  const p=await app.command('project.save',{name:'Synthetic',repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md']})
  const preview=await app.command('factory.preview',{projectId:p.id,base,head,quality:'gemini',review:'codex'})
  await assert.rejects(app.command('factory.start',{id:preview.id,digest:'stale',authorize:true}))
  assert.equal((await app.command('factory.inspect',{id:preview.id})).status,'preview')
  writeFileSync(join(root,'AGENTS.md'),'Updated instructions')
  assert.equal(preview.packet.rules[0].content,'Review behavior using literal evidence.')
  assert.equal(coverage(preview.packet,{files:[{path:'limit.js',verdict:'finding',excerpt:'count <= 3',reason:'Check the boundary'}]}),true)
  assert.equal(coverage(preview.packet,{files:[]}),false)
})

import {StaticPreviews} from '../factory/previews.mjs'
import {mkdirSync,symlinkSync} from 'node:fs'
import {diskPreview} from '../factory/operations.mjs'
import {templateRevision} from '../factory/templates.mjs'
test('static previews belong to independent workspace listeners',async t=>{
  const {root,app}=makeSut(t)
  const previews=new StaticPreviews(app.store)
  t.after(()=>previews.close())
  const runs=[]
  for(const id of ['one','two']){
    const path=join(root,id)
    mkdirSync(join(path,'dist'),{recursive:true})
    writeFileSync(join(path,'dist','index.html'),id)
    writeFileSync(join(path,'dist','.env'),'protected synthetic value')
    symlinkSync(join(root,'AGENTS.md'),join(path,'dist','linked.html'))
    app.store.put('workspaces',{id,path})
    runs.push(await previews.start({workspaceId:id,directory:'dist',approveTestData:true}))
  }
  assert.notEqual(runs[0].url,runs[1].url)
  assert.equal(await (await fetch(runs[0].url)).text(),'one')
  for(const p of ['/.env','/linked.html'])assert.equal((await fetch(runs[0].url+p)).status,404)
  previews.stop(runs[0].id)
  assert.equal(await (await fetch(runs[1].url)).text(),'two')
})
test('disk inventory retains protected content and template revisions retain mandatory gates',t=>{
  const {root,app}=makeSut(t)
  app.store.put('workspaces',{id:'fixture',path:root})
  mkdirSync(join(root,'build'));writeFileSync(join(root,'build','.env'),'synthetic')
  const report=diskPreview(app.store,'fixture')
  assert.equal(report.categories[0].protectedFiles,1)
  assert.equal(report.categories[0].status,'preserve')
  assert.throws(()=>templateRevision({name:'Invalid',profile:'workspace',stages:['execute']}))
  const a=templateRevision({name:'Initial',profile:'workspace',stages:['plan','execute']})
  assert.notEqual(a.id,templateRevision({...a.value,name:'Copy'}).id)
})
test('snapshot reviews include present optional documents without requiring them on later previews', async t => {
  const { root, app, base, head } = makeSut(t)
  const path = 'docs/CONVENTIONS.md'
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, path), 'Check project conventions.')
  mkdirSync(join(root, 'skills/helper'), { recursive: true })
  writeFileSync(join(root, 'skills/helper/SKILL.md'), 'Unrelated helper')
  const project = await app.command('project.save', { repository: root, instructionsRoot: root })
  assert.deepEqual(project.requiredInstructionPaths, ['AGENTS.md'])
  const preview = () => app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  const first = await preview()
  assert.deepEqual(first.packet.rules.map(rule => rule.path), ['AGENTS.md', path])
  assert.equal(first.packet.rules[1].content, 'Check project conventions.')
  assert.deepEqual(first.packet.missingRuleReferences, [])
  rmSync(join(root, path))
  const next = await preview()
  assert.deepEqual(next.packet.rules.map(rule => rule.path), ['AGENTS.md'])
  assert.deepEqual(next.packet.missingRuleReferences, [])
  assert.notEqual(next.digest, first.digest)
})

test('snapshot reviews include .codex/rules.md when explicitly selected', async t => {
  const { root, app, base, head } = makeSut(t)
  const path = '.codex/rules.md'
  const content = 'Check the selected review rules.'
  mkdirSync(join(root, '.codex'))
  writeFileSync(join(root, path), content)

  const entryPath = 'AGENTS.md'
  const entry = { path: entryPath, content: readFileSync(join(root, entryPath), 'utf8') }
  const instructionPaths = [entryPath, '.codex']
  const registration = { repository: root, instructionsRoot: root, requiredInstructionPaths: [entryPath] }
  const project = await app.command('project.save', { ...registration, instructionPaths })
  const preview = () => app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })

  const frozen = snapshot(project)
  assert.equal(frozen.files.find(file => file.path === path)?.content, content)
  const directorySelection = await preview()
  assert.equal(directorySelection.packet.instructionDigest, frozen.digest)
  assert.deepEqual(directorySelection.packet.rules, [entry])
  assert.deepEqual(directorySelection.packet.missingRuleReferences, [])

  await app.command('project.save', { ...registration, id: project.id, instructionPaths: [...instructionPaths, path] })
  const explicitSelection = await preview()
  assert.deepEqual(explicitSelection.packet.rules, [entry, { path, content }])
  assert.deepEqual(explicitSelection.packet.missingRuleReferences, [])
})

test('snapshot reviews include optional documents selected by an equivalent ref path', async t => {
  const { root, app, base, head } = makeSut(t)
  const path = 'docs/guide.md'
  const content = 'Check the frozen guide.'
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, path), content)
  git(root, ['add', '--', path])
  git(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Add review guide'])

  const instructionPaths = ['AGENTS.md', './docs/guide.md']
  const project = await app.command('project.save', {
    repository: root, instructionsRoot: root, instructionsRef: 'develop', instructionPaths,
  })
  assert.deepEqual(project.instructionPaths, instructionPaths)
  assert.deepEqual(project.requiredInstructionPaths, ['AGENTS.md'])
  writeFileSync(join(root, path), 'Uncommitted guide.')
  const preview = await app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  assert.deepEqual(preview.packet.rules.slice(1), [{ path, content }])
  assert.deepEqual(preview.packet.missingRuleReferences, [])
})

test('snapshot reviews resolve required documents before and after migration to a ref', async t => {
  const { root, app, base, head } = makeSut(t)
  const guide = 'Check the frozen guide.'
  writeFileSync(join(root, 'GUIDE.md'), guide)
  git(root, ['add', '--', 'GUIDE.md'])
  git(root, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'Add required guide'])

  const entry = readFileSync(join(root, 'AGENTS.md'), 'utf8')
  const project = await app.command('project.save', {
    repository: root, instructionsRoot: root, entryInstruction: './AGENTS.md',
    instructionPaths: ['./AGENTS.md', './GUIDE.md'], requiredInstructionPaths: ['./GUIDE.md'],
  })
  const preview = () => app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  const local = await preview()
  assert.deepEqual(local.packet.rules, [{ path: './AGENTS.md', content: entry }, { path: './GUIDE.md', content: guide }])
  assert.deepEqual(local.packet.missingRuleReferences, [])

  const migration = { id: project.id, instructionsRef: 'develop' }
  const setup = await app.command('project.setup-preview', migration)
  await app.command('project.setup', { ...migration, digest: setup.digest })
  writeFileSync(join(root, 'GUIDE.md'), 'Uncommitted guide.')
  const migrated = await preview()
  assert.deepEqual(migrated.packet.rules, [{ path: 'AGENTS.md', content: entry }, { path: 'GUIDE.md', content: guide }])
  assert.deepEqual(migrated.packet.missingRuleReferences, [])
})

test('the default snapshot review includes the API contract without requiring the README', async t => {
  const { root, app, base, head } = makeSut(t)
  const path = 'docs/API_CONTRACT.md'
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, path), readFileSync(new URL('../docs/API_CONTRACT.md', import.meta.url)))
  writeFileSync(join(root, 'README.md'), 'Registration guide')
  const project = await app.command('project.save', { repository: root, instructionsRoot: root })
  const preview = await app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  assert.deepEqual(preview.packet.rules.map(rule => rule.path), ['AGENTS.md', path])
  assert.deepEqual(preview.packet.missingRuleReferences, [])
})

test('snapshot reviews resolve named skill bindings outside the Codex root', async t => {
  const { root, app, base, head } = makeSut(t)
  const skills = { quality: 'repo-quality', review: 'repo-code-review' }
  const rules = [
    { path: '.claude/skills/repo-quality/SKILL.md', content: 'Check project quality.' },
    { path: 'skills/repo-code-review/SKILL.md', content: 'Review project behavior.' },
  ]
  for (const { path, content } of rules) {
    mkdirSync(join(root, dirname(path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  const project = await app.command('project.save', { repository: root, instructionsRoot: root, skills })
  const preview = await app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  assert.deepEqual(preview.packet.rules.slice(1), rules)
  assert.deepEqual(preview.packet.missingRuleReferences, [])
})

import {reviewRules} from '../factory/context.mjs'
test('rule references remain isolated per project and missing inputs are explicit',()=>{
  const a=[{path:'AGENTS.md',content:'[Reference](docs/rules.md)'},{path:'docs/rules.md',content:'A'}]
  const old=reviewRules({},a)
  const b=reviewRules({},[{path:'AGENTS.md',content:'@missing.md'}])
  a[1].content='New A'
  assert.equal(old.rules[1].content,'A')
  assert.deepEqual(b.missing,['missing.md'])
  assert.equal(reviewRules({},a).rules[1].content,'New A')
})

import {createHookCache} from '../factory/hooks.mjs'

test('hook evidence is reused only for the same approved comparison',()=>{
  let attempts=0
  const collect=createHookCache(()=>{
    if(++attempts===1)throw Error('temporary failure')
    return {observations:[attempts]}
  })
  const packet={projectId:'project',mergeBase:'base',head:'head',instructionDigest:'rules'}
  const pkg={digest:'approved'}
  assert.throws(()=>collect('repository',packet,pkg))
  collect('repository',packet,pkg).observations.pop()
  assert.deepEqual(collect('repository',packet,pkg).observations,[2])
  for(const field of Object.keys(packet))collect('repository',{...packet,[field]:'changed'},pkg)
  collect('repository',packet,{digest:'updated'})
  collect('another repository',packet,pkg)
  assert.equal(attempts,8)
})
