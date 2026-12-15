import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,readFileSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {makeFactorySut} from './parity-fixture.mjs'
import {operatorActions} from '../factory/operator-actions.mjs'

function makeSut(t){
  const {app,root}=makeFactorySut(t)
  const repo=join(root,'external')
  mkdirSync(repo)
  writeFileSync(join(repo,'AGENTS.md'),'Fixture policies')
  const {id}=app.projects.save({repository:root,instructionsRoot:repo,instructionPaths:['AGENTS.md','skills']})
  const path='skills/fixture/SKILL.md'
  const command=(op,args={})=>app.command('skill.edit-'+op,{id,path,...args})
  return {app,root,repo,path,id,command,file:join(repo,path)}
}

test('local skill edits require exact content and source and never change the target checkout',async t=>{
  const {app,root,command,file,path}=makeSut(t)
  const {revision}=await command('list')
  const input={revision,content:'First version'}
  assert.equal((await command('read',input)).before,null)
  for(const bad of ['skills/../SKILL.md','other/item/SKILL.md','skills/item/test.sh','skills/item/SKILL.md/extra'])
    await assert.rejects(command('preview',{...input,path:bad}))
  const preview=await command('preview',input)
  const confirmed={...input,digest:preview.digest,confirm:true}
  await assert.rejects(command('apply',{...confirmed,confirm:false}))
  await assert.rejects(command('apply',{...confirmed,content:'Changed'}))
  assert.equal(existsSync(file),false)
  assert.equal((await command('apply',confirmed)).status,'applied')
  assert.equal(readFileSync(file,'utf8'),input.content)
  assert.equal(existsSync(join(root,path)),false)
  assert.equal(app.store.list('skill-edits').length,1)
  await assert.rejects(command('apply',confirmed),/changed/)
  const update={revision:(await command('list')).revision,content:'Second version'}
  const packet=await command('preview',update)
  writeFileSync(file,'Third party edit')
  await assert.rejects(command('apply',{...update,confirm:true,digest:packet.digest}),/changed/)
  assert.equal(readFileSync(file,'utf8'),'Third party edit')
})

test('skill source cannot redirect to a linked directory',async t=>{
  const {root,repo,command}=makeSut(t)
  const {revision}=await command('list')
  symlinkSync(root,join(repo,'skills'))
  await assert.rejects(command('preview',{revision,content:'Do not write'}))
})

test('the settings dialog creates, cancels and edits without any model task',async t=>{
  const {app,id,path,file}=makeSut(t)
  for(const [pick,content,approve] of [['new','First',true],[path,'Canceled',false],[path,'Second',true]]){
    const choices=['edit-skill',pick,'skills']
    await operatorActions((name,input)=>app.command(name,input),{
      choose:()=>choices.shift(),tr:(_,en)=>en,entry:()=> 'fixture',edit:()=>content,
      confirm:(_,packet)=>{assert.equal(packet.after,content);return approve},show:()=>{},
    }).settings(id)
    assert.equal(readFileSync(file,'utf8'),approve?content:'First')
  }
  assert.equal(app.store.list('tasks').length,0)
})

test('stage models and skills are scoped to an immutable flow revision',async t=>{
  const {app,repo,id,path}=makeSut(t)
  mkdirSync(join(repo,'skills/fixture'),{recursive:true})
  writeFileSync(join(repo,path),'# Fixture review instructions')
  const original=await app.command('factory.template',{name:'Fixture',profile:'code-review',provider:'codex'})
  const next={...original.value,stageSkills:{review:path},stageProviders:{review:'claude'},models:{review:'claude-fixture'}}
  const preview=await app.command('factory.template-preview',next)
  await assert.rejects(app.command('factory.template',{...next,expectedRevision:original.id}),/changed/)
  await assert.rejects(app.command('factory.template-preview',{...next,models:{plan:'fixture'}}),/stage/)
  const saved=await app.command('factory.template',{...next,expectedRevision:preview.id})
  const create=(key,extra={})=>app.command('task.create',{projectId:id,profile:'code-review',goal:'Review fixture',factoryTemplateId:key,...extra})
  const task=await create(saved.id)
  assert.equal(task.factoryTemplateId,preview.id)
  assert.equal(task.project.skills.review,path)
  assert.equal(task.project.stageModels.review.model,'claude-fixture')
  assert.equal(task.project.providerPolicy.stages.review,'claude')
  assert.equal((await create(original.id)).project.skills.review,undefined)
  assert.equal(app.store.get('projects',id).skills.review,undefined)
  const override=await create(saved.id,{stageProviders:{review:'gemini'}})
  assert.equal(override.project.stageModels?.review?.model,undefined)
  const missing=await app.command('factory.template',{...next,stageSkills:{review:'skills/other/SKILL.md'}})
  await assert.rejects(create(missing.id),/current instruction source/)
})
