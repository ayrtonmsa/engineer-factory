import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {providerRuntimes} from './provider-runtimes.mjs'

// No inference from percentages, reset times or a successful login. Personal
// plans may consume paid credits after the ordinary allowance runs out.
export function allowanceBlock(snapshot) {
  const quota=snapshot?.rateLimits
  if(snapshot?.ordinaryUsageAllowed===false || quota?.spendControlReached===true || quota?.rateLimitReachedType)
    return 'included_usage_exhausted'
  if(snapshot?.ordinaryUsageAllowed!==true || !['free','go','plus','pro','prolite','promax'].includes(quota?.planType))
    return 'included_usage_unverified'
  const credits=quota.credits
  if(credits?.hasCredits===true || credits?.unlimited===true) return 'credit_usage_possible'
  if(credits?.hasCredits!==false || credits.unlimited!==false || typeof credits.balance!=='string' ||
    !/^0+(?:\.0+)?$/.test(credits.balance)) return 'credit_balance_unverified'
  return null
}

// Use the executor's CLI, account and neutral directory. No model thread,
// prompt, account ID, balance or raw provider output enters the application.
export async function checkCodexAllowance(env,cwd,signal,fileAuth=false,cli=providerRuntimes.codexCli()) {
  const args=fileAuth?['-c','cli_auth_credentials_store="file"']:[]
  const child=spawn(process.execPath,[cli,...args,'app-server'],{
    cwd,env,signal,timeout:12000,stdio:['pipe','pipe','ignore'],
  })
  child.stdin.on('error',()=>{})
  child.on('error',()=>child.stdout.destroy())
  const send=(id,method,params)=>child.stdin.write(JSON.stringify({id,method,params})+'\n')
  let reason='included_usage_unverified'
  try {
    send(1,'initialize',{clientInfo:{name:'engineer_factory',version:'0.1.0'}})
    let initialized=false
    for await(const line of createInterface({input:child.stdout})) {
      const reply=JSON.parse(line)
      if(reply.error) break
      if(!initialized && reply.id===1 && reply.result) {
        initialized=true
        send(2,'account/rateLimits/read',{})
      } else if(initialized && reply.id===2) {
        reason=allowanceBlock(reply.result)
        break
      }
    }
  } catch { /* Avoid disclosing raw responses and environment details. */ }
  finally {child.stdin.end();child.kill()}
  signal?.throwIfAborted()
  if(reason) throw Object.assign(new Error('Codex: '+reason),{allowanceReason:reason})
}
