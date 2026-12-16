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
import {digest,git} from '../src/files.mjs'
import { snapshot } from '../src/projects.mjs'
import {coverage,executeReview} from '../factory/review.mjs'
import {installFixtureCli} from './native-cli-fixture.mjs'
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

test('Factory reviews freeze distinct routed models and effort before authorization',async t=>{
  const {app,root,base,head}=makeSut(t)
  const project=await app.command('project.save',{name:'Synthetic',repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md']})
  const choices={mode:'mixed',defaultProvider:'gemini',defaultModel:'fixture-main',providers:['gemini','claude'],stages:{
    quality:{provider:'claude',model:'fixture-audit',reasoning:'high'},
    review:{provider:'gemini',model:'fixture-review',reasoning:'medium'},
  }}
  const route=await app.command('factory.routing.preview',choices)
  await app.command('factory.routing.apply',{digest:route.digest})
  const preview=await app.command('factory.preview',{projectId:project.id,base,head})
  assert.deepEqual(preview.packet.stages.map(({provider,model,reasoning,appliedReasoning})=>[provider,model,reasoning,appliedReasoning]),[
    ['claude','fixture-audit','high','high'],['gemini','fixture-review','medium','medium'],
  ])
  const primary=await app.command('factory.preview',{projectId:project.id,base,head,quality:'gemini'})
  assert.equal(primary.packet.stages[0].provider,'gemini')
  assert.equal(primary.packet.stages[0].model,'fixture-main')
  assert.equal(primary.packet.stages[0].appliedReasoning,'medium')
  assert.equal(primary.packet.stages[1].model,'fixture-review')
  await app.command('factory.provider',{provider:'codex'})
  const frozen=await app.command('factory.inspect',{id:preview.id})
  assert.deepEqual(frozen.packet.stages,preview.packet.stages)
  const next=await app.command('factory.preview',{projectId:project.id,base,head})
  assert.notEqual(next.digest,preview.digest)
  await assert.rejects(app.command('factory.start',{id:next.id,digest:preview.digest,authorize:true}))
  assert.equal((await app.command('factory.inspect',{id:next.id})).status,'preview')
})

test('Gemini reviews dispatch only the effort frozen in the authorized packet',async t=>{
  const {app,root}=makeSut(t)
  const calls=installFixtureCli(t,'gemini',root)
  const report={files:[{path:'limit.js',verdict:'no_finding',excerpt:'count <= 3',reason:'The boundary is included.'}]}
  writeFileSync(join(root,'reply.json'),JSON.stringify(report))
  const packet={
    rules:[{path:'fixture.md',content:'CHECKOUT EVIDENCE'}],
    changes:[{path:'limit.js',diff:'count <= 3'}],
    stages:[
      {stage:'quality',provider:'gemini',model:null,reasoning:'high',appliedReasoning:null},
      {stage:'review',provider:'gemini',model:null,reasoning:'max',appliedReasoning:'max'},
    ],
  }
  const record={id:'frozen-effort',packet,digest:digest(packet),status:'running',results:[]}
  await executeReview(app.store,record,new AbortController().signal)
  assert.equal(record.status,'awaiting_human_review')
  assert.equal(digest(record.packet),record.digest)
  const args=readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(row=>row.includes('--json-schema'))
  assert.equal(args.length,2)
  assert.equal(args[0].includes('--effort'),false)
  assert.equal(args[1][args[1].indexOf('--effort')+1],'max')
  assert.ok(args.every(row=>!row.includes('--model')))
  assert.deepEqual(record.results.map(row=>row.appliedReasoning),[null,'max'])
})

test('compatible reviews require a bound endpoint before any dispatch and retain model receipts',async t=>{
  const {app,root,base,head}=makeSut(t)
  for(const key of ['ENGINEER_FACTORY_OPENAI_BASE_URL','ENGINEER_FACTORY_OPENAI_MODEL','ENGINEER_FACTORY_OPENAI_API_KEY']){
    const previous=process.env[key]
    delete process.env[key]
    t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous})
  }
  const requests=[]
  let duringProbe
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    requests.push({url,redirect:options.redirect,body:options.body?JSON.parse(options.body):null})
    if(options.method==='GET'){
      if(duringProbe)await duringProbe()
      return Response.json({data:[]})
    }
    const report={files:[{path:'limit.js',verdict:'no_finding',excerpt:'count <= 3',reason:'The boundary is included.'}]}
    return Response.json({model:'fixture-reported',choices:[{message:{content:JSON.stringify(report)}}]})
  })
  const project=await app.command('project.save',{repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md'],stageModels:{review:{model:'organization/review:tag'}}})
  const configure=port=>app.command('factory.openai-compatible',{baseUrl:`http://127.0.0.1:${port}/v1`,model:'organization/base:tag'})
  const preview=()=>app.command('factory.preview',{projectId:project.id,base,head,quality:'openai-compatible',review:'openai-compatible'})
  const start=async record=>{
    await app.command('factory.start',{id:record.id,digest:record.digest,authorize:true})
    for(let attempt=0;attempt<100&&!app.isIdle();attempt++)await new Promise(resolve=>setImmediate(resolve))
    assert.equal(app.isIdle(),true)
    return app.command('factory.inspect',{id:record.id})
  }
  await configure(11434)
  const legacy=await preview()
  const stored=app.store.get('factory-reviews',legacy.id)
  stored.packet.stages=stored.packet.stages.map(({stage,provider})=>({stage,provider}))
  stored.digest=digest(stored.packet)
  app.store.put('factory-reviews',stored)
  const old=await start(stored)
  assert.equal(old.status,'blocked')
  assert.equal(old.reason,'endpoint_preview_required')
  assert.deepEqual(old.packet,stored.packet)
  assert.deepEqual(old.results,[])
  const changed=await preview()
  await configure(11435)
  assert.equal((await start(changed)).reason,'endpoint_changed_or_unconfigured')
  assert.deepEqual(requests,[])
  const pending=await preview()
  duringProbe=()=>configure(11436)
  const blocked=await start(pending)
  duringProbe=null
  assert.equal(blocked.status,'blocked')
  assert.equal(blocked.reason,'endpoint_changed_or_unconfigured')
  assert.equal(blocked.digest,pending.digest)
  assert.deepEqual(blocked.results,[])
  assert.deepEqual(requests,[{url:'http://127.0.0.1:11435/v1/models',redirect:'error',body:null}])
  await assert.rejects(app.command('factory.start',{id:pending.id,digest:pending.digest,authorize:true}))
  await configure(11435)
  const current=await preview()
  const reviewed=await start(current)
  assert.equal(reviewed.status,'awaiting_human_review')
  assert.ok(requests.every(item=>item.redirect==='error'))
  const posts=requests.filter(item=>item.body)
  assert.deepEqual(posts.map(item=>item.url),Array(2).fill('http://127.0.0.1:11435/v1/chat/completions'))
  assert.deepEqual(posts.map(item=>item.body.model),['organization/base:tag','organization/review:tag'])
  assert.deepEqual(reviewed.results.map(item=>[item.requestedModel,item.reportedModel,item.covered]),[
    ['organization/base:tag','fixture-reported',true],['organization/review:tag','fixture-reported',true],
  ])
  assert.equal(reviewed.digest,current.digest)
})

import {StaticPreviews} from '../factory/previews.mjs'
import {mkdirSync,symlinkSync} from 'node:fs'
import {diskPreview} from '../factory/operations.mjs'
import {templateRevision} from '../factory/templates.mjs'
test('cleanup blocks a linked workspace while its static preview is starting or active',async t=>{
  const {root,app}=makeSut(t)
  const project=app.projects.save({repository:root,instructionsRoot:root,instructionPaths:['AGENTS.md'],baseBranch:'develop'})
  mkdirSync(join(root,'.codex/skills/repo-worktree'),{recursive:true})
  writeFileSync(join(root,'.codex/skills/repo-worktree/SKILL.md'),'Fixture worktree procedure')
  await app.command('project.worktree.configure',{projectId:project.id})
  const workspace=app.projects.workspace(project.id,'develop',null,'feature/preview')
  writeFileSync(join(root,'.git/info/exclude'),'dist/\nstate/\n')
  mkdirSync(join(workspace.path,'dist'));writeFileSync(join(workspace.path,'dist/index.html'),'fixture')
  const inspect=async()=> (await app.command('workspace.cleanup-preview',{projectId:project.id})).candidates.find(item=>item.path===workspace.path)
  const starting=app.command('factory.preview-start',{workspaceId:workspace.id,directory:'dist',approveTestData:true})
  assert.ok((await inspect()).blockers.includes('active'))
  const preview=await starting
  assert.ok((await inspect()).blockers.includes('active'))
  await app.command('factory.preview-stop',{id:preview.id})
  assert.equal((await inspect()).status,'eligible')
})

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
  const contract=readFileSync(new URL('../docs/API_CONTRACT.md', import.meta.url))
  assert.ok(contract.byteLength < 156000)
  writeFileSync(join(root, path), contract)
  writeFileSync(join(root, 'README.md'), 'Registration guide')
  const project = await app.command('project.save', { repository: root, instructionsRoot: root })
  const preview = await app.command('factory.preview', { projectId: project.id, base, head, quality: 'gemini', review: 'codex' })
  assert.ok(Buffer.byteLength(JSON.stringify(preview.packet)) < 160000)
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
