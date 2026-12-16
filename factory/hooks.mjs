import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {fileURLToPath} from 'node:url'
import {safePath,assert,digest} from '../src/files.mjs'

const bridge=fileURLToPath(new URL('../src/hook-dispatch.mjs',import.meta.url))
// Compile lifecycle guidance against a local copy of the exact comparison.
// No provider-specific hook command or live project configuration is executed.
export function createHookCache(collect = hookContext){
  const entries = new Map()
  return (repository,packet,pkg) => {
    if(!pkg)return {digest:null,observations:[],unmapped:[]}
    const key=digest(['snapshot-review-v1',repository,packet.projectId,packet.mergeBase,packet.head,packet.instructionDigest,pkg.digest])
    if(!entries.has(key)){
      const evidence=collect(repository,packet,pkg)
      if(entries.size>=64)entries.delete(entries.keys().next().value)
      entries.set(key,evidence)
    }
    return structuredClone(entries.get(key))
  }
}

export function hookContext(repository,packet,pkg){
  if(!pkg)return {digest:null,observations:[],unmapped:[]}
  const dir=mkdtempSync(join(tmpdir(),'engineer-factory-hooks-'))
  try{
    const started=performance.now()
    const cwd=join(dir,'checkout'),bundle=join(dir,'bundle'),state=join(dir,'state')
    const run=args=>execFileSync('git',['-c','core.hooksPath=/dev/null',...args],{stdio:'pipe',timeout:60000,env:{PATH:process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1'}})
    run(['clone','--local','--no-hardlinks','--no-checkout','--',repository,cwd])
    run(['-C',cwd,'checkout','--detach',packet.mergeBase])
    run(['-C',cwd,'read-tree','--reset','-u',packet.head])
    mkdirSync(bundle);mkdirSync(state)
    for(const file of pkg.scripts){const path=safePath(bundle,file.path);mkdirSync(dirname(path),{recursive:true});writeFileSync(path,file.content,{flag:'wx'})}
    writeFileSync(join(bundle,'.codex/hooks.json'),JSON.stringify({hooks:pkg.hooks}))
    const snapshotReview=pkg.scripts.some(file=>file.path==='.codex/hooks/snapshot-review.mjs')
    writeFileSync(join(dir,'context.json'),JSON.stringify({cwd,common:join(cwd,'.git'),bundle,state,snapshotReview}))
    const setupMs=Math.round(performance.now()-started)
    const observations=[]
    for(const [event,match,payload] of snapshotReview ? [['SnapshotReview','',{paths:packet.changes.map(change=>change.path),mergeBase:packet.mergeBase,head:packet.head}]] : [
      ['SessionStart','startup',{source:'startup'}],
      ['UserPromptSubmit','',{prompt:'$repo-code-review Review the supplied immutable comparison.'}],
      ['PostToolUse','apply_patch',{tool_name:'apply_patch',tool_input:{paths:packet.changes.map(c=>c.path)},source:'engineer_loop_proposal'}],
      ['Stop','',{stop_hook_active:false}],
    ]){
      for(const group of (snapshotReview ? [{hooks:[{timeout:20}]}] : pkg.hooks[event]||[])){
        if(group.matcher && group.matcher!=='*' && !(new RegExp(group.matcher)).test(match))continue
        const before=performance.now()
        const raw=execFileSync(process.execPath,[bridge,dir],{input:JSON.stringify({hook_event_name:event,session_id:'snapshot',...payload}),encoding:'utf8',timeout:group.hooks[0].timeout*1000,maxBuffer:64000,stdio:['pipe','pipe','pipe']})
        const output=raw.trim()?JSON.parse(raw):{}
        assert(output.continue!==false && output.decision!=='block','O hook bloqueou a comparação.')
        observations.push({event,durationMs:Math.round(performance.now()-before),source:'snapshot_preflight',advisory:output.systemMessage||output.hookSpecificOutput?.additionalContext||null})
      }
    }
    return {digest:pkg.digest,setupMs,observations,unmapped:Object.keys(pkg.hooks).filter(e=>!observations.some(row=>row.event===e))}
  }finally{rmSync(dir,{recursive:true,force:true})}
}
