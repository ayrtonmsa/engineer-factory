import { dirname,join,resolve } from 'node:path'
import {fileURLToPath} from 'node:url'
import {readFileSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {cases} from './fixtures.mjs'
import {readiness,reviewCase} from './pilot.mjs'
import {digest} from '../src/files.mjs'
import {diskPreview} from './operations.mjs'
import {templateRevision} from './templates.mjs'

const product=dirname(dirname(fileURLToPath(import.meta.url)))
const root=resolve(process.env.ENGINEER_FACTORY_DATA || process.env.ENGINEER_LOOP_DATA || join(product,'.data'))
const [command,arg,item]=process.argv.slice(2)
const print=data=>process.stdout.write(JSON.stringify(data,null,2)+'\n')
const controller=new AbortController()
process.once('SIGINT',()=>controller.abort())
const records=collection=>readdirSync(join(root,collection)).filter(n=>n.endsWith('.json')).map(n=>JSON.parse(readFileSync(join(root,collection,n),'utf8')))
async function application(command,input){
  const session=JSON.parse(readFileSync(join(root,'session.json')))
  const res=await fetch(session.origin+'/api/command',{method:'POST',headers:{'Content-Type':'application/json','X-Engineer-Token':session.token},body:JSON.stringify({command,input})})
  const value=await res.json()
  if(!res.ok)throw Error(value.error)
  return value
}
if(command?.startsWith('factory.archive-')){
  const {archiveCommand}=await import('./recovery-archive.mjs')
  print(await archiveCommand(root,command,JSON.parse(readFileSync(arg))))
}else if(command==='factory.providers'){
  print(await Promise.all(['codex','gemini','claude'].map(provider=>readiness(provider,tmpdir(),controller.signal))))
}else if(command==='factory.cases')print(cases.map(({id,path})=>({id,path})))
else if(command==='factory.review'){
  const ids=item==='all'?cases.map(c=>c.id):[item||'limit-coverage']
  for(const id of ids){
    const result=await reviewCase(arg,id,root,controller.signal)
    print(result)
    if(result.status==='blocked'||result.status==='failed'||result.status==='interrupted'){process.exitCode=1;break}
  }
}else if(command==='factory.disk-preview'){
  if(!/^[a-zA-Z0-9_-]+$/.test(arg||''))throw Error('Select a registered workspace ID.')
  print(diskPreview({get:(collection,id)=>JSON.parse(readFileSync(join(root,collection,id+'.json'))),list:records},arg))
}else if(command==='factory.worktrees'){
  const workspaces=records('workspaces'),tasks=records('tasks')
  print(records('projects').map(p=>{
    const output=execFileSync('git',['-C',p.repository,'worktree','list','--porcelain','-z'],{encoding:'utf8'})
    return {project:p.name,worktrees:output.trim().split('\0\0').filter(Boolean).map(entry=>{
      const fields=entry.split('\0'),path=fields[0].slice(9)
      const workspace=workspaces.find(w=>w.path===path&&w.projectId===p.id)
      return {path,head:fields.find(s=>s.startsWith('HEAD '))?.slice(5),branch:fields.find(s=>s.startsWith('branch '))?.slice(7),activities:workspace?tasks.filter(t=>t.workspaceId===workspace.id).map(t=>({id:t.id,status:t.status})):[],cleanup:'inventory_only'}
    })}
  }))
}else if(command==='factory.template-save'){
  const input=JSON.parse(readFileSync(arg))
  const {id,value:template}=templateRevision(input)
  const dir=join(root,'factory-templates')
  mkdirSync(dir,{recursive:true,mode:0o700})
  try{writeFileSync(join(dir,id+'.json'),JSON.stringify(template),{flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e}
  print({id,...template})
}else if(command==='factory.template-create'){
  if(!/^[a-f0-9]{64}$/.test(arg))throw Error('Invalid template revision.')
  const template=JSON.parse(readFileSync(join(root,'factory-templates',arg+'.json')))
  if(templateRevision(template).id!==arg)throw Error('Template changed.')
  const input=JSON.parse(readFileSync(item))
  const task=await application('task.create',{...input,profile:template.profile,factoryTemplateId:arg})
  print({task:task.id,status:task.status,template:arg})
}else await import('../src/cli.mjs')
