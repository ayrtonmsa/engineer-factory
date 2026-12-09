import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { GitDelivery } from '../src/git-delivery.mjs'
import { git } from '../src/files.mjs'

function makeSut(t) {
  const root=mkdtempSync(join(tmpdir(),'engineer-git-preparation-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repository=join(root,'repository'),remote=join(root,'remote.git'),writer=join(root,'writer')
  mkdirSync(repository);git(repository,['init','-b','develop']);git(repository,['config','user.name','Fixture']);git(repository,['config','user.email','fixture@example.invalid'])
  writeFileSync(join(repository,'file.txt'),'base');git(repository,['add','.']);git(repository,['commit','-m','Base'])
  git(root,['clone','--bare',repository,remote]);git(repository,['remote','add','origin',remote]);git(root,['clone',remote,writer])
  git(writer,['config','user.name','Fixture']);git(writer,['config','user.email','fixture@example.invalid']);git(writer,['checkout','-b','feature'])
  const store=new Store(join(root,'data'));store.put('projects',{id:'project',repository,baseBranch:'develop'})
  const delivery=new GitDelivery(store,null,null)
  const publish=text=>{writeFileSync(join(writer,'file.txt'),text);git(writer,['add','.']);git(writer,['commit','-m',text]);git(writer,['push','--force','origin','feature']);return git(writer,['rev-parse','HEAD'])}
  const prepare=requestId=>delivery.prepare({projectId:'project',baseBranch:'develop',headBranch:'feature',requestId})
  return {root,repository,remote,writer,store,delivery,publish,prepare}
}

test('preparation reuses local objects while fetching current remote heads without changing the source',async t=>{
  const sut=makeSut(t),head=sut.publish('remote change'),base=git(sut.repository,['rev-parse','HEAD'])
  writeFileSync(join(sut.repository,'file.txt'),'unsaved work')
  const refs=git(sut.repository,['show-ref']),status=git(sut.repository,['status','--porcelain'])
  const record=await sut.prepare('first')
  assert.equal(record.baseSha,base);assert.equal(record.headSha,head)
  assert.equal(sut.delivery.preparationProgress({projectId:'project',requestId:'first'}).reusedObjects,true)
  const object=join('objects',base.slice(0,2),base.slice(2))
  assert.equal(statSync(join(record.directory,object)).ino,statSync(join(sut.repository,'.git',object)).ino)
  assert.equal(git(sut.repository,['show-ref']),refs);assert.equal(git(sut.repository,['status','--porcelain']),status)
  assert.equal(readFileSync(join(sut.repository,'file.txt'),'utf8'),'unsaved work')
  assert.deepEqual(git(record.directory,['for-each-ref','--format=%(refname)']).split('\n'),['refs/heads/base','refs/heads/head'])
  assert.equal(existsSync(join(record.directory,'objects/info/alternates')),false)
})

test('subsequent and concurrent snapshots accept force pushes and remain independent of earlier seeds',async t=>{
  const sut=makeSut(t),oldHead=sut.publish('first change'),first=await sut.prepare('first')
  git(sut.writer,['reset','--hard','develop']);const newHead=sut.publish('rewritten change')
  const [second,third]=await Promise.all([sut.prepare('second'),sut.prepare('third')])
  assert.equal(second.headSha,newHead);assert.equal(third.headSha,newHead)
  assert.equal(git(first.directory,['rev-parse','refs/heads/head']),oldHead)
  assert.deepEqual(sut.store.get('git-snapshots',first.id),first)
  rmSync(first.directory,{recursive:true});rmSync(sut.repository,{recursive:true})
  assert.equal(git(second.directory,['show','refs/heads/head:file.txt']),'rewritten change')
  assert.equal(git(third.directory,['merge-base','refs/heads/base','refs/heads/head']),third.mergeBase)
  assert.equal(existsSync(join(second.directory,'objects/info/alternates')),false)
})

test('failed remote reads never substitute cached heads and progress stays project scoped',async t=>{
  const sut=makeSut(t);sut.publish('change');const first=await sut.prepare('first')
  git(sut.writer,['push','origin','--delete','feature'])
  await assert.rejects(sut.prepare('failed'),/buscar as branches/)
  assert.equal(sut.store.list('git-snapshots').length,1)
  assert.equal(git(first.directory,['rev-parse','refs/heads/head']),first.headSha)
  assert.equal(sut.delivery.preparationProgress({projectId:'project',requestId:'failed'}).phase,'failed')
  assert.throws(()=>sut.delivery.preparationProgress({projectId:'another',requestId:'first'}),/não encontrada/)
})

test('imported PR SHA drift rejects confirmation even with cached objects',async t=>{
  const sut=makeSut(t),head=sut.publish('change')
  await assert.rejects(sut.delivery.prepare({projectId:'project',headBranch:'feature',requestId:'drift'},{expected:{base:{sha:git(sut.repository,['rev-parse','HEAD'])},head:{sha:'a'.repeat(40)}}}),/PR mudou/)
  assert.equal(sut.store.list('git-snapshots').length,0)
  assert.equal(sut.delivery.preparationProgress({projectId:'project',requestId:'drift'}).phase,'failed')
  assert.notEqual(head,'a'.repeat(40))
})

test('shallow seeds fall back to a full remote fetch without losing merge-base evidence',async t=>{
  const sut=makeSut(t),head=sut.publish('remote change'),shallow=join(sut.root,'shallow')
  git(sut.root,['clone','--depth=1','file://'+sut.remote,shallow]);git(shallow,['remote','set-url','origin',sut.remote])
  sut.store.put('projects',{id:'project',repository:shallow,baseBranch:'develop'})
  const record=await sut.prepare('shallow')
  assert.equal(record.headSha,head)
  assert.equal(record.mergeBase,record.baseSha)
  assert.equal(sut.delivery.preparationProgress({projectId:'project',requestId:'shallow'}).reusedObjects,false)
  assert.equal(git(record.directory,['rev-parse','--is-shallow-repository']),'false')
})

test('seeds that borrow objects are dissociated before a snapshot is confirmed',async t=>{
  const sut=makeSut(t),head=sut.publish('remote change'),shared=join(sut.root,'shared')
  git(sut.root,['clone','--shared',sut.repository,shared]);git(shared,['remote','set-url','origin',sut.remote])
  assert.ok(existsSync(join(shared,'.git/objects/info/alternates')))
  sut.store.put('projects',{id:'project',repository:shared,baseBranch:'develop'})
  const record=await sut.prepare('shared')
  assert.equal(sut.delivery.preparationProgress({projectId:'project',requestId:'shared'}).reusedObjects,true)
  rmSync(shared,{recursive:true});rmSync(sut.repository,{recursive:true});rmSync(sut.remote,{recursive:true})
  assert.equal(existsSync(join(record.directory,'objects/info/alternates')),false)
  assert.equal(git(record.directory,['show',head+':file.txt']),'remote change')
  assert.equal(git(record.directory,['merge-base',record.baseSha,head]),record.mergeBase)
})
