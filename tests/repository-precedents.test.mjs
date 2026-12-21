import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { git } from '../src/files.mjs'
import { stagePrompt, feedbackResultSchema, resultSchema } from '../src/model.mjs'
import { collectRepositoryPrecedents, rankRepositoryPrecedents, collectFeedbackPrecedents, feedbackEvidence } from '../src/repository-precedents.mjs'
import { makeSut } from './parity-fixture.mjs'
import { validateFeedbackAssessment } from '../src/stage-contract.mjs'
import { selectedFeedback } from '../src/pull-feedback.mjs'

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

test('feedback search finds an operation and its consumer without an inline location', t => {
  const {task}=makeSut(t)
  const create=(path,content)=>{
    mkdirSync(dirname(join(task.cwd,path)),{recursive:true})
    writeFileSync(join(task.cwd,path),content)
  }
  create('src/other.js','export function resolveValue() {\n  return 0\n}')
  create('src/filtered.js','resolveValue()\n'+'ghp_'+'x'.repeat(20))
  create('src/binary.js','resolveValue()\0')
  create('docs/hidden.md','resolveValue()')
  create('src/use.js','const value = resolveValue()')
  create('contracts/output.yaml','resolveValue: integer')
  create('src/changed.js','resolveValue()')
  create('private/data.js','resolveValue()')
  create('skills/example.js','resolveValue()')
  create('src/large.js','resolveValue()'+' '.repeat(65536))
  create('docs/instructions.md','resolveValue()')
  git(task.cwd,['add','.'])
  git(task.cwd,['commit','-qm','Synthetic operation fixtures'])
  task.baseSha=git(task.cwd,['rev-parse','HEAD'])
  task.project.instructionPaths.push('docs/instructions.md','./docs/hidden.md')
  task.source={items:[{reviews:[{kind:'comment',body:'What should resolveValue return?'}]}]}
  create('src/changed.js','resolveValue(1)')
  const search=collectFeedbackPrecedents(task)
  assert.equal(search.status,'candidates')
  assert.equal(search.truncated,true)
  assert.ok(search.files<=64 && search.bytes<=524288 && search.references.length<=48)
  assert.deepEqual(search.references.map(item=>item.path).sort(),['contracts/output.yaml','src/other.js','src/use.js'])
  assert.ok(search.references.some(item=>item.kind==='contract'))
  assert.ok(search.references.some(item=>item.kind==='operation'))
  assert.equal(search.excerpts,undefined)
  const packet=collectFeedbackPrecedents(task,{includeExcerpts:true})
  assert.deepEqual(packet.references,search.references)
  assert.deepEqual(packet.omittedRefs,[])
  assert.ok(Buffer.byteLength(JSON.stringify(packet.excerpts))<=24576)
  const peer=packet.excerpts.find(item=>item.ref==='src/other.js:1')
  assert.equal(peer.startLine,1)
  assert.equal(peer.blob,search.references.find(item=>item.ref===peer.ref).blob)
  assert.match(peer.content,/return 0/)
  assert.match(packet.excerpts.find(item=>item.ref==='contracts/output.yaml:1').content,/integer/)
  assert.doesNotMatch(JSON.stringify(packet),/filtered\.js|binary\.js|hidden\.md|changed\.js|private\/|skills\/|instructions\.md/)
  const assessments=[{support:[peer.ref],contrary:[]}]
  const evidence=feedbackEvidence(task,packet,assessments,[])
  assert.deepEqual(evidence,feedbackEvidence(task,search,assessments,[]))
  assert.doesNotMatch(JSON.stringify(evidence),/return 0|excerpts|startLine/)
  assert.throws(()=>feedbackEvidence(task,search,[{support:['src/other.js:1'],contrary:[]}],['src/other.js']),/unchanged/)
  task.source.items[0].reviews[0].body='unknownOperation'
  assert.equal(collectFeedbackPrecedents(task).status,'not_found')
  task.feedbackBase='HEAD'
  assert.equal(collectFeedbackPrecedents(task).status,'unavailable')
})

test('tool-less excerpts prioritize approved references within the aggregate source limit',t=>{
  const {task}=makeSut(t)
  for(let index=0;index<16;index++){
    const path='peer'+String(index).padStart(2,'0')+'.js'
    writeFileSync(join(task.cwd,path),'export function resolveValue() { return 0 }\n'+('// '+'x'.repeat(850)+'\n').repeat(4))
  }
  git(task.cwd,['add','.'])
  git(task.cwd,['commit','-qm','Synthetic excerpt limits'])
  task.baseSha=git(task.cwd,['rev-parse','HEAD'])
  task.source={items:[{reviews:[{id:1,kind:'comment',body:'Cover resolveValue'}]}]}
  const first=collectFeedbackPrecedents(task,{includeExcerpts:true})
  assert.ok(first.omittedRefs.length>0)
  assert.equal(first.truncated,true)
  assert.ok(Buffer.byteLength(JSON.stringify(first.excerpts))<=24576)
  assert.ok(first.excerpts.every(item=>Buffer.byteLength(JSON.stringify(item))<=4096))
  const ref=first.omittedRefs.at(-1)
  assert.ok(!first.references.some(item=>item.ref===ref))
  const row={id:'1',kind:'comment',intent:'coverage',applicability:'applicable',observed:'zero',intended:'zero',
    impact:'preserve',coverage:'Check empty input',support:[ref],contrary:[],explanation:'The peer returns zero.',matchesPlan:true}
  const output={feedbackAssessment:[row],questions:[],proposals:[]}
  assert.throws(()=>validateFeedbackAssessment(task,output,first),/verified/)
  task.plan={feedback:{assessments:[row],evidence:{references:[{ref}]}}}
  const prioritized=collectFeedbackPrecedents(task,{includeExcerpts:true})
  assert.equal(prioritized.excerpts[0].ref,ref)
  assert.match(prioritized.excerpts[0].content,/return 0/)
  assert.equal(validateFeedbackAssessment(task,output,prioritized),output.feedbackAssessment)
  for(const change of [{blob:'0'.repeat(40)},{content:''},{startLine:2}]){
    const changed=structuredClone(prioritized)
    Object.assign(changed.excerpts[0],change)
    assert.throws(()=>validateFeedbackAssessment(task,output,changed),/verified/)
  }
  const unavailable={status:'unavailable',references:[],excerpts:[]}
  assert.throws(()=>validateFeedbackAssessment(task,output,unavailable),/verified/)
})

test('feedback assessment distinguishes coverage, behavior, mixed and undecided requests',()=>{
  const item={provider:'github',kind:'pull',url:'https://example.invalid/pull/1',pull:{state:'open',head:{sha:'a'.repeat(40)}},
    reviews:[{id:1,kind:'comment',body:'Cover the empty case'},{id:2,kind:'inline',replyTo:1,body:'Should this return zero?',resolved:false,outdated:false},
      {id:3,kind:'review',body:'Cover this and decide whether zero is valid'}]}
  const selection={url:item.url,headSha:item.pull.head.sha,ids:['1','2','3']}
  const source=selectedFeedback({items:[item]},selection)
  assert.throws(()=>selectedFeedback({items:[item]},{...selection,ids:['1','1']}),/Select feedback/)
  const task={stage:'plan',source,profile:'feature',results:[]}
  const search={status:'candidates',references:[{ref:'src/peer.js:1'},{ref:'contracts/value.yaml:2'}]}
  const rows=item.reviews.map((row,index)=>({id:String(row.id),kind:row.kind,intent:['coverage','behavior','mixed'][index],
    applicability:'applicable',observed:'zero',intended:index?'empty':'zero',impact:index?'change':'preserve',coverage:'Check empty input',
    support:['src/peer.js:1'],contrary:[],explanation:'The peer accepts the same input.',matchesPlan:true}))
  const assess=(feedbackAssessment,questions=[],evidence=search)=>validateFeedbackAssessment(task,{feedbackAssessment,questions,proposals:[]},evidence)
  assert.equal(assess(rows),rows)
  assert.throws(()=>assess([rows[0],rows[0],rows[2]]),/exactly once/)
  assert.throws(()=>assess([{...rows[0],impact:'change'},...rows.slice(1)]),/Coverage/)
  assert.throws(()=>assess([...rows.slice(0,2),{...rows[2],coverage:''}]),/coverage/)
  assert.throws(()=>assess(rows.map(row=>({...row,support:['missing.js:1']}))),/verified/)
  for(const change of [{intent:'ambiguous'},{impact:'unresolved'},{applicability:'conflicting'},
    {applicability:'clarification'},{contrary:['contracts/value.yaml:2']},{support:[]}]){
    const pending=[{...rows[0],...change},...rows.slice(1)]
    assert.throws(()=>assess(pending),/blocking question/)
    assert.equal(assess(pending,['Which result is intended?']),pending)
  }
  const missing=rows.map(row=>({...row,support:[],impact:'unresolved'}))
  assert.throws(()=>assess(missing,[],{status:'not_found',references:[]}),/blocking question/)
  assert.equal(resultSchema.properties.feedbackAssessment,undefined)
  assert.ok(feedbackResultSchema().required.includes('feedbackAssessment'))
  const prompt=stagePrompt({...task,feedbackSearch:search},{},{files:[]},'plan',{},[])
  assert.match(prompt,/mixed retains both/)
  assert.match(prompt,/exact inspected ref/)
  assert.match(prompt,/externalArtifacts=\[\]/)
  assert.doesNotMatch(prompt,/classify artifacts whose initial generation/)
  const inline=stagePrompt({...task,feedbackSearch:{...search,excerpts:[],omittedRefs:[]}},{provider:'openai-compatible'},{files:[]},'plan',{},[])
  assert.match(inline,/Omitted references are not evidence/)
  for(const intent of ['coverage','behavior','mixed']){
    const approved={...rows[0],intent}
    const current={...task,stage:'execute',source:{items:[{reviews:[item.reviews[0]]}]},plan:{feedback:{assessments:[approved]}}}
    const output={feedbackAssessment:[{...approved,observed:'different'}],proposals:[],questions:[]}
    assert.throws(()=>validateFeedbackAssessment(current,output,search),/blocking question/)
    output.questions=['Which result is intended?']
    assert.equal(validateFeedbackAssessment(current,output,search),output.feedbackAssessment)
    output.proposals=[{changes:[{path:'fixture.js',content:'different'}]}]
    assert.throws(()=>validateFeedbackAssessment(current,output,search),/blocking question/)
  }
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
