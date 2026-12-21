import {lstatSync,readdirSync,readlinkSync,realpathSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {safePath} from '../src/files.mjs'
const categories=['node_modules','dist','build','__pycache__']
function processes(root){
  const matches=[]
  for(const pid of readdirSync('/proc').filter(n=>/^\d+$/.test(n))){
    try{const cwd=readlinkSync('/proc/'+pid+'/cwd');if(cwd===root||cwd.startsWith(root+'/'))matches.push(Number(pid))}catch{}
  }
  return matches
}
function size(root){
  const seen=new Set(),stack=[root]
  let logicalBytes=0,singleLinkAllocatedBytes=0,sharedAllocatedBytes=0,protectedFiles=0,entries=0
  const device=lstatSync(root).dev
  while(stack.length){
    const path=stack.pop(),s=lstatSync(path)
    if(++entries>250000)throw Error('Inventory entry limit exceeded')
    if(s.dev!==device)throw Error('Mount boundary in selected category')
    if(/(^|\/)(\.env(?:\..*)?|\.git|\.ssh|credentials(?:\.json)?|auth\.json)$|\.(?:db|sqlite3?|pem|key)$/i.test(path))protectedFiles++
    if(s.isDirectory()){for(const n of readdirSync(path))stack.push(join(path,n));continue}
    if(!s.isFile())continue
    logicalBytes+=s.size
    const key=s.dev+':'+s.ino
    if(seen.has(key))continue
    seen.add(key)
    if(s.nlink===1)singleLinkAllocatedBytes+=s.blocks*512
    else sharedAllocatedBytes+=s.blocks*512
  }
  return {entries,logicalBytes,singleLinkAllocatedBytes,sharedAllocatedBytes,protectedFiles}
}
export function diskPreview(store,workspaceId){
  const workspace=store.get('workspaces',workspaceId),root=realpathSync(workspace.path)
  const git=args=>execFileSync('git',['-C',root,...args],{encoding:'utf8',maxBuffer:3000000,timeout:30000})
  if(realpathSync(git(['rev-parse','--show-toplevel']).trim())!==root)throw Error('Workspace root changed')
  const states=store.list('tasks').filter(t=>t.workspaceId===workspaceId).map(t=>({id:t.id,status:t.status,organization:t.organization?.state}))
  const inUse=processes(root)
  const changed=git(['status','--porcelain=v1','-z','--untracked-files=normal']).length>0
  return {mode:'dry_run',workspaceId,branch:git(['rev-parse','--abbrev-ref','HEAD']).trim(),changed,modifiedAt:lstatSync(root).mtime.toISOString(),processesWithCwd:inUse,
    activities:states,categories:categories.flatMap(name=>{
      const candidate=join(root,name)
      const stat=lstatSync(candidate,{throwIfNoEntry:false})
      if(!stat)return []
      if(!stat.isDirectory()||stat.isSymbolicLink())return [{name,status:'protected_path'}]
      try{
        const metrics=size(safePath(root,name))
        const tracked=Boolean(git(['ls-files','-z','--',name]))
        const active=states.some(t=>!['closed','archived'].includes(t.organization)&&!['completed'].includes(t.status))
        return [{name,...metrics,status:tracked||changed||inUse.length||active||metrics.protectedFiles?'preserve':'requires_content_review'}]
      }catch{return [{name,status:'unverified_preserve'}]}
    })}
}
