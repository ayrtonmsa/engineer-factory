import {execFileSync} from 'node:child_process'
import {mkdirSync,mkdtempSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {assert,digest} from '../src/files.mjs'

const baseline = [
  '// Called before inserting one selection.',
  'export const canAdd = (count, max) => count < max',
  '// Checks the resulting count after insertion.',
  'export const withinCapacity = (count, max) => count < max + 1',
  '',
].join('\n')
const example = {
  branch:'develop',
  files:{
    'AGENTS.md':'Selections have a maximum capacity. Counts and capacities are nonnegative integers. Exactly max selections are valid.\n',
    'skills/repo-simplify/SKILL.md':'Check whether the approved change can be made simpler without changing behavior. Preserve the scope.\n',
    'skills/repo-delivery-understanding/SKILL.md':'Explain the boundary behavior, the test evidence and the remaining risks using the changed files.\n',
    'limit.js':baseline,
  },
  change:baseline.replace('count < max','count <= max').replace('count < max + 1','count <= max'),
}
export function examplePreview() {
  return {...structuredClone(example),digest:digest(example)}
}

export function createExample(app,input) {
  assert(input.confirm===true && input.digest===digest(example),'Confirm the displayed example revision.')
  // Allocate the destination internally. Never initialize a user-selected folder.
  const repository=mkdtempSync(join(app.store.root,'sample-'))
  const run = (...args)=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{
    cwd:repository,timeout:15000,stdio:'pipe',
    env:{PATH:process.env.PATH,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0'},
  })
  run('init','--template=','-b',example.branch)
  for(const [name,content] of Object.entries(example.files)){
    const path=join(repository,name)
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    writeFileSync(path,content,{flag:'wx',mode:0o600})
  }
  run('add','--',...Object.keys(example.files))
  run('-c','user.name=Factory Example','-c','user.email=example@example.invalid','commit','-m','Example capacity rules')
  writeFileSync(join(repository,'limit.js'),example.change)
  return app.command('project.save',{name:'Selection limits',repository,instructionsRoot:repository,
    instructionPaths:['AGENTS.md','skills'],baseBranch:example.branch})
}
