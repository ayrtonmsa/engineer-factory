import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readlinkSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {backupState,restoreState} from '../factory/state-backup.mjs'

function makeSut(t){
  const parent=mkdtempSync(join(tmpdir(),'factory-state-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true}))
  const root=join(parent,'desktop')
  mkdirSync(root,{mode:0o700})
  writeFileSync(join(root,'engineer-factory-data.json'),'{"format":"engineer-factory-v1"}')
  for(const name of ['clients','projects','settings','skills','workspaces','tasks','jira-policies']){
    mkdirSync(join(root,name))
    writeFileSync(join(root,name,'test.json'),'{}')
  }
  const settings=join(root,'settings/test.json')
  writeFileSync(join(root,'session.json'),'temporary')
  symlinkSync('../absent',join(root,'link'))
  return {root,settings,save:confirm=>backupState(root,confirm??(()=>true)),
    restore:(copy,confirm)=>restoreState(root,copy.directory,confirm??(()=>true))}
}

test('offline restore exchanges intact trees and retains a recoverable previous copy',async t=>{
  const {root,save,restore,settings}=makeSut(t)
  const copy=await save()
  assert.equal(statSync(copy.directory).mode&0o777,0o700)
  for(const name of ['server.lock','session.json'])assert(!existsSync(join(copy.directory,'state',name)))
  writeFileSync(settings,'changed')
  const result=await restore(copy)
  assert.equal(result.restored,copy.digest)
  assert.equal(readFileSync(settings,'utf8'),'{}')
  assert.equal(readlinkSync(join(root,'link')),'../absent')
  assert(!existsSync(join(root,'server.lock')))
  await restore({directory:result.previous})
  assert.equal(readFileSync(settings,'utf8'),'changed')
})

test('busy, cancelled and changed backups never replace current state',async t=>{
  const {root,save,settings,restore}=makeSut(t)
  assert.equal(await save(()=>false),null)
  const copy=await save()
  assert.equal(await restore(copy,()=>false),null)
  await assert.rejects(restore(copy,()=>{writeFileSync(settings,'new');return true}))
  assert.equal(readFileSync(settings,'utf8'),'new')
  writeFileSync(join(copy.directory,'state/settings/test.json'),'corrupt')
  await assert.rejects(restore(copy))
  writeFileSync(join(root,'server.lock'),JSON.stringify({pid:process.pid}))
  await assert.rejects(save(),/owns/)
  assert(existsSync(join(root,'server.lock')))
})

for(const area of ['clients','jira-policies','workspaces'])test('restore refuses changed '+area,async t=>{
  const {root,save,restore}=makeSut(t)
  const copy=await save()
  writeFileSync(join(root,area,'test.json'),'{"changed":true}')
  await assert.rejects(restore(copy),/Protected/)
})

test('an enabled policy blocks backup before consent',async t=>{
  const {root,save}=makeSut(t)
  writeFileSync(join(root,'jira-policies/test.json'),'{"enabled":true}')
  await assert.rejects(save(()=>assert.fail()),/Disable automation/)
})
