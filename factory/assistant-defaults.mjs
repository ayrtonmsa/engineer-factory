import {digest} from '../src/files.mjs'
import {secret} from '../src/workspace-context.mjs'

export const defaultsTools=['factory_token_defaults','factory_full_auto_policy']
const pending=new WeakMap()
const pinned=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right)
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value)
const keys=(value,allowed)=>record(value) && Object.keys(value).every(key=>allowed.includes(key))
const integer=(value,min,max)=>Number.isSafeInteger(value) && value>=min && value<=max

export function validDefaultPaths(paths){
  return Array.isArray(paths) && paths.length>0 && paths.length<=50 && new Set(paths).size===paths.length &&
    paths.every(path=>typeof path==='string' && path.length<=500 && path===path.trim() &&
      !/[\\:*?\[\]{}!\x00-\x1f\x7f]/.test(path) && path.replace(/\/$/,'').split('/').every(part=>
        part && part===part.trim() && !['.','..','.git','.ssh','node_modules','.npmrc','auth.json','credentials'].includes(part.toLowerCase()) &&
        !part.toLowerCase().startsWith('.env')))
}

// Only the live, validated packet issued by this adapter can open a defaults form.
export function defaultsPrompt(tool,details,projectId,client){
  const entry=pending.get(details)
  return Boolean(entry && entry.tool===tool && entry.binding===digest(details) &&
    (projectId===undefined || projectId===entry.projectId) && (client===undefined || client===entry.client) &&
    Date.now()<entry.until)
}

function validLimits(value,profile){
  if(value===null)return true
  if(!keys(value,['tokens','maxAttempts','maxCallsPerProvider','maxRemediationRounds']) || !Object.keys(value).length)return false
  return Object.entries(value).every(([key,limit])=>{
    if(key==='tokens')return limit==='unlimited' || integer(limit,1000,10000000)
    if(key==='maxRemediationRounds')return integer(limit,0,profile==='code-review'?0:5)
    return integer(limit,1,50)
  })
}

function tokenPacket(value,scope,limits,check){
  check(keys(value,['projectId','profile','current','limits','revision','digest']) &&
    value.projectId===scope.projectId && value.profile===scope.profile && validLimits(value.current,scope.profile) &&
    same(value.limits,limits) && Number.isSafeInteger(value.revision) && value.revision>=0)
  const packet={projectId:scope.projectId,profile:scope.profile,current:value.current,limits,revision:value.revision}
  check(value.digest===digest(packet))
  return structuredClone({...packet,digest:value.digest})
}

// The service owns the policy digest. Accept only routes and restrictions we can display and verify.
function policyPacket(value,projectId,client,check){
  if(value?.version===1){
    const {id,approvedAt,approval,digest:hash,...body}=value
    check(body.projectId===projectId && body.client===client && hash===digest(body))
    check(body.subscriptionOnly===true && body.destination==='ready_for_manual_review' &&
      Array.isArray(body.restrictions) && ['no_paid_credits','no_provider_fallback','no_commit','no_push','no_publication','no_install',
        'no_deletions','no_external_artifacts'].every(rule=>body.restrictions.includes(rule)),'unsupported')
    check(Array.isArray(body.routes) && body.routes.every(route=>route.provider==='codex' && route.serviceTier==='fast'),'unsupported')
    const {paths,branch,sha,expiresAt}=body
    const routes=body.routes.map(({stage,provider,serviceTier})=>({stage,provider,serviceTier}))
    policyPacket({projectId,client,paths,branch,sha,expiresAt,routes,digest:hash,
      restrictions:{subscriptionOnly:true,paidCredits:false,stopAt:body.destination}},projectId,client,check)
    check(!secret.test(JSON.stringify(body)) && Buffer.byteLength(JSON.stringify(body,null,2))<=44000)
    return {...body,digest:hash}
  }
  check(keys(value,['projectId','client','paths','branch','sha','routes','expiresAt','restrictions','digest']) &&
    value.projectId===projectId && value.client===client && pinned(value.digest) && validDefaultPaths(value.paths))
  const {branch,sha,routes,expiresAt,restrictions}=value
  check(typeof branch==='string' && /^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}$/.test(branch) &&
    branch.split('/').every(part=>part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')) &&
    !branch.includes('..') && typeof sha==='string' && /^[a-f0-9]{40}$/.test(sha) &&
    typeof expiresAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(expiresAt) && Date.parse(expiresAt)>Date.now())
  check(Array.isArray(routes) && routes.length>0 && routes.length<=100 && routes.every(route=>
    keys(route,['stage','provider','serviceTier']) && typeof route.stage==='string' && /^[a-z][a-z-]{0,63}$/.test(route.stage) &&
    route.provider==='codex' && route.serviceTier==='fast') &&
    keys(restrictions,['subscriptionOnly','paidCredits','stopAt']) && restrictions.subscriptionOnly===true &&
    restrictions.paidCredits===false && restrictions.stopAt==='ready_for_manual_review','unsupported')
  check(!secret.test(JSON.stringify(value)) && Buffer.byteLength(JSON.stringify(value,null,2))<=44000)
  return structuredClone(value)
}

export async function administrativeDefaults({command,approve,client,compatible,check},tool,args){
  const {projectId,profile,operation}=args
  const scope={projectId,...(profile && {profile})}
  await compatible()
  const read=async(name,input)=>{
    try {return await command(name,input)}
    catch(error){
      if(error?.message==='Unknown application command.' ||
        (name==='settings.activity-preview' && input.limits?.tokens==='unlimited' && error?.message==='Activity limit outside supported bounds.'))
        throw Object.assign(new Error('unsupported'),{code:'unsupported'})
      throw error
    }
  }
  const write=async(name,input,fresh)=>{
    let dispatched=false
    const beforeSend=()=>{
      fresh()
      dispatched=true
    }
    try {return await command(name,input,beforeSend)}
    catch(error){
      if(!dispatched)throw error
      if(error?.code==='unsupported' || error?.message==='Unknown application command.')
        throw Object.assign(new Error('unsupported'),{code:'unsupported'})
      if(['changed','scope_required','incompatible'].includes(error?.code) || error?.message==='Confirm the current activity defaults.')throw error
      check(false,'defaults_uncertain')
    }
  }
  async function authorize(pt,en,details,expiresAt){
    const until=Math.min(Date.now()+15*60*1000,expiresAt ?? Infinity)
    const binding=digest(details)
    check(!secret.test(JSON.stringify(details)) && Buffer.byteLength(JSON.stringify(details,null,2))<=94000 && until>Date.now())
    pending.set(details,{tool,projectId,client,binding,until})
    try {
      check(await approve(pt,en,details)===true)
      check(defaultsPrompt(tool,details,projectId,client))
    } finally {pending.delete(details)}
    await compatible()
    return ()=>check(Date.now()<until && binding===digest(details))
  }
  if(tool==='factory_token_defaults'){
    const preview=async limits=>tokenPacket(await read('settings.activity-preview',{...scope,limits}),scope,limits,check)
    const initial=await preview(null)
    const current=initial.current
    if(operation==='status')return {...scope,status:'ready',tokens:current?.tokens ?? 'inherit',current,revision:initial.revision}
    const next={...current}
    if(args.tokens==='inherit')delete next.tokens
    else next.tokens=args.tokens
    const limits=Object.keys(next).length?next:null
    const packet=await preview(limits)
    check(packet.revision===initial.revision && same(packet.current,current))
    const details={tool,operation,client,...packet,previousTokens:current?.tokens ?? 'inherit',tokens:args.tokens}
    const fresh=await authorize('Alterar o padrão de tokens para novas atividades','Change the token default for new activities',details)
    check(same(await preview(limits),packet))
    fresh()
    const result=await write('settings.activity-apply',{...scope,limits,digest:packet.digest,confirm:true},fresh)
    check(same(tokenPacket(result,scope,limits,(ok)=>check(ok,'defaults_uncertain')),packet),'defaults_uncertain')
    return {...scope,status:'applied',tokens:args.tokens,limits,digest:packet.digest}
  }
  const status=async()=>{
    const result=await read('full-auto.status',{projectId})
    check(record(result))
    if(result.status==='disabled' && result.policy===null)return null
    if(['revoked','expired','stale'].includes(result.status) && result.policy?.projectId===projectId)return null
    check(['enabled','active'].includes(result.status) && result.policy?.projectId===projectId && result.policy.client===client)
    return policyPacket(result.policy,projectId,client,check)
  }
  const current=await status()
  if(operation==='status')return {projectId,status:current?'enabled':'disabled',policy:current}
  const enable=operation==='enable'
  check(enable || current)
  const paths=enable?[...args.paths]:null
  if(enable && current?.version===1)check(false)
  const proposed=enable?policyPacket(await read('full-auto.preview',{projectId,client,paths:[...paths]}),projectId,client,check):null
  if(enable)check(same(proposed.paths,proposed.version===1?[...paths].sort():paths))
  const selected=proposed ?? current
  const details={tool,projectId,client,operation,current,proposed,digest:selected.digest}
  const fresh=await authorize(enable?'Ativar ou substituir a política Full Auto deste cliente':'Desativar a política Full Auto deste cliente',
    enable?'Enable or replace this client’s Full Auto policy':'Disable this client’s Full Auto policy',details,Math.min(Date.parse(selected.expiresAt),enable && proposed.version===1?Date.now()+300000:Infinity))
  check(same(await status(),current))
  fresh()
  const receipt=await write(enable?'full-auto.enable':'full-auto.disable',{
    projectId,digest:selected.digest,...(enable && {confirm:true})},fresh)
  const expected=enable?'enabled':'disabled'
  if(enable && receipt?.status==='active'){
    check(same(policyPacket(receipt.policy,projectId,client,check),proposed),'defaults_uncertain')
  }else if(!enable && receipt?.status==='revoked'){
    check(receipt.policy?.digest===selected.digest && receipt.policy.client===client && receipt.policy.projectId===projectId,'defaults_uncertain')
  }else check(receipt?.status===expected && same(receipt.policy,proposed) &&
    (receipt.digest===undefined || receipt.digest===selected.digest),'defaults_uncertain')
  return {projectId,client,status:expected,digest:selected.digest,paths:selected.paths}
}
