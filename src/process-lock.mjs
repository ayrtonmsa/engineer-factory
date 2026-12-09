import { openSync, closeSync, writeFileSync, readFileSync, unlinkSync, mkdirSync, rmdirSync } from 'node:fs'
import { assert } from './files.mjs'

export function acquireProcessLock(path, origin) {
  const create = () => { const handle = openSync(path,'wx',0o600); writeFileSync(handle,JSON.stringify({pid:process.pid,origin}));closeSync(handle) }
  try { create(); return } catch(error) { if(error.code!=='EEXIST') throw error }
  const recovery=path+'.recovery'
  // Serialize stale-lock recovery. Never delete a lock whose owner may still exist.
  mkdirSync(recovery,{mode:0o700})
  try {
    const owner=JSON.parse(readFileSync(path,'utf8'))
    assert(Number.isInteger(owner.pid)&&owner.pid>0,'Invalid server lock; inspect it manually.')
    let absent=false
    try {process.kill(owner.pid,0)} catch(error) {if(error.code==='ESRCH')absent=true;else throw error}
    assert(absent,'Another server process still owns this data directory.')
    unlinkSync(path)
    create() // Exclusive creation also protects against a normal startup racing recovery.
  }finally{rmdirSync(recovery)}
}
