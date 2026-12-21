import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { application } from '../src/application.mjs'

function makeSut(t) {
  const root=mkdtempSync(join(tmpdir(),'engineer-concurrency-')), apps=[], releases=new Map()
  const open=()=>{const app=application({root,origin:'http://127.0.0.1:4328',model:{run(){throw Error('Unexpected model call')}}});apps.push(app);return app}
  const app=open()
  app.workflows.perform=task=>new Promise(resolve=>{
    app.store.put('tasks',{...task,status:'running'})
    releases.set(task.id,()=>{app.store.put('tasks',{...task,status:'completed'});resolve()})
  })
  t.after(async()=>{for(const app of apps)app.close();for(const release of releases.values())release();await new Promise(resolve=>setImmediate(resolve));rmSync(root,{recursive:true,force:true})})
  const queue=(count,shared=false)=>{for(let i=0;i<count;i++)app.store.put('tasks',{id:'task-'+i,status:'queued',cwd:shared?'shared':'workspace-'+i,target:'workspace',updatedAt:String(i).padStart(3,'0')})}
  return {app,open,queue,releases}
}

test('concurrency defaults to ten and persists bounded and unlimited preferences across restart',async t=>{
  const sut=makeSut(t)
  assert.equal((await sut.app.command('overview')).settings.concurrency,10)
  for(const concurrency of [1,50,null]){
    await sut.app.command('settings.save',{concurrency})
    const restarted=sut.open()
    assert.equal((await restarted.command('overview')).settings.concurrency,concurrency)
    assert.equal(restarted.workflows.concurrency,concurrency)
  }
  for(const concurrency of [0,-1,51,1.5,'10',undefined])await assert.rejects(()=>sut.app.command('settings.save',{concurrency}),/1 a 50/)
  assert.equal(sut.app.workflows.concurrency,null)
})

test('raising the limit drains queued work and lowering it leaves active stages running',async t=>{
  const sut=makeSut(t);sut.queue(55);sut.app.workflows.pump()
  assert.equal(sut.app.workflows.active.size,10)
  await sut.app.command('settings.save',{concurrency:50})
  assert.equal(sut.app.workflows.active.size,50)
  await sut.app.command('settings.save',{concurrency:1})
  assert.equal(sut.app.workflows.active.size,50)
  assert.ok([...sut.app.workflows.active.values()].every(controller=>!controller.signal.aborted))
  for(let i=0;i<50;i++)sut.releases.get('task-'+i)()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(sut.app.workflows.active.size,1)
  assert.equal(sut.app.workflows.active.has('task-50'),true)
})

test('unlimited starts more than fifty independent stages but retains directory exclusion',async t=>{
  const sut=makeSut(t);sut.queue(55)
  await sut.app.command('settings.save',{concurrency:null})
  assert.equal(sut.app.workflows.active.size,55)
  sut.app.store.put('tasks',{id:'same-directory',status:'queued',cwd:'workspace-0',target:'workspace',updatedAt:'999'})
  sut.app.workflows.pump()
  assert.equal(sut.app.workflows.active.size,55)
  sut.releases.get('task-0')();await new Promise(resolve=>setImmediate(resolve))
  assert.equal(sut.app.workflows.active.has('same-directory'),true)
})
