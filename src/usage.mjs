// Provider usage is cumulative processing volume, not a monetary cost estimate.
export function usageBreakdown(usage) {
  const valid=value=>Number.isSafeInteger(value)&&value>=0
  if(!usage||!valid(usage.input_tokens)||!valid(usage.output_tokens))return null
  const cached=valid(usage.cached_input_tokens)&&usage.cached_input_tokens<=usage.input_tokens?usage.cached_input_tokens:null
  return {input:usage.input_tokens,cached,uncached:cached===null?null:usage.input_tokens-cached,output:usage.output_tokens,total:usage.input_tokens+usage.output_tokens}
}

export function recordDeliveryUsage(task, receipt) {
  if (!receipt.callId || task.deliveryUsage?.some(item => item.callId === receipt.callId)) return
  task.deliveryUsage = [...(task.deliveryUsage || []), receipt]
  task.tokens += usageBreakdown(receipt.usage)?.total ?? 0
}

const failedAttempts = ['failed','interrupted','interrupted_on_restart','invalid_execution_output','invalid_documentation_output','invalid_review_output','invalid_plan_output']
const finishedAttempts = ['stage_finished', 'output_incomplete', 'continuation_review_expanded']

// The event journal receives provider usage before parsing or contract validation.
export function isStageUsageEvent(event) {
  if (event.type === 'model') return ['thread.started','usage'].includes(event.data?.type)
  if (event.type === 'runtime_selected') return Boolean(event.data?.attemptId)
  return event.type === 'stage_started' || finishedAttempts.includes(event.type) || failedAttempts.includes(event.type)
}
export function taskUsage(task, events = []) {
  const outputs = [...(task.results || []), ...(task.invalidOutputs || []), ...(task.deliveryUsage || [])]
    .filter(record => !record.recoveredFrom)
  const attempts = new Map()
  const byThread = new Map()
  let stage, call
  for (const event of events) {
    if (event.type === 'stage_started') { stage = event.data.stage; call = null }
    if (finishedAttempts.includes(event.type)) { stage = null; call = null }
    if (event.type === 'runtime_selected' && event.data?.attemptId) {
      const { attemptId, ...requestedRuntime } = event.data
      call = { stage: requestedRuntime.stage, at: event.at, attemptId, requestedRuntime }
      attempts.set(attemptId, call)
    }
    if (event.type === 'model' && event.data.type === 'thread.started' && stage) {
      if (call?.attemptId) {
        call.threadId = event.data.threadId
      } else {
        call = { stage, at:event.at, threadId:event.data.threadId }
        byThread.set(call.threadId, call)
      }
    }
    if (call && event.type === 'model' && event.data.type === 'usage') {
      call.usage = event.data.usage
      call.seconds = Math.max(0, Math.round((Date.parse(event.at) - Date.parse(call.at)) / 1000))
    }
    if (call && failedAttempts.includes(event.type))
      call.reason = event.data?.error || event.data?.reason || event.type
  }
  const knownThreads = new Set(outputs.map(record => record.threadId).filter(Boolean))
  const calls = outputs.map(record => {
    let emitted = record.attemptId ? attempts.get(record.attemptId) : byThread.get(record.threadId)
    // Some older accepted outputs omitted the thread ID. Match one usage
    // occurrence in the same stage, without consuming a known rejected call.
    if (!record.attemptId && !record.threadId && record.usage && record.at && !task.deliveryUsage?.includes(record)) {
      emitted = [...byThread.values()].reverse().find(call => !knownThreads.has(call.threadId) &&
        call.stage === record.stage && call.at <= record.at && (!call.reason || record.validationError) &&
        call.usage?.input_tokens === record.usage.input_tokens && call.usage?.output_tokens === record.usage.output_tokens &&
        call.usage?.cached_input_tokens === record.usage.cached_input_tokens)
    }
    if (record.attemptId) attempts.delete(record.attemptId)
    else if (emitted) byThread.delete(emitted.threadId)
    return { ...emitted, ...record, usage: emitted?.usage || record.usage, reason:record.validationError || emitted?.reason }
  })
  const findingCalls = [...(task.findingAnswers || []), ...(task.findingQuestionFailures || [])]
    .map(record => ({ ...record, stage: 'answer' }))
  const stages = [...calls, ...attempts.values(), ...byThread.values(), ...findingCalls].sort((a,b) => (a.at || '').localeCompare(b.at || '')).map(record => {
    const { provider, serviceTier, requestedServiceTier, serviceTierApplied } = record.requestedRuntime || {}
    return {
      stage:record.stage, at:record.at, promptCharacters:record.contextMetrics?.promptCharacters ?? null,
      seconds:record.seconds, reason:record.reason, threadId:record.threadId, usage:usageBreakdown(record.usage),
      ...(record.attemptId && { attemptId: record.attemptId }),
      ...(provider !== undefined && { provider }),
      ...(serviceTier !== undefined && { serviceTier }),
      ...(requestedServiceTier !== undefined && { requestedServiceTier }),
      ...(serviceTierApplied !== undefined && { serviceTierApplied }),
    }
  })
  const research = (task.questionCheckpoints || []).flatMap(question =>
    [...(question.research || []), ...(question.researchFailures || [])]
      .filter(record => !record.reusedFrom).map(record => usageBreakdown(record.usage)))
  const decisions=[...new Map((task.decisionAssessments||[]).filter(record=>record.providerRequests>0).map(record=>[record.id,record])).values()].map(record=>usageBreakdown(record.usage))
  const records=[...stages.map(stage=>stage.usage),...research,...decisions].filter(Boolean)
  const sum=key=>records.reduce((total,record)=>total+(record[key]||0),0)
  const recorded=sum('total'),unattributed=Math.max(0,(task.tokens||0)-recorded)
  const cached=sum('cached'),unknownCacheInput=records.filter(record=>record.cached===null).reduce((total,record)=>total+record.input,0)
  // Never subtract more verified cache than the recorded task counter can support.
  const total=Math.max(task.tokens||0,recorded)
  const counted=task.limits?.tokenBasis==='uncached_output'?total-cached:total
  const warningMilestone=Math.floor(counted/1000000)
  return {warningMilestone,warningInterval:1000000,tokenPolicy:task.limits?.tokenPolicy || 'warning_only',stages,input:sum('input'),uncached:sum('uncached'),cached,output:sum('output'),total,unattributed,unknownCacheInput,
    budgetTokens:counted,
    tokenBasis:task.limits?.tokenBasis||'total'}
}
export const budgetTokens=task=>taskUsage(task).budgetTokens

// A provider may report usage only after the call. Never estimate missing tokens or money.
export function stageCalls(events) {
  const reservations = new Map()
  for (const {type,data} of events) {
    if (type === 'runtime_selected' && data?.attemptId) reservations.set(data.attemptId,data.provider)
  }
  const counts = {}
  for (const provider of reservations.values()) counts[provider] = (counts[provider] || 0) + 1
  return counts
}

export function budgetStop(task, events = [], provider = task.budgetProvider) {
  if (task.limits.maxCallsPerProvider && provider && stageCalls(events)[provider] >= task.limits.maxCallsPerProvider) return 'provider_calls'
  if (task.attempts >= task.limits.maxAttempts) return 'attempts'
  if (task.limits.tokenPolicy==='pause_before_call' && taskUsage(task,events).budgetTokens>=task.limits.tokens) return 'tokens'
  return null
}

// Aggregate only measured activity volumes. No prompt, path, account or cost data.
export function usageDistribution(tasks) {
  const groups=new Map()
  for(const {profile,usage} of tasks){
    if(!usage.total)continue
    for(const name of ['all',profile]){
      if(!groups.has(name))groups.set(name,[])
      groups.get(name).push(usage)
    }
  }
  return [...groups].map(([profile,rows])=>{
    const distribution=fn=>{
      const values=rows.map(fn).sort((a,b)=>a-b)
      const percentile=q=>values[Math.ceil(q*values.length)-1]
      return {median:percentile(.5),p90:percentile(.9),atLeastMillion:values.filter(n=>n>=1_000_000).length}
    }
    const sum=key=>rows.reduce((n,row)=>n+row[key],0)
    const stages=new Map()
    for(const row of rows)for(const {stage,usage} of row.stages){
      if(!usage)continue
      const item=stages.get(stage) || {stage,measurements:0,total:0,cached:0,uncachedAndOutput:0}
      item.measurements++
      item.total+=usage.total
      item.cached+=usage.cached??0
      item.uncachedAndOutput=item.total-item.cached
      stages.set(stage,item)
    }
    const topStages=[...stages.values()].sort((a,b)=>b.uncachedAndOutput-a.uncachedAndOutput).slice(0,5)
    return {profile,activities:rows.length,topStages,total:distribution(row=>row.total),
      uncachedAndOutput:distribution(row=>row.total-row.cached),cacheShare:sum('cached')/sum('total'),
      unknownCacheInput:sum('unknownCacheInput'),unattributed:sum('unattributed')}
  })
}
