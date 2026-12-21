import {digest} from '../src/files.mjs'
import {modelProviderHint,reasoningEfforts} from '../src/model-policy.mjs'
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

const policyStages=['intake','plan','execute','simplify','documentation-check','openapi','documentation','quality','review','remediate','understanding']
const policyRestrictions=['no_deletions','no_external_artifacts','no_install','no_provider_fallback','no_paid_credits','no_commit','no_push','no_publication']
const policyFields=['version','mode','issuedAt','nonce','projectId','client','paths','branch','sha','grantDigest','projectDigest',
  'instructionDigest','instructionRevision','runtimeDigest','routingDigest','providerPolicyDigest','routes','limitsDigest','expiresAt',
  'profile','risk','intakeMode','lintBeforeReview','testBeforeReview','splitPolicy','destination','subscriptionOnly','restrictions']

function subscriptionRoute(route){
  if(!keys(route,['stage','provider','model','reasoning','serviceTier','source']) || Object.keys(route).length!==6)return false
  const {provider,model,reasoning,serviceTier,source}=route
  const hint=modelProviderHint(model)
  return (provider==='codex'?['default','fast'].includes(serviceTier):['gemini','claude'].includes(provider) && serviceTier===null) &&
    (model===null || typeof model==='string' && /^[a-zA-Z0-9._:/-]{1,120}$/.test(model) && (!hint || hint===provider)) &&
    ['default',...reasoningEfforts].includes(reasoning) &&
    ['risk','stage','project','factory_routing','automatic','executor'].includes(source)
}

// The service owns the policy digest. Accept only routes and restrictions we can display and verify.
function policyPacket(value,projectId,client,check,stored=false){
  if(value?.version===2){
    const {id,approvedAt,approval,digest:hash,...body}=value
    const derived=Object.hasOwn(body,'enrollmentDigest')
    const fields=derived?[...policyFields,'enrollmentDigest','repositoryIdentity']:policyFields
    if(derived)check(stored && body.mode==='persistent' && pinned(body.enrollmentDigest) && pinned(body.repositoryIdentity))
    check(keys(body,fields) && Object.keys(body).length===fields.length &&
      body.projectId===projectId && body.client===client && hash===digest(body) &&
      typeof body.nonce==='string' && /^[a-f0-9-]{36}$/.test(body.nonce) &&
      ['grantDigest','projectDigest','instructionDigest','runtimeDigest','routingDigest','providerPolicyDigest','limitsDigest'].every(key=>pinned(body[key])) &&
      (body.instructionRevision===null || typeof body.instructionRevision==='string' && /^[a-f0-9]{40}$/.test(body.instructionRevision)))
    const {issuedAt,expiresAt,mode,branch,sha,paths,routes}=body
    check(Number.isSafeInteger(issuedAt) && issuedAt>0 && issuedAt<=Date.now() &&
      (mode==='persistent'?expiresAt===null:mode==='temporary' && typeof expiresAt==='string' &&
        Date.parse(expiresAt)===issuedAt+86400000 && Date.parse(expiresAt)>Date.now()))
    if(stored){
      check(id===digest([projectId,client]) && typeof approvedAt==='string' && Date.parse(approvedAt)>=issuedAt &&
        Date.parse(approvedAt)<issuedAt+300000 && Date.parse(approvedAt)<=Date.now() &&
        same(approval,derived?{actor:'full_auto_enrollment',enrollmentDigest:body.enrollmentDigest,digest:hash,at:approvedAt}:
          {actor:'local_operator',digest:hash,at:approvedAt}))
    }else check(!Object.hasOwn(value,'id') && !Object.hasOwn(value,'approvedAt') && !Object.hasOwn(value,'approval') && issuedAt+300000>Date.now())
    check(validDefaultPaths(paths) && same(paths,[...paths].sort()) && typeof branch==='string' &&
      /^[A-Za-z0-9][A-Za-z0-9_./-]{0,199}$/.test(branch) && !branch.includes('..') &&
      branch.split('/').every(part=>part && !part.startsWith('.') && !part.endsWith('.') && !part.endsWith('.lock')) &&
      typeof sha==='string' && /^[a-f0-9]{40}$/.test(sha))
    check(body.profile==='feature' && body.risk==='yellow' && body.intakeMode==='compact' && body.lintBeforeReview===true &&
      typeof body.testBeforeReview==='boolean' && body.splitPolicy===false && body.subscriptionOnly===true &&
      body.destination==='ready_for_manual_review' && same(body.restrictions,policyRestrictions),'unsupported')
    check(Array.isArray(routes) && routes.every(subscriptionRoute) &&
      (same(routes.map(item=>item.stage),policyStages) || body.testBeforeReview &&
        same(routes.map(item=>item.stage),[...policyStages,'test-triage'])),'unsupported')
    check(!secret.test(JSON.stringify(body)) && Buffer.byteLength(JSON.stringify(body,null,2))<=44000)
    return structuredClone({...body,digest:hash})
  }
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
  const disabled={status:'disabled',policy:null}
  const status=async()=>{
    const result=await read('full-auto.status',{projectId,client})
    check(record(result))
    if(result.status==='disabled' && result.policy===null)return disabled
    check(result.policy?.projectId===projectId && result.policy.client===client)
    if(['revoked','expired'].includes(result.status) || result.status==='stale' && result.policy.version===1)return disabled
    const stale=result.status==='stale'
    check(stale?result.policy.version===2:['enabled','active'].includes(result.status))
    return {status:stale?'stale':'enabled',policy:policyPacket(result.policy,projectId,client,check,true)}
  }
  const initial=await status()
  if(operation==='status')return {projectId,...initial}
  const current=initial.policy
  const enable=operation==='enable'
  check(enable || current)
  const paths=enable?[...args.paths]:null
  if(enable && current?.version)check(initial.status==='stale')
  const requestedMode=args.mode ?? 'temporary'
  const proposed=enable?policyPacket(await read('full-auto.preview',{projectId,client,paths:[...paths],
    ...(Object.hasOwn(args,'mode') && {mode:requestedMode})}),projectId,client,check):null
  if(enable)check(same(proposed.paths,proposed.version?[...paths].sort():paths) &&
    (proposed.version===2?proposed.mode===requestedMode:requestedMode==='temporary'))
  const selected=proposed ?? current
  const details={tool,projectId,client,operation,current,proposed,digest:selected.digest,
    ...(initial.status==='stale' && {currentStatus:initial.status})}
  const persistent=selected.version===2 && selected.mode==='persistent'
  const deadline=enable && proposed.version===2?proposed.issuedAt+300000:
    enable && proposed.version===1?Date.now()+300000:Infinity
  const fresh=await authorize(enable?(persistent?'Ativar Full Auto sem expiração, inclusive após reiniciar':'Ativar Full Auto temporário para este cliente'):'Desativar a política Full Auto deste cliente',
    enable?(persistent?'Enable Full Auto without expiration, including after restart':'Enable temporary Full Auto for this client'):'Disable this client’s Full Auto policy',
    details,Math.min(persistent?Infinity:Date.parse(selected.expiresAt),deadline))
  check(same(await status(),initial))
  fresh()
  const receipt=await write(enable?'full-auto.enable':'full-auto.disable',{
    projectId,client,digest:selected.digest,...(enable && {confirm:true})},fresh)
  const expected=enable?'enabled':'disabled'
  if(enable && receipt?.status==='active'){
    check(same(policyPacket(receipt.policy,projectId,client,ok=>check(ok,'defaults_uncertain'),true),proposed),'defaults_uncertain')
  }else if(!enable && receipt?.status==='revoked'){
    check(receipt.policy?.digest===selected.digest && receipt.policy.client===client && receipt.policy.projectId===projectId,'defaults_uncertain')
    if(selected.version===2){
      const {revokedAt,...saved}=receipt.policy
      check(typeof revokedAt==='string' && Number.isFinite(Date.parse(revokedAt)) &&
        same(policyPacket(saved,projectId,client,ok=>check(ok,'defaults_uncertain'),true),selected),'defaults_uncertain')
    }
  }else check(selected.version!==2 && receipt?.status===expected && same(receipt.policy,proposed) &&
    (receipt.digest===undefined || receipt.digest===selected.digest),'defaults_uncertain')
  return {projectId,client,status:expected,digest:selected.digest,paths:selected.paths,
    ...(selected.version===2 && {mode:selected.mode,expiresAt:selected.expiresAt})}
}
