import {realpathSync,lstatSync} from 'node:fs'
import {assert,digest,safePath,textFile} from '../src/files.mjs'
import {buildProposal,decideProposal} from '../src/proposals.mjs'
import {skillRootPrefixes} from '../src/skill-paths.mjs'
import {snapshot} from '../src/projects.mjs'
import {secret} from '../src/workspace-context.mjs'

function validPath(roots,path){
  return typeof path==='string' && roots.some(dir=>path.startsWith(dir+'/') &&
    /^[a-z0-9][a-z0-9-]{0,79}\/SKILL\.md$/.test(path.slice(dir.length+1)))
}

function source(app,id){
  const project=app.store.get('projects',id)
  const root=project.instructionsRoot
  assert(!project.instructionsRef && realpathSync(root)===root,'Select an editable instruction source.')
  const frozen=snapshot(project)
  const roots=skillRootPrefixes.map(prefix=>prefix.slice(0,-1)).filter(path=>project.instructionPaths.includes(path))
  const files=frozen.files.filter(file=>validPath(roots,file.path))
  return {project,root,roots,files,revision:digest([id,root,project.instructionPaths,frozen.digest])}
}

export function editSkill(app,operation,input){
  const {project,root,roots,files,revision}=source(app,input.id)
  if(operation==='list')return {root,roots,paths:files.map(file=>file.path),revision}
  assert(input.revision===revision,'Skill source changed. Reopen the editor.')
  const path=input.path
  assert(validPath(roots,path),'Choose a skill in the configured source.')
  const target=safePath(root,path)
  const stat=lstatSync(target,{throwIfNoEntry:false})
  assert(!stat || (stat.isFile() && stat.nlink===1 && stat.size<1024*1024),'Unsupported skill file.')
  const before=textFile(target)
  assert(before===null || (files.some(file=>file.path===path && file.content===before) && !secret.test(before)),'Unavailable skill.')
  if(operation==='read')return {before}
  const content=input.content
  assert(typeof content==='string' && content.trim() && Buffer.byteLength(content)<1024*1024 &&
    !content.includes('\0') && !secret.test(content),'Use nonempty skill text without credentials.')
  const proposal=buildProposal({id:revision,target:'instructions'},project,root,{
    title:'Edit project skill',reason:'Local operator edit',changes:[{path,content}],
  })
  if(operation==='preview')return {root,path,before,after:content,digest:proposal.digest}
  assert(operation==='apply' && input.confirm===true && input.digest===proposal.digest,'Confirm the exact skill edit.')
  const release=app.workflows.resourceLock(root)
  try{
    // Use the proposal writer and its recovery journal without inventing a model activity.
    const ledger={put:(_,record)=>app.store.put('skill-edits',record)}
    const result=decideProposal(ledger,proposal,'approve',input.digest,'Local skill edit')
    return {id:result.id,status:result.status,path,digest:proposal.digest}
  }finally{release()}
}
