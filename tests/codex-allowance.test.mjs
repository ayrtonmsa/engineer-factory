import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {allowanceBlock,checkCodexAllowance} from '../src/codex-allowance.mjs'

function makeSut(t) {
  const cwd=mkdtempSync(join(tmpdir(),'factory-allowance-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  const cli=join(cwd,'fake.mjs')
  const credits={hasCredits:false,unlimited:false,balance:'0.00'}
  const rateLimits={planType:'plus',credits}
  const snapshot={ordinaryUsageAllowed:true,rateLimits}
  const check=reply=>{
    writeFileSync(cli,`
      import {createInterface} from 'node:readline'
      import assert from 'node:assert/strict'
      assert.deepEqual(process.argv.slice(2),['-c','cli_auth_credentials_store="file"','app-server'])
      const methods=['initialize','account/rateLimits/read']
      for await(const line of createInterface({input:process.stdin})){
        const {id,method}=JSON.parse(line)
        assert.equal(method,methods.shift())
        console.log(JSON.stringify(id===1?{id,result:{}}:{id,...${JSON.stringify(reply)}}))
      }
    `)
    return checkCodexAllowance({PATH:process.env.PATH},cwd,undefined,true,cli)
  }
  return {snapshot,rateLimits,credits,check}
}
test('Codex requires explicit included usage and an unambiguous zero balance',async t=>{
  const {snapshot,rateLimits,credits,check}=makeSut(t)
  await check({result:snapshot})
  for(const entry of [undefined,null,{}, {...snapshot,ordinaryUsageAllowed:false},{...snapshot,ordinaryUsageAllowed:null}])
    assert.ok(allowanceBlock(entry))
  for(const value of [null,{}, {...credits,hasCredits:true},{...credits,balance:'1'},{...credits,unlimited:true},{...credits,balance:''}])
    assert.ok(allowanceBlock({...snapshot,rateLimits:{...rateLimits,credits:value}}))
  for(const entry of [{planType:'unknown'},{spendControlReached:true},{rateLimitReachedType:'limit'}])
    assert.ok(allowanceBlock({...snapshot,rateLimits:{...rateLimits,...entry}}))
  await assert.rejects(check({error:{message:'private response'}}),{message:'Codex: included_usage_unverified'})
  await assert.rejects(check({result:{...snapshot,ordinaryUsageAllowed:false}}),/included_usage_exhausted/)
})
