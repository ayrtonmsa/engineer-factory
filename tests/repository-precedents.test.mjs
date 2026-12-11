import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { git } from '../src/files.mjs'
import { stagePrompt } from '../src/model.mjs'
import { collectRepositoryPrecedents, rankRepositoryPrecedents } from '../src/repository-precedents.mjs'

test('pinned base supplies unchanged peers, not draft or modified examples', t => {
  const cwd = mkdtempSync(join(tmpdir(),'factory-peers-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const target = 'src/feed/mappers/FeedMapper.ts'
  const peer = 'src/accounts/mappers/AccountMapper.ts'
  const changed = 'src/catalog/mappers/CatalogMapper.ts'
  const create = path => {
    mkdirSync(dirname(join(cwd,path)),{recursive:true})
    writeFileSync(join(cwd,path),'original')
  }
  for (const path of [target,peer,changed,'src/app/Service.ts','.codex/PrivateMapper.ts']) create(path)
  git(cwd,['init','-q'])
  git(cwd,['add','.'])
  git(cwd,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','base'])
  const baseSha = git(cwd,['rev-parse','HEAD'])
  git(cwd,['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-qm','head'])
  for (const path of [target,changed]) writeFileSync(join(cwd,path),'difference')
  create('src/feed/mappers/DraftMapper.ts')
  const result = collectRepositoryPrecedents({cwd,baseSha,reviewProvenance:{mergeBase:baseSha}},[target])
  assert.deepEqual(result,{base:baseSha,status:'candidates',candidates:[{path:target,peers:[peer]}]})
  assert.equal(collectRepositoryPrecedents({cwd,baseSha:'HEAD'},[target]).status,'unavailable')
})

test('ranking separates code from tests and bounds the shortlist', () => {
  const target = 'src/feed/mappers/FeedMapper.ts'
  const paths = ['src/feed/mappers/FeedMapper.spec.ts', ...Array.from({length:9},(_,i)=>'src/area'+i+'/mappers/AreaMapper.ts')]
  const [entry] = rankRepositoryPrecedents(paths,[target])
  assert.equal(entry.peers.length,3)
  assert.ok(entry.peers.every(path=>!path.endsWith('.spec.ts')))
})

test('relevant stages use base candidates as leads and ask for an observable test counterexample', () => {
  const repositoryPrecedents = {base:'a'.repeat(40),status:'candidates',candidates:[{path:'src/feed.ts', peers:['src/accounts.ts']}]}
  const frozen = {files:[{path:'.codex/skills/repo-simplify/SKILL.md',content:'Project conventions'}]}
  const prompt = stage => stagePrompt({profile:'feature',results:[],repositoryPrecedents},{},frozen,stage,{},[])
  for (const stage of ['simplify','quality','review']) {
    const text = prompt(stage)
    assert.match(text,/search leads from the pinned Git base/)
    assert.match(text,/plausible regression that would still pass/)
    assert.deepEqual(JSON.parse(text.split('\n\nTASK\n')[1].split('\n\nDIAGNOSIS')[0]).repositoryPrecedents,repositoryPrecedents)
  }
})

test('planning and review distinguish requirements from examples and flag planned boundaries', () => {
  const task = {profile:'feature', results:[], plan:{details:{patternChecks:[
    {path:'public/shape.txt', classification:'boundary_change'},
    {path:'local/brush.txt', classification:'existing_pattern'},
  ]}}}
  const prompt = stage => stagePrompt(task, {}, {files:[]}, stage, {}, [])
  assert.match(prompt('plan'), /Separate explicit requirements from illustrative examples/)
  assert.match(prompt('plan'), /which consumer needs the broader change/)
  const review = prompt('review')
  assert.equal(review.split('\n').find(line => line.startsWith('Planned boundary changes')),
    'Planned boundary changes to verify against the diff: ["public/shape.txt"]')
  delete task.plan
  assert.match(prompt('review'), /Inspect the actual diff for public contract and shared component changes/)
  assert.doesNotMatch(prompt('review'), /Planned boundary changes/)
})
