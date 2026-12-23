import {executorEnvironment} from '../src/executor-environment.mjs'
import {checkCodexAllowance} from '../src/codex-allowance.mjs'
import {parseFinalAnswer,nativeReviewAnswer,scanJsonKeys,hasJsonResultPrefix} from '../src/review-output.mjs'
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
  const out = parseLastClaudeLine(stdout)
  return out?.is_error === true && out.api_error_status === 429
}
const claudeLoginReported=/\b(?:not logged in|please run \/login|authentication_error|oauth token (?:has )?expired)\b/i
function parseLastClaudeLine(stdout) {
  return parseCliJson(String(stdout || '').trim().split('\n').at(-1))
}
const ambiguousCliResult = Symbol('Ambiguous CLI result')
function parseCliJson(stdout, resultKey) {
  let value
  try { value = JSON.parse(stdout) }
  catch { return null }
  const {duplicateKeys,resultEvent}=scanJsonKeys(stdout,resultKey)
  if (duplicateKeys && !resultKey) return null
  // A result can be hidden by a later occurrence of the stream discriminator.
  if (duplicateKeys && resultEvent) return ambiguousCliResult
  return value
}
function incompleteClaudeResult() {
  return Object.assign(Error('Incomplete Claude result.'),{code:'INVALID_OUTPUT'})
}
// Map a Claude error envelope to a fixed diagnostic without echoing its text.
function claudeEnvelopeError(out, fallback = 'Provider failure') {
  if (out?.api_error_status === 429) return new Error('Claude subscription usage limit reached. Retry after it resets.')
  if (out?.api_error_status === 401 || (typeof out?.result === 'string' && claudeLoginReported.test(out.result))) return new Error('claude: login_required')
  return new Error(fallback)
}
function providerTimeout(provider) {
  return Object.assign(new Error(provider + ' CLI timed out.'), {code:'PROVIDER_TIMEOUT'})
}
function checkCompletion(provider,signal,deadline,qualityDeadline,timedOut=false) {
  signal?.throwIfAborted()
  if(timedOut)throw providerTimeout(provider)
  if(deadline===undefined || performance.now()<deadline)return
  if(provider==='gemini' && deadline===qualityDeadline)throw Error('Gemini Quality deadline exceeded.')
  throw providerTimeout(provider)
}
const maxStageMs=180*60_000
const readinessTimeoutMs=30_000
async function invoke(provider,args,env,cwd,signal,input,timeoutMs){
  const timeout=timeoutMs ?? (provider==='gemini'?510000:120000)
  const opts={env,cwd,signal,maxBuffer:8_000_000,killSignal:'SIGKILL'}
  const proc=runCli(provider,args,opts)
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;proc.child.kill('SIGKILL')},timeout)
  proc.child.stdin.on('error', () => {})
  proc.child.stdin.end(input)
  try {
    const {stdout}=await proc
    signal?.throwIfAborted()
    if(timedOut)throw providerTimeout(provider)
    return stdout.trim()
  }
  catch (cause) {
    // execFile errors include the command, prompt and stderr. Only fixed diagnostics are surfaced.
    signal?.throwIfAborted()
    if (timedOut) throw providerTimeout(provider)
    if (cause?.code === 'ENOENT') throw Object.assign(new Error(provider + ' CLI is not installed.'), {code:'ENOENT'})
    if (cause?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw Object.assign(new Error(provider + ' CLI output exceeded the limit.'), {code:cause.code})
    const reported = provider === 'claude' ? parseLastClaudeLine(cause.stdout) : null
    const error = reported?.is_error === true ? claudeEnvelopeError(reported, provider + ' CLI failed.') : new Error(provider + ' CLI failed.')
    error.code = cause.code
    throw error
  } finally {
    clearTimeout(timer)
  }
}
const geminiStderrTailBytes=8192
const geminiLimitReached=/\b(?:(?<!\bdisk\s+)quota(?: limit)?|usage limit)\s*:?\s*(?:(?:is|has been)\s+)?(?:exhausted|exceeded|reached|depleted)\b|\b(?:hit|reached|exceeded|exhausted)\s+(?:(?:your|the)\s+)?(?:(?:weekly|daily|monthly)\s+)?(?:quota|usage limit)\b|\bhit your limit\b|\bout of quota\b/i

const geminiLoginRequired=/\b(?:not (?:logged|signed) in|login required|please (?:log ?in|sign in)|unauthenticated)\b/i
const geminiPrintTimeout=/\bprint[- ]timeout\b/i

function sendInputAndTrackExit(child,input) {
  const closed=new Promise(resolve=>{
    child.once('error',err=>resolve({ok:false,code:err?.code}))
    child.once('close',code=>resolve({ok:code===0,code}))
  })
  child.stdin.on('error',()=>{})
  child.stdin.end(input)
  return closed
}

// Only Model.run consumes this private measurement and normalizes it before emitting usage.
function recordPrivateUsage(record,usage) {
  Object.defineProperty(record,'usage',{value:usage,enumerable:false,configurable:true,writable:true})
}

// Stream NDJSON events line by line so multi-turn MCP tool reads never hit execFile maxBuffer.
async function invokeGeminiStream(args,env,cwd,signal,input,onEvent,qualityDeadline,deadline,record){
  if (deadline!==undefined) {
    const remaining=deadline-performance.now()
    if (remaining<2000) throw Error(qualityDeadline!==undefined ? 'Insufficient time remaining for Gemini Quality.' : 'Insufficient time remaining for the stage.')
    const reserve=Math.min(30000,Math.max(1000,remaining*0.1))
    args[args.lastIndexOf('--print-timeout')+1]=Math.floor((remaining-reserve)/1000)+'s'
  }
  const child=spawn(nativeExecutable('gemini'),args,{env,cwd,signal,killSignal:'SIGKILL',stdio:['pipe','pipe','pipe']})
  let stderrTail=Buffer.alloc(0)
  child.stderr.on('data',chunk=>{
    const tail=chunk.subarray(-geminiStderrTailBytes)
    const overflow=Math.max(0,stderrTail.length+tail.length-geminiStderrTailBytes)
    stderrTail=Buffer.concat([stderrTail.subarray(overflow),tail])
  })
  const watchdog=deadline===undefined ? 510000 : Math.max(0,deadline-performance.now())
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL')},watchdog)
  const closed=sendInputAndTrackExit(child,input)
  let result
  let invalidStream=false
  let status
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (!line.trim()) continue
      const event=parseCliJson(line,'event')
      if (event===ambiguousCliResult || (event===null && hasJsonResultPrefix(line,'event'))) {
        result=null
        continue
      }
      if (typeof event?.event!=='string' || !event.event.trim()) {
        invalidStream=true
        continue
      }
      if (event.event==='step_update' && event.step_update?.step_type==='tool') {
        const info=event.step_update.tool_info
        const file=typeof info?.parameters?.Arguments?.path==='string' ? info.parameters.Arguments.path : undefined
        const phase=event.step_update.state==='DONE' ? 'completed' : event.step_update.state==='ERROR' ? 'failed' : undefined
        if (info?.name==='call_mcp_tool') onEvent?.({type:'activity',itemType:'mcp_tool_call',...(phase?{phase}:{}),...(file?{file}:{})})
      }
      if (event.event==='result') {
        // Keep null terminal so competing or invalid result events cannot supply usage.
        if (result!==undefined || !event.result || typeof event.result!=='object' || Array.isArray(event.result)) result=null
        else result=event.result
      }
    }
    status=await closed
  } catch (cause) {
    child.kill('SIGKILL')
    signal?.throwIfAborted()
    if (timedOut) throw providerTimeout('gemini')
    const error=new Error('gemini CLI failed.')
    error.code=cause?.code
    throw error
  } finally {
    clearTimeout(timer)
  }
  // A complete, unambiguous result rejected only by the absolute deadline still consumed the subscription.
  // Model.run normalizes this private measurement. The late result itself is never returned.
  const lateUsage=!signal?.aborted && !timedOut && status.ok && !invalidStream &&
    result?.status==='SUCCESS' && result.usage ? result.usage : undefined
  try {
    checkCompletion('gemini',signal,deadline,qualityDeadline,timedOut)
  } catch (error) {
    if (lateUsage!==undefined && record) recordPrivateUsage(record,lateUsage)
    throw error
  }
  if (!status.ok) {
    const tail=stderrTail.toString('utf8')
    if (status.code==='ENOENT') throw Object.assign(new Error('gemini CLI is not installed.'),{code:'ENOENT'})
    const exited=Number.isInteger(status.code)
    const limited=exited && geminiLimitReached.test(tail)
    const login=!limited && exited && geminiLoginRequired.test(tail)
    if (!limited && !login && exited && geminiPrintTimeout.test(tail)) throw providerTimeout('gemini')
    const error=new Error(limited ? 'Gemini usage limit reached. Retry after it resets.' : login ? 'gemini: login_required' : 'gemini CLI failed.')
    error.code=status.code
    throw error
  }
  return {result,invalidStream}
}
// Verbose streaming can echo image blocks far larger than the result limit.
// Consume each event as it arrives and retain only the final structured result.
async function invokeClaudeImages(args,env,cwd,signal,input,timeoutMs,deadline,record) {
  const child=spawn(nativeExecutable('claude'),args,{env,cwd,signal,killSignal:'SIGKILL',stdio:['pipe','pipe','ignore']})
  let timedOut=false
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL')},timeoutMs)
  const closed=sendInputAndTrackExit(child,input)
  let result
  let invalidStream=false
  let status
  try {
    for await (const line of createInterface({input:child.stdout})) {
      if (!line.trim()) continue
      const event=parseCliJson(line,'type')
      if(event===ambiguousCliResult) {
        result=null
        continue
      }
      if(typeof event?.type!=='string' || !event.type)invalidStream=true
      if(event?.type==='result') result=result===undefined ? event : null
    }
    status=await closed
  } catch (cause) {
    child.kill('SIGKILL')
    status={ok:false,code:cause?.code}
  } finally {
    clearTimeout(timer)
  }
  // Record usage from one complete result rejected only by the absolute deadline.
  const lateUsage=status.ok && !timedOut && !signal?.aborted && !invalidStream && result &&
    (!Object.hasOwn(result,'is_error') || result.is_error===false) ? result.usage : undefined
  try {
    checkCompletion('claude',signal,status.ok ? deadline : undefined,undefined,timedOut)
  } catch (error) {
    if (lateUsage!==undefined && record) record.usage=lateUsage
    throw error
  }
  if(status.code==='ENOENT')throw Object.assign(Error('claude CLI is not installed.'),{code:'ENOENT'})
  if(status.ok && invalidStream)throw incompleteClaudeResult()
  if(result?.is_error===true) {
    const error=claudeEnvelopeError(result,status.ok?'Provider failure':'Claude image request failed.')
    if(status.code!==undefined)error.code=status.code
    throw error
  }
  if(!status.ok)throw Object.assign(Error('Claude image request failed.'),{code:status.code})
  if(!result)throw incompleteClaudeResult()
  return result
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
    const version=await invoke(provider,['--version'],env,cwd,signal,undefined,provider==='codex'?undefined:readinessTimeoutMs)
    if(provider==='codex'){
      const settings=codexConnection?.fileAuth?['-c','cli_auth_credentials_store="file"']:[]
      const {stdout,stderr}=await runCli(provider,[...settings,'login','status'],{env,cwd,signal,timeout:10000})
      if(!/logged in using chatgpt/i.test(stdout+stderr))throw Object.assign(Error('authentication'),{allowanceReason:'login_required'})
      await checkCodexAllowance(env,cwd,signal,codexConnection?.fileAuth)
    }else if(provider==='claude'){
      const status=JSON.parse(await invoke(provider,[...claudeSettings(),'auth','status','--json'],env,cwd,signal,undefined,readinessTimeoutMs))
      if(status.loggedIn===false)throw Object.assign(Error('authentication'),{allowanceReason:'login_required'})
      if(status.loggedIn!==true || status.authMethod!=='claude.ai' || status.apiProvider!=='firstParty')throw Error('authentication')
      await checkClaudeAllowance(env.HOME, signal)
    }else{
      const quota=JSON.parse(await invoke(provider,['usage','--json'],env,cwd,signal,undefined,readinessTimeoutMs))
      const allowance=geminiAllowance(quota)
      if(allowance.reason)return {provider,status:'blocked',...allowance}
    }
    return {provider,status:'ready',version:version.slice(0,100)}
  }catch(error){
    if(signal?.aborted)throw error
    return {provider,status:'blocked',reason:error.allowanceReason || (error.code==='ENOENT'?'cli_missing':'personal_login_or_quota_unverified')}
  }
}
export async function structuredReview(provider,prompt,schema,cwd,record,signal,{images=[],hooks,home,root,model,reasoning,serviceTier,endpointIdentity,mcpRead=null,onEvent=null,qualityDeadline,stageDeadline}={}){
  if(!providers.includes(provider))throw Error('Unknown provider.')
  const env=personalEnv()
  if(home)env.HOME=home
  const effort=nativeEffort(provider,reasoning)
  let deadline
  if(provider==='claude' || provider==='gemini') {
    signal?.throwIfAborted()
    if(Number.isFinite(stageDeadline))deadline=Math.min(stageDeadline,performance.now()+maxStageMs)
    if(provider==='gemini' && qualityDeadline!==undefined) {
      if(!Number.isFinite(qualityDeadline))throw Error('Invalid Gemini Quality deadline.')
      deadline=Math.min(qualityDeadline,deadline ?? Infinity)
    }
  }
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
        const {result:out,invalidStream}=await invokeGeminiStream(['--settings',JSON.stringify({useG1Credits:false,permissions}),...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),'--mode','plan','--sandbox','--disable-slash-commands','--print-timeout','8m','--input-format','stream-json','--output-format','stream-json','--json-schema',JSON.stringify(schema)],env,cwd,signal,JSON.stringify({event:'user',message:{content:prompt}})+'\n',onEvent,qualityDeadline,deadline,record)
        if(invalidStream || !out) {
          if(out?.status==='SUCCESS' && out.usage)recordPrivateUsage(record,out.usage)
          throw Object.assign(Error('Incomplete provider result'),{code:'INVALID_OUTPUT'})
        }
        if(out.status!=='SUCCESS')throw Error('Incomplete provider result')
        record.model=out.model||'unknown'
        record.usage=out.usage
        if(qualityDeadline!==undefined && out.structured_output==null &&
          (out.response==null || (typeof out.response==='string' && !out.response.trim()))) {
          const error=Error('GEMINI_NO_OUTPUT: Gemini returned no Quality output.')
          error.code='GEMINI_NO_OUTPUT'
          throw error
        }
        if(out.structured_output==null && out.response==null)throw Error('Incomplete provider result')
        answer=nativeReviewAnswer(out.structured_output,out.response,schema)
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
        const stageRemaining=deadline===undefined ? undefined : Math.floor(deadline-performance.now())
        if(stageRemaining!==undefined && stageRemaining<2000)throw Error('Insufficient time remaining for the stage.')
        const claudeTimeout=stageRemaining ?? (mcpRead?.claudeMcpConfigPath ? 510000 : 120000)
        const args=[...claudeSettings(hooks),'-p','--tools','','--no-session-persistence',
          ...(model?['--model',model]:[]),...(effort?['--effort',effort]:[]),
          '--strict-mcp-config','--mcp-config',mcpConfigArg,...mcpArgs,
          ...(images.length?['--input-format','stream-json','--output-format','stream-json','--verbose']:['--output-format','json']),
          '--json-schema',JSON.stringify(schema)]
        const out=images.length ? await invokeClaudeImages(args,env,cwd,signal,input,claudeTimeout,deadline,record)
          : parseCliJson(await invoke(provider,args,env,cwd,signal,input,claudeTimeout))
        try {
          checkCompletion('claude',signal,deadline)
        } catch (error) {
          // Record usage from one complete envelope rejected only by the absolute deadline.
          if(!signal?.aborted && out && typeof out==='object' && !Array.isArray(out) &&
            (!Object.hasOwn(out,'is_error') || out.is_error===false) && out.usage!==undefined)record.usage=out.usage
          throw error
        }
        if(!out || typeof out!=='object' || Array.isArray(out))throw incompleteClaudeResult()
        if(Object.hasOwn(out,'is_error') && typeof out.is_error!=='boolean')throw incompleteClaudeResult()
        if(out.is_error===true)throw claudeEnvelopeError(out)
        record.usage=out.usage
        record.model=claudeReportedModel(out)
        if(out.structured_output==null && (typeof out.result!=='string' || !out.result.trim()))throw incompleteClaudeResult()
        answer=nativeReviewAnswer(out.structured_output,typeof out.result==='string'?out.result:undefined,schema)
      }
  if(provider==='claude' || provider==='gemini')checkCompletion(provider,signal,deadline,qualityDeadline)
  return answer
}
// Failure receipts keep only one normalized, unambiguous measurement and never raw provider fields.
// The dynamic import avoids a static cycle because src/model.mjs imports this module.
async function normalizeReceiptUsage(record){
  let usage=null
  try{
    const {normalizeUsage}=await import('../src/model.mjs')
    usage=normalizeUsage(record.usage,'gemini')
  }catch{usage=null}
  delete record.usage
  if(usage)record.usage=usage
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
    if(provider==='gemini')await normalizeReceiptUsage(record)
  }
  finally{rmSync(cwd,{recursive:true,force:true})}
  record.elapsedMs=Date.now()-start
  const path=join(root,'factory-pilot');mkdirSync(path,{recursive:true,mode:0o700})
  writeFileSync(join(path,record.id+'.json'),JSON.stringify(record,null,2),{flag:'wx',mode:0o600})
  return record
}
