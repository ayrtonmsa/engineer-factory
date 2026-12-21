// Opt-in. Downloads public packages into a temporary test fixture only.
import test from 'node:test'
import assert from 'node:assert/strict'
import {writeFileSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {factoryApplication} from '../factory/application.mjs'
import {workspaceDigest} from '../src/files.mjs'
import {makeSut} from '../tests/parity-fixture.mjs'
import {managerIdentity} from '../src/workspace-dependencies.mjs'
test('real frozen dependencies with separate offline verification',async t=>{
 console.log((await managerIdentity('npm')).version)
 const {app:initial,task,project,root}=makeSut(t)
 initial.close()
 const app=factoryApplication({root:join(root,'data'),origin:'http://localhost'})
 t.after(()=>app.close())
 const manifest=JSON.stringify({name:'fixture',version:'1.0.0',private:true,devDependencies:{eslint:'9.39.1',typescript:'5.9.3'}})
 const save=(file,data)=>writeFileSync(join(task.cwd,file),data)
 save('package.json',manifest)
 execFileSync(process.execPath,[join(process.execPath,'../npm'),'i','--package-lock-only','--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org','--fetch-retries=1'],{cwd:task.cwd,env:{HOME:root,PATH:'/usr/bin:/bin'}})
 for(const file of ['package.json','package-lock.json'])writeFileSync(join(project.repository,file),readFileSync(join(task.cwd,file)))
 save('eslint.config.mjs','export default [{files:["**/*.mjs","**/*.ts"],rules:{"no-undef":"error"}}]')
 save('check.mjs',`import {networkInterfaces} from 'node:os'
 import {existsSync} from 'node:fs'
 import assert from 'node:assert/strict'
 assert.deepEqual(Object.keys(networkInterfaces()).filter(n=>n!=='lo'),[])
 assert.equal(existsSync('.git'),false)
 assert.ok(existsSync('node_modules/typescript/package.json'))`)
 save('types.ts','const answer = 42')
 const baseline=workspaceDigest(task.cwd)
 app.store.put('tasks',{...task,status:'ready_for_manual_review',baseline,finalDigest:baseline,results:[{stage:'review',baseline,result:{summary:'review'}}]})
 await app.command('project.test-recipes',{id:project.id,recipes:{isolated:{command:'node',args:['--test','check.mjs']},typecheck:{command:'./node_modules/.bin/tsc',args:['--noEmit','types.ts']}}})
 const input={projectId:project.id,id:task.id}
 const plan=await app.command('task.install-preview',{id:task.id,independent:true})
 await app.command('task.install-approve',{id:task.id,independent:true,digest:plan.digest,note:'Fixture npm ci'})
 const {digest}=await app.command('verification.preview',input)
 const result=await app.command('verification.run',{...input,digest,confirm:true})
 assert.match(result.preview.revision,/^[0-9a-f]{40,64}$/)
 console.log(result.preview.revision,result.results.map(({mode,status,reason})=>({mode,status,reason})))
 assert.deepEqual(result.results.map(x=>[x.mode,x.status]),[['eslint','passed'],['isolated','passed'],['typecheck','passed']])
})
