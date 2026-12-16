import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { application } from '../src/application.mjs'
import { factoryApplication } from '../factory/application.mjs'
import { git, workspaceDigest } from '../src/files.mjs'
import { withContract } from './contract-fixture.mjs'

export function makeSut(t, results = [], providerReadiness = null, providerDialog = undefined) {
  const root = mkdtempSync(join(tmpdir(),'engineer-parity-')); t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repository=join(root,'repository');mkdirSync(repository)
  execFileSync('git',['init','-b','develop',repository],{stdio:'ignore'})
  git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(repository,'AGENTS.md'),'Fixture project instructions')
  writeFileSync(join(repository,'file.txt'),'before')
  git(repository,['add','.']);git(repository,['commit','-m','Fixture baseline'])
  const calls=[]
  const model={async run(input){calls.push(input);assert.ok(results.length,'Unexpected model request');return {result:withContract(input,results.shift()),usage:{input_tokens:1,output_tokens:1}}}}
  const app=application({root:join(root,'data'),origin:'http://127.0.0.1:4338',model,providerReadiness,providerDialog});t.after(()=>app.close())
  const project=app.projects.save({repository,instructionsRoot:repository,instructionPaths:['AGENTS.md'],model:''})
  const workspace=app.projects.workspace(project.id,'HEAD')
  git(workspace.path,['config','user.name','Fixture']);git(workspace.path,['config','user.email','fixture@example.invalid'])
  const task=app.workflows.create({projectId:project.id,workspaceId:workspace.id,profile:'feature',goal:'Bounded fixture change'})
  return {root,repository,app,project,workspace,task,calls}
}

export function paused(sut,status='ready_for_manual_review') {
  const task=sut.app.store.get('tasks',sut.task.id)
  task.plan={paths:['file.txt','migration.sql'],approval:{note:'Fixture authorization'},digest:'plan'}
  task.status=status;task.baseline=workspaceDigest(task.cwd);task.finalDigest=task.baseline
  sut.app.store.put('tasks',task);return task
}

export function makeFactorySut(t){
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
