import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {join,basename,dirname} from 'node:path'
import {lstatSync,realpathSync,statfsSync,openSync,closeSync,linkSync,constants,fsyncSync,readSync,renameSync,rmSync,mkdtempSync,unlinkSync} from 'node:fs'
import {assert,digest,readJson,safePath,writeJson,id} from '../src/files.mjs'
import {dependencyState,assertNoMounts} from '../src/worktree-cleanup.mjs'

const stat=path=>lstatSync(path,{bigint:true})
const present=path=>Boolean(lstatSync(path,{throwIfNoEntry:false}))
const minimum=1024*1024
function source(store,projectId,recoveryId){
  const record=store.get('worktree-removals',recoveryId)
  assert(record.id===recoveryId && record.projectId===projectId && !record.pending,'Recovery unavailable.')
  const dir=safePath(store.root,'worktree-recovery-'+recoveryId)
  assertNoMounts(dir)
  const file=safePath(dir,'manifest.json')
  assert(stat(file).isFile() && stat(file).nlink===1n,'Invalid recovery manifest.')
  const manifest=readJson(file)
  const revision=digest(manifest)
  assert(manifest.version===1 && manifest.projectId===projectId &&
    (record.manifestDigest===undefined || record.manifestDigest===revision),'Recovery mismatch.')
  const root=safePath(dir,'files')
  assert(stat(root).isDirectory() && realpathSync(root)===root,'Invalid recovery root.')
  return {dir,root,revision,manifest,record}
}
function location(context,path){
  const {root,dir,manifest}=context
  const entry=manifest.item.files.find(row=>row.path===path)
  assert(entry?.kind==='directory' && entry.ignored===true && basename(path)==='node_modules' &&
    path.split('/').every(part=>part && part!=='.' && part!=='..' && !['.git','pnpm-store','.pnpm-store'].includes(part)),'Invalid dependency path.')
  const target=safePath(root,path)
  const archive=join(dir,'dependency-'+digest(path)+'.tar.zst')
  return {entry,target,archive,receipt:archive+'.json'}
}
function inspect(context,path){
  const {entry,target,archive,receipt}=location(context,path)
  assert(!present(archive) && !present(receipt),'Archive already exists.')
  const tree=dependencyState(target,stat(context.root).dev,context.root)
  const {allocation,...metadata}=tree
  // Old manifests predate allocation estimates. Pin their exact current manifest
  // and require the original inode, timestamps and recursive metadata as well.
  assert(digest(entry.tree)===digest(entry.tree.allocation?tree:metadata),'Dependency tree changed.')
  assert(!allocation.multiLinkAllocatedBytes,'Shared files stay in place.')
  assert(allocation.singleLinkAllocatedBytes>=minimum,'Below compression threshold.')
  return {projectId:context.record.projectId,recoveryId:context.record.id,path,
    manifestDigest:context.revision,recordDigest:digest(context.record),treeDigest:digest(tree),
    bytes:allocation.singleLinkAllocatedBytes,legacy:!context.record.manifestDigest}
}
export function archivePreview(store,{projectId,recoveryId}){
  assert(store.get('projects',projectId).id===projectId,'Unknown project.')
  const candidates=[],skipped=[],archives=[]
  for(const row of store.list('worktree-removals')){
    if(row.projectId!==projectId || (recoveryId && recoveryId!==row.id))continue
    let context
    try{context=source(store,projectId,row.id)}
    catch{skipped.push({recoveryId:row.id,reason:'invalid_record'});continue}
    for(const {kind,path} of context.manifest.item.files){
      if(kind!=='directory')continue
      try{
        const {archive,receipt,target}=location(context,path)
        if(present(receipt) && present(archive)){
          archives.push({recoveryId:row.id,path,originalPresent:present(target)})
          continue
        }
        candidates.push(inspect(context,path))
      }catch(error){
        const reason=['Dependency tree changed.','Shared files stay in place.','Below compression threshold.'].includes(error.message)?error.message:'unverified'
        skipped.push({recoveryId:row.id,path,reason})
      }
    }
  }
  candidates.sort((a,b)=>a.bytes-b.bytes)
  return {projectId,candidates,skipped,archives,digest:digest(candidates)}
}

// Run locally in a maintenance process, never inside the HTTP event loop.
// Archive the current bytes, including manual edits. No package manager,
// lifecycle script, repository executable or external store is involved.
function tar(mode,cwd,file,path){
  const args=[mode,'--zstd','--acls','--xattrs','--file',file,'--directory',cwd]
  if(mode==='--create')args.push('--format=pax')
  if(mode==='--extract')args.push('--same-permissions','--no-same-owner','--keep-old-files')
  execFileSync('/usr/bin/tar',[...args,'--',path],{
    env:{PATH:'/usr/bin:/bin',LC_ALL:'C',ZSTD_NBTHREADS:'2'},
    timeout:900000,stdio:'pipe',maxBuffer:65536,
  })
}
function flush(path){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW)
  try{fsyncSync(fd)}finally{closeSync(fd)}
}
function checksum(path){
  assert(stat(path).isFile() && stat(path).nlink===1n,'Invalid archive file.')
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  const hash=createHash('sha256')
  const buffer=Buffer.alloc(1024*1024)
  try{
    let count
    while((count=readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,count))
    return hash.digest('hex')
  }finally{closeSync(fd)}
}
function free(dir){
  const {bavail,bsize}=statfsSync(dir)
  return bavail*bsize
}
function packOne(store,candidate){
  const {projectId,recoveryId,path}=candidate
  assert(store.get('projects',projectId).id===projectId,'Project unavailable.')
  const context=source(store,projectId,recoveryId)
  assert(digest(inspect(context,path))===digest(candidate),'Review the updated selection.')
  const {archive,receipt,target}=location(context,path)
  const before=free(context.dir)
  assert(before>candidate.bytes+256*1024*1024,'Insufficient staging space.')
  const temp=archive+'.'+id()+'.tmp'
  const holding=join(dirname(target),'.archive-'+id())
  const fd=openSync(temp,'wx',0o600)
  closeSync(fd)
  try{
    tar('--create',context.root,temp,path)
    flush(temp)
    const packedBytes=Number(stat(temp).blocks*512n)
    assert(packedBytes<candidate.bytes,'No compression benefit.')
    const sha256=checksum(temp)
    tar('--compare',context.root,temp,path)
    const current=source(store,projectId,recoveryId)
    assert(digest(inspect(current,path))===digest(candidate),'Recovery changed during verification.')
    linkSync(temp,archive)
    unlinkSync(temp)
    const packet={version:1,candidate,packedBytes,sha256,holding:basename(holding)}
    writeJson(receipt,packet)
    flush(receipt)
    flush(context.dir)
    // Only retire the exact, verified tree. A failure leaves a recoverable
    // archive and, if necessary, a named staging directory next to the source.
    renameSync(target,holding)
    try{
      assert(digest(dependencyState(holding,stat(context.root).dev,context.root))===candidate.treeDigest,'Tree changed before retirement.')
      assert(checksum(archive)===sha256 && digest(readJson(receipt))===digest(packet),'Archive changed.')
    }catch(error){
      if(!present(target))renameSync(holding,target)
      throw error
    }
    assertNoMounts(holding)
    rmSync(holding,{recursive:true})
    return {recoveryId,path,sha256,packedBytes,originalBytes:candidate.bytes,observedFreeDelta:free(context.dir)-before}
  }finally{
    if(present(temp))unlinkSync(temp)
  }
}

export function archiveApply(store,input){
  const {projectId,candidates,digest:approved,confirm}=input
  assert(confirm===true && Array.isArray(candidates) && candidates.length>0 && candidates.every(row=>row.projectId===projectId) &&
    new Set(candidates.map(row=>JSON.stringify([row.recoveryId,row.path]))).size===candidates.length &&
    approved===digest(candidates),'Confirm the displayed archive selection.')
  const packed=[],blocked=[]
  for(const candidate of candidates){
    try{packed.push(packOne(store,candidate))}
    catch(error){
      blocked.push({recoveryId:candidate.recoveryId,path:candidate.path,reason:error.message.startsWith('Command failed')?'Archive verification failed.':error.message})
    }
  }
  return {projectId,packed,blocked}
}

export function archiveRestore(store,{projectId,recoveryId,path,sha256,confirm}){
  const context=source(store,projectId,recoveryId)
  const {archive,receipt}=location(context,path)
  assert(stat(receipt).isFile() && stat(receipt).nlink===1n,'Invalid archive receipt.')
  const packet=readJson(receipt)
  const {candidate}=packet
  assert(candidate.manifestDigest===context.revision && candidate.projectId===projectId &&
    candidate.recoveryId===recoveryId && candidate.path===path && packet.sha256===checksum(archive),'Invalid archive.')
  if(!confirm)return {projectId,recoveryId,path,sha256:packet.sha256,bytes:candidate.bytes}
  assert(confirm===true && sha256===packet.sha256 && free(context.dir)>candidate.bytes+256*1024*1024,'Confirm the current archive and check free space.')
  const destination=mkdtempSync(join(context.dir,'restored-'))
  tar('--extract',destination,archive,path)
  tar('--compare',destination,archive,path)
  return {projectId,recoveryId,path,sha256,destination}
}

// Shared local boundary for the CLI and operator dialogs. No HTTP/MCP tool
// accepts an archive decision. The desktop supplies the selected project.
export async function archiveCommand(data,name,input){
  const {Store}=await import('../src/store.mjs')
  assert(present(join(data,'engineer-factory-data.json')) || present(join(data,'engineer-loop-data.json')),'Unknown data directory.')
  const store=new Store(data)
  if(name==='factory.archive-preview')return archivePreview(store,input)
  if(name==='factory.archive-apply')return archiveApply(store,input)
  if(name==='factory.archive-restore')return archiveRestore(store,input)
  assert(name==='factory.archive-list','Unknown archive command.')
  const {projectId}=input
  assert(store.get('projects',projectId).id===projectId,'Unknown project.')
  return store.list('worktree-removals').filter(row=>row.projectId===projectId && !row.pending).flatMap(row=>{
    try{
      const context=source(store,projectId,row.id)
      const entries=context.manifest.item.files.filter(entry=>entry.kind==='directory')
      if(!entries.length)return []
      const packed=entries.filter(entry=>present(location(context,entry.path).receipt)).length
      return [{id:row.id,at:row.at,packed,total:entries.length}]
    }catch{return []}
  })
}
