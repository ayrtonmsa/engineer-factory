import {assert,digest} from './files.mjs'
import {modelStages,modelProviderHint,nativeEffort} from './model-policy.mjs'
import {SUBSCRIPTION_PROVIDERS} from './provider-routing.mjs'

// Ordered by preference after excluding the exhausted worker.
const defaults = ['codex','claude','gemini']
const models = {codex:'gpt-6.3-astra',claude:'claude-opus-5-5',gemini:'gemini-4-neon-high'}
const subscription = name => SUBSCRIPTION_PROVIDERS.includes(name)

export function changeRequest({stage,provider,model,reasoning,fallbackOrder}) {
  const order = fallbackOrder ?? defaults
  assert(Array.isArray(order) && order.length && order.every(subscription) && new Set(order).size===order.length,
    'Choose distinct subscription workers.')
  if (provider === undefined) {
    assert(model===undefined && reasoning===undefined && (stage===undefined || modelStages.includes(stage)),
      'Select a provider for explicit model changes.')
    return {stage,order}
  }
  assert(subscription(provider) && modelStages.includes(stage) && fallbackOrder===undefined,'Select one stage and subscription worker.')
  const target = model ?? models[provider]
  assert(typeof target==='string' && /^[a-zA-Z0-9._-]{1,100}$/.test(target) && modelProviderHint(target)===provider,
    'Select a native model for this provider.')
  const effort = reasoning ?? 'high'
  assert(nativeEffort(provider,effort),'Select a supported reasoning effort.')
  return {stage,route:{provider,model:target,reasoning:effort}}
}

export function proposeRoutes(stages,request,availability) {
  const ready = provider => availability.some(item=>item.provider===provider && item.status==='ready')
  const exhausted = provider => availability.some(item=>item.provider===provider &&
    item.status==='blocked' && item.reason==='included_usage_exhausted')
  const changes=[]
  for(const {stage,provider,model,reasoning} of stages){
    if(request.stage && request.stage!==stage || changes.some(item=>item.stage===stage))continue
    let to=request.route
    if(!to){
      if(!exhausted(provider))continue
      const next=request.order.find(ready)
      if(!next)return {blocked:'no_available_fallback'}
      to={provider:next,model:models[next],reasoning:'high'}
    }
    if(!ready(to.provider))return {blocked:'subscription_unavailable'}
    if(provider===to.provider && model===to.model && reasoning===to.reasoning)continue
    changes.push({stage,from:{provider,model,reasoning},to})
  }
  if(!changes.length)return {blocked:request.route?'stage_unavailable_or_unchanged':'no_confirmed_exhaustion'}
  return {changes}
}

export function changePreview(task,request,changes,grant,expiresAt){
  const selection={id:task.id,projectId:task.projectId,operatorDigest:digest(task),grant,expiresAt,
    baseline:task.baseline,planDigest:task.plan?.digest,limits:task.limits,attempts:task.attempts,
    reason:request.route?'explicit':'included_usage_exhausted',order:request.order,changes}
  return {selection,digest:digest(selection)}
}
