import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,linkSync,mkdirSync,mkdtempSync,readFileSync,readlinkSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {backupState,restoreState} from '../factory/state-backup.mjs'

function makeSut(t,desktop=false){
  const parent=mkdtempSync(join(tmpdir(),'factory-state-'))
  t.after(()=>rmSync(parent,{recursive:true,force:true}))
  if(desktop){
    const previous=process.env.HOME
    process.env.HOME=parent
    t.after(()=>{if(previous===undefined)delete process.env.HOME;else process.env.HOME=previous})
    mkdirSync(join(parent,'.local/share/engineer-factory'),{recursive:true})
    mkdirSync(join(parent,'.config/engineer-factory'),{recursive:true})
  }
  const root=join(parent,desktop?'.local/share/engineer-factory':'','desktop')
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

test('verified reuse and rotation retain two good backups and skip damaged trees',async t=>{
  const {root,settings,save}=makeSut(t)
  const {rotateBackups,storageSummary}=await import('../factory/state-backup.mjs')
  const first=await save()
  const same=await backupState(root,p=>p.reused,{reuse:true})
  assert.equal(same.directory,first.directory)
  const all=[]
  for(const value of ['second','third','fourth']){
    writeFileSync(settings,value)
    all.push(await save())
  }
  writeFileSync(join(all[0].directory,'state/settings/test.json'),'modified')
  assert.equal((await storageSummary(root)).backupCount,4)
  assert.equal((await rotateBackups(root,2,()=>false)).removed,0)
  assert.equal((await rotateBackups(root,2,p=>p.remove.length===1 && p.skipped===1)).removed,1)
  assert.equal(existsSync(first.directory),false)
  for(const copy of all)assert(existsSync(copy.directory))
  assert.equal(readFileSync(settings,'utf8'),'fourth')
})

test('retention persists only confirmed safe counts and supports disabling',async t=>{
  const {configureRetention}=await import('../factory/desktop-update.mjs')
  const {root}=makeSut(t)
  const file=join(root,'retention.json')
  assert.throws(()=>configureRetention(1,()=>true,file))
  assert.equal(configureRetention(2,()=>false,file),false)
  assert(!existsSync(file))
  assert(configureRetention(2,()=>true,file))
  assert.equal(JSON.parse(readFileSync(file)).keep,2)
  assert(configureRetention(0,()=>true,file))
  assert.equal(JSON.parse(readFileSync(file)).keep,0)
})

test('direct desktop backups honor local retention only after a new verified copy',async t=>{
  const {root,settings,save}=makeSut(t,true)
  const policy=join(process.env.HOME,'.config/engineer-factory/backup-retention.json')
  const first=await save()
  writeFileSync(policy,'{"keep":0}')
  writeFileSync(settings,'second')
  await save()
  writeFileSync(policy,'invalid')
  writeFileSync(settings,'third')
  const third=await save()
  writeFileSync(policy,'{"keep":2}')
  assert.equal((await save()).directory,third.directory)
  assert(existsSync(first.directory))
  writeFileSync(settings,'fourth')
  const fourth=await save()
  assert(!existsSync(first.directory))
  assert(existsSync(third.directory))
  assert(existsSync(fourth.directory))
  assert(!existsSync(join(root,'server.lock')))
})

test('shared Git objects stay private to each backup and restore as independent files',async t=>{
  const {root,settings,save,restore}=makeSut(t)
  const a='git-snapshots/a/objects/pack',b='workspaces/b/.git/objects/pack'
  for(const dir of [a,b])mkdirSync(join(root,dir),{recursive:true})
  const file=dir=>join(dir,'pack-test.pack')
  writeFileSync(join(root,file(a)),'original')
  linkSync(join(root,file(a)),join(root,file(b)))
  const first=await save()
  writeFileSync(settings,'new')
  const second=await save()
  const inode=(base,dir)=>statSync(join(base,file(dir))).ino
  const saved=join(first.directory,'state')
  assert.equal(inode(saved,a),inode(saved,b))
  assert.notEqual(inode(saved,a),inode(root,a))
  assert.notEqual(inode(saved,a),inode(join(second.directory,'state'),a))
  await restore(first)
  assert.notEqual(inode(root,a),inode(root,b))
  writeFileSync(join(root,file(a)),'changed')
  assert.equal(readFileSync(join(saved,file(a)),'utf8'),'original')
})
