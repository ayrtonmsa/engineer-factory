import {executorEnvironment} from '../src/executor-environment.mjs'
import {checkCodexAllowance} from '../src/codex-allowance.mjs'
import {parseFinalAnswer} from '../src/review-output.mjs'
import {createInterface} from 'node:readline'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync,rmSync,mkdirSync,writeFileSync,symlinkSync,existsSync,readFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {extname,join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {providerRuntimes} from '../src/provider-runtimes.mjs'
import {digest} from '../src/files.mjs'
import {nativeEffort} from '../src/model-policy.mjs'
import {cases,inputFor,assess,schema} from './fixtures.mjs'

const exec=promisify(execFile)
const providers=['codex','gemini','claude','openai-compatible']
export function validateOpenAiCompatibleSettings(input={}){
  const rawBase=String(input.baseUrl||'').trim().replace(/\/+$/,'')
  const model=String(input.model||'').trim()
  const apiKeyEnv=String(input.apiKeyEnv||'').trim()
  if(!rawBase && !model && !apiKeyEnv)return null
  if(!rawBase || !model)throw Error('Provide both base URL and model for OpenAI-compatible endpoints.')
  let parsed
  try{parsed=new URL(rawBase)}catch{throw Error('Invalid OpenAI-compatible base URL.')}
  if(parsed.username || parsed.password)throw Error('Credentials must not be embedded in the base URL.')
  const loopback=['127.0.0.1','localhost','::1'].includes(parsed.hostname)
  if(parsed.protocol!=='https:' && !(parsed.protocol==='http:' && loopback))throw Error('Non-loopback OpenAI-compatible endpoints require HTTPS.')
  if(apiKeyEnv && !/^[A-Z_][A-Z0-9_]{0,127}$/.test(apiKeyEnv))throw Error('Invalid API key environment variable name.')
  return {baseUrl:rawBase,model,apiKeyEnv:apiKeyEnv||''}
}
export function readSavedOpenAiCompatible(root){
  if(!root)return null
  const file=join(root,'settings','openai-compatible.json')
  if(!existsSync(file))return null
  try{return validateOpenAiCompatibleSettings(JSON.parse(readFileSync(file,'utf8')))}catch{return null}
}
function openaiCompatibleIdentity({baseUrl,model}){
  return digest([baseUrl,model])
}
export class EndpointChangedError extends Error {
  constructor(){super('The authorized endpoint changed or is no longer configured.')}
}
function reviewEndpoint(root,identity){
  let config
  try{config=openaiCompatibleConfig(root)}catch(error){
    if(identity)throw new EndpointChangedError()
    throw error
  }
  if(identity && (!config || identity!==openaiCompatibleIdentity(config)))throw new EndpointChangedError()
  if(!config)throw Error('OpenAI-compatible endpoint is not configured.')
  return config
}
export function openaiCompatibleTarget(root){
  try{
    const config=openaiCompatibleConfig(root)
    return config ? {model:config.model,identity:openaiCompatibleIdentity(config)} : null
  }catch{return null}
}
function openaiCompatibleConfig(root){
  const envBase=(process.env.ENGINEER_FACTORY_OPENAI_BASE_URL||'').trim().replace(/\/+$/,'')
  const envModel=(process.env.ENGINEER_FACTORY_OPENAI_MODEL||'').trim()
  const envKey=(process.env.ENGINEER_FACTORY_OPENAI_API_KEY||'').trim()
  if(envBase || envModel){
    const validated=validateOpenAiCompatibleSettings({baseUrl:envBase,model:envModel})
    return validated ? {...validated,apiKey:envKey} : null
  }
  const saved=readSavedOpenAiCompatible(root)
  if(!saved)return null
  const apiKey=saved.apiKeyEnv ? (process.env[saved.apiKeyEnv]||'').trim() : ''
  return {...saved,apiKey}
}
const claudeSettings=hooks=>['--setting-sources','','--settings',JSON.stringify({disableAllHooks:!hooks,forceLoginMethod:'claudeai',disableClaudeAiConnectors:true,...(hooks && {hooks})})]
const personalEnv=()=>executorEnvironment(process.env,process.env.HOME)
function nativeExecutable(provider){
  return provider==='gemini'?'agy':'claude'
}
function runCli(provider,args,options){
  if(provider==='codex')return exec(process.execPath,[providerRuntimes.codexCli(),...args],options)
  return exec(nativeExecutable(provider),args,options)
}
// Only the graphical operator launches these fixed login commands. No MCP operation.
export async function desktopLogin(provider,run=runCli) {
  const modes=new Map([
    ['codex',['login']],
    ['claude',[...claudeSettings(),'auth','login','--claudeai']],
    ['gemini',['login']],
  ])
  if(!modes.has(provider))throw Error('Unknown login provider.')
  const cwd=mkdtempSync(join(tmpdir(),'factory-signin-'))
  try{
    const env=personalEnv()
    for(const key of ['WAYLAND_DISPLAY','XAUTHORITY'])if(process.env[key])env[key]=process.env[key]
    const child=run(provider,modes.get(provider),{cwd,env,timeout:300000,killSignal:'SIGKILL'})
    child.child?.stdin?.end()
    await child
    if(provider==='claude')resetClaudeAllowanceCache()
    return {status:'completed'}
  }catch(error){
    return {status:'blocked',reason:error.code==='ENOENT'?'cli_missing':'login_incomplete'}
  }finally{rmSync(cwd,{recursive:true,force:true})}
}
// Claude Code exits non-zero with a JSON result carrying the API status when the plan limit is hit.
export function claudeLimitReached(stdout) {
  try { const out = JSON.parse(String(stdout || '').trim().split('\n').at(-1)); return out?.is_error === true && out.api_error_status === 429 }
  catch { return false }
}
async function invoke(provider,args,env,cwd,signal,input,timeoutMs){
  const opts={env,cwd,signal,timeout:timeoutMs ?? (provider==='gemini'?510000:120000),maxBuffer:8_000_000,killSignal:'SIGKILL'}
  const proc=runCli(provider,args,opts)
  proc.child.stdin.on('error', () => {})
  proc.child.stdin.end(input)
  try { return (await proc).stdout.trim() }
  catch (cause) {
    // execFile errors include the command, prompt and stderr. Only a reported limit is surfaced.
    const error = new Error(provider === 'claude' && claudeLimitReached(cause.stdout) ? 'Claude subscription usage limit reached. Retry after it resets.' : provider + ' CLI failed.')
    error.code = cause.code
    throw error
  }
}
const geminiStderrTailBytes=8192
const geminiLimitReached=/\b(?:(?<!\bdisk\s+)quota(?: limit)?|usage limit)\s*:?\s*(?:(?:is|has been)\s+)?(?:exhausted|exceeded|reached|depleted)\b|\b(?:hit|reached|exceeded|exhausted)\s+(?:(?:your|the)\s+)?(?:(?:weekly|daily|monthly)\s+)?(?:quota|usage limit)\b|\bhit your limit\b|\bout of quota\b/i

// Stream NDJSON events line by line so multi-turn MCP tool reads never hit execFile maxBuffer.
async function invokeGeminiStream(args,env,cwd,signal,input,onEvent,qualityDeadline){
  if (qualityDeadline!==undefined) {
    signal?.throwIfAborted()
    if (!Number.isFinite(qualityDeadline)) throw Error('Invalid Gemini Quality deadline.')
    const remaining=qualityDeadline-performance.now()
    if (remaining<2000) throw Error('Insufficient time remaining for Gemini Quality.')
    const reserve=Math.min(30000,Math.max(1000,remaining*0.1))
    args[args.lastIndexOf('--print-timeout')+1]=Math.floor((remaining-reserve)/1000)+'s'
  }
  const child=spawn(nativeExecutable('gemini'),args,{env,cwd,signal,stdio:['pipe','pipe','pipe']})
  let stderrTail=Buffer.alloc(0)
  child.stderr.on('data',chunk=>{
    const tail=chunk.subarray(-geminiStderrTailBytes)
    const overflow=Math.max(0,stderrTail.length+tail.length-geminiStderrTailBytes)
    stderrTail=Buffer.concat([stderrTail.subarray(overflow),tail])
  })
  const watchdog=qualityDeadline===undefined ? 510000 : Math.max(0,qualityDeadline-performance.now())
  const timer=setTimeout(()=>child.kill('SIGKILL'),watchdog)
  const closed=new Promise(resolve=>{
    child.once('error',err=>resolve({ok:false,code:err?.code}))
    child.once('close',code=>resolve({ok:code===0,code}))
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  let result=null
  let status
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (!line.trim()) continue
      let event
      try { event=JSON.parse(line) } catch { continue }
      if (event.event==='step_update' && event.step_update?.step_type==='tool') {
        const info=event.step_update.tool_info
        const file=typeof info?.parameters?.Arguments?.path==='string' ? info.parameters.Arguments.path : undefined
        const phase=event.step_update.state==='DONE' ? 'completed' : event.step_update.state==='ERROR' ? 'failed' : undefined
        if (info?.name==='call_mcp_tool') onEvent?.({type:'activity',itemType:'mcp_tool_call',...(phase?{phase}:{}),...(file?{file}:{})})
      }
      if (event.event==='result') result=event.result
    }
    status=await closed
  } catch (cause) {
    child.kill('SIGKILL')
    const error=new Error('gemini CLI failed.')
    error.code=cause?.code
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (qualityDeadline!==undefined) {
    signal?.throwIfAborted()
    if (performance.now()>=qualityDeadline) throw Error('Gemini Quality deadline exceeded.')
  }
  if (!status.ok) {
    const limited=Number.isInteger(status.code) && geminiLimitReached.test(stderrTail.toString('utf8'))
    const error=new Error(limited ? 'Gemini usage limit reached. Retry after it resets.' : 'gemini CLI failed.')
    error.code=status.code
    throw error
  }
  return result
}
// Verbose streaming can echo image blocks far larger than the result limit.
// Consume each event as it arrives and retain only the final structured result.
async function invokeClaudeImages(args,env,cwd,signal,input,timeoutMs=120000) {
  const child=spawn(nativeExecutable('claude'),args,{env,cwd,signal,timeout:timeoutMs,killSignal:'SIGKILL',stdio:['pipe','pipe','ignore']})
  const closed=new Promise(resolve=>{
    child.once('error',()=>resolve(false))
    child.once('close',code=>resolve(code===0))
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  let result
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (!line.trim()) continue
      const event=JSON.parse(line)
      if(event.type==='result')result=event
    }
    if(!await closed || !result)throw Error()
    return result
  } catch {
    child.kill('SIGKILL')
    throw Error('Claude image request failed.')
  }
}

// Check the subscription that the Linux CLI reads. Unknown billing state blocks dispatch.
// The usage endpoint rate-limits bursts (HTTP 429 with a multi-minute retry-after), and
// every stage runs readiness. A 429 carries no billing information, so it may reuse a
// recent confirmation for the same credential; any other failure or an enabled state blocks.
export const claudeAllowanceTtlMs = 15 * 60 * 1000
const claudeAllowance = new Map()
export function resetClaudeAllowanceCache() { claudeAllowance.clear() }
export async function checkClaudeAllowance(home, signal, request = fetch, clock = Date.now) {
  const credentials = JSON.parse(readFileSync(join(home,'.claude','.credentials.json'),'utf8')).claudeAiOauth
  if (!credentials?.accessToken) throw Error('Subscription unavailable.')
  const key = digest(credentials.accessToken)
  const timeout = AbortSignal.timeout(10000)
  const response = await request('https://api.anthropic.com/api/oauth/usage', {
    headers:{authorization:'Bearer ' + credentials.accessToken, 'anthropic-beta':'oauth-2025-04-20'},
    redirect:'error', signal:signal ? AbortSignal.any([signal,timeout]) : timeout
  })
  if (response.status === 401) {
    claudeAllowance.delete(key)
    throw Object.assign(Error('Subscription login required.'),{allowanceReason:'login_required'})
  }
  if (response.status === 429) {
    const confirmed = claudeAllowance.get(key)
    if (confirmed !== undefined && clock() - confirmed < claudeAllowanceTtlMs) return 'cached'
    throw Error('Paid usage status unavailable or enabled.')
  }
  const usage = response.ok ? await response.json() : null
  const disabled = usage?.extra_usage?.is_enabled === false
  if (!disabled) {
    claudeAllowance.delete(key)
    throw Error('Paid usage status unavailable or enabled.')
  }
  if ([usage.five_hour,usage.seven_day].some(window=>window?.utilization>=100)) {
    claudeAllowance.delete(key)
    throw Object.assign(Error('Included usage exhausted.'),{allowanceReason:'included_usage_exhausted'})
  }
  claudeAllowance.set(key, clock())
  return 'verified'
}
// Claude Code reports the models it used per session; the main model produced the most output.
export function claudeReportedModel(out) {
  const entries = Object.entries(out?.modelUsage || {})
  if (!entries.length) return 'unknown'
  return entries.sort(([,a],[,b]) => (b?.outputTokens || 0) - (a?.outputTokens || 0))[0][0]
}
// agy reports independent windows and other model families in the same table.
// Never use a positive short window to override an exhausted weekly allowance.
export function geminiAllowance(quota) {
  const unknown={reason:'included_usage_unverified'}
  if(quota?.status!=='SUCCESS'||quota.command?.name!=='usage'||typeof quota.response!=='string')return unknown
  const windows=new Map()
  let ambiguous=false
  for(const row of quota.response.split(/\r?\n/)){
    const [family,label,value,reset]=row.split('\t').map(field=>field.trim())
    if(family!=='Gemini Models')continue
    if(!['Weekly Limit Remaining','Five Hour Limit Remaining'].includes(label) ||
      windows.has(label) || !/^\d+(?:\.\d+)?%$/.test(value)){ambiguous=true;continue}
    const remaining=Number(value.slice(0,-1))
    if(remaining>100){ambiguous=true;continue}
    windows.set(label,{remaining,reset})
  }
  const exhausted=[...windows.values()].filter(entry=>entry.remaining===0)
  if(exhausted.length){
    const resets=exhausted.map(entry=>Date.parse(entry.reset))
    return {reason:'included_usage_exhausted',...(resets.every(Number.isFinite) && {resetsAt:new Date(Math.max(...resets)).toISOString()})}
  }
  return !ambiguous && windows.size===2?{}:unknown
}

export async function readiness(provider,cwd,signal,home,root,codexConnection){
  if(!providers.includes(provider))throw Error('Unknown provider.')
  if(provider==='openai-compatible'){
    try{
      const cfg=openaiCompatibleConfig(root)
      if(!cfg)return {provider,status:'blocked',reason:'endpoint_not_configured'}
      const headers=cfg.apiKey?{Authorization:`Bearer ${cfg.apiKey}`}:{}
      const timer=AbortSignal.timeout(8000)
      const combined=signal?AbortSignal.any([signal,timer]):timer
      const res=await fetch(`${cfg.baseUrl}/models`,{method:'GET',headers,redirect:'error',signal:combined})
      if(!res.ok)return {provider,status:'blocked',reason:'endpoint_unreachable'}
      return {provider,status:'ready',version:`openai-compatible (${cfg.model})`.slice(0,100)}
    }catch(error){
      if(signal?.aborted)throw error
      return {provider,status:'blocked',reason:'endpoint_unreachable'}
    }
  }
  const env=provider==='codex'&&codexConnection?{...codexConnection.env}:personalEnv()
  if(home)env.HOME=home
  try{
    const version=await invoke(provider,['--version'],env,cwd,signal)
    if(provider==='codex'){
      const settings=codexConnection?.fileAuth?['-c','cli_auth_credentials_store="file"']:[]
      const {stdout,stderr}=await runCli(provider,[...settings,'login','status'],{env,cwd,signal,timeout:10000})
      if(!/logged in using chatgpt/i.test(stdout+stderr))throw Object.assign(Error('authentication'),{allowanceReason:'login_required'})
      await checkCodexAllowance(env,cwd,signal,codexConnection?.fileAuth)
    }else if(provider==='claude'){
      const status=JSON.parse(await invoke(provider,[...claudeSettings(),'auth','status','--json'],env,cwd,signal))
      if(status.loggedIn===false)throw Object.assign(Error('authentication'),{allowanceReason:'login_required'})
      if(status.loggedIn!==true || status.authMethod!=='claude.ai' || status.apiProvider!=='firstParty')throw Error('authentication')
      await checkClaudeAllowance(env.HOME, signal)
    }else{
      const quota=JSON.parse(await invoke(provider,['usage','--json'],env,cwd,signal))
      const allowance=geminiAllowance(quota)
      if(allowance.reason)return {provider,status:'blocked',...allowance}
    }
    return {provider,status:'ready',version:version.slice(0,100)}
  }catch(error){
    if(signal?.aborted)throw error
    return {provider,status:'blocked',reason:error.allowanceReason || (error.code==='ENOENT'?'cli_missing':'personal_login_or_quota_unverified')}
  }
}
export async function structuredReview(provider,prompt,schema,cwd,record,signal,{images=[],hooks,home,root,model,reasoning,serviceTier,endpointIdentity,mcpRead=null,onEvent=null,qualityDeadline}={}){
  if(!providers.includes(provider))throw Error('Unknown provider.')
  const env=personalEnv()
  if(home)env.HOME=home
  const effort=nativeEffort(provider,reasoning)
  let answer
      if(provider==='codex'){
        const {Codex}=await providerRuntimes.loadSdk()
        const sessionHome=mkdtempSync(join(tmpdir(),'factory-codex-login-'))
        try {
        const auth=join(homedir(),'.codex','auth.json')
        if(!existsSync(auth))throw Error('Isolated login unavailable')
        symlinkSync(auth,join(sessionHome,'auth.json'))
        const env=executorEnvironment(process.env,sessionHome,{codex:true})
        const login=await runCli('codex',['login','status'],{env,cwd,signal,timeout:10000})
        if(!/logged in using chatgpt/i.test(login.stdout+login.stderr))throw Error('Personal login unavailable')
        await checkCodexAllowance(env,cwd,signal,true)
        const sdk=new Codex({env,config:{cli_auth_credentials_store:'file',project_doc_max_bytes:0,features:{shell_tool:false,memories:false,unified_exec:false,apps:false,plugins:false,browser_use:false,computer_use:false,multi_agent:false,multi_agent_v2:false},...(serviceTier && {service_tier:serviceTier})}})
        if(model)record.requestedModel=model
        const thread=sdk.startThread({workingDirectory:cwd,sandboxMode:'read-only',approvalPolicy:'never',skipGitRepoCheck:true,networkAccessEnabled:false,webSearchMode:'disabled',...(model && {model}),...(effort && {modelReasoningEffort:effort})})
        let result
        for await(const event of (await thread.runStreamed(prompt,{outputSchema:schema,signal})).events){
          if(event.type==='item.completed'&&event.item.type==='agent_message')result=event.item.text
          if(event.type==='turn.failed'||event.type==='error')throw Error('Provider failure')
          if(event.type==='turn.completed')record.usage=event.usage
        }
        answer=parseFinalAnswer(result)
        } finally {rmSync(sessionHome,{recursive:true,force:true})}
      }else if(provider==='gemini'){
        if(model)record.requestedModel=model
        const permissions=mcpRead
          ? {allow:['mcp(factory_read/*)'],deny:['command(*)','read_file(*)','write_file(*)','read_url(*)','execute_url(*)']}
          : {deny:['command(*)','read_file(*)','write_file(*)','read_url(*)','execute_url(*)','mcp(*)']}
        const out=await invokeGeminiStream(['--settings',JSON.stringify({useG1Credits:false,permissions}),...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),'--mode','plan','--sandbox','--disable-slash-commands','--print-timeout','8m','--input-format','stream-json','--output-format','stream-json','--json-schema',JSON.stringify(schema)],env,cwd,signal,JSON.stringify({event:'user',message:{content:prompt}})+'\n',onEvent,qualityDeadline)
        if(out?.status!=='SUCCESS')throw Error('Incomplete provider result')
        record.model=out.model||'unknown'
        record.usage=out.usage
        if(qualityDeadline!==undefined && out.structured_output==null &&
          (out.response==null || (typeof out.response==='string' && !out.response.trim()))) {
          const error=Error('GEMINI_NO_OUTPUT: Gemini returned no Quality output.')
          error.code='GEMINI_NO_OUTPUT'
          throw error
        }
        answer=out.structured_output ?? (typeof out.response==='string'?parseFinalAnswer(out.response):out.response)
      }else if(provider==='openai-compatible'){
        const cfg=reviewEndpoint(root,endpointIdentity)
        record.requestedModel=model || cfg.model
        const headers={'Content-Type':'application/json',...(cfg.apiKey?{Authorization:`Bearer ${cfg.apiKey}`}:{})}
        const body={
          model:record.requestedModel,
          temperature:0,
          messages:[
            {role:'system',content:'You are a read-only engineering stage. Return only valid JSON matching the requested schema.'},
            {role:'user',content:prompt},
          ],
          response_format:{type:'json_schema',json_schema:{name:'engineer_factory_response',strict:true,schema}},
        }
        const timer=AbortSignal.timeout(180000)
        const combined=signal?AbortSignal.any([signal,timer]):timer
        const res=await fetch(`${cfg.baseUrl}/chat/completions`,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:combined})
        if(!res.ok)throw Error(`OpenAI-compatible provider returned HTTP ${res.status}`)
        const out=await res.json()
        if(out?.usage)record.usage=out.usage
        const text=out?.choices?.[0]?.message?.content
        if(typeof text!=='string' || !text.trim())throw Error('Incomplete OpenAI-compatible result.')
        record.model=out.model||'unknown'
        answer=parseFinalAnswer(text)
      }else{
        let input=prompt
        if(images.length) {
          const content=[{type:'text',text:prompt}]
          const types={'.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp'}
          for(const path of images) {
            const media_type=types[extname(path)]
            if(!media_type)throw Error('Unsupported image type.')
            content.push({type:'image',source:{type:'base64',media_type,data:readFileSync(path).toString('base64')}})
          }
          input=JSON.stringify({type:'user',message:{role:'user',content},parent_tool_use_id:null})+'\n'
        }
        if(model)record.requestedModel=model
        const mcpConfigArg=mcpRead?.claudeMcpConfigPath || '{"mcpServers":{}}'
        const mcpArgs=mcpRead?.claudeMcpConfigPath ? ['--allowedTools','mcp__factory_read__*'] : []
        const claudeTimeout=mcpRead?.claudeMcpConfigPath ? 510000 : 120000
        const args=[...claudeSettings(hooks),'-p','--tools','','--no-session-persistence',
          ...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),
          '--strict-mcp-config','--mcp-config',mcpConfigArg,...mcpArgs,
          ...(images.length?['--input-format','stream-json','--output-format','stream-json','--verbose']:['--output-format','json']),
          '--json-schema',JSON.stringify(schema)]
        const out=images.length ? await invokeClaudeImages(args,env,cwd,signal,input,claudeTimeout)
          : JSON.parse(await invoke(provider,args,env,cwd,signal,input,claudeTimeout))
        if(!out?.structured_output)throw Error('Incomplete Claude result.')
        if(out.is_error)throw Error('Provider failure')
        record.usage=out.usage
        record.model=claudeReportedModel(out)
        answer=out.structured_output
      }
  return answer
}
export async function reviewCase(provider,id,root,signal){
  const item=cases.find(c=>c.id===id)
  if(!item)throw Error('Unknown synthetic case.')
  const cwd=mkdtempSync(join(tmpdir(),'engineer-factory-case-'))
  const prompt=inputFor(item)
  const record={id:randomUUID(),case:id,inputDigest:digest(prompt),schemaDigest:digest(schema),provider,startedAt:new Date().toISOString(),model:'unknown'}
  const start=Date.now()
  try{
    Object.assign(record,await readiness(provider,cwd,signal))
    if(record.status==='ready'){
      const answer=await structuredReview(provider,prompt,schema,cwd,record,signal)
      record.outcome=assess(item,answer)
      record.status=['matched','mismatch'].includes(record.outcome)?'completed':'incomplete'
      record.answer=answer
    }
  }catch(error){
    const limited = !signal?.aborted && provider==='gemini' && geminiLimitReached.test(error.message)
    record.status=signal?.aborted?'interrupted':limited?'blocked':'failed'
    record.reason=limited?'included_usage_exhausted':'provider_or_contract_failure'
  }
  finally{rmSync(cwd,{recursive:true,force:true})}
  record.elapsedMs=Date.now()-start
  const path=join(root,'factory-pilot');mkdirSync(path,{recursive:true,mode:0o700})
  writeFileSync(join(path,record.id+'.json'),JSON.stringify(record,null,2),{flag:'wx',mode:0o600})
  return record
}
