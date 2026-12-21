import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { sendDesktopAlert } from '../src/desktop-notifications.mjs'

function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(),'engineer-alert-'))
  const sent = []
  const app = application({root,origin:'http://127.0.0.1:4328', notifyDesktop:async alert=>{sent.push(alert)}})
  t.after(()=>{app.close();rmSync(root,{recursive:true,force:true})})
  const task = {id:'example',project:{name:'Fixture'},title:'Code review',stage:'quality',attempts:1}
  const save = (status,changes={})=>app.store.put('tasks',{...task,status,...changes})
  return {app,sent,save}
}

test('desktop alerts follow persisted transitions with no historical replay or repeated reminders',async t=>{
  const {app,sent,save} = makeSut(t)
  save('completed')
  await app.command('settings.notifications',{enabled:true})
  assert.equal(sent.length,1)
  save('completed')
  save('queued')
  save('running')
  save('awaiting_answers')
  save('awaiting_answers',{updatedAt:'later'})
  save('completed',{stage:'done'})
  assert.deepEqual(sent.slice(1).map(alert=>alert.title),['Engineer Factory','Engineer Factory'])
  assert.equal(sent[2].body,'Abra o aplicativo para conferir as atualizações.')
  assert.doesNotMatch(JSON.stringify(sent.slice(1)),/Fixture|Code review/)
  await app.command('settings.save',{concurrency:2})
  assert.equal(app.store.get('settings','runtime').desktopNotifications,true)
  await app.command('settings.notifications',{enabled:false})
  save('failed')
  assert.equal(sent.length,3)
})

test('desktop command treats task text as plain notification content',async()=>{
  await sendDesktopAlert({title:'Concluída',body:'<example> & test'},async(program,args)=>{
    assert.equal(program,'notify-send')
    assert.deepEqual(args,['--app-name=Engineer Factory','--','Concluída','&lt;example&gt; &amp; test'])
  })
})
