import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { providerRuntimes } from '../src/provider-runtimes.mjs'
import { hookPackage, projectChangeHook, prepareAgentHooks } from '../src/agent-hooks.mjs'
import { Model } from '../src/model.mjs'
import { git } from '../src/files.mjs'

async function makeNativeModel(t, root) {
  const {Codex} = await providerRuntimes.loadSdk()
  const server = createServer((request,response)=>{
    request.resume()
    request.on('end',()=>{
      const item = {type:'message',role:'assistant',status:'completed',id:'msg_fixture',content:[{type:'output_text',text:'{}',annotations:[]}]}
      const completed = {id:'resp_fixture',object:'response',status:'completed',output:[item],usage:{input_tokens:5,output_tokens:2,total_tokens:7}}
      const stream = [
        {type:'response.created',response:{...completed,status:'in_progress',output:[]}},
        {type:'response.output_item.added',output_index:0,item:{...item,content:[]}},
        {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'{}'},
        {type:'response.output_item.done',output_index:0,item},
        {type:'response.completed',response:completed},
      ]
      response.writeHead(200,{'Content-Type':'text/event-stream'})
      response.end(stream.map(event=>'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join(''))
    })
  })
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve))
  t.after(()=>server.close())
  const local = {
    prepareCodex:()=>({env:{PATH:process.env.PATH,HOME:root,CODEX_HOME:root},cleanup(){}}),
    settings:()=>({codex:{mode:'isolated'}}),
  }
  const provider = {name:'Fixture',base_url:'http://127.0.0.1:'+server.address().port+'/v1',wire_api:'responses'}
  return new Model(root,local,opts=>new Codex({...opts,config:{...opts.config,model_provider:'fixture',model_providers:{fixture:provider}}}))
}

function makeSut(t) {
  const root = mkdtempSync(join(tmpdir(),'loop-agent-hooks-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cwd = join(root,'repo')
  mkdirSync(cwd)
  git(cwd,['init','-q'])
  const handler = {type:'command',command:'node .codex/hooks/dispatcher.mjs',timeout:10}
  const hooks = Object.fromEntries(['SessionStart','UserPromptSubmit','PostToolUse','Stop'].map(event=>[event,[{hooks:[handler]}]]))
  const pkg = hookPackage([
    {path:'.codex/hooks.json',content:JSON.stringify({hooks})},
    {path:'.codex/hooks/dispatcher.mjs',content:`import {readFileSync} from 'node:fs'
const input=JSON.parse(readFileSync(0))
if (input.cwd !== process.cwd()) throw Error('Wrong project')
console.log(JSON.stringify({systemMessage:'Fixture project context'}))`},
  ])
  return {pkg,cwd,root}
}

test('the hook bridge uses the selected SDK CLI and cleans up unavailable sessions', async t=>{
  const {pkg,cwd,root}=makeSut(t)
  const neutral=join(root,'executor')
  mkdirSync(neutral,{recursive:true})
  const cli=join(root,'fixture-cli.mjs')
  writeFileSync(cli,`import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
if(process.argv[2]!=='app-server')throw Error('Unexpected argument')
const sourcePath=join(process.env.CODEX_HOME,'hooks.json')
const {hooks}=JSON.parse(readFileSync(sourcePath,'utf8'))
for await(const line of createInterface({input:process.stdin})){
  const request=JSON.parse(line)
  if(request.method==='initialize')console.log(JSON.stringify({id:1,result:{}}))
  if(request.method==='hooks/list'){
    const entries=Object.values(hooks).flat().map((group,index)=>({sourcePath,command:group.hooks[0].command,enabled:true,key:String(index),currentHash:'fixture'}))
    console.log(JSON.stringify({id:2,result:{data:[{errors:[],hooks:entries}]}}))
  }
}`)
  const env={HOME:root,CODEX_HOME:root,PATH:''}
  const session=await prepareAgentHooks(pkg,cwd,neutral,env,()=>cli)
  try { assert.match(readFileSync(join(session.env.CODEX_HOME,'config.toml'),'utf8'),/trusted_hash = "fixture"/) }
  finally { session.cleanup() }
  await assert.rejects(prepareAgentHooks(pkg,cwd,neutral,env,()=>{throw Error('SDK unavailable')}),/SDK unavailable/)
  assert.equal(readdirSync(root).some(name=>name.startsWith('hook-run-')),false)
})

test('native SDK records actual callbacks and host application records its own change event', {timeout:30000}, async t=>{
  try { import.meta.resolve('@openai/codex-sdk') }
  catch(error) {
    if(error.code!=='ERR_MODULE_NOT_FOUND')throw error
    t.skip('Optional Codex SDK unavailable')
    return
  }
  if (spawnSync('bwrap',['--unshare-all','--ro-bind','/','/','--','/usr/bin/true']).status !== 0) {
    t.skip('Bubblewrap namespaces unavailable')
    return
  }
  const {pkg,cwd,root} = makeSut(t)
  const model = await makeNativeModel(t,root)
  const outcome = await model.run({agentHooks:pkg,cwd,project:{model:'fixture'},prompt:'Return an empty object.',schema:{type:'object',properties:{},additionalProperties:false}})
  assert.deepEqual(outcome.projectHooks.events.map(e=>e.event),['SessionStart','UserPromptSubmit','Stop'])
  assert.ok(outcome.projectHooks.events.every(e=>e.status==='completed'))
  const applied = projectChangeHook(pkg,cwd,root,{id:'proposal',taskId:'activity',changes:[{path:'example.txt'}]})
  assert.equal(applied.source,'proposal_applied')
  assert.equal(applied.status,'completed')
  assert.equal(applied.event,'PostToolUse')
})
