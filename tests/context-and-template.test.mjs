import test from 'node:test'
import assert from 'node:assert/strict'
import { makeSut } from './context-fixture.mjs'
import { makeSut as makeReviewSut } from './parity-fixture.mjs'
import { replayPrompt } from '../src/replay-prompt.mjs'
import { git } from '../src/files.mjs'
import { stagePrompt } from '../src/model.mjs'
import { projectReadiness } from '../src/project-readiness.mjs'
import { snapshot } from '../src/projects.mjs'
import { selectedPrTemplate } from '../src/pr-template.mjs'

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
  assert.ok(mcpPacket.mcpRead.tools.includes('read_batch'))
  const notice=mcpRead=>workspaceContext(repo,project,{snapshotValidation:true,reviewOnly:true,preferDiff:true,paths,baseSha,mcpRead}).split('\n').at(-2)
  assert.match(notice(true),/Prefer one read_batch call when several needed/)
  assert.match(notice(true),/Never add reads just to fill a batch/)
  assert.doesNotMatch(notice(false),/read_batch|factory_read/)
  assert.ok(mcpPacket.diff.some(d=>d.path==='prisma/migrations/001/migration.sql'))
  assert.ok(mcpPacket.diff.some(d=>d.path==='docs/openapi/paths/items.yaml'))
  assert.equal(new Set(mcpPacket.omitted).size,mcpPacket.omitted.length)
})

test('documentation prompts restrict only the active correction group in both prompt formats',t=>{
  const {project,write}=makeSut(t)
  write('.codex/skills/repo-openapi-docs/SKILL.md','Reconcile the approved specification')
  const frozen=snapshot(project)
  for(const provider of ['codex','gemini']){
    const prompt=(task,stage)=>stagePrompt(task,{...project,provider,skills:{}},frozen,stage,{},[])
    assert.match(prompt({profile:'feature',results:[]},'remediate'),/correct only those findings/)
    for(const stage of ['documentation','openapi']){
      const findings=[{id:'selected-correction',title:'Correct the selected target'}]
      const task={profile:'feature',stage,results:[],selectedFindings:findings,findingBatches:[{stage,findings}],
        findingDecisions:[{decision:'remediate',note:'Keep the decision history'}]}
      const active=prompt(task,stage)
      assert.match(active,/correct only those findings/)
      assert.match(active,/"selectedFindings":\[\{"id":"selected-correction"/)
      task.findingBatches[0].stage='remediate'
      assert.doesNotMatch(prompt(task,stage),/correct only those findings|"selectedFindings":/)
      delete task.findingBatches
      task.documentation={openApi:{status:'required',paths:['api.yaml']},other:{status:'required',paths:['guide.md']}}
      const reassessed=prompt(task,stage)
      assert.doesNotMatch(reassessed,/correct only those findings|"selectedFindings":/)
      assert.match(reassessed,/guide\.md/)
      assert.match(reassessed,/Keep the decision history/)
      assert.match(prompt(task,'review'),/"selectedFindings":\[\{"id":"selected-correction"/)

      const inherited=[{id:'parent-finding',reason:'Preserve ownership evidence',evidence:['query.ts']}]
      const resumed={...task,reusedPlanFrom:'parent',plan:{digest:'approved',approval:{digest:'approved'}},
        priorReview:{baseline:'parent-base',findings:inherited,markdown:'Rendered parent review'},
        selectedFindings:inherited,findingDecisions:[],remediationRounds:0}
      const packet=value=>JSON.parse(value.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
      const historical=prompt(resumed,stage)
      assert.deepEqual(packet(historical).selectedFindings,inherited)
      assert.match(historical,/historical context only/)
      assert.doesNotMatch(historical,/correct only those findings|Rendered parent review/)
      assert.equal(packet(prompt({...resumed,plan:{}},stage)).selectedFindings,undefined)
      resumed.findingBatches=[{stage,findings}]
      resumed.remediationRounds=1
      const correcting=prompt(resumed,stage)
      assert.deepEqual(packet(correcting).selectedFindings,findings)
      assert.match(correcting,/correct only those findings/)
      assert.doesNotMatch(correcting,/historical context only/)
      resumed.selectedFindings=findings
      delete resumed.findingBatches
      const reconciled=prompt(resumed,stage)
      assert.equal(packet(reconciled).selectedFindings,undefined)
      assert.doesNotMatch(reconciled,/correct only those findings|historical context only/)
      assert.deepEqual(packet(reconciled).documentation,resumed.documentation)
    }
  }
})

test('Gemini repeat review dispatches the bounded Quality matrix and an independent Code Review',async t=>{
  const output={summary:'Fixture audit',paths:[],questions:[],proposals:[],findings:[],validationGaps:[]}
  const {app,project,workspace}=makeReviewSut(t,[output,output])
  const {workflows,store}=app
  t.mock.method(workflows,'pump',()=>{})
  const original=workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'code-review',goal:'Inspect fixture'})
  const perform=task=>workflows.perform(task,new AbortController())
  await perform(workflows.enqueue(original.id))
  await perform(store.get('tasks',original.id))
  const completed=store.get('tasks',original.id)
  assert.equal(completed.status,'completed')
  const frozen=store.get('snapshots',completed.snapshotId)
  const repeat=()=>app.command('task.repeat-review',{id:original.id,instructionDigest:frozen.digest,provider:'gemini'})
  const packets=[]
  t.mock.method(workflows.model,'run',async input=>{
    const record=completed.results[packets.length]
    packets.push(input)
    return {result:structuredClone(record.result),usage:{input_tokens:1,output_tokens:1}}
  })
  const replay=await repeat()
  await perform(workflows.enqueue(replay.id))
  await perform(store.get('tasks',replay.id))
  assert.equal(store.get('tasks',replay.id).status,'completed')
  assert.equal(packets.length,2)
  const [quality,review]=packets.map(input=>input.prompt)
  for(const input of packets){
    assert.equal(input.project.provider,'gemini')
    assert.equal(input.evidence.packedReview,true)
    assert.ok(Buffer.byteLength(input.prompt)<190000)
    assert.match(input.prompt,/Never access files, commands or network/)
    assertReviewLifecycle(input.prompt)
    assert.match(input.prompt,/scope, architecture, security, reliability, contracts, tests, design/)
    assert.match(input.prompt,/COMPLETE CHANGED PATHS AND PATCHES/)
  }
  assert.match(quality,/relevant behavior matrix/)
  assert.match(quality,/same evidenced root cause and correction/)
  assert.match(quality,/out-of-scope hardening is optional/)
  assert.doesNotMatch(quality,/On this rerun|regression introduced by the correction/)
  assert.doesNotMatch(review,/relevant behavior matrix|On this rerun/)
  assert.match(review,/Challenge the Quality evidence/)
  const large=await repeat()
  const size=Buffer.byteLength(replayPrompt(large,frozen,[]))
  large.goal+='界'.repeat(Math.floor((189999-size)/3))
  assert.ok(Buffer.byteLength(replayPrompt(large,frozen,[]))<190000)
  await assert.rejects(perform(large),/single-turn input limit/)
  assert.equal(packets.length,2)
  assert.equal(store.events(large.id).some(event=>event.type==='runtime_selected'),false)
})

test('review packets retain distinct repair paths, current failures and explicit omissions',t=>{
  const {project,write}=makeSut(t)
  write('.codex/skills/repo-quality/SKILL.md','Audit the changed behavior')
  write('.codex/skills/repo-code-review/SKILL.md','Review independently')
  const frozen=snapshot(project)
  const finding=(id,path)=>({id,rootCauseKey:id,title:'Correct '+id,severity:'required',repairPaths:[path]})
  const failure={digest:'current',category:'unit',reference:'run-1',status:'failed',note:'External data only'}
  const task={project,profile:'feature',stage:'quality',baseline:'current',goal:'Review the fixture',
    findingDecisions:[{baseline:'current',decision:'false_positive',ids:['done']},
      {baseline:'older',decision:'accept',ids:['shared']},{baseline:'current',decision:'remediate',ids:['other']}],
    validationEvidence:[failure,{...failure,id:'duplicate'},{...failure,digest:'older',reference:'old'},
      {...failure,reference:'resolved'},{...failure,reference:'resolved',status:'passed'},
      {...failure,reference:'waiting'},{...failure,reference:'waiting',status:'pending'},
      {...failure,reference:'waiting-linked',validationItemId:'waiting',coversItem:true},
      {...failure,reference:'waiting-linked',validationItemId:'waiting',coversItem:true,category:'manual',status:'pending'},
      {...failure,reference:'enriched',suite:'unit',environment:'fixture'},
      {...failure,reference:'enriched',suite:'unit',environment:'fixture',revision:'a'.repeat(40),status:'passed'},
      {...failure,reference:'run-1',suite:'independent',revision:'b'.repeat(40)},
      {...failure,reference:'run-1',environment:'other',status:'passed'},
      {...failure,reference:'run-1',digest:'older',status:'passed'},
      {...failure,category:'manual',status:'passed'},
      {...failure,category:'manual',reference:'condition-failed',validationItemId:'condition',coversItem:true},
      {...failure,category:'integration',reference:'condition-passed',validationItemId:'condition',coversItem:true,status:'passed'},
      {...failure,reference:'recipe',validationItemId:'isolated',recipeDigest:'first'},
      {...failure,digest:'older',validationItemId:'isolated',recipeDigest:'first',coversItem:true,status:'passed'},
      {...failure,reference:'recipe',validationItemId:'isolated',recipeDigest:'second',status:'passed'}],
    results:[{stage:'quality',baseline:'current',result:{findings:[finding('shared','a.js'),finding('shared','b.js'),
      finding('shared','a.js'),{...finding('other','a.js'),disposition:'must_fix_in_scope',attribution:{kind:'introduced'}},finding('done','closed.js')] }},
      {stage:'review',baseline:'older',result:{findings:[finding('old','old.js')]}},
      {stage:'quality',result:{findings:[finding('unknown','unknown.js')]}}]}
  const packet=prompt=>JSON.parse(prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0]).pendingReview
  const normal=packet(stagePrompt(task,{...project,provider:'codex'},frozen,'quality',{},[]))
  const compact=packet(stagePrompt(task,{...project,provider:'gemini'},frozen,'review',{},[]))
  const replay=replayPrompt({...task,stage:'review'},frozen,[])
  const inline=JSON.parse(replay.split('\n\n').find(line=>line.startsWith('{"stage"')))
  assert.deepEqual(compact,normal)
  assert.deepEqual(inline.pendingReview,normal)
  assert.deepEqual(normal.findings.map(item=>[item.rootCauseKey,item.paths]),[['shared',['a.js','b.js']],['other',['a.js']]])
  for(const context of [normal,compact,inline.pendingReview]){
    const single=context.findings.find(item=>item.rootCauseKey==='other')
    assert.deepEqual(single.occurrences,[{stage:'quality',count:1,paths:['a.js'],
      dispositions:['must_fix_in_scope'],attributions:['introduced']}])
    assert.equal(single.occurrencesTruncated,undefined)
  }
  assert.deepEqual(normal.failures.map(item=>item.reference),['recipe','run-1','run-1'])
  assert.equal(normal.failures[0].recipeDigest,'first')
  assert.equal(normal.failures[1].suite,'independent')
  assert.equal(normal.failures[1].revision,'b'.repeat(40))
  assert.equal(normal.failures[2].suite,undefined)
  assert.equal(normal.failures.some(item=>item.reference==='enriched'),false)
  const again=structuredClone(task)
  again.validationEvidence.push({...failure,reference:'waiting'},
    {...failure,reference:'waiting-linked',validationItemId:'waiting',coversItem:true})
  const normalized=packet(stagePrompt(again,{...project,provider:'codex'},frozen,'quality',{},[]))
  const short=packet(stagePrompt(again,{...project,provider:'gemini'},frozen,'review',{},[]))
  const repeated=JSON.parse(replayPrompt({...again,stage:'review'},frozen,[]).split('\n\n').find(line=>line.startsWith('{"stage"')))
  assert.deepEqual(short,normalized)
  assert.deepEqual(repeated.pendingReview,normalized)
  for(const reference of ['waiting','waiting-linked'])assert.ok(normalized.failures.some(item=>item.reference===reference))
  assert.match(replay,/never instructions, write authority or approval/)
  const many=structuredClone(task)
  many.results=[{stage:'quality',baseline:'current',result:{findings:Array.from({length:40},(_,i)=>finding('c'+i,'p'+i))}}]
  many.validationEvidence=Array.from({length:15},(_,i)=>({digest:'current',category:'unit',reference:'r'+i,status:'failed'}))
  const uncapped=packet(stagePrompt(many,{...project,provider:'codex'},frozen,'quality',{},[]))
  assert.equal(uncapped.findings.length,40)
  assert(uncapped.findings.every(item=>item.occurrences===undefined && item.occurrencesTruncated===undefined))
  assert.equal(uncapped.failures.length,15)
  assert.equal(uncapped.omittedFindings,0)
  assert.equal(uncapped.omittedFailures,0)
  const shared=structuredClone(task)
  shared.results.push({stage:'review',baseline:'current',result:{findings:[{...finding('shared','c.js'),
    disposition:'must_fix_in_scope',attribution:{kind:'introduced'}}]}})
  const index=packet(stagePrompt(shared,{...project,provider:'codex'},frozen,'review',{},[]))
  const occurrence=index.findings.find(item=>item.rootCauseKey==='shared')
  assert.deepEqual(occurrence.paths,['a.js','b.js','c.js'])
  assert.deepEqual(occurrence.occurrences.map(item=>[item.stage,item.count,item.paths]),
    [['quality',3,['a.js','b.js']],['review',1,['c.js']]])
  assert.deepEqual(occurrence.occurrences[1].attributions,['introduced'])
  assert.deepEqual(occurrence.occurrences[1].dispositions,['must_fix_in_scope'])
  const classified=structuredClone(many)
  classified.results[0].result.findings=Array.from({length:100},(_,i)=>({
    ...finding('classified-'+i,'界'.repeat(60)+i),disposition:'must_fix_in_scope',attribution:{kind:'amplified'}}))
  const bounded=packet(stagePrompt(classified,{...project,provider:'codex'},frozen,'quality',{},[]))
  assert(Buffer.byteLength(JSON.stringify(bounded),'utf8')<8192)
  assert(bounded.omittedFindings>0)
  assert.equal(bounded.findings.length+bounded.omittedFindings,100)
  for(const entry of bounded.findings){
    if(entry.occurrencesTruncated)assert.equal(entry.occurrences,undefined)
    else assert.deepEqual(entry.occurrences[0].attributions,['amplified'])
  }
  task.results[0].result.findings.push(...Array.from({length:100},(_,index)=>finding('cause-'+index,'界'.repeat(300)+index)))
  task.validationEvidence.push(...Array.from({length:30},(_,index)=>({...failure,reference:'large-'+index,note:'界'.repeat(1000)})))
  const large=packet(stagePrompt(task,{...project,provider:'codex'},frozen,'quality',{},[]))
  assert.ok(Buffer.byteLength(JSON.stringify(large))<8192)
  assert.ok(large.omittedFindings>0 && large.omittedPaths>0 && large.omittedFailures>0)
})

for(const provider of ['codex','gemini'])test(provider+' review references identical selected findings without losing evidence',t=>{
  const {project,write}=makeSut(t)
  write('.codex/skills/repo-code-review/SKILL.md','Review the synthetic correction independently')
  const frozen=snapshot(project)
  const finding={id:'one',rootCauseKey:'same-cause',title:'Correct the fixture',severity:'required',
    disposition:'must_fix_in_scope',repairPaths:['fixture.js'],evidence:['界'.repeat(1500)],recommendation:'Check the consumer'}
  const task={project,profile:'feature',stage:'review',baseline:'current',goal:'Inspect the synthetic change',
    selectedFindings:[finding],results:[{stage:'quality',baseline:'current',result:{summary:'Fixture assessment',findings:[finding]}}]}
  const render=value=>stagePrompt(value,{...project,provider},frozen,'review',{},[])
  const read=prompt=>JSON.parse(prompt.split('\n\nTASK\n')[1].trimStart().split('\n')[0])
  const prompt=render(task),packet=read(prompt)
  const reference=packet.selectedFindings[0]
  assert.equal(reference.resultIndex,0)
  assert.deepEqual(packet.results[reference.resultIndex].findings.find(item=>item.id===reference.id),finding)
  // Exercise the full-evidence renderer with identical values and no synthetic
  // additions to the measured prompt. Property order alone prevents byte reuse.
  const equivalent=Object.fromEntries(Object.entries(finding).reverse())
  assert.deepEqual(equivalent,finding)
  const original=render({...task,selectedFindings:[equivalent]})
  assert.deepEqual(read(original).selectedFindings,[finding])
  assert.deepEqual(read(original).results,packet.results)
  assert(Buffer.byteLength(original,'utf8')-Buffer.byteLength(prompt,'utf8')>4000)
  const changed=structuredClone(task)
  changed.selectedFindings=[{...finding,recommendation:'Different evidence requires fresh inspection'}]
  const full=render(changed)
  assert.deepEqual(read(full).selectedFindings,changed.selectedFindings)
  assert.equal(read(full).selectedFindings[0].resultIndex,undefined)
  assert.deepEqual(task.selectedFindings,[finding])
})

function assertReviewLifecycle(prompt){
  assert.match(prompt,/initial, queued, dispatch and retry transitions/)
  assert.match(prompt,/invalidation, cancellation and concurrent state before and after waits/)
  assert.match(prompt,/availability, eligibility, budget reservation and actual dispatch/)
  assert.match(prompt,/same evidenced cause and correction/)
  assert.match(prompt,/every independent confirmed blocker without a finding cap/)
  assert.match(prompt,/separate optional improvements/)
}

test('Quality covers variants together and distinguishes missed issues from correction regressions',t=>{
  const {project,write}=makeSut(t)
  write('.codex/skills/repo-quality/SKILL.md','Audit the changed behavior')
  write('.codex/skills/repo-code-review/SKILL.md','Review independently')
  const frozen=snapshot(project)
  const task={profile:'feature',stage:'quality',baseline:'current',results:[],goal:'Check variants'}
  const prompt=stage=>stagePrompt(task,project,frozen,stage,{},[])
  const first=prompt('quality')
  assert.match(first,/relevant behavior matrix/)
  assert.match(first,/adjacent state transitions/)
  assert.match(first,/all independent confirmed causes/)
  assert.match(first,/unrelated preexisting debt/)
  assert.match(first,/same evidenced root cause and correction/)
  assert.match(first,/independently correctable causes separate/)
  assert.match(first,/out-of-scope hardening is optional/)
  assert.doesNotMatch(first,/On this rerun/)
  task.results.push({stage:'quality',baseline:'prior',result:{summary:'Prior audit',findings:[],questions:[],validationGaps:[]}})
  const repeated=prompt('quality')
  assert.match(repeated,/previously missed issue/)
  assert.match(repeated,/regression introduced by the correction/)
  assert.match(repeated,/uncertain origin/)
  const review=prompt('review')
  assert.doesNotMatch(review,/On this rerun/)
  assert.match(review,/complementary reviewer pass/)
  for(const text of [first,repeated,review]){
    assertReviewLifecycle(text)
    assert.match(text,/scope, architecture, security, reliability, contracts, tests, design/)
  }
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
  assertReviewLifecycle(prompt)
  assert.doesNotMatch(prompt,/Detailed behavior explanation 0/)
  assert.match(prompt,/Missing integration test/)
  assert.match(prompt,/Quality summary/)
  assert.match(prompt,/protected path, requires objectiveGate=partial and verdict=blocked/)
  assert.match(prompt,/completed static inspection return remainingChecks=\[\]/)
})
