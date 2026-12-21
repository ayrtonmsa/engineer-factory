import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { application } from '../src/application.mjs'
import { git } from '../src/files.mjs'

export function makeSut(t) {
  const root=mkdtempSync(join(tmpdir(),'factory-context-test-')),repo=join(root,'repo')
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  mkdirSync(repo);git(repo,['init','-b','main'])
  git(repo,['config','--local','user.name','Test'])
  git(repo,['config','--local','user.email','t@example.invalid'])
  const write=(path,text)=>{mkdirSync(join(repo,path,'..'),{recursive:true});writeFileSync(join(repo,path),text)}
  write('AGENTS.md','Fixture');write('package.json','{}')
  write('.codex/skills/repo-pr-write/SKILL.md','Read `.github/pull_request_template.md`.')
  write('.codex/skills/repo-agent-context/SKILL.md','Generate context')
  const builder='.codex/skills/repo-agent-context/scripts/build-context.mjs'
  write(builder,`import fs from 'node:fs';
    const root=process.argv[2],out='/tmp/codex-agent-context-kit/'+process.argv[3]+'/output';
    if(fs.existsSync(root+'/.env') || process.env.HOME)process.exit(2);
    let writable=true;try{fs.writeFileSync(root+'/changed.md','x')}catch{writable=false}
    if(writable)process.exit(3);
    fs.mkdirSync(out,{recursive:true});fs.writeFileSync(out+'/context-pack.md',fs.readFileSync(root+'/package.json'))`)
  git(repo,['add','.']);git(repo,['commit','-m','fixture'])
  const app=application({root:join(root,'data'),origin:'http://localhost'});t.after(()=>app.close())
  const project=app.projects.save({repository:repo,instructionsRoot:repo})
  return {repo,write,app,project,builder}
}
