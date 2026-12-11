import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, git } from '../src/files.mjs'
import {hookContext} from '../factory/hooks.mjs'
import { makeFactorySut, makeSut, paused } from './parity-fixture.mjs'
import { makeSut as makeContextSut } from './context-fixture.mjs'

test('delivery uses principal hooks and Node packages with the activity index and cwd', async t=>{
  const sut=makeSut(t)
  for(const [dir,version] of [[sut.repository,'principal'],[sut.workspace.path,'worktree']]){
    git(dir,['config','core.hooksPath','.husky'])
    mkdirSync(join(dir,'.husky'))
    mkdirSync(join(dir,'node_modules/tool'),{recursive:true})
    writeFileSync(join(dir,'node_modules/tool/index.js'),'module.exports='+JSON.stringify(version))
    writeFileSync(join(dir,'.git/info/exclude'),'.husky/\nnode_modules/\n')
    for(const name of ['pre-commit','commit-msg']){
      const path=join(dir,'.husky',name)
      writeFileSync(path,dir===sut.repository?'#!/bin/sh\nset -e\ntest "$(node -p \'require("tool")\')" = principal\ntest "$(git diff --cached --name-only)" = file.txt\n':'#!/bin/sh\nexit 11\n')
      chmodSync(path,0o755)
    }
  }
  writeFileSync(join(sut.workspace.path,'file.txt'),'after')
  const task=paused(sut)
  const plan=await sut.app.command('git.plan',{taskId:task.id,groups:[{message:'feat: fixture',paths:['file.txt']}]})
  assert.equal(plan.hooks.source,sut.repository)
  const committed=await sut.app.command('git.commit',{id:plan.id,digest:plan.digest,note:'Approve',hooksAuthorized:true})
  assert.equal(committed.status,'completed',committed.failureReason)
  assert.equal(git(sut.repository,['rev-parse','HEAD']),plan.head)
  assert.equal(readFileSync(join(sut.workspace.path,'node_modules/tool/index.js'),'utf8'),'module.exports="worktree"')
})

test('a frozen calculator uses selected workspace bytes and rejects stale instructions before execution', async t => {
  const sut = makeSut(t)
  const root = join(sut.repository,'.codex/skills/repo-example')
  mkdirSync(root,{recursive:true})
  writeFileSync(join(root,'SKILL.md'),'Fixture calculation.')
  writeFileSync(join(root,'calculator.json'),JSON.stringify({version:1,sources:['package-lock.json'],fields:['file']}))
  writeFileSync(join(root,'calculate.cjs'),"const fs=require('node:fs');const {inputs,files}=JSON.parse(fs.readFileSync(0,'utf8'));process.stdout.write(JSON.stringify(files[inputs.file].length))")
  sut.app.projects.save({...sut.project,instructionPaths:['AGENTS.md','.codex/skills']})
  writeFileSync(join(sut.workspace.path,'value.js'),'example')
  writeFileSync(join(sut.workspace.path,'package-lock.json'),'{}')
  const resolved = await sut.app.command('skill.resolve',{skill:'repo-example',cwd:sut.workspace.path})
  assert.equal(resolved.command,'skill.calculate')
  const input = {...resolved.input,inputs:{file:'value.js'}}
  assert.equal((await sut.app.command(resolved.command,input)).result,7)
  await assert.rejects(sut.app.command(resolved.command,{...input,inputs:{file:'../value.js'}}),/regular project source/)
  writeFileSync(join(root,'SKILL.md'),'Updated fixture.')
  await assert.rejects(sut.app.command(resolved.command,input),/digest/)
  assert.equal(sut.calls.length,0)
})

test('review records a declared frozen project verifier without loading later edits',async t=>{
  const sut = makeSut(t)
  const hooks = join(sut.repository,'.codex','review')
  mkdirSync(hooks,{recursive:true})
  const file = join(hooks,'fixture.mjs')
  const original = "import {readFileSync} from 'node:fs'; const {changes}=JSON.parse(readFileSync('/review/input.json')); console.log(JSON.stringify({findings:[{path:changes[0].path,rule:'fixture'}]}))"
  writeFileSync(join(sut.workspace.path,'file.txt'),'updated')
  writeFileSync(join(sut.repository,'.codex/review-policy.json'),JSON.stringify({version:1,verifier:{
    path:'.codex/review/fixture.mjs',sha256:digest(original),extensions:['.txt'],messages:{fixture:'Fixture finding'}
  }}))
  writeFileSync(file,original)
  const task = sut.app.workflows.create({projectId:sut.project.id,workspaceId:sut.workspace.id,profile:'audit',goal:'Fixture review'})
  writeFileSync(file,'throw new Error("changed fixture")')
  await sut.app.command('task.start',{id:task.id})
  for (let i=0;i<200 && !sut.app.store.get('tasks',task.id).patternReview;i++) await new Promise(resolve=>setTimeout(resolve,10))
  const evidence = sut.app.store.get('tasks',task.id).patternReview
  assert.equal(evidence.status,'signals')
  assert.equal(evidence.verifierDigest,digest(original))
  assert.equal(evidence.baseline,task.baseline)
})

{
  const makeSut = makeContextSut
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
}

{
  const makeSut = makeFactorySut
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
}
