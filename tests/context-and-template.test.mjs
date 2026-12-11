import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { git } from '../src/files.mjs'
import { stagePrompt } from '../src/model.mjs'
import { projectReadiness } from '../src/project-readiness.mjs'
import { snapshot } from '../src/projects.mjs'
import { selectedPrTemplate } from '../src/pr-template.mjs'

function makeSut(t) {
  const root=mkdtempSync(join(tmpdir(),'factory-context-test-')),repo=join(root,'repo')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(repo);git(repo,['init','-b','main'])
  const write=(path,text)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text)}
  write('AGENTS.md','Fixture');write('package.json','{}')
  write('.codex/skills/repo-pr-write/SKILL.md','Read `.github/pull_request_template.md`.')
  write('.codex/skills/repo-agent-context/SKILL.md','Generate context')
  const builder='.codex/skills/repo-agent-context/scripts/build-context.mjs'
  write(builder,`import fs from 'node:fs';
    const root=process.argv[2],out='/tmp/codex-agent-context-kit/'+process.argv[3]+'/output';
    if(fs.existsSync(root+'/.env') || process.env.HOME)process.exit(2);
    let writable=true;try{fs.writeFileSync(root+'/changed.md','x')}catch{writable=false}
    if(writable)process.exit(3);
    fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/context-pack.md',fs.readFileSync(root+'/package.json'))`)
  git(repo,['add','.']);git(repo,['-c','user.name=Test','-c','user.email=t@example.invalid','commit','-m','fixture'])
  const app=application({root:join(root,'data'),origin:'http://localhost'});t.after(()=>app.close())
  const project=app.projects.save({repository:repo,instructionsRoot:repo})
  return {repo,write,app,project,builder}
}
test('context skill runs the selected revision in isolation and returns private artifacts',async t=>{
  const {repo,write,app,builder}=makeSut(t);write('.env','private')
  const route=await app.command('skill.resolve',{cwd:repo,skill:'repo-agent-context'})
  assert.equal(route.command,'skill.context-build')
  const result=await app.command(route.command,route.input)
  assert.equal(readFileSync(join(result.directory,'context-pack.md'),'utf8'),'{}')
  assert.equal(existsSync(join(repo,'changed.md')),false)
  write(builder,'throw Error()')
  await assert.rejects(app.command(route.command,route.input),/Confira novamente/)
})
test('PR templates use the selected source revision and report missing declarations',t=>{
  const {write,project}=makeSut(t)
  const skill=f=>f.files.find(x=>x.path.endsWith('repo-pr-write/SKILL.md'))
  write('.github/pull_request_template.md','## Summary')
  const current=snapshot(project)
  assert.equal(selectedPrTemplate(current,skill(current)).content,'## Summary')
  assert.match(stagePrompt({profile:'pr-draft',results:[]},project,current,'draft-pr',{},[]),/frozen PR template[^\n]*\n## Summary/)
  const pinned=snapshot({...project,instructionsRef:'main'})
  assert.throws(()=>selectedPrTemplate(pinned,skill(pinned)),/ausente/)
  assert.equal(projectReadiness({...project,instructionsRef:'main'},true).activities.find(a=>a.id==='pr-draft').available,false)
  write('.github/pull_request_template.md','Later')
  assert.equal(selectedPrTemplate(current,skill(current)).content,'## Summary')
  write('.codex/skills/repo-pr-write/SKILL.md','Use the team format')
  write('.github/PULL_REQUEST_TEMPLATE/bug.md','Bug')
  const ambiguous=snapshot(project)
  assert.throws(()=>selectedPrTemplate(ambiguous,skill(ambiguous)),/vários modelos/)
  write('.codex/skills/repo-pr-write/SKILL.md','PR template: `.github/PULL_REQUEST_TEMPLATE/bug.md`')
  const chosen=snapshot(project)
  assert.equal(selectedPrTemplate(chosen,skill(chosen)).content,'Bug')
})

test('Gemini questions prioritize the cited worktree file and frozen answer skill',async t=>{
  const {repo,write,project}=makeSut(t)
  const {workspaceContext}=await import('../src/workspace-context.mjs')
  write('src/list.ts','export const list = 8')
  const goal='Inspect src/list.ts'
  const packet=workspaceContext(repo,project,{snapshotQuestion:true,questionGoal:goal})
  assert.match(packet,/export const list = 8/)
  assert.doesNotMatch(packet,/package\.json/)
  const frozen={digest:'fixture',files:[{path:'.codex/skills/repo-qna/SKILL.md',content:'Answer from evidence'},
    {path:'.codex/skills/unused/SKILL.md',content:'Unrelated skill material'},
    {path:'AGENTS.md',content:'Project rules'}]}
  const prompt=stagePrompt({profile:'question',goal},{skills:{answer:'repo-qna'},providerPolicy:{provider:'gemini'}},frozen,'answer',{},[])
  assert.ok(prompt.indexOf(goal)<prompt.indexOf('Project rules'))
  assert.match(prompt,/Answer from evidence/)
  assert.doesNotMatch(prompt,/Unrelated skill material/)
})

test('question evidence excludes a selected ref instruction and keeps a similarly named file', async t => {
  const { app, repo, write } = makeSut(t)
  const { workspaceContext } = await import('../src/workspace-context.mjs')
  const project = app.projects.save({
    repository: repo, instructionsRoot: repo, instructionsRef: 'main', instructionPaths: ['./AGENTS.md'],
  })
  write('AGENTS.md', 'Checkout-only instructions')
  write('AGENTS.md.example', 'Public example')
  const frozen = snapshot(project)
  assert.equal(frozen.files.find(file => file.path === 'AGENTS.md').content, 'Fixture')

  const packet = workspaceContext(repo, project, {
    snapshotQuestion: true, questionGoal: 'Compare AGENTS.md and AGENTS.md.example',
  })
  assert.deepEqual(JSON.parse(packet.split('\n').at(-1)).files, [
    { path: 'AGENTS.md.example', content: 'Public example' },
  ])
  assert.doesNotMatch(packet, /Checkout-only instructions/)
})

test('planning keeps the source a cited README describes while questions stay on the cited file',async t=>{
  const {repo,write,project}=makeSut(t)
  const {workspaceContext}=await import('../src/workspace-context.mjs')
  write('src/cart.js','export function total(items) { return 0 }')
  const goal='Validate quantity in total() and update README.md'
  write('README.md','# Cart')
  const files=packet=>JSON.parse(packet.split('\n').at(-1)).files.map(file=>file.path)
  const planning=files(workspaceContext(repo,project,{snapshotProposal:true,questionGoal:goal}))
  assert.equal(planning[0],'README.md')
  assert.ok(planning.includes('src/cart.js'))
  assert.deepEqual(files(workspaceContext(repo,project,{snapshotQuestion:true,questionGoal:goal})),['README.md'])
})

test('stage skills resolve from .claude/skills while .codex/skills keeps precedence',async()=>{
  const {skillPath}=await import('../src/skill-paths.mjs')
  const frozen={digest:'fixture',files:[{path:'.claude/skills/repo-qna/SKILL.md',content:'Claude-located answer skill'},
    {path:'.claude/skills/repo-pr-write/SKILL.md',content:'Claude PR skill'},{path:'.codex/skills/repo-pr-write/SKILL.md',content:'Codex PR skill'},
    {path:'AGENTS.md',content:'Project rules'}]}
  assert.equal(skillPath(frozen.files,'repo-qna'),'.claude/skills/repo-qna/SKILL.md')
  assert.equal(skillPath(frozen.files,'repo-pr-write'),'.codex/skills/repo-pr-write/SKILL.md')
  assert.equal(skillPath(frozen.files,'repo-missing'),'.codex/skills/repo-missing/SKILL.md')
  const prompt=stagePrompt({profile:'question',goal:'Where is the limit?'},{skills:{answer:'repo-qna'},providerPolicy:{provider:'claude'}},frozen,'answer',{},[])
  assert.match(prompt,/Claude-located answer skill/)
  assert.doesNotMatch(prompt,/Claude PR skill|Codex PR skill/)
})

test('changed sources without extractable symbols still pair with tests that share their file name',async t=>{
  const {repo,write}=makeSut(t)
  const {namedTestCandidates}=await import('../src/change-evidence.mjs')
  write('src/cart.js','export const MAX = 3')
  write('test/cart.test.js','test("cart")')
  write('tests/CartTest.php','<?php')
  write('test/cartography.test.js','test("other")')
  write('src/cart.spec.ts','spec')
  git(repo,['add','.'])
  const found=namedTestCandidates(repo,['src/cart.js']).map(item=>item.path).sort()
  assert.deepEqual(found,['src/cart.spec.ts','test/cart.test.js','tests/CartTest.php'])
  assert.deepEqual(namedTestCandidates(repo,['test/cart.test.js']),[])
})

test('read-only review workspaceContext preserves 480KB budget with preferDiff, deduplicates omitted, and prioritizes risky files',async t=>{
  const {repo,write,project}=makeSut(t)
  const {workspaceContext}=await import('../src/workspace-context.mjs')
  write('src/a-bulk.spec.ts','// base\n')
  write('src/b-service.ts','export const v = 1\n')
  write('prisma/migrations/001/migration.sql','-- base\n')
  write('docs/openapi/paths/items.yaml','get: {}\n')
  git(repo,['add','.'])
  git(repo,['commit','-m','review base'])
  const baseSha=git(repo,['rev-parse','HEAD'])

  // Create ~160KB total diff (> old buggy 120KB cap, well within 480KB reviewOnly budget)
  write('src/a-bulk.spec.ts',Array.from({length:2200},(_,i)=>`export const specLine${i} = "${'x'.repeat(55)}";`).join('\n')+'\n')
  write('src/b-service.ts','export const v = 2\n')
  write('prisma/migrations/001/migration.sql','ALTER TABLE items ADD COLUMN updated_at TIMESTAMPTZ;\n')
  write('docs/openapi/paths/items.yaml','get:\n  summary: List items\n')

  const paths=['src/a-bulk.spec.ts','src/b-service.ts','prisma/migrations/001/migration.sql','docs/openapi/paths/items.yaml']
  const packet=JSON.parse(workspaceContext(repo,project,{snapshotValidation:true,reviewOnly:true,preferDiff:true,paths,baseSha}).split('\n').at(-1))
  assert.equal(packet.diff.length,4)
  assert.deepEqual(packet.omitted,[])
  // Risk priority ordering: migration -> openapi -> production code -> test
  assert.deepEqual(packet.diff.map(d=>d.path),['prisma/migrations/001/migration.sql','docs/openapi/paths/items.yaml','src/b-service.ts','src/a-bulk.spec.ts'])

  // When mcpRead is enabled, payload stays compact, avoids duplicating omitted paths, and advertises factory_read
  const mcpPacket=JSON.parse(workspaceContext(repo,project,{snapshotValidation:true,reviewOnly:true,preferDiff:true,paths,baseSha,mcpRead:true}).split('\n').at(-1))
  assert.equal(mcpPacket.mcpRead?.server,'factory_read')
  assert.ok(mcpPacket.diff.some(d=>d.path==='prisma/migrations/001/migration.sql'))
  assert.ok(mcpPacket.diff.some(d=>d.path==='docs/openapi/paths/items.yaml'))
  assert.equal(new Set(mcpPacket.omitted).size,mcpPacket.omitted.length)
})

test('review stagePrompt compacts large prior quality coverage while keeping findings and gaps intact',()=>{
  const frozen={digest:'fixture',files:[
    {path:'AGENTS.md',content:'Project rules'},
    {path:'.codex/skills/repo-code-review/SKILL.md',content:'Code review'},
  ]}
  const coverage=Array.from({length:20},(_,i)=>({
    path:`src/file-${i}.ts`,
    behavior:`Detailed behavior explanation ${i} `.repeat(10),
    evidence:[`src/file-${i}.ts:1-20`],
    gaps:i===5?['Missing integration test']:[],
  }))
  const task={
    profile:'code-review',stage:'review',title:'PR review',goal:'Review PR',baseline:'base1',
    results:[{stage:'quality',baseline:'base1',result:{
      summary:'Quality summary',
      findings:[{rootCauseKey:'k1',title:'Bug',priority:'high',disposition:'must_fix_in_scope',severity:'required'}],
      questions:['Any question?'],
      validationGaps:['CI not run'],
      reviewAssessment:{reviewedBaseline:'base1',verdict:'blocked',objectiveGate:'pass',remainingChecks:[],gates:[],coverage,priorFindings:[]},
    }}],
  }
  const prompt=stagePrompt(task,{skills:{review:'repo-code-review'},providerPolicy:{provider:'gemini'}},frozen,'review',{},[])
  assert.doesNotMatch(prompt,/Detailed behavior explanation 0/)
  assert.match(prompt,/Missing integration test/)
  assert.match(prompt,/Quality summary/)
})
