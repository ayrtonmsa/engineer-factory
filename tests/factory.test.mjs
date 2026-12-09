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

import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {git} from '../src/files.mjs'
import {factoryApplication} from '../factory/application.mjs'
import {coverage} from '../factory/review.mjs'
function makeSut(t){
  const root=mkdtempSync(join(tmpdir(),'factory-snapshot-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  git(root,['init','-b','develop'])
  function revision(name,value){
    writeFileSync(join(root,name),value);git(root,['add','--',name])
    git(root,['-c','user.name=Test','-c','user.email=test@example.invalid','commit','-m','Fixture'])
    return git(root,['rev-parse','HEAD'])
  }
  const base=revision('AGENTS.md','Review behavior using literal evidence.')
  const head=revision('limit.js','export const valid = count => count <= 3\n')
  const app=factoryApplication({root:join(root,'state'),origin:'http://localhost'})
  t.after(()=>app.close())
  return {root,base,head,app}
}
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

import {createHookCache,hookContext} from '../factory/hooks.mjs'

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

test('approved snapshot entry point receives the comparison once in the hook sandbox',t=>{
  const {root,base,head}=makeSut(t)
  const packet={mergeBase:base,head,changes:[{path:'limit.js'}]}
  const pkg={digest:'fixture',hooks:{SessionStart:[]},scripts:[{
    path:'.codex/hooks/snapshot-review.mjs',
    content:"import {readFileSync} from 'node:fs';const event=JSON.parse(readFileSync(0,'utf8'));process.stdout.write(JSON.stringify({systemMessage:event.hook_event_name+' '+event.paths.join(',')}))"
  }]}
  const evidence=hookContext(root,packet,pkg)
  assert.equal(evidence.observations.length,1)
  assert.equal(evidence.observations[0].advisory,'SnapshotReview limit.js')
  assert.ok(evidence.observations[0].durationMs>=0 && evidence.setupMs>=0)
})
