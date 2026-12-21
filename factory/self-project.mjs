import {snapshot} from '../src/projects.mjs'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {assert,digest,readJson,safePath} from '../src/files.mjs'

const required=['repo-plan','repo-execute','repo-simplify','repo-quality','repo-code-review','repo-delivery-understanding',
  'repo-worktree','repo-commit','repo-pr-write','repo-qna']
const product=dirname(import.meta.dirname)
const manifest=join(product,'self-source.json')
export const installed=existsSync(manifest)

function privateSource(root){
  const files=readJson(manifest)
  const repository=mkdtempSync(join(root,'factory-source-'))
  for(const [name,hash] of Object.entries(files)){
    const bytes=readFileSync(safePath(product,name))
    assert(digest(bytes)===hash,'Installed source verification failed.')
    const path=safePath(repository,name)
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    writeFileSync(path,bytes,{flag:'wx',mode:name.startsWith('packaging/')?0o700:0o600})
  }
  const git=(...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{
    cwd:repository,timeout:30000,stdio:'pipe',env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'}})
  git('init','--template=','-b','main')
  git('add','--',...Object.keys(files))
  git('-c','user.name=Engineer Factory','-c','user.email=local@example.invalid','commit','-m','Installed source baseline')
  return repository
}

export async function selfProject(app,register=false){
  const {store}=app
  const saved=store.path('settings','self-project')
  let projectId=existsSync(saved)?readJson(saved).projectId:null
  if(!projectId){
    if(!register)return {registered:false}
    const repository=installed?privateSource(store.root):realpathSync(product)
    assert(existsSync(join(repository,'.git')),'Select a Git checkout of Engineer Factory.')
    const existing=store.list('projects').find(item=>item.repository===repository)
    projectId=existing?.id ?? (await app.command('project.save',{name:'Engineer Factory',repository,
      instructionsRoot:repository,instructionPaths:['AGENTS.md','.codex/skills','docs/API_CONTRACT.md'],baseBranch:'main'})).id
    store.put('settings',{id:'self-project',projectId,source:installed?digest(readJson(manifest)):null})
  }
  const {skills,missing,digest:revision}=await app.command('project.operator-catalog',{id:projectId})
  const frozen=snapshot(store.get('projects',projectId))
  const names=skills.filter(skill=>{
    const content=frozen.files.find(file=>file.path===skill.path)?.content||''
    const declared=/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]+)$/.exec(content)
    return declared && /^name:\s*([a-z0-9-]+)\s*$/m.exec(declared[1])?.[1]===skill.name && declared[2].trim()
  }).map(skill=>skill.name)
  const gaps=[...new Set([...missing.map(item=>item.skill),...required.filter(name=>!names.includes(name))])]
  return {registered:true,projectId,skills:names,missing:gaps,ready:gaps.length===0,revision,
    updateAvailable:installed && readJson(saved).source!==digest(readJson(manifest))}
}
