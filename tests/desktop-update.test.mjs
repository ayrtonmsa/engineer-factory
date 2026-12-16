import {architecture} from '../factory/release-updates.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {chmodSync,existsSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {prepareUpgrade,stopIdle} from '../factory/desktop-update.mjs'

function makeSut(t){
  const dir=mkdtempSync(join(tmpdir(),'update-fixture-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const source=join(dir,'guest package.deb')
  writeFileSync(source,'synthetic')
  const sha=createHash('sha256').update('synthetic').digest('hex')
  const state={current:'installed 0.1.4',plan:'Verified Engineer Factory 0.2.0~alpha.2 ('+architecture()+')\ninstall deps',opened:[]}
  const run=(overrides={})=>prepareUpgrade({source,sha,current:()=>state.current,
    simulate:()=>state.plan,confirm:()=>true,open:file=>state.opened.push(file),...overrides})
  return {state,source,sha,run,dir}
}

test('the system installer gets the reviewed private copy even if the download changes',async t=>{
  const {source,sha,run,state}=makeSut(t)
  let packet
  assert.equal(await run({confirm:details=>{
    packet=details
    writeFileSync(source,'replaced')
    return true
  }}),'opened')
  assert.deepEqual(packet,{from:'0.1.4',to:'0.2.0~alpha.2',preview:true,file:state.opened[0],sha256:sha,plan:state.plan})
  assert.notEqual(packet.file,source)
  assert.equal(readFileSync(packet.file,'utf8'),'synthetic')
})

for(const from of ['0.1.4','0.2.0~alpha.5'])test(`stable upgrade from ${from} requires a matching preview and confirmation`,async t=>{
  const {run,state,sha}=makeSut(t)
  state.current='installed '+from
  state.plan=`Verified Engineer Factory 0.2.0 (${architecture()})\ninstall deps`
  const expectedVersion='0.2.0'
  assert.equal(await run({expectedVersion:'0.2.1',confirm:()=>assert.fail()}),'invalid')
  assert.equal(await run({expectedVersion,confirm:()=>false}),'cancelled')
  assert.deepEqual(state.opened,[])
  let checks=0,reviewed
  assert.equal(await run({expectedVersion,simulate:()=>{checks++;return state.plan},confirm:packet=>{
    reviewed=packet.file
    assert.deepEqual(packet,{from,to:expectedVersion,preview:false,file:reviewed,sha256:sha,plan:state.plan})
    return true
  }}),'opened')
  assert.equal(checks,2)
  assert.deepEqual(state.opened,[reviewed])
  assert.equal(readFileSync(reviewed,'utf8'),'synthetic')
})

test('unsupported, busy, corrupt or cancelled updates leave the download untouched',async t=>{
  const {run,state,dir}=makeSut(t)
  assert.equal(await run({current:()=> 'not-installed'}),'missing')
  assert.equal(await run({sha:'a'.repeat(64),simulate:()=>assert.fail()}),'invalid')
  assert.equal(await run({confirm:()=>false}),'cancelled')
  await assert.rejects(run({simulate:()=>{throw Error('busy')}}),/busy/)
  assert.deepEqual(state.opened,[])
  assert.deepEqual(readdirSync(dir),['guest package.deb'])
})

for(const change of ['plan','current','package'])test('update approval expires on changed '+change,async t=>{
  const {run,state,dir}=makeSut(t)
  let reviewed
  assert.equal(await run({confirm:packet=>{
    reviewed=packet.file
    if(change==='package'){
      chmodSync(reviewed,0o600)
      writeFileSync(reviewed,'changed')
    }else state[change]+=' changed'
    return true
  }}),'changed')
  assert(!existsSync(reviewed))
  assert.deepEqual(state.opened,[])
  assert.deepEqual(readdirSync(dir),['guest package.deb'])
})

test('maintenance stops only a confirmed service that is still idle',async()=>{
  let stops=0
  const check=(values,accept)=>stopIdle({status:()=>({idle:values.shift()}),confirm:()=>accept,stop:()=>{stops++}})
  assert.equal(await check([false],true),'busy')
  assert.equal(await check([true],false),'cancelled')
  assert.equal(await check([true,false],true),'busy')
  assert.equal(stops,0)
  assert.equal(await check([true,true],true),'stopped')
  assert.equal(stops,1)
})
