import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'
import {join} from 'node:path'
import {readdirSync,readFileSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'

const mode=process.argv[2]
if(mode){
  assert(['--first-boot','--after-reboot'].includes(mode))
  assert(readFileSync('/proc/cmdline','utf8').split(/\s+/).includes('factory.reboot_fixture=1'))
  assert.equal(process.env.ENGINEER_FACTORY_DATA,'/home/ubuntu/.local/share/engineer-factory/desktop')
}else assert.equal(process.env.ENGINEER_FACTORY_DATA,'/home/ubuntu/desktop')
const root=join(process.env.ENGINEER_FACTORY_DATA,'clients')
const name=readdirSync(root).find(key=>key.startsWith('engineer-factory-'))
const client=new Client({name:'onboarding-test',version:'1.0.0'})
await client.connect(new StdioClientTransport({command:join(root,name,'mcp'),...(mode?{}:{env:process.env})}))
async function call(name,args={}){
  const result=await client.callTool({name:'factory_'+name,arguments:args})
  assert(!result.isError,result.content[0].text)
  return JSON.parse(result.content[0].text)
}
try {
  const saved=join(root,'fixture-project')
  if(mode==='--after-reboot'){
    const projectId=readFileSync(saved,'utf8')
    const {projects}=await call('onboard')
    assert.deepEqual(projects.map(row=>row.id),[projectId])
    assert((await call('catalog',{projectId})).skills.length>=2)
    const decision=await client.callTool({name:'factory_select',arguments:{}})
    assert(decision.isError && decision.content[0].text.includes('cancelled'))
    console.log('MCP restored the project and handled local cancellation')
  }else{
    assert.deepEqual((await call('onboard')).projects,[])
    const {projectId}=await call('register')
    assert.equal((await call('onboard')).projects[0].id,projectId)
    assert((await call('catalog',{projectId})).skills.length>=2)
    if(mode)writeFileSync(saved,projectId,{flag:'wx',mode:0o600})
    console.log('Graphical first connection and MCP registration passed')
  }
}finally{await client.close()}
