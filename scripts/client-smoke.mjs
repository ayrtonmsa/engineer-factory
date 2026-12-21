// Use a fresh profile and real client CLIs, without account or model calls.
import {mkdtempSync,mkdirSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {discover,createClient,connectClient,revokeClient} from '../factory/client-setup.mjs'

const bins=discover()
for(const key of Object.keys(process.env))if(!['PATH','LANG','TZ'].includes(key))delete process.env[key]
const home=mkdtempSync(join(tmpdir(),'factory-client-'))
for(const [key,path] of Object.entries({HOME:home,CODEX_HOME:join(home,'.codex'),CLAUDE_CONFIG_DIR:join(home,'.claude'),
  XDG_CONFIG_HOME:join(home,'config'),XDG_DATA_HOME:join(home,'data'),XDG_CACHE_HOME:join(home,'cache')})){
  process.env[key]=path
  mkdirSync(path,{recursive:true})
}
const data=join(home,'factory')
const child=spawn(process.execPath,[join(import.meta.dirname,'../factory/server.mjs')],{cwd:home,env:{PATH:process.env.PATH,HOME:home,
  ENGINEER_FACTORY_PORT:String(30000+Math.floor(Math.random()*25000)),ENGINEER_FACTORY_DATA:data},stdio:'inherit'})
try{
  for(let i=0;i<100 && !existsSync(join(data,'session.json'));i++)await delay(100)
  assert(existsSync(join(data,'session.json')))
  for(const kind of ['codex','claude','agy']){
    const cli=(...args)=>execFileSync(bins[kind],['mcp',...args],{cwd:home,encoding:'utf8',stdio:'pipe',timeout:30000})
    const add=name=>cli('add',...(kind==='claude'?['-s','user']:[]),name,...(kind==='agy'?[]:['--']),'/bin/true')
    const name=createClient(data,kind)
    add('unrelated')
    assert((await connectClient(data,name,bins)).automatic)
    await connectClient(data,name,bins)
    cli('remove',...(kind==='claude'?['-s','user']:[]),name)
    await connectClient(data,name,bins)
    assert(revokeClient(data,name,bins))
    assert.match(cli(...(kind==='agy'?['list']:['get','unrelated'])),/\/bin\/true/)
    console.log(kind,'add, verify, repair, remove and preserve passed')
  }
  const plugin=await connectClient(data,createClient(data,'plugin'),bins)
  const result=execFileSync(bins.claude,['plugin','validate',join(plugin.plugin,'..')],{cwd:home,encoding:'utf8',stdio:'pipe'})
  assert.match(result,/valid/i)
  const listed=execFileSync(plugin.plugin,['mcp','list'],{cwd:home,encoding:'utf8',timeout:30000,stdio:'pipe'})
  assert.match(listed,/engineer-factory-.*Connected/)
  console.log('Claude plugin validation and live MCP handshake passed')
}finally{
  if(child.exitCode===null){child.kill();await once(child,'exit')}
}
