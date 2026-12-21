// Runs inside a private mount namespace. Only this driver serializes artifacts.
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, lstatSync, readFileSync } from 'node:fs'

const slug=process.argv[2]
const output='/tmp/codex-agent-context-kit/'+slug+'/output'
mkdirSync(output,{recursive:true})
const run=spawnSync(process.execPath,['--permission','--allow-fs-read=/workspace','--allow-fs-read=/builder.mjs',
  '--allow-fs-read='+output,'--allow-fs-write='+output,'--max-old-space-size=256',
  '/builder.mjs','/workspace',slug],{env:{ENGINEER_FACTORY_CONTEXT_OUTPUT:output},stdio:'ignore',timeout:30000,killSignal:'SIGKILL'})
if (run.status!==0) throw Error('Context builder failed.')
let bytes=0
const names=readdirSync(output).sort()
if (!names.length || names.length>64) throw Error('Unexpected context file count.')
const artifacts=names.map(name=>{
  if (!/^[a-zA-Z0-9][\w.-]*\.(md|json)$/.test(name)) throw Error('Unsupported context artifact.')
  const path=output+'/'+name, stat=lstatSync(path)
  bytes+=stat.size
  if (!stat.isFile() || bytes>16*1024*1024) throw Error('Invalid context artifact or size.')
  return {name,content:new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path))}
})
process.stdout.write(JSON.stringify(artifacts))
