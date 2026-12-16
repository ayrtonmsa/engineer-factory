// Offline only, with the same exclusive lock as the service. Never extract an imported archive.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {constants,createReadStream,readFileSync} from 'node:fs'
import {chmod,cp,lstat,mkdtemp,readdir,readlink,realpath,rm,statfs,unlink,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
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

async function duplicate(root,source,expected){
  const space=await statfs(dirname(root))
  assert(space.bavail*space.bsize>expected.bytes+16*1024*1024,'Insufficient space.')
  const directory=await mkdtemp(join(dirname(root),'factory-copy-'))
  const tree=join(directory,'state')
  try{
    await cp(source,tree,{recursive:true,verbatimSymlinks:true,preserveTimestamps:true,
      mode:constants.COPYFILE_FICLONE,filter:path=>!Array.from(transient).some(name=>path===join(source,name))})
    await chmod(tree,0o700)
    assert.deepEqual(await inventory(tree),expected)
    return {directory,tree}
  }catch(error){
    await rm(directory,{recursive:true,force:true})
    throw error
  }
}

export function backupState(root,confirm){
  return locked(root,async()=>{
    const snapshot=await inventory(root)
    const receipt={root,version:manifest.version,created:new Date().toISOString(),...snapshot}
    if(await confirm({...receipt})!==true)return null
    const {directory}=await duplicate(root,root,snapshot)
    try{
      assert.deepEqual(await inventory(root),snapshot)
      await writeFile(join(directory,'receipt.json'),JSON.stringify(receipt),{flag:'wx',mode:0o600})
      return {...receipt,directory}
    }catch(error){
      await rm(directory,{recursive:true,force:true})
      throw error
    }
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
