// Offline only, with the same exclusive lock as the service. Never extract an imported archive.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {constants,createReadStream,readFileSync} from 'node:fs'
import {chmod,cp,link,lstat,mkdtemp,readdir,readlink,realpath,rm,statfs,unlink,writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname,join,relative} from 'node:path'
import {execFileSync} from 'node:child_process'
import {acquireProcessLock} from '../src/process-lock.mjs'
import manifest from '../package.json' with {type:'json'}

const transient=new Set(['server.lock','session.json'])
const marker='engineer-factory-data.json'
const read=file=>JSON.parse(readFileSync(file,'utf8'))

async function privateDirectory(dir){
  const stat=await lstat(dir)
  assert(stat.isDirectory() && stat.uid===process.getuid() && !(stat.mode&0o077) && await realpath(dir)===dir)
}

async function inventory(root){
  await privateDirectory(root)
  const hash=createHash('sha256'),guard=createHash('sha256')
  let bytes=0,files=0
  const device=(await lstat(root)).dev
  async function visit(rel){
    for(const name of (await readdir(join(root,rel))).sort()){
      if(!rel && transient.has(name))continue
      const path=join(rel,name),file=join(root,path)
      const stat=await lstat(file)
      assert.equal(stat.dev,device)
      if(/^jira-policies\/[^/]+\.json$/.test(path))assert(stat.isFile() && !read(file).enabled,'Disable automation first.')
      const entry=[path,stat.mode&0o7777]
      if(stat.isDirectory())entry.push('dir')
      else if(stat.isSymbolicLink())entry.push('link',await readlink(file))
      else{
        assert(stat.isFile())
        bytes+=stat.size
        files++
        const content=createHash('sha256')
        for await(const chunk of createReadStream(file,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}))content.update(chunk)
        entry.push('file',stat.size,content.digest('hex'))
      }
      const row=JSON.stringify(entry)+'\n'
      hash.update(row)
      if(/^(clients|jira-policies|workspaces|worktree-recovery-[^/]+)(\/|$)/.test(path))guard.update(row)
      if(stat.isDirectory())await visit(path)
    }
  }
  assert((await lstat(join(root,marker))).isFile() && read(join(root,marker)).format==='engineer-factory-v1')
  await visit('')
  return {files,bytes,digest:hash.digest('hex'),protectedDigest:guard.digest('hex')}
}

async function locked(root,action){
  await privateDirectory(root)
  const lock=join(root,'server.lock')
  acquireProcessLock(lock,'offline-maintenance')
  try{return await action()}finally{await unlink(lock)}
}

// Share only existing Git object hard links within a single new backup.
// Never link to live files, another backup or a restored working tree.
function backupFilter(source){
  const copied=new Map()
  return async (path,dest)=>{
    const rel=relative(source,path)
    if(transient.has(rel))return false
    if(!/^(git-snapshots\/[^/]+|workspaces\/[^/]+\/\.git)\/objects\/(pack|[a-f0-9]{2})\/[^/]+$/.test(rel))return true
    const stat=await lstat(path,{bigint:true})
    if(!stat.isFile() || stat.nlink<2n)return true
    const key=stat.dev+':'+stat.ino
    const first=copied.get(key)
    if(!first){
      copied.set(key,dest)
      return true
    }
    try{await link(first,dest)}
    catch(error){
      if(['EMLINK','ENOTSUP','EPERM','EXDEV'].includes(error.code))return true
      throw error
    }
    return false
  }
}

async function duplicate(root,source,expected){
  const space=await statfs(dirname(root))
  assert(space.bavail*space.bsize>expected.bytes+16*1024*1024,'Insufficient space.')
  const directory=await mkdtemp(join(dirname(root),'factory-copy-'))
  const tree=join(directory,'state')
  try{
    await cp(source,tree,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true,
      mode:constants.COPYFILE_FICLONE,filter:source===root?backupFilter(source):path=>!transient.has(relative(source,path))})
    await chmod(tree,0o700)
    assert.deepEqual(await inventory(tree),expected)
    return {directory,tree}
  }catch(error){
    await rm(directory,{recursive:true,force:true})
    throw error
  }
}

async function copies(root) {
  const entries=[]
  for(const name of await readdir(dirname(root))){
    if(!/^factory-copy-[A-Za-z0-9]{6}$/.test(name))continue
    const directory=join(dirname(root),name)
    try{
      await privateDirectory(directory)
      assert.deepEqual((await readdir(directory)).sort(),['receipt.json','state'])
      const file=join(directory,'receipt.json')
      const stat=await lstat(file)
      assert(stat.isFile() && stat.uid===process.getuid() && stat.size<16384)
      const receipt=read(file)
      assert(receipt.root===root && Number.isFinite(Date.parse(receipt.created)) && Number.isSafeInteger(receipt.bytes))
      const children=await readdir(join(directory,'state'))
      assert(!children.some(item=>transient.has(item)))
      entries.push({...receipt,directory})
    }catch{ /* Never rotate an unknown or incomplete copy. */ }
  }
  return entries.sort((a,b)=>Date.parse(b.created)-Date.parse(a.created))
}

async function intact(copy){
  try{
    const actual=await inventory(join(copy.directory,'state'))
    return ['digest','protectedDigest','bytes','files'].every(key=>actual[key]===copy[key])
  }catch{return false}
}

export async function storageSummary(root){
  const [space,entries]=await Promise.all([statfs(root),copies(root)])
  const freeBytes=space.bavail*space.bsize
  return {freeBytes,backupCount:entries.length,logicalBytes:entries.reduce((n,item)=>n+item.bytes,0),
    lowSpace:freeBytes<Math.max(2*1024**3,(entries[0]?.bytes||0)*2)}
}

// Reviewable rotation is offline, scoped to this installation and never follows links.
export function rotateBackups(root,keep,confirm){
  assert(Number.isInteger(keep) && keep>=2 && keep<=100,'Keep between 2 and 100 copies.')
  return locked(root,()=>rotateVerified(root,keep,confirm))
}

async function rotateVerified(root,keep,confirm,newDirectory){
  const before=await copies(root)
  // A clock rollback must never expire the copy we just created.
  if(newDirectory && before[0]?.directory!==newDirectory)return
  if(newDirectory && before.length<=keep)return
  const valid=[]
  for(const entry of before)if(await intact(entry))valid.push(entry)
  if(newDirectory && valid[0]?.directory!==newDirectory)return
  const expired=valid.slice(keep)
  if(!expired.length)return {removed:0,verified:valid.length}
  const packet={keep,verified:valid.length,skipped:before.length-valid.length,
    remove:expired.map(({directory,created,bytes,digest})=>({directory,created,bytes,digest}))}
  if(await confirm(packet)!==true)return {removed:0,verified:valid.length}
  assert.deepEqual(await copies(root),before,'Backup inventory changed.')
  for(const entry of valid.slice(0,keep))assert(await intact(entry),'Retained backup changed.')
  for(const entry of expired){
    assert(await intact(entry),'Expired backup changed.')
    await rm(entry.directory,{recursive:true})
  }
  return {removed:expired.length,verified:valid.length}
}

const desktopRoot=()=>join(homedir(),'.local/share/engineer-factory/desktop')

function desktopRetention(root){
  if(root!==desktopRoot())return
  try{
    const {keep}=read(join(homedir(),'.config/engineer-factory/backup-retention.json'))
    if(Number.isInteger(keep) && keep>=2 && keep<=100)return keep
  }catch{ /* Missing or unreadable policy never authorizes deletion. */ }
}

export function backupState(root,confirm,{reuse=root===desktopRoot()}={}){
  return locked(root,async()=>{
    const snapshot=await inventory(root)
    if(reuse){
      const latest=(await copies(root))[0]
      if(latest?.digest===snapshot.digest && await intact(latest)){
        if(await confirm({...latest,reused:true})!==true)return null
        assert.deepEqual(await inventory(root),snapshot)
        return {...latest,reused:true}
      }
    }
    const receipt={root,version:manifest.version,created:new Date().toISOString(),...snapshot}
    if(await confirm({...receipt})!==true)return null
    const {directory}=await duplicate(root,root,snapshot)
    try{
      assert.deepEqual(await inventory(root),snapshot)
      await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600})
    }catch(error){
      await rm(directory,{recursive:true,force:true})
      throw error
    }
    // Keep the service lock through rotation. Never roll back a completed copy
    // if maintenance fails after its receipt has been written.
    const keep=desktopRetention(root)
    if(keep)await rotateVerified(root,keep,()=>desktopRetention(root)===keep,directory)
    return {...receipt,directory}
  })
}

// Linux RENAME_EXCHANGE leaves both trees in place even across process interruption.
function exchange(a,b){
  execFileSync('/usr/bin/python3',['-I','-c',[
    'import ctypes, os, sys',
    'swap=ctypes.CDLL(None,use_errno=True).renameat2',
    'if swap(-100,os.fsencode(sys.argv[1]),-100,os.fsencode(sys.argv[2]),2):',
    '    raise OSError(ctypes.get_errno(),"Atomic exchange failed")',
  ].join('\n'),a,b],{stdio:'ignore'})
}

export function restoreState(root,directory,confirm){
  return locked(root,async()=>{
    assert(dirname(directory)===dirname(root) && directory.startsWith(join(dirname(root),'factory-copy-')))
    await privateDirectory(directory)
    const receiptFile=join(directory,'receipt.json')
    assert((await lstat(receiptFile)).isFile())
    const receipt=read(receiptFile)
    assert.equal(receipt.root,root)
    const source=join(directory,'state')
    const saved=await inventory(source)
    assert.equal(saved.digest,receipt.digest)
    const current=await inventory(root)
    assert.equal(current.protectedDigest,saved.protectedDigest,'Protected state changed.')
    if(await confirm({root,directory,version:receipt.version,from:current.digest,to:saved.digest,bytes:saved.bytes})!==true)return null
    const copy=await duplicate(root,source,saved)
    const previous={root,version:manifest.version,created:new Date().toISOString(),...current}
    let swapping=false
    try{
      await writeFile(join(copy.tree,'server.lock'),JSON.stringify({pid:process.pid,origin:'offline-maintenance'}),{flag:'wx',mode:0o600})
      assert.deepEqual(await inventory(root),current)
      assert.deepEqual(await inventory(copy.tree),saved)
      swapping=true
      exchange(root,copy.tree)
      await unlink(join(copy.tree,'server.lock'))
      await writeFile(join(copy.directory,'receipt.json'),JSON.stringify(previous),{flag:'wx',mode:0o600})
      return {previous:copy.directory,restored:saved.digest}
    }catch(error){
      if(!swapping)await rm(copy.directory,{recursive:true,force:true})
      throw error
    }
  })
}
